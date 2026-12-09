import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCheck,
  CornerUpLeft,
  KeyRound,
  Lock,
  MessageSquare,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import {
  computeKeyFingerprint,
  decryptChatPayload,
  decryptIdentityBackup,
  encryptChatPayload,
  encryptIdentityBackup,
  generateWorkspaceAesKey,
  getCachedWorkspaceKey,
  getOrCreateIdentityKeyPair,
  importPrivateIdentityKey,
  saveCachedWorkspaceKey,
  saveIdentityKeyPair,
  unwrapWorkspaceKeyFromEnvelope,
  wrapWorkspaceKeyForMember,
  type StoredIdentityKeyPair,
} from '../../lib/e2ee';
import {
  createWorkspaceChatSocket,
  deleteWorkspaceMessage,
  explainWorkspaceError,
  fetchMyE2EEIdentity,
  fetchWorkspaceE2EEKeys,
  fetchWorkspaceMessages,
  markWorkspaceMessagesRead,
  sendWorkspaceMessage,
  uploadWorkspaceE2EEKeys,
  upsertMyE2EEIdentity,
  type WorkspaceChatSocket,
  type WorkspaceChatStatus,
} from '../../services/workspaceService';
import type {
  WorkspaceKeysResponse,
  WorkspaceMessage,
  WorkspaceOnlineUser,
} from '../../types';
import { Badge, Button, Modal, Spinner } from '../ui';

interface DisplayMessage extends WorkspaceMessage {
  client_temp_id?: string;
  pending?: boolean;
  failed?: boolean;
}

interface QueuedOutboundMessage {
  clientTempId: string;
  content: string;
  replyTo: WorkspaceMessage | null;
}

const MAX_TYPING_USERS = 2;

