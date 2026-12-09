import axios, { AxiosError } from 'axios';
import type {
  AiStatus,
  AiTestResult,
  AlternativesResponse,
  AlternativeScanResult,
  AlternativeScansListResponse,
  ApiCategoryResult,
  ApiComparisonResponse,
  ComparisonRecalculateRequest,
  ComparisonResult,
  Finding,
  HealthStatus,
  HistoryResponse,
  OperationScanRequest,
  Scan,
  ScheduledScanExecution,
  ScheduledWorkspaceScan,
  WorkspaceAnalyticsData,
  SpecAnalysis,
  Visualizations,
} from '../types';

const api = axios.create({
  baseURL: '/api',
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
  timeout: 30_000,
});

export async function listScheduledScans(workspaceId: string): Promise<ScheduledWorkspaceScan[]> {
  const { data } = await api.get<ScheduledWorkspaceScan[]>('/scheduled-scans', {
    params: { workspace_id: workspaceId },
  });
  return data;
}

export async function createScheduledScan(input: {
  workspace_id: string;
  api_id: string;
  name: string;
  url: string;
  cadence: 'daily' | 'weekly' | 'interval';
  timezone_name: string;
  local_time?: string;
  weekday?: number;
  interval_minutes?: number;
}): Promise<void> {
  await api.post('/scheduled-scans', input);
}

export async function setScheduledScanEnabled(id: string, enabled: boolean): Promise<void> {
  await api.patch(`/scheduled-scans/${id}`, undefined, { params: { enabled } });
}

export async function deleteScheduledScan(id: string): Promise<void> {
  await api.delete(`/scheduled-scans/${id}`);
}

export async function runScheduledScanNow(id: string): Promise<{ scan_id: string }> {
  const { data } = await api.post<{ scan_id: string }>(`/scheduled-scans/${id}/run`);
  return data;
}

export async function getScheduledScanExecutions(id: string): Promise<ScheduledScanExecution[]> {
  const { data } = await api.get<ScheduledScanExecution[]>(`/scheduled-scans/${id}/executions`);
  return data;
}

export async function explainFinding(scanId: string, findingId: string): Promise<string> {
  const { data } = await api.post<{ explanation: string }>(`/scans/${scanId}/findings/${findingId}/explain`);
  return data.explanation;
}

export async function getWorkspaceAnalytics(workspaceId: string, filters: { date_from?: string; date_to?: string; severity?: string; scan_status?: string } = {}): Promise<WorkspaceAnalyticsData> {
  const { data } = await api.get<WorkspaceAnalyticsData>(`/workspaces/${workspaceId}/analytics`, { params: filters });
  return data;
}

// Attach the bearer token from localStorage
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('aegis_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// ── Scans ─────────────────────────────────────────────────────────────────────

export async function createScan(
  url: string,
  notes?: string,
  workspaceId?: string | null
): Promise<Scan> {
  const { data } = await api.post<Scan>(
    '/scans',
    {
      url,
      notes,
      workspace_id: workspaceId || undefined,
    },
    { timeout: 45_000 }
  );
  return data;
}

export async function getScan(scanId: string): Promise<Scan> {
  const { data } = await api.get<Scan>(`/scans/${scanId}`, { timeout: 15_000 });
  return data;
}

export async function getFindings(scanId: string): Promise<Finding[]> {
  const { data } = await api.get<Finding[]>(`/scans/${scanId}/findings`);
  return data;
}

export async function getVisualizations(scanId: string): Promise<Visualizations> {
  const { data } = await api.get<Visualizations>(`/scans/${scanId}/visualizations`);
  return data;
}

export function getReportUrl(scanId: string): string {
  return `/api/scans/${scanId}/report`;
}

export async function downloadReport(scanId: string, filenameFallback?: string): Promise<void> {
  let response;
  try {
    response = await api.get<Blob>(`/scans/${scanId}/report`, {
      responseType: 'blob',
      timeout: 30_000,
    });
  } catch (error) {
    if (error instanceof AxiosError && error.response?.data instanceof Blob) {
      try {
        const text = await error.response.data.text();
        const parsed = JSON.parse(text) as { detail?: string };
        if (typeof parsed.detail === 'string' && parsed.detail) {
          throw new Error(parsed.detail);
        }
      } catch (inner) {
        if (inner instanceof Error && inner.message && !(inner instanceof SyntaxError)) {
          throw inner;
        }
      }
    }
    throw error;
  }
  const disposition = String(response.headers['content-disposition'] || '');
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || filenameFallback || `aegis-scan-${scanId.slice(0, 8)}.pdf`;
  const url = window.URL.createObjectURL(response.data);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.URL.revokeObjectURL(url);
  }
}

// ── API Category ──────────────────────────────────────────────────────

export async function getApiCategory(scanId: string): Promise<ApiCategoryResult> {
  const { data } = await api.get<ApiCategoryResult>(`/scans/${scanId}/category`);
  return data;
}

export async function correctApiCategory(
  scanId: string,
  category: string
): Promise<ApiCategoryResult> {
  const { data } = await api.post<ApiCategoryResult>(`/scans/${scanId}/category`, { category });
  return data;
}

export async function listApiCategories(): Promise<string[]> {
  const { data } = await api.get<{ categories: string[] }>('/categories');
  return data.categories;
}

export async function createApiCategory(
  category: string
): Promise<{ category: string; categories: string[]; custom: string[] }> {
  const { data } = await api.post<{ category: string; categories: string[]; custom: string[] }>(
    '/categories',
    { category }
  );
  return data;
}

