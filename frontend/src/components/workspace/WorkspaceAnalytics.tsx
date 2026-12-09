import { useCallback, useEffect, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import toast from 'react-hot-toast';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { getErrorMessage, getWorkspaceAnalytics } from '../../services/api';
import type { WorkspaceAnalyticsData } from '../../types';
import { Badge, Button, EmptyState, Spinner } from '../ui';

export default function WorkspaceAnalytics() {
  const { currentWorkspace } = useWorkspace();
  const [data, setData] = useState<WorkspaceAnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [severity, setSeverity] = useState('');
  const [scanStatus, setScanStatus] = useState('');

  const load = useCallback(async () => {
    if (!currentWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const next = await getWorkspaceAnalytics(currentWorkspace.id, {
        ...(from ? { date_from: `${from}T00:00:00.000Z` } : {}),
        ...(to ? { date_to: `${to}T23:59:59.999Z` } : {}),
        ...(severity ? { severity } : {}),
        ...(scanStatus ? { scan_status: scanStatus } : {}),
      });
      setData(next);
    } catch (err) {
      const message = getErrorMessage(err);
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [currentWorkspace, from, to, severity, scanStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!currentWorkspace) {
    return (
      <EmptyState
        icon={BarChart3}
        title="Select a workplace"
        description="Analytics use data visible to workplace members."
      />
    );
  }

  if (loading && !data) {
    return (
      <div className="flex min-h-40 items-center justify-center">
        <Spinner size="md" label="Loading workplace analytics" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div role="alert" className="aegis-panel flex flex-wrap items-center justify-between gap-3 p-4 text-[12px] text-ink">
        <p className="m-0 text-critical">{error}</p>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    );
  }

  const scansTotal = data?.scans?.total ?? 0;
  const apisTotal = data?.apis?.total ?? 0;
  const incidentsOpen = data?.incidents?.open ?? 0;
  const tasksTotal = data?.tasks?.total ?? 0;

  if (data && !scansTotal && !apisTotal && !incidentsOpen && !tasksTotal) {
    return (
      <EmptyState
        icon={BarChart3}
        title="No workplace data yet"
        description={`Run security scans in ${currentWorkspace.name} or register APIs to populate this analytics dashboard.`}
      />
    );
  }

  const bySeverity = data?.findings?.by_severity ?? {};
  const highAndCritical = (bySeverity.high || 0) + (bySeverity.critical || 0);
  const avgScore = data?.scans?.average_score;
  const avgCoverage = data?.scans?.average_coverage;
  const automationRate = data?.automation?.success_rate;
  const trend = data?.scans?.trend ?? [];

  const metrics: Array<[string, string | number]> = [
    ['Registered APIs', apisTotal],
    ['Completed scans', data?.scans?.completed ?? 0],
    ['Failed scans', data?.scans?.failed ?? 0],
    ['Average security score', avgScore == null ? 'Unassessed' : `${avgScore.toFixed(1)}/100`],
    ['Average assessment coverage', avgCoverage == null ? 'Unassessed' : `${avgCoverage.toFixed(1)}%`],
    ['High and critical findings', highAndCritical],
    ['Open incidents', incidentsOpen],
    [
      'Scheduled scan success',
      automationRate == null ? 'No scheduled runs' : `${(automationRate * 100).toFixed(0)}%`,
    ],
    ['Open tasks', data?.tasks?.open ?? 0],
  ];

  return (
    <section aria-label="Workspace analytics" className="space-y-4">
      <div className="aegis-panel flex flex-wrap items-end gap-3 p-4">
        <label htmlFor="analytics-date-from" className="aegis-label">
          From
          <input
            id="analytics-date-from"
            name="analytics-date-from"
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            className="mt-1 block min-h-9 rounded-lg border border-line-strong bg-canvas px-2.5 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
          />
        </label>
        <label htmlFor="analytics-date-to" className="aegis-label">
          To
          <input
            id="analytics-date-to"
            name="analytics-date-to"
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            className="mt-1 block min-h-9 rounded-lg border border-line-strong bg-canvas px-2.5 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
          />
        </label>
        <label htmlFor="analytics-severity" className="aegis-label">
          Finding severity
          <select
            id="analytics-severity"
            name="analytics-severity"
            value={severity}
            onChange={(event) => setSeverity(event.target.value)}
            className="mt-1 block min-h-9 rounded-lg border border-line-strong bg-canvas px-2.5 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
          >
            <option value="">All</option>
            {['critical', 'high', 'medium', 'low', 'informational'].map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="analytics-scan-status" className="aegis-label">
          Scan status
          <select
            id="analytics-scan-status"
            name="analytics-scan-status"
            value={scanStatus}
            onChange={(event) => setScanStatus(event.target.value)}
            className="mt-1 block min-h-9 rounded-lg border border-line-strong bg-canvas px-2.5 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
          >
            <option value="">All</option>
            {['completed', 'failed', 'running', 'pending'].map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <Button variant="secondary" size="sm" disabled={loading} onClick={() => void load()}>
          Refresh
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {metrics.map(([label, value]) => (
          <div key={label} className="aegis-panel p-4">
            <p className="m-0 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">{label}</p>
            <p className="mt-2 mb-0 font-display text-xl font-semibold text-ink">{value}</p>
          </div>
        ))}
      </div>

      <div className="aegis-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 font-display text-sm font-semibold text-ink">Security score trend</h2>
          <Badge variant="default">Score and coverage shown</Badge>
        </div>
        {trend.length > 0 ? (
          <div className="mt-4 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trend}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-line)" vertical={false} />
                <XAxis
                  dataKey="date"
                  tick={{ fill: 'var(--color-muted)', fontSize: 10, fontFamily: 'var(--font-mono)' }}
                  axisLine={{ stroke: 'var(--color-line)' }}
                  tickLine={false}
                />
                <YAxis
                  domain={[0, 100]}
                  tick={{ fill: 'var(--color-muted)', fontSize: 10, fontFamily: 'var(--font-mono)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    background: 'var(--color-paper)',
                    border: '1px solid var(--color-line-strong)',
                    borderRadius: '8px',
                    color: 'var(--color-ink)',
                    fontSize: '12px',
                    fontFamily: 'var(--font-mono)',
                  }}
                  labelStyle={{ color: 'var(--color-muted)' }}
                />
                <Line
                  type="monotone"
                  dataKey="average_score"
                  stroke="var(--color-forest)"
                  strokeWidth={2}
                  name="Average score"
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="average_coverage"
                  stroke="var(--aegis-high-fg)"
                  strokeWidth={2}
                  name="Assessment coverage"
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="mt-3 mb-0 text-sm text-muted">No completed scan scores in this date range.</p>
        )}
      </div>

      <div className="aegis-panel p-4">
        <h2 className="m-0 font-display text-sm font-semibold text-ink">Policy alignment</h2>
        <p className="mt-2 mb-0 text-sm text-muted">
          {data?.policy?.compliance_rate == null
            ? 'No conclusive policy assessments yet.'
            : `${(data.policy.compliance_rate * 100).toFixed(1)}% compliant`}{' '}
          · {data?.policy?.inconclusive ?? 0} inconclusive · technical control assessment, not certification.
        </p>
      </div>

      {(data?.data_limitations ?? []).map((limitation) => (
        <p key={limitation} className="m-0 text-xs text-muted">
          {limitation}
        </p>
      ))}
    </section>
  );
}
