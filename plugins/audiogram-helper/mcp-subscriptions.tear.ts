import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "../../scripts/sqlite-open.mjs";
import { createJobStore } from "./job-store.mjs";
import { createEventMethods } from "./mcp-events.mjs";
import { createEventSecrets } from "./mcp-event-secrets.mjs";
import { projectStageFact } from "./mcp-event-contract.mjs";
import { dispatcherTick } from "./mcp-event-dispatcher.mjs";

type Act =
  | { op: "subscribe"; secret: "A" | "B"; verifyOk: boolean; mediaOk: boolean }
  | { op: "unsubscribe" }
  | { op: "progress" }
  | { op: "finalize" }
  | { op: "dispatch"; httpStatus: 200 | 500; advanceBackoff: boolean }
  | { op: "prune" };

interface SubRow {
  state: string;
  version: number;
  expired: boolean;
  hasSecret: boolean;
  hasCandidate: boolean;
}

interface DeliveryRow {
  status: string;
  attempts: number;
}

interface Snap {
  jobStatus: string;
  outboxSequences: number[];
  subs: SubRow[];
  deliveries: DeliveryRow[];
}

interface State {
  wasActive: boolean;
  unsubscribedSinceActive: boolean;
  lastUnsubStep: number;
  lastPruneStep: number;
}

interface App {
  root: string;
  dbPath: string;
  store: ReturnType<typeof createJobStore>;
  job: { jobId: string; videoId: string; sourceUrl: string; runId: string; renderKey: string; selection: unknown };
  secrets: ReturnType<typeof createEventSecrets>;
  clock: { now: number };
  seq: number;
  mediaAvailable: boolean;
  finalized: boolean;
  clipRel: string;
}

const PRINCIPAL = { id: "local-owner" };
const SECRET_A = `whsec_${Buffer.alloc(32, 1).toString("base64")}`;
const SECRET_B = `whsec_${Buffer.alloc(32, 2).toString("base64")}`;
const CALLBACK_URL = "https://receiver.example.com/hook";

function deterministicUuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

