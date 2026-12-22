import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJobStore } from "./job-store.mjs";
import { createLocalRunner } from "./local-runner.mjs";
import { persistFinalResult } from "./mcp-finalization.mjs";
import { validateCliResult } from "./result-validation.mjs";

type Act =
  | { op: "start"; video: "v1" | "v2"; template: "classic" | "v2" }
  | { op: "getStatus" }
  | { op: "retry" }
  | { op: "workerFinish"; status: "complete" | "failed" }
  | { op: "workerDie" };

interface JobSnap {
  videoId: string;
  status: string;
  finalized: boolean;
  hasPid: boolean;
  isRetry: boolean;
}

interface Snap {
  jobs: JobSnap[];
  activeJobsPerVideo: Record<string, number>;
  spawnCount: number;
  sidecarCount: number;
}

interface State {
  firstTerminalByIndex: Record<number, string>;
}

interface App {
  root: string;
  projectRoot: string;
  diagnosticsRoot: string;
  dbPath: string;
  clipRel: string;
  store: ReturnType<typeof createJobStore>;
  runner: ReturnType<typeof createLocalRunner>;
  jobIds: string[];
  alivePids: Set<number>;
  nextPid: number;
  spawnCount: number;
  clockTick: number;
}

const PRINCIPAL = { id: "local-owner" };

const runnerHost = host<App, Act, { ok: boolean; status?: string; code?: string; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-local-runner-"));
    const projectRoot = join(root, "repo");
    const diagnosticsRoot = join(root, "runs");
    const dbPath = join(root, "jobs.sqlite");
    const clipRel = "out/treatments/clip.mp4";
    mkdirSync(join(projectRoot, "out", "treatments"), { recursive: true });
    mkdirSync(diagnosticsRoot, { recursive: true });
    writeFileSync(join(projectRoot, clipRel), "mp4-fixture-bytes");
    const clock = { tick: 0 };
    const storeOpts = {
      eventsEnabled: true,
      ownerId: PRINCIPAL.id,
      eventOwnerMode: "private-tunnel",
      now: () => new Date(Date.parse("2026-11-01T12:00:00Z") + clock.tick * 1000).toISOString(),
    };
    const store = createJobStore(dbPath, storeOpts);
    const alivePids = new Set<number>();
    const state = { nextPid: 10000, spawnCount: 0 };
    const runner = createLocalRunner({
      jobStore: store,
      projectRoot,
      workerPath: join(projectRoot, "fake-worker.mjs"),
      diagnosticsRoot,
      eventsEnabled: true,
      jobStorePath: dbPath,
      environment: { AUDIOGRAM_DATA_ROOT: join(root, "data") },
      isProcessAlive: (pid: number) => alivePids.has(pid),
      spawnProcess: () => {
        const pid = ++state.nextPid;
        state.spawnCount++;
        alivePids.add(pid);
        return {
          pid,
          on: () => {},
          unref: () => {},
        };
      },
    });
    return {
      root,
      projectRoot,
      diagnosticsRoot,
      dbPath,
      clipRel,
      store,
      runner,
      jobIds: [],
      alivePids,
      get nextPid() {
        return state.nextPid;
      },
      set nextPid(v: number) {
        state.nextPid = v;
      },
      get spawnCount() {
        return state.spawnCount;
      },
      set spawnCount(v: number) {
        state.spawnCount = v;
      },
      clockTick: 0,
    };
  },
  close(app) {
    app.store.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    const latestJobId = app.jobIds.at(-1);
    try {
      if (a.op === "start") {
        const videoId = a.video === "v1" ? "vid00000001" : "vid00000002";
        const res = await app.runner.start({
          url: `https://youtu.be/${videoId}`,
          videoId,
          templateSelection:
            a.template === "classic"
              ? undefined
              : { templateId: "audiogram-basic", templateVersion: "1", variationId: "classic" },
          principal: PRINCIPAL,
        });
        if (res?.jobId && !app.jobIds.includes(res.jobId)) {
          app.jobIds.push(res.jobId);
        }
        return { ok: true, status: res?.status };
      }
      if (a.op === "getStatus") {
        if (!latestJobId) return { ok: false, error: "no-job" };
        const res = await app.runner.getStatus(latestJobId, { principal: PRINCIPAL });
        return { ok: true, status: res?.status };
      }
      if (a.op === "retry") {
        if (!latestJobId) return { ok: false, error: "no-job" };
        const res = await app.runner.retry({ jobId: latestJobId, principal: PRINCIPAL });
        if (res?.jobId && !app.jobIds.includes(res.jobId)) {
          app.jobIds.push(res.jobId);
        }
        return { ok: true, status: res?.status };
      }
      if (a.op === "workerDie") {
        if (!latestJobId) return { ok: false, error: "no-job" };
        const job = app.store.getJob(latestJobId);
        if (job?.pid) app.alivePids.delete(job.pid);
        return { ok: true };
      }
      if (a.op === "workerFinish") {
        if (!latestJobId) return { ok: false, error: "no-job" };
        const job = app.store.getJob(latestJobId);
        if (!job) return { ok: false, error: "missing-job" };
        const result =
          a.status === "complete"
            ? await validateCliResult(
                {
                  contractVersion: 1,
                  status: "complete",
                  source: { title: "Fixture" },
                  artifactPaths: [app.clipRel],
                  failures: [],
                },
                app.projectRoot,
                { recordArtifactHashes: true },
              )
            : {
                status: "failed",
                title: null,
                artifacts: [],
                failures: [{ stage: "render", code: "RENDER_FAILED", message: "Render failed." }],
                error: "Render failed.",
              };
        const out = await persistFinalResult({
          store: app.store,
          jobId: latestJobId,
          result,
          capture: "complete",
          recoveryRoot: app.diagnosticsRoot,
          clock: () =>
            new Date(Date.parse("2026-11-01T12:00:00Z") + ++app.clockTick * 1000).toISOString(),
          sleep: async () => {
            await Promise.resolve();
          },
          onHealth: undefined,
        });
        if (job.pid) app.alivePids.delete(job.pid);
        return { ok: true, status: out.finalized ? a.status : out.health };
      }
      return { ok: true };
    } catch (error) {
      const err = error as { message?: string; code?: string };
      return { ok: false, code: err?.code, error: err?.message ?? String(error) };
    }
  },
  observe(app) {
    const jobs: JobSnap[] = [];
    const activeJobsPerVideo: Record<string, number> = {};
    let sidecarCount = 0;
    for (const id of app.jobIds) {
      const j = app.store.getJob(id);
      if (!j) continue;
      jobs.push({
        videoId: j.videoId,
        status: j.status,
        finalized: Boolean(j.finalizedAt),
        hasPid: Boolean(j.pid),
        isRetry: Boolean(j.retryOfJobId),
      });
      if (j.status === "queued" || j.status === "running") {
        activeJobsPerVideo[j.videoId] = (activeJobsPerVideo[j.videoId] ?? 0) + 1;
      }
      if (existsSync(join(app.diagnosticsRoot, id, "finalization-result.json"))) {
        sidecarCount++;
      }
    }
    return {
      jobs,
      activeJobsPerVideo,
      spawnCount: app.spawnCount,
      sidecarCount,
    };
  },
});

