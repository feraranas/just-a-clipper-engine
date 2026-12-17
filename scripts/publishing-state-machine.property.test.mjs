import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openSqlite } from "./sqlite-open.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingExecution } from "./publishing-execution.mjs";
import { openRecoveryStore } from "./publishing-recovery-store.mjs";
import { recoveryFingerprint } from "./publishing-recovery.mjs";
import { runStatefulProperty } from "./test-support/property-harness.mjs";

const PHASE_TO_ITEM_STATE = {
  claimed: "uploading",
  create_requested: "uploading",
  container_created: "container_created",
  upload_requested: "container_created",
  processing: "processing",
  publish_requested: "processing",
  published: "published",
  failed: "failed",
  unknown: "unknown",
};

const CAPTIONS = ["Caption A", "Caption B", "Caption C"];

test("publishing ledger, execution, and recovery preserve TLA+ safety invariants across randomized command sequences", async () => {
  const reachedStates = new Set();
  const reachedActions = new Set();
  const result = await runStatefulProperty({
    runs: 160,
    stepsPerRun: 35,
    setup() {
      const dir = mkdtempSync(join(tmpdir(), "pub-prop-"));
      const dbPath = join(dir, "publishing.sqlite");
      const ledger = createPublishingLedger(dbPath);
      const execution = createPublishingExecution(dbPath);
      const recovery = openRecoveryStore(dbPath);
      const item = ledger.enqueueArtifact({
        artifactRelativePath: "out/reels/prop.mp4",
        artifactHash: "sha256:prop-artifact",
        title: "Property Reel",
        caption: CAPTIONS[0],
        accountId: "ig-account-1",
      });
      return {
        dir,
        dbPath,
        ledger,
        execution,
        recovery,
        itemId: item.id,
        counter: 1,
      };
    },
    teardown(ctx) {
      ctx.recovery.close();
      ctx.execution.close();
      ctx.ledger.close();
      rmSync(ctx.dir, { recursive: true, force: true });
    },
    commands: [
      (ctx, rng) => {
        // State-guided forward progression (mixed with adversarial commands below) so deep states are thoroughly explored.
        const item = ctx.ledger.getPublishingItem(ctx.itemId);
        const attempt = ctx.execution.getAttempt(ctx.itemId);
        try {
          if (item.state === "queued") {
            ctx.ledger.approveItem(ctx.itemId, "2026-10-01T00:00:00Z");
            return "advance:approve";
          }
          if (item.state === "approved") {
            const claimed = ctx.ledger.claimDueApprovedItem(
              "2026-10-02T00:00:00Z",
              { itemId: ctx.itemId },
            );
            if (!claimed) return "advance:claim-none";
            ctx.execution.beginAttempt(ctx.itemId);
            return "advance:claim+begin";
          }
          if (attempt?.phase === "claimed") {
            ctx.execution.checkpoint(attempt.id, "create_requested", {});
            return "advance:create_requested";
          }
          if (attempt?.phase === "create_requested") {
            ctx.execution.checkpoint(attempt.id, "container_created", {
              containerId: String(1000 + ctx.counter++),
              uploadUri: `https://rupload.facebook.com/ig-api-upload/v23.0/${2000 + ctx.counter}`,
            });
            return "advance:container_created";
          }
          if (attempt?.phase === "container_created") {
            ctx.execution.checkpoint(attempt.id, "upload_requested", {});
            return "advance:upload_requested";
          }
          if (attempt?.phase === "upload_requested") {
            if (rng.next() < 0.35) {
              ctx.execution.recordDiagnostic(attempt.id, {
                operation: "container_status",
                statusCode: "ERROR",
                uploadPhase: "error",
                processingPhase: "not_started",
              });
              return "advance:upload_phase_error";
            }
            ctx.execution.checkpoint(attempt.id, "processing", {});
            return "advance:processing";
          }
          if (attempt?.phase === "processing") {
            ctx.execution.checkpoint(attempt.id, "publish_requested", {});
            return "advance:publish_requested";
          }
          if (attempt?.phase === "publish_requested") {
            ctx.execution.checkpoint(attempt.id, "published", {
              mediaId: String(9000 + ctx.counter++),
            });
            return "advance:published";
          }
          return "advance:noop";
        } catch {
          return "advance:rejected";
        }
      },
      (ctx, rng) => {
        const nextCaption = rng.pick(CAPTIONS);
        try {
          ctx.ledger.updateCaption(ctx.itemId, nextCaption);
          return `updateCaption(${nextCaption}):ok`;
        } catch {
          return `updateCaption(${nextCaption}):rejected`;
        }
      },
      (ctx) => {
        try {
          ctx.ledger.approveItem(ctx.itemId, "2026-10-01T00:00:00Z");
          return "approve:ok";
        } catch {
          return "approve:rejected";
        }
      },
      (ctx) => {
        try {
          ctx.ledger.rejectItem(ctx.itemId, "operator rejected");
          return "reject:ok";
        } catch {
          return "reject:rejected";
        }
      },
      (ctx) => {
        const claimed = ctx.ledger.claimDueApprovedItem("2026-10-02T00:00:00Z", {
          itemId: ctx.itemId,
        });
        if (!claimed) return "claim+begin:none";
        try {
          const attemptId = ctx.execution.beginAttempt(ctx.itemId);
          return `claim+begin:ok(${attemptId.slice(0, 6)})`;
        } catch {
          // If claim succeeded while a terminal/non-retryable attempt existed, rollback isn't automatic
          // without caller guard — reflect worker pre-check by marking failed safely if needed.
          ctx.ledger.transitionItem(ctx.itemId, "uploading", "failed", {
            errorCode: "ATTEMPT_GUARD",
            errorMessage: "Attempt not eligible",
            safeToRetry: false,
          });
          return "claim+begin:blocked";
        }
      },
      (ctx, rng) => {
        const attempt = ctx.execution.getAttempt(ctx.itemId);
        if (!attempt) return "checkpoint:no-attempt";
        const options = [
          ["create_requested", {}],
          [
            "container_created",
            {
              containerId: String(1000 + ctx.counter++),
              uploadUri: `https://rupload.facebook.com/ig-api-upload/v23.0/${2000 + ctx.counter}`,
            },
          ],
          ["upload_requested", {}],
          ["processing", {}],
          ["publish_requested", {}],
          ["published", { mediaId: String(9000 + ctx.counter++) }],
          ["failed", { errorCode: "CREATE_REJECTED", safeToRetry: true }],
          ["failed", { errorCode: "UPLOAD_PHASE_ERROR", safeToRetry: false }],
          ["unknown", { errorCode: "OUTCOME_UNCERTAIN", safeToRetry: false }],
        ];
        const [phase, patch] = rng.pick(options);
        try {
          ctx.execution.checkpoint(attempt.id, phase, patch);
          return `checkpoint(${phase}):ok`;
        } catch {
          return `checkpoint(${phase}):rejected`;
        }
      },
      (ctx, rng) => {
        const attempt = ctx.execution.getAttempt(ctx.itemId);
        if (!attempt) return "diagnostic:no-attempt";
        const kind = rng.pick(["upload_error", "processing_error", "ok"]);
        const payload =
          kind === "upload_error"
            ? {
                operation: "container_status",
                statusCode: "ERROR",
                uploadPhase: "error",
                processingPhase: "not_started",
              }
            : kind === "processing_error"
              ? {
                  operation: "container_status",
                  statusCode: "ERROR",
                  uploadPhase: "complete",
                  processingPhase: "error",
                }
              : {
                  operation: "container_status",
                  statusCode: "IN_PROGRESS",
                  uploadPhase: "complete",
                  processingPhase: "in_progress",
                };
        try {
          ctx.execution.recordDiagnostic(attempt.id, payload);
          return `diagnostic(${kind}):ok`;
        } catch {
          return `diagnostic(${kind}):rejected`;
        }
      },
      (ctx) => {
        try {
          ctx.ledger.retryFailedItem(ctx.itemId);
          return "retrySafeFailure:ok";
        } catch {
          return "retrySafeFailure:rejected";
        }
      },
      (ctx) => {
        const snapshot = ctx.recovery.readSnapshot(ctx.itemId);
        if (!snapshot.item || !snapshot.attempt) return "applyRecovery:none";
        try {
          ctx.recovery.applyRecovery({
            expected: {
              itemId: ctx.itemId,
              attemptId: snapshot.attempt.id,
              containerId: snapshot.attempt.container_id,
              fingerprint: recoveryFingerprint(snapshot),
            },
            diagnostic: {
              operation: "container_status",
              statusCode: "ERROR",
              uploadPhase: "error",
              processingPhase: "not_started",
            },
            reasonCode: "CONFIRMED_UPLOAD_FAILURE",
          });
          return "applyRecovery:ok";
        } catch {
          return "applyRecovery:rejected";
        }
      },
    ],
    checkInvariants(ctx, trace) {
      if (trace.length > 0) reachedActions.add(trace.at(-1));
      const db = openSqlite(ctx.dbPath, { readOnly: true });
      try {
        const item = ctx.ledger.getPublishingItem(ctx.itemId);
        reachedStates.add(item.state);
        const attempts = db
          .prepare(
            "SELECT * FROM publishing_attempts WHERE item_id = ? ORDER BY sequence ASC",
          )
          .all(ctx.itemId);
        const recoveries = db
          .prepare("SELECT * FROM publishing_recoveries WHERE item_id = ?")
          .all(ctx.itemId);

        // Invariant 1: NoDoublePublish — at most one published attempt
        const publishedAttempts = attempts.filter(
          (a) => a.phase === "published",
        );
        assert.ok(
          publishedAttempts.length <= 1,
          `NoDoublePublish violated: ${publishedAttempts.length} published attempts`,
        );

        // Invariant 2: NoAttemptAfterPublishRequested — once publish_requested or published is reached, no newer attempt is ever created
        for (let i = 0; i < attempts.length; i++) {
          if (
            attempts[i].phase === "publish_requested" ||
            attempts[i].phase === "published"
          ) {
            assert.equal(
              i,
              attempts.length - 1,
              `New attempt started after ${attempts[i].phase}`,
            );
          }
        }

        // Invariant 3: ApprovalMatchesExecution — active/published execution always matches approved snapshot
        if (
          [
            "uploading",
            "container_created",
            "processing",
            "published",
          ].includes(item.state)
        ) {
          assert.equal(item.approvalDecision, "approved");
          assert.equal(item.approvedCaption, item.caption);
          assert.equal(item.approvedArtifactHash, item.artifactHash);
        }

        // Invariant 4: ItemAttemptAgreement — active execution states match latest attempt phase
        if (
          [
            "uploading",
            "container_created",
            "processing",
            "published",
            "unknown",
          ].includes(item.state)
        ) {
          assert.ok(attempts.length > 0, `Item in ${item.state} has no attempt`);
          const latest = attempts.at(-1);
          assert.equal(
            item.state,
            PHASE_TO_ITEM_STATE[latest.phase],
            `Item state ${item.state} disagrees with attempt phase ${latest.phase}`,
          );
        }

        // Invariant 5: RecoveryConsumedOnce — each replacement attempt ID is linked by at most one recovery
        const replacements = recoveries
          .map((r) => r.replacement_attempt_id)
          .filter(Boolean);
        assert.equal(
          new Set(replacements).size,
          replacements.length,
          "Recovery replacement_attempt_id reused",
        );
      } finally {
        db.close();
      }
    },
  });

  assert.equal(result.runs, 160);
  assert.equal(result.totalSteps, 5600);
  for (const state of [
    "queued",
    "approved",
    "uploading",
    "container_created",
    "processing",
    "published",
    "failed",
    "unknown",
    "rejected",
  ]) {
    assert.ok(
      reachedStates.has(state),
      `Property generator never reached publishing state: ${state}`,
    );
  }
  assert.ok(
    reachedActions.has("applyRecovery:ok"),
    "Property generator never exercised controlled recovery",
  );
  assert.ok(
    reachedActions.has("retrySafeFailure:ok"),
    "Property generator never exercised safe failure retry",
  );
});
