import { describe, expect, it, vi } from 'vitest';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u-1', email: 'alice@example.com' },
    session: { access_token: 'tok-1' },
    loading: false,
  }),
}));

const selectWorkspaceByIdMock = vi.fn();

vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({
    workspaces: [
      { id: 'ws-1', name: 'SecOps', slug: 'secops', owner_id: 'u-1', role: 'owner', created_at: '', updated_at: '' },
      { id: 'ws-2', name: 'Payments', slug: 'payments', owner_id: 'u-1', role: 'admin', created_at: '', updated_at: '' },
    ],
    currentWorkspace: { id: 'ws-1', name: 'SecOps', slug: 'secops', owner_id: 'u-1', role: 'owner', created_at: '', updated_at: '' },
    selectWorkspaceById: selectWorkspaceByIdMock,
  }),
}));

describe('workspace target selector', () => {
  it('WorkplaceTargetSelector renders active workplace and excludes personal', async () => {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { default: WorkplaceTargetSelector } = await import('../components/WorkplaceTargetSelector');

    const html = renderToStaticMarkup(React.createElement(WorkplaceTargetSelector));
    expect(html).toContain('Which workplace are you working in?');
    expect(html).toContain('SecOps');
    expect(html).toContain('Personal excluded');
  });

  it('buildWorkspaceWebSocketUrl chooses ws or wss matching page protocol', async () => {
    const { buildWorkspaceWebSocketUrl } = await import('../services/workspaceService');
    expect(
      buildWorkspaceWebSocketUrl('ws-123', 'tok abc', { protocol: 'http:', host: 'localhost:3000' }),
    ).toBe('ws://localhost:3000/api/workspaces/ws-123/ws?token=tok%20abc');
    expect(
      buildWorkspaceWebSocketUrl('ws-123', 'tok', { protocol: 'https:', host: 'aegis.sec' }),
    ).toBe('wss://aegis.sec/api/workspaces/ws-123/ws?token=tok');
  });

  it('e2ee utilities wrap room keys, encrypt messages, and backup/restore identity keys', async () => {
    const {
      getOrCreateIdentityKeyPair,
      importPrivateIdentityKey,
      generateWorkspaceAesKey,
      wrapWorkspaceKeyForMember,
      unwrapWorkspaceKeyFromEnvelope,
      encryptChatPayload,
      decryptChatPayload,
      encryptIdentityBackup,
      decryptIdentityBackup,
    } = await import('../lib/e2ee');

    const alicePair = await getOrCreateIdentityKeyPair('alice-1');
    const bobPair = await getOrCreateIdentityKeyPair('bob-1');
    const alicePriv = await importPrivateIdentityKey(alicePair.privateKeyJwk);
    const bobPriv = await importPrivateIdentityKey(bobPair.privateKeyJwk);

    const { key: roomKey } = await generateWorkspaceAesKey();
    const wrapped = await wrapWorkspaceKeyForMember(roomKey, alicePriv, bobPair.publicKeyJwk);
    const unwrapped = await unwrapWorkspaceKeyFromEnvelope(
      bobPriv,
      alicePair.publicKeyJwk,
      wrapped.wrapped_key,
      wrapped.iv,
    );

    const cipher = await encryptChatPayload(roomKey, {
      content: 'Zero-knowledge briefing note',
      reply_preview: 'Prev',
      reply_sender_name: 'Alice',
    });
    const plain = await decryptChatPayload(unwrapped.key, cipher.ciphertext, cipher.iv);
    expect(plain.content).toBe('Zero-knowledge briefing note');
    expect(plain.reply_preview).toBe('Prev');

    const backup = await encryptIdentityBackup(alicePair, 'strong-passphrase-99');
    const restored = await decryptIdentityBackup(backup, 'strong-passphrase-99');
    expect(restored.publicKeyJwk.x).toBe(alicePair.publicKeyJwk.x);
  });
});
