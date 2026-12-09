// src/components/ApiCategoryPanel.tsx
// Displays the auto-detected API category and lets the user correct it.

import { useEffect, useState, useCallback } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  Cloud,
  CloudSun,
  Cpu,
  CreditCard,
  Database,
  HelpCircle,
  Info,
  KeyRound,
  Link2,
  MapPin,
  MessageSquare,
  Plus,
  Sparkles,
  Tag,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getApiCategory,
  correctApiCategory,
  detectApiCategoryWithAi,
  listApiCategories,
} from '../services/api';
import { Badge, Button, Spinner } from './ui';
import type { ApiCategoryResult } from '../types';

// ── Category icon / colour mapping ─────────────────────────────────────────────

const CATEGORY_META: Record<
  string,
  { icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>; badgeVariant: 'cyan' | 'emerald' | 'amber' | 'neutral' | 'blue' }
> = {
  'AI / LLM API':                   { icon: Bot, badgeVariant: 'cyan' },
  'Payment API':                    { icon: CreditCard, badgeVariant: 'emerald' },
  'Weather API':                    { icon: CloudSun, badgeVariant: 'blue' },
  'Maps / Location API':            { icon: MapPin, badgeVariant: 'blue' },
  'Communication / Messaging API':  { icon: MessageSquare, badgeVariant: 'amber' },
  'Authentication / Identity API':  { icon: KeyRound, badgeVariant: 'amber' },
  'Cloud Storage API':              { icon: Cloud, badgeVariant: 'neutral' },
  'Database API':                   { icon: Database, badgeVariant: 'neutral' },
  'General REST API':               { icon: Link2, badgeVariant: 'neutral' },
  'Unknown / Unclassified':         { icon: HelpCircle, badgeVariant: 'neutral' },
};

