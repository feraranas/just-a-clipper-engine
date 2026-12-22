import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingExecution, acquireWorkerLock } from "./publishing-execution.mjs";
import { createPublishingServer } from "./publishing-server.mjs";
import { runPublishingOnce } from "./publishing-worker.mjs";

type Act =
  | { op: "httpApprove" }
  | { op: "httpCaption"; caption: "Cap A" | "Cap B" }
  | { op: "httpReject" }
  | { op: "httpRetry" }
  | { op: "httpVerifyPublished" }
  | { op: "runWorker"; failCreate: boolean };

interface Snap {
  itemState: string;
  caption: string;
  approvedCaption: string | null;
  hasApprovedAt: boolean;
  safeToRetry: boolean;
  publishCalls: number;
  lastStatuses: number[];
}

interface State {
  unexpected5xx: number;
}

interface App {
  root: string;
  projectRoot: string;
  artifactRoot: string;
  dbPath: string;
  ledger: ReturnType<typeof createPublishingLedger>;
  execution: ReturnType<typeof createPublishingExecution>;
  server: ReturnType<typeof createPublishingServer>;
  baseUrl: string;
  itemId: string;
  publishCalls: number;
  lastStatuses: number[];
}

const ACCOUNT = {
  accountId: "17841400000001",
  pageId: "10000000000001",
  username: "tear_http_account",
};

