import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openSqlite } from "./sqlite-open.mjs";
import { createJobStore } from "../plugins/audiogram-helper/job-store.mjs";
import {
  captureRegressionFixture,
  replayAllRegressions,
  replayRegressionFixture,
} from "./capture-regression-fixture.mjs";

test("captureRegressionFixture scrubs secrets/callback URLs and round-trips through replay", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "capture-reg-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const jobsDbPath = join(root, "jobs.sqlite");
  const runsDir = join(root, "runs");
  const outDir = join(root, "captured");
  const jobId = "92fd058e-e006-4f69-bce7-c267983fdec8";

  createJobStore(jobsDbPath, { eventsEnabled: true }).close();
  const db = openSqlite(jobsDbPath);
  const now = Date.now();
  db.prepare(
    `INSERT INTO jobs(job_id,video_id,source_url,status,created_at,updated_at,result_json,capture_health)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    jobId,
    "vidSecret11",
    "https://www.youtube.com/watch?v=vidSecret11",
    "partial",
    "2026-11-05 21:00:00",
    "2026-11-05 21:05:00",
    JSON.stringify({
      title: "Demo",
      artifactPaths: ["clip.mp4"],
      failures: [
        {
          stage: "render",
          code: "RENDER_FAILED",
          packageId: 12,
          message: "SECRET_RAW_ERROR",
        },
      ],
      secret: "SECRET_RESULT_TOKEN",
    }),
    "complete",
  );
  db.prepare(
    "INSERT INTO event_outbox(event_id,job_id,sequence,event_name,timestamp,envelope_json) VALUES(?,?,?,?,?,?)",
  ).run("evt-1", jobId, 1, "audiogram.job.finished", "2026-11-05T21:05:00Z", "{}");
  db.prepare(
    `INSERT INTO event_subscriptions(id,owner_id,job_id,event_name,callback_url,state,version,expires_at,secret_box,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "sub-1",
    "local-owner",
    jobId,
    "audiogram.job.finished",
    "https://secret-callback.internal/hook",
    "active",
    1,
    now + 60_000,
    "SECRET_BOX_VALUE",
    now,
    now,
  );
  db.prepare(
    `INSERT INTO event_deliveries(id,subscription_id,event_id,sequence,status,attempts,next_attempt_at,last_code,http_status,acked_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run("del-1", "sub-1", "evt-1", 1, "stopped", 8, now, "attempts_exhausted", 500, null);
  db.close();

  await mkdir(join(runsDir, jobId), { recursive: true });
  await writeFile(
    join(runsDir, jobId, "pipeline.jsonl"),
    JSON.stringify({
      jobId,
      runId: jobId,
      sourceId: "s1",
      stage: "render",
      status: "failed",
      timestamp: "2026-11-05T21:04:00Z",
      errorCode: "RENDER_FAILED",
      message: "SECRET_LOG_MESSAGE",
    }) + "\n",
  );

  await captureRegressionFixture({
    jobsDbPath,
    diagnosticsRoot: runsDir,
    jobId,
    outDir,
  });

  const fixtureText = await readFile(join(outDir, "fixture.json"), "utf8");
  const logText = await readFile(join(outDir, "pipeline.jsonl"), "utf8");
  for (const secret of [
    "SECRET_RAW_ERROR",
    "SECRET_RESULT_TOKEN",
    "secret-callback.internal",
    "SECRET_BOX_VALUE",
    "SECRET_LOG_MESSAGE",
  ]) {
    assert.ok(!fixtureText.includes(secret), `Secret leaked into fixture.json: ${secret}`);
    assert.ok(!logText.includes(secret), `Secret leaked into pipeline.jsonl: ${secret}`);
  }

  const replayed = await replayRegressionFixture(outDir);
  assert.equal(replayed.pass, true);
  assert.equal(replayed.notificationDelivery, "stopped");
  assert.equal(replayed.events, 1);
});

test("all committed regression fixtures under tests/fixtures/regressions replay cleanly", async () => {
  const summary = await replayAllRegressions();
  assert.ok(summary.count >= 1, "Expected at least one committed regression fixture");
  assert.equal(summary.pass, true);
});
