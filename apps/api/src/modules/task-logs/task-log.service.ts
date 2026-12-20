
import { Context, Effect, Layer } from "effect";

import { taskLogRepository } from "./task-log.repository";

import type {
  CreateTaskLogInput,
  TaskLog,
} from "./task-log.types";

class TaskLogPersistenceError extends Error {
  readonly _tag = "TaskLogPersistenceError";

  constructor(cause: unknown) {
    super("Failed to access task log storage", { cause });
  }
}

export class TaskLogService extends Context.Service<
  TaskLogService,
  {
    readonly append: (
      input: CreateTaskLogInput,
    ) => Effect.Effect<TaskLog, TaskLogPersistenceError>;

    readonly findByTaskId: (
      taskId: string,
      limit?: number,
    ) => Effect.Effect<TaskLog[], TaskLogPersistenceError>;

    readonly findAfter: (
      taskId: string,
      afterId: number,
      limit?: number,
    ) => Effect.Effect<TaskLog[], TaskLogPersistenceError>;
  }
>()("ai-harness/modules/task-logs/TaskLogService") {
  static readonly layer = Layer.succeed(
    TaskLogService,
    TaskLogService.of({
      append: (input) =>
        Effect.try({
          try: () => taskLogRepository.create(input),
          catch: (cause) =>
            new TaskLogPersistenceError(cause),
        }),

      findByTaskId: (taskId, limit = 500) =>
        Effect.try({
          try: () =>
            taskLogRepository.findByTaskId(
              taskId,
              Math.min(Math.max(Math.floor(limit), 1), 1000),
            ),
          catch: (cause) =>
            new TaskLogPersistenceError(cause),
        }),

      findAfter: (taskId, afterId, limit = 1000) =>
        Effect.try({
          try: () =>
            taskLogRepository.findAfter(
              taskId,
              afterId,
              Math.min(Math.max(Math.floor(limit), 1), 1000),
            ),
          catch: (cause) =>
            new TaskLogPersistenceError(cause),
        }),
    }),
  );
}
