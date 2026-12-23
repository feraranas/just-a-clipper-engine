import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "./sqlite-open.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { acquireWorkerLock, createPublishingExecution } from "./publishing-execution.mjs";
import { runPublishingOnce } from "./publishing-worker.mjs";
import { dispatchPass, runDispatcherCli } from "./publishing-dispatcher.mjs";

type ItemKey = "dueA" | "dueB" | "future" | "otherAccount";

type Act =
  | { op: "approve"; key: ItemKey }
  | { op: "reject"; key: ItemKey }
  | { op: "editCaption"; key: ItemKey; caption: string }
  | { op: "dispatch"; abortAfterFirst: boolean }
  | { op: "advanceClock" }
  | { op: "runOfflineCli" };

interface Snap {
  nowIso: string;
  clockAdvanced: boolean;
  lockPresent: boolean;
  publishCallsByKey: Record<ItemKey, number>;
  dispatchedByKey: Record<ItemKey, number>;
  itemStates: Record<ItemKey, string>;
  abortedStillDispatchedSecond: boolean;
  offlineCliStarted: boolean;
}

interface State {
  _unused: number;
}

interface App {
  root: string;
  projectRoot: string;
  artifactRoot: string;
  dbPath: string;
  ledger: ReturnType<typeof createPublishingLedger>;
  execution: ReturnType<typeof createPublishingExecution>;
  ids: Record<ItemKey, string>;
  keyById: Record<string, ItemKey>;
  clockAdvanced: boolean;
  nextContainerId: number;
  nextMediaId: number;
  publishCallsByKey: Record<ItemKey, number>;
  dispatchedByKey: Record<ItemKey, number>;
  abortedStillDispatchedSecond: boolean;
  offlineCliStarted: boolean;
}

const ACCOUNT = {
  accountId: "17841400000001",
  pageId: "10000000000001",
  username: "tear_dispatcher_account",
};
const OTHER_ACCOUNT_ID = "17841499999999";
const T0 = "2026-11-06T12:00:00.000Z";
const T_DUE = "2026-11-06T11:00:00.000Z";
const T_FUTURE = "2026-11-07T12:00:00.000Z";
const T_AFTER_FUTURE = "2026-11-08T12:00:00.000Z";

