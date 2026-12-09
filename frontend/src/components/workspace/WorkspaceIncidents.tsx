import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, MessageSquareText } from 'lucide-react';
import toast from 'react-hot-toast';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import {
  addWorkspaceIncidentComment,
  createWorkspaceIncident,
  explainWorkspaceError,
  fetchWorkspaceIncidents,
  updateWorkspaceIncidentStatus,
} from '../../services/workspaceService';
import type { WorkspaceIncident } from '../../types';
import { Badge, Button, EmptyState, Spinner } from '../ui';

const statuses: WorkspaceIncident['status'][] = [
  'open',
  'acknowledged',
  'investigating',
  'remediation_in_progress',
  'resolved',
  'closed',
  'accepted_risk',
];

const labelize = (value: string) => value.replaceAll('_', ' ');

export default function WorkspaceIncidents() {
  const { currentWorkspace } = useWorkspace();
  const [items, setItems] = useState<WorkspaceIncident[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState<WorkspaceIncident['severity']>('high');
  const [notes, setNotes] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    if (!currentWorkspace) {
      setItems([]);
      return;
    }
    setLoading(true);
    try {
      setItems(await fetchWorkspaceIncidents(currentWorkspace.id));
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    } finally {
      setLoading(false);
    }
  }, [currentWorkspace]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const createIncident = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!currentWorkspace || submitting) return;
    setSubmitting(true);
    try {
      await createWorkspaceIncident({
        workspaceId: currentWorkspace.id,
        title,
        description,
        severity,
      });
      setTitle('');
      setDescription('');
      toast.success('Incident created.');
      await reload();
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    } finally {
      setSubmitting(false);
    }
  };

  const changeStatus = async (incidentId: string, nextStatus: WorkspaceIncident['status']) => {
    if (!currentWorkspace) return;
    try {
      const updated = await updateWorkspaceIncidentStatus(currentWorkspace.id, incidentId, nextStatus);
      setItems((prev) => prev.map((item) => (item.id === incidentId ? updated : item)));
      toast.success(`Status updated to ${labelize(nextStatus)}`);
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    }
  };

  const addNote = async (incident: WorkspaceIncident) => {
    if (!currentWorkspace) return;
    const body = notes[incident.id]?.trim();
    if (!body) return;
    try {
      const updated = await addWorkspaceIncidentComment(currentWorkspace.id, incident.id, body);
      setNotes((current) => ({ ...current, [incident.id]: '' }));
      setItems((prev) => prev.map((item) => (item.id === incident.id ? updated : item)));
      toast.success('Investigation note added.');
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    }
  };

  if (!currentWorkspace) {
    return (
      <EmptyState
        icon={AlertTriangle}
        title="Select a workspace"
        description="Incidents are scoped to a team workspace."
      />
    );
  }

  return (
    <section className="space-y-4" aria-label="Workspace incidents">
      <form
        onSubmit={(event) => void createIncident(event)}
        className="aegis-panel grid gap-3 p-4 sm:grid-cols-2"
      >
        <h2 className="m-0 font-display text-sm font-semibold text-ink sm:col-span-2">
          Create an incident
        </h2>
        <input
          required
          maxLength={240}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          aria-label="Incident title"
          placeholder="Incident title"
          className="min-h-11 border border-line-strong bg-canvas px-3 text-[12.5px] text-ink outline-none focus:border-forest"
        />
        <select
          value={severity}
          onChange={(event) => setSeverity(event.target.value as WorkspaceIncident['severity'])}
          aria-label="Incident severity"
          className="min-h-11 border border-line-strong bg-canvas px-3 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
        >
          {['info', 'low', 'medium', 'high', 'critical'].map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <textarea
          maxLength={10000}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          aria-label="Incident description"
          placeholder="Description and initial evidence context"
          className="min-h-20 border border-line-strong bg-canvas p-3 text-[12.5px] text-ink outline-none focus:border-forest sm:col-span-2"
        />
        <div className="sm:col-span-2">
          <Button type="submit" variant="primary" size="sm" isLoading={submitting} disabled={submitting}>
            Create incident
          </Button>
        </div>
      </form>

      {loading ? (
        <div className="flex min-h-28 items-center justify-center">
          <Spinner size="md" label="Loading incidents" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={AlertTriangle}
          title="No incidents"
          description="High and critical scan findings and manual security incidents will appear here."
        />
      ) : (
        items.map((incident) => (
          <article key={incident.id} className="aegis-panel space-y-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="m-0 text-sm font-semibold text-ink">{incident.title}</h3>
                  <Badge
                    variant={
                      incident.severity === 'critical' || incident.severity === 'high'
                        ? 'critical'
                        : 'default'
                    }
                  >
                    {incident.severity}
                  </Badge>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-xs text-muted">
                  {incident.description || 'No description recorded.'}
                </p>
                <p className="mt-1 font-mono text-[10.5px] text-muted">
                  Created {new Date(incident.created_at).toLocaleString()}
                </p>
              </div>
              <select
                value={incident.status}
                aria-label={`Status for ${incident.title}`}
                onChange={(event) =>
                  void changeStatus(incident.id, event.target.value as WorkspaceIncident['status'])
                }
                className="min-h-10 min-w-48 border border-line-strong bg-canvas px-2.5 font-mono text-[11px] text-ink outline-none focus:border-forest"
              >
                {statuses.map((item) => (
                  <option key={item} value={item}>
                    {labelize(item)}
                  </option>
                ))}
              </select>
            </div>

            {incident.comments && incident.comments.length > 0 ? (
              <div className="space-y-1.5 border-t border-line pt-3">
                <p className="m-0 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
                  <MessageSquareText className="h-3 w-3" aria-hidden="true" />
                  Investigation notes ({incident.comments.length})
                </p>
                <ul className="m-0 list-none space-y-1.5 p-0">
                  {incident.comments.map((comment) => (
                    <li
                      key={comment.id}
                      className="rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink"
                    >
                      <p className="m-0 whitespace-pre-wrap">{comment.body}</p>
                      <p className="mt-1 mb-0 font-mono text-[9.5px] text-muted">
                        {comment.author_email || 'Analyst'} ·{' '}
                        {new Date(comment.created_at).toLocaleString()}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <input
                value={notes[incident.id] || ''}
                onChange={(event) =>
                  setNotes((current) => ({ ...current, [incident.id]: event.target.value }))
                }
                aria-label={`Investigation note for ${incident.title}`}
                placeholder="Add investigation note"
                className="min-h-10 min-w-64 flex-1 border border-line-strong bg-canvas px-3 text-[12px] text-ink outline-none focus:border-forest"
              />
              <Button variant="secondary" size="sm" onClick={() => void addNote(incident)}>
                Add note
              </Button>
            </div>
          </article>
        ))
      )}
    </section>
  );
}
