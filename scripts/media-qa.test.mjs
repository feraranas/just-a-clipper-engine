import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  analyzeMediaArtifact,
  classifyLoudness,
  extractFilmstrip,
  normalizeAudioLoudness,
  parseEbur128Summary,
} from "./media-qa.mjs";

test("parseEbur128Summary and classifyLoudness handle all broadcast ranges", () => {
  const sampleStderr = `
  Summary:
    Integrated loudness:
      I:         -14.2 LUFS
      Threshold: -24.5 LUFS
    Loudness range:
      LRA:         6.4 LU
    True peak:
      Peak:       -1.2 dBFS
  `;
  const parsed = parseEbur128Summary(sampleStderr);
  assert.equal(parsed.integratedLufs, -14.2);
  assert.equal(parsed.lraLu, 6.4);
  assert.equal(parsed.truePeakDbtp, -1.2);
  assert.equal(
    classifyLoudness(parsed.integratedLufs, parsed.truePeakDbtp, true).status,
    "optimal",
  );
  assert.equal(classifyLoudness(-22, -2, true).status, "too_quiet");
  assert.equal(classifyLoudness(-9.5, -1, true).status, "too_loud");
  assert.equal(classifyLoudness(-14, -0.1, true).status, "clipping_risk");
  assert.equal(classifyLoudness(null, null, false).status, "no_audio");
});

test("analyzeMediaArtifact and extractFilmstrip produce cached QA metrics and JPEG contact sheets", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "media-qa-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const videoPath = join(dir, "sample-9x16.mp4");
  const cacheDir = join(dir, "cache");
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=#0b0c10:s=540x960:d=2:r=30",
      "-i",
      join(process.cwd(), "public", "dialogue.wav"),
      "-t",
      "2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      videoPath,
    ],
    { stdio: "ignore" },
  );

  const report = await analyzeMediaArtifact(videoPath, { cacheDir });
  assert.equal(report.video.width, 540);
  assert.equal(report.video.height, 960);
  assert.equal(report.video.isVertical9x16, true);
  assert.equal(report.audio.codec, "aac");
  assert.equal(typeof report.loudness.integratedLufs, "number");
  assert.ok(report.safeZone.score >= 85 && report.safeZone.score <= 100);
  assert.equal(report.safeZone.status, "pass");

  // Second call hits SHA-256 disk cache identically
  const cached = await analyzeMediaArtifact(videoPath, { cacheDir });
  assert.deepEqual(cached, report);

  const filmstrip = await extractFilmstrip(videoPath, {
    cacheDir,
    frameCount: 6,
  });
  const jpegBytes = await readFile(filmstrip.path);
  assert.equal(jpegBytes[0], 0xff);
  assert.equal(jpegBytes[1], 0xd8);

  // 2-pass EBU R128 loudness normalization brings audio into optimal Reels target (-14 LUFS)
  const normalizedPath = join(dir, "normalized-9x16.mp4");
  const normResult = await normalizeAudioLoudness(videoPath, normalizedPath, {
    targetLufs: -14,
    targetTp: -1.0,
  });
  assert.equal(normResult.targetLufs, -14);
  const normalizedReport = await analyzeMediaArtifact(normalizedPath, {
    cacheDir,
  });
  assert.equal(normalizedReport.video.width, 540);
  assert.equal(normalizedReport.video.height, 960);
  assert.equal(normalizedReport.loudness.status, "optimal");
  assert.ok(
    normalizedReport.loudness.integratedLufs !== null &&
      normalizedReport.loudness.integratedLufs >= -17 &&
      normalizedReport.loudness.integratedLufs <= -11,
    `Expected normalized LUFS near -14, got ${normalizedReport.loudness.integratedLufs}`,
  );
});
