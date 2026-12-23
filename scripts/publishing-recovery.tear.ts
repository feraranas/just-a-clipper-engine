import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "./sqlite-open.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { acquireWorkerLock, createPublishingExecution } from "./publishing-execution.mjs";
import { openRecoveryStore, readPublishingHistory } from "./publishing-recovery-store.mjs";
import { inspectRecovery } from "./publishing-recovery.mjs";
import { runRecoveryCli } from "./publishing-recover.mjs";

type DiagMode = "uploadError" | "processingError" | "published";

type Act =
  | { op: "failLegacyUpload" }
  | { op: "failUploadRejected" }
  | { op: "inspect"; mode: DiagMode }
  | { op: "applyCached" }
  | { op: "editCaption"; caption: "Cap A" | "Cap B" }
  | { op: "reject" }
  | { op: "reapprove" }
  | { op: "beginReplacement" }
  | { op: "publishCurrent" }
  | { op: "cliApply"; offline: boolean };

interface Snap {
  itemState: string;
  approvalDecision: string | null;
  approvedAt: string | null;
  approvedCaption: string | null;
  approvedArtifactHash: string | null;
  scheduledAt: string | null;
  containerId: string | null;
  mediaId: string | null;
  safeToRetry: number;
  lockPresent: boolean;
  recoveryCount: number;
  duplicateOldAttempts: number;
  recoveries: {
    id: string;
    oldAttemptId: string;
    containerId: string;
    observedAt: string;
    replacementAttemptId: string | null;
  }[];
  attemptIds: string[];
  attemptPhases: Record<string, string>;
  historyError: string | null;
  historyMatchesRecoveries: boolean;
  offlineCliAllowed: boolean;
  recoveredWhenPublished: boolean;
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
  cachedInspection: Awaited<ReturnType<typeof inspectRecovery>> | null;
  offlineCliAllowed: boolean;
  recoveredWhenPublished: boolean;
}

const ACCOUNT = {
  accountId: "17841400000001",
  pageId: "10000000000001",
  username: "tear_recovery_account",
};

const diagFor = (mode: DiagMode) => {
  if (mode === "uploadError") {
    return { statusCode: "ERROR", uploadPhase: "error", processingPhase: "not_started" };
  }
  if (mode === "processingError") {
    return { statusCode: "ERROR", uploadPhase: "complete", processingPhase: "error" };
  }
  return { statusCode: "PUBLISHED", uploadPhase: "complete", processingPhase: "complete" };
};

