
import { Effect } from "effect";
import { statSync } from "node:fs";
import { resolve } from "node:path";

import { TaskService } from "../modules/tasks/task.service";
import { TaskLogService } from "../modules/task-logs/task-log.service";
import { TaskPhaseService } from "../modules/task-phases/task-phase.service";
import { TaskEventBroker } from "../modules/task-logs/task-event-broker";

import type { Task } from "../modules/tasks/task.types";
import type { TaskLog } from "../modules/task-logs/task-log.types";
import type {
  PhaseType,
  TaskPhase,
  UpdateTaskPhaseInput,
} from "../modules/task-phases/task-phase.types";

import { PiProcessManager } from "../runtime/pi-process-manager";
import { PhaseEngine } from "./phase-engine";

interface ActiveExecution {
  cancelRequested: boolean;
  completion: Promise<void>;
}

interface TaskOrchestratorOptions {
  runTimeoutMs?: number;
}

type ReviewDecision =
  | { decision: "approve" }
  | { decision: "revise"; feedback: string };

const PHASES: PhaseType[] = [
  "brainstorm",
  "planning",
  "implementation",
];

export class TaskOrchestrator {
  private executions = new Map<string, ActiveExecution>();
  private readonly runTimeoutMs: number;
  private readonly phaseEngine: PhaseEngine;

  constructor(
    private readonly piProcessManager: PiProcessManager,
    private readonly eventBroker: TaskEventBroker,
    options: TaskOrchestratorOptions = {},
  ) {
    this.runTimeoutMs = options.runTimeoutMs ?? 30 * 60 * 1000;

    if (!Number.isFinite(this.runTimeoutMs) || this.runTimeoutMs <= 0) {
      throw new Error("Task execution timeout must be positive");
    }

    this.phaseEngine = new PhaseEngine(piProcessManager);
  }

  private async getTask(id: string): Promise<Task | null> {
    const program = Effect.gen(function* () {
      const tasks = yield* TaskService;
      return yield* tasks.findById(id);
    });

    return Effect.runPromise(
      Effect.provide(program, TaskService.layer),
    );
  }

  private async updateTask(
    id: string,
    status: Task["status"],
  ): Promise<Task> {
    const program = Effect.gen(function* () {
      const tasks = yield* TaskService;
      return yield* tasks.update(id, { status });
    });

    const task = await Effect.runPromise(
      Effect.provide(program, TaskService.layer),
    );

    if (!task) throw new Error("Task not found");

    return task;
  }

  private async getPhases(taskId: string): Promise<TaskPhase[]> {
    const program = Effect.gen(function* () {
      const phases = yield* TaskPhaseService;
      return yield* phases.findByTaskId(taskId);
    });

    return Effect.runPromise(
      Effect.provide(program, TaskPhaseService.layer),
    );
  }

  private async getPhase(
    taskId: string,
    phaseType: PhaseType,
  ): Promise<TaskPhase | null> {
    const program = Effect.gen(function* () {
      const phases = yield* TaskPhaseService;
      return yield* phases.findByTaskAndType(taskId, phaseType);
    });

    return Effect.runPromise(
      Effect.provide(program, TaskPhaseService.layer),
    );
  }

  private async updatePhase(
    phaseId: string,
    input: UpdateTaskPhaseInput,
  ): Promise<TaskPhase> {
    const program = Effect.gen(function* () {
      const phases = yield* TaskPhaseService;
      return yield* phases.update(phaseId, input);
    });

    const phase = await Effect.runPromise(
      Effect.provide(program, TaskPhaseService.layer),
    );

    if (!phase) throw new Error("Task phase not found");

    return phase;
  }

  private appendLog(
    taskId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): void {
    const program = Effect.gen(function* () {
      const logs = yield* TaskLogService;
      return yield* logs.append({ taskId, eventType, payload });
    });

    try {
      const log = Effect.runSync(
        Effect.provide(program, TaskLogService.layer),
      );

      this.eventBroker.publish(log);
    } catch (error) {
      console.error(`Failed to persist task log for ${taskId}:`, error);
    }
  }

