import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Calendar, CheckCircle2, ClipboardList, Plus, Trash2, User } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import {
  createWorkspaceTask,
  deleteWorkspaceTask,
  explainWorkspaceError,
  fetchWorkspaceTasks,
  subscribeToWorkspaceTasks,
  updateWorkspaceTaskStatus,
} from '../../services/workspaceService';
import type { WorkspaceTask } from '../../types';
import { Badge, Button, EmptyState, Spinner } from '../ui';

const TASK_STATUSES: WorkspaceTask['status'][] = ['todo', 'in_progress', 'completed', 'cancelled'];
const TASK_PRIORITIES: WorkspaceTask['priority'][] = ['low', 'medium', 'high', 'critical'];

const labelize = (value: string) => value.replaceAll('_', ' ');

const PRIORITY_BADGE_MAP: Record<WorkspaceTask['priority'], 'critical' | 'high' | 'medium' | 'low'> = {
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
};

export default function WorkspaceTasks() {
  const { user } = useAuth();
  const { currentWorkspace, members } = useWorkspace();
  const [tasks, setTasks] = useState<WorkspaceTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | WorkspaceTask['status']>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | WorkspaceTask['priority']>('all');

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<WorkspaceTask['priority']>('medium');
  const [assignedTo, setAssignedTo] = useState('');
  const [dueDate, setDueDate] = useState('');

  const currentUserRole = currentWorkspace?.role;
  const canModifyTasks =
    currentWorkspace?.owner_id === user?.id ||
    currentUserRole === 'owner' ||
    currentUserRole === 'admin' ||
    currentUserRole === 'security_analyst' ||
    currentUserRole === 'developer';

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === 'active'),
    [members],
  );

  const reload = useCallback(async () => {
    if (!currentWorkspace) {
      setTasks([]);
      return;
    }
    setLoading(true);
    try {
      setTasks(await fetchWorkspaceTasks(currentWorkspace.id));
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    } finally {
      setLoading(false);
    }
  }, [currentWorkspace]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!currentWorkspace) return;
    return subscribeToWorkspaceTasks(currentWorkspace.id, () => {
      void fetchWorkspaceTasks(currentWorkspace.id)
        .then(setTasks)
        .catch(() => {});
    });
  }, [currentWorkspace]);

  const handleCreateTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!currentWorkspace || submitting) return;
    if (!title.trim()) {
      toast.error('Task title is required.');
      return;
    }

    const selectedMember = activeMembers.find(
      (m) => (m.user_id && m.user_id === assignedTo) || m.email === assignedTo,
    );

    setSubmitting(true);
    try {
      await createWorkspaceTask({
        workspaceId: currentWorkspace.id,
        title: title.trim(),
        description: description.trim() || undefined,
        priority,
        assignedTo: selectedMember?.user_id || undefined,
        assignedEmail: selectedMember?.email || undefined,
        dueDate: dueDate || undefined,
      });
      setTitle('');
      setDescription('');
      setPriority('medium');
      setAssignedTo('');
      setDueDate('');
      toast.success('Task created.');
      await reload();
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (taskId: string, nextStatus: WorkspaceTask['status']) => {
    if (!currentWorkspace) return;
    try {
      const updated = await updateWorkspaceTaskStatus(currentWorkspace.id, taskId, nextStatus);
      setTasks((prev) => prev.map((t) => (t.id === taskId ? updated : t)));
      toast.success(`Task marked ${labelize(nextStatus)}.`);
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    }
  };

  const handleDeleteTask = async (taskId: string, taskTitle: string) => {
    if (!currentWorkspace) return;
    if (!confirm(`Delete task "${taskTitle}"?`)) return;
    try {
      await deleteWorkspaceTask(currentWorkspace.id, taskId);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      toast.success('Task deleted.');
    } catch (error) {
      toast.error(explainWorkspaceError(error));
    }
  };

  const filteredTasks = useMemo(
    () =>
      tasks.filter((task) => {
        if (statusFilter !== 'all' && task.status !== statusFilter) return false;
        if (priorityFilter !== 'all' && task.priority !== priorityFilter) return false;
        return true;
      }),
    [tasks, statusFilter, priorityFilter],
  );

  const openCount = useMemo(
    () => tasks.filter((t) => t.status === 'todo' || t.status === 'in_progress').length,
    [tasks],
  );
  const completedCount = useMemo(
    () => tasks.filter((t) => t.status === 'completed').length,
    [tasks],
  );

  if (!currentWorkspace) return null;

  return (
    <div className="space-y-4">
      {canModifyTasks ? (
        <section className="aegis-panel overflow-hidden" aria-label="Create workspace task">
          <div className="aegis-panel-head">
            <div className="flex items-center gap-2.5">
              <ClipboardList className="h-4 w-4 text-forest" aria-hidden="true" />
              <h2 className="font-display text-[14px] font-semibold text-ink">Assign remediation task</h2>
            </div>
            <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.06em] text-muted">
              <span>{openCount} active</span>
              <span>{completedCount} completed</span>
            </div>
          </div>

          <form onSubmit={handleCreateTask} className="grid gap-3 p-4 md:grid-cols-6">
            <div className="md:col-span-3">
              <label htmlFor="task-title" className="aegis-label mb-1 block">
                Task title
              </label>
              <div className="aegis-input-shell px-3">
                <input
                  id="task-title"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Enforce strict CSP headers on checkout gateway"
                  className="min-h-10 w-full bg-transparent font-mono text-[12px] text-ink outline-none placeholder:text-muted"
                />
              </div>
            </div>

            <div>
              <label htmlFor="task-priority" className="aegis-label mb-1 block">
                Priority
              </label>
              <select
                id="task-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as WorkspaceTask['priority'])}
                className="min-h-10 w-full cursor-pointer border border-line-strong bg-canvas px-2.5 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
              >
                {TASK_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="task-assignee" className="aegis-label mb-1 block">
                Assignee
              </label>
              <select
                id="task-assignee"
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value)}
                className="min-h-10 w-full cursor-pointer border border-line-strong bg-canvas px-2.5 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
              >
                <option value="">Unassigned</option>
                {activeMembers.map((member) => (
                  <option key={member.id} value={member.user_id || member.email}>
                    {member.email}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="task-due" className="aegis-label mb-1 block">
                Due date
              </label>
              <input
                id="task-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="min-h-10 w-full border border-line-strong bg-canvas px-2.5 font-mono text-[11.5px] text-ink outline-none focus:border-forest"
              />
            </div>

            <div className="md:col-span-5">
              <label htmlFor="task-description" className="aegis-label mb-1 block">
                Acceptance notes &amp; remediation context
              </label>
              <div className="aegis-input-shell px-3">
                <input
                  id="task-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Link findings, reproduction endpoints, or verification steps"
                  className="min-h-10 w-full bg-transparent text-[12px] text-ink outline-none placeholder:text-muted"
                />
              </div>
            </div>

            <div className="flex items-end">
              <Button
                type="submit"
                variant="primary"
                size="md"
                isLoading={submitting}
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                className="w-full"
              >
                Add task
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      <section className="aegis-panel overflow-hidden" aria-label="Workspace tasks">
        <div className="aegis-panel-head flex-wrap gap-3">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="h-4 w-4 text-forest" aria-hidden="true" />
            <h3 className="font-display text-[14px] font-semibold text-ink">
              Remediation queue
              <span className="ml-1.5 font-mono text-[10px] font-normal text-muted">
                {filteredTasks.length}
              </span>
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter tasks by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | WorkspaceTask['status'])}
              className="min-h-8 cursor-pointer border border-line-strong bg-canvas px-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink outline-none focus:border-forest"
            >
              <option value="all">All statuses</option>
              {TASK_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {labelize(s)}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter tasks by priority"
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'all' | WorkspaceTask['priority'])}
              className="min-h-8 cursor-pointer border border-line-strong bg-canvas px-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink outline-none focus:border-forest"
            >
              <option value="all">All priorities</option>
              {TASK_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center p-10">
            <Spinner />
          </div>
        ) : filteredTasks.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={ClipboardList}
              title="No matching workspace tasks"
              description="Create tasks to track security finding remediation, ownership, and SLAs across your team."
            />
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {filteredTasks.map((task) => {
              const canDelete =
                currentWorkspace.owner_id === user?.id ||
                currentUserRole === 'owner' ||
                currentUserRole === 'admin' ||
                task.created_by === user?.id;

              return (
                <li key={task.id} className="space-y-2.5 p-4 transition-colors hover:bg-canvas/40">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={PRIORITY_BADGE_MAP[task.priority]} size="xs">
                          {task.priority}
                        </Badge>
                        <p
                          className={`font-display text-[13.5px] font-semibold ${
                            task.status === 'completed' || task.status === 'cancelled'
                              ? 'text-muted line-through'
                              : 'text-ink'
                          }`}
                        >
                          {task.title}
                        </p>
                      </div>
                      {task.description ? (
                        <p className="text-[12px] leading-relaxed text-muted">{task.description}</p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-3 pt-1 font-mono text-[10px] text-muted">
                        <span className="inline-flex items-center gap-1">
                          <User className="h-3 w-3" aria-hidden="true" />
                          {task.assigned_email || 'Unassigned'}
                        </span>
                        {task.due_date ? (
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="h-3 w-3" aria-hidden="true" />
                            Due {new Date(task.due_date).toLocaleDateString()}
                          </span>
                        ) : null}
                        <span>Created {new Date(task.created_at).toLocaleDateString()}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <select
                        aria-label={`Status for ${task.title}`}
                        disabled={!canModifyTasks}
                        value={task.status}
                        onChange={(e) => handleStatusChange(task.id, e.target.value as WorkspaceTask['status'])}
                        className="min-h-8 cursor-pointer border border-line-strong bg-canvas px-2 font-mono text-[10.5px] uppercase text-ink outline-none focus:border-forest disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {TASK_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {labelize(s)}
                          </option>
                        ))}
                      </select>

                      {canDelete ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDeleteTask(task.id, task.title)}
                          title="Delete task"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-critical" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
