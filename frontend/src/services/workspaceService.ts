// src/services/workspaceService.ts — Native Team, Invitations, Projects, APIs, Incidents, Tasks & E2EE WebSocket Chat
import axios from 'axios';
import type {
  Workspace,
  WorkspaceApi,
  WorkspaceAssignableRole,
  WorkspaceEnvironment,
  WorkspaceIncident,
  WorkspaceInvitation,
  WorkspaceKeysResponse,
  WorkspaceMember,
  WorkspaceMessage,
  WorkspaceOnlineUser,
  WorkspaceProject,
  WorkspaceTask,
} from '../types';

const api = axios.create({
  baseURL: '/api',
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('aegis_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export function explainWorkspaceError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    return error.response?.data?.detail || error.message;
  }
  return error instanceof Error ? error.message : 'An unexpected workspace error occurred.';
}

// ── Workspaces & Members ──────────────────────────────────────────────────────

export async function fetchUserWorkspaces(): Promise<Workspace[]> {
  try {
    const { data } = await api.get<Workspace[]>('/workspaces');
    return data || [];
  } catch (err) {
    console.error('Failed to load workspaces:', err);
    return [];
  }
}

export async function createWorkspace(
  name: string,
  slug?: string,
  description?: string,
): Promise<Workspace> {
  const { data } = await api.post<Workspace>('/workspaces', {
    name: name.trim(),
    slug: slug?.trim() || undefined,
    description: description?.trim() || undefined,
  });
  return data;
}

export async function deleteWorkspace(workspaceId: string): Promise<void> {
  await api.delete(`/workspaces/${workspaceId}`);
}

export async function fetchWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
  try {
    const { data } = await api.get<WorkspaceMember[]>(`/workspaces/${workspaceId}/members`);
    return data || [];
  } catch {
    return [];
  }
}

export async function inviteWorkspaceMember(
  workspaceId: string,
  email: string,
  role: WorkspaceAssignableRole,
): Promise<WorkspaceMember> {
  const { data } = await api.post<WorkspaceMember>(`/workspaces/${workspaceId}/members`, {
    email: email.trim().toLowerCase(),
    role,
  });
  return data;
}

export async function updateWorkspaceMemberRole(
  memberId: string,
  role: WorkspaceAssignableRole,
  workspaceId?: string,
): Promise<void> {
  if (workspaceId) {
    await api.patch(`/workspaces/${workspaceId}/members/${memberId}`, { role });
  }
}

export async function removeWorkspaceMember(memberId: string, workspaceId?: string): Promise<void> {
  if (workspaceId) {
    await api.delete(`/workspaces/${workspaceId}/members/${memberId}`);
  }
}

export async function fetchUserInvitations(): Promise<WorkspaceInvitation[]> {
  try {
    const { data } = await api.get<WorkspaceInvitation[]>('/workspaces/invitations');
    return data || [];
  } catch {
    return [];
  }
}

export async function acceptWorkspaceInvitation(invitationId: string): Promise<void> {
  await api.post(`/workspaces/invitations/${invitationId}/accept`);
}

export async function declineWorkspaceInvitation(invitationId: string): Promise<void> {
  await api.post(`/workspaces/invitations/${invitationId}/decline`);
}

// ── Projects & APIs ───────────────────────────────────────────────────────────

export async function fetchWorkspaceProjects(workspaceId: string): Promise<WorkspaceProject[]> {
  const { data } = await api.get<WorkspaceProject[]>(`/workspaces/${workspaceId}/projects`);
  return data || [];
}

export async function createWorkspaceProject(
  workspaceId: string,
  input: { name: string; description?: string },
): Promise<WorkspaceProject> {
  const { data } = await api.post<WorkspaceProject>(`/workspaces/${workspaceId}/projects`, {
    name: input.name.trim(),
    description: input.description?.trim() || undefined,
  });
  return data;
}

export async function updateWorkspaceProject(
  workspaceId: string,
  projectId: string,
  updates: Partial<Pick<WorkspaceProject, 'name' | 'description' | 'status'>>,
): Promise<WorkspaceProject> {
  const { data } = await api.patch<WorkspaceProject>(`/workspaces/${workspaceId}/projects/${projectId}`, updates);
  return data;
}

export async function fetchWorkspaceApis(workspaceId: string): Promise<WorkspaceApi[]> {
  const { data } = await api.get<WorkspaceApi[]>(`/workspaces/${workspaceId}/apis`);
  return data || [];
}