function hasWebCrypto(): boolean {
  return typeof globalThis !== 'undefined' && Boolean(globalThis.crypto?.subtle);
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDateGroup(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Recent';
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function WorkspaceChat() {
  const { user } = useAuth();
  const { currentWorkspace, isOwnerOrAdmin } = useWorkspace();

  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<DisplayMessage | null>(null);
  const [socketStatus, setSocketStatus] = useState<WorkspaceChatStatus>('disconnected');
  const [onlineUsers, setOnlineUsers] = useState<WorkspaceOnlineUser[]>([]);
  const [typingUsers, setTypingUsers] = useState<Record<string, string>>({});
  const [latestKeyVersion, setLatestKeyVersion] = useState(0);

  // E2EE state
  const [e2eeStatus, setE2eeStatus] = useState<'initializing' | 'ready' | 'awaiting_key' | 'unavailable'>('initializing');
  const [identityFingerprint, setIdentityFingerprint] = useState<string | null>(null);
  const [serverHasBackup, setServerHasBackup] = useState(false);
  const [serverEncryptedBackup, setServerEncryptedBackup] = useState<string | null>(null);
  const [keyMeta, setKeyMeta] = useState<WorkspaceKeysResponse | null>(null);
  const [isKeysModalOpen, setIsKeysModalOpen] = useState(false);
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [keyActionBusy, setKeyActionBusy] = useState(false);

  const socketRef = useRef<WorkspaceChatSocket | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<DisplayMessage[]>([]);
  const outboxRef = useRef<QueuedOutboundMessage[]>([]);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const identityPairRef = useRef<StoredIdentityKeyPair | null>(null);
  const privateKeyRef = useRef<CryptoKey | null>(null);
  const roomKeysRef = useRef<Map<number, CryptoKey>>(new Map());
  const latestKeyVersionRef = useRef<number>(0);

  const workspaceId = currentWorkspace?.id ?? '';

  const decryptSingleMessage = useCallback(async (msg: WorkspaceMessage): Promise<DisplayMessage> => {
    if (!msg.is_encrypted || !msg.ciphertext || !msg.iv) {
      return msg;
    }
    const kv = msg.key_version || 1;
    const roomKey = roomKeysRef.current.get(kv);
    if (!roomKey) {
      return {
        ...msg,
        content: `Encrypted briefing note (room key v${kv} unavailable on this device)`,
        decryption_failed: true,
      };
    }
    try {
      const decrypted = await decryptChatPayload(roomKey, msg.ciphertext, msg.iv);
      return {
        ...msg,
        content: decrypted.content,
        reply_preview: decrypted.reply_preview ?? msg.reply_preview,
        reply_sender_name: decrypted.reply_sender_name ?? msg.reply_sender_name,
        decryption_failed: false,
      };
    } catch {
      return {
        ...msg,
        content: `Unable to decrypt message (key v${kv})`,
        decryption_failed: true,
      };
    }
  }, []);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const redecryptMessages = useCallback(async () => {
    const current = messagesRef.current;
    if (current.length === 0) return;
    const updated = await Promise.all(current.map((m) => decryptSingleMessage(m)));
    setMessages(updated);
  }, [decryptSingleMessage]);

  const syncWorkspaceRoomKeys = useCallback(async () => {
    if (!workspaceId || !user || !hasWebCrypto()) {
      setE2eeStatus('unavailable');
      return;
    }

    try {
      let pair = identityPairRef.current;
      let privKey = privateKeyRef.current;

      if (!pair || !privKey) {
        pair = await getOrCreateIdentityKeyPair(user.id);
        privKey = await importPrivateIdentityKey(pair.privateKeyJwk);
        identityPairRef.current = pair;
        privateKeyRef.current = privKey;
        setIdentityFingerprint(await computeKeyFingerprint(pair.publicKeyJwk));

        const serverIdentity = await fetchMyE2EEIdentity();
        setServerHasBackup(Boolean(serverIdentity.encrypted_backup));
        setServerEncryptedBackup(serverIdentity.encrypted_backup);
        const serializedLocalPub = JSON.stringify(pair.publicKeyJwk);
        if (!serverIdentity.public_key || serverIdentity.public_key !== serializedLocalPub) {
          await upsertMyE2EEIdentity(serializedLocalPub);
        }
      }

      const keysResp = await fetchWorkspaceE2EEKeys(workspaceId);
      setKeyMeta(keysResp);
      latestKeyVersionRef.current = keysResp.latest_key_version;
      setLatestKeyVersion(keysResp.latest_key_version);

      // Try cached keys + server envelopes
      for (const env of keysResp.envelopes) {
        const cached = await getCachedWorkspaceKey(user.id, workspaceId, env.key_version);
        if (cached) {
          roomKeysRef.current.set(env.key_version, cached);
          continue;
        }
        try {
          const senderPub = JSON.parse(env.sender_public_key) as JsonWebKey;
          const unwrapped = await unwrapWorkspaceKeyFromEnvelope(privKey, senderPub, env.wrapped_key, env.iv);
          roomKeysRef.current.set(env.key_version, unwrapped.key);
          await saveCachedWorkspaceKey(user.id, workspaceId, env.key_version, unwrapped.key);
        } catch {
          // Will try awaiting key from peers or backup restore
        }
      }

      if (keysResp.latest_key_version === 0) {
        // Bootstrap v1 room key across all members who have public keys (plus self)
        const { key: newRoomKey } = await generateWorkspaceAesKey();
        const senderPubJson = JSON.stringify(pair.publicKeyJwk);
        const targets = new Map<string, JsonWebKey>();
        targets.set(user.id, pair.publicKeyJwk);
        for (const memberPub of keysResp.member_public_keys) {
          try {
            targets.set(memberPub.user_id, JSON.parse(memberPub.public_key) as JsonWebKey);
          } catch {
            // Skip malformed key
          }
        }
        const envelopes = await Promise.all(
          Array.from(targets.entries()).map(async ([targetUserId, targetPubJwk]) => {
            const wrapped = await wrapWorkspaceKeyForMember(newRoomKey, privKey!, targetPubJwk);
            return {
              user_id: targetUserId,
              sender_public_key: senderPubJson,
              wrapped_key: wrapped.wrapped_key,
              iv: wrapped.iv,
            };
          }),
        );
        await uploadWorkspaceE2EEKeys(workspaceId, 1, envelopes);
        roomKeysRef.current.set(1, newRoomKey);
        latestKeyVersionRef.current = 1;
        setLatestKeyVersion(1);
        await saveCachedWorkspaceKey(user.id, workspaceId, 1, newRoomKey);
        setE2eeStatus('ready');
      } else {
        const activeRoomKey = roomKeysRef.current.get(keysResp.latest_key_version);
        if (activeRoomKey) {
          setE2eeStatus('ready');
          // Distribute latest key version to any newly joined members lacking an envelope
          if (keysResp.members_without_envelope.length > 0) {
            const senderPubJson = JSON.stringify(pair.publicKeyJwk);
            const missingSet = new Set(keysResp.members_without_envelope);
            const envelopes = (
              await Promise.all(
                keysResp.member_public_keys
                  .filter((m) => missingSet.has(m.user_id))
                  .map(async (m) => {
                    try {
                      const pubJwk = JSON.parse(m.public_key) as JsonWebKey;
                      const wrapped = await wrapWorkspaceKeyForMember(activeRoomKey, privKey!, pubJwk);
                      return {
                        user_id: m.user_id,
                        sender_public_key: senderPubJson,
                        wrapped_key: wrapped.wrapped_key,
                        iv: wrapped.iv,
                      };
                    } catch {
                      return null;
                    }
                  }),
              )
            ).filter((e): e is NonNullable<typeof e> => Boolean(e));

            if (envelopes.length > 0) {
              await uploadWorkspaceE2EEKeys(workspaceId, keysResp.latest_key_version, envelopes);
            }
          }
        } else {
          setE2eeStatus('awaiting_key');
          socketRef.current?.sendKeyRequest(JSON.stringify(pair.publicKeyJwk));
        }
      }

      await redecryptMessages();
    } catch {
      setE2eeStatus('unavailable');
    }
  }, [workspaceId, user, redecryptMessages]);

  const loadMessages = useCallback(async () => {
    if (!workspaceId) {
      setMessages([]);
      return;
    }
    setLoading(true);
    try {
      const raw = await fetchWorkspaceMessages(workspaceId);
      const decrypted = await Promise.all(raw.map((m) => decryptSingleMessage(m)));
      setMessages(decrypted);
      if (user) {
        const unreadIds = raw.filter((m) => !m.read_by?.includes(user.id)).map((m) => m.id);
        if (unreadIds.length > 0) {
          void markWorkspaceMessagesRead(workspaceId, unreadIds).catch(() => {});
        }
      }
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    } finally {
      setLoading(false);
    }
  }, [workspaceId, user, decryptSingleMessage]);

  useEffect(() => {
    roomKeysRef.current.clear();
    latestKeyVersionRef.current = 0;

    if (!workspaceId) return;
    let cancelled = false;
    void (async () => {
      if (cancelled) return;
      setMessages([]);
      setOnlineUsers([]);
      setTypingUsers({});
      setReplyTo(null);
      setLatestKeyVersion(0);
      setE2eeStatus('initializing');
      await syncWorkspaceRoomKeys();
      if (!cancelled) {
        await loadMessages();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, syncWorkspaceRoomKeys, loadMessages]);

  const shareKeyWithRequester = useCallback(
    async (requesterId: string, requesterPubStr?: string) => {
      if (!workspaceId || !requesterPubStr || !identityPairRef.current || !privateKeyRef.current) return;
      const version = latestKeyVersionRef.current;
      const roomKey = version > 0 ? roomKeysRef.current.get(version) : undefined;
      if (!roomKey) return;
      try {
        const targetPubJwk = JSON.parse(requesterPubStr) as JsonWebKey;
        const wrapped = await wrapWorkspaceKeyForMember(roomKey, privateKeyRef.current, targetPubJwk);
        await uploadWorkspaceE2EEKeys(workspaceId, version, [
          {
            user_id: requesterId,
            sender_public_key: JSON.stringify(identityPairRef.current.publicKeyJwk),
            wrapped_key: wrapped.wrapped_key,
            iv: wrapped.iv,
          },
        ]);
      } catch {
        // Ignore invalid peer key
      }
    },
    [workspaceId],
  );

  // WebSocket real-time briefing connection
  useEffect(() => {
    if (!workspaceId || !user) return;
    const sock = createWorkspaceChatSocket(workspaceId, {
      onStatusChange: setSocketStatus,
      onPresence: setOnlineUsers,
      onMessage: (incoming, clientTempId) => {
        void decryptSingleMessage(incoming).then((resolved) => {
          setMessages((prev) => {
            if (clientTempId) {
              const withoutTemp = prev.filter((m) => m.client_temp_id !== clientTempId && m.id !== resolved.id);
              return [...withoutTemp, resolved];
            }
            if (prev.some((m) => m.id === resolved.id)) {
              return prev.map((m) => (m.id === resolved.id ? resolved : m));
            }
            return [...prev, resolved];
          });
          if (incoming.sender_id !== user.id) {
            socketRef.current?.sendRead([incoming.id]);
          }
        });
      },
      onMessageDeleted: (messageId) => {
        setMessages((prev) => prev.filter((m) => m.id !== messageId));
      },
      onTyping: ({ user_id, name, is_typing }) => {
        if (user_id === user.id) return;
        setTypingUsers((prev) => {
          const next = { ...prev };
          if (is_typing) next[user_id] = name || 'Teammate';
          else delete next[user_id];
          return next;
        });
      },
      onReadReceipt: ({ user_id, message_ids }) => {
        const idSet = new Set(message_ids);
        setMessages((prev) =>
          prev.map((m) => {
            if (idSet.size > 0 && !idSet.has(m.id)) return m;
            const current = m.read_by || [];
            if (current.includes(user_id)) return m;
            return { ...m, read_by: [...current, user_id] };
          }),
        );
      },
      onKeyRequest: ({ user_id, public_key }) => {
        if (user_id !== user.id) {
          void shareKeyWithRequester(user_id, public_key);
        }
      },
      onKeyAvailable: ({ target_user_ids }) => {
        if (target_user_ids.includes(user.id)) {
          void syncWorkspaceRoomKeys();
        }
      },
      onError: (detail, clientTempId) => {
        if (clientTempId) {
          setMessages((prev) =>
            prev.map((m) => (m.client_temp_id === clientTempId ? { ...m, pending: false, failed: true } : m)),
          );
        }
        toast.error(detail);
      },
    });
    socketRef.current = sock;
    return () => {
      sock.close();
      socketRef.current = null;
    };
  }, [workspaceId, user, decryptSingleMessage, shareKeyWithRequester, syncWorkspaceRoomKeys]);

  // Auto-scroll when messages arrive
  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const buildSendPayload = useCallback(
    async (text: string, replyTarget: WorkspaceMessage | null) => {
      const version = latestKeyVersionRef.current;
      const roomKey = version > 0 ? roomKeysRef.current.get(version) : undefined;

      if (e2eeStatus === 'ready' && roomKey) {
        const encrypted = await encryptChatPayload(roomKey, {
          content: text,
          reply_preview: replyTarget?.content?.slice(0, 180) ?? null,
          reply_sender_name: replyTarget?.sender_name || replyTarget?.sender_email || null,
        });
        return {
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          key_version: version,
          encryption_alg: 'AES-256-GCM',
          is_encrypted: true,
          reply_to_id: replyTarget?.id || undefined,
        };
      }

      return {
        content: text,
        is_encrypted: false,
        reply_to_id: replyTarget?.id || undefined,
      };
    },
    [e2eeStatus],
  );

  const dispatchMessage = useCallback(
    async (item: QueuedOutboundMessage) => {
      if (!workspaceId || !user) return;
      const payload = await buildSendPayload(item.content, item.replyTo);
      const sentViaSocket = socketRef.current?.sendMessage(payload, {
        replyToId: item.replyTo?.id,
        clientTempId: item.clientTempId,
      });

      if (sentViaSocket) {
        socketRef.current?.sendTyping(false);
        return;
      }

      // Fallback to HTTP REST if WebSocket is momentarily offline
      try {
        const created = await sendWorkspaceMessage(workspaceId, payload);
        const decrypted = await decryptSingleMessage(created);
        setMessages((prev) => [
          ...prev.filter((m) => m.client_temp_id !== item.clientTempId && m.id !== decrypted.id),
          decrypted,
        ]);
      } catch (error) {
        outboxRef.current = [...outboxRef.current, item];
        setMessages((prev) =>
          prev.map((m) => (m.client_temp_id === item.clientTempId ? { ...m, pending: false, failed: true } : m)),
        );
        toast.error(explainWorkspaceError(error));
      }
    },
    [workspaceId, user, buildSendPayload, decryptSingleMessage],
  );

  // Flush queued outbox when socket reconnects
  useEffect(() => {
    if (socketStatus !== 'connected' || outboxRef.current.length === 0) return;
    const queued = [...outboxRef.current];
    outboxRef.current = [];
    void (async () => {
      for (const item of queued) {
        await dispatchMessage(item);
      }
    })();
  }, [socketStatus, dispatchMessage]);

  const handleSend = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!workspaceId || !user || sending) return;
    const text = draft.trim();
    if (!text) return;

    const clientTempId = `temp-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const optimistic: DisplayMessage = {
      id: clientTempId,
      client_temp_id: clientTempId,
      workspace_id: workspaceId,
      sender_id: user.id,
      sender_email: user.email,
      sender_name: user.full_name || user.email.split('@')[0],
      content: text,
      is_encrypted: e2eeStatus === 'ready',
      reply_to_id: replyTo?.id ?? null,
      reply_preview: replyTo?.content ?? null,
      reply_sender_name: replyTo?.sender_name || replyTo?.sender_email || null,
      delivered_to: [user.id],
      read_by: [user.id],
      created_at: new Date().toISOString(),
      pending: true,
    };

    const currentReply = replyTo;
    setMessages((prev) => [...prev, optimistic]);
    setDraft('');
    setReplyTo(null);
    setSending(true);
    try {
      await dispatchMessage({ clientTempId, content: text, replyTo: currentReply });
    } finally {
      setSending(false);
    }
  };

  const handleDraftChange = (value: string) => {
    setDraft(value);
    if (!socketRef.current?.isConnected()) return;
    socketRef.current.sendTyping(value.trim().length > 0);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socketRef.current?.sendTyping(false);
    }, 2500);
  };

  const handleDeleteMessage = async (msgId: string) => {
    if (!workspaceId) return;
    const sent = socketRef.current?.sendDelete(msgId);
    if (!sent) {
      try {
        await deleteWorkspaceMessage(workspaceId, msgId);
        setMessages((prev) => prev.filter((m) => m.id !== msgId));
      } catch (error) {
        toast.error(explainWorkspaceError(error));
      }
    }
  };

  const handleSaveBackup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!identityPairRef.current || backupPassphrase.trim().length < 6) {
      toast.error('Use at least 6 characters for your key backup passphrase.');
      return;
    }
    setKeyActionBusy(true);
    try {
      const backup = await encryptIdentityBackup(identityPairRef.current, backupPassphrase.trim());
      await upsertMyE2EEIdentity(JSON.stringify(identityPairRef.current.publicKeyJwk), backup);
      setServerHasBackup(true);
      setServerEncryptedBackup(backup);
      setBackupPassphrase('');
      toast.success('Encrypted key backup saved to server.');
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    } finally {
      setKeyActionBusy(false);
    }
  };

  const handleRestoreBackup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || !serverEncryptedBackup || !restorePassphrase.trim()) return;
    setKeyActionBusy(true);
    try {
      const restored = await decryptIdentityBackup(serverEncryptedBackup, restorePassphrase.trim());
      saveIdentityKeyPair(user.id, restored);
      identityPairRef.current = restored;
      privateKeyRef.current = await importPrivateIdentityKey(restored.privateKeyJwk);
      setIdentityFingerprint(await computeKeyFingerprint(restored.publicKeyJwk));
      await upsertMyE2EEIdentity(JSON.stringify(restored.publicKeyJwk));
      setRestorePassphrase('');
      await syncWorkspaceRoomKeys();
      await loadMessages();
      toast.success('Identity key restored and messages decrypted.');
    } catch {
      toast.error('Incorrect passphrase or corrupted backup payload.');
    } finally {
      setKeyActionBusy(false);
    }
  };

  const groupedMessages = useMemo(() => {
    const groups: Array<{ dateLabel: string; items: DisplayMessage[] }> = [];
    for (const msg of messages) {
      const label = formatDateGroup(msg.created_at);
      const last = groups[groups.length - 1];
      if (!last || last.dateLabel !== label) {
        groups.push({ dateLabel: label, items: [msg] });
      } else {
        last.items.push(msg);
      }
    }
    return groups;
  }, [messages]);

  const typingLabels = Object.values(typingUsers).slice(0, MAX_TYPING_USERS);

  if (!currentWorkspace) return null;

  return (
    <div className="space-y-4">
      <section className="aegis-panel flex h-[620px] flex-col overflow-hidden" aria-label="Team briefing chat">
        <div className="aegis-panel-head flex-wrap gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <MessageSquare className="h-4 w-4 text-forest" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="font-display text-[14px] font-semibold text-ink">
                Security briefing room
              </h2>
              <p className="truncate font-mono text-[10px] text-muted">
                Real-time WebSocket briefing &amp; incident coordination
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={socketStatus === 'connected' ? 'success' : 'warning'} size="xs">
              {socketStatus === 'connected' ? (
                <Wifi className="mr-1 h-3 w-3" aria-hidden="true" />
              ) : (
                <WifiOff className="mr-1 h-3 w-3" aria-hidden="true" />
              )}
              {socketStatus}
            </Badge>

            <Badge variant="default" size="xs">
              <Users className="mr-1 h-3 w-3" aria-hidden="true" />
              {onlineUsers.length} online
            </Badge>

            <button
              type="button"
              onClick={() => setIsKeysModalOpen(true)}
              className="inline-flex min-h-7 items-center gap-1.5 border border-line-strong bg-canvas px-2.5 font-mono text-[10px] uppercase tracking-[0.06em] text-ink transition-colors hover:border-forest"
            >
              <Lock className="h-3 w-3 text-forest" aria-hidden="true" />
              {e2eeStatus === 'ready'
                ? `E2EE v${latestKeyVersion || 1}`
                : e2eeStatus === 'awaiting_key'
                  ? 'Awaiting Key'
                  : 'Key Security'}
            </button>
          </div>
        </div>

        {e2eeStatus === 'awaiting_key' ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-medium/10 px-4 py-2 text-[11.5px] text-ink">
            <span>
              This device is waiting for an active teammate to share the workspace room key, or restore from your encrypted backup.
            </span>
            <Button variant="secondary" size="sm" onClick={() => setIsKeysModalOpen(true)}>
              Open key recovery
            </Button>
          </div>
        ) : null}

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {loading ? (
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          ) : groupedMessages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-muted">
              <ShieldCheck className="mb-2 h-8 w-8 text-forest/70" aria-hidden="true" />
              <p className="font-display text-[14px] font-semibold text-ink">
                No briefing notes yet
              </p>
              <p className="mt-1 max-w-sm text-[12px]">
                Coordinate findings triage, deployment approvals, and remediation handoffs with your workspace team.
              </p>
            </div>
          ) : (
            groupedMessages.map((group) => (
              <div key={group.dateLabel} className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="h-px flex-1 bg-line" />
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
                    {group.dateLabel}
                  </span>
                  <div className="h-px flex-1 bg-line" />
                </div>

                {group.items.map((msg) => {
                  const isOwn = msg.sender_id === user?.id;
                  const canDelete = isOwn || isOwnerOrAdmin;
                  const readCount = Math.max(0, (msg.read_by?.length || 1) - 1);

                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[82%] rounded-xl border px-3.5 py-2.5 sm:max-w-[70%] ${
                          isOwn
                            ? 'border-forest/30 bg-forest/10 text-ink'
                            : 'border-line bg-canvas text-ink'
                        }`}
                      >
                        <div className="mb-1 flex items-center justify-between gap-3 font-mono text-[10px] text-muted">
                          <span className="font-semibold text-ink">
                            {msg.sender_name || msg.sender_email}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {msg.is_encrypted ? (
                              <Lock
                                className={`h-2.5 w-2.5 ${msg.decryption_failed ? 'text-medium' : 'text-forest'}`}
                                aria-label="End-to-end encrypted"
                              />
                            ) : null}
                            <span>{formatMessageTime(msg.created_at)}</span>
                          </div>
                        </div>

                        {msg.reply_preview ? (
                          <div className="mb-2 border-l-2 border-forest/50 bg-paper/70 px-2.5 py-1 text-[11px] text-muted">
                            <p className="font-mono text-[9.5px] uppercase text-ink">
                              {msg.reply_sender_name || 'Reply'}
                            </p>
                            <p className="line-clamp-2">{msg.reply_preview}</p>
                          </div>
                        ) : null}

                        <p
                          className={`whitespace-pre-wrap break-words text-[12.5px] leading-relaxed ${
                            msg.decryption_failed ? 'italic text-muted' : 'text-ink'
                          }`}
                        >
                          {msg.content}
                        </p>

                        <div className="mt-1.5 flex items-center justify-end gap-2 font-mono text-[9.5px] text-muted">
                          {msg.pending ? <span>Sending…</span> : null}
                          {msg.failed ? <span className="text-critical">Failed</span> : null}
                          {!msg.pending && isOwn ? (
                            <span title={readCount > 0 ? `Read by ${readCount}` : 'Delivered'}>
                              {readCount > 0 ? (
                                <CheckCheck className="h-3 w-3 text-forest" aria-hidden="true" />
                              ) : (
                                <Check className="h-3 w-3" aria-hidden="true" />
                              )}
                            </span>
                          ) : null}
                          {!msg.pending ? (
                            <button
                              type="button"
                              onClick={() => setReplyTo(msg)}
                              className="inline-flex items-center gap-0.5 hover:text-ink"
                              title="Reply to message"
                            >
                              <CornerUpLeft className="h-3 w-3" aria-hidden="true" />
                            </button>
                          ) : null}
                          {canDelete && !msg.pending ? (
                            <button
                              type="button"
                              onClick={() => handleDeleteMessage(msg.id)}
                              className="inline-flex items-center gap-0.5 hover:text-critical"
                              title="Delete message"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
          )}
          <div ref={listEndRef} />
        </div>

        <div className="border-t border-line bg-paper p-3">
          {typingLabels.length > 0 ? (
            <p className="mb-1.5 font-mono text-[10px] text-muted">
              {typingLabels.join(', ')} {typingLabels.length === 1 ? 'is' : 'are'} typing…
            </p>
          ) : null}

          {replyTo ? (
            <div className="mb-2 flex items-center justify-between gap-2 border border-line bg-canvas px-3 py-1.5 text-[11px]">
              <div className="min-w-0">
                <span className="font-mono text-[10px] uppercase text-forest">
                  Replying to {replyTo.sender_name || replyTo.sender_email}
                </span>
                <p className="truncate text-muted">{replyTo.content}</p>
              </div>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                className="text-muted hover:text-ink"
                aria-label="Cancel reply"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <form onSubmit={handleSend} className="flex items-center gap-2">
            <div className="aegis-input-shell flex-1 px-3">
              <input
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                placeholder={
                  e2eeStatus === 'ready'
                    ? 'Send an end-to-end encrypted briefing note…'
                    : 'Write a briefing note to the team…'
                }
                aria-label="Briefing chat message"
                className="min-h-10 w-full bg-transparent text-[12.5px] text-ink outline-none placeholder:text-muted"
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={!draft.trim() || sending}
              leftIcon={<Send className="h-3.5 w-3.5" />}
            >
              Send
            </Button>
          </form>
        </div>
      </section>

      <Modal
        isOpen={isKeysModalOpen}
        onClose={() => setIsKeysModalOpen(false)}
        title="End-to-End Encryption & Key Backup"
        description="ECDH P-256 identity keys and AES-256-GCM workspace room key envelopes"
      >
        <div className="space-y-4">
          <div className="space-y-1.5 border border-line bg-canvas p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
              Device key fingerprint (SHA-256)
            </p>
            <p className="break-all font-mono text-[11.5px] text-ink">
              {identityFingerprint || 'WebCrypto unavailable in current context'}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-[10px] text-muted">
              <Badge variant={e2eeStatus === 'ready' ? 'success' : 'warning'} size="xs">
                <KeyRound className="mr-1 h-3 w-3" aria-hidden="true" />
                {e2eeStatus === 'ready' ? `Room key v${latestKeyVersion}` : e2eeStatus}
              </Badge>
              <span>{keyMeta?.member_public_keys.length ?? 0} verified member keys</span>
              <span>{serverHasBackup ? 'Cloud backup stored' : 'No cloud backup yet'}</span>
            </div>
          </div>

          <form onSubmit={handleSaveBackup} className="space-y-2 border-t border-line pt-3">
            <label htmlFor="e2ee-backup-pass" className="aegis-label block">
              Save encrypted identity backup
            </label>
            <div className="flex gap-2">
              <input
                id="e2ee-backup-pass"
                type="password"
                minLength={6}
                placeholder="Choose a recovery passphrase (6+ chars)"
                value={backupPassphrase}
                onChange={(e) => setBackupPassphrase(e.target.value)}
                className="min-h-10 flex-1 border border-line-strong bg-canvas px-3 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
              />
              <Button type="submit" variant="primary" size="sm" isLoading={keyActionBusy}>
                Save backup
              </Button>
            </div>
          </form>

          {serverHasBackup ? (
            <form onSubmit={handleRestoreBackup} className="space-y-2 border-t border-line pt-3">
              <label htmlFor="e2ee-restore-pass" className="aegis-label block">
                Restore identity backup from server
              </label>
              <div className="flex gap-2">
                <input
                  id="e2ee-restore-pass"
                  type="password"
                  placeholder="Enter recovery passphrase"
                  value={restorePassphrase}
                  onChange={(e) => setRestorePassphrase(e.target.value)}
                  className="min-h-10 flex-1 border border-line-strong bg-canvas px-3 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
                />
                <Button type="submit" variant="secondary" size="sm" isLoading={keyActionBusy}>
                  Restore
                </Button>
              </div>
            </form>
          ) : null}

          <div className="flex justify-end border-t border-line pt-3">
            <Button variant="ghost" size="sm" onClick={() => setIsKeysModalOpen(false)}>
              Close
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
