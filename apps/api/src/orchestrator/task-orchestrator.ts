
import { Effect } from "effect";
import { statSync } from "node:fs";
import { resolve } from "node:path";

import { TaskService } from "../modules/tasks/task.service";
import { TaskLogService } from "../modules/task-logs/task-log.service";

import type { Task } from "../modules/tasks/task.types";

import {
  PiProcessManager,
  PiRunTimeoutError,
} from "../runtime/pi-process-manager";

interface ActiveExecution {
  processId: string;
  cancelRequested: boolean;
  settling: boolean;
  completion: Promise<void>;
  cancellation?: Promise<void>;
  unsubscribe: () => void;
}

interface TaskOrchestratorOptions {
  runTimeoutMs?: number;
}

const ABORT_TIMEOUT_MS = 10000;
const CANCELLATION_GRACE_MS = 10000;

const isRecord = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const getAgentError = (
  event: Record<string, unknown>,
): string | null => {
  const messages = Array.isArray(event.messages)
    ? event.messages
    : [];

  const assistantMessages = messages.filter(
    (message): message is Record<string, unknown> =>
      isRecord(message) && message.role === "assistant",
  );

  const finalMessage = assistantMessages.at(-1);

  if (finalMessage?.stopReason !== "error") {
    return null;
  }

  return typeof finalMessage.errorMessage === "string"
    ? finalMessage.errorMessage
    : "Pi agent execution failed";
};

export class TaskOrchestrator {
  private executions = new Map<string, ActiveExecution>();
  private readonly runTimeoutMs: number;

  constructor(
    private readonly piProcessManager: PiProcessManager,
    options: TaskOrchestratorOptions = {},
  ) {
    this.runTimeoutMs =
      options.runTimeoutMs ?? 30 * 60 * 1000;

    if (
      !Number.isFinite(this.runTimeoutMs) ||
      this.runTimeoutMs <= 0
    ) {
      throw new Error("Task execution timeout must be positive");
    }
  }

  private getTask(id: string): Promise<Task | null> {
    const program = Effect.gen(function* () {
      const tasks = yield* TaskService;
      return yield* tasks.findById(id);
    });

    return Effect.runPromise(
      Effect.provide(program, TaskService.layer),
    );
  }

  private updateTask(
    id: string,
    input: { status: Task["status"] },
  ): Promise<Task | null> {
    const program = Effect.gen(function* () {
      const tasks = yield* TaskService;
      return yield* tasks.update(id, input);
    });

    return Effect.runPromise(
      Effect.provide(program, TaskService.layer),
    );
  }

  private appendLog(
    taskId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): void {
    const program = Effect.gen(function* () {
      const logs = yield* TaskLogService;

      return yield* logs.append({
        taskId,
        eventType,
        payload,
      });
    });

    try {
      Effect.runSync(
        Effect.provide(program, TaskLogService.layer),
      );
    } catch (error) {
      console.error(
        `Failed to persist task log for ${taskId}:`,
        error,
      );
    }
  }

  private validateWorkspace(workspacePath: string): string {
    const absolutePath = resolve(workspacePath);
    const stats = statSync(absolutePath);

    if (!stats.isDirectory()) {
      throw new Error(
        `Workspace path is not a directory: ${absolutePath}`,
      );
    }

    return absolutePath;
  }

  async startTask(taskId: string): Promise<Task> {
    if (this.executions.has(taskId)) {
      throw new Error("Task is already being executed");
    }

    const task = await this.getTask(taskId);

    if (!task) {
      throw new Error("Task not found");
    }

    if (task.status !== "pending") {
      throw new Error(
        `Task cannot be executed from status: ${task.status}`,
      );
    }

    const workspacePath = this.validateWorkspace(
      task.workspacePath,
    );

    const processId = `task-${taskId}`;

    this.piProcessManager.start(processId, {
      cwd: workspacePath,
    });

    const unsubscribe = this.piProcessManager.subscribe(
      processId,
      (message) => {
        const eventType =
          typeof message.type === "string"
            ? message.type
            : "unknown";

        this.appendLog(taskId, eventType, message);
      },
    );

    // Register execution before awaiting the database update.
    // This prevents cancellation from missing a newly started process.
    const execution: ActiveExecution = {
      processId,
      cancelRequested: false,
      settling: false,
      completion: Promise.resolve(),
      unsubscribe,
    };

    this.executions.set(taskId, execution);

    let runningTask: Task | null;

    try {
      runningTask = await this.updateTask(taskId, {
        status: "running",
      });

      if (!runningTask) {
        throw new Error("Task not found");
      }
    } catch (error) {
      this.executions.delete(taskId);
      unsubscribe();

      await this.piProcessManager.stop(processId);
      this.piProcessManager.dispose(processId);

      throw error;
    }

    this.appendLog(taskId, "task_execution_started", {
      workspacePath,
      processId,
      runTimeoutMs: this.runTimeoutMs,
    });

    execution.completion = this.executeTask(task, execution);

    return runningTask;
  }