export async function createWorkspaceApi(
  workspaceId: string,
  input: {
    name: string;
    base_url: string;
    environment?: WorkspaceEnvironment;
    custom_environment?: string | null;
    project_id?: string | null;
    project_name?: string | null;
    provider?: string | null;
    category?: string | null;
  },
): Promise<WorkspaceApi> {
  const { data } = await api.post<WorkspaceApi>(`/workspaces/${workspaceId}/apis`, {
    name: input.name.trim(),
    base_url: input.base_url.trim(),
    environment: input.environment || 'development',
    custom_environment: input.custom_environment?.trim() || null,
    project_id: input.project_id || null,
    project_name: input.project_name?.trim() || null,
    provider: input.provider?.trim() || null,
    category: input.category?.trim() || null,
  });
  return data;
}

export async function updateWorkspaceApi(
  workspaceId: string,
  apiId: string,
  updates: Partial<WorkspaceApi>,
): Promise<void> {
  await api.patch(`/workspaces/${workspaceId}/apis/${apiId}`, updates);
}

export async function deleteWorkspaceApi(workspaceId: string, apiId: string): Promise<void> {
  await api.delete(`/workspaces/${workspaceId}/apis/${apiId}`);
}

// ── Incidents ─────────────────────────────────────────────────────────────────

export async function fetchWorkspaceIncidents(workspaceId: string): Promise<WorkspaceIncident[]> {
  const { data } = await api.get<WorkspaceIncident[]>(`/workspaces/${workspaceId}/incidents`);
  return data || [];
}

export async function createWorkspaceIncident(input: {
  workspaceId: string;
  title: string;
  description?: string;
  severity: WorkspaceIncident['severity'];
  apiId?: string;
}): Promise<WorkspaceIncident> {
  const { data } = await api.post<WorkspaceIncident>(`/workspaces/${input.workspaceId}/incidents`, {
    title: input.title.trim(),
    description: input.description?.trim() || undefined,
    severity: input.severity,
    api_id: input.apiId || undefined,
  });
  return data;
}

export async function updateWorkspaceIncidentStatus(
  workspaceId: string,
  incidentId: string,
  status: WorkspaceIncident['status'],
): Promise<WorkspaceIncident> {
  const { data } = await api.patch<WorkspaceIncident>(
    `/workspaces/${workspaceId}/incidents/${incidentId}`,
    { status },
  );
  return data;
}

export async function addWorkspaceIncidentComment(
  workspaceId: string,
  incidentId: string,
  body: string,
): Promise<WorkspaceIncident> {
  const { data } = await api.post<WorkspaceIncident>(
    `/workspaces/${workspaceId}/incidents/${incidentId}/comments`,
    { body: body.trim() },
  );
  return data;
}

// ── Tasks ─────────────────────────────────────────────────────────────────────

export async function fetchWorkspaceTasks(workspaceId: string): Promise<WorkspaceTask[]> {
  const { data } = await api.get<WorkspaceTask[]>(`/workspaces/${workspaceId}/tasks`);
  return data || [];
}

export async function createWorkspaceTask(input: {
  workspaceId: string;
  title: string;
  description?: string;
  priority: WorkspaceTask['priority'];
  assignedTo?: string;
  assignedEmail?: string;
  dueDate?: string;
}): Promise<WorkspaceTask> {
  const { data } = await api.post<WorkspaceTask>(`/workspaces/${input.workspaceId}/tasks`, {
    title: input.title.trim(),
    description: input.description?.trim() || undefined,
    priority: input.priority,
    assigned_to: input.assignedTo || undefined,
    assigned_email: input.assignedEmail || undefined,
    due_date: input.dueDate || undefined,
  });
  return data;
}

export async function updateWorkspaceTaskStatus(
  workspaceId: string,
  taskId: string,
  status: WorkspaceTask['status'],
): Promise<WorkspaceTask> {
  const { data } = await api.patch<WorkspaceTask>(`/workspaces/${workspaceId}/tasks/${taskId}`, {
    status,
  });
  return data;
}

export async function updateWorkspaceTask(
  workspaceId: string,
  taskId: string,
  updates: Partial<WorkspaceTask>,
): Promise<WorkspaceTask> {
  const { data } = await api.patch<WorkspaceTask>(`/workspaces/${workspaceId}/tasks/${taskId}`, updates);
  return data;
}

