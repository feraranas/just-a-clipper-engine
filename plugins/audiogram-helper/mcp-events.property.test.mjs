import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { openSqlite } from "../../scripts/sqlite-open.mjs";
import { createJobDebugReader } from "../../scripts/job-debug-store.mjs";
import { runStatefulProperty } from "../../scripts/test-support/property-harness.mjs";
import { createJobStore } from "./job-store.mjs";
import { createEventMethods } from "./mcp-events.mjs";
import { createEventSecrets } from "./mcp-event-secrets.mjs";
import { projectStageFact } from "./mcp-event-contract.mjs";
import {
  validateCliResult,
  validateStoredResult,
} from "./result-validation.mjs";
import { dispatcherTick } from "./mcp-event-dispatcher.mjs";
import { JOB_STAGES } from "./job-stages.mjs";

const PRINCIPAL = { id: "local-owner" };
const WEBHOOK_SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;

function expectedNotificationHealth(db, jobId, now) {
  const subs = db
    .prepare(
      `SELECT s.state, s.expires_at,
        EXISTS(SELECT 1 FROM event_deliveries d WHERE d.subscription_id=s.id AND d.status='stopped') AS stopped,
        EXISTS(SELECT 1 FROM event_deliveries d WHERE d.subscription_id=s.id AND (d.status='stopped' OR (d.status='pending' AND d.attempts>0))) AS degraded
       FROM event_subscriptions s WHERE s.job_id=?`,
    )
    .all(jobId)
    .map((row) => ({
      state:
        row.state === "active" && Number(row.expires_at) <= now
          ? "expired"
          : row.state,
      stopped: Boolean(row.stopped),
      degraded: Boolean(row.degraded),
    }));
  if (!subs.length) return "not_subscribed";
  const active = subs.filter((s) => s.state === "active");
  if (!active.length || active.every((s) => s.stopped)) return "stopped";
  if (active.some((s) => s.degraded)) return "degraded";
  return "active";
}