const disp = host<App, Act, { ok: boolean; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-pub-dispatch-"));
    const projectRoot = join(root, "repo");
    const artifactRoot = join(root, "data");
    mkdirSync(join(projectRoot, "out", "reels"), { recursive: true });
    mkdirSync(artifactRoot, { recursive: true });
    const dbPath = join(artifactRoot, "instagram-publishing.sqlite");
    const ledger = createPublishingLedger(dbPath);
    const execution = createPublishingExecution(dbPath);

    const makeItem = (name: string, accountId: string) => {
      const rel = `out/reels/${name}.mp4`;
      const bytes = `valid-mp4-${name}`;
      writeFileSync(join(projectRoot, rel), bytes);
      const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      const item = ledger.enqueueArtifact({
        artifactRelativePath: rel,
        artifactHash: hash,
        title: `Reel ${name}`,
        caption: `Caption ${name}`,
        accountId,
      });
      if (!item) throw new Error(`Failed to enqueue ${name}`);
      return item.id;
    };

    const ids: Record<ItemKey, string> = {
      dueA: makeItem("dueA", ACCOUNT.accountId),
      dueB: makeItem("dueB", ACCOUNT.accountId),
      future: makeItem("future", ACCOUNT.accountId),
      otherAccount: makeItem("otherAccount", OTHER_ACCOUNT_ID),
    };
    const keyById = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k as ItemKey])) as Record<string, ItemKey>;

    return {
      root,
      projectRoot,
      artifactRoot,
      dbPath,
      ledger,
      execution,
      ids,
      keyById,
      clockAdvanced: false,
      nextContainerId: 3000,
      nextMediaId: 7000,
      publishCallsByKey: { dueA: 0, dueB: 0, future: 0, otherAccount: 0 },
      dispatchedByKey: { dueA: 0, dueB: 0, future: 0, otherAccount: 0 },
      abortedStillDispatchedSecond: false,
      offlineCliStarted: false,
    };
  },
  close(app) {
    app.execution.close();
    app.ledger.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "approve") {
        const scheduledAt = a.key === "future" ? T_FUTURE : T_DUE;
        app.ledger.approveItem(app.ids[a.key], scheduledAt);
        return { ok: true };
      }
      if (a.op === "reject") {
        app.ledger.rejectItem(app.ids[a.key], "operator rejected");
        return { ok: true };
      }
      if (a.op === "editCaption") {
        app.ledger.updateCaption(app.ids[a.key], a.caption);
        return { ok: true };
      }
      if (a.op === "advanceClock") {
        app.clockAdvanced = true;
        return { ok: true };
      }
      if (a.op === "runOfflineCli") {
        const controller = new AbortController();
        const messages: { status?: string; errorCode?: string }[] = [];
        // Abort quickly if the dispatcher mistakenly starts its polling loop.
        const timer = setTimeout(() => controller.abort(), 50);
        try {
          const exitCode = await runDispatcherCli(["--live"], {
            environment: {
              AUDIOGRAM_DATA_ROOT: app.artifactRoot,
              AUDIOGRAM_VERIFY_OFFLINE: "1",
              INSTAGRAM_ACCOUNT_ID: ACCOUNT.accountId,
              INSTAGRAM_PAGE_ID: ACCOUNT.pageId,
              INSTAGRAM_USERNAME: ACCOUNT.username,
              INSTAGRAM_PAGE_ACCESS_TOKEN: "test-token",
            },
            signal: controller.signal,
            output: (v) => {
              messages.push(v);
              if (v?.status === "dispatcher_started") controller.abort();
            },
          });
          if (exitCode === 0 || messages.some((m) => m.status === "dispatcher_started")) {
            app.offlineCliStarted = true;
          }
        } finally {
          clearTimeout(timer);
        }
        return { ok: !app.offlineCliStarted };
      }
      if (a.op === "dispatch") {
        const controller = new AbortController();
        let ranInThisPass = 0;
        const nowIso = () => (app.clockAdvanced ? T_AFTER_FUTURE : T0);
        await dispatchPass({
          list: () =>
            app.ledger.getQueue({
              states: ["approved", "uploading", "container_created", "processing"],
              accountId: ACCOUNT.accountId,
            }),
          accountId: ACCOUNT.accountId,
          now: nowIso,
          signal: controller.signal,
          run: async (itemId: string) => {
            const key = app.keyById[itemId];
            if (a.abortAfterFirst && ranInThisPass >= 1) {
              app.abortedStillDispatchedSecond = true;
            }
            ranInThisPass++;
            app.dispatchedByKey[key]++;
            if (a.abortAfterFirst) {
              controller.abort();
            }
            const lock = await acquireWorkerLock(app.dbPath);
            try {
              const client = {
                verifyAccount: async () => {
                  await Promise.resolve();
                  return { ok: true };
                },
                createContainer: async () => {
                  await Promise.resolve();
                  const id = String(++app.nextContainerId);
                  return { id, uri: `https://rupload.facebook.com/ig-api-upload/v23.0/${id}` };
                },
                uploadVideo: async () => {
                  await Promise.resolve();
                  return { ok: true };
                },
                getContainerStatus: async () => {
                  await Promise.resolve();
                  return { statusCode: "FINISHED", uploadPhase: "complete", processingPhase: "complete" };
                },
                publishContainer: async () => {
                  await Promise.resolve();
                  app.publishCallsByKey[key]++;
                  return { id: String(++app.nextMediaId) };
                },
              };
              return await runPublishingOnce({
                ledger: app.ledger,
                execution: app.execution,
                lock,
                client,
                config: { ...ACCOUNT, projectRoot: app.projectRoot, artifactRoot: app.artifactRoot },
                itemId,
                now: nowIso,
                sleep: async <T = void>() => undefined as T,
              });
            } finally {
              await lock.release().catch(() => {});
            }
          },
        });
        return { ok: true };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const db = openSqlite(app.dbPath, { readOnly: true });
    try {
      const stateOf = (key: ItemKey) => {
        const row = db.prepare("SELECT state FROM publishing_items WHERE id=?").get(app.ids[key]) as { state: string };
        return row.state;
      };
      return {
        nowIso: app.clockAdvanced ? T_AFTER_FUTURE : T0,
        clockAdvanced: app.clockAdvanced,
        lockPresent: existsSync(`${app.dbPath}.worker-lock`),
        publishCallsByKey: { ...app.publishCallsByKey },
        dispatchedByKey: { ...app.dispatchedByKey },
        itemStates: {
          dueA: stateOf("dueA"),
          dueB: stateOf("dueB"),
          future: stateOf("future"),
          otherAccount: stateOf("otherAccount"),
        },
        abortedStillDispatchedSecond: app.abortedStillDispatchedSecond,
        offlineCliStarted: app.offlineCliStarted,
      };
    } finally {
      db.close();
    }
  },
});

