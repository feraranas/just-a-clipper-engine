import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCandidateReviewStore } from "./candidate-review.mjs";
import { createExplainerWorkflow } from "./explainer/workflow.mjs";
import { sha256Canonical } from "./canonical-json.mjs";
import { runStatefulProperty } from "./test-support/property-harness.mjs";

const REVIEW_ID = "11111111-1111-4111-8111-111111111111";

const sampleResearch = (variant) => ({
  summary: `Verified summary ${variant}`,
  sources: [
    {
      id: `src-${variant}`,
      title: `Source ${variant}`,
      url: `https://example.test/source-${variant}`,
      passage: `Verified evidence passage ${variant}.`,
    },
  ],
});

const sampleScript = (variant) => ({
  title: `Explainer ${variant}`,
  segments: [
    {
      id: "seg-1",
      kind: "factual",
      text: `Opening segment ${variant} explains the idea clearly.`,
      sourceIds: [`src-${variant}`],
    },
    {
      id: "seg-2",
      kind: "factual",
      text: `Takeaway segment ${variant} wraps up the idea.`,
      sourceIds: [`src-${variant}`],
    },
  ],
});

const samplePlan = {
  scenes: [
    {
      segmentId: "seg-1",
      kind: "process",
      version: 1,
      title: "Opening step",
      items: ["Step one", "Step two"],
    },
    {
      segmentId: "seg-2",
      kind: "comparison",
      version: 1,
      title: "Comparison",
      items: ["Before", "After"],
    },
  ],
};

const wordsForScript = (script) => {
  const tokens = script.segments
    .flatMap((segment) => segment.text.split(/\s+/))
    .filter(Boolean);
  const step = 4.0 / tokens.length;
  return tokens.map((text, index) => ({
    text,
    start: Number((index * step).toFixed(4)),
    end: Number(((index + 1) * step).toFixed(4)),
  }));
};

