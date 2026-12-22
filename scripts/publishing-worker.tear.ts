import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "./sqlite-open.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingExecution, acquireWorkerLock } from "./publishing-execution.mjs";
import { openRecoveryStore } from "./publishing-recovery-store.mjs";
import { inspectRecovery } from "./publishing-recovery.mjs";
import { runPublishingOnce } from "./publishing-worker.mjs";

type WorkerScenario =
  | "happy"
  | "createRejected"
  | "createAmbiguous"
  | "uploadRejected"
  | "uploadPhaseError"
  | "mutateArtifactMidUpload"
  | "publishAmbiguous";

type Act =
  | { op: "approve" }
  | { op: "editCaption"; caption: "Cap A" | "Cap B" }
  | { op: "reject" }
  | { op: "retrySafe" }
  | { op: "runWorker"; scenario: WorkerScenario }
  | { op: "recover" };

interface Snap {
  itemState: string;
  hasApprovedAt: boolean;
  approvedCaption: string | null;
  safeToRetry: boolean;
  lockPresent: boolean;
  latestAttempt: {
    phase: string;
    errorCode: string | null;
    safeToRetry: boolean;
    containerId: string | null;
    mediaId: string | null;
  } | null;
  publishedAttempts: number;
  uploadCalls: number;
  publishCalls: number;
}

interface State {
  _unused: number;
}

interface App {
  root: string;
  projectRoot: string;
  artifactRoot: string;
  dbPath: string;
  artifactPath: string;
  originalBytes: string;
  ledger: ReturnType<typeof createPublishingLedger>;
  execution: ReturnType<typeof createPublishingExecution>;
  recovery: ReturnType<typeof openRecoveryStore>;
  itemId: string;
  nextContainerId: number;
  nextMediaId: number;
  uploadCalls: number;
  publishCalls: number;
}

const ACCOUNT = {
  accountId: "17841400000001",
  pageId: "10000000000001",
  username: "tear_test_account",
};

const PHASE_TO_ITEM_STATE: Record<string, string> = {
  claimed: "uploading",
  create_requested: "uploading",
  container_created: "container_created",
  upload_requested: "container_created",
  processing: "processing",
  publish_requested: "processing",
  published: "published",
  failed: "failed",
  unknown: "unknown",
};

