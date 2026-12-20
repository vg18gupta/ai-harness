import { spawn, type Subprocess } from "bun";

export interface PiProcess {
  process: Subprocess;
}

export const startPiProcess = (): PiProcess => {
  const process = spawn({
    cmd: ["pi", "--mode", "rpc", "--no-session"],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  return { process };
};

export const sendPiCommand = (
  pi: PiProcess,
  command: Record<string, unknown>,
): void => {
  const stdin = pi.process.stdin;

  if (!stdin || typeof stdin === "number") {
    throw new Error("Pi process stdin is not available");
  }

  stdin.write(`${JSON.stringify(command)}\n`);
};

export const readPiOutput = async (
  pi: PiProcess,
  onMessage: (message: Record<string, unknown>) => void,
): Promise<void> => {
  const stdout = pi.process.stdout;

  if (!stdout || typeof stdout === "number") {
    throw new Error("Pi process stdout is not available");
  }

  const decoder = new TextDecoder();
  let buffer = "";

  for await (const chunk of stdout) {
    buffer += decoder.decode(chunk, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) continue;

      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        onMessage(message);
      } catch {
        // Ignore malformed JSON lines for now.
      }
    }
  }

  buffer += decoder.decode();

  if (buffer.trim()) {
    try {
      const message = JSON.parse(buffer) as Record<string, unknown>;
      onMessage(message);
    } catch {
      // Ignore malformed JSON lines for now.
    }
  }
};

export const readPiErrors = async (
  pi: PiProcess,
  onError: (error: string) => void,
): Promise<void> => {
  const stderr = pi.process.stderr;

  if (!stderr || typeof stderr === "number") {
    throw new Error("Pi process stderr is not available");
  }

  const decoder = new TextDecoder();

  for await (const chunk of stderr) {
    onError(decoder.decode(chunk));
  }
};

export const waitForPiExit = async (
  pi: PiProcess,
): Promise<number> => {
  return await pi.process.exited;
};

export const stopPiProcess = (pi: PiProcess): void => {
  pi.process.kill();
};