test("explainer workflow preserves revision monotonicity, approval hash binding, and fail-closed pending guards", async () => {
  const reachedStates = new Set();
  const reachedActions = new Set();
  const result = await runStatefulProperty({
    runs: 100,
    stepsPerRun: 45,
    setup() {
      const dir = mkdtempSync(join(tmpdir(), "explainer-prop-"));
      const store = createCandidateReviewStore(join(dir, "reviews.sqlite"));
      const review = {
        candidates: [
          {
            candidateId: "cand-1",
            title: "Candidate idea",
            blocked: false,
          },
        ],
      };
      store.save({
        reviewId: REVIEW_ID,
        state: "selected",
        selection: "cand-1",
        review,
        reviewHash: sha256Canonical(review),
      });
      const audioFile = join(dir, "fixture.mp3");
      const audioBytes = Buffer.from("synthetic-mp3-payload");
      writeFileSync(audioFile, audioBytes);
      const audioSha = createHash("sha256").update(audioBytes).digest("hex");
      const workflow = createExplainerWorkflow({ store, root: dir });
      return {
        dir,
        store,
        workflow,
        audioFile,
        audioSha,
        variant: "a",
        lastRevision: 0,
      };
    },
    teardown(ctx) {
      ctx.store.close();
      rmSync(ctx.dir, { recursive: true, force: true });
    },
    commands: [
      async (ctx, rng) => {
        // State-guided forward progression mixed with adversarial/failure commands so every stage is explored.
        const cur = ctx.workflow.get(REVIEW_ID);
        try {
          if (cur.pending?.stage === "drafting_script") {
            await ctx.workflow.recoverDraft(
              REVIEW_ID,
              cur.revision,
              cur.pending.token,
            );
            return "recoverDraft:ok";
          }
          if (cur.pending?.stage === "rendering") {
            await ctx.workflow.recover(
              REVIEW_ID,
              cur.revision,
              cur.pending.token,
            );
            return "recoverRender:ok";
          }
          if (cur.state === "selected") {
            await ctx.workflow.research(
              REVIEW_ID,
              cur.revision,
              sampleResearch(ctx.variant),
            );
            return "advance:research";
          }
          if (cur.state === "research_saved") {
            const fail = rng.next() < 0.35;
            await ctx.workflow.draft(REVIEW_ID, cur.revision, async () => {
              if (fail) throw new Error("simulated LLM timeout");
              return { parsed: sampleScript(ctx.variant) };
            });
            return "advance:draft";
          }
          if (cur.state === "awaiting_script_approval") {
            await ctx.workflow.approveScript(
              REVIEW_ID,
              cur.revision,
              cur.script.hash,
            );
            return "advance:approveScript";
          }
          if (cur.state === "script_approved") {
            const fail = rng.next() < 0.15;
            await ctx.workflow.narration(
              REVIEW_ID,
              cur.revision,
              async ({ script }) => {
                if (fail) throw new Error("simulated narration error");
                return {
                  path: ctx.audioFile,
                  sha256: ctx.audioSha,
                  duration: 4.0,
                  words: wordsForScript(script),
                  mouthCues: [
                    { start: 0.0, end: 2.0, value: "A" },
                    { start: 2.0, end: 4.0, value: "X" },
                  ],
                  voiceId: "voice-test",
                };
              },
            );
            return "advance:narration";
          }
          if (cur.state === "awaiting_narration_acceptance") {
            await ctx.workflow.acceptNarration(
              REVIEW_ID,
              cur.revision,
              ctx.audioSha,
            );
            return "advance:acceptNarration";
          }
          if (cur.state === "narration_accepted") {
            await ctx.workflow.scenes(REVIEW_ID, cur.revision, samplePlan);
            return "advance:scenes";
          }
          if (cur.state === "scenes_ready") {
            const fail = rng.next() < 0.35;
            await ctx.workflow.render(REVIEW_ID, cur.revision, async () => {
              if (fail) throw new Error("simulated render crash");
              return { path: "/tmp/fake-render.mp4", sha256: "abc" };
            });
            return "advance:render";
          }
          return "advance:noop";
        } catch {
          return "advance:rejected";
        }
      },
      async (ctx, rng) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        const variant = rng.pick(["a", "b"]);
        const rev = rng.next() < 0.8 ? cur.revision : Math.max(0, cur.revision - 1);
        try {
          await ctx.workflow.research(REVIEW_ID, rev, sampleResearch(variant));
          ctx.variant = variant;
          return `research(${variant}):ok`;
        } catch {
          return `research(${variant}):rejected`;
        }
      },
      async (ctx, rng) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        const shouldFail = rng.next() < 0.4;
        try {
          await ctx.workflow.draft(REVIEW_ID, cur.revision, async () => {
            if (shouldFail) throw new Error("simulated LLM timeout");
            return { parsed: sampleScript(ctx.variant) };
          });
          return "draft:ok";
        } catch {
          return shouldFail ? "draft:failed" : "draft:rejected";
        }
      },
      async (ctx, rng) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        const hash =
          rng.next() < 0.8 ? cur.script?.hash ?? "missing" : "stale-hash";
        try {
          await ctx.workflow.approveScript(REVIEW_ID, cur.revision, hash);
          return "approveScript:ok";
        } catch {
          return "approveScript:rejected";
        }
      },
      async (ctx, rng) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        const shouldFail = rng.next() < 0.3;
        try {
          await ctx.workflow.narration(
            REVIEW_ID,
            cur.revision,
            async ({ script }) => {
              if (shouldFail) throw new Error("simulated narration error");
              return {
                path: ctx.audioFile,
                sha256: ctx.audioSha,
                duration: 4.0,
                words: wordsForScript(script),
                mouthCues: [
                  { start: 0.0, end: 2.0, value: "A" },
                  { start: 2.0, end: 4.0, value: "X" },
                ],
                voiceId: "voice-test",
              };
            },
          );
          return "narration:ok";
        } catch {
          return shouldFail ? "narration:failed" : "narration:rejected";
        }
      },
      async (ctx, rng) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        const hash = rng.next() < 0.8 ? ctx.audioSha : "wrong-audio-sha";
        try {
          await ctx.workflow.acceptNarration(REVIEW_ID, cur.revision, hash);
          return "acceptNarration:ok";
        } catch {
          return "acceptNarration:rejected";
        }
      },
      async (ctx) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        try {
          await ctx.workflow.scenes(REVIEW_ID, cur.revision, samplePlan);
          return "scenes:ok";
        } catch {
          return "scenes:rejected";
        }
      },
      async (ctx, rng) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        const shouldFail = rng.next() < 0.4;
        try {
          await ctx.workflow.render(REVIEW_ID, cur.revision, async () => {
            if (shouldFail) throw new Error("simulated render crash");
            return { path: "/tmp/fake-render.mp4", sha256: "abc" };
          });
          return "render:ok";
        } catch {
          return shouldFail ? "render:failed" : "render:rejected";
        }
      },
      async (ctx) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        try {
          await ctx.workflow.recoverDraft(
            REVIEW_ID,
            cur.revision,
            cur.pending?.token ?? "none",
          );
          return "recoverDraft:ok";
        } catch {
          return "recoverDraft:rejected";
        }
      },
      async (ctx) => {
        const cur = ctx.workflow.get(REVIEW_ID);
        try {
          await ctx.workflow.recover(
            REVIEW_ID,
            cur.revision,
            cur.pending?.token ?? "none",
          );
          return "recoverRender:ok";
        } catch {
          return "recoverRender:rejected";
        }
      },
    ],
    async checkInvariants(ctx, trace) {
      if (trace.length > 0) reachedActions.add(trace.at(-1));
      const view = ctx.workflow.get(REVIEW_ID);
      reachedStates.add(view.state);
      // Invariant 1: Revision is strictly non-decreasing
      assert.ok(
        view.revision >= ctx.lastRevision,
        `Revision went backwards: ${ctx.lastRevision} -> ${view.revision}`,
      );
      ctx.lastRevision = view.revision;

      // Invariant 2: Approval binding for downstream stages
      if (
        [
          "script_approved",
          "awaiting_narration_acceptance",
          "narration_accepted",
          "scenes_ready",
          "rendered",
        ].includes(view.state)
      ) {
        assert.ok(view.script?.hash, `State ${view.state} missing script`);
        assert.equal(
          view.scriptApproval,
          view.script.hash,
          `State ${view.state} has unapproved or stale script`,
        );
      }

      if (["narration_accepted", "scenes_ready", "rendered"].includes(view.state)) {
        const audio = await ctx.workflow.load(view.audio);
        assert.equal(view.audioApproval, audio.sha256);
        assert.equal(audio.scriptHash, view.script.hash);
      }

      // Invariant 3: Paid generation unconfirmed attempts cannot be cleared by render or draft recovery
      if (
        view.pending?.state === "unconfirmed" &&
        ["preparing_narration", "planning_scenes"].includes(view.pending.stage)
      ) {
        await assert.rejects(
          ctx.workflow.recover(REVIEW_ID, view.revision, view.pending.token),
          /manual output inspection/i,
        );
        await assert.rejects(
          ctx.workflow.recoverDraft(REVIEW_ID, view.revision, view.pending.token),
          /Only an unconfirmed script draft/i,
        );
      }
    },
  });

  assert.equal(result.runs, 100);
  assert.equal(result.totalSteps, 4500);
  for (const state of [
    "selected",
    "research_saved",
    "awaiting_script_approval",
    "script_approved",
    "awaiting_narration_acceptance",
    "narration_accepted",
    "scenes_ready",
    "rendered",
  ]) {
    assert.ok(
      reachedStates.has(state),
      `Property generator never reached explainer state: ${state}`,
    );
  }
  assert.ok(
    reachedActions.has("recoverDraft:ok"),
    "Property generator never exercised recoverDraft",
  );
  assert.ok(
    reachedActions.has("recoverRender:ok"),
    "Property generator never exercised recoverRender",
  );
});
