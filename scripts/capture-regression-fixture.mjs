import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { openSqlite } from "./sqlite-open.mjs";
import { createJobDebugReader } from "./job-debug-store.mjs";
import { createJobStore } from "../plugins/audiogram-helper/job-store.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_REGRESSIONS_DIR = join(REPO_ROOT, "tests", "fixtures", "regressions");
const PLACEHOLDER_CALLBACK = "https://fixture.invalid/webhook";

export async function captureRegressionFixture({
  jobsDbPath,
  diagnosticsRoot,
  jobId,
  outDir,
  description = "Captured regression fixture",
}) {
  const reader = createJobDebugReader({ jobsDbPath, diagnosticsRoot });
  const detail = reader.getJob(jobId);
  const deliveriesView = reader.deliveries(jobId);

  // Collect all bounded, already-sanitized pipeline events via the reader cursor.
  const sanitizedEvents = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const batch = await reader.events(jobId, { limit: 500, ...(cursor ? { cursor } : {}) });
    if (batch.availability === "missing") break;
    sanitizedEvents.push(...batch.events);
    if (!batch.nextCursor) break;
    cursor = batch.nextCursor;
  }

  // Read only safe structural delivery/subscription metadata (never raw secrets or callback URLs).
  const db = openSqlite(jobsDbPath, { readOnly: true, busyTimeoutMs: 1000 });
  let outbox = [];
  let subscriptions = [];
  let deliveries = [];
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name),
    );
    if (tables.has("event_outbox")) {
      outbox = db
        .prepare(
          "SELECT event_id, event_name, sequence, timestamp FROM event_outbox WHERE job_id=? ORDER BY sequence ASC LIMIT 200",
        )
        .all(jobId)
        .map((r) => ({
          eventId: r.event_id,
          eventName: r.event_name,
          sequence: r.sequence,
          timestamp: r.timestamp,
        }));
    }
    if (tables.has("event_subscriptions")) {
      subscriptions = db
        .prepare(
          "SELECT id, event_name, state, version, expires_at FROM event_subscriptions WHERE job_id=? ORDER BY id ASC LIMIT 100",
        )
        .all(jobId)
        .map((r) => ({
          id: r.id,
          eventName: r.event_name,
          state: r.state,
          version: Number(r.version) || 1,
          expired: Number(r.expires_at) <= Date.now(),
        }));
    }
    if (tables.has("event_deliveries") && subscriptions.length) {
      deliveries = db
        .prepare(
          `SELECT d.id, d.subscription_id, d.event_id, d.sequence, d.status, d.attempts, d.last_code, d.http_status, d.acked_at
           FROM event_deliveries d
           JOIN event_subscriptions s ON s.id=d.subscription_id
           WHERE s.job_id=? ORDER BY d.sequence ASC, d.id ASC LIMIT 200`,
        )
        .all(jobId)
        .map((r) => ({
          id: r.id,
          subscriptionId: r.subscription_id,
          eventId: r.event_id,
          sequence: Number(r.sequence) || 1,
          status: r.status,
          attempts: Number(r.attempts) || 0,
          lastCode: r.last_code ?? null,
          httpStatus: r.http_status ?? null,
          acked: Boolean(r.acked_at),
        }));
    }
  } finally {
    db.close();
  }

  const fixture = {
    schemaVersion: 1,
    description,
    job: {
      jobId: detail.job.jobId,
      videoId: detail.job.videoId,
      status: detail.job.status,
      createdAt: detail.job.createdAt,
      updatedAt: detail.job.updatedAt,
      title: detail.job.title,
      artifactCount: detail.job.artifactCount,
      failures: detail.job.failures,
      diagnosticsIncomplete: detail.job.diagnosticsIncomplete,
      captureHealth: detail.notification.capture,
    },
    outbox,
    subscriptions,
    deliveries,
    expected: {
      status: detail.job.status,
      notificationDelivery: detail.notification.delivery,
      failureCodes: detail.job.failures.map((f) => f.code),
      deliveryStatuses: deliveriesView.deliveries.map((d) => d.status),
      eventCount: sanitizedEvents.length,
    },
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(
    join(outDir, "fixture.json"),
    JSON.stringify(fixture, null, 2) + "\n",
  );
  const jsonl = sanitizedEvents
    .map((e, index) =>
      JSON.stringify({
        jobId: detail.job.jobId,
        runId: detail.job.jobId,
        sourceId: `fixture-event-${index + 1}`,
        timestamp: e.timestamp ?? detail.job.createdAt,
        stage: e.stage,
        status: e.status,
        ...(e.packageId !== null && e.packageId !== undefined
          ? { clipPackageId: e.packageId }
          : {}),
        ...(e.treatment ? { treatmentId: e.treatment } : {}),
        ...(e.durationMs !== null && e.durationMs !== undefined
          ? { durationMs: e.durationMs }
          : {}),
        ...(e.errorCode ? { errorCode: e.errorCode } : {}),
      }),
    )
    .join("\n");
  await writeFile(
    join(outDir, "pipeline.jsonl"),
    jsonl ? jsonl + "\n" : "",
  );
  return fixture;
}

