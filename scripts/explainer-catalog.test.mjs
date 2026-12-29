import test from "node:test";
import assert from "node:assert/strict";
import {
  sceneSchema,
  validateScenePlan,
  listSceneBlocks,
} from "../src/Explainer/catalog.mjs";

test("blocks reject unknown types, versions, and excessive text", () => {
  assert.equal(
    sceneSchema.safeParse({ kind: "eval", version: 1, title: "x", items: [] })
      .success,
    false,
  );
  assert.equal(
    sceneSchema.safeParse({
      kind: "process",
      version: 2,
      title: "x",
      items: ["a", "b"],
    }).success,
    false,
  );
  assert.equal(
    sceneSchema.safeParse({
      kind: "process",
      version: 1,
      title: "x".repeat(100),
      items: ["a", "b"],
    }).success,
    false,
  );
  assert.equal(listSceneBlocks().length, 8);
});

test("v2 scene blocks validate item counts cleanly", () => {
  for (const valid of [
    {
      segmentId: "m1",
      kind: "metric",
      version: 1,
      title: "Pipeline Speed",
      items: ["Render Time: 14s", "SSIM Score: 0.998"],
    },
    {
      segmentId: "t1",
      kind: "timeline",
      version: 1,
      title: "Evolution",
      items: ["CLI prototype", "SQLite ledger", "Broadcast studio"],
    },
    {
      segmentId: "q1",
      kind: "quote",
      version: 1,
      title: "Core Principle",
      items: [
        "Mechanical constraints beat repeated review comments.",
        "SDLC Audit",
        "ARCHITECTURE",
      ],
    },
    {
      segmentId: "b1",
      kind: "bars",
      version: 1,
      title: "Coverage",
      items: ["Unit Tests: 100%", "Tear Models: 94%", "Visual QA: 88%"],
    },
    {
      segmentId: "c1",
      kind: "checklist",
      version: 1,
      title: "Ship Checklist",
      items: ["Zero suppressions", "Safe-zone verified", "Human approved"],
    },
  ]) {
    assert.equal(sceneSchema.safeParse(valid).success, true);
  }

  // Metric rejects 5 items
  assert.equal(
    sceneSchema.safeParse({
      segmentId: "m-bad",
      kind: "metric",
      version: 1,
      title: "Too many",
      items: ["A: 1", "B: 2", "C: 3", "D: 4", "E: 5"],
    }).success,
    false,
  );
  // Quote rejects 4 items
  assert.equal(
    sceneSchema.safeParse({
      segmentId: "q-bad",
      kind: "quote",
      version: 1,
      title: "Too many",
      items: ["Quote", "Author", "Tag", "Extra"],
    }).success,
    false,
  );
});

test("scene plan is linked one to one to approved script segments", () => {
  const script = { segments: [{ id: "a", text: "hello" }] };
  const scene = {
    segmentId: "a",
    kind: "comparison",
    version: 1,
    title: "Choose",
    items: ["known pattern", "consequence"],
  };
  assert.equal(validateScenePlan({ scenes: [scene] }, script).scenes.length, 1);
  assert.throws(() =>
    validateScenePlan({ scenes: [{ ...scene, segmentId: "other" }] }, script),
  );
  assert.throws(() => validateScenePlan({ scenes: [] }, script));
});
