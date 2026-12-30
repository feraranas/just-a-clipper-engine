import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { promisify } from "node:util";

import { parseSrt } from "@remotion/captions";
import {
  hashFile as hashArtifactFile,
  storeArtifact,
} from "./artifact-store.mjs";
import { openSqlite } from "./sqlite-open.mjs";
import { resolveTemplateSelection } from "../src/templates/catalog.mjs";
import { treatmentRegistry } from "./treatment-registry.mjs";

const execFileAsync = promisify(execFile);

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const ALLOWED_MEDIA_EXTENSIONS = new Set([
  ".wav",
  ".mp3",
  ".m4a",
  ".aac",
  ".ogg",
  ".flac",
  ".mp4",
  ".mov",
  ".webm",
]);

/**
 * Parse raw transcript text, SRT subtitles, or Remotion Caption[] JSON into normalized timed captions.
 * @param {string | Array<Record<string, any>> | null | undefined} input
 * @param {number} durationSeconds
 */
export const buildTimedCaptions = (input, durationSeconds) => {
  const safeDurationMs = Math.max(500, Math.round(durationSeconds * 1000));

  if (Array.isArray(input)) {
    return input
      .filter((c) => c && typeof c.text === "string" && c.text.trim())
      .map((c) => ({
        text: String(c.text),
        startMs: Math.max(0, Math.round(Number(c.startMs) || 0)),
        endMs: Math.max(
          Math.round(Number(c.startMs) || 0) + 60,
          Math.round(Number(c.endMs) || 0),
        ),
        timestampMs: Math.round(
          Number(c.timestampMs ?? ((Number(c.startMs) || 0) + (Number(c.endMs) || 0)) / 2),
        ),
        confidence: typeof c.confidence === "number" ? c.confidence : null,
      }));
  }

  if (typeof input !== "string" || !input.trim()) {
    return [
      {
        text: "Click Edit Captions to refine your transcript.",
        startMs: 100,
        endMs: Math.min(safeDurationMs, 3000),
        timestampMs: Math.min(safeDurationMs, 1500),
        confidence: null,
      },
    ];
  }

  const trimmed = input.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return buildTimedCaptions(parsed, durationSeconds);
      }
    } catch {
      /* fall through to plain text */
    }
  }

  // Detect SRT timestamp syntax
  if (/\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(trimmed)) {
    try {
      const { captions } = parseSrt({ input: trimmed });
      const words = [];
      for (const cue of captions) {
        const tokens = cue.text.trim().split(/\s+/).filter(Boolean);
        if (!tokens.length) continue;
        const span = Math.max(120, cue.endMs - cue.startMs);
        const step = span / tokens.length;
        tokens.forEach((word, i) => {
          const startMs = Math.round(cue.startMs + i * step);
          const endMs = Math.round(cue.startMs + (i + 1) * step);
          words.push({
            text: i === 0 && words.length === 0 ? word : ` ${word}`,
            startMs,
            endMs: Math.max(startMs + 60, endMs),
            timestampMs: Math.round((startMs + endMs) / 2),
            confidence: null,
          });
        });
      }
      if (words.length > 0) return words;
    } catch {
      /* fall through to plain text */
    }
  }

  // Distribute plain transcript words proportionally across audio duration
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const totalWeight = words.reduce((sum, w) => sum + Math.max(2, w.length), 0);
  const startOffset = Math.min(200, Math.round(safeDurationMs * 0.03));
  const usableMs = Math.max(300, safeDurationMs - startOffset * 2);
  let cursor = startOffset;
  return words.map((word, idx) => {
    const share = (Math.max(2, word.length) / totalWeight) * usableMs;
    const startMs = Math.round(cursor);
    const endMs = Math.max(startMs + 60, Math.round(cursor + share));
    cursor += share;
    return {
      text: idx === 0 ? word : ` ${word}`,
      startMs,
      endMs,
      timestampMs: Math.round((startMs + endMs) / 2),
      confidence: null,
    };
  });
};

/**
 * Extract 120 normalized RMS waveform peaks (0..1) from an audio file via FFmpeg raw f32le PCM.
 * @param {string} audioPath
 * @param {number} [buckets]
 * @returns {Promise<number[]>}
 */