const mcp = host<App, Act, { ok: boolean; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-mcp-subs-"));
    const dbPath = join(root, "jobs.sqlite");
    const clipRel = "out/treatments/clip.mp4";
    mkdirSync(join(root, "out", "treatments"), { recursive: true });
    writeFileSync(join(root, clipRel), "mp4-bytes");
    const clock = { now: Date.parse("2026-11-01T12:00:00Z") };
    const storeOpts = {
      eventsEnabled: false,
      ownerId: PRINCIPAL.id,
      eventOwnerMode: "private-tunnel",
      now: () => new Date(clock.now).toISOString(),
    };
    const store = createJobStore(dbPath, storeOpts);
    const job = store.createOrGetJob({
      videoId: "tearvid0001",
      sourceUrl: "https://youtu.be/tearvid0001",
      selection: undefined,
      renderKey: undefined,
    }).job;
    const secretOpts = { key: Buffer.alloc(32, 7), keyVersion: "v1" };
    const secrets = createEventSecrets(secretOpts);
    return {
      root,
      dbPath,
      store,
      job,
      secrets,
      clock,
      seq: 1,
      mediaAvailable: true,
      finalized: false,
      clipRel,
    };
  },
  close(app) {
    app.store.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    const methods = createEventMethods({
      store: app.store,
      secrets: app.secrets,
      clock: () => app.clock.now,
      signal: undefined,
      webhook: {
        verifyCallback: async () => {
          // Yield a microtask so concurrent calls actually overlap in the same round.
          await Promise.resolve();
          if (a.op === "subscribe" && !a.verifyOk) {
            throw Object.assign(new Error("Challenge failed"), { reason: "challenge_failed" });
          }
          return { verified: true };
        },
      },
      validateResult: async () => {
        await Promise.resolve();
        if (a.op === "subscribe" && !a.mediaOk) {
          throw new Error("Missing media");
        }
        return true;
      },
    });

    try {
      if (a.op === "subscribe") {
        await methods.handleEventRequest({
          principal: PRINCIPAL,
          method: "events/subscribe",
          params: {
            name: "audiogram.job.finished",
            arguments: { job_id: app.job.jobId },
            delivery: {
              mode: "webhook",
              url: CALLBACK_URL,
              secret: a.secret === "A" ? SECRET_A : SECRET_B,
            },
            cursor: null,
          },
        });
        return { ok: true };
      }
      if (a.op === "unsubscribe") {
        await methods.handleEventRequest({
          principal: PRINCIPAL,
          method: "events/unsubscribe",
          params: {
            name: "audiogram.job.finished",
            arguments: { job_id: app.job.jobId },
            delivery: { mode: "webhook", url: CALLBACK_URL },
          },
        });
        return { ok: true };
      }
      if (a.op === "progress") {
        const sourceId = deterministicUuid(app.seq++);
        const stageInstanceId = deterministicUuid(app.seq++);
        app.store.appendProgress({
          jobId: app.job.jobId,
          sourceId,
          fact: projectStageFact({
            job: app.job,
            sourceId,
            stageInstanceId,
            stageAttempt: undefined,
            normalized: { stage: "render", status: "started" },
          }),
        });
        return { ok: true };
      }
      if (a.op === "finalize") {
        if (!app.finalized) {
          app.store.finalizeJob(app.job.jobId, {
            status: "complete",
            videoId: app.job.videoId,
            sourceUrl: app.job.sourceUrl,
            title: "Tear Video",
            artifacts: [app.clipRel],
            failures: [],
          });
          app.finalized = true;
        }
        return { ok: true };
      }
      if (a.op === "dispatch") {
        if (a.advanceBackoff) app.clock.now += 400_000;
        await dispatcherTick({
          store: app.store,
          secrets: app.secrets,
          clock: () => app.clock.now,
          random: () => 0.5,
          signal: undefined,
          validateResult: async () => true,
          webhook: {
            sendSignedEvent: async () => {
              await Promise.resolve();
              return { accepted: a.httpStatus === 200, httpStatus: a.httpStatus };
            },
          },
        });
        return { ok: true };
      }
      if (a.op === "prune") {
        app.clock.now += 31 * 86_400_000;
        app.store.pruneEventHistory({ now: app.clock.now });
        return { ok: true };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const db = openSqlite(app.dbPath, { readOnly: true });
    try {
      const job = db
        .prepare("SELECT status FROM jobs WHERE job_id=?")
        .get(app.job.jobId) as { status: string };
      const outbox = db
        .prepare("SELECT sequence FROM event_outbox WHERE job_id=? ORDER BY sequence ASC")
        .all(app.job.jobId) as { sequence: number }[];
      const subs = (
        db
          .prepare(
            "SELECT state, version, expires_at, secret_box, candidate_secret_box FROM event_subscriptions WHERE job_id=? ORDER BY id ASC",
          )
          .all(app.job.jobId) as {
          state: string;
          version: number;
          expires_at: number;
          secret_box: string | null;
          candidate_secret_box: string | null;
        }[]
      ).map((r) => ({
        state: r.state,
        version: r.version,
        expired: r.expires_at <= app.clock.now,
        hasSecret: Boolean(r.secret_box),
        hasCandidate: Boolean(r.candidate_secret_box),
      }));
      const deliveries = db
        .prepare(
          `SELECT d.status, d.attempts FROM event_deliveries d
           JOIN event_subscriptions s ON s.id = d.subscription_id
           WHERE s.job_id=? ORDER BY d.sequence ASC, d.id ASC`,
        )
        .all(app.job.jobId) as unknown as DeliveryRow[];
      return {
        jobStatus: job.status,
        outboxSequences: outbox.map((r) => r.sequence),
        subs,
        deliveries,
      };
    } finally {
      db.close();
    }
  },
});

