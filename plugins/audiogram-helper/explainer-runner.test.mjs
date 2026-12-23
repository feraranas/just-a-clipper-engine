import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createExplainerRunner } from "./explainer-runner.mjs";
test("background startup failure is visible and scoped to its review", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "explainer-runner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  const runner = createExplainerRunner({
    projectRoot: root,
    environment: { AUDIOGRAM_DATA_ROOT: root },
    launch: () => child,
    requestRunner: async (args) => ({
      reviewId: args.reviewId,
      revision: 4,
      state: "script_approved",
      script: { hash: "approved" },
      scriptApproval: "approved",
    }),
  });
  const started = await runner.run({
    reviewId: "review-a",
    action: "narrate",
    revision: 4,
  });
  child.stderr.emit("data", Buffer.from("Missing configuration"));
  child.emit("close", 1);
  let result;
  for (let i = 0; i < 50; i++) {
    result = await runner.run({
      reviewId: "review-a",
      action: "get",
      operationId: started.operationId,
    });
    if (result.operation.state === "failed") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(result.operation.state, "failed");
  assert.match(result.operation.diagnostic, /Missing configuration/);
  await assert.rejects(
    runner.run({
      reviewId: "review-b",
      action: "get",
      operationId: started.operationId,
    }),
    /another review/,
  );
  await assert.rejects(
    runner.run({
      reviewId: "review-a",
      action: "get",
      operationId: "../../secret",
    }),
    /Invalid operation/,
  );
});

test("render polling exposes queue registration failure without losing the render", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "explainer-runner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const runner = createExplainerRunner({
    projectRoot: root,
    environment: { AUDIOGRAM_DATA_ROOT: root },
    launch: () => child,
    requestRunner: async (args) => ({
      reviewId: args.reviewId,
      revision: 4,
      state: "rendered",
    }),
  });
  const started = await runner.run({
    reviewId: "review-a",
    action: "render",
    revision: 4,
  });
  child.stdout.emit(
    "data",
    Buffer.from(
      JSON.stringify({ publishingQueue: { state: "registration_failed" } }),
    ),
  );
  child.emit("close", 0);
  let result;
  for (let i = 0; i < 50; i++) {
    result = await runner.run({
      reviewId: "review-a",
      action: "get",
      operationId: started.operationId,
    });
    if (result.operation.state !== "unconfirmed") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(result.operation.state, "queue_registration_failed");
  assert.match(result.operation.message, /queue_render/);
  assert.equal(result.state, "rendered");
});

test("narration without exact script approval rejects before creating a request or launching", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "explainer-approval-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let launches = 0;
  for (const approval of [undefined, "old"]) {
    const runner = createExplainerRunner({
      projectRoot: root,
      environment: { AUDIOGRAM_DATA_ROOT: root },
      launch: () => {
        launches++;
      },
      requestRunner: async () => ({
        revision: 4,
        script: { hash: "current" },
        scriptApproval: approval,
      }),
    });
    await assert.rejects(
      runner.run({ reviewId: "review-a", action: "narrate", revision: 4 }),
      /Approve the exact current script/,
    );
  }
  assert.equal(launches, 0);
  const { readdir } = await import("node:fs/promises");
  assert.deepEqual(await readdir(root), []);
});

test("concurrent or back-to-back launches for the same review/revision launch only one worker and release on close or sync throw", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "explainer-concurrency-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const children = [];
  let failNextSync = false;
  const runner = createExplainerRunner({
    projectRoot: root,
    environment: { AUDIOGRAM_DATA_ROOT: root },
    launch: () => {
      if (failNextSync) {
        failNextSync = false;
        throw new Error("sync spawn EACCES");
      }
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      children.push(child);
      return child;
    },
    requestRunner: async (args) => {
      await new Promise((r) => setTimeout(r, 5));
      return { reviewId: args.reviewId, revision: 2, pending: null };
    },
  });

  // Two simultaneous draft calls for the same review/revision must launch only 1 worker.
  const settled = await Promise.allSettled([
    runner.run({ reviewId: "review-a", action: "draft", revision: 2 }),
    runner.run({ reviewId: "review-a", action: "draft", revision: 2 }),
  ]);
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(settled.filter((r) => r.status === "rejected").length, 1);
  assert.equal(children.length, 1);

  // A follow-up call while the first worker is still active is also rejected.
  await assert.rejects(
    runner.run({ reviewId: "review-a", action: "draft", revision: 2 }),
    /Refresh saved progress before starting/,
  );
  assert.equal(children.length, 1);

  // Once the worker closes, the lock is released and another launch succeeds.
  children[0].emit("close", 0);
  await new Promise((r) => setTimeout(r, 20));

  // A synchronous spawn throw must release the lock so a retry can proceed.
  failNextSync = true;
  await assert.rejects(
    runner.run({ reviewId: "review-a", action: "draft", revision: 2 }),
    /sync spawn EACCES/,
  );
  const afterSyncThrow = await runner.run({
    reviewId: "review-a",
    action: "draft",
    revision: 2,
  });
  assert.equal(afterSyncThrow.status, "started");
  assert.equal(children.length, 2);
});
