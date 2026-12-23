import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "./sqlite-open.mjs";
import { openAudiogramLedger } from "./audiogram-ledger.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { enqueueCompletedArtifact } from "./publishing-completion.mjs";
import { buildSelectionRecipe } from "./clip-selection-contract.mjs";
import { syncAndAnalyzeInbox } from "./youtube-inbox-pipeline-core.mjs";
import { processClipPackages } from "./clip-processing-core.mjs";

type Act =
  | { op: "syncAnalyze"; videoId: "vidA0000001" | "vidB0000002" }
  | {
      op: "process";
      videoId: "vidA0000001" | "vidB0000002";
      assetMode: "ok" | "fail";
      renderMode: "ok" | "fail";
      queueMode: "ok" | "fail";
      retryFailedRenders: boolean;
    }
  | { op: "retryWithoutVideoId" };

interface Snap {
  renderedRegressed: boolean;
  queueFailLostRender: boolean;
  retryWithoutVideoIdAllowed: boolean;
  duplicateQueueArtifacts: number;
  renderedCount: number;
}

interface State {
  _unused: number;
}

interface App {
  root: string;
  projectRoot: string;
  artifactRoot: string;
  processingDb: string;
  publishingDb: string;
  ledger: ReturnType<typeof openAudiogramLedger>;
  pubLedger: ReturnType<typeof createPublishingLedger>;
  recipe: ReturnType<typeof buildSelectionRecipe>;
  renderedRuns: Map<number, string>;
  renderedRegressed: boolean;
  queueFailLostRender: boolean;
  retryWithoutVideoIdAllowed: boolean;
}

const TREATMENT = { id: "classic", version: "1", compositionId: "AudiogramBasic" };
const REGISTRY = {
  get(id: string, version: string) {
    if (id === TREATMENT.id && version === TREATMENT.version) return TREATMENT;
    throw new Error(`Unknown treatment ${id}@${version}`);
  },
};

const procHost = host<App, Act, { ok: boolean; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-clip-proc-"));
    const projectRoot = join(root, "repo");
    const artifactRoot = join(root, "data");
    mkdirSync(join(projectRoot, "out", "treatments"), { recursive: true });
    mkdirSync(artifactRoot, { recursive: true });

    const processingDb = join(artifactRoot, "audiograms.sqlite");
    const publishingDb = join(artifactRoot, "instagram-publishing.sqlite");
    const recipe = buildSelectionRecipe({
      selectorId: "youtube-heatmap",
      maxClips: 1,
      minimumSeparationMs: 15000,
    });
    const ledger = openAudiogramLedger(processingDb, {
      selectionRecipe: recipe,
      now: () => "2026-11-01T12:00:00.000Z",
    });
    const pubLedger = createPublishingLedger(publishingDb);

    return {
      root,
      projectRoot,
      artifactRoot,
      processingDb,
      publishingDb,
      ledger,
      pubLedger,
      recipe,
      renderedRuns: new Map(),
      renderedRegressed: false,
      queueFailLostRender: false,
      retryWithoutVideoIdAllowed: false,
    };
  },
  close(app) {
    app.pubLedger.close();
    app.ledger.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "syncAnalyze") {
        await syncAndAnalyzeInbox({
          ledger: app.ledger,
          playlist: { id: "PL-proc", title: "Inbox" },
          videos: [
            {
              videoId: a.videoId,
              title: `Video ${a.videoId}`,
              url: `https://www.youtube.com/watch?v=${a.videoId}`,
            },
          ],
          selectionConfig: {
            packageVersion: "heatmap-v1",
            selectorId: "youtube-heatmap",
            maxClips: 1,
            minimumSeparationMs: 15000,
          },
          selectionRecipe: app.recipe,
          fetchMetadata: async () => {
            await Promise.resolve();
            return {
              heatmap: [{ startTime: 0, endTime: 45, value: 0.95 }],
            };
          },
        });
        return { ok: true };
      }

      if (a.op === "retryWithoutVideoId") {
        await processClipPackages({
          ledger: app.ledger,
          registry: REGISTRY,
          treatments: [TREATMENT],
          loadTranscriptForPackage: () => null,
          acquireAssets: async () => [],
          renderTreatment: async () => "out/treatments/unused.mp4",
          projectRoot: app.projectRoot,
          artifactRoot: app.artifactRoot,
          retryFailedRenders: true,
        });
        app.retryWithoutVideoIdAllowed = true;
        return { ok: true };
      }

      if (a.op === "process") {
        let queueFailedInCall = false;
        const result = await processClipPackages({
          ledger: app.ledger,
          registry: REGISTRY,
          treatments: [TREATMENT],
          loadTranscriptForPackage: () => null,
          acquireAssets: async () => {
            await Promise.resolve();
            if (a.assetMode === "fail") throw new Error("yt-dlp download error");
            return [];
          },
          renderTreatment: async ({ clipPackage }: { clipPackage: { id: number; videoId?: string; sourceVideoId?: string } }) => {
            await Promise.resolve();
            if (a.renderMode === "fail") throw new Error("remotion render error");
            const rel = `out/treatments/${clipPackage.videoId ?? clipPackage.sourceVideoId}-pkg-${clipPackage.id}.mp4`;
            writeFileSync(join(app.projectRoot, rel), `mp4-bytes-${clipPackage.id}`);
            return rel;
          },
          onArtifactComplete: async ({
            artifactRelativePath,
            artifactHash,
            clipPackage,
            treatment,
          }: {
            artifactRelativePath: string;
            artifactHash: string;
            clipPackage: { id: number; videoId?: string; sourceVideoId?: string; title?: string };
            treatment: { id: string; version: string };
          }) => {
            await Promise.resolve();
            if (a.queueMode === "fail") {
              queueFailedInCall = true;
              throw new Error("queue sqlite unavailable");
            }
            return enqueueCompletedArtifact({
              ledger: app.pubLedger,
              projectRoot: app.projectRoot,
              artifactRoot: app.artifactRoot,
              artifactRelativePath,
              artifactHash,
              accountId: "local-approval",
              sourceVideoId: clipPackage.videoId ?? clipPackage.sourceVideoId,
              clipPackageId: clipPackage.id,
              treatmentId: treatment.id,
              treatmentVersion: treatment.version,
              title: clipPackage.title ?? "Clip",
            });
          },
          projectRoot: app.projectRoot,
          artifactRoot: app.artifactRoot,
          videoId: a.videoId,
          retryFailedRenders: a.retryFailedRenders,
        });
        if (queueFailedInCall && result.treatments.rendered === 0) {
          app.queueFailLostRender = true;
        }
        return { ok: true };
      }

      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const db = openSqlite(app.processingDb, { readOnly: true });
    const pubDb = openSqlite(app.publishingDb, { readOnly: true });
    let runs: { id: number; status: string; artifact_relative_path: string | null }[];
    let duplicateQueueArtifacts = 0;
    try {
      runs = db
        .prepare("SELECT id, status, artifact_relative_path FROM treatment_runs ORDER BY id ASC")
        .all() as { id: number; status: string; artifact_relative_path: string | null }[];
      const dupes = pubDb
        .prepare(
          "SELECT artifact_relative_path, artifact_hash, COUNT(*) as c FROM publishing_items GROUP BY artifact_relative_path, artifact_hash HAVING c > 1",
        )
        .all();
      duplicateQueueArtifacts = dupes.length;
    } finally {
      pubDb.close();
      db.close();
    }

    for (const run of runs) {
      if (run.status === "rendered" && run.artifact_relative_path) {
        const prior = app.renderedRuns.get(run.id);
        if (!prior) {
          app.renderedRuns.set(run.id, run.artifact_relative_path);
        } else if (prior !== run.artifact_relative_path) {
          app.renderedRegressed = true;
        }
      } else if (app.renderedRuns.has(run.id)) {
        app.renderedRegressed = true;
      }
    }

    return {
      renderedRegressed: app.renderedRegressed,
      queueFailLostRender: app.queueFailLostRender,
      retryWithoutVideoIdAllowed: app.retryWithoutVideoIdAllowed,
      duplicateQueueArtifacts,
      renderedCount: runs.filter((r) => r.status === "rendered").length,
    };
  },
});

