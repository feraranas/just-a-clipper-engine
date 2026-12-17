#!/usr/bin/env node
// Offline end-to-end verification of MCP live events, signed webhook delivery,
// and job-debug-store delivery health agreement (acked + stopped).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Webhook } from "standardwebhooks";
import { createJobStore } from "../../../plugins/audiogram-helper/job-store.mjs";
import { createLocalRunner } from "../../../plugins/audiogram-helper/local-runner.mjs";
import { createWebhookClient } from "../../../plugins/audiogram-helper/mcp-webhook.mjs";
import { projectStageFact } from "../../../plugins/audiogram-helper/mcp-event-contract.mjs";
import { startMcpServer } from "../../../plugins/audiogram-helper/server.mjs";
import { validateCliResult } from "../../../plugins/audiogram-helper/result-validation.mjs";
import { createJobDebugReader } from "../../../scripts/job-debug-store.mjs";

const evidenceFlag = process.argv.indexOf("--evidence-dir");
const evidenceDir =
  evidenceFlag >= 0 ? process.argv[evidenceFlag + 1] : "/tmp/verify-mcp-events";
await mkdir(evidenceDir, { recursive: true });

const key = Buffer.alloc(32, 9).toString("base64");
const secret = `whsec_${Buffer.alloc(32, 5).toString("base64")}`;
const verifier = new Webhook(secret);
const env = {
  AUDIOGRAM_LLM_PROVIDER: "chatgpt-oauth",
  AUDIOGRAM_MCP_EVENTS_ENABLED: "1",
  AUDIOGRAM_MCP_EVENTS_MODE: "private-tunnel",
  AUDIOGRAM_EVENT_SECRET_KEY: key,
};

async function rpc(url, method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": {
            name: "clipctl-mcp-events",
            version: "1",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const text = await response.text();
  const payload = response.headers
    .get("content-type")
    ?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .at(-1)
        ?.slice(6)
    : text;
  return JSON.parse(payload);
}

const root = await mkdtemp(join(tmpdir(), "verify-mcp-events-"));
const dbPath = join(root, "jobs.sqlite");
const runsDir = join(root, "runs");
await mkdir(join(root, "out", "treatments"), { recursive: true });
await mkdir(runsDir, { recursive: true });
const clipRel = "out/treatments/verify-clip.mp4";
await writeFile(join(root, clipRel), "synthetic-mp4-bytes");

const store = createJobStore(dbPath, {
  ownerId: "local-owner",
  eventOwnerMode: "private-tunnel",
});
const delivered = [];
const webhookClient = createWebhookClient({
  transport: async (input) => {
    const body = JSON.parse(input.body);
    if (body.type === "verification") {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ challenge: body.challenge }),
      };
    }
    const verifiedPayload = verifier.verify(input.body, {
      "webhook-id": input.headers["webhook-id"],
      "webhook-timestamp": input.headers["webhook-timestamp"],
      "webhook-signature": input.headers["webhook-signature"],
    });
    const isStoppedTarget = input.url.endsWith("/fail");
    delivered.push({
      url: input.url,
      eventName: verifiedPayload.type ?? verifiedPayload.event ?? "event",
      webhookId: input.headers["webhook-id"],
      signatureValid: true,
      httpStatus: isStoppedTarget ? 400 : 200,
    });
    return { status: isStoppedTarget ? 400 : 200, headers: {}, body: "{}" };
  },
});

const serverEnv = {
  ...env,
  AUDIOGRAM_JOB_STORE: dbPath,
  AUDIOGRAM_DIAGNOSTICS_ROOT: runsDir,
};
const server = await startMcpServer({
  projectRoot: root,
  port: 0,
  environment: serverEnv,
  webhookClient,
  eventPollMs: 20,
  runner: createLocalRunner({
    jobStore: store,
    projectRoot: root,
    workerPath: join(root, "unused-worker.mjs"),
    diagnosticsRoot: runsDir,
    environment: serverEnv,
    eventsEnabled: true,
    jobStorePath: dbPath,
  }),
});

