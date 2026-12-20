
import { Context, Effect, Layer } from "effect";

import { taskPhaseRepository } from "./task-phase.repository";

import type {
  CreateTaskPhaseInput,
  TaskPhase,
  UpdateTaskPhaseInput,
} from "./task-phase.types";

class TaskPhasePersistenceError extends Error {
  readonly _tag = "TaskPhasePersistenceError";

  constructor(cause: unknown) {
    super("Failed to access task phase storage", { cause });
  }
}

export class TaskPhaseService extends Context.Service<
  TaskPhaseService,
  {
    readonly createMany: (
      inputs: CreateTaskPhaseInput[],
    ) => Effect.Effect<TaskPhase[], TaskPhasePersistenceError>;

    readonly findById: (
      id: string,
    ) => Effect.Effect<TaskPhase | null, TaskPhasePersistenceError>;

    readonly findByTaskId: (
      taskId: string,
    ) => Effect.Effect<TaskPhase[], TaskPhasePersistenceError>;

    readonly findByTaskAndType: (
      taskId: string,
      phaseType: TaskPhase["phaseType"],
    ) => Effect.Effect<TaskPhase | null, TaskPhasePersistenceError>;

    readonly update: (
      id: string,
      input: UpdateTaskPhaseInput,
    ) => Effect.Effect<TaskPhase | null, TaskPhasePersistenceError>;
  }
>()("ai-harness/modules/task-phases/TaskPhaseService") {
  static readonly layer = Layer.succeed(
    TaskPhaseService,
    TaskPhaseService.of({
      createMany: (inputs) =>
        Effect.try({
          try: () => taskPhaseRepository.createMany(inputs),
          catch: (cause) => new TaskPhasePersistenceError(cause),
        }),

      findById: (id) =>
        Effect.try({
          try: () => taskPhaseRepository.findById(id),
          catch: (cause) => new TaskPhasePersistenceError(cause),
        }),

      findByTaskId: (taskId) =>
        Effect.try({
          try: () => taskPhaseRepository.findByTaskId(taskId),
          catch: (cause) => new TaskPhasePersistenceError(cause),
        }),

      findByTaskAndType: (taskId, phaseType) =>
        Effect.try({
          try: () =>
            taskPhaseRepository.findByTaskAndType(taskId, phaseType),
          catch: (cause) => new TaskPhasePersistenceError(cause),
        }),

      update: (id, input) =>
        Effect.try({
          try: () => taskPhaseRepository.update(id, input),
          catch: (cause) => new TaskPhasePersistenceError(cause),
        }),
    }),
  );
}
