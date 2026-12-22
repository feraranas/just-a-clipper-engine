import { spawn } from "node:child_process";

const STRIPPED_ENV_KEYS = ["AUDIOGRAM_EVENT_SECRET_KEY"];

export function sanitizeWorkerEnv(environment = process.env, extra = {}) {
  const env = { ...environment, ...extra };
  for (const key of STRIPPED_ENV_KEYS) delete env[key];
  return env;
}

/**
 * Shared local-worker launch primitive for MCP runners.
 * Enforces: secret-key stripping, shell: false, error-listener registration
 * BEFORE PID validation, once-only terminal callbacks, and bounded pipe capture.
 *
 * @param {{
 *   command?: string,
 *   args: string[],
 *   cwd: string,
 *   environment?: NodeJS.ProcessEnv,
 *   extraEnv?: Record<string, string>,
 *   stdio?: import("node:child_process").StdioOptions,
 *   detached?: boolean,
 *   requirePid?: boolean,
 *   maxStdoutBytes?: number,
 *   maxStderrBytes?: number,
 *   spawnProcess?: typeof spawn,
 *   onSpawnError?: (error: Error, streams: { stdout: string, stderr: string }) => void,
 *   onClose?: (code: number | null, details: { signal: NodeJS.Signals | null, stdout: string, stderr: string }) => void,
 *   onExit?: (code: number | null, details: { signal: NodeJS.Signals | null, stdout: string, stderr: string }) => void,
 * }} options
 */
export function launchWorkerProcess({
  command = process.execPath,
  args,
  cwd,
  environment = process.env,
  extraEnv = {},
  stdio = "ignore",
  detached = false,
  requirePid = false,
  maxStdoutBytes = 8 * 1024 * 1024,
  maxStderrBytes = 4096,
  spawnProcess = spawn,
  onSpawnError,
  onClose,
  onExit,
}) {
  const env = sanitizeWorkerEnv(environment, extraEnv);
  const child = spawnProcess(command, args, {
    cwd,
    env,
    stdio,
    detached,
    shell: false,
  });

  let stdout = "";
  let stderr = "";
  if (child.stdout) {
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      if (stdout.length < maxStdoutBytes) {
        stdout += text.slice(0, maxStdoutBytes - stdout.length);
      }
    });
  }
  if (child.stderr) {
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      if (stderr.length < maxStderrBytes) {
        stderr += text.slice(0, maxStderrBytes - stderr.length);
      }
    });
  }

  let settled = false;
  const settle = (fn, ...values) => {
    if (settled) return;
    settled = true;
    fn?.(...values);
  };

  // Register the error listener BEFORE checking child.pid so asynchronous
  // spawn errors cannot become unhandled events or skip cleanup.
  child.once?.("error", (error) => {
    settle(onSpawnError, error, { stdout, stderr });
  });

  if (onClose) {
    child.once?.("close", (code, signal) => {
      settle(onClose, code, { signal, stdout, stderr });
    });
  }
  if (onExit) {
    child.once?.("exit", (code, signal) => {
      settle(onExit, code, { signal, stdout, stderr });
    });
  }

  if (requirePid && !child.pid) {
    throw new Error("Worker could not be started.");
  }

  return child;
}