const pub = host<App, Act, { ok: boolean; status?: string; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-pub-worker-"));
    const projectRoot = join(root, "repo");
    const artifactRoot = join(root, "data");
    mkdirSync(join(projectRoot, "out", "reels"), { recursive: true });
    mkdirSync(artifactRoot, { recursive: true });
    const artifactRel = "out/reels/sample.mp4";
    const artifactPath = join(projectRoot, artifactRel);
    const originalBytes = "valid-mp4-fixture-bytes";
    writeFileSync(artifactPath, originalBytes);
    const artifactHash = `sha256:${createHash("sha256").update(originalBytes).digest("hex")}`;
    const dbPath = join(artifactRoot, "publishing.sqlite");
    const ledger = createPublishingLedger(dbPath);
    const execution = createPublishingExecution(dbPath);
    const recovery = openRecoveryStore(dbPath);
    const item = ledger.enqueueArtifact({
      artifactRelativePath: artifactRel,
      artifactHash,
      title: "Tear Reel",
      caption: "Cap A",
      accountId: ACCOUNT.accountId,
    });
    if (!item) throw new Error("Failed to enqueue tear fixture item");
    return {
      root,
      projectRoot,
      artifactRoot,
      dbPath,
      artifactPath,
      originalBytes,
      ledger,
      execution,
      recovery,
      itemId: item.id,
      nextContainerId: 1000,
      nextMediaId: 9000,
      uploadCalls: 0,
      publishCalls: 0,
    };
  },
  close(app) {
    app.recovery.close();
    app.execution.close();
    app.ledger.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "approve") {
        app.ledger.approveItem(app.itemId, "2026-10-01T00:00:00Z");
        return { ok: true };
      }
      if (a.op === "editCaption") {
        app.ledger.updateCaption(app.itemId, a.caption);
        return { ok: true };
      }
      if (a.op === "reject") {
        app.ledger.rejectItem(app.itemId, "operator rejected");
        return { ok: true };
      }
      if (a.op === "retrySafe") {
        app.ledger.retryFailedItem(app.itemId);
        return { ok: true };
      }
      if (a.op === "runWorker") {
        // Restore original artifact before each worker run unless scenario mutates mid-upload.
        writeFileSync(app.artifactPath, app.originalBytes);
        const lock = await acquireWorkerLock(app.dbPath);
        try {
          const scenario = a.scenario;
          const client = {
            verifyAccount: async () => {
              await Promise.resolve();
              return { ok: true };
            },
            createContainer: async () => {
              await Promise.resolve();
              if (scenario === "createRejected") {
                throw Object.assign(new Error("Bad caption"), { ambiguous: false, code: "PROVIDER_ERROR" });
              }
              if (scenario === "createAmbiguous") {
                throw Object.assign(new Error("Timeout"), { ambiguous: true, code: "REQUEST_TIMEOUT" });
              }
              const id = String(++app.nextContainerId);
              return { id, uri: `https://rupload.facebook.com/ig-api-upload/v23.0/${id}` };
            },
            uploadVideo: async () => {
              await Promise.resolve();
              app.uploadCalls++;
              if (scenario === "uploadRejected") {
                throw Object.assign(new Error("Upload rejected"), { ambiguous: false, code: "PROVIDER_ERROR" });
              }
              if (scenario === "mutateArtifactMidUpload") {
                writeFileSync(app.artifactPath, "tampered-after-upload");
              }
              return { ok: true };
            },
            getContainerStatus: async () => {
              await Promise.resolve();
              if (scenario === "uploadPhaseError") {
                return { statusCode: "ERROR", uploadPhase: "error", processingPhase: "not_started" };
              }
              return { statusCode: "FINISHED", uploadPhase: "complete", processingPhase: "complete" };
            },
            publishContainer: async () => {
              await Promise.resolve();
              app.publishCalls++;
              if (scenario === "publishAmbiguous") {
                throw Object.assign(new Error("Publish timeout"), { ambiguous: true, code: "REQUEST_TIMEOUT" });
              }
              return { id: String(++app.nextMediaId) };
            },
          };
          const out = await runPublishingOnce({
            ledger: app.ledger,
            execution: app.execution,
            lock,
            client,
            config: {
              ...ACCOUNT,
              projectRoot: app.projectRoot,
              artifactRoot: app.artifactRoot,
            },
            itemId: app.itemId,
            now: () => "2026-10-02T00:00:00Z",
            sleep: async <T = void>() => undefined as T,
          });
          return { ok: true, status: out.status };
        } finally {
          await lock.release().catch(() => {});
        }
      }
      if (a.op === "recover") {
        writeFileSync(app.artifactPath, app.originalBytes);
        const lock = await acquireWorkerLock(app.dbPath);
        try {
          const inspection = await inspectRecovery({
            store: app.recovery,
            config: {
              ...ACCOUNT,
              projectRoot: app.projectRoot,
              artifactRoot: app.artifactRoot,
            },
            itemId: app.itemId,
            client: {
              verifyAccount: async () => ({ ok: true }),
              getContainerStatus: async () => ({
                statusCode: "ERROR",
                uploadPhase: "error",
                processingPhase: "not_started",
              }),
            },
          });
          if (!inspection.eligible || !("expected" in inspection)) {
            return { ok: false, status: inspection.reasonCode };
          }
          app.recovery.applyRecovery(inspection);
          return { ok: true, status: "recovered" };
        } finally {
          await lock.release().catch(() => {});
        }
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const db = openSqlite(app.dbPath, { readOnly: true });
    try {
      const item = app.ledger.getPublishingItem(app.itemId);
      if (!item) throw new Error(`Missing publishing item: ${app.itemId}`);
      const attempts = db
        .prepare("SELECT * FROM publishing_attempts WHERE item_id=? ORDER BY sequence ASC")
        .all(app.itemId) as {
        phase: string;
        error_code: string | null;
        safe_to_retry: number;
        container_id: string | null;
        media_id: string | null;
      }[];
      const latest = attempts.at(-1) ?? null;
      return {
        itemState: item.state,
        hasApprovedAt: Boolean(item.approvedAt),
        approvedCaption: item.approvedCaption,
        safeToRetry: item.safeToRetry,
        lockPresent: existsSync(`${app.dbPath}.worker-lock`),
        latestAttempt: latest
          ? {
              phase: latest.phase,
              errorCode: latest.error_code,
              safeToRetry: latest.safe_to_retry === 1,
              containerId: latest.container_id,
              mediaId: latest.media_id,
            }
          : null,
        publishedAttempts: attempts.filter((x) => x.phase === "published").length,
        uploadCalls: app.uploadCalls,
        publishCalls: app.publishCalls,
      };
    } finally {
      db.close();
    }
  },
});

