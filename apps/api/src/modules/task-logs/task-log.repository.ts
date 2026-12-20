import { database } from "../../database/database";

import type {
  CreateTaskLogInput,
  TaskLog,
} from "./task-log.types";

interface TaskLogRow {
  id: number;
  task_id: string;
  event_type: string;
  payload_json: string;
  created_at: string;
}

const toTaskLog = (row: TaskLogRow): TaskLog => ({
  id: row.id,
  taskId: row.task_id,
  eventType: row.event_type,
  payload: JSON.parse(row.payload_json) as Record<string, unknown>,
  createdAt: row.created_at,
});

export const taskLogRepository = {
  create(input: CreateTaskLogInput): TaskLog {
    const now = new Date().toISOString();

    const result = database
      .query(
        `INSERT INTO task_logs (
          task_id,
          event_type,
          payload_json,
          created_at
        )
        VALUES (?, ?, ?, ?)`,
      )
      .run(
        input.taskId,
        input.eventType,
        JSON.stringify(input.payload),
        now,
      );

    return {
      id: Number(result.lastInsertRowid),
      taskId: input.taskId,
      eventType: input.eventType,
      payload: input.payload,
      createdAt: now,
    };
  },

  findByTaskId(
    taskId: string,
    limit = 500,
  ): TaskLog[] {
    const rows = database
      .query(
        `SELECT *
        FROM task_logs
        WHERE task_id = ?
        ORDER BY id ASC
        LIMIT ?`,
      )
      .all(taskId, limit) as TaskLogRow[];

    return rows.map(toTaskLog);
  },


  findAfter(
    taskId: string,
    afterId: number,
    limit = 1000,
  ): TaskLog[] {
    const rows = database
      .query(
        `SELECT *
        FROM task_logs
        WHERE task_id = ? AND id > ?
        ORDER BY id ASC
        LIMIT ?`,
      )
      .all(taskId, afterId, limit) as TaskLogRow[];

    return rows.map(toTaskLog);
  },

};