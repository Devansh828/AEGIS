import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Compass,
  ExternalLink,
  FileText,
  Globe,
  KeyRound,
  RotateCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Tag,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  correctApiCategory,
  discoverAlternatives,
  getAlternatives,
  getAlternativeScans,
  listApiCategories,
  scanAlternativeApis,
} from '../services/api';
import type { AlternativeApi, AlternativeScanResult } from '../types';
import { Badge, Button, Modal, SeverityBadge, Spinner } from './ui';

interface SimilarApisPanelProps {
  scanId: string;
  scanStatus: string;
  targetUrl: string;
  targetHostname: string;
  onScansUpdated?: () => void;
}

type CandidateFilter = 'all' | 'verified' | 'assessed';

function cleanMarkdownSummary(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/#{1,6}\s*/g, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\|[^|\n]*\|/g, ' ')
    .replace(/\s*-{2,}\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scanLabel(result?: AlternativeScanResult, alternative?: AlternativeApi) {
  const status = result?.status ?? alternative?.scan_status;
  const score = result?.assessment_score ?? alternative?.scan_score;
  const coverage = result?.assessment_coverage ?? alternative?.scan_coverage ?? 0;
  if (score != null) return 'Assessed';
  if (status === 'completed') {
    if (coverage > 0) return 'Partial results';
    return 'No score available';
  }
  if (status === 'not_tested_auth_required') return 'Login required';
  if (status === 'failed') return 'Scan failed';
  if (status === 'endpoint_unverified' || alternative?.endpoint_status === 'endpoint_unverified') return 'Unverified';
  return 'Not assessed';
}

function scoreColorClass(score?: number | null) {
  if (score == null) return 'text-muted';
  if (score >= 85) return 'text-safe';
  if (score >= 65) return 'text-info';
  if (score >= 45) return 'text-medium';
  return 'text-critical';
}

function scoreBarFill(score?: number | null) {
  if (score == null) return 'var(--color-muted)';
  if (score >= 85) return 'var(--aegis-safe-fg)';
  if (score >= 65) return 'var(--aegis-info-fg)';
  if (score >= 45) return 'var(--aegis-medium-fg)';
  return 'var(--aegis-critical-fg)';
}

export default function SimilarApisPanel({
  scanId,
  scanStatus,
  targetUrl,
  targetHostname,
  onScansUpdated,
}: SimilarApisPanelProps) {
  const [data, setData] = useState<Awaited<ReturnType<typeof getAlternatives>> | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [isUpdatingCategory, setIsUpdatingCategory] = useState(false);
  const [scanResults, setScanResults] = useState<Record<string, AlternativeScanResult>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedMetaIds, setExpandedMetaIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [candidateFilter, setCandidateFilter] = useState<CandidateFilter>('all');
  const [isLoading, setIsLoading] = useState(false);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [showConsent, setShowConsent] = useState(false);
  const [inspecting, setInspecting] = useState<AlternativeScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (scanStatus !== 'completed' && scanStatus !== 'failed') return;
    setIsLoading(true);
    setError(null);
    try {
      const [alternatives, existingScans, availableCategories] = await Promise.all([
        getAlternatives(scanId),
        getAlternativeScans(scanId).catch(() => ({ scan_id: scanId, total_scanned: 0, results: [] })),
        listApiCategories().catch(() => []),
      ]);
      setData(alternatives);
      setScanResults(Object.fromEntries(existingScans.results.map((item) => [item.alternative_id, item])));
      setCategories(availableCategories.filter((item) => item !== 'Unknown / Unclassified'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load recommendations.');
    } finally {
      setIsLoading(false);
    }
  }, [scanId, scanStatus]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const onCategoryUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ scanId?: string; source?: string }>).detail;
      if (detail?.scanId === scanId && detail?.source !== 'similar-apis-panel') {
        void loadData();
      }
    };
    window.addEventListener('aegis:category-updated', onCategoryUpdated);
    return () => window.removeEventListener('aegis:category-updated', onCategoryUpdated);
  }, [scanId, loadData]);

  const scannable = useMemo(
    () => data?.alternatives.filter((item) => item.endpoint_status !== 'endpoint_unverified') ?? [],
    [data],
  );

  const assessedCount = useMemo(
    () =>
      (data?.alternatives ?? []).filter((item) => {
        const res = scanResults[item.id];
        return (res?.assessment_score ?? item.scan_score) != null;
      }).length,
    [data, scanResults],
  );

  const filteredAlternatives = useMemo(() => {
    if (!data?.alternatives) return [];
    const q = searchQuery.trim().toLowerCase();
    return data.alternatives.filter((item) => {
      if (candidateFilter === 'verified' && item.endpoint_status === 'endpoint_unverified') return false;
      if (candidateFilter === 'assessed') {
        const res = scanResults[item.id];
        const status = res?.status ?? item.scan_status;
        if (status !== 'completed') return false;
      }
      if (!q) return true;
      const haystack = [
        item.provider_name,
        item.api_name,
        item.description,
        item.main_functionality,
        ...(item.supported_features ?? []),
        ...(item.authentication_methods ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [data, candidateFilter, searchQuery, scanResults]);

  const allSelected = scannable.length > 0 && scannable.every((item) => selectedIds.has(item.id));
  const previouslyScannedSelected = scannable.filter(
    (item) => selectedIds.has(item.id) && (scanResults[item.id] || item.scan_status),
  ).length;

  const topRelevanceMatch = data?.alternatives.reduce<AlternativeApi | null>(
    (best, item) => (!best || item.relevance_score > best.relevance_score ? item : best),
    null,
  );

  const toggleExpandedMeta = (id: string) => {
    setExpandedMetaIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCategoryChange = async (nextCategory: string) => {
    const trimmed = nextCategory.trim();
    if (!trimmed || trimmed === 'Unknown / Unclassified') return;
    setIsUpdatingCategory(true);
    setError(null);
    try {
      await correctApiCategory(scanId, trimmed);
      const [discovered, availableCategories] = await Promise.all([
        discoverAlternatives(scanId),
        listApiCategories().catch(() => []),
      ]);
      setData(discovered);
      if (availableCategories.length) {
        setCategories(availableCategories.filter((item) => item !== 'Unknown / Unclassified'));
      }
      setSelectedIds(new Set());
      onScansUpdated?.();
      window.dispatchEvent(
        new CustomEvent('aegis:category-updated', {
          detail: { scanId, category: trimmed, source: 'similar-apis-panel' },
        })
      );
      toast.success(`Category set to ${trimmed}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update API category.');
    } finally {
      setIsUpdatingCategory(false);
    }
  };

  const handleDiscover = async () => {
    setIsDiscovering(true);
    setError(null);
    try {
      const result = await discoverAlternatives(scanId);
      setData(result);
      setSelectedIds(new Set());
      if (result.cache_status === 'fallback') toast('Live directory unavailable; local options are still available.');
      else toast.success(result.is_cached ? 'Showing cached directory results.' : 'Live recommendations refreshed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not find API alternatives.');
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleScanSelected = async () => {
    setShowConsent(false);
    setIsScanning(true);
    const toastId = toast.loading(`Assessing ${selectedIds.size} selected APIs…`);
    try {
      const result = await scanAlternativeApis(scanId, Array.from(selectedIds));
      const next = { ...scanResults };
      for (const item of result.results) next[item.alternative_id] = item;
      setScanResults(next);
      onScansUpdated?.();
      const alternatives = await getAlternatives(scanId);
      setData(alternatives);
      toast.success(
        `Finished ${result.results.length} API assessment${result.results.length === 1 ? '' : 's'}.`,
        { id: toastId },
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not assess the selected APIs.', { id: toastId });
    } finally {
      setIsScanning(false);
    }
  };

  const handleScanAll = () => {
    setSelectedIds(new Set(scannable.map((item) => item.id)));
    setShowConsent(true);
  };

  if (scanStatus !== 'completed' && scanStatus !== 'failed') return null;
  const category = data?.user_category || data?.category || 'APIs';
  const isUnclassified = category === 'Unknown / Unclassified';
  const baseCategories = categories.length
    ? categories
    : [
        'AI / LLM API',
        'Payment API',
        'Weather API',
        'Maps / Location API',
        'Communication / Messaging API',
        'Authentication / Identity API',
        'Cloud Storage API',
        'Database API',
        'General REST API',
      ];
  const selectableCategories = Array.from(
    new Set([
      ...baseCategories,
      ...(category && category !== 'APIs' && !isUnclassified ? [category] : []),
    ])
  );

  return (
    <>
      <section className="aegis-panel overflow-hidden" aria-label="Similar APIs and alternatives">
        {/* Panel Header */}
        <div className="aegis-panel-head flex-wrap">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-line bg-paper text-forest">
              <Compass className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="aegis-eyebrow">Candidate directory</p>
                {category !== 'APIs' ? (
                  <Badge variant={isUnclassified ? 'warning' : 'neutral'} size="xs">
                    {category}
                  </Badge>
                ) : null}
              </div>
              <h2 className="mt-0.5 font-display text-[17px] font-semibold tracking-tight text-ink">
                Comparable APIs for {targetHostname}
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {data ? (
              <div className="flex items-center gap-1.5">
                <label htmlFor="recommendations-category-select" className="sr-only">
                  API category
                </label>
                <select
                  id="recommendations-category-select"
                  value={isUnclassified ? '' : category}
                  disabled={isUpdatingCategory || isDiscovering || isScanning}
                  onChange={(e) => void handleCategoryChange(e.target.value)}
                  className="h-10 rounded-[10px] border border-line-strong bg-paper px-3 text-[12.5px] font-medium text-ink focus:border-[var(--aegis-focus)] focus:outline-none focus:ring-2 focus:ring-[var(--aegis-focus)]/20 disabled:opacity-50"
                >
                  {isUnclassified ? (
                    <option value="" disabled>
                      Select API category…
                    </option>
                  ) : null}
                  {selectableCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <Button
              variant="secondary"
              size="sm"
              onClick={handleDiscover}
              disabled={isDiscovering || isLoading || isScanning || isUpdatingCategory || isUnclassified}
              leftIcon={
                isDiscovering || isUpdatingCategory ? (
                  <Spinner size="sm" label="" />
                ) : (
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                )
              }
            >
              {data?.alternatives.length ? 'Refresh Live Recommendations' : 'Find APIs'}
            </Button>
          </div>
        </div>

        {/* Discovery Source Status */}
        {data ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-canvas px-5 py-3 text-[12.5px] text-muted"
            role="status"
          >
            <span className="min-w-0 flex-1">
              {isUnclassified
                ? 'Unclassified endpoint — select a category in the header or below to unlock alternative discovery.'
                : data.source_summary}
            </span>
            <Badge
              variant={
                data.cache_status === 'fallback' || data.cache_status === 'not_requested'
                  ? 'warning'
                  : data.is_cached
                    ? 'neutral'
                    : 'success'
              }
              size="xs"
            >
              {data.cache_status === 'fallback'
                ? 'Local fallback'
                : data.is_cached
                  ? 'Cached results'
                  : data.cache_status === 'not_requested'
                    ? 'Local catalogue'
                    : 'Live refresh'}
            </Badge>
          </div>
        ) : null}

        {data?.warnings?.map((warning) => (
          <div
            key={warning}
            role="status"
            className="flex items-start gap-2.5 border-b border-line bg-medium/10 px-5 py-3 text-[12.5px] text-medium"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{warning}</span>
          </div>
        ))}

        {/* Filter, Search & Batch Actions Toolbar */}
        {data && data.alternatives.length > 0 ? (
          <div className="flex flex-col gap-3 border-b border-line bg-paper px-5 py-3.5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-[210px] flex-1 sm:max-w-[260px]">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                  aria-hidden="true"
                />
                <input
                  id="similar-apis-search"
                  name="similar-apis-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter provider, feature, auth…"
                  aria-label="Filter alternative APIs"
                  className="h-9 w-full rounded-[9px] border border-line bg-canvas pl-8 pr-3 text-[12.5px] text-ink placeholder:text-muted focus:border-[var(--aegis-focus)] focus:outline-none focus:ring-2 focus:ring-[var(--aegis-focus)]/20"
                />
              </div>

              <div className="inline-flex flex-wrap items-center gap-1 rounded-[9px] border border-line bg-canvas p-1" role="group" aria-label="Filter candidates">
                {(
                  [
                    { key: 'all', label: 'All', count: data.alternatives.length },
                    { key: 'verified', label: 'Verified', count: scannable.length },
                    { key: 'assessed', label: 'Assessed', count: assessedCount },
                  ] as const
                ).map((tab) => {
                  const active = candidateFilter === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCandidateFilter(tab.key)}
                      className={`inline-flex min-h-7 items-center gap-1.5 rounded-[6px] px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                        active
                          ? 'bg-ink text-canvas'
                          : 'text-muted hover:bg-elevated hover:text-ink'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className={active ? 'opacity-80' : 'text-muted'}>{tab.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(allSelected ? new Set() : new Set(scannable.map((item) => item.id)))
                }
                disabled={isScanning || scannable.length === 0}
                className="inline-flex min-h-9 items-center rounded-[9px] border border-line-strong bg-paper px-3 text-[12px] font-semibold text-ink transition-colors hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-50"
              >
                {allSelected ? 'Clear selection' : 'Select verified'}
              </button>

              {selectedIds.size > 0 ? (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={isScanning}
                  onClick={() => setShowConsent(true)}
                >
                  {`Assess selected (${selectedIds.size})`}
                </Button>
              ) : null}

              <Button
                variant="cyan"
                size="xs"
                disabled={isScanning || scannable.length === 0}
                onClick={handleScanAll}
                leftIcon={
                  isScanning ? (
                    <Spinner size="sm" label="" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  )
                }
              >
                {isScanning ? 'Assessing all…' : `Scan all verified (${scannable.length})`}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Loading / Error / Empty States */}
        {isLoading ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center text-[13px] text-muted">
            <Spinner size="md" label="Loading API options" />
            <span>Loading comparable API options…</span>
          </div>
        ) : null}

        {isDiscovering || isUpdatingCategory ? (
          <div className="flex flex-col items-center justify-center gap-3 border-b border-line bg-canvas/60 px-6 py-10 text-center text-[13px] text-muted">
            <Spinner size="md" label="Searching API directories" />
            <span>
              {isUpdatingCategory
                ? 'Updating API category and discovering comparable services…'
                : `Discovering comparable services in ${category}…`}
            </span>
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-center gap-3 px-6 py-10 text-center text-[13px] text-critical"
          >
            <span>{error}</span>
            <Button variant="secondary" size="xs" onClick={() => void loadData()}>
              Try again
            </Button>
          </div>
        ) : null}

        {!isLoading && !isDiscovering && !isUpdatingCategory && !error && data?.alternatives.length === 0 ? (
          isUnclassified ? (
            <div className="space-y-4 px-6 py-10">
              <div className="flex flex-col items-center text-center">
                <span className="flex h-11 w-11 items-center justify-center rounded-[12px] border border-medium/30 bg-medium/10 text-medium">
                  <Tag className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="mt-3 font-display text-[16px] font-semibold text-ink">
                  Classify {targetHostname} to discover alternatives
                </h3>
                <p className="mt-1 max-w-lg text-[13px] leading-relaxed text-muted">
                  AEGIS couldn’t automatically infer a specific service domain for this endpoint. Pick the closest
                  API category below to load comparable providers right away.
                </p>
              </div>
              <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-center gap-2">
                {selectableCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    disabled={isUpdatingCategory}
                    onClick={() => void handleCategoryChange(cat)}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-line-strong bg-canvas px-3.5 py-1.5 text-[12.5px] font-medium text-ink transition-colors hover:border-forest hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aegis-focus)] disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-forest" aria-hidden="true" />
                    {cat}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-[12px] border border-line bg-elevated text-forest">
                <Sparkles className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <strong className="block font-display text-[15px] font-semibold text-ink">
                  No alternatives found yet
                </strong>
                <p className="mt-1 text-[13px] text-muted">
                  Try refreshing the directory list or switching the API category above.
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={handleDiscover}>
                Search again
              </Button>
            </div>
          )
        ) : null}

        {!isLoading && !data && !error ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-[12px] border border-line bg-elevated text-forest">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <strong className="block font-display text-[15px] font-semibold text-ink">
                Ready to find similar APIs
              </strong>
              <p className="mt-1 text-[13px] text-muted">
                AEGIS will locate comparable services to {targetHostname} so you can benchmark security posture.
              </p>
            </div>
            <Button variant="primary" size="sm" onClick={handleDiscover}>
              Find APIs
            </Button>
          </div>
        ) : null}

        {!isLoading && !error && data && data.alternatives.length > 0 && filteredAlternatives.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <p className="font-display text-[14px] font-semibold text-ink">No candidates match your filter</p>
            <p className="text-[12.5px] text-muted">Clear the search query or switch back to All candidates.</p>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                setSearchQuery('');
                setCandidateFilter('all');
              }}
            >
              Reset filters
            </Button>
          </div>
        ) : null}

        {/* 2-Column Candidate Card Grid */}
        {!!filteredAlternatives.length && (
          <div className="grid grid-cols-1 gap-4 p-5 lg:grid-cols-2">
            {filteredAlternatives.map((alternative: AlternativeApi) => {
              const result = scanResults[alternative.id];
              const status = scanLabel(result, alternative);
              const verified = alternative.endpoint_status !== 'endpoint_unverified';
              const selected = selectedIds.has(alternative.id);
              const isBestRelevance = topRelevanceMatch?.id === alternative.id;
              const isMetaExpanded = expandedMetaIds.has(alternative.id);
              const score = result?.assessment_score ?? alternative.scan_score;
              const coverage = result?.assessment_coverage ?? alternative.scan_coverage;
              const features = alternative.supported_features ?? [];

              return (
                <article
                  key={alternative.id}
                  className={`flex flex-col justify-between gap-4 rounded-[14px] border p-5 transition-colors duration-150 ${
                    selected
                      ? 'border-forest bg-safe/5 ring-1 ring-forest/30'
                      : isBestRelevance
                        ? 'border-line-strong bg-paper shadow-[var(--shadow-card)] hover:border-forest/50'
                        : 'border-line bg-paper hover:border-line-strong'
                  }`}
                >
                  <div className="space-y-3.5">
                    {/* Card Top Row: Selection + Provider/API + Relevance & Verification */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <button
                          type="button"
                          aria-label={`${selected ? 'Remove' : 'Select'} ${alternative.provider_name}`}
                          aria-pressed={selected}
                          disabled={!verified || isScanning}
                          onClick={() =>
                            setSelectedIds((current) => {
                              const next = new Set(current);
                              if (next.has(alternative.id)) next.delete(alternative.id);
                              else next.add(alternative.id);
                              return next;
                            })
                          }
                          className="-m-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aegis-focus)] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <span
                            className={`flex h-5 w-5 items-center justify-center rounded-[6px] border transition-colors ${
                              selected
                                ? 'border-forest bg-forest text-[var(--aegis-primary-hover-fg)]'
                                : 'border-line-strong bg-canvas text-transparent hover:border-forest'
                            }`}
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          </span>
                        </button>

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-display text-[16px] font-bold leading-snug tracking-tight text-ink">
                              {alternative.provider_name}
                            </h3>
                            {alternative.discovery_source === 'ai_recommended' ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-info/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-info">
                                <Sparkles className="h-3 w-3" aria-hidden="true" />
                                AI recommended
                              </span>
                            ) : null}
                            {isBestRelevance ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-safe/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-safe">
                                Top fit
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11.5px] text-muted" title={alternative.api_name}>
                            {alternative.api_name}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {alternative.relevance_score > 0 ? (
                          <span className="rounded-[6px] border border-line bg-canvas px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-ink">
                            {Math.round(alternative.relevance_score * 100)}% fit
                          </span>
                        ) : null}
                        <span
                          className={`inline-flex items-center gap-1 font-mono text-[11px] font-medium ${
                            alternative.verification_status === 'verified' ? 'text-safe' : 'text-medium'
                          }`}
                        >
                          {alternative.verification_status === 'verified' ? (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {alternative.verification_status === 'verified' ? 'Verified' : 'Unverified'}
                        </span>
                      </div>
                    </div>

                    {/* Description + Relevance Reason */}
                    <div className="space-y-2">
                      <p className="line-clamp-3 text-[13.5px] leading-relaxed text-ink/90">
                        {cleanMarkdownSummary(alternative.description || alternative.main_functionality)}
                      </p>
                      {alternative.relevance_reason ? (
                        <p className="border-l-2 border-line-strong pl-2.5 text-[12px] leading-snug text-muted">
                          {alternative.relevance_reason}
                        </p>
                      ) : null}
                    </div>

                    {/* Supported Feature Chips */}
                    {features.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5" aria-label="Supported features">
                        {features.slice(0, 3).map((feature) => (
                          <span
                            key={feature}
                            className="inline-flex items-center rounded-[6px] border border-line bg-canvas px-2 py-0.5 text-[11px] font-medium text-muted"
                          >
                            {feature}
                          </span>
                        ))}
                        {features.length > 3 ? (
                          <span className="font-mono text-[10.5px] text-muted">
                            +{features.length - 3} more
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Readable Auth, Pricing & Security Posture */}
                    <div className="space-y-2.5 rounded-[10px] border border-line bg-canvas p-3.5">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="min-w-0">
                          <span className="flex items-center gap-1 font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] text-muted">
                            <KeyRound className="h-3 w-3" aria-hidden="true" />
                            Authentication
                          </span>
                          <p
                            className="mt-1 line-clamp-2 text-[12.5px] leading-snug font-medium text-ink"
                            title={alternative.authentication_methods?.join(', ') || 'Not specified'}
                          >
                            {alternative.authentication_methods?.length
                              ? alternative.authentication_methods.join(', ')
                              : 'Not specified'}
                          </p>
                        </div>

                        <div className="min-w-0">
                          <span className="flex items-center gap-1 font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] text-muted">
                            <Tag className="h-3 w-3" aria-hidden="true" />
                            Pricing
                          </span>
                          <p
                            className="mt-1 line-clamp-2 text-[12.5px] leading-snug font-medium text-ink"
                            title={alternative.pricing_details || alternative.pricing_model || 'Check provider'}
                          >
                            {alternative.pricing_details || alternative.pricing_model || 'Check provider'}
                          </p>
                        </div>
                      </div>

                      <div className="border-t border-line pt-2.5">
                        {status === 'Assessed' && score != null ? (
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
                                Security posture
                                {(result?.status ?? alternative.scan_status) === 'not_tested_auth_required'
                                  ? ' · Auth-gated probe'
                                  : ''}
                              </span>
                              <div className="flex items-baseline gap-2">
                                <span className={`font-display text-[17px] font-bold tabular-nums leading-none ${scoreColorClass(score)}`}>
                                  {score.toFixed(0)}
                                  <span className="text-[11px] font-normal text-muted">/100</span>
                                </span>
                                {coverage != null ? (
                                  <span className="font-mono text-[10.5px] text-muted tabular-nums">
                                    {coverage.toFixed(0)}% coverage
                                  </span>
                                ) : null}
                              </div>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-line" aria-hidden="true">
                              <div
                                className="h-full rounded-full transition-[width] duration-500"
                                style={{
                                  width: `${Math.min(100, Math.max(0, score))}%`,
                                  backgroundColor: scoreBarFill(score),
                                }}
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
                              Security posture
                            </span>
                            <span
                              className={`inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold ${
                                !verified || status === 'Scan failed'
                                  ? 'text-medium'
                                  : status === 'Partial results'
                                    ? 'text-info'
                                    : 'text-muted'
                              }`}
                            >
                              {!verified ? (
                                <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              ) : (
                                <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              )}
                              {status === 'Not assessed' ? 'Ready to assess' : status}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Expandable Metadata Drawer */}
                    {isMetaExpanded ? (
                      <div className="space-y-3 rounded-[10px] border border-dashed border-line-strong bg-canvas/70 p-3.5 text-[12.5px] text-muted">
                        {alternative.main_functionality ? (
                          <div>
                            <strong className="block font-mono text-[10px] uppercase tracking-[0.08em] text-ink">
                              Core capabilities
                            </strong>
                            <p className="mt-1 leading-relaxed">{cleanMarkdownSummary(alternative.main_functionality)}</p>
                          </div>
                        ) : null}

                        {alternative.compatibility_notes ? (
                          <div>
                            <strong className="block font-mono text-[10px] uppercase tracking-[0.08em] text-ink">
                              Compatibility notes
                            </strong>
                            <p className="mt-1 leading-relaxed">{alternative.compatibility_notes}</p>
                          </div>
                        ) : null}

                        <div className="flex flex-wrap items-center gap-3">
                          <Badge
                            variant={
                              alternative.discovery_source === 'ai_recommended' ||
                              alternative.discovery_source === 'live_directory'
                                ? 'cyan'
                                : 'neutral'
                            }
                            size="xs"
                          >
                            {alternative.discovery_source === 'ai_recommended'
                              ? 'AI recommended'
                              : alternative.discovery_source === 'live_directory'
                                ? 'Live directory'
                                : 'Local catalogue'}
                          </Badge>
                          {alternative.relevance_confidence != null ? (
                            <span className="font-mono text-[11px] text-muted">
                              {Math.round(alternative.relevance_confidence * 100)}% category match confidence
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap gap-2 pt-1">
                          {alternative.documentation_url ? (
                            <a
                              href={alternative.documentation_url}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-1 rounded-[7px] border border-line bg-paper px-2.5 py-1 text-[11.5px] font-semibold text-forest transition-colors hover:bg-elevated"
                            >
                              Documentation <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : null}
                          {alternative.website_url ? (
                            <a
                              href={alternative.website_url}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-1 rounded-[7px] border border-line bg-paper px-2.5 py-1 text-[11.5px] font-semibold text-forest transition-colors hover:bg-elevated"
                            >
                              Website <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : null}
                          {alternative.openapi_spec_url ? (
                            <a
                              href={alternative.openapi_spec_url}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-1 rounded-[7px] border border-line bg-paper px-2.5 py-1 text-[11.5px] font-semibold text-forest transition-colors hover:bg-elevated"
                            >
                              OpenAPI spec <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : null}
                          {alternative.pricing_url ? (
                            <a
                              href={alternative.pricing_url}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-1 rounded-[7px] border border-line bg-paper px-2.5 py-1 text-[11.5px] font-semibold text-forest transition-colors hover:bg-elevated"
                            >
                              Pricing <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {/* Card Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-expanded={isMetaExpanded}
                        onClick={() => toggleExpandedMeta(alternative.id)}
                        className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-muted transition-colors hover:bg-elevated hover:text-ink"
                      >
                        <ChevronDown
                          className={`h-3.5 w-3.5 transition-transform duration-150 ${isMetaExpanded ? 'rotate-180' : ''}`}
                          aria-hidden="true"
                        />
                        {isMetaExpanded ? 'Less details' : 'Metadata & links'}
                      </button>

                      {alternative.documentation_url ? (
                        <a
                          href={alternative.documentation_url}
                          target="_blank"
                          rel="noreferrer noopener"
                          title="Open API documentation"
                          aria-label={`${alternative.provider_name} documentation`}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-muted transition-colors hover:border-line hover:bg-elevated hover:text-ink"
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      ) : null}

                      {alternative.website_url ? (
                        <a
                          href={alternative.website_url}
                          target="_blank"
                          rel="noreferrer noopener"
                          title="Open provider website"
                          aria-label={`${alternative.provider_name} website`}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-muted transition-colors hover:border-line hover:bg-elevated hover:text-ink"
                        >
                          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2">
                      {result?.findings.length ? (
                        <button
                          type="button"
                          onClick={() => setInspecting(result)}
                          className="inline-flex min-h-9 items-center rounded-lg border border-line bg-canvas px-2.5 text-[12px] font-semibold text-forest transition-colors hover:bg-elevated"
                        >
                          Findings ({result.findings.length})
                        </button>
                      ) : null}

                      {verified ? (
                        <Button
                          variant={result ? 'secondary' : 'cyan'}
                          size="xs"
                          disabled={isScanning}
                          leftIcon={<ShieldCheck className="h-3.5 w-3.5" />}
                          onClick={() => {
                            setSelectedIds(new Set([alternative.id]));
                            setShowConsent(true);
                          }}
                        >
                          {result ? 'Re-scan' : 'Scan API'}
                        </Button>
                      ) : (
                        <span className="font-mono text-[11px] text-medium">Endpoint unverified</span>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Target Baseline Footer Note */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-canvas px-5 py-3 text-[12px] text-muted">
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>Compared against</span>
            <code className="rounded-md border border-line bg-paper px-2 py-0.5 font-mono text-[11.5px] text-ink break-all">
              {targetUrl}
            </code>
          </span>
          {data ? (
            <span className="font-mono text-[11px] text-muted tabular-nums">
              Showing {filteredAlternatives.length} of {data.alternatives.length} candidates
            </span>
          ) : null}
        </div>
      </section>

      {/* Assessment Consent Modal */}
      <Modal
        isOpen={showConsent}
        onClose={() => setShowConsent(false)}
        title={
          selectedIds.size === 1
            ? `Assess ${data?.alternatives.find((a) => selectedIds.has(a.id))?.provider_name ?? 'selected API'}`
            : `Assess ${selectedIds.size} verified APIs`
        }
        description="AEGIS will run its read-only security probe on each selected, verified endpoint."
      >
        <div className="space-y-4">
          <div className="space-y-2.5 rounded-[12px] border border-line bg-canvas p-4 text-[13px] leading-relaxed text-muted">
            <p>
              Each assessment inspects TLS configuration, HTTP security headers, data exposure indicators, and
              domain reputation. No write requests or exploit payloads are sent.
            </p>
            <p className="text-ink">
              <strong className="font-semibold">{selectedIds.size}</strong> verified endpoint
              {selectedIds.size === 1 ? '' : 's'} selected. Results are saved individually and immediately update
              the comparison matrix.
            </p>
            {previouslyScannedSelected > 0 ? (
              <p className="rounded-lg border border-medium/30 bg-medium/10 px-3 py-2 text-[12.5px] text-medium">
                {previouslyScannedSelected} previously assessed endpoint
                {previouslyScannedSelected === 1 ? ' will' : 's will'} be re-assessed and its latest result will
                replace the previous one.
              </p>
            ) : null}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setShowConsent(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={isScanning || selectedIds.size === 0}
              onClick={() => void handleScanSelected()}
            >
              Start {selectedIds.size > 1 ? 'assessments' : 'assessment'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Findings Inspection Modal */}
      <Modal
        isOpen={!!inspecting}
        onClose={() => setInspecting(null)}
        title={inspecting ? `${inspecting.provider_name} security findings` : undefined}
        description={inspecting?.status_message}
        maxWidth="2xl"
      >
        {inspecting ? (
          <div className="space-y-3">
            {inspecting.findings.length ? (
              inspecting.findings.map((finding, index) => (
                <article
                  key={`${finding.check ?? 'finding'}-${index}`}
                  className="space-y-2 rounded-[12px] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="font-display text-[14px] font-semibold text-ink">
                      {finding.check || finding.module_name || 'Assessment result'}
                    </strong>
                    <SeverityBadge severity={finding.severity || finding.status || 'informational'} size="xs" />
                  </div>
                  <p className="text-[12.5px] leading-relaxed text-muted">
                    {finding.detail || finding.why_it_matters || 'See the individual finding for details.'}
                  </p>
                  {finding.remediation ? (
                    <div className="border-l-2 border-l-forest bg-safe/8 px-3 py-2 text-[12px] text-muted">
                      <span className="block font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] text-forest">
                        Remediation
                      </span>
                      <span className="mt-0.5 block">{finding.remediation}</span>
                    </div>
                  ) : null}
                </article>
              ))
            ) : (
              <p className="py-4 text-center text-[13px] text-muted">No actionable findings were returned.</p>
            )}
          </div>
        ) : null}
      </Modal>
    </>
  );
}
