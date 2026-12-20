import { spawn, type Subprocess } from "bun";
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";

export interface PiProcess {
  process: Subprocess;
  cwd: string;
}

export interface StartPiProcessOptions {
  cwd: string;
}

/**
 * Validates and resolves the target workspace.
 */
const resolveWorkspace = (workspacePath: string): string => {
  const absolutePath = resolve(workspacePath);
  const stats = statSync(absolutePath);

  if (!stats.isDirectory()) {
    throw new Error(
      `Workspace path is not a directory: ${absolutePath}`,
    );
  }

  return realpathSync(absolutePath);
};

/**
 * Starts Pi in the requested project directory.
 */
export const startPiProcess = (
  options: StartPiProcessOptions,
): PiProcess => {
  const cwd = resolveWorkspace(options.cwd);

  const process = spawn({
    cmd: ["pi", "--mode", "rpc", "--no-session"],
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  return { process, cwd };
};

/**
 * Sends a JSONL command to Pi.
 */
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

/**
 * Continuously reads and parses JSONL messages from stdout.
 */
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

  const processLine = (line: string) => {
    const normalizedLine = line.endsWith("\r")
      ? line.slice(0, -1)
      : line;

    if (!normalizedLine.trim()) return;

    try {
      onMessage(
        JSON.parse(normalizedLine) as Record<string, unknown>,
      );
    } catch {
      // Ignore malformed JSON records.
    }
  };

  for await (const chunk of stdout) {
    buffer += decoder.decode(chunk, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      processLine(line);
    }
  }

  buffer += decoder.decode();

  if (buffer.trim()) {
    processLine(buffer);
  }
};

/**
 * Reads diagnostic output from stderr.
 */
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
    const output = decoder.decode(chunk, { stream: true });

    if (output) onError(output);
  }

  const remaining = decoder.decode();

  if (remaining) onError(remaining);
};

/**
 * Waits for the subprocess to exit.
 */
export const waitForPiExit = async (
  pi: PiProcess,
): Promise<number> => {
  return await pi.process.exited;
};

/**
 * Gracefully closes Pi's stdin and waits for termination.
 * Force-kills it if the timeout expires.
 */
export const stopPiProcess = async (
  pi: PiProcess,
  timeoutMs = 5000,
): Promise<number> => {
  const stdin = pi.process.stdin;

  if (stdin && typeof stdin !== "number") {
    stdin.end();
  }

  const exitCode = await Promise.race([
    pi.process.exited,
    Bun.sleep(timeoutMs).then(() => null),
  ]);

  if (exitCode !== null) {
    return exitCode;
  }

  pi.process.kill();

  return await pi.process.exited;
};