const rec = host<App, Act, { ok: boolean; reason?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-pub-recovery-"));
    const projectRoot = join(root, "repo");
    const artifactRoot = join(root, "data");
    mkdirSync(join(projectRoot, "out", "reels"), { recursive: true });
    mkdirSync(artifactRoot, { recursive: true });
    const artifactRel = "out/reels/sample.mp4";
    const artifactPath = join(projectRoot, artifactRel);
    const originalBytes = "valid-recovery-mp4-bytes";
    writeFileSync(artifactPath, originalBytes);
    const artifactHash = `sha256:${createHash("sha256").update(originalBytes).digest("hex")}`;
    const dbPath = join(artifactRoot, "publishing.sqlite");
    const ledger = createPublishingLedger(dbPath);
    const execution = createPublishingExecution(dbPath);
    const recovery = openRecoveryStore(dbPath);
    const item = ledger.enqueueArtifact({
      artifactRelativePath: artifactRel,
      artifactHash,
      title: "Recovery Reel",
      caption: "Cap A",
      accountId: ACCOUNT.accountId,
    });
    if (!item) throw new Error("Failed to enqueue fixture item");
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
      nextContainerId: 2000,
      nextMediaId: 8000,
      cachedInspection: null,
      offlineCliAllowed: false,
      recoveredWhenPublished: false,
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
      const startAttemptToUploadRequested = () => {
        const current = app.ledger.getPublishingItem(app.itemId);
        if (!current) throw new Error("missing item");
        let attemptId: string;
        if (current.state === "uploading") {
          const existing = app.execution.getAttempt(app.itemId);
          if (!existing || existing.phase !== "claimed") {
            throw new Error(`cannot advance in phase ${existing?.phase}`);
          }
          attemptId = existing.id;
        } else {
          if (current.state === "queued") {
            app.ledger.approveItem(app.itemId, "2026-10-01T00:00:00Z");
          }
          const afterApprove = app.ledger.getPublishingItem(app.itemId);
          if (afterApprove?.state !== "approved") throw new Error(`cannot start in state ${afterApprove?.state}`);
          app.ledger.claimDueApprovedItem("2026-10-06T00:00:00Z", {
            accountId: ACCOUNT.accountId,
            itemId: app.itemId,
          });
          attemptId = app.execution.beginAttempt(app.itemId);
        }
        app.execution.checkpoint(attemptId, "create_requested");
        const containerId = String(++app.nextContainerId);
        app.execution.checkpoint(attemptId, "container_created", {
          containerId,
          uploadUri: `https://rupload.facebook.com/ig-api-upload/v23.0/${containerId}`,
        });
        app.execution.checkpoint(attemptId, "upload_requested");
        return attemptId;
      };

      if (a.op === "failLegacyUpload") {
        startAttemptToUploadRequested();
        return { ok: true };
      }

      if (a.op === "failUploadRejected") {
        const attemptId = startAttemptToUploadRequested();
        app.execution.checkpoint(attemptId, "failed", {
          errorCode: "UPLOAD_REJECTED",
          safeToRetry: false,
        });
        return { ok: true };
      }

      if (a.op === "inspect") {
        const inspection = await inspectRecovery({
          store: app.recovery,
          config: { ...ACCOUNT, projectRoot: app.projectRoot, artifactRoot: app.artifactRoot },
          itemId: app.itemId,
          client: {
            verifyAccount: async () => {
              await Promise.resolve();
              return { ok: true };
            },
            getContainerStatus: async () => {
              await Promise.resolve();
              return diagFor(a.mode);
            },
          },
        });
        if (inspection.eligible) {
          app.cachedInspection = inspection;
        }
        return { ok: inspection.eligible, reason: inspection.reasonCode };
      }

      if (a.op === "applyCached") {
        if (!app.cachedInspection || !("expected" in app.cachedInspection)) {
          return { ok: false, reason: "NO_CACHED_INSPECTION" };
        }
        const before = app.ledger.getPublishingItem(app.itemId);
        const wasPublished = Boolean(before?.mediaId || before?.publishedAt || before?.state === "published");
        app.recovery.applyRecovery(app.cachedInspection);
        if (wasPublished) app.recoveredWhenPublished = true;
        return { ok: true };
      }

      if (a.op === "editCaption") {
        app.ledger.updateCaption(app.itemId, a.caption);
        return { ok: true };
      }

      if (a.op === "reject") {
        app.ledger.rejectItem(app.itemId, "rejected");
        return { ok: true };
      }

      if (a.op === "reapprove") {
        app.ledger.approveItem(app.itemId, "2026-10-05T00:00:00Z");
        return { ok: true };
      }

      if (a.op === "beginReplacement") {
        const lock = await acquireWorkerLock(app.dbPath);
        try {
          app.ledger.claimDueApprovedItem("2026-10-06T00:00:00Z", {
            accountId: ACCOUNT.accountId,
            itemId: app.itemId,
          });
          app.execution.beginAttempt(app.itemId);
          return { ok: true };
        } finally {
          await lock.release().catch(() => {});
        }
      }

      if (a.op === "publishCurrent") {
        const attempt = app.execution.getAttempt(app.itemId);
        if (!attempt) return { ok: false, reason: "NO_ATTEMPT" };
        if (attempt.phase === "claimed") {
          app.execution.checkpoint(attempt.id, "create_requested");
          const containerId = String(++app.nextContainerId);
          app.execution.checkpoint(attempt.id, "container_created", {
            containerId,
            uploadUri: `https://rupload.facebook.com/ig-api-upload/v23.0/${containerId}`,
          });
          app.execution.checkpoint(attempt.id, "upload_requested");
        }
        const cur = app.execution.getAttempt(app.itemId);
        if (cur?.phase === "upload_requested") {
          app.execution.checkpoint(cur.id, "processing");
          app.execution.checkpoint(cur.id, "publish_requested");
          app.execution.checkpoint(cur.id, "published", { mediaId: String(++app.nextMediaId) });
          return { ok: true };
        }
        return { ok: false, reason: "PHASE_NOT_PUBLISHABLE" };
      }

      if (a.op === "cliApply") {
        const latest = app.execution.getAttempt(app.itemId);
        if (!latest?.containerId) return { ok: false, reason: "NO_CONTAINER" };
        const messages: unknown[] = [];
        const code = await runRecoveryCli(
          [
            "--db",
            app.dbPath,
            "--project-root",
            app.projectRoot,
            "--item",
            app.itemId,
            "--apply",
            "--expected-attempt",
            latest.id,
            "--expected-container",
            latest.containerId,
          ],
          {
            environment: {
              AUDIOGRAM_DATA_ROOT: app.artifactRoot,
              INSTAGRAM_ACCOUNT_ID: ACCOUNT.accountId,
              INSTAGRAM_PAGE_ID: ACCOUNT.pageId,
              INSTAGRAM_USERNAME: ACCOUNT.username,
              INSTAGRAM_PAGE_ACCESS_TOKEN: "test-token",
              ...(a.offline ? { AUDIOGRAM_VERIFY_OFFLINE: "1" } : {}),
            },
            output: (v) => messages.push(v),
            makeClient: (() => ({
              verifyAccount: async () => ({ ok: true }),
              getContainerStatus: async () => diagFor("uploadError"),
            })) as never,
          },
        );
        if (a.offline && code === 0) {
          app.offlineCliAllowed = true;
        }
        return { ok: code === 0 };
      }

      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const db = openSqlite(app.dbPath, { readOnly: true });
    try {
      const item = db.prepare("SELECT * FROM publishing_items WHERE id=?").get(app.itemId) as Record<string, unknown>;
      const attempts = db
        .prepare("SELECT id, phase FROM publishing_attempts WHERE item_id=? ORDER BY sequence ASC")
        .all(app.itemId) as { id: string; phase: string }[];
      const tables = new Set(
        (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name),
      );
      const recoveries = tables.has("publishing_recoveries")
        ? (db
            .prepare(
              "SELECT id, old_attempt_id, container_id, observed_at, replacement_attempt_id FROM publishing_recoveries WHERE item_id=?",
            )
            .all(app.itemId) as {
            id: string;
            old_attempt_id: string;
            container_id: string;
            observed_at: string;
            replacement_attempt_id: string | null;
          }[])
        : [];

      const byOldAttempt = new Map<string, number>();
      for (const r of recoveries) {
        byOldAttempt.set(r.old_attempt_id, (byOldAttempt.get(r.old_attempt_id) ?? 0) + 1);
      }
      const duplicateOldAttempts = [...byOldAttempt.values()].filter((c) => c > 1).length;

      let historyError: string | null = null;
      let historyMatchesRecoveries = true;
      try {
        const history = readPublishingHistory(app.dbPath, app.itemId);
        const recMap = new Map(recoveries.map((r) => [r.old_attempt_id, r.observed_at]));
        for (const entry of history) {
          const expectedObserved = recMap.get(String(entry.attemptId)) ?? null;
          if (entry.recoveredAt !== expectedObserved) {
            historyMatchesRecoveries = false;
          }
        }
      } catch (error) {
        historyError = error instanceof Error ? error.message : String(error);
      }

      return {
        itemState: String(item.state),
        approvalDecision: (item.approval_decision as string | null) ?? null,
        approvedAt: (item.approved_at as string | null) ?? null,
        approvedCaption: (item.approved_caption as string | null) ?? null,
        approvedArtifactHash: (item.approved_artifact_hash as string | null) ?? null,
        scheduledAt: (item.scheduled_at as string | null) ?? null,
        containerId: (item.container_id as string | null) ?? null,
        mediaId: (item.media_id as string | null) ?? null,
        safeToRetry: Number(item.safe_to_retry ?? 0),
        lockPresent: existsSync(`${app.dbPath}.worker-lock`),
        recoveryCount: recoveries.length,
        duplicateOldAttempts,
        recoveries: recoveries.map((r) => ({
          id: r.id,
          oldAttemptId: r.old_attempt_id,
          containerId: r.container_id,
          observedAt: r.observed_at,
          replacementAttemptId: r.replacement_attempt_id,
        })),
        attemptIds: attempts.map((a) => a.id),
        attemptPhases: Object.fromEntries(attempts.map((a) => [a.id, a.phase])),
        historyError,
        historyMatchesRecoveries,
        offlineCliAllowed: app.offlineCliAllowed,
        recoveredWhenPublished: app.recoveredWhenPublished,
      };
    } finally {
      db.close();
    }
  },
});