try {
  const url = server.url;
  const okJob = store.createOrGetJob({
    videoId: "okvid000001",
    sourceUrl: "https://youtu.be/okvid000001",
    ownerId: "local-owner",
  }).job;
  const failJob = store.createOrGetJob({
    videoId: "failvid0002",
    sourceUrl: "https://youtu.be/failvid0002",
    ownerId: "local-owner",
  }).job;

  // Subscribe both jobs through the real MCP JSON-RPC wire
  for (const [job, path] of [
    [okJob, "ok"],
    [failJob, "fail"],
  ]) {
    for (const name of ["audiogram.job.progress", "audiogram.job.finished"]) {
      const sub = await rpc(url, "events/subscribe", {
        name,
        arguments: { job_id: job.jobId },
        delivery: {
          mode: "webhook",
          url: `https://receiver.example.com/${path}`,
          secret,
        },
        cursor: null,
      });
      assert.ok(!sub.error, `Subscribe failed: ${JSON.stringify(sub)}`);
    }
  }

  // Emit progress + complete for both jobs
  for (const job of [okJob, failJob]) {
    const sourceId = randomUUID();
    store.appendProgress({
      jobId: job.jobId,
      sourceId,
      fact: projectStageFact({
        job,
        sourceId,
        stageInstanceId: randomUUID(),
        normalized: { stage: "render", status: "completed" },
      }),
    });
    const validated = await validateCliResult(
      {
        contractVersion: 1,
        status: "complete",
        videoId: job.videoId,
        sourceUrl: job.sourceUrl,
        title: `Job ${job.videoId}`,
        artifactPaths: [clipRel],
        failures: [],
      },
      root,
    );
    store.finalizeJob(job.jobId, validated);
  }

  // Wait for dispatcher to deliver all 4 events (2 acked, 2 permanently stopped)
  const reader = createJobDebugReader({
    jobsDbPath: dbPath,
    diagnosticsRoot: runsDir,
  });
  const deadline = Date.now() + 8000;
  let okView;
  let failView;
  while (Date.now() < deadline) {
    okView = reader.getJob(okJob.jobId);
    failView = reader.getJob(failJob.jobId);
    const okDeliveries = reader.deliveries(okJob.jobId).deliveries;
    const failDeliveries = reader.deliveries(failJob.jobId).deliveries;
    if (
      okDeliveries.length === 2 &&
      okDeliveries.every((d) => d.status === "acked") &&
      failDeliveries.length === 2 &&
      failDeliveries.every((d) => d.status === "stopped")
    ) {
      break;
    }
    await new Promise((r) => setTimeout(r, 30));
  }

  const okDeliveries = reader.deliveries(okJob.jobId).deliveries;
  const failDeliveries = reader.deliveries(failJob.jobId).deliveries;
  const checks = {
    deliveredFourSignedEvents:
      delivered.length === 4 && delivered.every((d) => d.signatureValid),
    okJobAllAcked:
      okDeliveries.length === 2 &&
      okDeliveries.every((d) => d.status === "acked"),
    failJobAllStopped:
      failDeliveries.length === 2 &&
      failDeliveries.every((d) => d.status === "stopped"),
    debugHealthActiveForAcked: okView.notification.delivery === "active",
    debugHealthStoppedForExhausted:
      failView.notification.delivery === "stopped",
  };
  const pass = Object.values(checks).every(Boolean);
  await writeFile(
    join(evidenceDir, "deliveries.json"),
    JSON.stringify({ delivered, okDeliveries, failDeliveries }, null, 2) + "\n",
  );
  await writeFile(
    join(evidenceDir, "checks.json"),
    JSON.stringify({ checks, pass }, null, 2) + "\n",
  );
  assert.ok(pass, `MCP events checks failed: ${JSON.stringify(checks)}`);
  console.log("PASS mcp-events: 4 signed deliveries verified, acked=active, exhausted=stopped.");
} finally {
  await server.close();
  store.close();
  await rm(root, { recursive: true, force: true });
}
