import { Effect } from "effect";

// Run database migrations before handling API requests.
import "./database/migrate";

import { TaskService } from "./modules/tasks/task.service";
import { PiProcessManager } from "./runtime/pi-process-manager";
import { TaskOrchestrator } from "./orchestrator/task-orchestrator";
import { TaskLogService } from "./modules/task-logs/task-log.service";

const taskServiceLayer = TaskService.layer;

const runTimeoutMs = Number(
  Bun.env.PI_RUN_TIMEOUT_MS ?? 30 * 60 * 1000,
);

if (!Number.isFinite(runTimeoutMs) || runTimeoutMs <= 0) {
  throw new Error("PI_RUN_TIMEOUT_MS must be a positive number");
}

const piProcessManager = new PiProcessManager();

const orchestrator = new TaskOrchestrator(
  piProcessManager,
  { runTimeoutMs },
);

const server = Bun.serve({
  port: Number(Bun.env.API_PORT ?? 3789),

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({
        status: "ok",
        service: "ai-harness-api",
      });
    }

    // GET /tasks/:id/logs
const taskLogsMatch = url.pathname.match(
  /^\/tasks\/([^/]+)\/logs$/,
);

if (
  taskLogsMatch &&
  request.method === "GET"
) {
  const taskId = decodeURIComponent(taskLogsMatch[1]);

  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = rawLimit === null
    ? 500
    : Number(rawLimit);

  if (
    !Number.isInteger(parsedLimit) ||
    parsedLimit < 1 ||
    parsedLimit > 1000
  ) {
    return Response.json(
      { error: "limit must be an integer between 1 and 1000" },
      { status: 400 },
    );
  }

  const program = Effect.gen(function* () {
    const tasks = yield* TaskService;
    const logs = yield* TaskLogService;

    const task = yield* tasks.findById(taskId);

    if (!task) {
      return null;
    }

    return yield* logs.findByTaskId(
      taskId,
      parsedLimit,
    );
  });

  try {
    const result = await Effect.runPromise(
      Effect.provide(
        Effect.provide(
          program,
          TaskService.layer,
        ),
        TaskLogService.layer,
      ),
    );

    if (result === null) {
      return Response.json(
        { error: "Task not found" },
        { status: 404 },
      );
    }

    return Response.json({
      taskId,
      count: result.length,
      logs: result,
    });
  } catch (error) {
    console.error("Failed to fetch task logs:", error);

    return Response.json(
      { error: "Failed to fetch task logs" },
      { status: 500 },
    );
  }
}

    // GET /tasks
    if (
      url.pathname === "/tasks" &&
      request.method === "GET"
    ) {
      const program = Effect.gen(function* () {
        const tasks = yield* TaskService;

        return yield* tasks.findAll();
      });

      try {
        const result = await Effect.runPromise(
          Effect.provide(program, taskServiceLayer),
        );

        return Response.json(result);
      } catch (error) {
        console.error("Failed to fetch tasks:", error);

        return Response.json(
          { error: "Internal server error" },
          { status: 500 },
        );
      }
    }

    // POST /tasks/:id/run
    const runMatch = url.pathname.match(
      /^\/tasks\/([^/]+)\/run$/,
    );

    if (
      runMatch &&
      request.method === "POST"
    ) {
      const taskId = decodeURIComponent(runMatch[1]);

      try {
        const task = await orchestrator.startTask(taskId);

        return Response.json(
          {
            message: "Task execution started",
            task,
          },
          { status: 202 },
        );
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Unknown error";

        if (message === "Task not found") {
          return Response.json(
            { error: message },
            { status: 404 },
          );
        }

        if (
          message.includes("already") ||
          message.includes("cannot be executed")
        ) {
          return Response.json(
            { error: message },
            { status: 409 },
          );
        }

        if (
          message.includes("Workspace") ||
          message.includes("ENOENT")
        ) {
          return Response.json(
            { error: message },
            { status: 400 },
          );
        }

        console.error("Failed to start task:", error);

        return Response.json(
          { error: "Failed to start task execution" },
          { status: 500 },
        );
      }
    }

    // POST /tasks/:id/cancel
    const cancelMatch = url.pathname.match(
      /^\/tasks\/([^/]+)\/cancel$/,
    );

    if (
      cancelMatch &&
      request.method === "POST"
    ) {
      const taskId = decodeURIComponent(cancelMatch[1]);

      try {
        const task = await orchestrator.cancelTask(taskId);

        return Response.json({
          message: "Task cancelled",
          task,
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Unknown error";

        if (message === "Task is not currently running") {
          return Response.json(
            { error: message },
            { status: 409 },
          );
        }

        if (message === "Task not found") {
          return Response.json(
            { error: message },
            { status: 404 },
          );
        }

        console.error("Failed to cancel task:", error);

        return Response.json(
          { error: "Failed to cancel task" },
          { status: 500 },
        );
      }
    }

    // GET /tasks/:id
    const getTaskMatch = url.pathname.match(
      /^\/tasks\/([^/]+)$/,
    );

    if (
      getTaskMatch &&
      request.method === "GET"
    ) {
      const taskId = decodeURIComponent(getTaskMatch[1]);

      const program = Effect.gen(function* () {
        const tasks = yield* TaskService;

        return yield* tasks.findById(taskId);
      });

      try {
        const task = await Effect.runPromise(
          Effect.provide(program, taskServiceLayer),
        );

        if (!task) {
          return Response.json(
            { error: "Task not found" },
            { status: 404 },
          );
        }

        return Response.json(task);
      } catch (error) {
        console.error("Failed to fetch task:", error);

        return Response.json(
          { error: "Internal server error" },
          { status: 500 },
        );
      }
    }

    // POST /tasks
    if (
      url.pathname === "/tasks" &&
      request.method === "POST"
    ) {
      let body: unknown;

      try {
        body = await request.json();
      } catch {
        return Response.json(
          { error: "Invalid JSON body" },
          { status: 400 },
        );
      }

      if (
        typeof body !== "object" ||
        body === null ||
        Array.isArray(body)
      ) {
        return Response.json(
          { error: "Request body must be an object" },
          { status: 400 },
        );
      }

      const input = body as Record<string, unknown>;

      if (
        typeof input.title !== "string" ||
        typeof input.description !== "string" ||
        typeof input.workspacePath !== "string"
      ) {
        return Response.json(
          {
            error:
              "title, description and workspacePath must be strings",
          },
          { status: 400 },
        );
      }

      const program = Effect.gen(function* () {
        const tasks = yield* TaskService;

        return yield* tasks.create({
          title: input.title as string,
          description: input.description as string,
          workspacePath: input.workspacePath as string,
        });
      });

      try {
        const task = await Effect.runPromise(
          Effect.provide(program, taskServiceLayer),
        );

        return Response.json(task, { status: 201 });
      } catch (error) {
        if (
          error instanceof Error &&
          (
            error.message === "Task title is required" ||
            error.message === "Workspace path is required"
          )
        ) {
          return Response.json(
            { error: error.message },
            { status: 400 },
          );
        }

        console.error("Failed to create task:", error);

        return Response.json(
          { error: "Internal server error" },
          { status: 500 },
        );
      }
    }

    // PATCH /tasks/:id
    if (
      getTaskMatch &&
      request.method === "PATCH"
    ) {
      const taskId = decodeURIComponent(getTaskMatch[1]);

      let body: unknown;

      try {
        body = await request.json();
      } catch {
        return Response.json(
          { error: "Invalid JSON body" },
          { status: 400 },
        );
      }

      if (
        typeof body !== "object" ||
        body === null ||
        Array.isArray(body)
      ) {
        return Response.json(
          { error: "Request body must be an object" },
          { status: 400 },
        );
      }

      const input = body as Record<string, unknown>;

      const allowedFields = [
        "title",
        "description"
      ];

      if (
        Object.keys(input).length === 0 ||
        Object.keys(input).some(
          (key) => !allowedFields.includes(key),
        )
      ) {
        return Response.json(
          { error: "Provide valid task fields to update" },
          { status: 400 },
        );
      }

       if (
        ("title" in input &&
          typeof input.title !== "string") ||
        ("description" in input &&
          typeof input.description !== "string")
      ) {
        return Response.json(
          { error: "Invalid task fields" },
          { status: 400 },
        );
      }

      const program = Effect.gen(function* () {
        const tasks = yield* TaskService;

        return yield* tasks.update(taskId, {
          ...(typeof input.title === "string" && {
            title: input.title,
          }),

          ...(typeof input.description === "string" && {
            description: input.description,
          }),
        });
      });

      try {
        const task = await Effect.runPromise(
          Effect.provide(program, taskServiceLayer),
        );

        if (!task) {
          return Response.json(
            { error: "Task not found" },
            { status: 404 },
          );
        }

        return Response.json(task);
      } catch (error) {
        if (
          error instanceof Error &&
          (
            error.message.startsWith("Cannot transition") ||
            error.message.includes("At least one field")
          )
        ) {
          return Response.json(
            { error: error.message },
            { status: 400 },
          );
        }

        console.error("Failed to update task:", error);

        return Response.json(
          { error: "Internal server error" },
          { status: 500 },
        );
      }
    }

    return new Response("Not Found", { status: 404 });
  },
});

console.log(`API server running at ${server.url}`);

let shuttingDown = false;

const shutdown = async (signal: string) => {
  if (shuttingDown) return;

  shuttingDown = true;

  console.log(`Received ${signal}. Shutting down API...`);

  server.stop(true);

  try {
    await orchestrator.stopAll();

    console.log("All task executions stopped.");
  } catch (error) {
    console.error("Error during task shutdown:", error);
  }

  process.exit(0);
};

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});

process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});