export async function replayRegressionFixture(fixtureDir) {
  const fixture = JSON.parse(
    await readFile(join(fixtureDir, "fixture.json"), "utf8"),
  );
  assert.equal(fixture.schemaVersion, 1, "Unsupported fixture schemaVersion");
  const jsonl = await readFile(join(fixtureDir, "pipeline.jsonl"), "utf8").catch(
    (err) => (err.code === "ENOENT" ? "" : Promise.reject(err)),
  );

  const root = await mkdtemp(join(tmpdir(), "regression-replay-"));
  const jobsDbPath = join(root, "jobs.sqlite");
  const runsDir = join(root, "runs");
  try {
    createJobStore(jobsDbPath, { eventsEnabled: true }).close();
    const db = openSqlite(jobsDbPath);
    try {
      const j = fixture.job;
      const resultJson = JSON.stringify({
        title: j.title,
        artifactPaths: Array.from(
          { length: j.artifactCount ?? 0 },
          (_, i) => `fixture-${i + 1}.mp4`,
        ),
        failures: j.failures ?? [],
        ...(j.diagnosticsIncomplete ? { diagnosticsIncomplete: true } : {}),
      });
      db.prepare(
        `INSERT INTO jobs(job_id,video_id,source_url,status,created_at,updated_at,result_json,capture_health)
         VALUES(?,?,?,?,?,?,?,?)`,
      ).run(
        j.jobId,
        j.videoId ?? "fixtureVid1",
        `https://www.youtube.com/watch?v=${j.videoId ?? "fixtureVid1"}`,
        j.status,
        j.createdAt,
        j.updatedAt,
        resultJson,
        j.captureHealth ?? "complete",
      );
      const now = Date.now();
      for (const e of fixture.outbox ?? []) {
        db.prepare(
          "INSERT INTO event_outbox(event_id,job_id,sequence,event_name,timestamp,envelope_json) VALUES(?,?,?,?,?,?)",
        ).run(e.eventId, j.jobId, e.sequence, e.eventName, e.timestamp, "{}");
      }
      for (const s of fixture.subscriptions ?? []) {
        db.prepare(
          `INSERT INTO event_subscriptions(id,owner_id,job_id,event_name,callback_url,state,version,expires_at,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          s.id,
          "local-owner",
          j.jobId,
          s.eventName,
          PLACEHOLDER_CALLBACK,
          s.state,
          s.version ?? 1,
          s.expired ? now - 60_000 : now + 86_400_000,
          now,
          now,
        );
      }
      for (const d of fixture.deliveries ?? []) {
        db.prepare(
          `INSERT INTO event_deliveries(id,subscription_id,event_id,sequence,status,attempts,next_attempt_at,last_code,http_status,acked_at)
           VALUES(?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          d.id,
          d.subscriptionId,
          d.eventId,
          d.sequence,
          d.status,
          d.attempts,
          now,
          d.lastCode ?? null,
          d.httpStatus ?? null,
          d.acked ? now : null,
        );
      }
    } finally {
      db.close();
    }

    if (jsonl) {
      await mkdir(join(runsDir, fixture.job.jobId), { recursive: true });
      await writeFile(join(runsDir, fixture.job.jobId, "pipeline.jsonl"), jsonl);
    }

    const reader = createJobDebugReader({
      jobsDbPath,
      diagnosticsRoot: runsDir,
      sourceLabel: "Regression fixture",
    });
    const detail = reader.getJob(fixture.job.jobId);
    const deliveriesView = reader.deliveries(fixture.job.jobId);
    const eventsView = await reader.events(fixture.job.jobId, { limit: 500 });

    const exp = fixture.expected;
    assert.equal(detail.job.status, exp.status);
    assert.equal(detail.notification.delivery, exp.notificationDelivery);
    assert.deepEqual(
      detail.job.failures.map((f) => f.code),
      exp.failureCodes,
    );
    if (exp.deliveryStatuses) {
      assert.deepEqual(
        deliveriesView.deliveries.map((d) => d.status),
        exp.deliveryStatuses,
      );
    }
    if (typeof exp.eventCount === "number") {
      assert.equal(eventsView.events.length, exp.eventCount);
    }
    return {
      fixture: fixtureDir,
      jobId: fixture.job.jobId,
      status: detail.job.status,
      notificationDelivery: detail.notification.delivery,
      events: eventsView.events.length,
      pass: true,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function replayAllRegressions(
  regressionsRoot = DEFAULT_REGRESSIONS_DIR,
) {
  const entries = (await readdir(regressionsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const results = [];
  for (const name of entries) {
    results.push(await replayRegressionFixture(join(regressionsRoot, name)));
  }
  return { count: results.length, pass: results.every((r) => r.pass), results };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { values } = parseArgs({
    options: {
      replay: { type: "boolean" },
      dir: { type: "string" },
      "jobs-db": { type: "string" },
      "diagnostics-root": { type: "string" },
      "job-id": { type: "string" },
      out: { type: "string" },
      description: { type: "string" },
    },
    strict: true,
  });
  if (values.replay) {
    const summary = await replayAllRegressions(
      values.dir ?? DEFAULT_REGRESSIONS_DIR,
    );
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.pass || summary.count === 0) process.exitCode = 1;
  } else {
    if (!values["job-id"] || !values.out) {
      throw new Error(
        "Usage: capture-regression-fixture.mjs --job-id UUID --out DIR [--jobs-db PATH --diagnostics-root DIR] | --replay [--dir DIR]",
      );
    }
    const jobsDbPath =
      values["jobs-db"] ?? join(REPO_ROOT, ".local", "audiogram-helper-jobs.sqlite");
    const diagnosticsRoot =
      values["diagnostics-root"] ?? join(REPO_ROOT, ".local", "audiogram-helper", "runs");
    const captured = await captureRegressionFixture({
      jobsDbPath,
      diagnosticsRoot,
      jobId: values["job-id"],
      outDir: values.out,
      ...(values.description ? { description: values.description } : {}),
    });
    console.log(
      JSON.stringify(
        {
          captured: values.out,
          jobId: captured.job.jobId,
          expected: captured.expected,
        },
        null,
        2,
      ),
    );
  }
}