export default test<Act, State, { disp: typeof disp }>({
  id: "publishing-dispatcher",
  maxSteps: 12,
  concurrency: 2,
  hosts: { disp },
  state: () => ({ _unused: 0 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.disp;
    return [
      choice<Act>({ op: "approve", key: "dueA" }, s.itemStates.dueA === "queued" ? 4 : 1),
      choice<Act>({ op: "approve", key: "dueB" }, s.itemStates.dueB === "queued" ? 4 : 1),
      choice<Act>({ op: "approve", key: "future" }, s.itemStates.future === "queued" ? 3 : 1),
      choice<Act>({ op: "approve", key: "otherAccount" }, s.itemStates.otherAccount === "queued" ? 2 : 1),
      choice<Act>({ op: "reject", key: "dueA" }),
      choice<Act>({ op: "reject", key: "dueB" }),
      choice<Act>({ op: "editCaption", key: "dueA", caption: "Edited A" }),
      choice<Act>({ op: "dispatch", abortAfterFirst: false }, 4),
      choice<Act>({ op: "dispatch", abortAfterFirst: true }, 2),
      choice<Act>({ op: "advanceClock" }),
      choice<Act>({ op: "runOfflineCli" }, 2),
    ];
  },
  act(w, a) {
    w.hosts.disp.send(a);
  },
  check(w) {
    const s = w.snapshots.disp;

    // 1. Future item is never dispatched before its scheduled time
    if (!s.clockAdvanced) {
      assert(
        s.dispatchedByKey.future === 0 && s.publishCallsByKey.future === 0,
        "no-future-item-dispatched",
        `Future item dispatched early (dispatched=${s.dispatchedByKey.future}, publishCalls=${s.publishCallsByKey.future})`,
      );
    }

    // 2. Other-account item is never dispatched
    assert(
      s.dispatchedByKey.otherAccount === 0 && s.publishCallsByKey.otherAccount === 0,
      "no-other-account-dispatched",
      `Other-account item dispatched (dispatched=${s.dispatchedByKey.otherAccount})`,
    );

    // 3. No item is published more than once even under concurrent dispatch passes
    for (const key of ["dueA", "dueB", "future", "otherAccount"] as ItemKey[]) {
      assert(
        s.publishCallsByKey[key] <= 1,
        "no-double-publish-per-item",
        `Item ${key} published ${s.publishCallsByKey[key]} times`,
      );
    }

    // 4. Aborting signal during an item prevents remaining items in the pass from running
    assert(
      !s.abortedStillDispatchedSecond,
      "abort-stops-remaining-items",
      "dispatchPass started a second item after AbortSignal aborted",
    );

    // 5. Worker lock never leaked at rest
    assert(!s.lockPresent, "no-leaked-worker-lock", "Worker lock left behind at rest");

    // 6. AUDIOGRAM_VERIFY_OFFLINE=1 blocks live dispatcher CLI before starting
    assert(
      !s.offlineCliStarted,
      "offline-guard-blocks-live-dispatcher",
      "runDispatcherCli(['--live']) started despite AUDIOGRAM_VERIFY_OFFLINE=1",
    );
  },
});
