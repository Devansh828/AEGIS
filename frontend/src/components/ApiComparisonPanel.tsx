import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  Info,
  ListChecks,
  RotateCw,
  Scale,
  SlidersHorizontal,
  Trophy,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import toast from 'react-hot-toast';
import { getApiComparison, recalculateApiComparison } from '../services/api';
import type { ApiComparisonResponse, ComparedAlternative, ComparisonRecalculateRequest } from '../types';
import { Badge, Button, Spinner, Tabs } from './ui';

interface ApiComparisonPanelProps {
  scanId: string;
  scanStatus: string;
  refreshKey?: number;
}

type MatrixFilter = 'all' | 'results' | 'pending';
type MatrixSort = 'recommended' | 'score' | 'relevance';

const VECTOR_KEYS = [
  { key: 'tls', label: 'TLS', max: 30 },
  { key: 'headers', label: 'Headers', max: 20 },
  { key: 'leakage', label: 'Leakage', max: 25 },
  { key: 'reputation', label: 'Reputation', max: 25 },
] as const;

interface WeightState {
  security_weight: number;
  relevance_weight: number;
  compatibility_weight: number;
  pricing_weight: number;
  completeness_weight: number;
}

const DEFAULT_WEIGHT_STATE: WeightState = {
  security_weight: 40,
  relevance_weight: 25,
  compatibility_weight: 20,
  pricing_weight: 10,
  completeness_weight: 5,
};

const WEIGHT_PRESETS: Array<{ label: string; weights: WeightState }> = [
  {
    label: 'AEGIS Default',
    weights: { security_weight: 40, relevance_weight: 25, compatibility_weight: 20, pricing_weight: 10, completeness_weight: 5 },
  },
  {
    label: 'Security First',
    weights: { security_weight: 60, relevance_weight: 15, compatibility_weight: 15, pricing_weight: 5, completeness_weight: 5 },
  },
  {
    label: 'Drop-in Fit',
    weights: { security_weight: 25, relevance_weight: 35, compatibility_weight: 30, pricing_weight: 5, completeness_weight: 5 },
  },
  {
    label: 'Balanced',
    weights: { security_weight: 20, relevance_weight: 20, compatibility_weight: 20, pricing_weight: 20, completeness_weight: 20 },
  },
];

function hasUsableResult(alternative: ComparedAlternative) {
  return alternative.assessment_score != null || alternative.assessment_coverage > 0;
}

function resultLabel(alternative: ComparedAlternative) {
  if (alternative.scan_status === 'not_assessed') return 'Not assessed';
  if (alternative.scan_status === 'endpoint_unverified') return 'Endpoint unverified';
  if (alternative.scan_status === 'failed') return 'Scan failed';
  if (alternative.scan_status === 'not_tested_auth_required') {
    return alternative.assessment_score != null ? 'Assessed · auth-gated' : 'Login required';
  }
  if (alternative.assessment_score != null) return 'Assessed';
  if (alternative.assessment_coverage > 0) return 'Partial results';
  return 'No score available';
}

function compatibilityBadgeVariant(level: ComparedAlternative['compatibility_level']) {
  if (level === 'high') return 'success' as const;
  if (level === 'partial') return 'info' as const;
  if (level === 'low') return 'warning' as const;
  return 'neutral' as const;
}

function ScoreChartTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload: { name: string; provider: string; score: number | null; coverage: number; isBaseline: boolean } }>;
}) {
  if (!active || !payload?.length) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-lg border border-line-strong bg-paper px-3 py-2 shadow-[var(--shadow-overlay)]">
      <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
        {item.isBaseline ? 'Baseline target' : item.provider}
      </p>
      <p className="mt-1 font-display text-[14px] font-bold tabular-nums text-ink">
        {item.score != null ? `${item.score.toFixed(1)} / 100` : 'No score'}
      </p>
      <p className="font-mono text-[10.5px] text-muted tabular-nums">
        {item.coverage.toFixed(0)}% evidence coverage
      </p>
    </div>
  );
}

function FindingsBarTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-line-strong bg-paper px-3 py-2 shadow-[var(--shadow-overlay)]">
      <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-ink">{label}</p>
      <div className="mt-1.5 space-y-0.5 font-mono text-[11px] tabular-nums">
        {payload.map((entry) => (
          <div key={entry.name} className="flex items-center justify-between gap-4">
            <span className="capitalize text-muted">{entry.name}</span>
            <span className="font-semibold text-ink">{entry.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ApiComparisonPanel({
  scanId,
  scanStatus,
  refreshKey = 0,
}: ApiComparisonPanelProps) {
  const [data, setData] = useState<ApiComparisonResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<MatrixFilter>('all');
  const [sortBy, setSortBy] = useState<MatrixSort>('recommended');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState('matrix');
  const [weights, setWeights] = useState<WeightState>(DEFAULT_WEIGHT_STATE);

  const syncWeightsFromData = useCallback((res: ApiComparisonResponse) => {
    const w = res.summary?.weights_applied;
    if (!w) return;
    setWeights({
      security_weight: Math.round((w.security_performance ?? 0.4) * 100),
      relevance_weight: Math.round((w.functional_relevance ?? 0.25) * 100),
      compatibility_weight: Math.round((w.compatibility ?? 0.2) * 100),
      pricing_weight: Math.round((w.verified_pricing ?? 0.1) * 100),
      completeness_weight: Math.round((w.evidence_completeness ?? 0.05) * 100),
    });
  }, []);

  const loadComparison = useCallback(async (forceRecalculate = false) => {
    if (scanStatus !== 'completed' && scanStatus !== 'failed') return;
    setIsLoading(true);
    setError(null);
    try {
      const response = forceRecalculate
        ? await recalculateApiComparison(scanId)
        : await getApiComparison(scanId);
      setData(response);
      syncWeightsFromData(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the comparison.');
    } finally {
      setIsLoading(false);
    }
  }, [scanId, scanStatus, syncWeightsFromData]);

  useEffect(() => {
    void loadComparison(refreshKey > 0);
  }, [loadComparison, refreshKey]);

  const handleRecalculate = async (customWeights?: ComparisonRecalculateRequest) => {
    setIsRecalculating(true);
    try {
      const response = await recalculateApiComparison(scanId, customWeights);
      setData(response);
      syncWeightsFromData(response);
      toast.success(customWeights ? 'Rankings recalculated with updated weights.' : 'Comparison updated.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update the comparison.');
    } finally {
      setIsRecalculating(false);
    }
  };

  const handleApplyWeights = () => {
    const total =
      weights.security_weight +
      weights.relevance_weight +
      weights.compatibility_weight +
      weights.pricing_weight +
      weights.completeness_weight;
    if (total <= 0) {
      toast.error('At least one priority weight must be greater than zero.');
      return;
    }
    const payload: ComparisonRecalculateRequest = {
      security_weight: Number((weights.security_weight / total).toFixed(4)),
      relevance_weight: Number((weights.relevance_weight / total).toFixed(4)),
      compatibility_weight: Number((weights.compatibility_weight / total).toFixed(4)),
      pricing_weight: Number((weights.pricing_weight / total).toFixed(4)),
      completeness_weight: Number((weights.completeness_weight / total).toFixed(4)),
    };
    void handleRecalculate(payload);
  };

  const alternatives = useMemo(() => {
    if (!data) return [];
    const filtered = data.alternatives.filter(
      (item) => filter === 'all' || (filter === 'results' ? hasUsableResult(item) : !hasUsableResult(item)),
    );
    const list = [...filtered];
    if (sortBy === 'score') {
      list.sort((a, b) => (b.assessment_score ?? -1) - (a.assessment_score ?? -1));
    } else if (sortBy === 'relevance') {
      list.sort((a, b) => b.relevance_score - a.relevance_score);
    }
    return list;
  }, [data, filter, sortBy]);

  if (scanStatus !== 'completed' && scanStatus !== 'failed') return null;
  const best = data?.alternatives.find((item) => item.id === data.summary.best_match_id);
  const totalWeightPoints =
    weights.security_weight +
    weights.relevance_weight +
    weights.compatibility_weight +
    weights.pricing_weight +
    weights.completeness_weight;

  const matrixContent = data ? (
    data.alternatives.length === 0 ? (
      <div className="flex flex-col items-center justify-center gap-2 rounded-[12px] border border-line bg-canvas px-6 py-10 text-center">
        <strong className="font-display text-[14.5px] font-semibold text-ink">
          No comparable alternatives to evaluate yet
        </strong>
        <p className="max-w-md text-[12.5px] text-muted">
          Select a category or discover candidate APIs in the section above to compare security scores, vectors, and
          findings against {data.baseline.name}.
        </p>
      </div>
    ) : (
    <div className="space-y-4">
      {/* Filter + Sort Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-[9px] border border-line bg-canvas p-1" role="group" aria-label="Filter comparison results">
          {(
            [
              { key: 'all', label: 'All', count: data.alternatives.length },
              { key: 'results', label: 'With results', count: data.alternatives.filter(hasUsableResult).length },
              { key: 'pending', label: 'No result', count: data.alternatives.filter((item) => !hasUsableResult(item)).length },
            ] as const
          ).map((item) => {
            const active = filter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item.key)}
                className={`inline-flex min-h-8 items-center gap-1.5 rounded-[6px] px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                  active ? 'bg-ink text-canvas' : 'text-muted hover:bg-elevated hover:text-ink'
                }`}
              >
                <span>{item.label}</span>
                <span className={active ? 'opacity-80' : 'text-muted'}>{item.count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-muted">Sort</span>
          <div className="inline-flex items-center gap-1 rounded-[9px] border border-line bg-canvas p-1" role="group" aria-label="Sort alternatives">
            {(
              [
                { key: 'recommended', label: 'Recommended' },
                { key: 'score', label: 'Security score' },
                { key: 'relevance', label: 'Relevance' },
              ] as const
            ).map((option) => {
              const active = sortBy === option.key;
              return (
                <button
                  key={option.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSortBy(option.key)}
                  className={`inline-flex min-h-8 items-center rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                    active ? 'bg-paper text-ink shadow-xs border border-line' : 'text-muted hover:text-ink'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {alternatives.length === 0 ? (
        <div className="rounded-[12px] border border-line bg-canvas px-6 py-10 text-center">
          <strong className="block font-display text-[14px] font-semibold text-ink">
            No options in this view
          </strong>
          <p className="mt-1 text-[12.5px] text-muted">
            Switch the filter above to inspect assessed or pending APIs.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[12px] border border-line bg-paper">
          <table className="w-full min-w-[820px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-line bg-canvas">
                <th scope="col" className="px-4 py-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                  API &amp; verdict
                </th>
                <th scope="col" className="px-4 py-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                  Security score
                </th>
                <th scope="col" className="px-4 py-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                  Vs. current
                </th>
                <th scope="col" className="px-4 py-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                  Vector posture
                </th>
                <th scope="col" className="px-4 py-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                  Compatibility &amp; pricing
                </th>
                <th scope="col" className="px-4 py-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                  Evidence
                </th>
                <th scope="col" className="w-12 px-3 py-3">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {/* Pinned Baseline Row */}
              <tr className="bg-elevated/60">
                <td className="px-4 py-3.5 align-middle">
                  <div className="flex items-center gap-2">
                    <strong className="font-display text-[14px] font-semibold text-ink">
                      {data.baseline.name}
                    </strong>
                    <Badge variant="neutral" size="xs">
                      Current target
                    </Badge>
                  </div>
                  <small className="mt-0.5 block font-mono text-[11px] text-muted">
                    {data.baseline.hostname}
                  </small>
                </td>
                <td className="px-4 py-3.5 align-middle">
                  <span className="font-mono text-[14px] font-bold tabular-nums text-ink">
                    {data.baseline.assessment_score == null ? '—' : `${data.baseline.assessment_score.toFixed(0)}/100`}
                  </span>
                  <small className="mt-0.5 block font-mono text-[10.5px] text-muted tabular-nums">
                    {data.baseline.assessment_coverage.toFixed(0)}% coverage
                  </small>
                </td>
                <td className="px-4 py-3.5 align-middle font-mono text-[12px] text-muted">
                  Baseline
                </td>
                <td className="px-4 py-3.5 align-middle">
                  <div className="grid w-36 grid-cols-4 gap-1.5" aria-label="Baseline vector scores">
                    {VECTOR_KEYS.map((v) => {
                      const vec = data.baseline.vector_scores?.[v.key];
                      const pct = vec ? Math.min(100, Math.round((vec.earned / (vec.max || v.max)) * 100)) : 0;
                      return (
                        <div key={v.key} title={`${v.label}: ${vec?.earned ?? 0}/${vec?.max ?? v.max} pts`}>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                            <div className="h-full rounded-full bg-ink/70" style={{ width: `${pct}%` }} />
                          </div>
                          <span className="mt-1 block font-mono text-[9px] text-muted">{v.label.slice(0, 3)}</span>
                        </div>
                      );
                    })}
                  </div>
                </td>
                <td className="px-4 py-3.5 align-middle">
                  <span className="font-mono text-[11px] text-muted">{data.baseline.category}</span>
                </td>
                <td className="px-4 py-3.5 align-middle">
                  <span className="font-mono text-[11px] font-semibold text-ink tabular-nums">
                    {data.baseline.passed_checks} pass · {data.baseline.failed_checks} fail
                  </span>
                </td>
                <td className="px-3 py-3.5" />
              </tr>

              {/* Alternatives Rows */}
              {alternatives.map((alternative: ComparedAlternative) => {
                const hasResult = hasUsableResult(alternative);
                const status = resultLabel(alternative);
                const expanded = expandedId === alternative.id;
                const isBest = data.summary.best_match_id === alternative.id;

                return (
                  <Fragment key={alternative.id}>
                    <tr
                      className={`transition-colors hover:bg-elevated/35 ${
                        isBest ? 'bg-safe/5' : !hasResult ? 'opacity-80' : ''
                      }`}
                    >
                      <td className="px-4 py-3.5 align-middle">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <strong className="font-display text-[14px] font-semibold text-ink">
                            {alternative.provider_name}
                          </strong>
                          {isBest ? (
                            <Badge variant="success" size="xs">
                              Best match
                            </Badge>
                          ) : null}
                        </div>
                        <small className="mt-0.5 block font-mono text-[11px] text-muted">
                          {alternative.api_name}
                        </small>
                        <span className="mt-1 inline-block font-mono text-[10.5px] font-medium text-forest">
                          {alternative.recommendation_label}
                        </span>
                      </td>

                      <td className="px-4 py-3.5 align-middle">
                        {alternative.assessment_score != null ? (
                          <div className="space-y-1">
                            <span className="font-mono text-[14px] font-bold tabular-nums text-ink">
                              {alternative.assessment_score.toFixed(0)}/100
                            </span>
                            <div className="h-1 w-20 overflow-hidden rounded-full bg-line" aria-hidden="true">
                              <div
                                className="h-full rounded-full bg-forest"
                                style={{ width: `${Math.min(100, Math.max(0, alternative.assessment_score))}%` }}
                              />
                            </div>
                            <small className="block font-mono text-[10.5px] text-muted tabular-nums">
                              {alternative.assessment_coverage.toFixed(0)}% coverage
                            </small>
                          </div>
                        ) : (
                          <span className="font-mono text-[12px] text-muted">—</span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-middle">
                        {alternative.score_difference == null ? (
                          <span className="font-mono text-[12px] text-muted">—</span>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-0.5 rounded-[6px] border px-2 py-0.5 font-mono text-[11.5px] font-bold tabular-nums ${
                              alternative.score_difference > 0
                                ? 'border-safe/30 bg-safe/10 text-safe'
                                : alternative.score_difference < 0
                                  ? 'border-critical/30 bg-critical/10 text-critical'
                                  : 'border-line bg-elevated text-muted'
                            }`}
                          >
                            {alternative.score_difference > 0 ? (
                              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                            ) : alternative.score_difference < 0 ? (
                              <ArrowDownRight className="h-3 w-3" aria-hidden="true" />
                            ) : null}
                            {alternative.score_difference > 0 ? '+' : ''}
                            {alternative.score_difference.toFixed(1)}
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-middle">
                        {hasResult ? (
                          <div className="grid w-36 grid-cols-4 gap-1.5" aria-label="Alternative vector posture">
                            {VECTOR_KEYS.map((v) => {
                              const vec = alternative.vector_scores?.[v.key];
                              const pct = vec ? Math.min(100, Math.round((vec.earned / (vec.max || v.max)) * 100)) : 0;
                              const diff = alternative.vector_differences?.[v.key];
                              const barColor =
                                diff != null && diff > 0
                                  ? 'bg-safe'
                                  : diff != null && diff < 0
                                    ? 'bg-medium'
                                    : 'bg-info';
                              return (
                                <div
                                  key={v.key}
                                  title={`${v.label}: ${vec?.earned ?? 0}/${vec?.max ?? v.max} pts${diff != null ? ` (${diff >= 0 ? '+' : ''}${diff.toFixed(1)} vs baseline)` : ''}`}
                                >
                                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                                    <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                                  </div>
                                  <span className="mt-1 block font-mono text-[9px] text-muted">{v.label.slice(0, 3)}</span>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="font-mono text-[11px] text-muted">—</span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-middle">
                        <Badge variant={compatibilityBadgeVariant(alternative.compatibility_level)} size="xs">
                          {alternative.compatibility_level === 'unknown'
                            ? 'Unknown fit'
                            : `${alternative.compatibility_level} match`}
                        </Badge>
                        <small className="mt-1 block max-w-[200px] leading-snug text-[11.5px] text-muted">
                          {alternative.pricing_model || 'Pricing unverified'}
                        </small>
                      </td>

                      <td className="px-4 py-3.5 align-middle">
                        <span
                          className={`font-mono text-[11px] font-semibold ${
                            hasResult ? 'text-safe' : 'text-muted'
                          }`}
                        >
                          {status}
                        </span>
                        {alternative.composite_score != null ? (
                          <small className="mt-0.5 block font-mono text-[10.5px] text-muted tabular-nums">
                            Weighted {alternative.composite_score.toFixed(0)}/100
                          </small>
                        ) : null}
                      </td>

                      <td className="px-3 py-3.5 align-middle text-right">
                        <button
                          type="button"
                          aria-label={`${expanded ? 'Hide' : 'Show'} details for ${alternative.provider_name}`}
                          aria-expanded={expanded}
                          onClick={() => setExpandedId(expanded ? null : alternative.id)}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-paper text-muted transition-colors hover:bg-elevated hover:text-ink"
                        >
                          <ChevronDown
                            className={`h-4 w-4 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                      </td>
                    </tr>

                    {expanded ? (
                      <tr className="bg-canvas">
                        <td colSpan={7} className="px-5 py-5">
                          <div className="space-y-4">
                            <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                              <p className="max-w-3xl text-[13px] leading-relaxed text-ink">
                                {alternative.summary_explanation}
                              </p>
                              <span className="shrink-0 font-mono text-[11px] text-muted">
                                Coverage status: <strong className="text-ink uppercase">{alternative.coverage_status}</strong>
                              </span>
                            </div>

                            {/* 4-Vector Delta Cards */}
                            {hasResult ? (
                              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                                {VECTOR_KEYS.map((v) => {
                                  const altVec = alternative.vector_scores?.[v.key];
                                  const baseVec = data.baseline.vector_scores?.[v.key];
                                  const diff = alternative.vector_differences?.[v.key];
                                  return (
                                    <div key={v.key} className="rounded-[10px] border border-line bg-paper p-3">
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                                          {v.label}
                                        </span>
                                        {diff != null ? (
                                          <span
                                            className={`font-mono text-[10.5px] font-bold tabular-nums ${
                                              diff > 0 ? 'text-safe' : diff < 0 ? 'text-critical' : 'text-muted'
                                            }`}
                                          >
                                            {diff > 0 ? '+' : ''}
                                            {diff.toFixed(1)}
                                          </span>
                                        ) : null}
                                      </div>
                                      <p className="mt-1.5 font-mono text-[14px] font-bold tabular-nums text-ink">
                                        {altVec?.earned?.toFixed(0) ?? '—'}
                                        <span className="text-[11px] font-normal text-muted">
                                          /{altVec?.max ?? v.max}
                                        </span>
                                      </p>
                                      <p className="mt-0.5 font-mono text-[10px] text-muted tabular-nums">
                                        Baseline: {baseVec?.earned?.toFixed(0) ?? '—'}/{baseVec?.max ?? v.max}
                                      </p>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : null}

                            {/* Strengths, Weaknesses, Verification Checklist */}
                            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                              {alternative.strengths.length > 0 ? (
                                <div className="rounded-[10px] border border-safe/25 bg-safe/5 p-3.5">
                                  <span className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-safe">
                                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    Strengths
                                  </span>
                                  <ul className="mt-2 space-y-1.5 text-[12px] text-ink/90">
                                    {alternative.strengths.slice(0, 3).map((item) => (
                                      <li key={item}>• {item}</li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}

                              {alternative.weaknesses.length > 0 || alternative.warnings.length > 0 ? (
                                <div className="rounded-[10px] border border-medium/25 bg-medium/5 p-3.5">
                                  <span className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-medium">
                                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                    Limitations &amp; caveats
                                  </span>
                                  <ul className="mt-2 space-y-1.5 text-[12px] text-ink/90">
                                    {[...alternative.weaknesses, ...alternative.warnings].slice(0, 3).map((item) => (
                                      <li key={item}>• {item}</li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}

                              {alternative.verification_checklist.length > 0 || !hasResult ? (
                                <div className="rounded-[10px] border border-line bg-paper p-3.5">
                                  <span className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-ink">
                                    <ListChecks className="h-3.5 w-3.5 text-forest" aria-hidden="true" />
                                    Next verification steps
                                  </span>
                                  <ul className="mt-2 space-y-1.5 text-[12px] text-muted">
                                    {alternative.verification_checklist.length > 0 ? (
                                      alternative.verification_checklist.slice(0, 3).map((item) => (
                                        <li key={item}>• {item}</li>
                                      ))
                                    ) : (
                                      <li>• Assess this verified endpoint above to compare its security score with {data.baseline.name}.</li>
                                    )}
                                  </ul>
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
    )
  ) : null;

  const chartsContent = data ? (
    data.chart_data.scores_bar.length <= 1 ? (
      <div className="flex flex-col items-center justify-center gap-3 rounded-[12px] border border-line bg-canvas px-6 py-12 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-[12px] border border-line bg-paper text-forest">
          <BarChart3 className="h-5 w-5" aria-hidden="true" />
        </span>
        <div>
          <strong className="block font-display text-[15px] font-semibold text-ink">
            Visual benchmarks unlock after scanning candidates
          </strong>
          <p className="mt-1 max-w-md text-[13px] text-muted">
            Assess at least one comparable API in the discovery panel above to view score, vector, and severity
            comparison charts against {data.baseline.name}.
          </p>
        </div>
      </div>
    ) : (
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Overall Security Score Chart */}
        <div className="rounded-[12px] border border-line bg-canvas p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-forest">
                Score comparison
              </p>
              <h3 className="font-display text-[15px] font-semibold text-ink">
                Security score (0–100)
              </h3>
            </div>
            <span className="font-mono text-[10.5px] text-muted">Baseline vs assessed</span>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.chart_data.scores_bar} margin={{ top: 8, right: 12, left: -16, bottom: 8 }}>
                <CartesianGrid strokeDasharray="2 4" stroke="var(--color-line)" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fill: 'var(--color-muted)', fontSize: 10.5, fontFamily: 'var(--font-mono)' }}
                  axisLine={{ stroke: 'var(--color-line)' }}
                  tickLine={false}
                />
                <YAxis
                  domain={[0, 100]}
                  tick={{ fill: 'var(--color-muted)', fontSize: 10.5, fontFamily: 'var(--font-mono)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<ScoreChartTooltip />} cursor={{ fill: 'var(--color-elevated)' }} />
                <Bar dataKey="score" maxBarSize={44} radius={[6, 6, 0, 0]} isAnimationActive={false}>
                  {data.chart_data.scores_bar.map((entry) => (
                    <Cell
                      key={entry.name}
                      fill={entry.isBaseline ? 'var(--aegis-info-fg)' : 'var(--aegis-safe-fg)'}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Severity Distribution Stacked Chart */}
        <div className="rounded-[12px] border border-line bg-canvas p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-forest">
                Exposure profile
              </p>
              <h3 className="font-display text-[15px] font-semibold text-ink">
                Findings by severity
              </h3>
            </div>
            <span className="font-mono text-[10.5px] text-muted">Lower is safer</span>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.chart_data.findings_bar} margin={{ top: 8, right: 12, left: -16, bottom: 8 }}>
                <CartesianGrid strokeDasharray="2 4" stroke="var(--color-line)" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fill: 'var(--color-muted)', fontSize: 10.5, fontFamily: 'var(--font-mono)' }}
                  axisLine={{ stroke: 'var(--color-line)' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: 'var(--color-muted)', fontSize: 10.5, fontFamily: 'var(--font-mono)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<FindingsBarTooltip />} cursor={{ fill: 'var(--color-elevated)' }} />
                <Legend wrapperStyle={{ fontSize: '11px', fontFamily: 'var(--font-mono)' }} />
                <Bar dataKey="critical" maxBarSize={44} stackId="sev" fill="var(--aegis-critical-fg)" isAnimationActive={false} />
                <Bar dataKey="high" maxBarSize={44} stackId="sev" fill="var(--aegis-high-fg)" isAnimationActive={false} />
                <Bar dataKey="medium" maxBarSize={44} stackId="sev" fill="var(--aegis-medium-fg)" isAnimationActive={false} />
                <Bar dataKey="low" maxBarSize={44} stackId="sev" fill="var(--aegis-info-fg)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    )
  ) : null;

  const weightsContent = data ? (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[13px] text-muted">
            Adjust how AEGIS balances security posture versus functional compatibility and pricing when ranking
            assessed APIs.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {WEIGHT_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => setWeights(preset.weights)}
              className="inline-flex min-h-8 items-center rounded-[8px] border border-line bg-canvas px-2.5 py-1 text-[11.5px] font-medium text-ink transition-colors hover:border-line-strong hover:bg-elevated"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {(
          [
            { key: 'security_weight', label: 'Security posture', desc: 'Score & critical checks' },
            { key: 'relevance_weight', label: 'Functional relevance', desc: 'Capability & domain fit' },
            { key: 'compatibility_weight', label: 'Compatibility', desc: 'Auth & schema alignment' },
            { key: 'pricing_weight', label: 'Verified pricing', desc: 'Transparent cost model' },
            { key: 'completeness_weight', label: 'Evidence depth', desc: 'Probe coverage %' },
          ] as const
        ).map((item) => {
          const val = weights[item.key];
          const normalizedPct = totalWeightPoints > 0 ? Math.round((val / totalWeightPoints) * 100) : 0;
          return (
            <label
              key={item.key}
              htmlFor={`weight-slider-${item.key}`}
              className="flex flex-col justify-between gap-2.5 rounded-[12px] border border-line bg-canvas p-3.5"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-ink">{item.label}</span>
                  <span className="font-mono text-[12px] font-bold tabular-nums text-forest">
                    {normalizedPct}%
                  </span>
                </div>
                <span className="mt-0.5 block text-[11px] text-muted">{item.desc}</span>
              </div>
              <input
                id={`weight-slider-${item.key}`}
                name={`weight-${item.key}`}
                type="range"
                min={0}
                max={100}
                step={5}
                value={val}
                onChange={(e) =>
                  setWeights((prev) => ({
                    ...prev,
                    [item.key]: Number(e.target.value),
                  }))
                }
                className="w-full accent-[var(--color-forest)] cursor-pointer"
              />
            </label>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <span className="font-mono text-[11.5px] text-muted">
          Weights are automatically normalized to 100% upon recalculation.
        </span>
        <Button
          variant="primary"
          size="sm"
          disabled={isRecalculating || totalWeightPoints <= 0}
          onClick={handleApplyWeights}
          leftIcon={<SlidersHorizontal className="h-3.5 w-3.5" />}
        >
          {isRecalculating ? 'Recalculating…' : 'Recalculate rankings'}
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <section className="aegis-panel overflow-hidden" aria-label="API comparison">
      {/* Panel Header */}
      <div className="aegis-panel-head flex-wrap">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-line bg-paper text-forest">
            <Scale className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="aegis-eyebrow">Evidence comparison</p>
            <h2 className="mt-0.5 font-display text-[17px] font-semibold tracking-tight text-ink">
              Which option fits best?
            </h2>
          </div>
        </div>

        <Button
          variant="secondary"
          size="sm"
          disabled={isLoading || isRecalculating}
          onClick={() => void handleRecalculate()}
          leftIcon={<RotateCw className={`h-3.5 w-3.5 ${isRecalculating ? 'animate-spin' : ''}`} />}
        >
          {isRecalculating ? 'Updating…' : 'Update comparison'}
        </Button>
      </div>

      {isLoading && !data ? (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center text-[13px] text-muted">
          <Spinner size="md" label="Loading comparison" />
          <span>Preparing head-to-head evidence…</span>
        </div>
      ) : null}

      {error && !data ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-3 px-6 py-10 text-center text-[13px] text-critical"
        >
          <span>{error}</span>
          <Button variant="secondary" size="xs" onClick={() => void loadComparison()}>
            Try again
          </Button>
        </div>
      ) : null}

      {data ? (
        <>
          {/* Verdict Spotlight Banner */}
          <div className="border-b border-line bg-canvas/70 p-5">
            <div
              className={`flex flex-col gap-4 rounded-[14px] border p-5 lg:flex-row lg:items-center lg:justify-between ${
                best ? 'border-safe/35 bg-safe/8' : 'border-line bg-paper'
              }`}
            >
              <div className="flex min-w-0 items-start gap-3.5">
                <span
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border ${
                    best
                      ? 'border-safe/30 bg-paper text-safe'
                      : 'border-line bg-elevated text-forest'
                  }`}
                >
                  <Trophy className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-forest">
                    {best ? 'Best verified alternative' : 'Decision status'}
                  </span>
                  <h3 className="mt-0.5 font-display text-[18px] font-bold tracking-tight text-ink">
                    {best ? `${best.provider_name} · ${best.api_name}` : 'No stronger alternative verified yet'}
                  </h3>
                  <p className="mt-1 text-[13px] leading-relaxed text-muted">{data.summary.headline}</p>
                </div>
              </div>

              <div className="grid shrink-0 grid-cols-3 divide-x divide-line rounded-[10px] border border-line bg-paper">
                <div className="px-4 py-2.5 text-center">
                  <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted">
                    Evaluated
                  </span>
                  <strong className="mt-0.5 block font-display text-[18px] font-bold tabular-nums text-ink">
                    {data.summary.total_alternatives_evaluated}
                  </strong>
                </div>
                <div className="px-4 py-2.5 text-center">
                  <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted">
                    Assessed
                  </span>
                  <strong className="mt-0.5 block font-display text-[18px] font-bold tabular-nums text-safe">
                    {data.summary.total_scanned}
                  </strong>
                </div>
                <div className="px-4 py-2.5 text-center">
                  <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted">
                    {best?.score_difference != null ? 'Best delta' : 'Pending'}
                  </span>
                  <strong
                    className={`mt-0.5 block font-display text-[18px] font-bold tabular-nums ${
                      best?.score_difference != null && best.score_difference > 0
                        ? 'text-safe'
                        : 'text-ink'
                    }`}
                  >
                    {best?.score_difference != null
                      ? `${best.score_difference > 0 ? '+' : ''}${best.score_difference.toFixed(1)}`
                      : data.summary.total_unscanned}
                  </strong>
                </div>
              </div>
            </div>
          </div>

          {/* Interactive Tabs: Comparison Matrix | Visual Analytics | Scoring Weights */}
          <div className="p-5">
            <Tabs
              ariaLabel="Comparison workspace views"
              value={activeTab}
              onValueChange={setActiveTab}
              tabs={[
                {
                  value: 'matrix',
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
                      Comparison matrix
                    </span>
                  ),
                  content: matrixContent,
                },
                {
                  value: 'charts',
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                      Visual analytics
                    </span>
                  ),
                  content: chartsContent,
                },
                {
                  value: 'weights',
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      Scoring weights
                    </span>
                  ),
                  content: weightsContent,
                },
              ]}
            />
          </div>

          {/* Methodology & Coverage Policy Note */}
          <div className="border-t border-line bg-canvas px-5 py-4 text-[12.5px] text-muted">
            <div className="flex items-start gap-2.5">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-forest" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-medium text-ink">{data.summary.overall_conclusion}</p>
                <p className="font-mono text-[11px] text-muted">
                  Coverage policy: {data.summary.coverage_threshold_policy} · Unassessed APIs are never ranked as
                  safer.
                </p>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
