import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  launchWorkerProcess,
  sanitizeWorkerEnv,
} from "./worker-process.mjs";

test("sanitizeWorkerEnv strips AUDIOGRAM_EVENT_SECRET_KEY without mutating input", () => {
  const source = {
    AUDIOGRAM_EVENT_SECRET_KEY: "top-secret",
    KEEP_ME: "ok",
  };
  const clean = sanitizeWorkerEnv(source, { EXTRA: "1" });
  assert.equal(clean.AUDIOGRAM_EVENT_SECRET_KEY, undefined);
  assert.equal(clean.KEEP_ME, "ok");
  assert.equal(clean.EXTRA, "1");
  assert.equal(source.AUDIOGRAM_EVENT_SECRET_KEY, "top-secret");
});

test("launchWorkerProcess registers error handler before PID validation and settles once", () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let spawnCalls = 0;
  let closeCalls = 0;
  let capturedOptions;

  assert.throws(
    () =>
      launchWorkerProcess({
        args: ["worker.mjs"],
        cwd: "/tmp",
        environment: { AUDIOGRAM_EVENT_SECRET_KEY: "secret" },
        requirePid: true,
        spawnProcess: (_cmd, _args, options) => {
          capturedOptions = options;
          return child;
        },
        onSpawnError: () => {
          spawnCalls++;
        },
        onClose: () => {
          closeCalls++;
        },
      }),
    /Worker could not be started/,
  );

  assert.equal(capturedOptions.shell, false);
  assert.equal(capturedOptions.env.AUDIOGRAM_EVENT_SECRET_KEY, undefined);
  // Emitting async error followed by close must not throw unhandled error and must settle only once.
  child.emit("error", new Error("ENOENT"));
  child.emit("close", 1);
  assert.equal(spawnCalls, 1);
  assert.equal(closeCalls, 0);
});

test("launchWorkerProcess bounds stdout and stderr capture", () => {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let observed;

  launchWorkerProcess({
    args: ["worker.mjs"],
    cwd: "/tmp",
    maxStdoutBytes: 5,
    maxStderrBytes: 4,
    spawnProcess: () => child,
    onClose: (code, details) => {
      observed = { code, ...details };
    },
  });

  child.stdout.emit("data", Buffer.from("123456789"));
  child.stderr.emit("data", Buffer.from("abcdef"));
  child.emit("close", 0);
  assert.deepEqual(observed, {
    code: 0,
    signal: undefined,
    stdout: "12345",
    stderr: "abcd",
  });
});