test("MCP event outbox, subscriptions, leased delivery, and job-debug reader preserve safety and agreement invariants", async () => {
  const reachedDeliveryStates = new Set();
  const reachedHealth = new Set();
  const reachedActions = new Set();

  const result = await runStatefulProperty({
    runs: 80,
    stepsPerRun: 30,
    setup() {
      const root = mkdtempSync(join(tmpdir(), "mcp-events-prop-"));
      const dbPath = join(root, "jobs.sqlite");
      const runsDir = join(root, "runs");
      mkdirSync(runsDir, { recursive: true });
      let now = Date.now();
      const store = createJobStore(dbPath, {
        ownerId: PRINCIPAL.id,
        eventOwnerMode: "private-tunnel",
        now: () => new Date(now).toISOString(),
      });
      const job = store.createOrGetJob({
        videoId: "propvid0001",
        sourceUrl: "https://youtu.be/propvid0001",
      }).job;
      const secrets = createEventSecrets({ key: Buffer.alloc(32, 3) });
      const validateResult = (res) => validateStoredResult(res, root);
      const methods = createEventMethods({
        store,
        secrets,
        webhook: { verifyCallback: async () => ({ verified: true }) },
        clock: () => now,
        validateResult,
      });
      const reader = createJobDebugReader({
        jobsDbPath: dbPath,
        diagnosticsRoot: runsDir,
      });
      return {
        root,
        dbPath,
        store,
        job,
        secrets,
        validateResult,
        methods,
        reader,
        getNow: () => now,
        advanceNow: (ms) => {
          now += ms;
        },
        knownSourceIds: [],
        ackedDeliveryIds: new Set(),
        stoppedDeliveryIds: new Set(),
        finalized: false,
      };
    },
    teardown(ctx) {
      ctx.store.close();
      rmSync(ctx.root, { recursive: true, force: true });
    },
    commands: [
      async (ctx, rng) => {
        const reuse =
          ctx.knownSourceIds.length > 0 && rng.next() < 0.25;
        const sourceId = reuse
          ? rng.pick(ctx.knownSourceIds)
          : randomUUID();
        if (!reuse) ctx.knownSourceIds.push(sourceId);
        const stage = rng.pick(JOB_STAGES.slice(1));
        const status = rng.pick(["started", "completed"]);
        try {
          ctx.store.appendProgress({
            jobId: ctx.job.jobId,
            sourceId,
            fact: projectStageFact({
              job: ctx.job,
              sourceId,
              stageInstanceId: randomUUID(),
              normalized: { stage, status },
            }),
          });
          return reuse ? "appendProgress:dup" : "appendProgress:ok";
        } catch {
          return "appendProgress:rejected";
        }
      },
      async (ctx, rng) => {
        const name = rng.pick([
          "audiogram.job.progress",
          "audiogram.job.finished",
        ]);
        const path = rng.pick(["cb-a", "cb-b"]);
        try {
          await ctx.methods.handleEventRequest({
            principal: PRINCIPAL,
            method: "events/subscribe",
            params: {
              name,
              arguments: { job_id: ctx.job.jobId },
              delivery: {
                mode: "webhook",
                url: `https://receiver.example.com/${path}`,
                secret: WEBHOOK_SECRET,
              },
              cursor: null,
            },
          });
          return `subscribe(${name}:${path}):ok`;
        } catch {
          return `subscribe(${name}:${path}):rejected`;
        }
      },
      async (ctx, rng) => {
        const name = rng.pick([
          "audiogram.job.progress",
          "audiogram.job.finished",
        ]);
        const path = rng.pick(["cb-a", "cb-b"]);
        try {
          await ctx.methods.handleEventRequest({
            principal: PRINCIPAL,
            method: "events/unsubscribe",
            params: {
              name,
              arguments: { job_id: ctx.job.jobId },
              delivery: {
                mode: "webhook",
                url: `https://receiver.example.com/${path}`,
              },
            },
          });
          return `unsubscribe(${name}:${path}):ok`;
        } catch {
          return `unsubscribe(${name}:${path}):rejected`;
        }
      },
      async (ctx, rng) => {
        if (ctx.finalized) return "finalize:already";
        const mode = rng.pick(["complete", "failed"]);
        try {
          if (mode === "complete") {
            const rel = "out/treatments/prop-clip.mp4";
            mkdirSync(join(ctx.root, "out", "treatments"), { recursive: true });
            writeFileSync(join(ctx.root, rel), "mp4-bytes");
            const validated = await validateCliResult(
              {
                contractVersion: 1,
                status: "complete",
                videoId: ctx.job.videoId,
                sourceUrl: ctx.job.sourceUrl,
                title: "Property Video",
                artifactPaths: [rel],
                failures: [],
              },
              ctx.root,
            );
            ctx.store.finalizeJob(ctx.job.jobId, validated);
          } else {
            ctx.store.finalizeJob(ctx.job.jobId, {
              status: "failed",
              artifacts: [],
              error: "Render failed",
              failures: [
                { stage: "render", code: "RENDER_FAILED", message: "fail" },
              ],
            });
          }
          ctx.finalized = true;
          return `finalize(${mode}):ok`;
        } catch {
          return `finalize(${mode}):rejected`;
        }
      },
      async (ctx, rng) => {
        const outcome = rng.pick(["ack", "ack", "transient_500", "perm_400"]);
        await dispatcherTick({
          store: ctx.store,
          secrets: ctx.secrets,
          clock: ctx.getNow,
          random: () => 0.5,
          validateResult: ctx.validateResult,
          webhook: {
            sendSignedEvent: async () =>
              outcome === "ack"
                ? { accepted: true, httpStatus: 200 }
                : outcome === "transient_500"
                  ? { accepted: false, httpStatus: 500 }
                  : { accepted: false, httpStatus: 400 },
          },
        });
        return `dispatch(${outcome})`;
      },
      async (ctx, rng) => {
        const delta = rng.pick([10_000, 65_000, 310_000]);
        ctx.advanceNow(delta);
        return `advanceClock(${delta})`;
      },
    ],
    checkInvariants(ctx, trace) {
      if (trace.length > 0) reachedActions.add(trace.at(-1));
      const db = openSqlite(ctx.dbPath, { readOnly: true });
      try {
        // Invariant 1: strictly contiguous sequences 1..N per job
        const events = db
          .prepare(
            "SELECT event_id, sequence, event_name FROM event_outbox WHERE job_id=? ORDER BY sequence ASC",
          )
          .all(ctx.job.jobId);
        for (let i = 0; i < events.length; i++) {
          assert.equal(
            events[i].sequence,
            i + 1,
            `Outbox sequence gap or duplicate at index ${i}: ${events[i].sequence}`,
          );
        }

        // Invariant 2: at most one terminal finish event per job
        const finishEvents = events.filter(
          (e) => e.event_name === "audiogram.job.finished",
        );
        assert.ok(
          finishEvents.length <= 1,
          `Multiple finish events persisted: ${finishEvents.length}`,
        );

        // Invariant 3: acked deliveries never regress across any version;
        // stopped deliveries never regress within the same subscription version
        const deliveries = db
          .prepare(
            `SELECT d.id, d.status, s.version FROM event_deliveries d
             JOIN event_subscriptions s ON s.id=d.subscription_id
             WHERE s.job_id=?`,
          )
          .all(ctx.job.jobId);
        for (const d of deliveries) {
          reachedDeliveryStates.add(d.status);
          if (ctx.ackedDeliveryIds.has(d.id)) {
            assert.equal(
              d.status,
              "acked",
              `Acked delivery ${d.id} regressed to ${d.status}`,
            );
          }
          const versionKey = `${d.id}@v${d.version}`;
          if (ctx.stoppedDeliveryIds.has(versionKey)) {
            assert.ok(
              d.status === "stopped" || d.status === "cancelled",
              `Stopped delivery ${versionKey} regressed to active state ${d.status}`,
            );
          }
          if (d.status === "acked") ctx.ackedDeliveryIds.add(d.id);
          if (d.status === "stopped") ctx.stoppedDeliveryIds.add(versionKey);
        }

        // Invariant 4: job-debug-store notification health agrees with SQLite state
        // Note: reader uses Date.now() for subscription expiry, which is within the 24h TTL window
        // since advanceNow adds at most a few minutes per run.
        const detail = ctx.reader.getJob(ctx.job.jobId);
        const expected = expectedNotificationHealth(
          db,
          ctx.job.jobId,
          Date.now(),
        );
        reachedHealth.add(detail.notification.delivery);
        assert.equal(
          detail.notification.delivery,
          expected,
          `job-debug-store reported ${detail.notification.delivery} but expected ${expected}`,
        );
      } finally {
        db.close();
      }
    },
  });

  assert.equal(result.runs, 80);
  assert.equal(result.totalSteps, 2400);
  assert.ok(reachedDeliveryStates.has("acked"), "Never reached acked delivery");
  assert.ok(reachedDeliveryStates.has("stopped"), "Never reached stopped delivery");
  for (const h of ["not_subscribed", "active", "degraded", "stopped"]) {
    assert.ok(reachedHealth.has(h), `Never observed notification health: ${h}`);
  }
  assert.ok(reachedActions.has("finalize(complete):ok"), "Never finalized complete job");
});