  private async executeTask(
    task: Task,
    execution: ActiveExecution,
  ): Promise<void> {
    try {
      const prompt = [
        `Task: ${task.title}`,
        "",
        task.description,
        "",
        "Instructions:",
        "- Inspect the existing repository before making changes.",
        "- Implement the requested task in the current workspace.",
        "- Follow existing project conventions.",
        "- Verify your changes where practical.",
        "- Report a concise summary of the work completed.",
      ].join("\n");

      const result = await this.piProcessManager.promptAndWait(
        execution.processId,
        prompt,
        {
          runTimeoutMs: this.runTimeoutMs,
        },
      );

      if (!result.settledEvent) {
        throw new Error(
          "Pi handled the prompt without starting an agent run",
        );
      }

      const agentError = getAgentError(result.settledEvent);

      if (agentError) {
        throw new Error(agentError);
      }

      // No await between this assignment and the cancellation check.
      // A cancellation arriving after this point waits for completion.
      execution.settling = true;

      const wasCancelled =
        execution.cancelRequested ||
        result.settledEvent.aborted === true;

      const finalStatus = wasCancelled
        ? "cancelled"
        : "completed";

      const updatedTask = await this.updateTask(task.id, {
        status: finalStatus,
      });

      if (!updatedTask) {
        throw new Error("Task not found while updating final status");
      }

      this.appendLog(
        task.id,
        wasCancelled
          ? "task_execution_cancelled"
          : "task_execution_completed",
        {
          status: finalStatus,
        },
      );
    } catch (error) {
      execution.settling = true;

      const errorMessage =
        error instanceof Error
          ? error.message
          : String(error);

      if (execution.cancelRequested) {
        this.appendLog(task.id, "task_execution_cancelled", {
          reason: "user_requested",
          error: errorMessage,
          status: "cancelled",
        });

        await this.updateTask(task.id, {
          status: "cancelled",
        });
      } else if (error instanceof PiRunTimeoutError) {
        this.appendLog(task.id, "task_execution_timed_out", {
          timeoutMs: error.timeoutMs,
          error: errorMessage,
          status: "failed",
        });

        await this.updateTask(task.id, {
          status: "failed",
        });
      } else {
        console.error(
          `Task execution failed: ${task.id}`,
          error,
        );

        this.appendLog(task.id, "task_execution_failed", {
          error: errorMessage,
          status: "failed",
        });

        await this.updateTask(task.id, {
          status: "failed",
        });
      }
    } finally {
      try {
        await this.piProcessManager.stop(execution.processId);
      } catch (error) {
        console.error(
          `Failed to stop Pi process for ${task.id}:`,
          error,
        );
      }

      execution.unsubscribe();

      this.executions.delete(task.id);

      try {
        this.piProcessManager.dispose(execution.processId);
      } catch (error) {
        console.error(
          `Failed to dispose Pi process for ${task.id}:`,
          error,
        );
      }
    }
  }

  private requestCancellation(
    taskId: string,
    execution: ActiveExecution,
    reason: string,
  ): Promise<void> {
    if (execution.cancellation) {
      return execution.cancellation;
    }

    execution.cancelRequested = true;

    this.appendLog(taskId, "task_cancellation_requested", {
      reason,
    });

    execution.cancellation = (async () => {
      try {
        await this.piProcessManager.sendAndWait(
          execution.processId,
          { type: "abort" },
          ABORT_TIMEOUT_MS,
        );
      } catch (error) {
        console.warn(
          `Pi abort request failed for ${taskId}; stopping process:`,
          error,
        );

        await this.piProcessManager.stop(
          execution.processId,
        );
      }

      // Give Pi time to emit agent_end after acknowledging abort.
      const completedWithinGracePeriod = await Promise.race([
        execution.completion.then(() => true),
        Bun.sleep(CANCELLATION_GRACE_MS).then(() => false),
      ]);

      if (!completedWithinGracePeriod) {
        this.appendLog(taskId, "task_cancellation_force_stopped", {
          gracePeriodMs: CANCELLATION_GRACE_MS,
        });

        await this.piProcessManager.stop(execution.processId);
      }

      await execution.completion;
    })();

    return execution.cancellation;
  }

  async cancelTask(taskId: string): Promise<Task> {
    const task = await this.getTask(taskId);

    if (!task) {
      throw new Error("Task not found");
    }

    if (task.status === "pending") {
      const cancelledTask = await this.updateTask(taskId, {
        status: "cancelled",
      });

      if (!cancelledTask) {
        throw new Error("Task not found");
      }

      this.appendLog(taskId, "task_execution_cancelled", {
        reason: "cancelled_before_execution",
        status: "cancelled",
      });

      return cancelledTask;
    }

    if (task.status !== "running") {
      throw new Error("Task is not currently running");
    }

    const execution = this.executions.get(taskId);

    if (!execution) {
      throw new Error("Task execution is not available");
    }

    // If normal completion has already started, do not race it.
    if (execution.settling) {
      await execution.completion;

      const latestTask = await this.getTask(taskId);

      if (!latestTask) {
        throw new Error("Task not found");
      }

      return latestTask;
    }

    await this.requestCancellation(
      taskId,
      execution,
      "user_requested",
    );

    const updatedTask = await this.getTask(taskId);

    if (!updatedTask) {
      throw new Error("Task not found after cancellation");
    }

    return updatedTask;
  }

  getActiveTaskIds(): string[] {
    return [...this.executions.keys()];
  }

  async stopAll(): Promise<void> {
    const activeTasks = [...this.executions.entries()];

    await Promise.all(
      activeTasks.map(async ([taskId, execution]) => {
        if (execution.settling) {
          await execution.completion;
          return;
        }

        await this.requestCancellation(
          taskId,
          execution,
          "backend_shutdown",
        );
      }),
    );

    await this.piProcessManager.stopAll();
  }
}
