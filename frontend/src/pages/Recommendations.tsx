import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Compass,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useScan } from '../hooks/useScan';
import SimilarApisPanel from '../components/SimilarApisPanel';
import ApiComparisonPanel from '../components/ApiComparisonPanel';
import { Badge, Button, SeverityBadge, Spinner } from '../components/ui';

function getScoreMeta(score?: number | null) {
  if (score === undefined || score === null) {
    return { grade: '—', toneClass: 'text-muted', barColor: 'var(--color-muted)', label: 'Unscored' };
  }
  if (score >= 90) {
    return { grade: 'A+', toneClass: 'text-safe', barColor: 'var(--aegis-safe-fg)', label: 'Hardened' };
  }
  if (score >= 75) {
    return { grade: 'B', toneClass: 'text-info', barColor: 'var(--aegis-info-fg)', label: 'Satisfactory' };
  }
  if (score >= 50) {
    return { grade: 'C', toneClass: 'text-medium', barColor: 'var(--aegis-medium-fg)', label: 'Weaknesses' };
  }
  return { grade: 'F', toneClass: 'text-critical', barColor: 'var(--aegis-critical-fg)', label: 'At risk' };
}

export default function Recommendations() {
  const { scanId } = useParams<{ scanId: string }>();
  const navigate = useNavigate();
  const { session } = useAuth();
  const { scan, isLoading, error, loadScan } = useScan();
  const [comparisonRefresh, setComparisonRefresh] = useState(0);

  useEffect(() => {
    if (scanId) void loadScan(scanId);
  }, [scanId, loadScan]);

  if (isLoading && !scan) {
    return (
      <div className="aegis-container flex min-h-[60vh] items-center justify-center py-16">
        <div className="aegis-panel flex max-w-sm flex-col items-center gap-3 px-8 py-10 text-center">
          <Spinner size="lg" label="Loading recommendation workspace" />
          <p className="font-display text-[15px] font-semibold text-ink">
            Loading recommendation workspace
          </p>
          <p className="text-[12px] leading-relaxed text-muted">
            Gathering baseline telemetry, comparable services, and security evidence.
          </p>
        </div>
      </div>
    );
  }

  if (!scan) {
    return (
      <div className="aegis-container flex min-h-[60vh] items-center justify-center py-16">
        <div className="aegis-panel max-w-md px-6 py-8 text-center">
          <AlertCircle className="mx-auto h-6 w-6 text-critical" aria-hidden="true" />
          <h1 className="mt-3 font-display text-[19px] font-semibold text-ink">
            Recommendations unavailable
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            {error || 'This scan could not be loaded.'}
          </p>
          <div className="mt-5 flex justify-center">
            <Button
              variant="secondary"
              leftIcon={<ArrowLeft className="h-4 w-4" />}
              onClick={() => navigate(session ? '/dashboard' : '/')}
            >
              Back to scans
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const scanReady = scan.status === 'completed' || scan.status === 'failed';
  const scoreMeta = getScoreMeta(scan.assessment_score);
  const rawCoverage = scan.assessment_coverage;
  const coveragePct =
    typeof rawCoverage === 'number' && Number.isFinite(rawCoverage)
      ? Math.min(100, Math.max(0, rawCoverage > 1 ? Math.round(rawCoverage) : Math.round(rawCoverage * 100)))
      : null;

  return (
    <div className="aegis-container space-y-6 py-6 pb-16">
      {/* Decision Header */}
      <header className="overflow-hidden rounded-[16px] border border-line bg-paper shadow-[var(--shadow-card)]">
        <div className="flex flex-col gap-5 px-5 py-6 sm:px-7 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0 space-y-2">
            <Link
              to={`/scan/${scan.id}`}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1 text-[12.5px] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to scan report
            </Link>
            <p className="aegis-eyebrow pt-1">Recommendations workspace</p>
            <h1 className="font-display text-[26px] font-bold leading-tight tracking-[-0.025em] text-ink sm:text-[32px]">
              Find a stronger API fit
            </h1>
            <p className="max-w-2xl text-[14px] leading-relaxed text-muted">
              Discover comparable providers, run non-destructive read-only security probes on verified endpoints,
              and compare vector-level evidence directly against your baseline target.
            </p>
          </div>

          {scanReady ? (
            <nav aria-label="Workspace sections" className="flex shrink-0 flex-wrap items-center gap-2">
              <a
                href="#discover-alternatives"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-[10px] border border-line-strong bg-paper px-3.5 py-2 text-[12.5px] font-medium text-ink transition-colors hover:bg-elevated"
              >
                <Compass className="h-3.5 w-3.5 text-forest" aria-hidden="true" />
                1. Discover &amp; assess
              </a>
              <a
                href="#compare-evidence"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-[10px] border border-forest bg-forest px-3.5 py-2 text-[12.5px] font-medium text-[var(--aegis-primary-hover-fg)] transition-colors hover:bg-forest-hover"
              >
                <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                2. Evidence &amp; verdict
              </a>
            </nav>
          ) : null}
        </div>

        {/* Baseline Posture Telemetry Strip */}
        <div className="grid grid-cols-1 divide-y divide-line border-t border-line bg-canvas sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
          <div className="flex items-center gap-3 px-5 py-4 sm:border-b sm:border-line lg:border-b-0">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-line bg-paper text-forest">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
                  Baseline target
                </span>
                <Badge variant={scanReady ? 'success' : 'cyan'} size="xs">
                  {scan.status}
                </Badge>
              </div>
              <p className="mt-0.5 truncate font-mono text-[13px] font-semibold text-ink" title={scan.hostname}>
                {scan.hostname}
              </p>
              <p className="truncate font-mono text-[11px] text-muted" title={scan.url}>
                {scan.url}
              </p>
            </div>
          </div>

          <div className="flex flex-col justify-center px-5 py-4 sm:border-b sm:border-l sm:border-line lg:border-b-0 lg:border-l-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
                Security score
              </span>
              <span className="rounded-md border border-line bg-paper px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-ink">
                Grade {scoreMeta.grade} · {scoreMeta.label}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className={`font-display text-[26px] font-bold leading-none tabular-nums ${scoreMeta.toneClass}`}>
                {scan.assessment_score != null ? scan.assessment_score.toFixed(0) : '—'}
              </span>
              <span className="font-mono text-[11px] text-muted">/ 100 pts</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-line" aria-hidden="true">
              <div
                className="h-full rounded-full transition-[width] duration-500"
                style={{
                  width: `${scan.assessment_score != null ? Math.min(100, Math.max(0, scan.assessment_score)) : 0}%`,
                  backgroundColor: scoreMeta.barColor,
                }}
              />
            </div>
          </div>

          <div className="flex flex-col justify-center px-5 py-4">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
              Evidence coverage
            </span>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-display text-[26px] font-bold leading-none tabular-nums text-ink">
                {coveragePct != null ? `${coveragePct}%` : '—'}
              </span>
              <span className="font-mono text-[11px] text-muted">probe depth</span>
            </div>
            <p className="mt-1.5 font-mono text-[10.5px] text-muted">
              Used to weight alternative comparability
            </p>
          </div>

          <div className="flex flex-col justify-center px-5 py-4 sm:border-l sm:border-line lg:border-l-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
                Audit checks
              </span>
              {scan.highest_severity ? <SeverityBadge severity={scan.highest_severity} size="xs" /> : null}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[12px] tabular-nums">
              <span className="inline-flex items-center gap-1 font-semibold text-safe">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                {scan.passed_checks} passed
              </span>
              <span className={`inline-flex items-center gap-1 font-semibold ${scan.failed_checks > 0 ? 'text-critical' : 'text-muted'}`}>
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                {scan.failed_checks} failed
              </span>
              {scan.warning_checks > 0 ? (
                <span className="inline-flex items-center gap-1 font-semibold text-high">
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  {scan.warning_checks} warn
                </span>
              ) : null}
            </div>
            <p className="mt-1.5 font-mono text-[10.5px] text-muted">
              Read-only passive &amp; TLS telemetry
            </p>
          </div>
        </div>
      </header>

      {!scanReady ? (
        <section className="aegis-panel flex flex-wrap items-center justify-between gap-4 px-6 py-6">
          <div className="flex items-start gap-4">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border border-safe/30 bg-safe/10 text-safe">
              <Clock className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-[17px] font-semibold text-ink">
                Recommendations unlock when the scan finishes
              </h2>
              <p className="mt-1 text-[13px] text-muted">
                The current assessment is <span className="font-mono font-semibold text-ink">{scan.status}</span>.
                Return to the live report while AEGIS completes its security checks.
              </p>
            </div>
          </div>
          <Link
            to={`/scan/${scan.id}`}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-[10px] border border-line-strong bg-paper px-4 py-2 text-[13px] font-semibold text-ink transition-colors hover:bg-elevated"
          >
            View live assessment
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </section>
      ) : (
        <div className="space-y-6">
          <div id="discover-alternatives">
            <SimilarApisPanel
              scanId={scan.id}
              scanStatus={scan.status}
              targetUrl={scan.url}
              targetHostname={scan.hostname}
              onScansUpdated={() => setComparisonRefresh((value) => value + 1)}
            />
          </div>
          <div id="compare-evidence">
            <ApiComparisonPanel
              scanId={scan.id}
              scanStatus={scan.status}
              refreshKey={comparisonRefresh}
            />
          </div>
        </div>
      )}
    </div>
  );
}