export default test<Act, State, { rec: typeof rec }>({
  id: "publishing-recovery",
  maxSteps: 14,
  concurrency: 2,
  hosts: { rec },
  state: () => ({ _unused: 0 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.rec;
    return [
      choice<Act>({ op: "failLegacyUpload" }, s.itemState === "queued" && s.attemptIds.length === 0 ? 4 : 1),
      choice<Act>({ op: "failUploadRejected" }, s.itemState === "queued" && s.attemptIds.length === 0 ? 4 : 1),
      choice<Act>({ op: "inspect", mode: "uploadError" }, ["container_created", "failed"].includes(s.itemState) ? 4 : 1),
      choice<Act>({ op: "inspect", mode: "processingError" }),
      choice<Act>({ op: "inspect", mode: "published" }),
      choice<Act>({ op: "applyCached" }, 3),
      choice<Act>({ op: "cliApply", offline: false }, ["container_created", "failed"].includes(s.itemState) ? 3 : 1),
      choice<Act>({ op: "cliApply", offline: true }),
      choice<Act>({ op: "editCaption", caption: "Cap A" }),
      choice<Act>({ op: "editCaption", caption: "Cap B" }),
      choice<Act>({ op: "reject" }),
      choice<Act>({ op: "reapprove" }, s.itemState === "queued" && s.recoveryCount > 0 ? 4 : 1),
      choice<Act>({ op: "beginReplacement" }, s.itemState === "approved" ? 4 : 1),
      choice<Act>({ op: "publishCurrent" }, ["uploading", "container_created"].includes(s.itemState) ? 2 : 1),
    ];
  },
  act(w, a) {
    w.hosts.rec.send(a);
  },
  check(w) {
    const s = w.snapshots.rec;

    // 1. At most one recovery record per old attempt
    assert(
      s.duplicateOldAttempts === 0,
      "at-most-one-recovery-per-attempt",
      `Found ${s.duplicateOldAttempts} old_attempt_id(s) with multiple recoveries`,
    );

    // 2. Never recover a published item
    assert(!s.recoveredWhenPublished, "no-recovery-when-published", "Recovery succeeded on an already-published item");

    // 3. Offline guard always blocks publishing-recover --apply
    assert(!s.offlineCliAllowed, "offline-guard-blocks-recovery-apply", "runRecoveryCli --apply succeeded under AUDIOGRAM_VERIFY_OFFLINE=1");

    // 4. Worker lock is never leaked at rest
    assert(!s.lockPresent, "no-leaked-worker-lock", "Worker lock left behind at rest");

    // 5. After recovery resets item to queued, all approval & container snapshots are cleared
    if (s.itemState === "queued" && s.recoveryCount > 0) {
      assert(
        s.approvalDecision === null &&
          s.approvedAt === null &&
          s.approvedCaption === null &&
          s.approvedArtifactHash === null &&
          s.scheduledAt === null &&
          s.containerId === null &&
          s.mediaId === null &&
          s.safeToRetry === 0,
        "recovered-item-clears-approval",
        `Recovered queued item retained stale fields: decision=${s.approvalDecision}, container=${s.containerId}, safeToRetry=${s.safeToRetry}`,
      );
    }

    // 6. Every recovery links to a failed old attempt and at most one distinct replacement attempt
    const replacements = new Set<string>();
    for (const r of s.recoveries) {
      assert(
        s.attemptPhases[r.oldAttemptId] === "failed",
        "recovered-old-attempt-is-failed",
        `Recovered old attempt ${r.oldAttemptId} has phase=${s.attemptPhases[r.oldAttemptId]}`,
      );
      if (r.replacementAttemptId) {
        assert(
          s.attemptIds.includes(r.replacementAttemptId),
          "replacement-attempt-exists",
          `Replacement attempt ${r.replacementAttemptId} missing from publishing_attempts`,
        );
        assert(
          !replacements.has(r.replacementAttemptId),
          "replacement-attempt-unique",
          `Replacement attempt ${r.replacementAttemptId} linked to multiple recoveries`,
        );
        replacements.add(r.replacementAttemptId);
      }
    }

    // 7. History view is readable and agrees with publishing_recoveries
    assert(s.historyError === null, "history-readable", `readPublishingHistory threw: ${s.historyError}`);
    assert(s.historyMatchesRecoveries, "history-agrees-with-recoveries", "readPublishingHistory.recoveredAt diverged from publishing_recoveries");
  },
});
