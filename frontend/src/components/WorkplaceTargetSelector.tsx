import { Building2, Lock, User } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useWorkspace } from '../contexts/WorkspaceContext';

interface WorkplaceTargetSelectorProps {
  label?: string;
  compact?: boolean;
  className?: string;
  onChangeWorkspace?: (workspaceId: string | null) => void;
}

/**
 * Explicit workplace / personal context selector shown directly inside
 * API security check workflows so every scan is strictly scoped to either
 * one chosen workplace or Personal (never mixed across both).
 */
export default function WorkplaceTargetSelector({
  label = 'Which workplace are you working in?',
  compact = false,
  className = '',
  onChangeWorkspace,
}: WorkplaceTargetSelectorProps) {
  const { user } = useAuth();
  const { workspaces, currentWorkspace, selectWorkspaceById } = useWorkspace();

  if (!user) return null;

  const selectedValue = currentWorkspace?.id ?? 'personal';

  const handleChange = (nextValue: string) => {
    const nextId = nextValue === 'personal' ? null : nextValue;
    selectWorkspaceById(nextId);
    onChangeWorkspace?.(nextId);
  };

  return (
    <div
      className={`rounded-xl border border-line bg-elevated/60 px-3.5 py-2.5 ${className}`}
      data-testid="workplace-target-selector"
    >
      <div className={`flex flex-wrap items-center justify-between gap-2 ${compact ? '' : 'sm:gap-3'}`}>
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-paper text-forest">
            {currentWorkspace ? <Building2 size={14} aria-hidden="true" /> : <User size={14} aria-hidden="true" />}
          </span>
          <div className="min-w-0 text-left">
            <label
              htmlFor="security-check-workplace-select"
              className="block font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted"
            >
              {label}
            </label>
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-muted">
              <Lock size={10} className="shrink-0 text-forest" aria-hidden="true" />
              {currentWorkspace ? (
                <span>
                  Scoped strictly to <strong className="text-ink">{currentWorkspace.name}</strong> (Personal excluded)
                </span>
              ) : (
                <span>
                  Scoped strictly to <strong className="text-ink">Personal (Private)</strong> (Workplaces excluded)
                </span>
              )}
            </p>
          </div>
        </div>

        <select
          id="security-check-workplace-select"
          aria-label={label}
          value={selectedValue}
          onChange={(e) => handleChange(e.target.value)}
          className="min-h-9 min-w-[190px] cursor-pointer rounded-lg border border-line-strong bg-paper px-2.5 font-mono text-[11.5px] font-medium text-ink outline-none transition-colors focus:border-forest"
        >
          <option value="personal">Personal (Private)</option>
          {workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              Workplace: {ws.name} ({ws.role || 'member'})
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