export const computeWaveformPeaks = async (audioPath, buckets = 120) => {
  const { stdout } = await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      audioPath,
      "-ac",
      "1",
      "-ar",
      "4000",
      "-f",
      "f32le",
      "pipe:1",
    ],
    { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 },
  );
  const sampleCount = Math.floor(stdout.byteLength / 4);
  if (sampleCount === 0) {
    return Array.from({ length: buckets }, () => 0.1);
  }
  const view = new Float32Array(
    stdout.buffer,
    stdout.byteOffset,
    sampleCount,
  );
  const step = Math.max(1, Math.floor(sampleCount / buckets));
  /** @type {number[]} */
  const raw = [];
  let maxPeak = 0.001;
  for (let b = 0; b < buckets; b++) {
    const start = Math.min(sampleCount - 1, Math.floor((b / buckets) * sampleCount));
    const end = Math.min(sampleCount, start + step);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = view[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    if (rms > maxPeak) maxPeak = rms;
    raw.push(rms);
  }
  return raw.map((v) => Number(Math.min(1, v / maxPeak).toFixed(3)));
};

/**
 * Extract normalized WAV audio, optional video poster / fallback cover JPEG, duration, and RMS waveform peaks.
 * @param {{ inputPath: string, outputDir: string, fallbackCoverPath: string }} params
 */
export const ingestLocalMedia = async ({
  inputPath,
  outputDir,
  fallbackCoverPath,
}) => {
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const { stdout: probeStdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type",
    "-show_entries",
    "format=duration",
    "-of",
    "json",
    inputPath,
  ]);
  const probe = JSON.parse(probeStdout);
  const streams = Array.isArray(probe.streams) ? probe.streams : [];
  const hasAudio = streams.some((s) => s.codec_type === "audio");
  const hasVideo = streams.some((s) => s.codec_type === "video");
  if (!hasAudio) {
    throw new Error("Uploaded media file does not contain an audio track.");
  }

  const audioPath = join(outputDir, "audio.wav");
  await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-i",
      inputPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "44100",
      "-c:a",
      "pcm_s16le",
      audioPath,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );

  const coverPath = join(outputDir, "cover.jpg");
  let coverExtracted = false;
  if (hasVideo) {
    try {
      await execFileAsync("ffmpeg", [
        "-v",
        "error",
        "-y",
        "-i",
        inputPath,
        "-frames:v",
        "1",
        "-q:v",
        "3",
        coverPath,
      ]);
      coverExtracted = existsSync(coverPath);
    } catch {
      coverExtracted = false;
    }
  }
  if (!coverExtracted) {
    await copyFile(fallbackCoverPath, coverPath);
  }

  const durationSeconds = Number(
    Math.max(0.5, Number(probe.format?.duration ?? 3)).toFixed(2),
  );
  const waveformPeaks = await computeWaveformPeaks(audioPath, 120);
  return { audioPath, coverPath, durationSeconds, waveformPeaks };
};

/**
 * Trim captions cleanly to a [trimStartSec, trimEndSec] window, rebasing timestamps to 0ms.
 * @param {Array<{ text: string, startMs: number, endMs: number, timestampMs?: number, confidence?: number | null }>} captions
 * @param {number} trimStartSec
 * @param {number} trimEndSec
 */
export const trimAndRebaseProjectCaptions = (
  captions,
  trimStartSec,
  trimEndSec,
) => {
  const startMs = Math.round(trimStartSec * 1000);
  const endMs = Math.round(trimEndSec * 1000);
  const trimmed = captions
    .filter((c) => c.endMs > startMs && c.startMs < endMs)
    .map((c, idx) => {
      const nextStart = Math.max(0, c.startMs - startMs);
      const nextEnd = Math.max(nextStart + 60, Math.min(endMs - startMs, c.endMs - startMs));
      return {
        text: idx === 0 ? c.text.trimStart() : c.text,
        startMs: nextStart,
        endMs: nextEnd,
        timestampMs: Math.round((nextStart + nextEnd) / 2),
        confidence: c.confidence ?? null,
      };
    });
  return trimmed.length > 0
    ? trimmed
    : [
        {
          text: "Trimmed audio clip",
          startMs: 0,
          endMs: Math.max(300, endMs - startMs),
          timestampMs: Math.max(150, Math.round((endMs - startMs) / 2)),
          confidence: null,
        },
      ];
};

