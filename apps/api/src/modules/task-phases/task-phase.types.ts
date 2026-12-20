
export type PhaseType =
  | "brainstorm"
  | "planning"
  | "implementation";

export type PhaseStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "skipped";

export interface TaskPhase {
  id: string;
  taskId: string;
  phaseType: PhaseType;
  status: PhaseStatus;
  sequence: number;
  input: Record<string, unknown>;
  outputText: string | null;
  feedback: string | null;
  revision: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTaskPhaseInput {
  taskId: string;
  phaseType: PhaseType;
  sequence: number;
  input?: Record<string, unknown>;
}

export interface UpdateTaskPhaseInput {
  status?: PhaseStatus;
  input?: Record<string, unknown>;
  outputText?: string | null;
  feedback?: string | null;
  revision?: number;
  startedAt?: string | null;
  completedAt?: string | null;
}
