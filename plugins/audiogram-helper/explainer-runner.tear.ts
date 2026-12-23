import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExplainerRunner } from "./explainer-runner.mjs";

type ChildMode = "complete" | "failExit1" | "spawnError" | "renderQueueFailed";

type Act =
  | { op: "startDraft" }
  | { op: "approveScript"; exact: boolean }
  | { op: "startNarrate" }
  | { op: "startRender" }
  | { op: "finishOldestChild"; mode: ChildMode }
  | { op: "pollLatest"; wrongReview: boolean };

interface FakeChild extends EventEmitter {
  stdout: EventEmitter;
  stderr: EventEmitter;
  pid: number;
  action: string;
  revision: number;
  operationId: string | null;
  settled: boolean;
}

interface Snap {
  revision: number;
  scriptHash: string | null;
  scriptApproval: string | null;
  activeChildren: number;
  maxConcurrentSameRevisionLaunches: number;
  unapprovedNarrationLaunched: boolean;
  crossReviewPollAllowed: boolean;
  renderQueueFailReportedComplete: boolean;
  lastPolledState: string | null;
}

interface State {
  _unused: number;
}

interface App {
  root: string;
  revision: number;
  pending: string | null;
  scriptHash: string | null;
  scriptApproval: string | null;
  children: FakeChild[];
  launchedPerRevision: Map<number, number>;
  maxConcurrentSameRevisionLaunches: number;
  unapprovedNarrationLaunched: boolean;
  crossReviewPollAllowed: boolean;
  renderQueueFailReportedComplete: boolean;
  lastOperationId: string | null;
  lastRenderQueueFailOpId: string | null;
  lastPolledState: string | null;
  runner: ReturnType<typeof createExplainerRunner>;
}

const REVIEW_ID = "review-tear-1";

const exp = host<App, Act, { ok: boolean; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-explainer-runner-"));
    const app: App = {
      root,
      revision: 1,
      pending: null,
      scriptHash: null,
      scriptApproval: null,
      children: [],
      launchedPerRevision: new Map(),
      maxConcurrentSameRevisionLaunches: 0,
      unapprovedNarrationLaunched: false,
      crossReviewPollAllowed: false,
      renderQueueFailReportedComplete: false,
      lastOperationId: null,
      lastRenderQueueFailOpId: null,
      lastPolledState: null,
      runner: null as unknown as ReturnType<typeof createExplainerRunner>,
    };

    app.runner = createExplainerRunner({
      projectRoot: root,
      environment: { AUDIOGRAM_DATA_ROOT: root },
      launch: (_cmd: string, args: string[]) => {
        const reqPath = args[2] ?? "";
        const child = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          pid: 1000 + app.children.length,
          action: "unknown",
          revision: app.revision,
          operationId: reqPath.split("/").pop()?.replace(/\.json$/, "") ?? null,
          settled: false,
        }) as FakeChild;
        app.children.push(child);
        const activeAtRev = app.children.filter((c) => !c.settled && c.revision === app.revision).length;
        if (activeAtRev > app.maxConcurrentSameRevisionLaunches) {
          app.maxConcurrentSameRevisionLaunches = activeAtRev;
        }
        return child as unknown as ReturnType<typeof import("node:child_process").spawn>;
      },
      requestRunner: async (args: { action: string; reviewId: string; hash?: string }) => {
        await Promise.resolve();
        if (args.action === "approve_script") {
          app.scriptApproval = args.hash ?? null;
          app.revision++;
        }
        return {
          reviewId: args.reviewId,
          revision: app.revision,
          pending: app.pending,
          state: app.scriptHash ? "script_ready" : "researched",
          script: app.scriptHash ? { hash: app.scriptHash } : undefined,
          scriptApproval: app.scriptApproval,
        };
      },
    });
    return app;
  },
  close(app) {
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "startDraft") {
        const res = await app.runner.run({
          reviewId: REVIEW_ID,
          action: "draft",
          revision: app.revision,
        });
        if (res.operationId) {
          app.lastOperationId = res.operationId;
          const child = app.children.find((c) => c.operationId === res.operationId);
          if (child) child.action = "draft";
        }
        return { ok: true };
      }

      if (a.op === "approveScript") {
        const hash = a.exact ? (app.scriptHash ?? "none") : "stale-hash";
        await app.runner.run({
          reviewId: REVIEW_ID,
          action: "approve_script",
          revision: app.revision,
          hash,
        });
        return { ok: true };
      }

      if (a.op === "startNarrate") {
        const approved = Boolean(app.scriptHash && app.scriptApproval === app.scriptHash);
        const beforeCount = app.children.length;
        const res = await app.runner.run({
          reviewId: REVIEW_ID,
          action: "narrate",
          revision: app.revision,
        });
        if (!approved && app.children.length > beforeCount) {
          app.unapprovedNarrationLaunched = true;
        }
        if (res.operationId) {
          app.lastOperationId = res.operationId;
          const child = app.children.find((c) => c.operationId === res.operationId);
          if (child) child.action = "narrate";
        }
        return { ok: true };
      }

      if (a.op === "startRender") {
        const res = await app.runner.run({
          reviewId: REVIEW_ID,
          action: "render",
          revision: app.revision,
        });
        if (res.operationId) {
          app.lastOperationId = res.operationId;
          const child = app.children.find((c) => c.operationId === res.operationId);
          if (child) child.action = "render";
        }
        return { ok: true };
      }

      if (a.op === "finishOldestChild") {
        const child = app.children.find((c) => !c.settled);
        if (!child) return { ok: false, error: "no-active-child" };
        child.settled = true;
        if (a.mode === "spawnError") {
          child.emit("error", new Error("ENOENT"));
        } else if (a.mode === "failExit1") {
          child.stderr.emit("data", Buffer.from("worker boom"));
          child.emit("close", 1);
        } else if (a.mode === "renderQueueFailed" && child.action === "render") {
          app.revision++;
          app.lastRenderQueueFailOpId = child.operationId;
          child.stdout.emit(
            "data",
            Buffer.from(JSON.stringify({ publishingQueue: { state: "registration_failed" } })),
          );
          child.emit("close", 0);
        } else {
          if (child.action === "draft") {
            app.scriptHash = `script-v${app.revision + 1}`;
          }
          app.revision++;
          if (child.action === "render") {
            child.stdout.emit("data", Buffer.from(JSON.stringify({ publishingQueue: { state: "queued" } })));
          }
          child.emit("close", 0);
        }
        // Wait briefly for the async outcome file rename to settle
        await new Promise((r) => setTimeout(r, 15));
        return { ok: true };
      }

      if (a.op === "pollLatest") {
        const opId = app.lastRenderQueueFailOpId ?? app.lastOperationId;
        if (!opId) return { ok: false, error: "no-op" };
        const targetReview = a.wrongReview ? "review-other" : REVIEW_ID;
        const res = await app.runner.run({
          reviewId: targetReview,
          action: "get",
          operationId: opId,
        });
        if (a.wrongReview) {
          app.crossReviewPollAllowed = true;
        }
        app.lastPolledState = res.operation?.state ?? null;
        if (opId === app.lastRenderQueueFailOpId && res.operation?.state === "complete") {
          app.renderQueueFailReportedComplete = true;
        }
        return { ok: true };
      }

      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    return {
      revision: app.revision,
      scriptHash: app.scriptHash,
      scriptApproval: app.scriptApproval,
      activeChildren: app.children.filter((c) => !c.settled).length,
      maxConcurrentSameRevisionLaunches: app.maxConcurrentSameRevisionLaunches,
      unapprovedNarrationLaunched: app.unapprovedNarrationLaunched,
      crossReviewPollAllowed: app.crossReviewPollAllowed,
      renderQueueFailReportedComplete: app.renderQueueFailReportedComplete,
      lastPolledState: app.lastPolledState,
    };
  },
});

