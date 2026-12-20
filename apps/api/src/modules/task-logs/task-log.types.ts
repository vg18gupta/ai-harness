export interface TaskLog {
  id: number;
  taskId: string;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CreateTaskLogInput {
  taskId: string;
  eventType: string;
  payload: Record<string, unknown>;
}