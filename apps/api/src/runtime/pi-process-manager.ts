
import {
  startPiProcess,
  sendPiCommand,
  readPiOutput,
  readPiErrors,
  waitForPiExit,
  stopPiProcess,
  type PiProcess,
} from "./pi-process.ts";

type PiMessage = Record<string, unknown>;

type MessageListener = (message: PiMessage) => void;

export class PiProcessManager {
  // Stores active Pi processes using their unique IDs.
  private processes = new Map<string, PiProcess>();

  // Stores all messages received from each Pi process.
  private messages = new Map<string, PiMessage[]>();

  // Stores diagnostic errors received from each Pi process.
  private errors = new Map<string, string[]>();

  // Stores subscribers listening for new messages from each process.
  private listeners = new Map<string, Set<MessageListener>>();

  /**
   * Starts a Pi RPC process and registers it.
   * Automatically starts reading stdout and stderr immediately.
   */
  start(id: string): PiProcess {
    if (this.processes.has(id)) {
      throw new Error(`Pi process already exists: ${id}`);
    }

    const pi = startPiProcess();

    this.processes.set(id, pi);
    this.messages.set(id, []);
    this.errors.set(id, []);
    this.listeners.set(id, new Set());

    // Start consuming stdout immediately so the output pipe doesn't fill up.
    void readPiOutput(pi, (message) => {
      this.publishMessage(id, message);
    }).catch((error: unknown) => {
      this.recordError(id, String(error));
    });

    // Start consuming stderr concurrently.
    void readPiErrors(pi, (error) => {
      this.recordError(id, error);
    }).catch((error: unknown) => {
      this.recordError(id, String(error));
    });

    return pi;
  }

  /**
   * Returns a registered Pi process.
   */
  get(id: string): PiProcess | undefined {
    return this.processes.get(id);
  }

  /**
   * Sends a JSON command to a Pi process.
   */
  send(id: string, command: PiMessage): void {
    const pi = this.get(id);

    if (!pi) {
      throw new Error(`Pi process not found: ${id}`);
    }

    sendPiCommand(pi, command);
  }

  /**
   * Publishes a new message:
   * 1. Stores it in memory.
   * 2. Notifies all registered listeners.
   */
  private publishMessage(id: string, message: PiMessage): void {
    const messages = this.messages.get(id);

    if (!messages) return;

    messages.push(message);

    const listeners = this.listeners.get(id);

    if (!listeners) return;

    for (const listener of listeners) {
      try {
        listener(message);
      } catch (error) {
        this.recordError(id, String(error));
      }
    }
  }

  /**
   * Stores diagnostic errors for a Pi process.
   */
  private recordError(id: string, error: string): void {
    this.errors.get(id)?.push(error);
  }

  /**
   * Subscribes to incoming messages.
   * Returns an unsubscribe function.
   */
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

  /**
   * Returns all messages received so far.
   */
  getMessages(id: string): PiMessage[] {
    return [...(this.messages.get(id) ?? [])];
  }

  /**
   * Returns all diagnostic errors received so far.
   */
  getErrors(id: string): string[] {
    return [...(this.errors.get(id) ?? [])];
  }

  /**
   * Waits for a Pi process to exit and returns its exit code.
   */
  async waitForExit(id: string): Promise<number> {
    const pi = this.get(id);

    if (!pi) {
      throw new Error(`Pi process not found: ${id}`);
    }

    const exitCode = await waitForPiExit(pi);

    this.processes.delete(id);

    return exitCode;
  }

  /**
   * Stops a specific Pi process.
   */
  stop(id: string): void {
    const pi = this.get(id);

    if (!pi) {
      throw new Error(`Pi process not found: ${id}`);
    }

    stopPiProcess(pi);

    this.processes.delete(id);
  }

  /**
   * Stops all active Pi processes.
   * Useful when shutting down the backend.
   */
  stopAll(): void {
    for (const [id, pi] of this.processes) {
      stopPiProcess(pi);
      this.processes.delete(id);
    }
  }

  /**
   * Returns IDs of all currently registered processes.
   */
  getActiveProcessIds(): string[] {
    return [...this.processes.keys()];
  }
}
