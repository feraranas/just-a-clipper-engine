import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { storeArtifact } from "./artifact-store.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingServer } from "./publishing-server.mjs";
import { runStudioPreflight } from "./studio-preflight.mjs";

const httpReq = (baseUrl, method, path, body) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      new URL(path, baseUrl),
      {
        method,
        headers:
          body !== undefined ? { "content-type": "application/json" } : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          let json = null;
          if (
            String(res.headers["content-type"] ?? "").includes(
              "application/json",
            )
          ) {
            try {
              json = JSON.parse(buffer.toString("utf8"));
            } catch {
              json = null;
            }
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            buffer,
            json,
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.end(JSON.stringify(body));
    else req.end();
  });

test("runStudioPreflight reports accurate statuses and NEVER exposes secrets or OAuth tokens", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "studio-preflight-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const SECRET_OPENAI = "sk-proj-SUPER_SECRET_OPENAI_VALUE_998877";
  const SECRET_IG_TOKEN = "EAABsbCS1iHgBO_SUPER_SECRET_IG_TOKEN_554433";
  const SECRET_JEV_KEY = "jev_live_SECRET_KEY_112233";
  const SECRET_GOOGLE_CLIENT = "GOCSPX-SUPER_SECRET_CLIENT_445566";
  const SECRET_GOOGLE_REFRESH = "1//0gSUPER_SECRET_REFRESH_TOKEN_778899";

  const ytClientPath = join(root, "google-oauth-client.json");
  const ytTokenPath = join(root, "google-oauth-token.json");
  await writeFile(
    ytClientPath,
    JSON.stringify({
      installed: {
        client_id: "client-id.apps.googleusercontent.com",
        client_secret: SECRET_GOOGLE_CLIENT,
        redirect_uris: ["http://127.0.0.1"],
      },
    }),
  );
  await writeFile(
    ytTokenPath,
    JSON.stringify({
      access_token: "ya29.SECRET_ACCESS_TOKEN",
      refresh_token: SECRET_GOOGLE_REFRESH,
      expiry_date: Date.now() + 3600_000,
    }),
  );

  const report = await runStudioPreflight({
    dataRoot: root,
    artifactRoot: root,
    environment: {
      AUDIOGRAM_CLIP_SELECTOR: "transcript-llm",
      AUDIOGRAM_LLM_PROVIDER: "openai-api",
      OPENAI_API_KEY: SECRET_OPENAI,
      TYPESAFE_JEV_ENDPOINT: "https://jev.typesafe.test/v1/judge?secret=hidden",
      TYPESAFE_JEV_API_KEY: SECRET_JEV_KEY,
      INSTAGRAM_PAGE_ACCESS_TOKEN: SECRET_IG_TOKEN,
      INSTAGRAM_ACCOUNT_ID: "17841400000000000",
      INSTAGRAM_PAGE_ID: "100000000000001",
      INSTAGRAM_USERNAME: "clipper_studio",
      INSTAGRAM_GRAPH_VERSION: "v26.0",
      AUDIOGRAM_GOOGLE_CLIENT_PATH: ytClientPath,
      AUDIOGRAM_GOOGLE_TOKEN_PATH: ytTokenPath,
    },
    execProbe: async (cmd) =>
      cmd === "ffmpeg" || cmd === "ffprobe"
        ? { ok: true, version: `${cmd} version 7.1.0` }
        : { ok: false, version: null },
  });

  const serialized = JSON.stringify(report);
  for (const secret of [
    SECRET_OPENAI,
    SECRET_IG_TOKEN,
    SECRET_JEV_KEY,
    SECRET_GOOGLE_CLIENT,
    SECRET_GOOGLE_REFRESH,
    "ya29.SECRET_ACCESS_TOKEN",
    "secret=hidden",
  ]) {
    assert.equal(
      serialized.includes(secret),
      false,
      `Preflight JSON must never leak secret: ${secret}`,
    );
  }

  const byId = new Map(report.checks.map((c) => [c.id, c]));
  assert.equal(byId.get("ffmpeg")?.status, "ready");
  assert.equal(byId.get("yt-dlp")?.status, "warn");
  assert.equal(byId.get("youtube-oauth")?.status, "ready");
  assert.equal(byId.get("llm-selector")?.status, "ready");
  assert.equal(byId.get("jev-reranker")?.status, "ready");
  assert.match(byId.get("jev-reranker")?.summary ?? "", /jev\.typesafe\.test/);
  assert.equal(byId.get("instagram-publishing")?.status, "ready");
  assert.match(
    byId.get("instagram-publishing")?.summary ?? "",
    /@clipper_studio/,
  );
  assert.equal(byId.get("local-storage")?.status, "ready");
  assert.equal(report.summary.total, 7);

  // Offline lock mode explicitly marks instagram-publishing as offline
  const offlineReport = await runStudioPreflight({
    dataRoot: root,
    artifactRoot: root,
    environment: { AUDIOGRAM_VERIFY_OFFLINE: "1" },
    execProbe: async () => ({ ok: true, version: "7.0" }),
  });
  const igOffline = offlineReport.checks.find(
    (c) => c.id === "instagram-publishing",
  );
  assert.equal(offlineReport.offlineSafe, true);
  assert.equal(igOffline?.status, "offline");
});

