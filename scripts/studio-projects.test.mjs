import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { storeArtifact } from "./artifact-store.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingServer } from "./publishing-server.mjs";
import {
  buildTimedCaptions,
  computeWaveformPeaks,
  trimAndRebaseProjectCaptions,
  validateUploadFilename,
} from "./studio-projects.mjs";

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
          if (String(res.headers["content-type"] ?? "").includes("application/json")) {
            try {
              json = JSON.parse(buffer.toString("utf8"));
            } catch {
              json = null;
            }
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, buffer, json });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.end(JSON.stringify(body));
    else req.end();
  });

test("buildTimedCaptions parses SRT, plain text, and JSON and trimAndRebaseProjectCaptions rebases timestamps", () => {
  const srt = `1
00:00:01,000 --> 00:00:02,000
Hello world

2
00:00:02,500 --> 00:00:04,000
Clipper Studio`;
  const fromSrt = buildTimedCaptions(srt, 5);
  assert.equal(fromSrt.length, 4);
  assert.equal(fromSrt[0].text.trim(), "Hello");
  assert.equal(fromSrt[0].startMs, 1000);

  const rebased = trimAndRebaseProjectCaptions(fromSrt, 2.0, 4.0);
  assert.equal(rebased.length, 2);
  assert.equal(rebased[0].text, "Clipper");
  assert.equal(rebased[0].startMs, 500);

  const fromText = buildTimedCaptions("Build reliable software fast", 4);
  assert.equal(fromText.length, 4);
  assert.ok(fromText[3].endMs <= 4000);

  assert.throws(() => validateUploadFilename("malware.exe"), /Unsupported media format/);
  assert.equal(validateUploadFilename("my podcast.wav").ext, ".wav");
});

test("Studio Create Intake supports local media upload, waveform extraction, project render, and YouTube URL intake", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "studio-create-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const sampleWavPath = join(root, "voice-note.wav");
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-ar",
      "16000",
      "-ac",
      "1",
      sampleWavPath,
    ],
    { stdio: "ignore" },
  );
  const peaks = await computeWaveformPeaks(sampleWavPath, 60);
  assert.equal(peaks.length, 60);
  assert.ok(peaks.some((p) => p > 0.5));

  const ledger = createPublishingLedger(join(root, "publishing.sqlite"));
  let ytLaunched = null;
  const server = createPublishingServer({
    projectRoot: process.cwd(),
    dataRoot: root,
    artifactRoot: root,
    ledger,
    renderProjectImpl: async ({ artifactRoot, project, resolved }) => {
      const raw = join(artifactRoot, `mock-proj-${Date.now()}.mp4`);
      const bytes = Buffer.from(`rendered-${project.projectId}-${resolved.renderKey}`);
      await writeFile(raw, bytes);
      const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      const ref = await storeArtifact({
        projectRoot: process.cwd(),
        videoPath: raw,
        artifactRoot,
        expectedHash: hash,
      });
      return {
        artifactRelativePath: ref,
        artifactHash: hash,
        treatmentId: resolved.treatment.id,
        treatmentVersion: resolved.treatment.version,
      };
    },
    runYouTubeJobImpl: async (opts) => {
      ytLaunched = opts;
      return { mode: opts.mode, message: "Stub YouTube run completed." };
    },
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  t.after(() => {
    server.close();
    ledger.close();
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  // 1. Upload local WAV with transcript
  const wavBase64 = (await readFile(sampleWavPath)).toString("base64");
  const uploaded = await httpReq(baseUrl, "POST", "/api/studio/projects/upload", {
    filename: "founder-memo.wav",
    base64Data: wavBase64,
    title: "Founder Voice Memo",
    subtitle: "OFFLINE MEMO",
    transcript: "Local first creative tools never lock you in.",
  });
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.json.project.title, "Founder Voice Memo");
  assert.equal(uploaded.json.project.waveformPeaks.length, 120);
  assert.equal(uploaded.json.project.captions.length, 8);

  // 2. Stream uploaded project audio & cover
  const audioRes = await httpReq(baseUrl, "GET", uploaded.json.project.audioUrl);
  assert.equal(audioRes.status, 200);
  assert.ok(audioRes.buffer.length > 1000);
  const coverRes = await httpReq(baseUrl, "GET", uploaded.json.project.coverUrl);
  assert.equal(coverRes.status, 200);

  // 3. Create sample project
  const sampleProj = await httpReq(baseUrl, "POST", "/api/studio/projects/from-sample", {});
  assert.equal(sampleProj.status, 201);
  assert.equal(sampleProj.json.project.sourceKind, "sample");

  // 4. Render local project into approval queue (always queued!)
  const renderRes = await httpReq(
    baseUrl,
    "POST",
    `/api/studio/projects/${uploaded.json.project.projectId}/render`,
    { templateId: "wave-ribbon", variationId: "swiss-mono" },
  );
  assert.equal(renderRes.status, 202);
  let doneJob = null;
  for (let i = 0; i < 60; i++) {
    const jobs = await httpReq(baseUrl, "GET", "/api/studio/jobs");
    const found = jobs.json.jobs.find((j) => j.jobId === renderRes.json.job.jobId);
    if (found && found.status !== "running") {
      doneJob = found;
      break;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(doneJob?.status, "completed");
  assert.equal(ledger.getPublishingItem(doneJob.itemIds[0])?.state, "queued");

  // 5. YouTube URL validation & launch
  const badYt = await httpReq(baseUrl, "POST", "/api/studio/jobs/youtube-url", {
    url: "https://example.com/not-youtube",
  });
  assert.equal(badYt.status, 400);

  const okYt = await httpReq(baseUrl, "POST", "/api/studio/jobs/youtube-url", {
    url: "https://youtu.be/dQw4w9WgXcQ",
    mode: "candidate-review",
    selector: "transcript-llm",
    templateId: "quote-cinema",
    variationId: "warm-amber",
  });
  assert.equal(okYt.status, 202);
  assert.equal(okYt.json.source.videoId, "dQw4w9WgXcQ");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(ytLaunched?.mode, "candidate-review");
  assert.equal(ytLaunched?.selection.variationId, "warm-amber");
});
