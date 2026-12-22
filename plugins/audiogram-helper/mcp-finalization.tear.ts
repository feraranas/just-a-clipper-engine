import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJobStore } from "./job-store.mjs";
import { persistFinalResult, recoverPendingFinalizations } from "./mcp-finalization.mjs";

type Act =
  | { op: "persistComplete"; capture: "complete" | "unknown" }
  | { op: "persistFailure" }
  | { op: "setResultComplete" }
  | { op: "recover"; mediaOk: boolean }
  | { op: "setDbDown"; down: boolean };

interface Snap {
  jobStatus: string;
  finalized: boolean;
  hasSidecar: boolean;
  sidecarStatus: string | null;
  tmpFileCount: number;
  dbDown: boolean;
  outboxCount: number;
}

interface State {
  firstFinalStatus: string | null;
  lastRecoverPendingWhenDbUp: number;
  needsRecoveryCleanup: boolean;
  wasFinalizedBeforeStep: boolean;
  lastPersistPendingOnFinalized: boolean;
}

interface App {
  root: string;
  dbPath: string;
  recoveryRoot: string;
  clipRel: string;
  store: ReturnType<typeof createJobStore>;
  job: { jobId: string; videoId: string; sourceUrl: string };
  dbDown: boolean;
  clock: { tick: number };
}

const PRINCIPAL_ID = "local-owner";

const fin = host<App, Act, { ok: boolean; finalized?: boolean; health?: string; pending?: number; recovered?: number; rejected?: number; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-mcp-fin-"));
    const dbPath = join(root, "jobs.sqlite");
    const recoveryRoot = join(root, "recovery");
    const clipRel = "out/treatments/clip.mp4";
    mkdirSync(join(root, "out", "treatments"), { recursive: true });
    writeFileSync(join(root, clipRel), "mp4-bytes");
    const clock = { tick: 0 };
    const storeOpts = {
      ownerId: PRINCIPAL_ID,
      eventOwnerMode: "private-tunnel",
      eventsEnabled: true,
      now: () => new Date(Date.parse("2026-11-01T12:00:00Z") + clock.tick * 1000).toISOString(),
    };
    const store = createJobStore(dbPath, storeOpts);
    const job = store.createOrGetJob({
      videoId: "finvid00001",
      sourceUrl: "https://youtu.be/finvid00001",
      selection: undefined,
      renderKey: undefined,
    }).job;
    store.markRunning(job.jobId, 4242);
    return {
      root,
      dbPath,
      recoveryRoot,
      clipRel,
      store,
      job,
      dbDown: false,
      clock,
    };
  },
  close(app) {
    app.store.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    const wrappedStore = {
      getJob: (jobId: string) => app.store.getJob(jobId),
      finalizeJob: (jobId: string, result: unknown, opts?: unknown) => {
        if (app.dbDown) {
          throw new Error("SQLITE_BUSY: database is locked");
        }
        return app.store.finalizeJob(jobId, result, opts as never);
      },
    };
    const nextIso = () =>
      new Date(Date.parse("2026-11-01T12:00:00Z") + ++app.clock.tick * 1000).toISOString();

    try {
      if (a.op === "setDbDown") {
        app.dbDown = a.down;
        return { ok: true };
      }
      if (a.op === "setResultComplete") {
        if (app.dbDown) throw new Error("SQLITE_BUSY: database is locked");
        app.store.setResult(app.job.jobId, {
          status: "complete",
          title: "Tear Video",
          artifacts: [app.clipRel],
          failures: [],
        });
        return { ok: true, finalized: true };
      }
      if (a.op === "persistComplete") {
        const res = await persistFinalResult({
          store: wrappedStore,
          jobId: app.job.jobId,
          recoveryRoot: app.recoveryRoot,
          capture: a.capture,
          clock: nextIso,
          sleep: async () => {
            await Promise.resolve();
          },
          onHealth: undefined,
          result: {
            status: "complete",
            title: "Tear Video",
            artifacts: [app.clipRel],
            failures: [],
          },
        });
        return { ok: true, finalized: res.finalized, health: res.health };
      }
      if (a.op === "persistFailure") {
        const res = await persistFinalResult({
          store: wrappedStore,
          jobId: app.job.jobId,
          recoveryRoot: app.recoveryRoot,
          capture: "unknown",
          clock: nextIso,
          sleep: async () => {
            await Promise.resolve();
          },
          onHealth: undefined,
          result: {
            status: "failed",
            title: null,
            artifacts: [],
            failures: [
              {
                stage: "worker",
                code: "WORKER_PROCESS_FAILED",
                message: "Worker stopped before recording a terminal result.",
              },
            ],
            error: "Worker stopped before recording a terminal result.",
          },
        });
        return { ok: true, finalized: res.finalized, health: res.health };
      }
      if (a.op === "recover") {
        const summary = await recoverPendingFinalizations({
          store: wrappedStore,
          recoveryRoot: app.recoveryRoot,
          jobId: app.job.jobId,
          validateResult: async (result: unknown) => {
            await Promise.resolve();
            if (!a.mediaOk) throw new Error("Artifact missing");
            return result;
          },
        });
        return {
          ok: true,
          recovered: summary.recovered,
          pending: summary.pending,
          rejected: summary.rejected,
        };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const job = app.store.getJob(app.job.jobId);
    const jobDir = join(app.recoveryRoot, app.job.jobId);
    const sidecarPath = join(jobDir, "finalization-result.json");
    const hasSidecar = existsSync(sidecarPath);
    let sidecarStatus: string | null = null;
    if (hasSidecar) {
      try {
        const parsed = JSON.parse(readFileSync(sidecarPath, "utf8")) as {
          result?: { status?: string };
        };
        sidecarStatus = parsed.result?.status ?? null;
      } catch {
        sidecarStatus = "corrupt";
      }
    }
    let tmpFileCount = 0;
    if (existsSync(jobDir)) {
      tmpFileCount = readdirSync(jobDir).filter((f) => f.endsWith(".tmp")).length;
    }
    const query = { jobId: app.job.jobId, limit: 100 };
    const events = app.store.listJobEvents(query);
    return {
      jobStatus: job.status,
      finalized: Boolean(job.finalizedAt),
      hasSidecar,
      sidecarStatus,
      tmpFileCount,
      dbDown: app.dbDown,
      outboxCount: events.length,
    };
  },
});

