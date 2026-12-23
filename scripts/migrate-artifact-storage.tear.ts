import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "./sqlite-open.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { openAudiogramLedger } from "./audiogram-ledger.mjs";
import { buildSelectionRecipe } from "./clip-selection-contract.mjs";
import { artifactLocation, hashFile } from "./artifact-store.mjs";
import { migrateArtifactStorage } from "./migrate-artifact-storage.mjs";

type Act =
  | { op: "dryRun" }
  | { op: "apply" }
  | { op: "simulatePartialCrash" }
  | { op: "addConflictingHistory" }
  | { op: "addSymlinkManifestItem" };

interface Snap {
  dryRunMutatedState: boolean;
  sourceFilesPreserved: boolean;
  migratedInvalidReason: string | null;
  conflictingProcessingRewritten: boolean;
  symlinkItemMigrated: boolean;
  pubRows: { id: string; path: string; hash: string }[];
  runPaths: string[];
}

interface State {
  _unused: number;
}

interface App {
  root: string;
  sourceRoot: string;
  artifactRoot: string;
  publishingDb: string;
  processingDb: string;
  pubKeepAlive: ReturnType<typeof createPublishingLedger>;
  procKeepAlive: ReturnType<typeof openAudiogramLedger>;
  cleanRel: string;
  cleanBytes: string;
  cleanHash: string;
  conflictRel: string;
  conflictBytes1: string;
  conflictHash1: string;
  conflictHash2: string;
  symlinkRel: string;
  symlinkHash: string;
  conflictAdded: boolean;
  symlinkAdded: boolean;
  dryRunMutatedState: boolean;
  activeMutators: number;
  mutatorSeq: number;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function listTreeFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTreeFiles(full));
    else out.push(full);
  }
  return out.sort();
}

