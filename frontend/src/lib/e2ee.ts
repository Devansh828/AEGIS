// src/lib/e2ee.ts — Client-side WebCrypto ECDH (P-256) + HKDF + AES-256-GCM utilities for workspace chat

export interface StoredIdentityKeyPair {
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
}

const IDENTITY_KEY_PREFIX = 'aegis_e2ee_identity_';
const WORKSPACE_KEY_PREFIX = 'aegis_e2ee_room_key_';

const ECDH_PARAMS: EcKeyGenParams = { name: 'ECDH', namedCurve: 'P-256' };
const HKDF_INFO = new TextEncoder().encode('aegis-workspace-chat-e2ee-v1');
const HKDF_SALT = new TextEncoder().encode('aegis-ecdh-room-wrap');

function storageAvailable(): boolean {
  return typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage !== undefined;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function saveIdentityKeyPair(userId: string, pair: StoredIdentityKeyPair): void {
  if (!storageAvailable()) return;
  try {
    globalThis.localStorage.setItem(`${IDENTITY_KEY_PREFIX}${userId}`, JSON.stringify(pair));
  } catch {
    // Ignore storage quota errors
  }
}

export async function getOrCreateIdentityKeyPair(userId: string): Promise<StoredIdentityKeyPair> {
  if (storageAvailable()) {
    try {
      const raw = globalThis.localStorage.getItem(`${IDENTITY_KEY_PREFIX}${userId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredIdentityKeyPair;
        if (parsed?.publicKeyJwk && parsed?.privateKeyJwk) {
          return parsed;
        }
      }
    } catch {
      // Regenerate if storage JSON was corrupt
    }
  }

  const generated = (await globalThis.crypto.subtle.generateKey(
    ECDH_PARAMS,
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;

  const publicKeyJwk = await globalThis.crypto.subtle.exportKey('jwk', generated.publicKey);
  const privateKeyJwk = await globalThis.crypto.subtle.exportKey('jwk', generated.privateKey);
  const pair: StoredIdentityKeyPair = { publicKeyJwk, privateKeyJwk };
  saveIdentityKeyPair(userId, pair);
  return pair;
}

export async function importPrivateIdentityKey(privateKeyJwk: JsonWebKey): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey('jwk', privateKeyJwk, ECDH_PARAMS, false, ['deriveBits']);
}

export async function importPublicIdentityKey(publicKeyJwk: JsonWebKey): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey('jwk', publicKeyJwk, ECDH_PARAMS, true, []);
}

export async function computeKeyFingerprint(publicKeyJwk: JsonWebKey): Promise<string> {
  const canonical = JSON.stringify({
    crv: publicKeyJwk.crv || 'P-256',
    kty: publicKeyJwk.kty || 'EC',
    x: publicKeyJwk.x || '',
    y: publicKeyJwk.y || '',
  });
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const bytes = new Uint8Array(digest);
  const groups: string[] = [];
  for (let i = 0; i < 20; i += 2) {
    groups.push(
      bytes[i].toString(16).padStart(2, '0').toUpperCase() +
        bytes[i + 1].toString(16).padStart(2, '0').toUpperCase(),
    );
  }
  return groups.join(' ');
}

export async function generateWorkspaceAesKey(): Promise<{ key: CryptoKey }> {
  const key = await globalThis.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  return { key };
}

async function deriveSharedWrappingKey(
  localPrivateKey: CryptoKey,
  remotePublicKeyJwk: JsonWebKey,
): Promise<CryptoKey> {
  const remotePub = await importPublicIdentityKey(remotePublicKeyJwk);
  const sharedBits = await globalThis.crypto.subtle.deriveBits(
    { name: 'ECDH', public: remotePub },
    localPrivateKey,
    256,
  );
  const hkdfKey = await globalThis.crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return globalThis.crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function wrapWorkspaceKeyForMember(
  roomKey: CryptoKey,
  senderPrivateKey: CryptoKey,
  recipientPublicKeyJwk: JsonWebKey,
): Promise<{ wrapped_key: string; iv: string }> {
  const wrappingKey = await deriveSharedWrappingKey(senderPrivateKey, recipientPublicKeyJwk);
  const rawRoomKey = await globalThis.crypto.subtle.exportKey('raw', roomKey);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, rawRoomKey);
  return {
    wrapped_key: bytesToBase64(new Uint8Array(encrypted)),
    iv: bytesToBase64(iv),
  };
}

export async function unwrapWorkspaceKeyFromEnvelope(
  recipientPrivateKey: CryptoKey,
  senderPublicKeyJwk: JsonWebKey,
  wrappedKeyBase64: string,
  ivBase64: string,
): Promise<{ key: CryptoKey }> {
  const unwrappingKey = await deriveSharedWrappingKey(recipientPrivateKey, senderPublicKeyJwk);
  const rawRoomKey = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(ivBase64) },
    unwrappingKey,
    base64ToBytes(wrappedKeyBase64),
  );
  const key = await globalThis.crypto.subtle.importKey('raw', rawRoomKey, { name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  return { key };
}

export async function getCachedWorkspaceKey(
  userId: string,
  workspaceId: string,
  keyVersion: number,
): Promise<CryptoKey | null> {
  if (!storageAvailable()) return null;
  try {
    const raw = globalThis.localStorage.getItem(`${WORKSPACE_KEY_PREFIX}${userId}_${workspaceId}_v${keyVersion}`);
    if (!raw) return null;
    return await globalThis.crypto.subtle.importKey(
      'raw',
      base64ToBytes(raw),
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt'],
    );
  } catch {
    return null;
  }
}

export async function saveCachedWorkspaceKey(
  userId: string,
  workspaceId: string,
  keyVersion: number,
  roomKey: CryptoKey,
): Promise<void> {
  if (!storageAvailable()) return;
  try {
    const raw = await globalThis.crypto.subtle.exportKey('raw', roomKey);
    globalThis.localStorage.setItem(
      `${WORKSPACE_KEY_PREFIX}${userId}_${workspaceId}_v${keyVersion}`,
      bytesToBase64(new Uint8Array(raw)),
    );
  } catch {
    // Ignore unextractable key or quota errors
  }
}

export async function encryptChatPayload(
  roomKey: CryptoKey,
  payload: { content: string; reply_preview?: string | null; reply_sender_name?: string | null },
): Promise<{ ciphertext: string; iv: string }> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, roomKey, plaintext);
  return {
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
    iv: bytesToBase64(iv),
  };
}

export async function decryptChatPayload(
  roomKey: CryptoKey,
  ciphertextBase64: string,
  ivBase64: string,
): Promise<{ content: string; reply_preview?: string | null; reply_sender_name?: string | null }> {
  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(ivBase64) },
    roomKey,
    base64ToBytes(ciphertextBase64),
  );
  return JSON.parse(new TextDecoder().decode(decrypted)) as {
    content: string;
    reply_preview?: string | null;
    reply_sender_name?: string | null;
  };
}

export async function encryptIdentityBackup(pair: StoredIdentityKeyPair, passphrase: string): Promise<string> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const backupKey = await globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const cipher = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    backupKey,
    new TextEncoder().encode(JSON.stringify(pair)),
  );
  return JSON.stringify({
    v: 1,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipher)),
  });
}

export async function decryptIdentityBackup(backupJson: string, passphrase: string): Promise<StoredIdentityKeyPair> {
  const parsed = JSON.parse(backupJson) as { salt: string; iv: string; ciphertext: string };
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const backupKey = await globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: base64ToBytes(parsed.salt), iterations: 100_000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const plain = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(parsed.iv) },
    backupKey,
    base64ToBytes(parsed.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as StoredIdentityKeyPair;
}
