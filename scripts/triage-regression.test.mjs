import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openSqlite } from "./sqlite-open.mjs";
import { createJobStore } from "../plugins/audiogram-helper/job-store.mjs";
import { triageRegression } from "./triage-regression.mjs";

test("triageRegression captures, scrubs, replays, and protects existing fixture names", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "triage-reg-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const jobsDbPath = join(root, "jobs.sqlite");
  const runsDir = join(root, "runs");
  const regressionsRoot = join(root, "regressions");
  const jobId = "11223344-5566-4777-8888-99aabbccddee";

  createJobStore(jobsDbPath, { eventsEnabled: true }).close();
  const db = openSqlite(jobsDbPath);
  db.prepare(
    `INSERT INTO jobs(job_id,video_id,source_url,status,created_at,updated_at,result_json,capture_health)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    jobId,
    "triageVid01",
    "https://www.youtube.com/watch?v=triageVid01",
    "failed",
    "2026-12-01 10:00:00",
    "2026-12-01 10:01:00",
    JSON.stringify({
      title: "Triage Demo",
      artifactPaths: [],
      failures: [{ stage: "render", code: "RENDER_FAILED" }],
    }),
    "complete",
  );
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
      timestamp: "2026-12-01T10:01:00Z",
      errorCode: "RENDER_FAILED",
    }) + "\n",
  );

  await assert.rejects(
    triageRegression({
      jobId,
      name: "../escape",
      jobsDbPath,
      diagnosticsRoot: runsDir,
      regressionsRoot,
    }),
    /lowercase slug/,
  );

  const report = await triageRegression({
    jobId,
    name: "render-failed-triage",
    description: "Captured render failure",
    jobsDbPath,
    diagnosticsRoot: runsDir,
    regressionsRoot,
  });
  assert.equal(report.replayed, true);
  assert.equal(report.status, "failed");
  assert.deepEqual(report.failureCodes, ["RENDER_FAILED"]);
  assert.equal(report.eventCount, 1);

  await assert.rejects(
    triageRegression({
      jobId,
      name: "render-failed-triage",
      jobsDbPath,
      diagnosticsRoot: runsDir,
      regressionsRoot,
    }),
    /already exists/,
  );

  const forced = await triageRegression({
    jobId,
    name: "render-failed-triage",
    jobsDbPath,
    diagnosticsRoot: runsDir,
    regressionsRoot,
    force: true,
  });
  assert.equal(forced.replayed, true);
});