export default test<Act, State, { procHost: typeof procHost }>({
  id: "clip-processing-core",
  maxSteps: 12,
  concurrency: 2,
  hosts: { procHost },
  state: () => ({ _unused: 0 }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "syncAnalyze", videoId: "vidA0000001" }, 4),
      choice<Act>({ op: "syncAnalyze", videoId: "vidB0000002" }, 3),
      choice<Act>(
        { op: "process", videoId: "vidA0000001", assetMode: "ok", renderMode: "ok", queueMode: "ok", retryFailedRenders: false },
        4,
      ),
      choice<Act>(
        { op: "process", videoId: "vidA0000001", assetMode: "ok", renderMode: "fail", queueMode: "ok", retryFailedRenders: false },
        2,
      ),
      choice<Act>(
        { op: "process", videoId: "vidA0000001", assetMode: "ok", renderMode: "ok", queueMode: "fail", retryFailedRenders: true },
        3,
      ),
      choice<Act>(
        { op: "process", videoId: "vidB0000002", assetMode: "fail", renderMode: "ok", queueMode: "ok", retryFailedRenders: false },
        2,
      ),
      choice<Act>(
        { op: "process", videoId: "vidB0000002", assetMode: "ok", renderMode: "ok", queueMode: "ok", retryFailedRenders: true },
        3,
      ),
      choice<Act>({ op: "retryWithoutVideoId" }),
    ];
  },
  act(w, a) {
    w.hosts.procHost.send(a);
  },
  check(w) {
    const s = w.snapshots.procHost;

    // 1. Rendered treatment runs never regress to failed/pending or lose their artifact path
    assert(
      !s.renderedRegressed,
      "rendered-run-never-regresses",
      "A rendered treatment_run regressed status or changed its artifact path",
    );

    // 2. Publishing queue registration failure does not lose a completed render
    assert(
      !s.queueFailLostRender,
      "queue-failure-does-not-lose-render",
      "Queue registration failure prevented the completed render from being recorded",
    );

    // 3. retryFailedRenders=true without videoId is always rejected
    assert(
      !s.retryWithoutVideoIdAllowed,
      "retry-failed-renders-requires-video-id",
      "processClipPackages allowed retryFailedRenders=true without videoId",
    );

    // 4. Publishing queue deduplicates artifacts even under concurrent processClipPackages calls
    assert(
      s.duplicateQueueArtifacts === 0,
      "publishing-queue-deduplicates-artifact",
      `Found ${s.duplicateQueueArtifacts} duplicate (artifact_relative_path, artifact_hash) group(s) in publishing_items`,
    );
  },
});
