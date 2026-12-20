import { Context, Effect, Layer } from "effect";

import { taskRepository } from "./task.repository";

import type {
  CreateTaskInput,
  Task,
  TaskStatus,
  UpdateTaskInput,
} from "./task.types";

class InvalidTaskInputError extends Error {
  readonly _tag = "InvalidTaskInputError";

  constructor(message: string) {
    super(message);
  }
}

class TaskPersistenceError extends Error {
  readonly _tag = "TaskPersistenceError";

  constructor(cause: unknown) {
    super("Failed to access task storage", { cause });
  }
}

export class TaskService extends Context.Service<
  TaskService,
  {
    readonly create: (
      input: CreateTaskInput,
    ) => Effect.Effect<
      Task,
      InvalidTaskInputError | TaskPersistenceError
    >;

    readonly findById: (
      id: string,
    ) => Effect.Effect<Task | null, TaskPersistenceError>;

    readonly findAll: () => Effect.Effect<
      Task[],
      TaskPersistenceError
    >;

    readonly update: (
      id: string,
      input: UpdateTaskInput,
    ) => Effect.Effect<
      Task | null,
      InvalidTaskInputError | TaskPersistenceError
    >;
  }
>()("ai-harness/modules/tasks/TaskService") {
  static readonly layer = Layer.succeed(
    TaskService,
    TaskService.of({
      create: (input) => {
        if (!input.title.trim()) {
          return Effect.fail(
            new InvalidTaskInputError("Task title is required"),
          );
        }

        if (!input.workspacePath.trim()) {
          return Effect.fail(
            new InvalidTaskInputError(
              "Workspace path is required",
            ),
          );
        }

        return Effect.try({
          try: () =>
            taskRepository.create({
              title: input.title.trim(),
              description: input.description.trim(),
              workspacePath: input.workspacePath.trim(),
            }),
          catch: (cause) => new TaskPersistenceError(cause),
        });
      },

      findById: (id) =>
        Effect.try({
          try: () => taskRepository.findById(id),
          catch: (cause) => new TaskPersistenceError(cause),
        }),

      findAll: () =>
        Effect.try({
          try: () => taskRepository.findAll(),
          catch: (cause) => new TaskPersistenceError(cause),
        }),

      update: (id, input) =>
        Effect.gen(function* () {
          if (Object.keys(input).length === 0) {
            return yield* Effect.fail(
              new InvalidTaskInputError(
                "At least one field is required",
              ),
            );
          }

          if (input.title !== undefined && !input.title.trim()) {
            return yield* Effect.fail(
              new InvalidTaskInputError(
                "Task title cannot be empty",
              ),
            );
          }

          if (
            input.description !== undefined &&
            typeof input.description !== "string"
          ) {
            return yield* Effect.fail(
              new InvalidTaskInputError(
                "Task description must be a string",
              ),
            );
          }

          const existingTask = yield* Effect.try({
            try: () => taskRepository.findById(id),
            catch: (cause) => new TaskPersistenceError(cause),
          });

          if (!existingTask) {
            return null;
          }

          const allowedTransitions: Record<TaskStatus, TaskStatus[]> = {
            pending: ["running", "cancelled"],
            running: ["awaiting_approval", "completed", "failed", "cancelled"],
            awaiting_approval: ["running", "cancelled"],
            completed: [],
            failed: [],
            cancelled: [],
          };

          if (
            input.status !== undefined &&
            input.status !== existingTask.status &&
            !allowedTransitions[existingTask.status].includes(
              input.status,
            )
          ) {
            return yield* Effect.fail(
              new InvalidTaskInputError(
                `Cannot transition task from ${existingTask.status} to ${input.status}`,
              ),
            );
          }

          return yield* Effect.try({
            try: () =>
              taskRepository.update(id, {
                ...input,
                ...(input.title !== undefined && {
                  title: input.title.trim(),
                }),
                ...(input.description !== undefined && {
                  description: input.description.trim(),
                }),
              }),
            catch: (cause) => new TaskPersistenceError(cause),
          });
        }),
    }),
  );
}