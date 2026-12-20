
import { PiProcessManager } from "../runtime/pi-process-manager";
import { buildPhasePrompt } from "../agents/phase-prompts";

import type { Task } from "../modules/tasks/task.types";
import type { PhaseType } from "../modules/task-phases/task-phase.types";

interface RunPhaseInput {
  task: Task;
  phaseType: PhaseType;
  revision: number;
  previousOutput?: string | null;
  feedback?: string | null;
  runTimeoutMs: number;
  onMessage: (message: Record<string, unknown>) => void;
}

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

const extractOutput = (
  event: Record<string, unknown>,
): string => {
  const messages = Array.isArray(event.messages)
    ? event.messages
    : [];

  const assistantMessages = messages.filter(
    (message): message is Record<string, unknown> =>
      isRecord(message) && message.role === "assistant",
  );

  const finalMessage = assistantMessages.at(-1);

  if (!finalMessage) {
    throw new Error("Pi did not return an assistant message");
  }

  const content = Array.isArray(finalMessage.content)
    ? finalMessage.content
    : [];

  const text = content
    .filter(
      (item): item is Record<string, unknown> =>
        isRecord(item) && item.type === "text",
    )
    .map((item) =>
      typeof item.text === "string" ? item.text : "",
    )
    .filter(Boolean)
    .join("\n");

  if (!text.trim()) {
    throw new Error("Pi returned an empty phase result");
  }

  return text;
};

export class PhaseEngine {
  constructor(
    private readonly piProcessManager: PiProcessManager,
  ) {}
  private activeProcesses = new Map<string, string>();
  async run(input: RunPhaseInput): Promise<string> {
    const processId = [
      "task",
      input.task.id,
      input.phaseType,
      `revision-${input.revision}`,
    ].join("-");

    this.piProcessManager.start(processId, {
      cwd: input.task.workspacePath,
    });

    this.activeProcesses.set(input.task.id, processId);

    const unsubscribe = this.piProcessManager.subscribe(
      processId,
      input.onMessage,
    );

    try {
      const prompt = buildPhasePrompt(input.phaseType, {
        title: input.task.title,
        description: input.task.description,
        workspacePath: input.task.workspacePath,
        previousOutput: input.previousOutput,
        feedback: input.feedback,
      });

      const result = await this.piProcessManager.promptAndWait(
        processId,
        prompt,
        { runTimeoutMs: input.runTimeoutMs },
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

      if (result.settledEvent.aborted === true) {
        throw new Error("Pi phase execution was aborted");
      }

      return extractOutput(result.settledEvent);
    } finally {
      unsubscribe();

      try {
        await this.piProcessManager.stop(processId);
      } finally {
        this.piProcessManager.dispose(processId);
        this.activeProcesses.delete(input.task.id);
      }
    }
  }

  async cancel(taskId: string): Promise<void> {
    const processId = this.activeProcesses.get(taskId);

    if (!processId) return;

    try {
        await this.piProcessManager.sendAndWait(
        processId,
        { type: "abort" },
        10_000,
        );
    } catch {
        await this.piProcessManager.stop(processId);
    }
    }
}
