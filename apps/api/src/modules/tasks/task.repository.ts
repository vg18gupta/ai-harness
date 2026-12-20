import { database } from "../../database/database";

import type {
  CreateTaskInput,
  Task,
  UpdateTaskInput,
} from "./task.types";

interface TaskRow {
  id: string;
  title: string;
  description: string;
  workspace_path: string;
  status: Task["status"];
  created_at: string;
  updated_at: string;
}

const toTask = (row: TaskRow): Task => ({
  id: row.id,
  title: row.title,
  description: row.description,
  workspacePath: row.workspace_path,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const taskRepository = {
  create(input: CreateTaskInput): Task {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    database
      .query(
        `INSERT INTO tasks (
          id,
          title,
          description,
          workspace_path,
          status,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        id,
        input.title,
        input.description,
        input.workspacePath,
        now,
        now,
      );

    return {
      id,
      title: input.title,
      description: input.description,
      workspacePath: input.workspacePath,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
  },

  findById(id: string): Task | null {
    const row = database
      .query("SELECT * FROM tasks WHERE id = ?")
      .get(id) as TaskRow | null;

    return row ? toTask(row) : null;
  },

  findAll(): Task[] {
    const rows = database
      .query("SELECT * FROM tasks ORDER BY created_at DESC")
      .all() as TaskRow[];

    return rows.map(toTask);
  },

  update(id: string, input: UpdateTaskInput): Task | null {
    const existingTask = this.findById(id);

    if (!existingTask) {
      return null;
    }

    const updatedTask = {
      title: input.title ?? existingTask.title,
      description: input.description ?? existingTask.description,
      status: input.status ?? existingTask.status,
    };

    const now = new Date().toISOString();

    database
      .query(
        `UPDATE tasks
        SET title = ?, description = ?, status = ?, updated_at = ?
        WHERE id = ?`,
      )
      .run(
        updatedTask.title,
        updatedTask.description,
        updatedTask.status,
        now,
        id,
      );

    return this.findById(id);
  },
};