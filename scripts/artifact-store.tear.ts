import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactLocation, hashFile, storeArtifact } from "./artifact-store.mjs";

type VideoKey = "A" | "B";
type ManifestKey = "M1" | "M2" | "legacy" | "badHash";

type Act =
  | { op: "store"; video: VideoKey; manifest: ManifestKey; wrongExpectedHash: boolean }
  | { op: "tamperStoredVideo" }
  | { op: "tamperStoredManifest" }
  | { op: "probeTraversalAndSymlink" };

interface Snap {
  pendingDirCount: number;
  storedUntamperedCount: number;
  untamperedVerificationFailed: string | null;
  tamperedResolved: boolean;
  traversalOrSymlinkResolved: boolean;
  duplicateStoreMismatch: boolean;
}

interface State {
  _unused: number;
}

interface App {
  root: string;
  projectRoot: string;
  artifactRoot: string;
  videos: Record<VideoKey, { path: string; hash: string }>;
  manifests: Record<string, string>;
  storedByInput: Map<string, string>;
  tamperedRefs: Set<string>;
  duplicateStoreMismatch: boolean;
  tamperedResolved: boolean;
  traversalOrSymlinkResolved: boolean;
}

function countPendingDirs(dir: string): number {
  if (!existsSync(dir)) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".pending-")) count++;
    if (entry.isDirectory()) count += countPendingDirs(join(dir, entry.name));
  }
  return count;
}

const store = host<App, Act, { ok: boolean; ref?: string; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-artifact-store-"));
    const projectRoot = join(root, "repo");
    const artifactRoot = join(root, "durable");
    const inputsDir = join(root, "inputs");
    mkdirSync(join(projectRoot, "out"), { recursive: true });
    mkdirSync(artifactRoot, { recursive: true });
    mkdirSync(inputsDir, { recursive: true });

    const makeVideo = (name: string, payload: string) => {
      const path = join(inputsDir, `${name}.mp4`);
      writeFileSync(path, payload);
      const hash = `sha256:${createHash("sha256").update(payload).digest("hex")}`;
      return { path, hash };
    };
    const videos: Record<VideoKey, { path: string; hash: string }> = {
      A: makeVideo("A", "tear-video-payload-alpha-0001"),
      B: makeVideo("B", "tear-video-payload-beta-0002"),
    };

    const manifests: Record<string, string> = {};
    for (const v of ["A", "B"] as VideoKey[]) {
      const hex = videos[v].hash.slice(7);
      const m1 = join(inputsDir, `${v}-M1.json`);
      writeFileSync(m1, JSON.stringify({ manifestVersion: 1, artifactHash: hex, tag: "m1" }));
      manifests[`${v}:M1`] = m1;

      const m2 = join(inputsDir, `${v}-M2.json`);
      writeFileSync(m2, JSON.stringify({ manifestVersion: 1, artifactHash: hex, tag: "m2" }));
      manifests[`${v}:M2`] = m2;

      const bad = join(inputsDir, `${v}-bad.json`);
      writeFileSync(bad, JSON.stringify({ manifestVersion: 1, artifactHash: "0".repeat(64), tag: "bad" }));
      manifests[`${v}:badHash`] = bad;
    }

    // Also create a symlink trap inside projectRoot/out/escape.mp4 -> inputs/A.mp4
    symlinkSync(videos.A.path, join(projectRoot, "out", "escape.mp4"));

    return {
      root,
      projectRoot,
      artifactRoot,
      videos,
      manifests,
      storedByInput: new Map(),
      tamperedRefs: new Set(),
      duplicateStoreMismatch: false,
      tamperedResolved: false,
      traversalOrSymlinkResolved: false,
    };
  },
  close(app) {
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "store") {
        const video = app.videos[a.video];
        const manifestPath = a.manifest === "legacy" ? undefined : app.manifests[`${a.video}:${a.manifest}`];
        const expectedHash = a.wrongExpectedHash ? `sha256:${"f".repeat(64)}` : video.hash;
        const inputKey = `${a.video}:${a.manifest}`;
        const ref = await storeArtifact({
          projectRoot: app.projectRoot,
          videoPath: video.path,
          manifestPath,
          artifactRoot: app.artifactRoot,
          expectedHash,
        });
        if (a.wrongExpectedHash || a.manifest === "badHash") {
          // Should never have succeeded!
          app.duplicateStoreMismatch = true;
        }
        const prior = app.storedByInput.get(inputKey);
        if (prior && prior !== ref) {
          app.duplicateStoreMismatch = true;
        }
        app.storedByInput.set(inputKey, ref);
        return { ok: true, ref };
      }

      if (a.op === "tamperStoredVideo") {
        const ref = [...app.storedByInput.values()].find((r) => !app.tamperedRefs.has(r));
        if (!ref) return { ok: false, error: "nothing-to-tamper" };
        app.tamperedRefs.add(ref);
        writeFileSync(join(app.artifactRoot, ref), "corrupted-video-bytes");
        try {
          await artifactLocation(app.projectRoot, ref, { artifactRoot: app.artifactRoot });
          app.tamperedResolved = true;
        } catch {
          // Expected ARTIFACT_UNAVAILABLE
        }
        return { ok: true };
      }

      if (a.op === "tamperStoredManifest") {
        const ref = [...app.storedByInput.values()].find((r) => !app.tamperedRefs.has(r));
        if (!ref) return { ok: false, error: "nothing-to-tamper" };
        app.tamperedRefs.add(ref);
        const sidecar = join(app.artifactRoot, ...ref.split("/").slice(0, -1), "video.manifest.json");
        writeFileSync(sidecar, '{"corrupted":true}');
        try {
          await artifactLocation(app.projectRoot, ref, { artifactRoot: app.artifactRoot });
          app.tamperedResolved = true;
        } catch {
          // Expected ARTIFACT_UNAVAILABLE
        }
        return { ok: true };
      }

      if (a.op === "probeTraversalAndSymlink") {
        const badRefs = [
          "../inputs/A.mp4",
          "artifacts/../inputs/A.mp4",
          "out/escape.mp4",
          "/etc/passwd",
          "artifacts/short/short/video.mp4",
        ];
        for (const bad of badRefs) {
          try {
            await artifactLocation(app.projectRoot, bad, { artifactRoot: app.artifactRoot });
            app.traversalOrSymlinkResolved = true;
          } catch {
            // Expected ARTIFACT_UNAVAILABLE
          }
        }
        return { ok: true };
      }

      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  async observe(app) {
    let untamperedVerificationFailed: string | null = null;
    let storedUntamperedCount = 0;

    for (const [key, ref] of app.storedByInput.entries()) {
      if (app.tamperedRefs.has(ref)) continue;
      storedUntamperedCount++;
      const [videoKey] = key.split(":") as [VideoKey];
      try {
        const loc = await artifactLocation(app.projectRoot, ref, { artifactRoot: app.artifactRoot });
        const actualHash = await hashFile(loc.path);
        if (actualHash !== app.videos[videoKey].hash) {
          untamperedVerificationFailed = `hash mismatch for ${ref}`;
        }
      } catch (error) {
        untamperedVerificationFailed = `${ref}: ${error instanceof Error ? error.message : String(error)}`;
      }
    }

    for (const ref of app.tamperedRefs) {
      try {
        await artifactLocation(app.projectRoot, ref, { artifactRoot: app.artifactRoot });
        app.tamperedResolved = true;
      } catch {
        // Expected rejection
      }
    }

    return {
      pendingDirCount: countPendingDirs(join(app.artifactRoot, "artifacts")),
      storedUntamperedCount,
      untamperedVerificationFailed,
      tamperedResolved: app.tamperedResolved,
      traversalOrSymlinkResolved: app.traversalOrSymlinkResolved,
      duplicateStoreMismatch: app.duplicateStoreMismatch,
    };
  },
});