export async function deleteWorkspaceTask(workspaceId: string, taskId: string): Promise<void> {
  await api.delete(`/workspaces/${workspaceId}/tasks/${taskId}`);
}

export function subscribeToWorkspaceTasks(workspaceId: string, callback: () => void) {
  const timer = setInterval(() => {
    if (workspaceId) callback();
  }, 30_000);
  return () => clearInterval(timer);
}

// ── E2EE Keys & Real-Time Briefing Chat ───────────────────────────────────────

export async function fetchMyE2EEIdentity(): Promise<{ public_key: string | null; encrypted_backup: string | null }> {
  const { data } = await api.get<{ public_key: string | null; encrypted_backup: string | null }>('/workspaces/e2ee/me');
  return data;
}

export async function upsertMyE2EEIdentity(
  publicKey: string,
  encryptedBackup?: string | null,
): Promise<{ public_key: string; has_backup: boolean }> {
  const { data } = await api.put<{ public_key: string; has_backup: boolean }>('/workspaces/e2ee/me', {
    public_key: publicKey,
    ...(encryptedBackup !== undefined ? { encrypted_backup: encryptedBackup } : {}),
  });
  return data;
}

export async function fetchWorkspaceE2EEKeys(workspaceId: string): Promise<WorkspaceKeysResponse> {
  const { data } = await api.get<WorkspaceKeysResponse>(`/workspaces/${workspaceId}/e2ee/keys`);
  return data;
}

export async function uploadWorkspaceE2EEKeys(
  workspaceId: string,
  keyVersion: number,
  envelopes: Array<{
    user_id: string;
    sender_public_key: string;
    wrapped_key: string;
    iv: string;
  }>,
): Promise<void> {
  await api.post(`/workspaces/${workspaceId}/e2ee/keys`, {
    key_version: keyVersion,
    envelopes,
  });
}

export async function fetchWorkspaceMessages(workspaceId: string, after?: string): Promise<WorkspaceMessage[]> {
  const { data } = await api.get<WorkspaceMessage[]>(`/workspaces/${workspaceId}/messages`, {
    params: after ? { after } : undefined,
  });
  return data || [];
}

export interface SendMessagePayload {
  content?: string;
  ciphertext?: string;
  iv?: string;
  key_version?: number;
  encryption_alg?: string;
  is_encrypted?: boolean;
  reply_to_id?: string | null;
}

export async function sendWorkspaceMessage(
  workspaceId: string,
  payloadOrContent: string | SendMessagePayload,
  replyToId?: string | null,
): Promise<WorkspaceMessage> {
  const body: SendMessagePayload =
    typeof payloadOrContent === 'string'
      ? { content: payloadOrContent, reply_to_id: replyToId || undefined }
      : payloadOrContent;
  const { data } = await api.post<WorkspaceMessage>(`/workspaces/${workspaceId}/messages`, body);
  return data;
}

export async function markWorkspaceMessagesRead(workspaceId: string, messageIds?: string[]): Promise<void> {
  await api.post(`/workspaces/${workspaceId}/messages/read`, {
    message_ids: messageIds || [],
  });
}

export async function deleteWorkspaceMessage(workspaceId: string, messageId: string): Promise<void> {
  await api.delete(`/workspaces/${workspaceId}/messages/${messageId}`);
}

export type WorkspaceChatStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface WorkspaceChatHandlers {
  onStatusChange?: (status: WorkspaceChatStatus) => void;
  onPresence?: (onlineUsers: WorkspaceOnlineUser[]) => void;
  onMessage?: (message: WorkspaceMessage, clientTempId?: string) => void;
  onMessageDeleted?: (messageId: string) => void;
  onTyping?: (payload: { user_id: string; email: string; name: string; is_typing: boolean }) => void;
  onReadReceipt?: (payload: { user_id: string; message_ids: string[] }) => void;
  onKeyRequest?: (payload: { user_id: string; public_key?: string }) => void;
  onKeyAvailable?: (payload: { key_version: number; target_user_ids: string[] }) => void;
  onError?: (detail: string, clientTempId?: string) => void;
}

export interface WorkspaceChatSocket {
  sendMessage: (
    payloadOrContent: string | SendMessagePayload,
    options?: { replyToId?: string | null; clientTempId?: string },
  ) => boolean;
  sendTyping: (isTyping: boolean) => boolean;
  sendRead: (messageIds?: string[]) => boolean;
  sendDelete: (messageId: string) => boolean;
  sendKeyRequest: (publicKey: string) => boolean;
  isConnected: () => boolean;
  close: () => void;
}