export default test<Act, State, { mcp: typeof mcp }>({
  id: "mcp-subscriptions",
  maxSteps: 22,
  concurrency: 2,
  hosts: { mcp },
  state: () => ({
    wasActive: false,
    unsubscribedSinceActive: false,
    lastUnsubStep: -1,
    lastPruneStep: -1,
  }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.mcp;
    const hasPending = s.deliveries.some((d) => d.status === "pending");
    const hasStopped = s.deliveries.some((d) => d.status === "stopped");
    return [
      choice<Act>({ op: "subscribe", secret: "A", verifyOk: true, mediaOk: true }, hasStopped ? 4 : 2),
      choice<Act>({ op: "subscribe", secret: "B", verifyOk: true, mediaOk: true }, 1),
      choice<Act>({ op: "subscribe", secret: "B", verifyOk: false, mediaOk: true }, 1),
      choice<Act>({ op: "subscribe", secret: "A", verifyOk: true, mediaOk: false }, 1),
      choice<Act>({ op: "unsubscribe" }, hasStopped ? 5 : 1),
      choice<Act>({ op: "progress" }, s.outboxSequences.length === 0 ? 4 : 1),
      choice<Act>({ op: "finalize" }, 1),
      choice<Act>({ op: "dispatch", httpStatus: 200, advanceBackoff: true }, 1),
      choice<Act>({ op: "dispatch", httpStatus: 500, advanceBackoff: true }, hasPending ? 8 : 1),
      choice<Act>({ op: "prune" }, 1),
    ];
  },
  act(w, a) {
    if (a.op === "unsubscribe") {
      w.state.unsubscribedSinceActive = true;
      w.state.lastUnsubStep = w.step;
    }
    if (a.op === "prune") {
      w.state.wasActive = false;
      w.state.lastPruneStep = w.step;
    }
    w.hosts.mcp.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as { ok?: boolean } | null;
    if (
      sent.action.op === "subscribe" &&
      r?.ok &&
      w.state.lastUnsubStep !== w.step &&
      w.state.lastPruneStep !== w.step
    ) {
      w.state.wasActive = true;
      w.state.unsubscribedSinceActive = false;
    }
  },
  check(w) {
    const snap = w.snapshots.mcp;

    // 1. Outbox sequences stay strictly 1..N (unless pruned empty)
    if (snap.outboxSequences.length > 0) {
      for (let i = 0; i < snap.outboxSequences.length; i++) {
        expect(snap.outboxSequences[i], "outbox-contiguous").toEqual(i + 1);
      }
    }

    // 2. At rest (quiet), no subscription should stay stuck in 'verifying' or retain candidate_secret_box
    for (const sub of snap.subs) {
      assert(
        sub.state !== "verifying",
        "no-stuck-verifying",
        `Subscription left stuck in verifying at rest (version=${sub.version}, hasCandidate=${sub.hasCandidate})`,
      );
      assert(
        !sub.hasCandidate,
        "no-leaked-candidate-secret",
        `Subscription retained candidate_secret_box in state=${sub.state}`,
      );
      if (sub.state === "cancelled" || sub.state === "rejected") {
        assert(
          !sub.hasSecret,
          "inactive-no-secret",
          `Subscription retained secret_box in state=${sub.state}`,
        );
      }
    }

    // 3. A failed re-subscribe / rotation must not destroy an already-active subscription without unsubscribe
    const isActiveNow = snap.subs.some((s) => s.state === "active" && !s.expired);
    if (w.state.wasActive && !w.state.unsubscribedSinceActive) {
      assert(
        isActiveNow,
        "failed-rotation-preserves-active",
        `Previously active subscription was destroyed without unsubscribe (states=${JSON.stringify(snap.subs.map((s) => ({ state: s.state, expired: s.expired })))})`,
      );
    }

    // 4. Every pending delivery must still have retry budget (< 8 attempts), otherwise claimDueDeliveries
    // can never pick it up and all subsequent deliveries on that subscription are permanently head-of-line blocked.
    for (const d of snap.deliveries) {
      if (d.status === "pending") {
        assert(
          d.attempts < 8,
          "pending-delivery-claimable",
          `Delivery in status='pending' has attempts=${d.attempts} (>= 8) and can never be claimed`,
        );
      }
    }
  },
});