export default test<Act, State, { store: typeof store }>({
  id: "artifact-store",
  maxSteps: 10,
  concurrency: 2,
  hosts: { store },
  state: () => ({ _unused: 0 }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "store", video: "A", manifest: "M1", wrongExpectedHash: false }, 4),
      choice<Act>({ op: "store", video: "A", manifest: "M2", wrongExpectedHash: false }, 2),
      choice<Act>({ op: "store", video: "A", manifest: "legacy", wrongExpectedHash: false }, 2),
      choice<Act>({ op: "store", video: "B", manifest: "M1", wrongExpectedHash: false }, 3),
      choice<Act>({ op: "store", video: "A", manifest: "M1", wrongExpectedHash: true }),
      choice<Act>({ op: "store", video: "A", manifest: "badHash", wrongExpectedHash: false }),
      choice<Act>({ op: "tamperStoredVideo" }),
      choice<Act>({ op: "tamperStoredManifest" }),
      choice<Act>({ op: "probeTraversalAndSymlink" }),
    ];
  },
  act(w, a) {
    w.hosts.store.send(a);
  },
  check(w) {
    const s = w.snapshots.store;

    // 1. No .pending-* temporary directories left behind at rest
    assert(s.pendingDirCount === 0, "no-leaked-pending-dirs", `Found ${s.pendingDirCount} leaked .pending-* directory(ies)`);

    // 2. Every untampered stored bundle remains valid and hash-verified
    assert(
      s.untamperedVerificationFailed === null,
      "untampered-stored-artifacts-verify",
      `Untampered artifact failed verification: ${s.untamperedVerificationFailed}`,
    );

    // 3. Tampered durable artifacts are always rejected
    assert(!s.tamperedResolved, "tampered-artifacts-never-resolve", "Tampered durable artifact resolved via artifactLocation");

    // 4. Traversal and symlink paths are always rejected
    assert(
      !s.traversalOrSymlinkResolved,
      "traversal-and-symlink-rejected",
      "Path traversal or symlink escape resolved via artifactLocation",
    );

    // 5. Concurrent identical stores are idempotent and bad hashes never succeed
    assert(
      !s.duplicateStoreMismatch,
      "duplicate-store-idempotent-and-hash-checked",
      "Duplicate store returned conflicting ref or bad hash/manifest unexpectedly succeeded",
    );
  },
});