test("POST /api/items/:id/reschedule only reschedules approved items with intact approval metadata and GET /api/studio/preflight serves no-store report", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "studio-cal-resched-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const rawMp4 = join(root, "clip.mp4");
  const bytes = Buffer.from("synthetic-mp4-bytes-for-calendar");
  await writeFile(rawMp4, bytes);
  const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const ref = await storeArtifact({
    projectRoot: process.cwd(),
    videoPath: rawMp4,
    artifactRoot: root,
    expectedHash: hash,
  });

  const ledger = createPublishingLedger(join(root, "publishing.sqlite"));
  const item = ledger.enqueueArtifact({
    artifactRelativePath: ref,
    artifactHash: hash,
    title: "Calendar Reel",
    caption: "Approved caption stays immutable during reschedule.",
    accountId: "ig-local",
  });
  assert.ok(item);

  const server = createPublishingServer({
    projectRoot: process.cwd(),
    dataRoot: root,
    artifactRoot: root,
    ledger,
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  t.after(() => {
    server.close();
    ledger.close();
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  // Cannot reschedule while still queued (409)
  const failQueued = await httpReq(
    baseUrl,
    "POST",
    `/api/items/${item.id}/reschedule`,
    { scheduledAt: "2027-01-10T10:00:00.000Z" },
  );
  assert.equal(failQueued.status, 409);

  // Approve item first
  const approved = await httpReq(
    baseUrl,
    "POST",
    `/api/items/${item.id}/approve`,
    { scheduledAt: "2027-01-10T10:00:00.000Z" },
  );
  assert.equal(approved.status, 200);
  const originalApprovedAt = approved.json.item.approvedAt;

  // Reschedule approved item preserves approval metadata
  const rescheduled = await httpReq(
    baseUrl,
    "POST",
    `/api/items/${item.id}/reschedule`,
    { scheduledAt: "2027-01-12T15:30:00.000Z" },
  );
  assert.equal(rescheduled.status, 200);
  assert.equal(rescheduled.json.item.state, "approved");
  assert.equal(rescheduled.json.item.scheduledAt, "2027-01-12T15:30:00.000Z");
  assert.equal(rescheduled.json.item.approvedAt, originalApprovedAt);
  assert.equal(
    rescheduled.json.item.approvedCaption,
    "Approved caption stays immutable during reschedule.",
  );
  assert.equal(rescheduled.json.item.approvedArtifactHash, hash);

  // Reject invalid timestamp
  const badDate = await httpReq(
    baseUrl,
    "POST",
    `/api/items/${item.id}/reschedule`,
    { scheduledAt: "not-a-timestamp" },
  );
  assert.equal(badDate.status, 400);

  // Preflight HTTP endpoint returns Cache-Control: no-store and 7 checks
  const pre = await httpReq(baseUrl, "GET", "/api/studio/preflight");
  assert.equal(pre.status, 200);
  assert.equal(pre.headers["cache-control"], "no-store");
  assert.equal(pre.json.checks.length, 7);
});