export default test<Act, State, { runner: typeof runnerHost }>({
  id: "local-runner",
  maxSteps: 14,
  concurrency: 2,
  hosts: { runner: runnerHost },
  state: () => ({ firstTerminalByIndex: {} }),
  choices(w): Choice<Act>[] {
    const hasJobs = w.snapshots.runner.jobs.length > 0;
    return [
      choice<Act>({ op: "start", video: "v1", template: "classic" }, hasJobs ? 2 : 5),
      choice<Act>({ op: "start", video: "v2", template: "classic" }, 2),
      choice<Act>({ op: "getStatus" }, hasJobs ? 4 : 1),
      choice<Act>({ op: "retry" }, hasJobs ? 3 : 1),
      choice<Act>({ op: "workerFinish", status: "complete" }, hasJobs ? 3 : 1),
      choice<Act>({ op: "workerFinish", status: "failed" }, hasJobs ? 3 : 1),
      choice<Act>({ op: "workerDie" }, hasJobs ? 3 : 1),
    ];
  },
  act(w, a) {
    w.hosts.runner.send(a);
  },
  reply(w) {
    const jobs = w.snapshots.runner.jobs;
    for (let i = 0; i < jobs.length; i++) {
      if (jobs[i].finalized && !(i in w.state.firstTerminalByIndex)) {
        w.state.firstTerminalByIndex[i] = jobs[i].status;
      }
    }
  },
  check(w) {
    const s = w.snapshots.runner;

    // 1. At most one active job per video at any time
    for (const [videoId, count] of Object.entries(s.activeJobsPerVideo)) {
      assert(count <= 1, "one-active-job-per-video", `Video ${videoId} has ${count} active jobs`);
    }

    // 2. Finalized jobs never change terminal status
    for (let i = 0; i < s.jobs.length; i++) {
      const prior = w.state.firstTerminalByIndex[i];
      if (prior !== undefined) {
        assert(
          s.jobs[i].status === prior,
          "terminal-status-immutable",
          `Job #${i} status changed from ${prior} to ${s.jobs[i].status}`,
        );
      }
    }

    // 3. No orphan recovery sidecar left at rest when DB is healthy
    assert(s.sidecarCount === 0, "no-orphan-sidecar", `Left ${s.sidecarCount} orphan sidecars`);

    // 4. Every created job spawns at most one worker process
    assert(
      s.spawnCount <= s.jobs.length,
      "at-most-one-spawn-per-job",
      `Spawned ${s.spawnCount} workers for ${s.jobs.length} jobs`,
    );
  },
});
