import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingServer } from "./publishing-server.mjs";
import { seedStudioDemo } from "./studio-demo-seed.mjs";

const httpRequest = (baseUrl, method, path, { body, headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      new URL(path, baseUrl),
      {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          let parsed = null;
          if (String(res.headers["content-type"] ?? "").includes("application/json")) {
            try {
              parsed = JSON.parse(buffer.toString("utf8"));
            } catch {
              parsed = null;
            }
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            buffer,
            json: parsed,
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.end(JSON.stringify(body));
    else req.end();
  });

const waitForJobDone = async (baseUrl, jobId) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const res = await httpRequest(baseUrl, "GET", "/api/studio/jobs");
    const found = res.json?.jobs?.find((j) => j.jobId === jobId);
    if (found && found.status !== "running") return found;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for studio job ${jobId}`);
};

test("Studio API serves demo workspace, QA, Range streaming, candidate selection, explainer scenes, renders, and SSE", async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), "studio-api-test-"));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));

  const seeded = await seedStudioDemo({
    projectRoot: process.cwd(),
    dataRoot,
    renderRealVideos: false,
  });
  assert.equal(seeded.itemIds.length, 5);

  const ledger = createPublishingLedger(seeded.publishingDbPath);
  let renderSeq = 0;
  const server = createPublishingServer({
    projectRoot: process.cwd(),
    dataRoot,
    artifactRoot: dataRoot,
    candidateDbPath: seeded.candidateDbPath,
    jobsDbPath: seeded.jobsDbPath,
    diagnosticsRoot: seeded.diagnosticsRoot,
    pipelineLogPath: join(dataRoot, "pipeline.jsonl"),
    ledger,
    renderSampleImpl: async ({ artifactRoot, resolved }) => {
      renderSeq += 1;
      const rel = `out/studio/mock-${renderSeq}.mp4`;
      await mkdir(join(artifactRoot, "out/studio"), { recursive: true });
      const payload = Buffer.from(`fake-mp4-${resolved.renderKey}-${renderSeq}`);
      await writeFile(join(artifactRoot, rel), payload);
      return {
        artifactRelativePath: rel,
        artifactHash: `sha256:${createHash("sha256").update(payload).digest("hex")}`,
        treatmentId: resolved.treatment.id,
        treatmentVersion: resolved.treatment.version,
      };
    },
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => {
    server.close();
    ledger.close();
  });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;

  // 1. Overview & Templates
  const overview = await httpRequest(baseUrl, "GET", "/api/studio/overview");
  assert.equal(overview.status, 200);
  assert.equal(overview.json.queue.total, 5);
  assert.equal(overview.json.queue.byState.queued, 2);
  assert.equal(overview.json.queue.byState.approved, 1);
  assert.equal(overview.json.queue.byState.published, 1);
  assert.equal(overview.json.queue.byState.failed, 1);
  assert.equal(overview.json.templates.count, 4);
  assert.equal(overview.json.templates.variationCount, 8);
  assert.equal(overview.json.templates.sceneBlockCount, 8);
  assert.equal(overview.json.candidates.total, 2);
  assert.equal(overview.json.candidates.explainers, 1);

  const templates = await httpRequest(baseUrl, "GET", "/api/studio/templates");
  assert.equal(templates.status, 200);
  assert.equal(templates.json.templates.length, 4);
  assert.equal(templates.json.sceneBlocks.length, 8);

  // 2. Sample assets allowlist + Range streaming
  const sampleRange = await httpRequest(
    baseUrl,
    "GET",
    "/api/studio/sample-assets/dialogue.wav",
    { headers: { range: "bytes=0-127" } },
  );
  assert.equal(sampleRange.status, 206);
  assert.equal(sampleRange.buffer.length, 128);
  const blockedAsset = await httpRequest(
    baseUrl,
    "GET",
    "/api/studio/sample-assets/package.json",
  );
  assert.equal(blockedAsset.status, 404);

  const explainerSample = await httpRequest(
    baseUrl,
    "GET",
    "/api/studio/explainer-sample",
  );
  assert.equal(explainerSample.status, 200);
  assert.equal(explainerSample.json.presenterAssets, "builtin-avatar");

  // 3. Video preview Range streaming + Broadcast QA + Filmstrip
  const firstId = seeded.itemIds[0];
  const videoRange = await httpRequest(
    baseUrl,
    "GET",
    `/api/items/${firstId}/preview`,
    { headers: { range: "bytes=0-255" } },
  );
  assert.equal(videoRange.status, 206);
  assert.equal(videoRange.buffer.length, 256);

  const qa = await httpRequest(baseUrl, "GET", `/api/studio/items/${firstId}/qa`);
  assert.equal(qa.status, 200);
  assert.equal(qa.json.qa.video.isVertical9x16, true);
  assert.equal(typeof qa.json.qa.loudness.integratedLufs, "number");
  assert.ok(qa.json.qa.safeZone.score >= 85);

  const filmstrip = await httpRequest(
    baseUrl,
    "GET",
    `/api/studio/items/${firstId}/filmstrip`,
  );
  assert.equal(filmstrip.status, 200);
  assert.equal(filmstrip.headers["content-type"], "image/jpeg");
  assert.equal(filmstrip.buffer[0], 0xff);
  assert.equal(filmstrip.buffer[1], 0xd8);

  // 4. Candidate review selection with hash enforcement
  const cands = await httpRequest(baseUrl, "GET", "/api/studio/candidates");
  assert.equal(cands.status, 200);
  const awaiting = cands.json.reviews.find(
    (r) => r.reviewId === seeded.reviewAwaitingId,
  );
  assert.ok(awaiting);
  const badSelect = await httpRequest(
    baseUrl,
    "POST",
    `/api/studio/candidates/${awaiting.reviewId}/select`,
    { body: { reviewHash: "stale-hash", candidateId: "cand-1" } },
  );
  assert.ok(badSelect.status >= 400);

  const okSelect = await httpRequest(
    baseUrl,
    "POST",
    `/api/studio/candidates/${awaiting.reviewId}/select`,
    { body: { reviewHash: awaiting.reviewHash, candidateId: "cand-1" } },
  );
  assert.equal(okSelect.status, 200);
  assert.equal(okSelect.json.review.selection, "cand-1");

  // 5. Explainer storyboard read & scene update
  const explainers = await httpRequest(baseUrl, "GET", "/api/studio/explainers");
  assert.equal(explainers.status, 200);
  const storyboard = explainers.json.explainers.find(
    (e) => e.reviewId === seeded.reviewExplainerId,
  );
  assert.ok(storyboard);
  assert.equal(storyboard.plan.scenes.length, 5);

  const updatedScenes = structuredClone(storyboard.plan);
  updatedScenes.scenes[0].title = "Updated Broadcast Benchmarks";
  const saveScenes = await httpRequest(
    baseUrl,
    "POST",
    `/api/studio/explainers/${storyboard.reviewId}/scenes`,
    { body: { revision: storyboard.revision, plan: updatedScenes } },
  );
  assert.equal(saveScenes.status, 200);
  assert.equal(
    saveScenes.json.explainer.plan.scenes[0].title,
    "Updated Broadcast Benchmarks",
  );

  // 6. Studio render-sample, item rerender, and A/B matrix render (always enqueued as queued!)
  const sampleLaunch = await httpRequest(
    baseUrl,
    "POST",
    "/api/studio/jobs/render-sample",
    {
      body: {
        templateId: "editorial-kinetic",
        variationId: "electric-cobalt",
        title: "Custom Cobalt Clip",
      },
    },
  );
  assert.equal(sampleLaunch.status, 202);
  const doneSample = await waitForJobDone(baseUrl, sampleLaunch.json.job.jobId);
  assert.equal(doneSample.status, "completed");
  assert.equal(doneSample.itemIds.length, 1);
  assert.equal(ledger.getPublishingItem(doneSample.itemIds[0])?.state, "queued");

  const matrixLaunch = await httpRequest(
    baseUrl,
    "POST",
    "/api/studio/jobs/render-matrix",
    {
      body: {
        title: "Matrix Test",
        selections: [
          { templateId: "editorial-kinetic", variationId: "obsidian-gold" },
          { templateId: "quote-cinema", variationId: "midnight-neon" },
          { templateId: "wave-ribbon", variationId: "swiss-mono" },
        ],
      },
    },
  );
  assert.equal(matrixLaunch.status, 202);
  const doneMatrix = await waitForJobDone(baseUrl, matrixLaunch.json.job.jobId);
  assert.equal(doneMatrix.status, "completed");
  assert.equal(doneMatrix.itemIds.length, 3);

  const tooManyMatrix = await httpRequest(
    baseUrl,
    "POST",
    "/api/studio/jobs/render-matrix",
    {
      body: {
        selections: [1, 2, 3, 4, 5].map(() => ({ templateId: "classic" })),
      },
    },
  );
  assert.equal(tooManyMatrix.status, 400);

  // 7. Broadcast loudness normalization preserves original item and enqueues fresh queued master
  const originalBeforeNorm = ledger.getPublishingItem(firstId);
  assert.ok(originalBeforeNorm);
  const normLaunch = await httpRequest(
    baseUrl,
    "POST",
    `/api/studio/items/${firstId}/normalize-audio`,
    { body: {} },
  );
  assert.equal(normLaunch.status, 202);
  const doneNorm = await waitForJobDone(baseUrl, normLaunch.json.job.jobId);
  assert.equal(doneNorm.status, "completed");
  assert.equal(doneNorm.itemIds.length, 1);
  const normalizedItem = ledger.getPublishingItem(doneNorm.itemIds[0]);
  assert.ok(normalizedItem);
  assert.equal(normalizedItem.state, "queued");
  assert.notEqual(normalizedItem.artifactHash, originalBeforeNorm.artifactHash);
  assert.equal(
    ledger.getPublishingItem(firstId)?.artifactHash,
    originalBeforeNorm.artifactHash,
  );
  const normQa = await httpRequest(
    baseUrl,
    "GET",
    `/api/studio/items/${normalizedItem.id}/qa`,
  );
  assert.equal(normQa.status, 200);
  assert.equal(normQa.json.qa.loudness.status, "optimal");

  // 8. Capture regression fixture from seeded failed diagnostic job
  assert.ok(seeded.sampleJobId);
  const captured = await httpRequest(
    baseUrl,
    "POST",
    `/api/studio/jobs/${seeded.sampleJobId}/capture-fixture`,
    { body: {} },
  );
  assert.equal(captured.status, 200);
  assert.equal(captured.json.captured, true);
  assert.equal(captured.json.eventCount, 3);

  // 8. SSE live event stream connects cleanly
  const sseChunk = await new Promise((resolve, reject) => {
    const req = http.get(new URL("/api/studio/events", baseUrl), (res) => {
      assert.equal(res.statusCode, 200);
      res.once("data", (chunk) => {
        req.destroy();
        resolve(chunk.toString("utf8"));
      });
    });
    req.on("error", (err) => {
      if (err.code !== "ECONNRESET") reject(err);
    });
  });
  assert.match(String(sseChunk), /event: connected/);
});
