
import { Effect, Layer } from "effect";
import { TaskService } from "./modules/tasks/task.service";

const taskServiceLayer = TaskService.layer;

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

    if (url.pathname === "/tasks" && request.method === "GET") {
      const program = Effect.gen(function* () {
        const tasks = yield* TaskService;
        return yield* tasks.findAll();
      });

      const result = await Effect.runPromise(
        Effect.provide(program, taskServiceLayer),
      );

      return Response.json(result);
    }


    if (
      url.pathname.startsWith("/tasks/") &&
      request.method === "GET"
    ) {
      const taskId = url.pathname.split("/")[2];

      if (!taskId) {
        return Response.json(
          { error: "Task ID is required" },
          { status: 400 },
        );
      }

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


    if (url.pathname === "/tasks" && request.method === "POST") {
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
        !("title" in body) ||
        typeof body.title !== "string" ||
        !("description" in body) ||
        typeof body.description !== "string"
      ) {
        return Response.json(
          { error: "title and description must be strings" },
          { status: 400 },
        );
      }

      const input = {
        title: body.title,
        description: body.description,
      };

      const program = Effect.gen(function* () {
        const tasks = yield* TaskService;
        return yield* tasks.create(input);
      });

      try {
        const task = await Effect.runPromise(
          Effect.provide(program, taskServiceLayer),
        );

        return Response.json(task, { status: 201 });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "Task title is required"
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


if (
  url.pathname.startsWith("/tasks/") &&
  request.method === "PATCH"
) {
  const taskId = url.pathname.split("/")[2];

  if (!taskId) {
    return Response.json(
      { error: "Task ID is required" },
      { status: 400 },
    );
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Invalid JSON body" },
      { status: 400 },
    );
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return Response.json(
      { error: "Request body must be an object" },
      { status: 400 },
    );
  }

  const input = body as Record<string, unknown>;
  const allowedFields = ["title", "description", "status"];

  if (
    Object.keys(input).length === 0 ||
    Object.keys(input).some((key) => !allowedFields.includes(key))
  ) {
    return Response.json(
      { error: "Provide valid task fields to update" },
      { status: 400 },
    );
  }

  if (
    ("title" in input && typeof input.title !== "string") ||
    ("description" in input && typeof input.description !== "string") ||
    ("status" in input &&
      !["pending", "running", "completed", "failed", "cancelled"].includes(
        input.status as string,
      ))
  ) {
    return Response.json(
      { error: "Invalid task fields" },
      { status: 400 },
    );
  }

  const program = Effect.gen(function* () {
    const tasks = yield* TaskService;

    return yield* tasks.update(taskId, {
      ...(typeof input.title === "string" && { title: input.title }),
      ...(typeof input.description === "string" && {
        description: input.description,
      }),
      ...(typeof input.status === "string" && {
        status: input.status as
          | "pending"
          | "running"
          | "completed"
          | "failed"
          | "cancelled",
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
      error.message.startsWith("Cannot transition")
    ) {
      return Response.json(
        { error: error.message },
        { status: 400 },
      );
    }

    if (
      error instanceof Error &&
      error.message.includes("At least one field")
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
