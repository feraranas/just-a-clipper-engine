import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAudiogramLedger } from "./audiogram-ledger.mjs";
import { buildSelectionRecipe } from "./clip-selection-contract.mjs";
import { syncAndAnalyzeInbox } from "./youtube-inbox-pipeline-core.mjs";

type Act =
  | { op: "syncAnalyze"; fetchOutcome: "clips" | "empty" | "fail" }
  | { op: "markPackageReady" }
  | { op: "markPackageFailed" }
  | { op: "ensureAndRender"; fail: boolean }
  | { op: "resetFailedWork" }
  | { op: "retryTreatmentRun" };

interface Snap {
  jobStatus: string | null;
  hasSelectionRun: boolean;
  packageStatus: string | null;
  treatmentStatus: string | null;
  treatmentArtifact: string | null;
  selectionCount: number;
}

interface State {
  everSelectionReady: boolean;
  everNoSelection: boolean;
  everPackageReady: boolean;
  everRendered: boolean;
}

interface App {
  root: string;
  ledger: ReturnType<typeof openAudiogramLedger>;
  recipe: ReturnType<typeof buildSelectionRecipe>;
}

const VIDEO_ID = "dQw4w9WgXcQ";
const PACKAGE_VERSION = "heatmap-v1";
const SELECTION_CONFIG = {
  packageVersion: PACKAGE_VERSION,
  selectorId: "youtube-heatmap",
  maxClips: 1,
  minimumSeparationMs: 15000,
};

const ledgerHost = host<App, Act, { ok: boolean; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-audiogram-ledger-"));
    const recipe = buildSelectionRecipe({
      selectorId: "youtube-heatmap",
      maxClips: 1,
      minimumSeparationMs: 15000,
    });
    const ledger = openAudiogramLedger(join(root, "audiograms.sqlite"), {
      selectionRecipe: recipe,
      now: () => "2026-11-01T12:00:00.000Z",
    });
    return { root, ledger, recipe };
  },
  close(app) {
    app.ledger.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "syncAnalyze") {
        await syncAndAnalyzeInbox({
          ledger: app.ledger,
          playlist: { id: "PL-1", title: "Inbox" },
          videos: [
            {
              videoId: VIDEO_ID,
              title: "Sample Video",
              url: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
            },
          ],
          selectionConfig: SELECTION_CONFIG,
          selectionRecipe: app.recipe,
          fetchMetadata: async () => {
            await Promise.resolve();
            if (a.fetchOutcome === "fail") {
              throw new Error("yt-dlp network failure");
            }
            if (a.fetchOutcome === "empty") {
              return { heatmap: [] };
            }
            return {
              heatmap: [
                { start_time: 10, end_time: 40, value: 0.95 },
              ],
            };
          },
          jevClient: undefined,
          onEvent: undefined,
        });
        return { ok: true };
      }
      const job = app.ledger.getPackageJob(VIDEO_ID, PACKAGE_VERSION);
      const pkg = job ? app.ledger.listClipPackages(job.id)[0] : null;
      const run = pkg ? app.ledger.listTreatmentRuns(pkg.id)[0] : null;

      if (a.op === "markPackageReady") {
        if (!pkg) return { ok: false, error: "no-package" };
        app.ledger.markPackageReady({
          packageId: pkg.id,
          assets: [{ role: "audio", relativePath: "out/packages/a.mp3" }],
        });
        return { ok: true };
      }
      if (a.op === "markPackageFailed") {
        if (!pkg) return { ok: false, error: "no-package" };
        app.ledger.markPackageFailed(pkg.id, "download failed");
        return { ok: true };
      }
      if (a.op === "ensureAndRender") {
        if (!pkg) return { ok: false, error: "no-package" };
        const ensured = app.ledger.ensureTreatmentRun({
          packageId: pkg.id,
          treatmentId: "audiogram-basic",
          treatmentVersion: "1",
        });
        if (a.fail) {
          app.ledger.markTreatmentRunFailed(ensured.id, "remotion crash");
        } else {
          app.ledger.markTreatmentRunRendered(ensured.id, "out/treatments/clip.mp4");
        }
        return { ok: true };
      }
      if (a.op === "resetFailedWork") {
        if (!job) return { ok: false, error: "no-job" };
        app.ledger.resetFailedWorkForRetry({
          videoId: VIDEO_ID,
          packageVersion: PACKAGE_VERSION,
          treatment: undefined,
        });
        return { ok: true };
      }
      if (a.op === "retryTreatmentRun") {
        if (!run) return { ok: false, error: "no-run" };
        app.ledger.retryFailedTreatmentRun(run.id);
        return { ok: true };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const job = app.ledger.getPackageJob(VIDEO_ID, PACKAGE_VERSION);
    const selectionRun = job ? app.ledger.getSelectionRun(job.id) : null;
    const pkgs = job ? app.ledger.listClipPackages(job.id) : [];
    const pkg = pkgs[0] ?? null;
    const runs = pkg ? app.ledger.listTreatmentRuns(pkg.id) : [];
    const run = runs[0] ?? null;
    return {
      jobStatus: job?.status ?? null,
      hasSelectionRun: Boolean(selectionRun),
      packageStatus: pkg?.status ?? null,
      treatmentStatus: run?.status ?? null,
      treatmentArtifact: run?.artifactRelativePath ?? null,
      selectionCount: pkgs.length,
    };
  },
});

