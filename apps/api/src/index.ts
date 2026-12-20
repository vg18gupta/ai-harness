
import { Effect } from "effect";

// Run database migrations before handling API requests.
import "./database/migrate";

import { TaskService } from "./modules/tasks/task.service";
import { TaskLogService } from "./modules/task-logs/task-log.service";
import { TaskEventBroker } from "./modules/task-logs/task-event-broker";

import type { TaskLog } from "./modules/task-logs/task-log.types";

import { PiProcessManager } from "./runtime/pi-process-manager";
import { TaskOrchestrator } from "./orchestrator/task-orchestrator";
import { TaskPhaseService } from "./modules/task-phases/task-phase.service";
import type { PhaseType } from "./modules/task-phases/task-phase.types";

const taskServiceLayer = TaskService.layer;

const runTimeoutMs = Number(
  Bun.env.PI_RUN_TIMEOUT_MS ?? 30 * 60 * 1000,
);

if (!Number.isFinite(runTimeoutMs) || runTimeoutMs <= 0) {
  throw new Error("PI_RUN_TIMEOUT_MS must be a positive number");
}

const piProcessManager = new PiProcessManager();
const taskEventBroker = new TaskEventBroker();

const orchestrator = new TaskOrchestrator(
  piProcessManager,
  taskEventBroker,
  { runTimeoutMs },
);

