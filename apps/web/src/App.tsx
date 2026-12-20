
import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";

const API = "/api";

type TaskStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "awaiting_approval";

type PhaseType = "brainstorm" | "planning" | "implementation";

interface Task {
  id: string;
  title: string;
  description: string;
  workspacePath: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
}

interface TaskPhase {
  id: string;
  taskId: string;
  phaseType: PhaseType;
  status: TaskStatus;
  sequence: number;
  input: Record<string, unknown>;
  outputText: string | null;
  feedback: string | null;
  revision: number;
  startedAt: string | null;
  completedAt: string | null;
}

interface TaskLog {
  id: number;
  taskId: string;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

async function request<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(body || `Request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

function normalizeLogs(result: unknown): TaskLog[] {
  if (Array.isArray(result)) return result as TaskLog[];

  if (
    result &&
    typeof result === "object" &&
    "logs" in result &&
    Array.isArray(result.logs)
  ) {
    return result.logs as TaskLog[];
  }

  return [];
}

const phaseLabels: Record<PhaseType, string> = {
  brainstorm: "Brainstorm",
  planning: "Planning",
  implementation: "Implementation",
};

function Status({ status }: { status: string }) {
  return (
    <span className={`status status-${status}`}>
      {status.replaceAll("_", " ")}
    </span>
  );
}

function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [phases, setPhases] = useState<TaskPhase[]>([]);
  const [logs, setLogs] = useState<TaskLog[]>([]);
  const [selectedPhase, setSelectedPhase] = useState<TaskPhase | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [workspacePath, setWorkspacePath] = useState("");
  const [feedback, setFeedback] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const lastLogId = useRef(0);

  const selectedTask =
    tasks.find((task) => task.id === selectedTaskId) ?? null;

  const loadTasks = useCallback(async () => {
    try {
      const result = await request<Task[]>("/tasks");
      setTasks(result);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load tasks",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetails = useCallback(async (taskId: string) => {
    try {
      const [phaseResult, logResult] = await Promise.all([
        request<{ phases: TaskPhase[] }>(`/tasks/${taskId}/phases`),
        request<unknown>(`/tasks/${taskId}/logs?limit=1000`),
      ]);

      const normalizedLogs = normalizeLogs(logResult);

      setPhases(phaseResult.phases);
      setLogs(normalizedLogs);

      lastLogId.current = normalizedLogs.reduce(
        (max, log) => Math.max(max, log.id),
        0,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load task details",
      );
    }
  }, []);

  // Initial task load and periodic status refresh.
  useEffect(() => {
    void loadTasks();

    const timer = window.setInterval(() => {
      void loadTasks();
    }, 10000);

    return () => window.clearInterval(timer);
  }, [loadTasks]);

  // Load details only when the selected task ID changes.
  useEffect(() => {
    if (!selectedTaskId) {
      setPhases([]);
      setLogs([]);
      setSelectedPhase(null);
      lastLogId.current = 0;
      return;
    }

    setPhases([]);
    setLogs([]);
    setSelectedPhase(null);
    lastLogId.current = 0;

    void loadDetails(selectedTaskId);
  }, [selectedTaskId, loadDetails]);

  // One SSE connection per selected task.
  useEffect(() => {
    if (!selectedTaskId) return;

    const taskId = selectedTaskId;

    const source = new EventSource(
      `${API}/tasks/${taskId}/events?after=${lastLogId.current}`,
    );

    source.addEventListener("task_event", (event) => {
  try {
    const log = JSON.parse(
      (event as MessageEvent).data,
    ) as TaskLog;

    if (typeof log.id !== "number") return;
    if (log.id <= lastLogId.current) return;

    lastLogId.current = log.id;

    setLogs((current) => {
      if (current.some((item) => item.id === log.id)) {
        return current;
      }

      return [...current, log];
    });

    const stateChangeEvents = new Set([
      "task_phase_started",
      "task_phase_awaiting_approval",
      "task_phase_approved",
      "task_phase_revision_requested",
      "task_phase_failed",
      "task_execution_completed",
      "task_execution_cancelled",
    ]);

    if (stateChangeEvents.has(log.eventType)) {
      void loadDetails(taskId);
      void loadTasks();
    }
  } catch (err) {
    console.error("Unable to process task event:", err);
  }
});

    source.onerror = () => {
      // EventSource reconnects automatically.
    };

    return () => {
      source.close();
    };
  }, [selectedTaskId]);

  async function createTask(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");

    try {
      const task = await request<Task>("/tasks", {
        method: "POST",
        body: JSON.stringify({
          title,
          description,
          workspacePath,
        }),
      });

      setShowCreate(false);
      setTitle("");
      setDescription("");
      setWorkspacePath("");

      await loadTasks();
      setSelectedTaskId(task.id);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to create task",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function perform(
    path: string,
    method: string,
    body?: unknown,
  ) {
    setError("");

    try {
      await request(path, {
        method,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

      await loadTasks();

      if (selectedTaskId) {
        await loadDetails(selectedTaskId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function runTask() {
    if (!selectedTaskId) return;
    await perform(`/tasks/${selectedTaskId}/run`, "POST");
  }

  async function cancelTask() {
    if (!selectedTaskId) return;
    await perform(`/tasks/${selectedTaskId}/cancel`, "POST");
  }

  async function reviewPhase(decision: "approve" | "revise") {
    if (!selectedTaskId || !selectedPhase) return;

    if (decision === "revise" && !feedback.trim()) return;

    const body =
      decision === "approve"
        ? { decision }
        : { decision, feedback };

    await perform(
      `/tasks/${selectedTaskId}/phases/${selectedPhase.phaseType}/review`,
      "POST",
      body,
    );

    setFeedback("");
    setSelectedPhase(null);
  }

  const counts = {
    total: tasks.length,
    running: tasks.filter((task) => task.status === "running").length,
    completed: tasks.filter((task) => task.status === "completed").length,
    failed: tasks.filter((task) => task.status === "failed").length,
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">A</div>
          <div>
            <strong>AI Harness</strong>
            <span>Agent workspace</span>
          </div>
        </div>

        <div className="sidebar-label">WORKSPACE</div>
        <button className="nav-item active">▦ &nbsp; Tasks</button>

        <div className="sidebar-bottom">
          <div className="connection">
            <span className="online-dot" />
            API connected
          </div>
          <span className="muted">localhost:3789</span>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <div className="eyebrow">DEVELOPER WORKSPACE</div>
            <h1>Tasks</h1>
          </div>

          <button
            className="primary-button"
            onClick={() => setShowCreate(true)}
          >
            + New task
          </button>
        </header>

        {error && (
          <div className="error-banner">
            {error}
            <button onClick={() => setError("")}>Dismiss</button>
          </div>
        )}

        <section className="stats-grid">
          <Stat label="Total tasks" value={counts.total} />
          <Stat label="Running" value={counts.running} />
          <Stat label="Completed" value={counts.completed} />
          <Stat label="Failed" value={counts.failed} />
        </section>

        <div className="workspace">
          <section className="task-panel">
            <div className="panel-heading">
              <div>
                <h2>All tasks</h2>
                <span>{tasks.length} tasks in workspace</span>
              </div>

              <button
                className="icon-button"
                onClick={() => void loadTasks()}
              >
                ↻
              </button>
            </div>

            {loading ? (
              <div className="empty">Loading tasks...</div>
            ) : tasks.length === 0 ? (
              <div className="empty">
                No tasks yet. Create your first task.
              </div>
            ) : (
              <div className="task-list">
                {tasks.map((task) => (
                  <button
                    key={task.id}
                    className={`task-item ${
                      selectedTaskId === task.id ? "selected" : ""
                    }`}
                    onClick={() => setSelectedTaskId(task.id)}
                  >
                    <div className="task-item-top">
                      <strong>{task.title}</strong>
                      <Status status={task.status} />
                    </div>

                    <p>{task.description}</p>

                    <span className="task-date">
                      {new Date(task.createdAt).toLocaleString()}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="detail-panel">
            {!selectedTask ? (
              <div className="empty detail-empty">
                <div className="empty-icon">◫</div>
                <h2>Select a task</h2>
                <p>
                  Choose a task to inspect its phases and execution logs.
                </p>
              </div>
            ) : (
              <>
                <div className="detail-header">
                  <div>
                    <div className="eyebrow">TASK DETAILS</div>
                    <h2>{selectedTask.title}</h2>
                    <p>{selectedTask.description}</p>
                  </div>

                  <Status status={selectedTask.status} />
                </div>

                <div className="workspace-path">
                  <span>WORKSPACE</span>
                  <code>
                    {selectedTask.workspacePath || "Not configured"}
                  </code>
                </div>

                <div className="action-row">
                  {selectedTask.status === "pending" && (
                    <button className="primary-button" onClick={runTask}>
                      ▶ Run task
                    </button>
                  )}

                  {selectedTask.status === "running" && (
                    <button className="danger-button" onClick={cancelTask}>
                      ■ Cancel task
                    </button>
                  )}

                  <button
                    className="secondary-button"
                    onClick={() => void loadDetails(selectedTask.id)}
                  >
                    ↻ Refresh
                  </button>
                </div>

                <div className="section-heading">
                  <h3>Execution pipeline</h3>
                  <span>3 phases</span>
                </div>

                <div className="phase-list">
                  {(
                    [
                      "brainstorm",
                      "planning",
                      "implementation",
                    ] as PhaseType[]
                  ).map((type, index) => {
                    const phase = phases.find(
                      (item) => item.phaseType === type,
                    );

                    return (
                      <button
                        key={type}
                        className={`phase-card ${
                          selectedPhase?.phaseType === type
                            ? "phase-selected"
                            : ""
                        }`}
                        onClick={() => {
                          if (phase) setSelectedPhase(phase);
                        }}
                      >
                        <div className="phase-number">{index + 1}</div>

                        <div className="phase-info">
                          <strong>{phaseLabels[type]}</strong>
                          <span>
                            {phase
                              ? `Revision ${phase.revision}`
                              : "Not started"}
                          </span>
                        </div>

                        <Status status={phase?.status ?? "pending"} />

                        {phase?.outputText && (
                          <span className="view-output">
                            View output →
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {selectedPhase && (
                  <div className="phase-output">
                    <div className="output-heading">
                      <div>
                        <h3>
                          {phaseLabels[selectedPhase.phaseType]} output
                        </h3>
                        <Status status={selectedPhase.status} />
                      </div>

                      <button
                        className="icon-button"
                        onClick={() => setSelectedPhase(null)}
                      >
                        ×
                      </button>
                    </div>

                    <pre>
                      {selectedPhase.outputText ||
                        "No output available yet."}
                    </pre>

                    {selectedPhase.status === "awaiting_approval" && (
                      <div className="review-box">
                        <h4>Review this phase</h4>

                        <textarea
                          value={feedback}
                          onChange={(event) =>
                            setFeedback(event.target.value)
                          }
                          placeholder="Describe what should change..."
                        />

                        <div className="review-actions">
                          <button
                            className="secondary-button"
                            disabled={!feedback.trim()}
                            onClick={() => void reviewPhase("revise")}
                          >
                            Request revision
                          </button>

                          <button
                            className="primary-button"
                            onClick={() => void reviewPhase("approve")}
                          >
                            Approve phase
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="section-heading logs-heading">
                  <h3>Execution logs</h3>
                  <span>{logs.length} events · Live</span>
                </div>

                <div className="logs">
                  {logs.length === 0 ? (
                    <div className="empty">
                      No execution events yet.
                    </div>
                  ) : (
                    logs.map((log) => (
                      <div className="log-item" key={log.id}>
                        <span className="log-time">
                          {new Date(log.createdAt).toLocaleTimeString()}
                        </span>

                        <span className="log-event">
                          {log.eventType}
                        </span>

                        <span className="log-payload">
                          {JSON.stringify(log.payload)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      </main>

      {showCreate && (
        <div
          className="modal-backdrop"
          onClick={() => setShowCreate(false)}
        >
          <form
            className="modal"
            onSubmit={createTask}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-heading">
              <h2>Create a task</h2>

              <button
                type="button"
                className="icon-button"
                onClick={() => setShowCreate(false)}
              >
                ×
              </button>
            </div>

            <label>Task title</label>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
              placeholder="Build a calculator"
            />

            <label>Description</label>
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              required
              placeholder="Describe what the agent should build..."
            />

            <label>Workspace path</label>
            <input
              value={workspacePath}
              onChange={(event) => setWorkspacePath(event.target.value)}
              required
              placeholder="/Users/.../my-project"
            />

            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setShowCreate(false)}
              >
                Cancel
              </button>

              <button
                className="primary-button"
                disabled={submitting}
              >
                {submitting ? "Creating..." : "Create task"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
}: {
  label: string;
  value: number;
}) {
  return (
    <div className="stat-card">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export default App;
