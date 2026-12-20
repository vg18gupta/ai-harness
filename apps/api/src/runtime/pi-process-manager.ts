
import {
  startPiProcess,
  sendPiCommand,
  readPiOutput,
  readPiErrors,
  waitForPiExit,
  stopPiProcess,
  type PiProcess,
  type StartPiProcessOptions,
} from "./pi-process.ts";

type PiMessage = Record<string, unknown>;
type MessageListener = (message: PiMessage) => void;

interface PendingRequest {
  resolve: (message: PiMessage) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface PromptRunResult {
  response: PiMessage;
  settledEvent: PiMessage | null;
}

export class PiRunTimeoutError extends Error {
  readonly name = "PiRunTimeoutError";

  constructor(readonly timeoutMs: number) {
    super(`Pi agent execution timed out after ${timeoutMs}ms`);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export class PiProcessManager {
  private processes = new Map<string, PiProcess>();
  private exitPromises = new Map<string, Promise<number>>();
  private stopPromises = new Map<string, Promise<void>>();
  private messages = new Map<string, PiMessage[]>();
  private errors = new Map<string, string[]>();
  private listeners = new Map<string, Set<MessageListener>>();

  private pendingRequests = new Map<
    string,
    Map<string, PendingRequest>
  >();

  start(id: string, options: StartPiProcessOptions): PiProcess {
    if (this.exitPromises.has(id)) {
      throw new Error(`Pi process ID is already in use: ${id}`);
    }

    const pi = startPiProcess(options);

    this.processes.set(id, pi);
    this.messages.set(id, []);
    this.errors.set(id, []);
    this.listeners.set(id, new Set());
    this.pendingRequests.set(id, new Map());

    void readPiOutput(pi, (message) => {
      this.publishMessage(id, message);
    }).catch((error: unknown) => {
      this.recordError(id, String(error));
    });

    void readPiErrors(pi, (error) => {
      this.recordError(id, error);
    }).catch((error: unknown) => {
      this.recordError(id, String(error));
    });

    const exitPromise = waitForPiExit(pi).then((exitCode) => {
      this.processes.delete(id);

      this.rejectPendingRequests(
        id,
        new Error(`Pi process exited with code ${exitCode}`),
      );

      this.publishMessage(id, {
        type: "process_exit",
        exitCode,
      });

      return exitCode;
    });

    this.exitPromises.set(id, exitPromise);

    return pi;
  }

  get(id: string): PiProcess | undefined {
    return this.processes.get(id);
  }

  sendAndWait(
    id: string,
    command: PiMessage,
    timeoutMs = 10000,
  ): Promise<PiMessage> {
    const pi = this.get(id);

    if (!pi) {
      return Promise.reject(
        new Error(`Pi process not found: ${id}`),
      );
    }

    const requestId =
      typeof command.id === "string"
        ? command.id
        : crypto.randomUUID();

    const requests = this.pendingRequests.get(id);

    if (!requests) {
      return Promise.reject(
        new Error(`Request registry not found: ${id}`),
      );
    }

    if (requests.has(requestId)) {
      return Promise.reject(
        new Error(`Duplicate Pi request ID: ${requestId}`),
      );
    }

    return new Promise<PiMessage>((resolve, reject) => {
      const timeout = setTimeout(() => {
        requests.delete(requestId);

        reject(
          new Error(
            `Pi command timed out after ${timeoutMs}ms: ${requestId}`,
          ),
        );
      }, timeoutMs);

      requests.set(requestId, { resolve, reject, timeout });

      try {
        sendPiCommand(pi, {
          ...command,
          id: requestId,
        });
      } catch (error) {
        clearTimeout(timeout);
        requests.delete(requestId);

        reject(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    });
  }

  async promptAndWait(
    id: string,
    message: string,
    options: {
      commandTimeoutMs?: number;
      runTimeoutMs?: number;
    } = {},
  ): Promise<PromptRunResult> {
    const {
      commandTimeoutMs = 10000,
      runTimeoutMs = 30 * 60 * 1000,
    } = options;

    let resolveRunEnd!: (message: PiMessage) => void;

    const runEndPromise = new Promise<PiMessage>((resolve) => {
      resolveRunEnd = resolve;
    });

    const unsubscribe = this.subscribe(id, (event) => {
      if (
        event.type === "agent_end" ||
        event.type === "process_exit"
      ) {
        resolveRunEnd(event);
      }
    });

    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      const response = await this.sendAndWait(
        id,
        { type: "prompt", message },
        commandTimeoutMs,
      );

      const data = isRecord(response.data) ? response.data : {};

      if (data.disposition === "handled") {
        return { response, settledEvent: null };
      }

      const terminalEvent = await Promise.race([
        runEndPromise,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(new PiRunTimeoutError(runTimeoutMs));
          }, runTimeoutMs);
        }),
      ]);

      if (terminalEvent.type === "process_exit") {
        throw new Error(
          `Pi process exited before agent settled (code ${terminalEvent.exitCode})`,
        );
      }

      return {
        response,
        settledEvent: terminalEvent,
      };
    } finally {
      if (timeout) clearTimeout(timeout);
      unsubscribe();
    }
  }