  private validateWorkspace(workspacePath: string): string {
    const absolutePath = resolve(workspacePath);
    const stats = statSync(absolutePath);

    if (!stats.isDirectory()) {
      throw new Error(`Workspace path is not a directory: ${absolutePath}`);
    }

    return absolutePath;
  }

  async startTask(taskId: string): Promise<Task> {
    if (this.executions.has(taskId)) {
      throw new Error("Task is already being executed");
    }

    const task = await this.getTask(taskId);

    if (!task) throw new Error("Task not found");

    if (task.status !== "pending") {
      throw new Error(`Task cannot be executed from status: ${task.status}`);
    }

    const workspacePath = this.validateWorkspace(task.workspacePath);

    const phasesProgram = Effect.gen(function* () {
      const phases = yield* TaskPhaseService;

      return yield* phases.createMany(
        PHASES.map((phaseType, index) => ({
          taskId,
          phaseType,
          sequence: index + 1,
          input: { workspacePath },
        })),
      );
    });

    await Effect.runPromise(
      Effect.provide(phasesProgram, TaskPhaseService.layer),
    );

    const runningTask = await this.updateTask(taskId, "running");

    const execution: ActiveExecution = {
      cancelRequested: false,
      completion: Promise.resolve(),
    };

    this.executions.set(taskId, execution);

    this.appendLog(taskId, "task_execution_started", {
      workspacePath,
      workflow: PHASES,
    });

    this.launchPhase(task, "brainstorm", execution);

    return runningTask;
  }

  private launchPhase(
    task: Task,
    phaseType: PhaseType,
    execution: ActiveExecution,
    previousOutput?: string | null,
    feedback?: string | null,
  ): void {
    execution.completion = this.executePhase(
      task,
      phaseType,
      execution,
      previousOutput,
      feedback,
    );
  }

  private async executePhase(
    task: Task,
    phaseType: PhaseType,
    execution: ActiveExecution,
    previousOutput?: string | null,
    feedback?: string | null,
  ): Promise<void> {
    const phase = await this.getPhase(task.id, phaseType);

    if (!phase) throw new Error(`Missing ${phaseType} phase`);

    if (execution.cancelRequested) return;

    const startedAt = new Date().toISOString();

    await this.updatePhase(phase.id, {
      status: "running",
      startedAt,
      completedAt: null,
      feedback: feedback ?? phase.feedback,
    });

    this.appendLog(task.id, "task_phase_started", {
      phaseType,
      revision: phase.revision,
    });

    try {
      const output = await this.phaseEngine.run({
        task,
        phaseType,
        revision: phase.revision,
        previousOutput,
        feedback,
        runTimeoutMs: this.runTimeoutMs,
        onMessage: (message) => {
          const eventType =
            typeof message.type === "string" ? message.type : "unknown";

          this.appendLog(task.id, eventType, {
            phaseType,
            revision: phase.revision,
            message,
          });
        },
      });

      if (execution.cancelRequested) return;

      const requiresApproval =
        phaseType === "brainstorm" || phaseType === "planning";

      await this.updatePhase(phase.id, {
        status: requiresApproval ? "awaiting_approval" : "completed",
        outputText: output,
        completedAt: requiresApproval ? null : new Date().toISOString(),
      });

      if (requiresApproval) {
        await this.updateTask(task.id, "awaiting_approval");

        this.appendLog(task.id, "task_phase_awaiting_approval", {
          phaseType,
          revision: phase.revision,
          output,
        });

        this.executions.delete(task.id);
        return;
      }

      await this.updateTask(task.id, "completed");

      this.appendLog(task.id, "task_execution_completed", {
        phaseType,
        revision: phase.revision,
        output,
      });

      this.executions.delete(task.id);
    } catch (error) {
      if (execution.cancelRequested) {
        await this.updateTask(task.id, "cancelled").catch(() => undefined);

        this.appendLog(task.id, "task_execution_cancelled", {
          phaseType,
          reason: "user_requested",
        });
      } else {
        const message =
          error instanceof Error ? error.message : String(error);

        await this.updatePhase(phase.id, {
          status: "failed",
          completedAt: new Date().toISOString(),
        }).catch(() => undefined);

        await this.updateTask(task.id, "failed").catch(() => undefined);

        this.appendLog(task.id, "task_phase_failed", {
          phaseType,
          revision: phase.revision,
          error: message,
        });
      }

      this.executions.delete(task.id);
    }
  }