export default test<Act, State, { fin: typeof fin }>({
  id: "mcp-finalization",
  maxSteps: 12,
  concurrency: 2,
  hosts: { fin },
  state: () => ({
    firstFinalStatus: null,
    lastRecoverPendingWhenDbUp: 0,
    needsRecoveryCleanup: false,
    wasFinalizedBeforeStep: false,
    lastPersistPendingOnFinalized: false,
  }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.fin;
    return [
      choice<Act>({ op: "persistComplete", capture: "complete" }, 2),
      choice<Act>({ op: "persistComplete", capture: "unknown" }, 2),
      choice<Act>({ op: "persistFailure" }, 3),
      choice<Act>({ op: "setResultComplete" }, 2),
      choice<Act>({ op: "recover", mediaOk: true }, s.hasSidecar ? 4 : 1),
      choice<Act>({ op: "recover", mediaOk: false }, 1),
      choice<Act>({ op: "setDbDown", down: true }, s.dbDown ? 1 : 2),
      choice<Act>({ op: "setDbDown", down: false }, s.dbDown ? 4 : 1),
    ];
  },
  act(w, a) {
    w.state.wasFinalizedBeforeStep = w.snapshots.fin.finalized;
    if (a.op === "recover") {
      w.state.lastRecoverPendingWhenDbUp = 0;
      if (a.mediaOk) w.state.needsRecoveryCleanup = false;
    }
    if (a.op === "setResultComplete" && w.snapshots.fin.hasSidecar) {
      w.state.needsRecoveryCleanup = true;
    }
    if (a.op === "persistComplete" || a.op === "persistFailure") {
      w.state.lastPersistPendingOnFinalized = false;
      if (!w.snapshots.fin.hasSidecar) w.state.needsRecoveryCleanup = false;
    }
    w.hosts.fin.send(a);
  },
  reply(w, sent, reply) {
    const s = w.snapshots.fin;
    if (s.finalized && w.state.firstFinalStatus === null) {
      w.state.firstFinalStatus = s.jobStatus;
    }
    const r = reply as { ok?: boolean; pending?: number; health?: string } | null;
    if (sent.action.op === "recover" && sent.action.mediaOk && !s.dbDown && r?.ok && r.pending) {
      w.state.lastRecoverPendingWhenDbUp = r.pending;
    }
    if (
      (sent.action.op === "persistComplete" || sent.action.op === "persistFailure") &&
      w.state.wasFinalizedBeforeStep &&
      !s.dbDown &&
      r?.ok &&
      r.health === "pending" &&
      !w.state.needsRecoveryCleanup
    ) {
      w.state.lastPersistPendingOnFinalized = true;
    }
  },
  check(w) {
    const s = w.snapshots.fin;

    // 1. No temporary files leaked at rest
    assert(s.tmpFileCount === 0, "no-leaked-tmp-files", `Leaked ${s.tmpFileCount} tmp files`);

    // 2. Finalized status is immutable once set
    if (w.state.firstFinalStatus !== null) {
      assert(
        s.jobStatus === w.state.firstFinalStatus,
        "finalized-status-immutable",
        `Job status changed from ${w.state.firstFinalStatus} to ${s.jobStatus}`,
      );
    }

    // 3. Finalized job has exactly 1 finish event in outbox
    if (s.finalized) {
      assert(
        s.outboxCount === 1,
        "single-finish-event",
        `Expected 1 outbox event for finalized job, got ${s.outboxCount}`,
      );
    }

    // 4. Once a job is finalized in SQLite, persistFinalResult / recoverPendingFinalizations must
    // not leave an orphan recovery sidecar on disk or falsely report health='pending'.
    assert(
      !w.state.lastPersistPendingOnFinalized,
      "finalized-persist-not-pending",
      `persistFinalResult returned health='pending' on already-finalized job (status=${s.jobStatus})`,
    );
    if (s.finalized && !s.dbDown && !w.state.needsRecoveryCleanup) {
      assert(
        !s.hasSidecar,
        "finalized-no-orphan-sidecar",
        `Finalized job (status=${s.jobStatus}) left orphan recovery sidecar on disk (sidecarStatus=${s.sidecarStatus})`,
      );
    }

    // 5. Recovery with healthy DB and valid media must not stall in pending
    assert(
      w.state.lastRecoverPendingWhenDbUp === 0,
      "recover-no-permanent-pending",
      `recoverPendingFinalizations reported pending=${w.state.lastRecoverPendingWhenDbUp} even though DB is healthy`,
    );
  },
});