/**
 * SQLite store for local Clipper Studio projects (`studio-projects.sqlite`).
 * @param {string} dbPath
 */
export const createStudioProjectStore = (dbPath) => {
  const db = openSqlite(dbPath, {
    ensureDir: true,
    securePermissions: true,
  });
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_projects (
      id TEXT PRIMARY KEY,
      record TEXT NOT NULL CHECK(json_valid(record)),
      updated_at TEXT NOT NULL
    ) STRICT;
  `);

  const decode = (row) => (row ? JSON.parse(String(row.record)) : null);

  return {
    list: () =>
      db
        .prepare("SELECT record FROM studio_projects ORDER BY updated_at DESC")
        .all()
        .map(decode),
    get: (id) =>
      decode(
        db.prepare("SELECT record FROM studio_projects WHERE id = ?").get(id),
      ),
    save: (project) => {
      const updated = {
        ...project,
        updatedAt: new Date().toISOString(),
      };
      db.prepare(
        `INSERT INTO studio_projects(id, record, updated_at)
         VALUES(?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`,
      ).run(updated.projectId, JSON.stringify(updated), updated.updatedAt);
      return updated;
    },
    close: () => db.close(),
  };
};

/**
 * Render a local Studio project (applying trim bounds, edited captions, and selected template)
 * through Remotion into durable content-addressed storage.
 *
 * @param {{
 *   projectRoot: string,
 *   artifactRoot: string,
 *   project: Record<string, any>,
 *   resolved: { selection: any, treatment: { id: string, version: string }, compositionId: string },
 *   brandTheme?: Record<string, any> | null,
 *   brandLogoPath?: string | null,
 *   onProgress?: (stage: string, detail: string) => void,
 * }} params
 */
export const renderStudioProject = async ({
  projectRoot,
  artifactRoot,
  project,
  resolved,
  brandTheme = null,
  brandLogoPath = null,
  onProgress,
}) => {
  const treatment = treatmentRegistry.get(
    resolved.treatment.id,
    resolved.treatment.version,
  );
  const stageSlug = `studio-proj-${randomUUID().slice(0, 12)}`;
  const stageRelDir = `generated/${stageSlug}`;
  const stageAbsDir = join(projectRoot, "public", stageRelDir);
  const tmpDir = join(artifactRoot, ".studio-tmp");
  await mkdir(stageAbsDir, { recursive: true });
  await mkdir(tmpDir, { recursive: true, mode: 0o700 });

  try {
    const trimStart = Math.max(0, Number(project.trimStartSeconds) || 0);
    const trimEnd = Math.min(
      Number(project.durationSeconds) || 3,
      Math.max(trimStart + 0.5, Number(project.trimEndSeconds) || project.durationSeconds || 3),
    );
    const clipDuration = Math.max(0.5, trimEnd - trimStart);

    const stagedAudioPath = join(stageAbsDir, "audio.wav");
    onProgress?.("trimming", `Trimming audio ${trimStart.toFixed(1)}s → ${trimEnd.toFixed(1)}s`);
    await execFileAsync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-y",
        "-ss",
        String(trimStart),
        "-t",
        String(clipDuration),
        "-i",
        project.audioPath,
        "-c:a",
        "pcm_s16le",
        stagedAudioPath,
      ],
      { maxBuffer: 8 * 1024 * 1024 },
    );

    const stagedCoverPath = join(stageAbsDir, "cover.jpg");
    await copyFile(project.coverPath, stagedCoverPath);

    const rebasedCaptions = trimAndRebaseProjectCaptions(
      Array.isArray(project.captions) ? project.captions : [],
      trimStart,
      trimEnd,
    );
    const stagedCaptionsPath = join(stageAbsDir, "captions.json");
    await writeFile(
      stagedCaptionsPath,
      `${JSON.stringify(rebasedCaptions, null, 2)}\n`,
    );

    const props = treatment.buildProps({
      title: project.title,
      assets: [
        { role: "audio", relativePath: `public/${stageRelDir}/audio.wav` },
        { role: "captions", relativePath: `public/${stageRelDir}/captions.json` },
        { role: "thumbnail", relativePath: `public/${stageRelDir}/cover.jpg` },
      ],
    });
    if (project.subtitle && resolved.compositionId !== "AudiogramBasic") {
      props.subtitle = project.subtitle;
    }
    if (brandTheme && resolved.compositionId !== "AudiogramBasic") {
      let stagedLogoSrc = brandTheme.logoSrc;
      if (brandLogoPath && existsSync(brandLogoPath)) {
        const logoExt = extname(brandLogoPath).toLowerCase() || ".png";
        const stagedLogoFile = `brand-logo${logoExt}`;
        await copyFile(brandLogoPath, join(stageAbsDir, stagedLogoFile));
        stagedLogoSrc = `${stageRelDir}/${stagedLogoFile}`;
      }
      props.brandOverride = {
        ...brandTheme,
        ...(stagedLogoSrc ? { logoSrc: stagedLogoSrc } : {}),
      };
    }

    const propsFile = join(tmpDir, `${stageSlug}.props.json`);
    const rawOutputPath = join(tmpDir, `${stageSlug}.mp4`);
    await writeFile(propsFile, `${JSON.stringify(props, null, 2)}\n`);

    const frames = Math.max(30, Math.min(900, Math.ceil(clipDuration * 30)));
    onProgress?.("rendering", `Rendering ${resolved.compositionId} (${frames} frames)`);

    const remotionBin = join(projectRoot, "node_modules/.bin/remotion");
    await execFileAsync(
      remotionBin,
      [
        "render",
        "src/index.ts",
        resolved.compositionId,
        rawOutputPath,
        `--props=${propsFile}`,
        `--frames=0-${frames - 1}`,
        "--codec=h264",
        "--log=error",
      ],
      { cwd: projectRoot, maxBuffer: 16 * 1024 * 1024 },
    );

    const artifactHash = await hashArtifactFile(rawOutputPath);
    const artifactRelativePath = await storeArtifact({
      projectRoot,
      videoPath: rawOutputPath,
      artifactRoot,
      expectedHash: artifactHash,
    });
    return {
      artifactRelativePath,
      artifactHash,
      treatmentId: resolved.treatment.id,
      treatmentVersion: resolved.treatment.version,
    };
  } finally {
    await rm(stageAbsDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

/**
 * Validate uploaded filename extension against the media allowlist.
 * @param {string} filename
 */
export const validateUploadFilename = (filename) => {
  const safeBase = String(filename || "upload.wav")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 120);
  const ext = extname(safeBase).toLowerCase();
  if (!ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported media format (${ext || "none"}). Allowed: ${[...ALLOWED_MEDIA_EXTENSIONS].join(", ")}`,
    );
  }
  return { safeBase, ext };
};