  async reviewPhase(
    taskId: string,
    phaseType: PhaseType,
    review: ReviewDecision,
  ): Promise<Task> {
    if (phaseType === "implementation") {
      throw new Error("Implementation phase does not require approval");
    }

    const task = await this.getTask(taskId);

    if (!task) throw new Error("Task not found");

    if (task.status !== "awaiting_approval") {
      throw new Error("Task is not awaiting approval");
    }

    if (this.executions.has(taskId)) {
      throw new Error("Task already has an active execution");
    }

    const phase = await this.getPhase(taskId, phaseType);

    if (!phase || phase.status !== "awaiting_approval") {
      throw new Error("Phase is not awaiting approval");
    }

    if (review.decision === "revise" && !review.feedback.trim()) {
      throw new Error("Revision feedback is required");
    }

    const execution: ActiveExecution = {
      cancelRequested: false,
      completion: Promise.resolve(),
    };

    this.executions.set(taskId, execution);

    if (review.decision === "revise") {
      const previousOutput = phase.outputText;

      this.appendLog(taskId, "task_phase_revision_requested", {
        phaseType,
        previousRevision: phase.revision,
        feedback: review.feedback,
        previousOutput,
      });

      await this.updatePhase(phase.id, {
        status: "pending",
        revision: phase.revision + 1,
        feedback: review.feedback,
      });

      await this.updateTask(taskId, "running");

      this.launchPhase(
        task,
        phaseType,
        execution,
        previousOutput,
        review.feedback,
      );

      return (await this.getTask(taskId))!;
    }

    await this.updatePhase(phase.id, {
      status: "completed",
      completedAt: new Date().toISOString(),
    });

    this.appendLog(taskId, "task_phase_approved", {
      phaseType,
      revision: phase.revision,
    });

    const nextPhase = phaseType === "brainstorm"
      ? "planning"
      : "implementation";

    await this.updateTask(taskId, "running");

    this.launchPhase(task, nextPhase, execution);

    return (await this.getTask(taskId))!;
  }

  async cancelTask(taskId: string): Promise<Task> {
    const task = await this.getTask(taskId);

    if (!task) throw new Error("Task not found");

    if (task.status === "pending" || task.status === "awaiting_approval") {
      const phases = await this.getPhases(taskId);

      for (const phase of phases) {
        if (
          phase.status === "pending" ||
          phase.status === "awaiting_approval"
        ) {
          await this.updatePhase(phase.id, {
            status: "skipped",
            completedAt: new Date().toISOString(),
          });
        }
      }

      const cancelled = await this.updateTask(taskId, "cancelled");

      this.appendLog(taskId, "task_execution_cancelled", {
        reason: "cancelled_without_active_phase",
      });

      return cancelled;
    }

    if (task.status !== "running") {
      throw new Error("Task is not currently running");
    }

    const execution = this.executions.get(taskId);

    if (!execution) {
      throw new Error("Task execution is not available");
    }

    execution.cancelRequested = true;

    this.appendLog(taskId, "task_cancellation_requested", {
      reason: "user_requested",
    });

    await this.phaseEngine.cancel(taskId);
    await execution.completion;

    const updatedTask = await this.getTask(taskId);

    if (!updatedTask) throw new Error("Task not found after cancellation");

    return updatedTask;
  }

  getActiveTaskIds(): string[] {
    return [...this.executions.keys()];
  }

  async stopAll(): Promise<void> {
    const activeTasks = [...this.executions.entries()];

    await Promise.all(
      activeTasks.map(async ([taskId, execution]) => {
        execution.cancelRequested = true;
        await this.phaseEngine.cancel(taskId);
        await execution.completion;
      }),
    );

    await this.piProcessManager.stopAll();
  }
}