const migHost = host<App, Act, { ok: boolean; migrated?: number; unresolved?: number; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-migrate-artifacts-"));
    const sourceRoot = join(root, "repo");
    const artifactRoot = join(root, "durable");
    mkdirSync(join(sourceRoot, "out", "treatments"), { recursive: true });
    mkdirSync(artifactRoot, { recursive: true });

    const cleanRel = "out/treatments/clean-clip.mp4";
    const cleanBytes = "tear-clean-video-bytes-001";
    const cleanHash = `sha256:${sha256Hex(cleanBytes)}`;
    writeFileSync(join(sourceRoot, cleanRel), cleanBytes);

    const conflictRel = "out/treatments/conflict-clip.mp4";
    const conflictBytes1 = "tear-conflict-video-bytes-v1";
    const conflictHash1 = `sha256:${sha256Hex(conflictBytes1)}`;
    const conflictHash2 = `sha256:${sha256Hex("tear-conflict-video-bytes-v2-different")}`;
    writeFileSync(join(sourceRoot, conflictRel), conflictBytes1);

    const symlinkRel = "out/treatments/symlink-manifest-clip.mp4";
    const symlinkBytes = "tear-symlink-manifest-bytes";
    const symlinkHash = `sha256:${sha256Hex(symlinkBytes)}`;
    writeFileSync(join(sourceRoot, symlinkRel), symlinkBytes);
    const targetManifest = join(root, "outside-manifest.json");
    writeFileSync(targetManifest, JSON.stringify({ manifestVersion: 1, artifactHash: sha256Hex(symlinkBytes) }));
    symlinkSync(targetManifest, join(sourceRoot, "out/treatments/symlink-manifest-clip.manifest.json"));

    const publishingDb = join(artifactRoot, "instagram-publishing.sqlite");
    const processingDb = join(artifactRoot, "audiograms.sqlite");

    const pubLedger = createPublishingLedger(publishingDb);
    pubLedger.enqueueArtifact({
      artifactRelativePath: cleanRel,
      artifactHash: cleanHash,
      title: "Clean Clip",
      caption: "Clean caption",
      accountId: "local-approval",
    });

    const recipe = buildSelectionRecipe({
      selectorId: "youtube-heatmap",
      maxClips: 1,
      minimumSeparationMs: 15000,
    });
    const procLedger = openAudiogramLedger(processingDb, {
      selectionRecipe: recipe,
      now: () => "2026-11-01T12:00:00.000Z",
    });
    procLedger.syncPlaylistVideos({
      playlistId: "PL-mig",
      packageVersion: "heatmap-v1",
      videos: [{ videoId: "migVid00001", title: "Mig Video", url: "https://www.youtube.com/watch?v=migVid00001" }],
    });
    const job = procLedger.getPackageJob("migVid00001", "heatmap-v1");
    if (!job) throw new Error("Failed to create package job");
    procLedger.recordHeatmapSelection({
      jobId: job.id,
      heatmap: [{ startTime: 0, endTime: 45, value: 0.9 }],
      packages: [
        {
          rank: 1,
          startSeconds: 0,
          endSeconds: 45,
          score: 0.9,
        },
      ],
    });
    const pkg = procLedger.listSelectedPackages()[0];
    procLedger.markPackageReady({ packageId: pkg.id, assets: [] });
    const run = procLedger.ensureTreatmentRun({
      packageId: pkg.id,
      treatmentId: "classic",
      treatmentVersion: "1",
    });
    procLedger.markTreatmentRunRendered(run.id, cleanRel);

    return {
      root,
      sourceRoot,
      artifactRoot,
      publishingDb,
      processingDb,
      pubKeepAlive: pubLedger,
      procKeepAlive: procLedger,
      cleanRel,
      cleanBytes,
      cleanHash,
      conflictRel,
      conflictBytes1,
      conflictHash1,
      conflictHash2,
      symlinkRel,
      symlinkHash,
      conflictAdded: false,
      symlinkAdded: false,
      dryRunMutatedState: false,
      activeMutators: 0,
      mutatorSeq: 0,
    };
  },
  close(app) {
    app.procKeepAlive.close();
    app.pubKeepAlive.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "dryRun") {
        const snapshotDb = () => {
          const p1 = openSqlite(app.publishingDb, { readOnly: true });
          const p2 = openSqlite(app.processingDb, { readOnly: true });
          try {
            return JSON.stringify({
              pub: p1.prepare("SELECT id,artifact_relative_path,artifact_hash FROM publishing_items ORDER BY id").all(),
              runs: p2.prepare("SELECT id,artifact_relative_path FROM treatment_runs ORDER BY id").all(),
              files: listTreeFiles(join(app.artifactRoot, "artifacts")),
              journals: listTreeFiles(join(app.artifactRoot, "artifact-migrations")),
            });
          } finally {
            p2.close();
            p1.close();
          }
        };
        const seqBefore = app.mutatorSeq;
        const mutatorsBefore = app.activeMutators;
        const before = snapshotDb();
        const report = await migrateArtifactStorage({
          sourceRoots: [app.sourceRoot],
          publishingDb: app.publishingDb,
          processingDb: app.processingDb,
          artifactRoot: app.artifactRoot,
          apply: false,
        });
        const after = snapshotDb();
        if (mutatorsBefore === 0 && app.activeMutators === 0 && app.mutatorSeq === seqBefore && before !== after) {
          app.dryRunMutatedState = true;
        }
        return { ok: true, migrated: report.migrated.length, unresolved: report.unresolved.length };
      }

      if (a.op === "apply") {
        app.activeMutators++;
        app.mutatorSeq++;
        try {
          const report = await migrateArtifactStorage({
            sourceRoots: [app.sourceRoot],
            publishingDb: app.publishingDb,
            processingDb: app.processingDb,
            artifactRoot: app.artifactRoot,
            apply: true,
          });
          return { ok: true, migrated: report.migrated.length, unresolved: report.unresolved.length };
        } finally {
          app.mutatorSeq++;
          app.activeMutators--;
        }
      }

      if (a.op === "simulatePartialCrash") {
        app.activeMutators++;
        app.mutatorSeq++;
        try {
          // Revert only processing DB's clean row back to legacy path if publishing already migrated,
          // simulating an interruption after publishing committed + journal was written.
          const p2 = openSqlite(app.processingDb);
          try {
            p2.prepare("UPDATE treatment_runs SET artifact_relative_path = ? WHERE id = 1").run(app.cleanRel);
          } finally {
            p2.close();
          }
          return { ok: true };
        } finally {
          app.mutatorSeq++;
          app.activeMutators--;
        }
      }

      if (a.op === "addConflictingHistory") {
        if (app.conflictAdded) return { ok: true };
        app.activeMutators++;
        app.mutatorSeq++;
        try {
          app.conflictAdded = true;
          const pubLedger = createPublishingLedger(app.publishingDb);
          try {
            pubLedger.enqueueArtifact({
              artifactRelativePath: app.conflictRel,
              artifactHash: app.conflictHash1,
              title: "Conflict V1",
              caption: "Conflict 1",
              accountId: "local-approval",
            });
            pubLedger.enqueueArtifact({
              artifactRelativePath: app.conflictRel,
              artifactHash: app.conflictHash2,
              title: "Conflict V2",
              caption: "Conflict 2",
              accountId: "local-approval",
            });
          } finally {
            pubLedger.close();
          }
          const p2 = openSqlite(app.processingDb);
          try {
            const pkg = p2.prepare("SELECT id FROM clip_packages LIMIT 1").get() as { id: number };
            p2.prepare(
              `INSERT OR IGNORE INTO treatment_runs(clip_package_id,treatment_id,treatment_version,status,artifact_relative_path,created_at,updated_at)
               VALUES(?,?,?,'rendered',?,?,?)`,
            ).run(pkg.id, "conflict-treat", "1", app.conflictRel, "2026-11-01T12:00:00Z", "2026-11-01T12:00:00Z");
          } finally {
            p2.close();
          }
          return { ok: true };
        } finally {
          app.mutatorSeq++;
          app.activeMutators--;
        }
      }

      if (a.op === "addSymlinkManifestItem") {
        if (app.symlinkAdded) return { ok: true };
        app.activeMutators++;
        app.mutatorSeq++;
        try {
          app.symlinkAdded = true;
          const pubLedger = createPublishingLedger(app.publishingDb);
          try {
            pubLedger.enqueueArtifact({
              artifactRelativePath: app.symlinkRel,
              artifactHash: app.symlinkHash,
              title: "Symlink Manifest",
              caption: "Symlink",
              accountId: "local-approval",
            });
          } finally {
            pubLedger.close();
          }
          return { ok: true };
        } finally {
          app.mutatorSeq++;
          app.activeMutators--;
        }
      }

      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  async observe(app) {
    const p1 = openSqlite(app.publishingDb, { readOnly: true });
    const p2 = openSqlite(app.processingDb, { readOnly: true });
    let pubRows: { id: string; path: string; hash: string }[];
    let runRows: { treatment_id: string; path: string }[];
    try {
      pubRows = (
        p1.prepare("SELECT id,artifact_relative_path,artifact_hash FROM publishing_items ORDER BY id").all() as {
          id: string;
          artifact_relative_path: string;
          artifact_hash: string;
        }[]
      ).map((r) => ({ id: r.id, path: r.artifact_relative_path, hash: r.artifact_hash }));
      runRows = p2
        .prepare("SELECT treatment_id,artifact_relative_path as path FROM treatment_runs ORDER BY id")
        .all() as { treatment_id: string; path: string }[];
    } finally {
      p2.close();
      p1.close();
    }

    let migratedInvalidReason: string | null = null;
    for (const row of pubRows) {
      if (row.path.startsWith("artifacts/")) {
        try {
          const loc = await artifactLocation(app.sourceRoot, row.path, { artifactRoot: app.artifactRoot });
          const actual = await hashFile(loc.path);
          if (actual !== row.hash) {
            migratedInvalidReason = `hash mismatch for ${row.id}: ${actual} !== ${row.hash}`;
          }
        } catch (error) {
          migratedInvalidReason = `durable artifact invalid for ${row.id}: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
    }

    const conflictRun = runRows.find((r) => r.treatment_id === "conflict-treat");
    const conflictingProcessingRewritten = Boolean(
      conflictRun && conflictRun.path.startsWith("artifacts/"),
    );

    const symlinkPub = pubRows.find((r) => r.hash === app.symlinkHash);
    const symlinkItemMigrated = Boolean(symlinkPub && symlinkPub.path.startsWith("artifacts/"));

    const sourceFilesPreserved =
      existsSync(join(app.sourceRoot, app.cleanRel)) &&
      readFileSync(join(app.sourceRoot, app.cleanRel), "utf8") === app.cleanBytes &&
      existsSync(join(app.sourceRoot, app.conflictRel)) &&
      readFileSync(join(app.sourceRoot, app.conflictRel), "utf8") === app.conflictBytes1;

    return {
      dryRunMutatedState: app.dryRunMutatedState,
      sourceFilesPreserved,
      migratedInvalidReason,
      conflictingProcessingRewritten,
      symlinkItemMigrated,
      pubRows,
      runPaths: runRows.map((r) => r.path),
    };
  },
});

export default test<Act, State, { migHost: typeof migHost }>({
  id: "migrate-artifact-storage",
  maxSteps: 10,
  concurrency: 2,
  hosts: { migHost },
  state: () => ({ _unused: 0 }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "dryRun" }, 3),
      choice<Act>({ op: "apply" }, 4),
      choice<Act>({ op: "simulatePartialCrash" }, 2),
      choice<Act>({ op: "addConflictingHistory" }, 2),
      choice<Act>({ op: "addSymlinkManifestItem" }, 2),
    ];
  },
  act(w, a) {
    w.hosts.migHost.send(a);
  },
  check(w) {
    const s = w.snapshots.migHost;

    // 1. Dry-run never mutates DB rows, durable store, or journal
    assert(!s.dryRunMutatedState, "dry-run-never-mutates", "migrateArtifactStorage({ apply: false }) mutated database or files");

    // 2. Source files in checkout are never deleted or modified
    assert(s.sourceFilesPreserved, "source-files-preserved", "Migration deleted or altered source files in checkout");

    // 3. Every migrated durable reference verifies cleanly against its saved hash
    assert(
      s.migratedInvalidReason === null,
      "migrated-rows-resolve-and-match-hash",
      `Migrated artifact failed verification: ${s.migratedInvalidReason}`,
    );

    // 4. Conflicting historical queue hashes never rewrite processing treatment_runs
    assert(
      !s.conflictingProcessingRewritten,
      "conflicting-history-never-rewrites-processing",
      "Processing treatment_run was rewritten despite conflicting queue hashes for the same path",
    );

    // 5. Symlinked .manifest.json is never migrated
    assert(
      !s.symlinkItemMigrated,
      "symlink-manifest-rejected",
      "Artifact with symlinked .manifest.json was unexpectedly migrated",
    );
  },
});