export default test<Act, State, { led: typeof ledgerHost }>({
  id: "audiogram-ledger",
  maxSteps: 12,
  concurrency: 2,
  hosts: { led: ledgerHost },
  state: () => ({
    everSelectionReady: false,
    everNoSelection: false,
    everPackageReady: false,
    everRendered: false,
  }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.led;
    return [
      choice<Act>({ op: "syncAnalyze", fetchOutcome: "clips" }, s.jobStatus === null || s.jobStatus === "discovered" ? 4 : 2),
      choice<Act>({ op: "syncAnalyze", fetchOutcome: "empty" }, 2),
      choice<Act>({ op: "syncAnalyze", fetchOutcome: "fail" }, 3),
      choice<Act>({ op: "markPackageReady" }, s.packageStatus === "selected" ? 4 : 1),
      choice<Act>({ op: "markPackageFailed" }, 2),
      choice<Act>({ op: "ensureAndRender", fail: false }, s.packageStatus === "ready" ? 4 : 1),
      choice<Act>({ op: "ensureAndRender", fail: true }, s.packageStatus === "ready" ? 3 : 1),
      choice<Act>({ op: "resetFailedWork" }, s.jobStatus === "failed" || s.packageStatus === "failed" ? 3 : 1),
      choice<Act>({ op: "retryTreatmentRun" }, s.treatmentStatus === "failed" ? 3 : 1),
    ];
  },
  act(w, a) {
    w.hosts.led.send(a);
  },
  reply(w) {
    const s = w.snapshots.led;
    if (s.jobStatus === "selection_ready") w.state.everSelectionReady = true;
    if (s.jobStatus === "no_selection") w.state.everNoSelection = true;
    if (s.packageStatus === "ready") w.state.everPackageReady = true;
    if (s.treatmentStatus === "rendered") w.state.everRendered = true;
  },
  check(w) {
    const s = w.snapshots.led;

    // 1. Once a selection completes (selection_ready or no_selection), it is immutable and must never
    // be overwritten to 'failed' by a concurrent sync run.
    if (w.state.everSelectionReady) {
      assert(
        s.jobStatus === "selection_ready",
        "completed-selection-immutable",
        `Completed selection_ready job regressed to status=${s.jobStatus}`,
      );
    }
    if (w.state.everNoSelection) {
      assert(
        s.jobStatus === "no_selection",
        "no-selection-immutable",
        `Completed no_selection job regressed to status=${s.jobStatus}`,
      );
    }

    // 2. A ready clip package must not be overwritten to failed
    if (w.state.everPackageReady) {
      assert(
        s.packageStatus === "ready",
        "ready-package-immutable",
        `Ready clip package regressed to status=${s.packageStatus}`,
      );
    }

    // 3. A rendered treatment run must never be overwritten to failed
    if (w.state.everRendered) {
      assert(
        s.treatmentStatus === "rendered" && Boolean(s.treatmentArtifact),
        "rendered-treatment-immutable",
        `Rendered treatment run regressed to status=${s.treatmentStatus}`,
      );
    }

    // 3. A failed package job must not also hold a committed selection_run
    if (s.jobStatus === "failed") {
      assert(
        !s.hasSelectionRun,
        "failed-job-no-selection-run",
        "Job marked status='failed' even though a committed selection_run exists",
      );
    }
  },
});
