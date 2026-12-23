import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Canonical } from "../../scripts/canonical-json.mjs";
import { createCandidateReviewStore } from "../../scripts/candidate-review.mjs";
import { reviewDatabase } from "../../scripts/candidate-review-run.mjs";
import { createCandidateReviewRunner } from "./candidate-review-runner.mjs";

type ReqId = "req-1" | "req-2";
type VideoId = "dQw4w9WgXcQ" | "9bZkp7q19f0";
type WorkerOutcome = "ready" | "exitWhileQueued" | "exitAfterTranscript" | "spawnError";

type Act =
  | { op: "prepare"; requestId: ReqId; videoId: VideoId; syncThrow?: boolean }
  | { op: "retry"; reviewId: ReqId; requestId: ReqId }
  | { op: "finishOldestWorker"; outcome: WorkerOutcome }
  | { op: "select"; reviewId: ReqId };

interface FakeWorker extends EventEmitter {
  requestId: ReqId;
  settled: boolean;
}

interface Snap {
  records: Record<ReqId, { state: string; videoId: string; retryOf: string | null; step: string | null } | null>;
  activeWorkers: number;
  launchesByReq: Record<ReqId, number>;
  sourceMismatchAllowed: boolean;
  readyClobbered: boolean;
  retryMismatchAllowed: boolean;
  strandedOnSyncThrow: boolean;
}

interface State {
  _unused: number;
}

interface App {
  root: string;
  env: Record<string, string>;
  runner: ReturnType<typeof createCandidateReviewRunner>;
  workers: FakeWorker[];
  launchesByReq: Record<ReqId, number>;
  firstVideoByReq: Partial<Record<ReqId, VideoId>>;
  readyReqs: Set<ReqId>;
  failNextLaunchSync: boolean;
  syncThrowReqs: Set<ReqId>;
  sourceMismatchAllowed: boolean;
  readyClobbered: boolean;
  retryMismatchAllowed: boolean;
}

const urlFor = (id: VideoId) => `https://www.youtube.com/watch?v=${id}`;

