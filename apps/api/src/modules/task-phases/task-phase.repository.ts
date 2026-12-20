
import { database } from "../../database/database";

import type {
  CreateTaskPhaseInput,
  TaskPhase,
  UpdateTaskPhaseInput,
} from "./task-phase.types";

interface TaskPhaseRow {
  id: string;
  task_id: string;
  phase_type: TaskPhase["phaseType"];
  status: TaskPhase["status"];
  sequence: number;
  input_json: string;
  output_text: string | null;
  feedback: string | null;
  revision: number;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

const toTaskPhase = (row: TaskPhaseRow): TaskPhase => ({
  id: row.id,
  taskId: row.task_id,
  phaseType: row.phase_type,
  status: row.status,
  sequence: row.sequence,
  input: JSON.parse(row.input_json) as Record<string, unknown>,
  outputText: row.output_text,
  feedback: row.feedback,
  revision: row.revision,
  startedAt: row.started_at,
  completedAt: row.completed_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const taskPhaseRepository = {
  createMany(inputs: CreateTaskPhaseInput[]): TaskPhase[] {
    const now = new Date().toISOString();

    const insert = database.query(`
      INSERT INTO task_phases (
        id, task_id, phase_type, status, sequence,
        input_json, revision, created_at, updated_at
      )
      VALUES (?, ?, ?, 'pending', ?, ?, 1, ?, ?)
    `);

    const transaction = database.transaction(() => {
      for (const input of inputs) {
        insert.run(
          crypto.randomUUID(),
          input.taskId,
          input.phaseType,
          input.sequence,
          JSON.stringify(input.input ?? {}),
          now,
          now,
        );
      }
    });

    transaction();

    return this.findByTaskId(inputs[0].taskId);
  },

  findById(id: string): TaskPhase | null {
    const row = database
      .query("SELECT * FROM task_phases WHERE id = ?")
      .get(id) as TaskPhaseRow | null;

    return row ? toTaskPhase(row) : null;
  },

  findByTaskId(taskId: string): TaskPhase[] {
    const rows = database
      .query(`
        SELECT *
        FROM task_phases
        WHERE task_id = ?
        ORDER BY sequence ASC
      `)
      .all(taskId) as TaskPhaseRow[];

    return rows.map(toTaskPhase);
  },

  findByTaskAndType(
    taskId: string,
    phaseType: TaskPhase["phaseType"],
  ): TaskPhase | null {
    const row = database
      .query(`
        SELECT *
        FROM task_phases
        WHERE task_id = ? AND phase_type = ?
      `)
      .get(taskId, phaseType) as TaskPhaseRow | null;

    return row ? toTaskPhase(row) : null;
  },

  update(
    id: string,
    input: UpdateTaskPhaseInput,
  ): TaskPhase | null {
    const existing = this.findById(id);

    if (!existing) return null;

    const updated = {
      status: input.status ?? existing.status,
      input: input.input ?? existing.input,
      outputText: input.outputText === undefined
        ? existing.outputText
        : input.outputText,
      feedback: input.feedback === undefined
        ? existing.feedback
        : input.feedback,
      revision: input.revision ?? existing.revision,
      startedAt: input.startedAt === undefined
        ? existing.startedAt
        : input.startedAt,
      completedAt: input.completedAt === undefined
        ? existing.completedAt
        : input.completedAt,
    };

    database.query(`
      UPDATE task_phases
      SET status = ?,
          input_json = ?,
          output_text = ?,
          feedback = ?,
          revision = ?,
          started_at = ?,
          completed_at = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      updated.status,
      JSON.stringify(updated.input),
      updated.outputText,
      updated.feedback,
      updated.revision,
      updated.startedAt,
      updated.completedAt,
      new Date().toISOString(),
      id,
    );

    return this.findById(id);
  },
};