export async function detectApiCategoryWithAi(scanId: string): Promise<ApiCategoryResult> {
  const { data } = await api.post<ApiCategoryResult>(
    `/scans/${scanId}/category/detect`,
    null,
    { timeout: 75_000 }
  );
  return data;
}

export async function getAiStatus(): Promise<AiStatus> {
  const { data } = await api.get<AiStatus>('/ai/status');
  return data;
}

export async function testAiConnection(): Promise<AiTestResult> {
  const { data } = await api.post<AiTestResult>('/ai/test', null, { timeout: 60_000 });
  return data;
}

// ── Similar APIs & Alternatives ───────────────────────────────────────────────

export async function getAlternatives(scanId: string, limit = 10): Promise<AlternativesResponse> {
  const { data } = await api.get<AlternativesResponse>(`/scans/${scanId}/alternatives`, {
    params: { limit },
    timeout: 65_000,
  });
  return data;
}

export async function discoverAlternatives(scanId: string, limit = 10): Promise<AlternativesResponse> {
  const { data } = await api.post<AlternativesResponse>(`/scans/${scanId}/alternatives/discover`, null, {
    params: { limit },
    timeout: 65_000,
  });
  return data;
}

// ── Alternative API Real Security Scans (Step 3) ─────────────────────────────

export async function scanAlternativeApis(
  scanId: string,
  alternativeIds: string[]
): Promise<AlternativeScansListResponse> {
  const { data } = await api.post<AlternativeScansListResponse>(
    `/scans/${scanId}/alternatives/scan`,
    { alternative_ids: alternativeIds }
  );
  return data;
}

export async function getAlternativeScans(
  scanId: string
): Promise<AlternativeScansListResponse> {
  const { data } = await api.get<AlternativeScansListResponse>(
    `/scans/${scanId}/alternatives/scans`
  );
  return data;
}

export async function getAlternativeScanDetail(
  scanId: string,
  alternativeId: string
): Promise<AlternativeScanResult> {
  const { data } = await api.get<AlternativeScanResult>(
    `/scans/${scanId}/alternatives/scans/${alternativeId}`
  );
  return data;
}

// ── Intelligent API Comparison & Recommendations (Step 4) ───────────────────────

export async function getApiComparison(scanId: string): Promise<ApiComparisonResponse> {
  const { data } = await api.get<ApiComparisonResponse>(`/scans/${scanId}/comparison`);
  return data;
}

export async function recalculateApiComparison(
  scanId: string,
  customWeights?: ComparisonRecalculateRequest
): Promise<ApiComparisonResponse> {
  const { data } = await api.post<ApiComparisonResponse>(
    `/scans/${scanId}/comparison/recalculate`,
    customWeights || null
  );
  return data;
}

export async function getScanHistory(
  limit = 20,
  offset = 0,
  scope: 'my' | 'workspace' = 'workspace',
  workspaceId?: string | null
): Promise<HistoryResponse> {
  const { data } = await api.get<HistoryResponse>('/scans/history', {
    params: { limit, offset, scope, workspace_id: workspaceId || undefined },
  });
  return data;
}

export async function compareScans(
  scanIdA: string,
  scanIdB: string,
): Promise<ComparisonResult> {
  const { data } = await api.post<ComparisonResult>(`/scans/${scanIdA}/compare`, {
    scan_id_a: scanIdA,
    scan_id_b: scanIdB,
  });
  return data;
}

// ── OpenAPI Specs ─────────────────────────────────────────────────────────────

export async function analyzeSpecUrl(url: string): Promise<SpecAnalysis> {
  const form = new FormData();
  form.append('url', url);
  const { data } = await api.post<SpecAnalysis>('/specifications/analyze', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function analyzeSpecFile(file: File): Promise<SpecAnalysis> {
  const form = new FormData();
  form.append('file', file);
  const { data } = await api.post<SpecAnalysis>('/specifications/analyze', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

// ── Health ────────────────────────────────────────────────────────────────────

export async function getHealth(): Promise<HealthStatus> {
  const { data } = await api.get<HealthStatus>('/health');
  return data;
}

// ── Operation Scan ────────────────────────────────────────────────────────────

export async function scanOperation(req: OperationScanRequest): Promise<Scan> {
  const { data } = await api.post<Scan>('/scans/operation', req);
  return data;
}

// ── Error helpers ─────────────────────────────────────────────────────────────

/**
 * Convert any caught error into a human-readable message.
 * For Pydantic validation errors (422) the structured `detail` array is used
 * so the user sees exactly which field failed and why.
 */
export function getErrorMessage(error: unknown): string {
  if (error instanceof AxiosError) {
    if (error.code === 'ECONNABORTED' || error.message?.toLowerCase().includes('timeout')) {
      return 'The request timed out while contacting the server. The scan or service may still be processing in the background.';
    }
    if (error.response?.status === 504) {
      return 'Gateway timeout: the backend server took too long to complete the scan evaluation.';
    }

    const detail = error.response?.data?.detail;

    // Pydantic v2 returns an array of {loc, msg, type} objects
    if (Array.isArray(detail)) {
      return detail
        .map((d: { loc?: (string | number)[]; msg?: string }) => {
          // loc is e.g. ["body", "base_url"] — take the last element as the field name
          const field = d.loc?.filter((s) => s !== 'body').join(' → ');
          const msg = d.msg ?? 'invalid';
          return field ? `${field}: ${msg}` : msg;
        })
        .join('\n');
    }

    if (typeof detail === 'string' && detail) return detail;
    if (error.response?.status === 502 || error.response?.status === 503) {
      return 'This analysis service is temporarily unavailable on the server.';
    }
    return error.message;
  }
  if (error instanceof Error) return error.message;
  return 'An unexpected error occurred.';
}