const crr = host<App, Act, { ok: boolean; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-candidate-runner-"));
    const env: Record<string, string> = {
      AUDIOGRAM_DATA_ROOT: root,
      AUDIOGRAM_LLM_PROVIDER: "chatgpt-oauth",
      TYPESAFE_JEV_ENDPOINT: "https://example.com",
      TYPESAFE_JEV_API_KEY: "fixture",
      PATH: process.env.PATH ?? "",
    };
    const app: App = {
      root,
      env,
      runner: null as unknown as ReturnType<typeof createCandidateReviewRunner>,
      workers: [],
      launchesByReq: { "req-1": 0, "req-2": 0 },
      firstVideoByReq: {},
      readyReqs: new Set(),
      failNextLaunchSync: false,
      syncThrowReqs: new Set(),
      sourceMismatchAllowed: false,
      readyClobbered: false,
      retryMismatchAllowed: false,
    };

    app.runner = createCandidateReviewRunner({
      projectRoot: root,
      environment: env,
      launch: (_cmd: string, args: string[]) => {
        const idx = args.indexOf("--review-id");
        const requestId = (idx >= 0 ? args[idx + 1] : "req-1") as ReqId;
        if (app.failNextLaunchSync) {
          app.failNextLaunchSync = false;
          app.syncThrowReqs.add(requestId);
          throw new Error("EACCES spawn failed synchronously");
        }
        app.launchesByReq[requestId]++;
        const child = Object.assign(new EventEmitter(), {
          requestId,
          settled: false,
        }) as FakeWorker;
        app.workers.push(child);
        return child as unknown as ReturnType<typeof import("node:child_process").spawn>;
      },
    });

    return app;
  },
  close(app) {
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "prepare") {
        const priorVideo = app.firstVideoByReq[a.requestId];
        if (a.syncThrow) app.failNextLaunchSync = true;
        try {
          const res = await app.runner.prepare({ url: urlFor(a.videoId), requestId: a.requestId });
          if (priorVideo && priorVideo !== a.videoId) {
            app.sourceMismatchAllowed = true;
          }
          if (!priorVideo) app.firstVideoByReq[a.requestId] = a.videoId;
          return { ok: Boolean(res) };
        } finally {
          app.failNextLaunchSync = false;
        }
      }

      if (a.op === "retry") {
        const store = createCandidateReviewStore(reviewDatabase(app.env));
        let priorRecord;
        let existingTarget;
        try {
          priorRecord = store.get(a.reviewId);
          existingTarget = store.get(a.requestId);
        } finally {
          store.close();
        }
        const res = await app.runner.retry({ reviewId: a.reviewId, requestId: a.requestId });
        if (existingTarget && existingTarget.retryOf !== a.reviewId) {
          app.retryMismatchAllowed = true;
        }
        if (!app.firstVideoByReq[a.requestId] && priorRecord?.source?.videoId) {
          app.firstVideoByReq[a.requestId] = priorRecord.source.videoId as VideoId;
        }
        return { ok: Boolean(res) };
      }

      if (a.op === "finishOldestWorker") {
        const worker = app.workers.find((w) => !w.settled);
        if (!worker) return { ok: false, error: "no-active-worker" };
        worker.settled = true;

        const transcript = {
          source: "youtube_creator",
          language: "en",
          cues: [
            { id: "c000001", startMs: 0, endMs: 20000, text: "First clear insight about engineering systems." },
            { id: "c000002", startMs: 20000, endMs: 40000, text: "Second insight explaining why tests matter." },
          ],
        };
        const sourceRevision = sha256Canonical(transcript);

        const store = createCandidateReviewStore(reviewDatabase(app.env));
        try {
          const cur = store.get(worker.requestId);
          if (cur && cur.state === "preparing") {
            if (a.outcome === "ready") {
              const review = {
                candidates: [
                  {
                    candidateId: "cand-1",
                    title: "Clear engineering insight",
                    summary: "Why verification systems matter",
                    startSec: 0,
                    endSec: 40,
                    cueIds: ["c000001", "c000002"],
                    score: 0.91,
                  },
                ],
              };
              store.save({
                ...cur,
                state: "awaiting_selection",
                step: "ready",
                transcript,
                sourceRevision,
                review,
                reviewHash: sha256Canonical(review),
              });
              app.readyReqs.add(worker.requestId);
            } else if (a.outcome === "exitAfterTranscript") {
              store.save({
                ...cur,
                step: "drafting",
                diagnosticCode: "oauth_responses_timeout",
                transcript,
                sourceRevision,
              });
            }
          }
        } finally {
          store.close();
        }

        if (a.outcome === "spawnError") {
          worker.emit("error", new Error("ENOENT"));
        } else {
          worker.emit("exit", a.outcome === "ready" ? 0 : 1, null);
        }

        if (app.readyReqs.has(worker.requestId)) {
          const checkStore = createCandidateReviewStore(reviewDatabase(app.env));
          try {
            const after = checkStore.get(worker.requestId);
            if (!after || !["awaiting_selection", "selected"].includes(after.state)) {
              app.readyClobbered = true;
            }
          } finally {
            checkStore.close();
          }
        }
        return { ok: true };
      }

      if (a.op === "select") {
        const cur = await app.runner.get({ reviewId: a.reviewId });
        if (!cur.reviewHash) return { ok: false, error: "not-ready" };
        await app.runner.select({
          reviewId: a.reviewId,
          reviewHash: cur.reviewHash,
          candidateId: "cand-1",
        });
        return { ok: true };
      }

      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const store = createCandidateReviewStore(reviewDatabase(app.env));
    try {
      const readRec = (id: ReqId) => {
        const r = store.get(id);
        if (!r) return null;
        return {
          state: String(r.state),
          videoId: String(r.source?.videoId ?? ""),
          retryOf: (r.retryOf as string | null | undefined) ?? null,
          step: (r.step as string | null | undefined) ?? null,
        };
      };
      const records = {
        "req-1": readRec("req-1"),
        "req-2": readRec("req-2"),
      };
      let strandedOnSyncThrow = false;
      for (const reqId of app.syncThrowReqs) {
        if (records[reqId]?.state === "preparing") {
          strandedOnSyncThrow = true;
        }
      }
      return {
        records,
        activeWorkers: app.workers.filter((w) => !w.settled).length,
        launchesByReq: { ...app.launchesByReq },
        sourceMismatchAllowed: app.sourceMismatchAllowed,
        readyClobbered: app.readyClobbered,
        retryMismatchAllowed: app.retryMismatchAllowed,
        strandedOnSyncThrow,
      };
    } finally {
      store.close();
    }
  },
});