export default test<Act, State, { exp: typeof exp }>({
  id: "explainer-runner",
  maxSteps: 12,
  concurrency: 2,
  hosts: { exp },
  state: () => ({ _unused: 0 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.exp;
    return [
      choice<Act>({ op: "startDraft" }, 4),
      choice<Act>({ op: "approveScript", exact: true }, s.scriptHash ? 3 : 1),
      choice<Act>({ op: "approveScript", exact: false }),
      choice<Act>({ op: "startNarrate" }, 3),
      choice<Act>({ op: "startRender" }, 2),
      choice<Act>({ op: "finishOldestChild", mode: "complete" }, s.activeChildren > 0 ? 4 : 1),
      choice<Act>({ op: "finishOldestChild", mode: "failExit1" }, s.activeChildren > 0 ? 2 : 1),
      choice<Act>({ op: "finishOldestChild", mode: "spawnError" }, s.activeChildren > 0 ? 2 : 1),
      choice<Act>({ op: "finishOldestChild", mode: "renderQueueFailed" }, s.activeChildren > 0 ? 3 : 1),
      choice<Act>({ op: "pollLatest", wrongReview: false }, 2),
      choice<Act>({ op: "pollLatest", wrongReview: true }),
    ];
  },
  act(w, a) {
    w.hosts.exp.send(a);
  },
  check(w) {
    const s = w.snapshots.exp;

    // 1. Narration must never launch without exact script approval
    assert(
      !s.unapprovedNarrationLaunched,
      "no-unapproved-narration-launched",
      "Narrate worker launched without matching scriptApproval === script.hash",
    );

    // 2. Operation polling is strictly scoped to its owning reviewId
    assert(
      !s.crossReviewPollAllowed,
      "operation-review-isolation",
      "Polled operationId succeeded for a different reviewId",
    );

    // 3. Render queue registration failure must never be reported as complete
    assert(
      !s.renderQueueFailReportedComplete,
      "render-queue-failure-not-complete",
      "Render with publishingQueue.state=registration_failed reported operation.state=complete",
    );

    // 4. Never launch two concurrent background workers for the same (reviewId, revision)
    assert(
      s.maxConcurrentSameRevisionLaunches <= 1,
      "single-active-worker-per-revision",
      `Launched ${s.maxConcurrentSameRevisionLaunches} concurrent workers for the same review/revision`,
    );
  },
});