  private publishMessage(id: string, message: PiMessage): void {
    this.messages.get(id)?.push(message);

    if (
      message.type === "response" &&
      typeof message.id === "string"
    ) {
      const requests = this.pendingRequests.get(id);
      const pending = requests?.get(message.id);

      if (pending && requests) {
        clearTimeout(pending.timeout);
        requests.delete(message.id);

        if (message.success === false) {
          pending.reject(
            new Error(
              typeof message.error === "string"
                ? message.error
                : "Pi command failed",
            ),
          );
        } else {
          pending.resolve(message);
        }
      }
    }

    for (const listener of this.listeners.get(id) ?? []) {
      try {
        listener(message);
      } catch (error) {
        console.error(`Pi message listener failed for ${id}:`, error);
      }
    }
  }

  private rejectPendingRequests(id: string, error: Error): void {
    const requests = this.pendingRequests.get(id);

    if (!requests) return;

    for (const pending of requests.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }

    requests.clear();
  }

  private recordError(id: string, error: string): void {
    this.errors.get(id)?.push(error);

    this.publishMessage(id, {
      type: "process_stderr",
      output: error,
    });
  }

  subscribe(id: string, listener: MessageListener): () => void {
    const listeners = this.listeners.get(id);

    if (!listeners) {
      throw new Error(`Pi process not found: ${id}`);
    }

    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  }

  getMessages(id: string): PiMessage[] {
    return [...(this.messages.get(id) ?? [])];
  }

  getErrors(id: string): string[] {
    return [...(this.errors.get(id) ?? [])];
  }

  async waitForExit(id: string): Promise<number> {
    const exitPromise = this.exitPromises.get(id);

    if (!exitPromise) {
      throw new Error(`Pi process not found: ${id}`);
    }

    return await exitPromise;
  }

  async stop(id: string): Promise<void> {
    const existingStop = this.stopPromises.get(id);

    if (existingStop) {
      return existingStop;
    }

    const exitPromise = this.exitPromises.get(id);

    if (!exitPromise) return;

    const stopPromise = (async () => {
      const pi = this.get(id);

      if (pi) {
        await stopPiProcess(pi);
      }

      await exitPromise;
    })();

    this.stopPromises.set(id, stopPromise);

    try {
      await stopPromise;
    } finally {
      this.stopPromises.delete(id);
    }
  }

  /**
   * Call after the orchestrator has stopped the process and
   * removed its listeners.
   */
  dispose(id: string): void {
    if (this.processes.has(id)) {
      throw new Error(`Cannot dispose a running Pi process: ${id}`);
    }

    this.rejectPendingRequests(
      id,
      new Error(`Pi process disposed: ${id}`),
    );

    this.processes.delete(id);
    this.exitPromises.delete(id);
    this.messages.delete(id);
    this.errors.delete(id);
    this.listeners.delete(id);
    this.pendingRequests.delete(id);
    this.stopPromises.delete(id);
  }

  async stopAll(): Promise<void> {
    await Promise.all(
      this.getActiveProcessIds().map((id) => this.stop(id)),
    );
  }

  getActiveProcessIds(): string[] {
    return [...this.processes.keys()];
  }
}