export default test<Act, State, { crr: typeof crr }>({
  id: "candidate-review-runner",
  maxSteps: 12,
  concurrency: 2,
  hosts: { crr },
  state: () => ({ _unused: 0 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.crr;
    return [
      choice<Act>({ op: "prepare", requestId: "req-1", videoId: "dQw4w9WgXcQ" }, !s.records["req-1"] ? 4 : 2),
      choice<Act>({ op: "prepare", requestId: "req-1", videoId: "dQw4w9WgXcQ", syncThrow: true }, !s.records["req-1"] ? 2 : 1),
      choice<Act>({ op: "prepare", requestId: "req-1", videoId: "9bZkp7q19f0" }, 2),
      choice<Act>({ op: "prepare", requestId: "req-2", videoId: "9bZkp7q19f0" }, 2),
      choice<Act>({ op: "retry", reviewId: "req-1", requestId: "req-2" }, s.records["req-1"]?.state === "unknown" ? 4 : 1),
      choice<Act>({ op: "retry", reviewId: "req-1", requestId: "req-1" }),
      choice<Act>({ op: "finishOldestWorker", outcome: "ready" }, s.activeWorkers > 0 ? 3 : 1),
      choice<Act>({ op: "finishOldestWorker", outcome: "exitWhileQueued" }, s.activeWorkers > 0 ? 2 : 1),
      choice<Act>({ op: "finishOldestWorker", outcome: "exitAfterTranscript" }, s.activeWorkers > 0 ? 3 : 1),
      choice<Act>({ op: "finishOldestWorker", outcome: "spawnError" }, s.activeWorkers > 0 ? 2 : 1),
      choice<Act>({ op: "select", reviewId: "req-1" }, s.records["req-1"]?.state === "awaiting_selection" ? 3 : 1),
      choice<Act>({ op: "select", reviewId: "req-2" }, s.records["req-2"]?.state === "awaiting_selection" ? 3 : 1),
    ];
  },
  act(w, a) {
    w.hosts.crr.send(a);
  },
  check(w) {
    const s = w.snapshots.crr;

    // 1. A requestId can never be reassigned to a different source video
    assert(!s.sourceMismatchAllowed, "request-id-source-isolation", "prepare() succeeded with a different videoId for the same requestId");

    // 2. A retry cannot hijack a requestId that already belongs to another attempt
    assert(!s.retryMismatchAllowed, "retry-request-id-isolation", "retry() succeeded on a requestId belonging to a different attempt");

    // 3. At most one worker is ever launched per requestId
    for (const id of ["req-1", "req-2"] as ReqId[]) {
      assert(
        s.launchesByReq[id] <= 1,
        "at-most-one-worker-per-request-id",
        `Request ${id} launched ${s.launchesByReq[id]} workers`,
      );
    }

    // 4. Worker exit/error callback never clobbers a ready/selected review
    assert(!s.readyClobbered, "no-clobber-ready-review", "Worker exit clobbered a ready/selected candidate review");

    // 5. Synchronous spawn failure never leaves a review permanently stranded in preparing
    assert(
      !s.strandedOnSyncThrow,
      "no-stranded-preparing-on-sync-spawn-throw",
      "Review remained stranded in state='preparing' after synchronous spawn error",
    );
  },
});