const serverHost = host<App, Act, { ok: boolean; status: number; state?: string }, Snap>({
  async open() {
    const root = mkdtempSync(join(tmpdir(), "tear-pub-http-"));
    const projectRoot = join(root, "repo");
    const artifactRoot = join(root, "data");
    mkdirSync(join(projectRoot, "out", "reels"), { recursive: true });
    mkdirSync(artifactRoot, { recursive: true });
    const artifactRel = "out/reels/sample.mp4";
    const bytes = "http-mp4-fixture-bytes";
    writeFileSync(join(projectRoot, artifactRel), bytes);
    const artifactHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const dbPath = join(artifactRoot, "publishing.sqlite");
    const ledger = createPublishingLedger(dbPath);
    const execution = createPublishingExecution(dbPath);
    const item = ledger.enqueueArtifact({
      artifactRelativePath: artifactRel,
      artifactHash,
      title: "HTTP Tear Reel",
      caption: "Cap A",
      accountId: ACCOUNT.accountId,
    });
    if (!item) throw new Error("Failed to enqueue item");
    const server = createPublishingServer({
      projectRoot,
      ledger,
      artifactRoot,
      debugReader: undefined,
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return {
      root,
      projectRoot,
      artifactRoot,
      dbPath,
      ledger,
      execution,
      server,
      baseUrl: `http://127.0.0.1:${addr.port}`,
      itemId: item.id,
      publishCalls: 0,
      lastStatuses: [],
    };
  },
  async close(app) {
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    app.execution.close();
    app.ledger.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    const post = async (endpoint: string, body: Record<string, unknown>) => {
      const res = await fetch(`${app.baseUrl}/api/items/${app.itemId}/${endpoint}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { item?: { state: string } };
      app.lastStatuses.push(res.status);
      return { ok: res.ok, status: res.status, state: data.item?.state };
    };

    if (a.op === "httpApprove") {
      return post("approve", { scheduledAt: "2026-10-01T00:00:00Z" });
    }
    if (a.op === "httpCaption") {
      return post("caption", { caption: a.caption });
    }
    if (a.op === "httpReject") {
      return post("reject", { reason: "operator rejected via HTTP" });
    }
    if (a.op === "httpRetry") {
      return post("retry", {});
    }
    if (a.op === "httpVerifyPublished") {
      return post("verify-published", {});
    }
    if (a.op === "runWorker") {
      let lock: Awaited<ReturnType<typeof acquireWorkerLock>> | null = null;
      try {
        lock = await acquireWorkerLock(app.dbPath);
        const out = await runPublishingOnce({
          ledger: app.ledger,
          execution: app.execution,
          lock,
          client: {
            verifyAccount: async () => {
              await Promise.resolve();
              return { ok: true };
            },
            createContainer: async () => {
              await Promise.resolve();
              if (a.failCreate) {
                throw Object.assign(new Error("Rejected"), { ambiguous: false, code: "PROVIDER_ERROR" });
              }
              return { id: "c-1", uri: "https://rupload.facebook.com/ig-api-upload/v23.0/c-1" };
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
              app.publishCalls++;
              return { id: "m-1" };
            },
          },
          config: {
            ...ACCOUNT,
            projectRoot: app.projectRoot,
            artifactRoot: app.artifactRoot,
          },
          itemId: app.itemId,
          now: () => "2026-10-02T00:00:00Z",
          sleep: async <T = void>() => undefined as T,
        });
        return { ok: true, status: 200, state: out.status };
      } catch {
        return { ok: false, status: 409 };
      } finally {
        await lock?.release().catch(() => {});
      }
    }
    return { ok: true, status: 200 };
  },
  observe(app) {
    const item = app.ledger.getPublishingItem(app.itemId);
    if (!item) throw new Error("Missing publishing item");
    const lastStatuses = app.lastStatuses.slice();
    app.lastStatuses.length = 0;
    return {
      itemState: item.state,
      caption: item.caption,
      approvedCaption: item.approvedCaption,
      hasApprovedAt: Boolean(item.approvedAt),
      safeToRetry: item.safeToRetry,
      publishCalls: app.publishCalls,
      lastStatuses,
    };
  },
});

export default test<Act, State, { srv: typeof serverHost }>({
  id: "publishing-server",
  maxSteps: 12,
  concurrency: 2,
  hosts: { srv: serverHost },
  state: () => ({ unexpected5xx: 0 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.srv;
    return [
      choice<Act>({ op: "httpApprove" }, s.itemState === "queued" ? 4 : 2),
      choice<Act>({ op: "httpCaption", caption: "Cap A" }, 2),
      choice<Act>({ op: "httpCaption", caption: "Cap B" }, 2),
      choice<Act>({ op: "httpReject" }, 2),
      choice<Act>({ op: "httpRetry" }, s.itemState === "failed" ? 4 : 1),
      choice<Act>({ op: "httpVerifyPublished" }, 1),
      choice<Act>({ op: "runWorker", failCreate: false }, s.itemState === "approved" ? 4 : 1),
      choice<Act>({ op: "runWorker", failCreate: true }, s.itemState === "approved" ? 3 : 1),
    ];
  },
  act(w, a) {
    w.hosts.srv.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as { status?: number } | null;
    if (sent.action.op !== "runWorker" && r?.status && r.status >= 500) {
      w.state.unexpected5xx++;
    }
  },
  check(w) {
    const s = w.snapshots.srv;

    // 1. No HTTP 5xx under concurrent API + worker traffic
    assert(w.state.unexpected5xx === 0, "no-http-5xx", `Saw ${w.state.unexpected5xx} HTTP 5xx responses`);
    for (const code of s.lastStatuses) {
      assert(code === 200 || code === 409, "http-status-200-or-409", `Unexpected HTTP status ${code}`);
    }

    // 2. No double publish
    assert(s.publishCalls <= 1, "no-double-publish", `Published ${s.publishCalls} times`);

    // 3. Approved / published caption matches item caption
    if (s.itemState === "approved" || s.itemState === "published") {
      assert(
        s.approvedCaption === s.caption && s.hasApprovedAt,
        "approval-matches-caption",
        `State ${s.itemState} has mismatched approval (caption=${s.caption}, approvedCaption=${s.approvedCaption})`,
      );
    }

    // 4. Rejected clears approval snapshot
    if (s.itemState === "rejected") {
      assert(
        !s.hasApprovedAt && s.approvedCaption === null,
        "rejected-clears-approval",
        "Rejected item retained approval snapshot",
      );
    }
  },
});