function confidenceBar(conf: number) {
  const pct = Math.round(conf * 100);
  const colour =
    pct >= 80 ? 'bg-safe' : pct >= 50 ? 'bg-medium' : 'bg-critical';
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-28 overflow-hidden rounded-full bg-elevated">
        <div className={`h-full rounded-full ${colour}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="font-mono text-[10px] tabular-nums text-muted">{pct}%</span>
    </div>
  );
}

// ── Component ──────────────────────────────────────────────────────────────────

interface ApiCategoryPanelProps {
  scanId: string;
  scanStatus: string;
  onCategoryUpdated?: (cat: ApiCategoryResult) => void;
}

export default function ApiCategoryPanel({
  scanId,
  scanStatus,
  onCategoryUpdated,
}: ApiCategoryPanelProps) {
  const [result, setResult] = useState<ApiCategoryResult | null>(null);
  const [allCategories, setAllCategories] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDetectingAi, setIsDetectingAi] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [customCategoryInput, setCustomCategoryInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (scanStatus !== 'completed' && scanStatus !== 'failed') return;
    setIsLoading(true);
    setError(null);
    try {
      const [cat, cats] = await Promise.all([
        getApiCategory(scanId),
        listApiCategories(),
      ]);
      setResult(cat);
      setAllCategories(cats);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load API category.');
    } finally {
      setIsLoading(false);
    }
  }, [scanId, scanStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onExternalUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ scanId?: string; source?: string }>).detail;
      if (detail?.scanId === scanId && detail?.source !== 'category-panel') {
        void load();
      }
    };
    window.addEventListener('aegis:category-updated', onExternalUpdate);
    return () => window.removeEventListener('aegis:category-updated', onExternalUpdate);
  }, [scanId, load]);

  const handleCorrection = async (category: string) => {
    const trimmed = category.trim();
    if (!trimmed) return;
    setDropdownOpen(false);
    if (!result || trimmed === (result.user_category ?? result.category)) return;
    setIsSaving(true);
    try {
      const [updated, refreshedCats] = await Promise.all([
        correctApiCategory(scanId, trimmed),
        listApiCategories(),
      ]);
      setResult(updated);
      setAllCategories(refreshedCats);
      setCustomCategoryInput('');
      onCategoryUpdated?.(updated);
      window.dispatchEvent(
        new CustomEvent('aegis:category-updated', {
          detail: { scanId, category: updated.user_category ?? updated.category, source: 'category-panel' },
        })
      );
      toast.success(`API category set to ${trimmed}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save category correction.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDetectWithAi = async () => {
    if (isDetectingAi || isSaving) return;
    setIsDetectingAi(true);
    try {
      const updated = await detectApiCategoryWithAi(scanId);
      const refreshedCats = await listApiCategories();
      setResult(updated);
      setAllCategories(refreshedCats);
      onCategoryUpdated?.(updated);
      window.dispatchEvent(
        new CustomEvent('aegis:category-updated', {
          detail: { scanId, category: updated.category, source: 'category-panel' },
        })
      );
      toast.success(`AI detected: ${updated.category}`);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Azure/OpenAI model is not configured yet in backend/.env.'
      );
    } finally {
      setIsDetectingAi(false);
    }
  };

  if (scanStatus !== 'completed' && scanStatus !== 'failed') return null;

  if (isLoading) {
    return (
      <section className="aegis-panel" aria-label="API Category loading">
        <div className="aegis-panel-head">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center border border-line-strong bg-canvas">
              <Tag className="h-4 w-4 text-muted" aria-hidden="true" />
            </span>
            <div>
              <p className="aegis-eyebrow">Classification / category</p>
              <p className="mt-1 font-display text-[15px] font-semibold text-ink">API Category</p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 px-4 py-4">
          <Spinner size="sm" label="" />
          <span className="text-[12px] text-muted">Identifying API category…</span>
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section className="aegis-panel border-critical/20" aria-label="API Category error">
        <div className="aegis-panel-head">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center border border-line-strong bg-canvas">
              <Tag className="h-4 w-4 text-muted" aria-hidden="true" />
            </span>
            <div>
              <p className="aegis-eyebrow">Classification / category</p>
              <p className="mt-1 font-display text-[15px] font-semibold text-ink">API Category</p>
            </div>
          </div>
        </div>
        <div className="px-4 py-4 text-[12px] text-muted">{error}</div>
      </section>
    );
  }

  if (!result) return null;

  const displayCategory = result.user_category ?? result.category;
  const isUnknown = displayCategory === 'Unknown / Unclassified';
  const meta = CATEGORY_META[displayCategory] ?? { icon: Sparkles, badgeVariant: 'cyan' as const };
  const CategoryIcon = meta.icon;
  const isUserOverridden = Boolean(result.user_category);
  const needsConfirmation = result.requires_user_confirmation && !isUserOverridden;
  const isAiDetected = !isUserOverridden && result.detection_method.startsWith('ai_');

  return (
    <section className="aegis-panel overflow-visible" aria-label="API Category">
      {/* Panel header */}
      <div className="aegis-panel-head flex-wrap gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-line bg-paper">
            <Tag className="h-4 w-4 text-forest" aria-hidden="true" />
          </span>
          <div>
            <p className="aegis-eyebrow">Classification</p>
            <p className="mt-0.5 font-display text-[15px] font-semibold text-ink">API Category</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAiDetected && (
            <Badge variant="cyan" size="xs">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              {result.detection_method === 'ai_dynamic' ? 'AI dynamic' : 'AI classified'}
            </Badge>
          )}
          {isUserOverridden && (
            <Badge variant="emerald" size="xs">
              <Check className="h-3 w-3" aria-hidden="true" />
              User-confirmed
            </Badge>
          )}
          <Button
            variant="outline"
            size="xs"
            disabled={isDetectingAi || isSaving}
            onClick={() => void handleDetectWithAi()}
            leftIcon={
              isDetectingAi ? (
                <Spinner size="sm" label="" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-forest" aria-hidden="true" />
              )
            }
          >
            {isDetectingAi ? 'Detecting…' : 'Detect with AI'}
          </Button>
        </div>
      </div>

      {/* Body */}
      <div className="space-y-4 px-4 py-4 sm:px-5">

        {/* Low confidence warning */}
        {needsConfirmation && (
          <div
            className="flex items-start gap-2.5 rounded-[10px] border border-medium/30 bg-medium/5 px-3.5 py-3"
            role="alert"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-medium" aria-hidden="true" />
            <p className="text-[12px] leading-relaxed text-muted">
              We could not confidently identify this API category.
              Please select the correct category using the dropdown below.
            </p>
          </div>
        )}

        {/* Detected category row */}
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-line bg-canvas text-forest">
            <CategoryIcon className="h-5 w-5" aria-hidden={true} />
          </span>
          <div>
            <p
              className="font-display text-[15px] font-semibold text-ink"
              aria-live="polite"
            >
              {displayCategory}
            </p>
            <p className="mt-0.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted">
              {isUserOverridden ? 'manually set' : result.detection_method.replace(/_/g, ' ')}
            </p>
          </div>
          {!isUnknown && (
            <Badge variant={meta.badgeVariant} size="xs" className="ml-auto shrink-0">
              {displayCategory}
            </Badge>
          )}
        </div>

        {/* Confidence */}
        {!isUserOverridden && !isUnknown && (
          <div>
            <p className="mb-1.5 font-mono text-[9px] uppercase tracking-[0.12em] text-muted">
              Confidence
            </p>
            {confidenceBar(result.confidence)}
          </div>
        )}

        {/* Reason */}
        {result.reason && !isUserOverridden && (
          <div className="rounded-r-[10px] border-l-2 border-l-info/50 bg-info/5 px-3.5 py-2.5">
            <span className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.12em] text-info">
              <Info className="h-3 w-3" aria-hidden="true" />
              Detection basis
            </span>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">{result.reason.replace(/[«»]/g, '"')}</p>
          </div>
        )}

        {/* Manual correction dropdown */}
        <div>
          <p className="mb-1.5 font-mono text-[9px] uppercase tracking-[0.12em] text-muted">
            {isUserOverridden ? 'Change category' : 'Correct category'}
          </p>
          <div
            className="relative inline-block w-full max-w-sm"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && dropdownOpen) {
                event.stopPropagation();
                setDropdownOpen(false);
              }
            }}
          >
            <button
              type="button"
              disabled={isSaving}
              onClick={() => setDropdownOpen((v) => !v)}
              aria-haspopup="listbox"
              aria-expanded={dropdownOpen}
              aria-label="Select API category"
              className="flex w-full items-center justify-between gap-2 rounded-[10px] border border-line bg-paper px-3 py-2 font-mono text-[11.5px] text-ink transition-colors hover:border-line-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aegis-focus)] disabled:opacity-50"
            >
              <span className="flex items-center gap-2">
                {isSaving ? (
                  <>
                    <Spinner size="sm" label="" />
                    <span className="text-muted">Saving…</span>
                  </>
                ) : (
                  <>
                    <Cpu className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    <span>{displayCategory}</span>
                  </>
                )}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-150 ${dropdownOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>

            {dropdownOpen && (
              <div className="absolute z-50 mt-1 w-full min-w-[260px] overflow-hidden rounded-[10px] border border-line bg-paper shadow-lg">
                <ul
                  role="listbox"
                  aria-label="API categories"
                  className="max-h-60 overflow-y-auto py-1"
                >
                  {allCategories.map((cat) => {
                    const catMeta = CATEGORY_META[cat] ?? { icon: Sparkles, badgeVariant: 'cyan' as const };
                    const OptionIcon = catMeta.icon;
                    const isActive = cat === displayCategory;
                    return (
                      <li key={cat} role="option" aria-selected={isActive}>
                        <button
                          type="button"
                          onClick={() => void handleCorrection(cat)}
                          className={`flex w-full items-center gap-2.5 px-3 py-2 text-left font-mono text-[11.5px] transition-colors hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--aegis-focus)] ${isActive ? 'bg-elevated text-ink' : 'text-muted hover:text-ink'}`}
                        >
                          <OptionIcon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden={true} />
                          <span className="flex-1 truncate">{cat}</span>
                          {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-forest" aria-hidden="true" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <form
                  className="flex items-center gap-1.5 border-t border-line bg-canvas p-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleCorrection(customCategoryInput);
                  }}
                >
                  <input
                    type="text"
                    maxLength={64}
                    placeholder="New category (e.g. Blockchain API)"
                    aria-label="Add custom API category"
                    value={customCategoryInput}
                    onChange={(event) => setCustomCategoryInput(event.target.value)}
                    className="h-8 min-w-0 flex-1 rounded-[7px] border border-line bg-paper px-2.5 text-[11.5px] text-ink placeholder:text-muted focus:border-[var(--aegis-focus)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isSaving || customCategoryInput.trim().length < 2}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[7px] bg-forest px-2.5 font-mono text-[10.5px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    Add
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
