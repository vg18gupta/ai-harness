
import { useCallback, useEffect, useMemo, useState } from 'react'
import './App.css'

type TaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

interface Task {
  id: string
  title: string
  description: string
  workspacePath: string
  status: TaskStatus
  createdAt: string
  updatedAt: string
}

interface TaskLog {
  id: number
  taskId: string
  eventType: string
  payload: Record<string, unknown>
  createdAt: string
}

interface CreateTaskInput {
  title: string
  description: string
  workspacePath: string
}

const API_BASE = '/api'

async function apiRequest<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  })

  const data: unknown = await response.json().catch(() => null)

  if (!response.ok) {
    const message =
      typeof data === 'object' &&
      data !== null &&
      'error' in data &&
      typeof data.error === 'string'
        ? data.error
        : `Request failed (${response.status})`

    throw new Error(message)
  }

  return data as T
}

function formatDate(value: string) {
  return new Date(value).toLocaleString()
}

function formatRelativeDate(value: string) {
  const date = new Date(value)
  const diff = Date.now() - date.getTime()

  if (diff < 60_000) return 'Just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`

  return date.toLocaleDateString()
}

function getInitials(title: string) {
  return title
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

function StatusBadge({ status }: { status: TaskStatus }) {
  return (
    <span className={`status-badge status-${status}`}>
      <span className="status-dot" />
      {status}
    </span>
  )
}

function App() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [logs, setLogs] = useState<TaskLog[]>([])
  const [filter, setFilter] = useState<'all' | TaskStatus>('all')

  const [loadingTasks, setLoadingTasks] = useState(true)
  const [loadingLogs, setLoadingLogs] = useState(false)
  const [creating, setCreating] = useState(false)
  const [actionLoading, setActionLoading] = useState(false)
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [form, setForm] = useState<CreateTaskInput>({
    title: '',
    description: '',
    workspacePath: '',
  })

  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null

  const loadTasks = useCallback(async () => {
    try {
      const result = await apiRequest<Task[]>('/tasks')
      setTasks(result)

      setSelectedTaskId((current) => {
        if (current && result.some((task) => task.id === current)) {
          return current
        }

        return result[0]?.id ?? null
      })

      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tasks')
    } finally {
      setLoadingTasks(false)
    }
  }, [])

  useEffect(() => {
    void loadTasks()
  }, [loadTasks])

  // Refresh task statuses periodically as a fallback to live log events.
  useEffect(() => {
    const interval = window.setInterval(() => {
      void loadTasks()
    }, 10_000)

    return () => window.clearInterval(interval)
  }, [loadTasks])

  // Load historical logs, then subscribe to new events for the selected task.
  useEffect(() => {
    if (!selectedTaskId) {
      setLogs([])
      return
    }

    let disposed = false
    let eventSource: EventSource | null = null

    setLogs([])
    setLoadingLogs(true)

    const connect = async () => {
      try {
        const result = await apiRequest<{
          taskId: string
          count: number
          logs: TaskLog[]
        }>(`/tasks/${encodeURIComponent(selectedTaskId)}/logs?limit=1000`)

        if (disposed) return

        setLogs(result.logs)

        const lastId = result.logs.at(-1)?.id ?? 0

        eventSource = new EventSource(
          `${API_BASE}/tasks/${encodeURIComponent(selectedTaskId)}/events?after=${lastId}`,
        )

        eventSource.addEventListener('task_event', (event) => {
          try {
            const log = JSON.parse(
              (event as MessageEvent<string>).data,
            ) as TaskLog

            if (disposed) return

            setLogs((current) => {
              if (current.some((item) => item.id === log.id)) {
                return current
              }

              return [...current, log]
            })

            // The log stream carries execution events. Fetch the task to
            // keep its status in sync with the authoritative API response.
            void apiRequest<Task>(
              `/tasks/${encodeURIComponent(selectedTaskId)}`,
            ).then((updatedTask) => {
              if (!disposed) {
                setTasks((current) =>
                  current.map((task) =>
                    task.id === updatedTask.id ? updatedTask : task,
                  ),
                )
              }
            }).catch(() => {
              // The periodic refresh will retry if this request fails.
            })
          } catch {
            setError('Received an invalid task event')
          }
        })

        eventSource.onerror = () => {
          // EventSource automatically reconnects.
        }
      } catch (err) {
        if (!disposed) {
          setError(err instanceof Error ? err.message : 'Failed to load logs')
        }
      } finally {
        if (!disposed) {
          setLoadingLogs(false)
        }
      }
    }

    void connect()

    return () => {
      disposed = true
      eventSource?.close()
    }
  }, [selectedTaskId])

  const filteredTasks = useMemo(() => {
    if (filter === 'all') return tasks
    return tasks.filter((task) => task.status === filter)
  }, [filter, tasks])

  const stats = useMemo(() => ({
    total: tasks.length,
    running: tasks.filter((task) => task.status === 'running').length,
    completed: tasks.filter((task) => task.status === 'completed').length,
    failed: tasks.filter((task) => task.status === 'failed').length,
  }), [tasks])

  const handleCreateTask = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    setCreating(true)
    setError(null)

    try {
      const task = await apiRequest<Task>('/tasks', {
        method: 'POST',
        body: JSON.stringify(form),
      })

      setTasks((current) => [task, ...current])
      setSelectedTaskId(task.id)
      setForm({ title: '', description: '', workspacePath: '' })
      setShowCreateForm(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create task')
    } finally {
      setCreating(false)
    }
  }

  const handleRunTask = async () => {
    if (!selectedTask) return

    setActionLoading(true)
    setError(null)

    try {
      const result = await apiRequest<{ message: string; task: Task }>(
        `/tasks/${encodeURIComponent(selectedTask.id)}/run`,
        { method: 'POST' },
      )

      setTasks((current) =>
        current.map((task) =>
          task.id === result.task.id ? result.task : task,
        ),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run task')
    } finally {
      setActionLoading(false)
      void loadTasks()
    }
  }

  const handleCancelTask = async () => {
    if (!selectedTask) return

    setActionLoading(true)
    setError(null)

    try {
      const result = await apiRequest<{ message: string; task: Task }>(
        `/tasks/${encodeURIComponent(selectedTask.id)}/cancel`,
        { method: 'POST' },
      )

      setTasks((current) =>
        current.map((task) =>
          task.id === result.task.id ? result.task : task,
        ),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel task')
    } finally {
      setActionLoading(false)
      void loadTasks()
    }
  }

  const canRun =
    selectedTask?.status === 'pending'

  const canCancel =
    selectedTask?.status === 'running'

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div>
            <strong>ai-harness</strong>
            <span>Agent workspace</span>
          </div>
        </div>

        <div className="sidebar-section">
          <span className="sidebar-label">WORKSPACE</span>
          <button className="nav-item active" type="button">
            <span className="nav-icon">▦</span>
            Tasks
            <span className="nav-count">{tasks.length}</span>
          </button>
        </div>

        <div className="sidebar-footer">
          <span className="connection-indicator" />
          <span>API connection</span>
          <span className="connection-status">Local</span>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <div className="breadcrumb">Workspace / Tasks</div>
            <h1>Task dashboard</h1>
          </div>

          <button
            className="primary-button"
            type="button"
            onClick={() => setShowCreateForm(true)}
          >
            <span>＋</span> New task
          </button>
        </header>

        {error && (
          <div className="error-banner" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
              ×
            </button>
          </div>
        )}

        <section className="stats-grid">
          <div className="stat-card">
            <span className="stat-label">Total tasks</span>
            <strong>{stats.total}</strong>
            <span className="stat-caption">Across all workspaces</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Running</span>
            <strong className="stat-running">{stats.running}</strong>
            <span className="stat-caption">Currently executing</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Completed</span>
            <strong className="stat-completed">{stats.completed}</strong>
            <span className="stat-caption">Successfully finished</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Failed</span>
            <strong className="stat-failed">{stats.failed}</strong>
            <span className="stat-caption">Needs attention</span>
          </div>
        </section>

        <section className="dashboard-grid">
          <div className="panel task-panel">
            <div className="panel-header">
              <div>
                <h2>Tasks</h2>
                <p>Manage your agent executions</p>
              </div>
              <span className="muted-count">{filteredTasks.length} shown</span>
            </div>

            <div className="filter-bar">
              {(['all', 'pending', 'running', 'completed', 'failed', 'cancelled'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`filter-button ${filter === value ? 'selected' : ''}`}
                  onClick={() => setFilter(value)}
                >
                  {value === 'all' ? 'All' : value[0].toUpperCase() + value.slice(1)}
                </button>
              ))}
            </div>

            <div className="task-list">
              {loadingTasks ? (
                <div className="empty-state">Loading tasks...</div>
              ) : filteredTasks.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon">◇</div>
                  <strong>No tasks found</strong>
                  <span>Create a task to start using your agent harness.</span>
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => setShowCreateForm(true)}
                  >
                    Create your first task
                  </button>
                </div>
              ) : (
                filteredTasks.map((task) => (
                  <button
                    className={`task-item ${selectedTaskId === task.id ? 'task-selected' : ''}`}
                    key={task.id}
                    type="button"
                    onClick={() => setSelectedTaskId(task.id)}
                  >
                    <div className="task-avatar">{getInitials(task.title)}</div>
                    <div className="task-main">
                      <strong>{task.title}</strong>
                      <span className="task-path" title={task.workspacePath}>
                        {task.workspacePath}
                      </span>
                      <span className="task-date">{formatRelativeDate(task.createdAt)}</span>
                    </div>
                    <StatusBadge status={task.status} />
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="panel detail-panel">
            {selectedTask ? (
              <>
                <div className="panel-header detail-heading">
                  <div>
                    <span className="sidebar-label">TASK DETAILS</span>
                    <h2>{selectedTask.title}</h2>
                  </div>
                  <StatusBadge status={selectedTask.status} />
                </div>

                <p className="task-description">
                  {selectedTask.description || 'No description provided.'}
                </p>

                <div className="detail-meta">
                  <div>
                    <span>Workspace</span>
                    <strong title={selectedTask.workspacePath}>
                      {selectedTask.workspacePath}
                    </strong>
                  </div>
                  <div>
                    <span>Created</span>
                    <strong>{formatDate(selectedTask.createdAt)}</strong>
                  </div>
                  <div>
                    <span>Task ID</span>
                    <strong className="mono">{selectedTask.id}</strong>
                  </div>
                </div>

                <div className="action-row">
                  {canRun && (
                    <button
                      className="primary-button"
                      type="button"
                      disabled={actionLoading}
                      onClick={() => void handleRunTask()}
                    >
                      {actionLoading ? 'Starting...' : '▶ Run task'}
                    </button>
                  )}

                  {canCancel && (
                    <button
                      className="danger-button"
                      type="button"
                      disabled={actionLoading}
                      onClick={() => void handleCancelTask()}
                    >
                      {actionLoading ? 'Cancelling...' : '■ Cancel task'}
                    </button>
                  )}

                  {!canRun && !canCancel && (
                    <span className="terminal-hint">
                      {selectedTask.status === 'completed'
                        ? 'Execution completed'
                        : selectedTask.status === 'failed'
                          ? 'Execution failed'
                          : selectedTask.status === 'cancelled'
                            ? 'Execution cancelled'
                            : 'Task actions unavailable'}
                    </span>
                  )}
                </div>

                <div className="logs-section">
                  <div className="logs-heading">
                    <div>
                      <h3>Execution logs</h3>
                      <p>Persistent task events and live updates</p>
                    </div>
                    <span className="live-indicator">
                      <span /> LIVE
                    </span>
                  </div>

                  <div className="log-list">
                    {loadingLogs ? (
                      <div className="empty-state">Loading execution logs...</div>
                    ) : logs.length === 0 ? (
                      <div className="empty-state compact">
                        <span>No execution logs yet.</span>
                        <span>Run this task to see activity here.</span>
                      </div>
                    ) : (
                      logs.map((log) => (
                        <article className="log-entry" key={log.id}>
                          <div className="log-marker" />
                          <div className="log-content">
                            <div className="log-title-row">
                              <strong>{log.eventType.replaceAll('_', ' ')}</strong>
                              <time>{new Date(log.createdAt).toLocaleTimeString()}</time>
                            </div>
                            <pre>{JSON.stringify(log.payload, null, 2)}</pre>
                            <span className="log-id">EVENT #{log.id}</span>
                          </div>
                        </article>
                      ))
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="empty-state detail-empty">
                <div className="empty-icon">◇</div>
                <strong>Select a task</strong>
                <span>Choose a task from the list to inspect its details and logs.</span>
              </div>
            )}
          </div>
        </section>
      </main>

      {showCreateForm && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setShowCreateForm(false)
            }
          }}
        >
          <section
            className="create-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-task-title"
          >
            <div className="modal-header">
              <div>
                <span className="sidebar-label">NEW EXECUTION</span>
                <h2 id="create-task-title">Create task</h2>
              </div>
              <button
                className="close-button"
                type="button"
                onClick={() => setShowCreateForm(false)}
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <form onSubmit={(event) => void handleCreateTask(event)}>
              <label>
                Task title
                <input
                  required
                  autoFocus
                  value={form.title}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, title: event.target.value }))
                  }
                  placeholder="e.g. Add authentication"
                />
              </label>

              <label>
                Description
                <textarea
                  rows={4}
                  value={form.description}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, description: event.target.value }))
                  }
                  placeholder="Describe what the agent should do..."
                />
              </label>

              <label>
                Workspace path
                <input
                  required
                  value={form.workspacePath}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, workspacePath: event.target.value }))
                  }
                  placeholder="/Users/you/Documents/work/project"
                />
                <span className="field-hint">
                  Absolute path to the project directory the agent can work in.
                </span>
              </label>

              <div className="modal-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                >
                  Cancel
                </button>
                <button className="primary-button" type="submit" disabled={creating}>
                  {creating ? 'Creating...' : 'Create task'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  )
}

export default App