export function buildWorkspaceWebSocketUrl(
  workspaceId: string,
  token: string,
  loc: Pick<Location, 'protocol' | 'host'> = typeof window !== 'undefined'
    ? window.location
    : { protocol: 'http:', host: 'localhost:3000' },
): string {
  const protocol = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${loc.host}/api/workspaces/${workspaceId}/ws?token=${encodeURIComponent(token)}`;
}

export function createWorkspaceChatSocket(
  workspaceId: string,
  handlers: WorkspaceChatHandlers,
): WorkspaceChatSocket {
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let reconnectAttempts = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const stopTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const connect = () => {
    if (closedByUser) return;
    const token = localStorage.getItem('aegis_token');
    if (!token) {
      handlers.onStatusChange?.('disconnected');
      return;
    }

    handlers.onStatusChange?.(reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    try {
      ws = new WebSocket(buildWorkspaceWebSocketUrl(workspaceId, token));
    } catch {
      handlers.onStatusChange?.('disconnected');
      return;
    }

    ws.onopen = () => {
      reconnectAttempts = 0;
      handlers.onStatusChange?.('connected');
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 25_000);
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        switch (data.type) {
          case 'connected':
          case 'presence':
            handlers.onPresence?.(data.online_users || []);
            break;
          case 'message':
            if (data.message) {
              handlers.onMessage?.(data.message as WorkspaceMessage, data.client_temp_id);
            }
            break;
          case 'message_deleted':
            if (data.message_id) {
              handlers.onMessageDeleted?.(data.message_id);
            }
            break;
          case 'typing':
            handlers.onTyping?.(data);
            break;
          case 'read_receipt':
            handlers.onReadReceipt?.({
              user_id: data.user_id,
              message_ids: data.message_ids || [],
            });
            break;
          case 'e2ee_key_request':
            handlers.onKeyRequest?.({
              user_id: data.user_id,
              public_key: data.public_key,
            });
            break;
          case 'e2ee_key_available':
            handlers.onKeyAvailable?.({
              key_version: data.key_version,
              target_user_ids: data.target_user_ids || [],
            });
            break;
          case 'error':
            handlers.onError?.(data.detail || 'Message failed', data.client_temp_id);
            break;
          default:
            break;
        }
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onclose = (event) => {
      stopTimers();
      if (closedByUser) {
        handlers.onStatusChange?.('disconnected');
        return;
      }
      if (event.code === 4001 || event.code === 4003) {
        handlers.onStatusChange?.('disconnected');
        return;
      }
      reconnectAttempts += 1;
      const delay = Math.min(1000 * 2 ** (reconnectAttempts - 1), 15_000);
      handlers.onStatusChange?.('reconnecting');
      reconnectTimer = setTimeout(connect, delay);
    };
  };

  connect();

  const onBrowserOnline = () => {
    if (!closedByUser && (!ws || ws.readyState !== WebSocket.OPEN)) {
      stopTimers();
      reconnectAttempts = 0;
      connect();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onBrowserOnline);
  }

  const sendPayload = (payload: Record<string, unknown>): boolean => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  };

  return {
    sendMessage: (payloadOrContent, options) => {
      const msgBody: SendMessagePayload =
        typeof payloadOrContent === 'string'
          ? { content: payloadOrContent, reply_to_id: options?.replyToId || undefined }
          : payloadOrContent;
      return sendPayload({
        type: 'message',
        ...msgBody,
        reply_to_id: msgBody.reply_to_id ?? options?.replyToId ?? undefined,
        client_temp_id: options?.clientTempId,
      });
    },
    sendTyping: (isTyping) => sendPayload({ type: 'typing', is_typing: isTyping }),
    sendRead: (messageIds) => sendPayload({ type: 'read', message_ids: messageIds }),
    sendDelete: (messageId) => sendPayload({ type: 'delete', message_id: messageId }),
    sendKeyRequest: (publicKey) => sendPayload({ type: 'e2ee_key_request', public_key: publicKey }),
    isConnected: () => Boolean(ws && ws.readyState === WebSocket.OPEN),
    close: () => {
      closedByUser = true;
      stopTimers();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onBrowserOnline);
      }
      if (ws) {
        ws.close();
        ws = null;
      }
      handlers.onStatusChange?.('disconnected');
    },
  };
}