/**
 * Validate and apply partial edits (title, subtitle, trimStartSeconds, trimEndSeconds,
 * captions, templateSelection, brandKitId) to an existing local Studio project.
 * Fails closed with a 400-tagged Error on out-of-range trim windows or malformed captions.
 *
 * @param {Record<string, any>} existing
 * @param {Record<string, any>} patch
 */
export const validateAndApplyProjectUpdate = (existing, patch) => {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw Object.assign(new Error("Project update payload must be an object"), {
      statusCode: 400,
    });
  }

  const badRequest = (message) =>
    Object.assign(new Error(message), { statusCode: 400 });

  const durationSeconds = Math.max(0.5, Number(existing.durationSeconds) || 0.5);
  let title = existing.title;
  if (patch.title !== undefined) {
    if (typeof patch.title !== "string" || !patch.title.trim()) {
      throw badRequest("title must be a non-empty string");
    }
    title = patch.title.trim().slice(0, 140);
  }

  let subtitle = existing.subtitle ?? "CLIPPER STUDIO";
  if (patch.subtitle !== undefined) {
    if (typeof patch.subtitle !== "string") {
      throw badRequest("subtitle must be a string");
    }
    subtitle = patch.subtitle.trim().slice(0, 60) || "CLIPPER STUDIO";
  }

  let trimStartSeconds = Number(existing.trimStartSeconds ?? 0);
  let trimEndSeconds = Number(existing.trimEndSeconds ?? durationSeconds);
  if (patch.trimStartSeconds !== undefined) {
    const val = Number(patch.trimStartSeconds);
    if (!Number.isFinite(val) || val < 0) {
      throw badRequest("trimStartSeconds must be a finite number >= 0");
    }
    trimStartSeconds = Number(val.toFixed(2));
  }
  if (patch.trimEndSeconds !== undefined) {
    const val = Number(patch.trimEndSeconds);
    if (!Number.isFinite(val) || val <= 0) {
      throw badRequest("trimEndSeconds must be a finite number > 0");
    }
    if (val > durationSeconds + 0.05) {
      throw badRequest(
        `trimEndSeconds (${val}) exceeds audio duration (${durationSeconds}s)`,
      );
    }
    trimEndSeconds = Number(Math.min(durationSeconds, val).toFixed(2));
  }
  if (trimStartSeconds >= trimEndSeconds) {
    throw badRequest("trimStartSeconds must be strictly less than trimEndSeconds");
  }
  if (trimEndSeconds - trimStartSeconds < 0.5) {
    throw badRequest("Trimmed clip duration must be at least 0.5 seconds");
  }

  let captions = existing.captions ?? [];
  if (patch.captions !== undefined) {
    if (!Array.isArray(patch.captions) || patch.captions.length === 0) {
      throw badRequest("captions must be a non-empty array");
    }
    if (patch.captions.length > 5000) {
      throw badRequest("captions exceeds maximum limit of 5000 cues");
    }
    const normalized = [];
    for (let i = 0; i < patch.captions.length; i++) {
      const cue = patch.captions[i];
      if (!cue || typeof cue !== "object" || typeof cue.text !== "string") {
        throw badRequest(`Invalid caption entry at index ${i}`);
      }
      if (!cue.text.trim()) {
        throw badRequest(`Caption text at index ${i} cannot be empty`);
      }
      const startMs = Math.round(Number(cue.startMs));
      const endMs = Math.round(Number(cue.endMs));
      if (!Number.isFinite(startMs) || startMs < 0) {
        throw badRequest(`Invalid startMs at caption index ${i}`);
      }
      if (!Number.isFinite(endMs) || endMs <= startMs) {
        throw badRequest(`Caption endMs must be greater than startMs at index ${i}`);
      }
      normalized.push({
        text: cue.text.slice(0, 200),
        startMs,
        endMs,
        timestampMs: Math.round((startMs + endMs) / 2),
        confidence: typeof cue.confidence === "number" ? cue.confidence : null,
      });
    }
    normalized.sort((a, b) => a.startMs - b.startMs);
    captions = normalized;
  }

  let templateSelection = existing.templateSelection;
  if (patch.templateSelection !== undefined) {
    if (
      !patch.templateSelection ||
      typeof patch.templateSelection !== "object"
    ) {
      throw badRequest("templateSelection must be an object");
    }
    try {
      const resolved = resolveTemplateSelection({
        templateId: patch.templateSelection.templateId,
        templateVersion: patch.templateSelection.templateVersion ?? "1",
        variationId: patch.templateSelection.variationId,
      });
      templateSelection = resolved.selection;
    } catch (error) {
      throw badRequest(
        error instanceof Error ? error.message : "Invalid templateSelection",
      );
    }
  }

  let brandKitId = existing.brandKitId ?? null;
  if (patch.brandKitId !== undefined) {
    if (patch.brandKitId === null || patch.brandKitId === "") {
      brandKitId = null;
    } else if (typeof patch.brandKitId === "string") {
      brandKitId = patch.brandKitId.trim().slice(0, 80);
    } else {
      throw badRequest("brandKitId must be a string or null");
    }
  }

  return {
    ...existing,
    title,
    subtitle,
    trimStartSeconds,
    trimEndSeconds,
    captions,
    templateSelection,
    brandKitId,
  };
};