const server = Bun.serve({
  port: Number(Bun.env.API_PORT ?? 3789),
  idleTimeout: 0,

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({
        status: "ok",
        service: "ai-harness-api",
      });
    }

    // GET /tasks/:id/events
    const taskEventsMatch = url.pathname.match(
      /^\/tasks\/([^/]+)\/events$/,
    );

    if (
      taskEventsMatch &&
      request.method === "GET"
    ) {
      const taskId = decodeURIComponent(taskEventsMatch[1]);

      const lastEventIdHeader = request.headers.get("Last-Event-ID");
      const afterQuery = url.searchParams.get("after");

      const afterId = Number(
        lastEventIdHeader ?? afterQuery ?? "0",
      );

      if (
        !Number.isSafeInteger(afterId) ||
        afterId < 0
      ) {
        return Response.json(
          { error: "Invalid event cursor" },
          { status: 400 },
        );
      }

      const taskProgram = Effect.gen(function* () {
        const tasks = yield* TaskService;
        return yield* tasks.findById(taskId);
      });

      try {
        const task = await Effect.runPromise(
          Effect.provide(taskProgram, TaskService.layer),
        );

        if (!task) {
          return Response.json(
            { error: "Task not found" },
            { status: 404 },
          );
        }
      } catch (error) {
        console.error("Failed to validate task for SSE:", error);

        return Response.json(
          { error: "Failed to open task event stream" },
          { status: 500 },
        );
      }

      let cancelStream = () => {};

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();

          let lastSentId = afterId;
          let replaying = true;
          let closed = false;

          const pendingEvents: TaskLog[] = [];

          const unsubscribe = taskEventBroker.subscribe(
            taskId,
            (log) => {
              if (replaying) {
                pendingEvents.push(log);
                return;
              }

              try {
                sendLog(log);
              } catch {
                cleanup();
              }
            },
          );

          const cleanup = () => {
            if (closed) return;

            closed = true;
            clearInterval(heartbeat);
            unsubscribe();
            request.signal.removeEventListener("abort", onAbort);
          };

          const sendLog = (log: TaskLog) => {
            if (closed || log.id <= lastSentId) return;

            const frame = [
              `id: ${log.id}`,
              "event: task_event",
              `data: ${JSON.stringify(log)}`,
              "",
              "",
            ].join("\n");

            controller.enqueue(encoder.encode(frame));
            lastSentId = log.id;
          };

          const onAbort = () => {
            cleanup();

            try {
              controller.close();
            } catch {
              // The stream may already be closed.
            }
          };

          const heartbeat = setInterval(() => {
            if (closed) return;

            try {
              controller.enqueue(
                encoder.encode(": keep-alive\n\n"),
              );
            } catch {
              cleanup();
            }
          }, 15000);

          cancelStream = cleanup;

          request.signal.addEventListener("abort", onAbort);

          const replay = async () => {
            try {
              let cursor = afterId;

              while (!closed) {
                const program = Effect.gen(function* () {
                  const logs = yield* TaskLogService;

                  return yield* logs.findAfter(
                    taskId,
                    cursor,
                    1000,
                  );
                });

                const logs = await Effect.runPromise(
                  Effect.provide(
                    program,
                    TaskLogService.layer,
                  ),
                );

                if (closed) return;

                for (const log of logs) {
                  sendLog(log);
                }

                if (logs.length < 1000) break;

                cursor = logs[logs.length - 1].id;
              }

              if (closed) return;

              pendingEvents.sort((a, b) => a.id - b.id);

              for (const log of pendingEvents) {
                sendLog(log);
              }

              pendingEvents.length = 0;
              replaying = false;
            } catch (error) {
              console.error(
                `Failed to replay task events for ${taskId}:`,
                error,
              );

              cleanup();

              try {
                controller.error(error);
              } catch {
                // The client may already have disconnected.
              }
            }
          };

          void replay();
        },

        cancel() {
          cancelStream();
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "Connection": "keep-alive",
          "X-Accel-Buffering": "no",
        },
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


    // GET /tasks/:id/phases
    const taskPhasesMatch = url.pathname.match(
      /^\/tasks\/([^/]+)\/phases$/,
    );

    if (taskPhasesMatch && request.method === "GET") {
      const taskId = decodeURIComponent(taskPhasesMatch[1]);

      const program = Effect.gen(function* () {
        const tasks = yield* TaskService;
        const phases = yield* TaskPhaseService;

        const task = yield* tasks.findById(taskId);

        if (!task) return null;

        return yield* phases.findByTaskId(taskId);
      });

      try {
        const phases = await Effect.runPromise(
          Effect.provide(
            Effect.provide(program, TaskService.layer),
            TaskPhaseService.layer,
          ),
        );

        if (phases === null) {
          return Response.json(
            { error: "Task not found" },
            { status: 404 },
          );
        }

        return Response.json({
          taskId,
          phases,
        });
      } catch (error) {
        console.error("Failed to fetch task phases:", error);

        return Response.json(
          { error: "Failed to fetch task phases" },
          { status: 500 },
        );
      }
    }

    // POST /tasks/:id/phases/:phase/review
    const phaseReviewMatch = url.pathname.match(
      /^\/tasks\/([^/]+)\/phases\/([^/]+)\/review$/,
    );

    if (phaseReviewMatch && request.method === "POST") {
      const taskId = decodeURIComponent(phaseReviewMatch[1]);
      const phaseType = decodeURIComponent(phaseReviewMatch[2]);

      const validPhases: PhaseType[] = [
        "brainstorm",
        "planning",
      ];

      if (!validPhases.includes(phaseType as PhaseType)) {
        return Response.json(
          { error: "Invalid review phase" },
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

      if (input.decision === "approve") {
        if (Object.keys(input).some((key) => key !== "decision")) {
          return Response.json(
            { error: "Unexpected fields in approval request" },
            { status: 400 },
          );
        }
      } else if (
        input.decision === "revise" &&
        typeof input.feedback === "string" &&
        input.feedback.trim()
      ) {
        if (
          Object.keys(input).some(
            (key) => !["decision", "feedback"].includes(key),
          )
        ) {
          return Response.json(
            { error: "Unexpected fields in revision request" },
            { status: 400 },
          );
        }
      } else {
        return Response.json(
          {
            error:
              'Provide decision "approve" or decision "revise" with non-empty feedback',
          },
          { status: 400 },
        );
      }

      try {
        const task = await orchestrator.reviewPhase(
          taskId,
          phaseType as PhaseType,
          input.decision === "approve"
            ? { decision: "approve" }
            : {
                decision: "revise",
                feedback: input.feedback as string,
              },
        );

        return Response.json({
          message:
            input.decision === "approve"
              ? "Phase approved"
              : "Phase revision started",
          task,
        }, {
          status: 202,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unknown error";

        if (message === "Task not found") {
          return Response.json(
            { error: message },
            { status: 404 },
          );
        }

        if (
          message.includes("awaiting approval") ||
          message.includes("active execution") ||
          message.includes("already") ||
          message.includes("does not require approval")
        ) {
          return Response.json(
            { error: message },
            { status: 409 },
          );
        }

        if (message.includes("feedback")) {
          return Response.json(
            { error: message },
            { status: 400 },
          );
        }

        console.error("Failed to review task phase:", error);

        return Response.json(
          { error: "Failed to review task phase" },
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

      const allowedFields = ["title", "description"];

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