export default test<Act, State, { pub: typeof pub }>({
  id: "publishing-worker",
  maxSteps: 14,
  concurrency: 2,
  hosts: { pub },
  state: () => ({ _unused: 0 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.pub;
    return [
      choice<Act>({ op: "approve" }, s.itemState === "queued" ? 4 : 1),
      choice<Act>({ op: "editCaption", caption: "Cap A" }),
      choice<Act>({ op: "editCaption", caption: "Cap B" }),
      choice<Act>({ op: "reject" }),
      choice<Act>({ op: "retrySafe" }, s.itemState === "failed" ? 3 : 1),
      choice<Act>({ op: "runWorker", scenario: "happy" }, s.itemState === "approved" ? 3 : 1),
      choice<Act>({ op: "runWorker", scenario: "createRejected" }),
      choice<Act>({ op: "runWorker", scenario: "createAmbiguous" }),
      choice<Act>({ op: "runWorker", scenario: "uploadRejected" }),
      choice<Act>({ op: "runWorker", scenario: "uploadPhaseError" }),
      choice<Act>({ op: "runWorker", scenario: "mutateArtifactMidUpload" }, 2),
      choice<Act>({ op: "runWorker", scenario: "publishAmbiguous" }),
      choice<Act>({ op: "recover" }, s.itemState === "failed" ? 3 : 1),
    ];
  },
  act(w, a) {
    w.hosts.pub.send(a);
  },
  check(w) {
    const s = w.snapshots.pub;

    // 1. No double publish
    assert(s.publishedAttempts <= 1, "no-double-publish", `Published ${s.publishedAttempts} times`);
    assert(s.publishCalls <= 1, "no-duplicate-publish-rpc", `publishContainer called ${s.publishCalls} times`);

    // 2. Worker lock never leaked at rest
    assert(!s.lockPresent, "no-leaked-worker-lock", "Worker lock left behind at rest");

    // 3. Item state agrees with latest attempt phase for active/terminal execution states
    if (["uploading", "container_created", "processing", "published", "unknown"].includes(s.itemState)) {
      assert(s.latestAttempt !== null, "active-state-has-attempt", `No attempt in state=${s.itemState}`);
      assert(
        s.itemState === PHASE_TO_ITEM_STATE[s.latestAttempt!.phase],
        "item-attempt-agreement",
        `Item state ${s.itemState} != attempt phase ${s.latestAttempt!.phase}`,
      );
    }

    // 4. After bytes have been uploaded to Instagram (containerId exists & ARTIFACT_CHANGED),
    // generic safeToRetry must NOT be enabled automatically without recovery/operator confirmation.
    if (s.latestAttempt?.errorCode === "ARTIFACT_CHANGED" && s.latestAttempt.containerId) {
      assert(
        !s.safeToRetry && !s.latestAttempt.safeToRetry,
        "artifact-changed-after-upload-not-safe-to-retry",
        `ARTIFACT_CHANGED after upload to container ${s.latestAttempt.containerId} marked safeToRetry=true`,
      );
    }

    // 5. Rejected items should not retain stale approval snapshots
    if (s.itemState === "rejected") {
      assert(
        !s.hasApprovedAt && s.approvedCaption === null,
        "rejected-clears-approval-snapshot",
        `Rejected item still retains approval snapshot (hasApprovedAt=${s.hasApprovedAt}, approvedCaption=${s.approvedCaption})`,
      );
    }
  },
});
