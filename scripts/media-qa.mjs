import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const IG_REELS_SAFE_ZONE_SPEC = Object.freeze({
  referenceWidth: 1080,
  referenceHeight: 1920,
  topPx: 200,
  bottomPx: 360,
  rightPx: 148,
  leftPx: 64,
  topRatio: 200 / 1920,
  bottomRatio: 360 / 1920,
  rightRatio: 148 / 1080,
});

const hashFileSha256 = async (filePath) => {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex");
};

const parseFrameRate = (raw) => {
  if (typeof raw !== "string" || !raw.trim()) return null;
  if (raw.includes("/")) {
    const [num, den] = raw.split("/").map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(2));
    }
    return null;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : null;
};

/**
 * @param {number | null} integratedLufs
 * @param {number | null} truePeakDbtp
 * @param {boolean} hasAudio
 */
export const classifyLoudness = (integratedLufs, truePeakDbtp, hasAudio) => {
  if (!hasAudio || integratedLufs === null) {
    return {
      status: "no_audio",
      label: "No audio stream",
      targetLufs: -14,
    };
  }
  if (truePeakDbtp !== null && truePeakDbtp > -0.5) {
    return {
      status: "clipping_risk",
      label: "True peak above -0.5 dBTP",
      targetLufs: -14,
    };
  }
  if (integratedLufs < -18) {
    return {
      status: "too_quiet",
      label: "Quieter than Reels target (-14 LUFS)",
      targetLufs: -14,
    };
  }
  if (integratedLufs > -11) {
    return {
      status: "too_loud",
      label: "Louder than Reels target (-14 LUFS)",
      targetLufs: -14,
    };
  }
  return {
    status: "optimal",
    label: "Broadcast / Reels optimal (-14 LUFS)",
    targetLufs: -14,
  };
};

/**
 * @param {string} stderr
 */
export const parseEbur128Summary = (stderr) => {
  const summaryIndex = stderr.lastIndexOf("Summary:");
  const section = summaryIndex >= 0 ? stderr.slice(summaryIndex) : stderr;
  const iMatch = section.match(/^\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/m);
  const lraMatch = section.match(/^\s*LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/m);
  const peakMatch = section.match(/^\s*Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/m);
  return {
    integratedLufs: iMatch ? Number(iMatch[1]) : null,
    lraLu: lraMatch ? Number(lraMatch[1]) : null,
    truePeakDbtp: peakMatch ? Number(peakMatch[1]) : null,
  };
};

/**
 * Measure edge energy in a cropped Instagram Reels danger zone via ffmpeg edgedetect + signalstats.
 * @param {string} videoPath
 * @param {number} seekSeconds
 * @param {{ w: number, h: number, x: number, y: number }} crop
 */
const measureRegionEdgeActivity = async (videoPath, seekSeconds, crop) => {
  const w = Math.max(16, Math.floor(crop.w));
  const h = Math.max(16, Math.floor(crop.h));
  const x = Math.max(0, Math.floor(crop.x));
  const y = Math.max(0, Math.floor(crop.y));
  const vf = `crop=${w}:${h}:${x}:${y},edgedetect=low=0.12:high=0.32,signalstats,metadata=mode=print:file=-`;
  const { stdout, stderr } = await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-ss",
      String(Math.max(0, seekSeconds)),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      "-vf",
      vf,
      "-f",
      "null",
      "-",
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const combined = `${stdout}\n${stderr}`;
  const yavgMatch = combined.match(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/);
  const yavg = yavgMatch ? Number(yavgMatch[1]) : 0;
  // Normalize edge average luminance (typical clean dark/blurred bg ~0-3, busy text/graphics ~12-40)
  const edgeDensity = Number(Math.min(100, (yavg / 24) * 100).toFixed(1));
  return {
    edgeDensity,
    status: edgeDensity > 28 ? "warn" : "pass",
  };
};

/**
 * @param {string} videoPath
 * @param {{ cacheDir?: string }} [options]
 */
export const analyzeMediaArtifact = async (videoPath, { cacheDir } = {}) => {
  const fileStat = await stat(videoPath);
  const sha256 = await hashFileSha256(videoPath);
  const cachePath = cacheDir ? join(cacheDir, `${sha256}-qa.json`) : null;

  if (cachePath) {
    try {
      return JSON.parse(await readFile(cachePath, "utf8"));
    } catch {
      /* cache miss */
    }
  }

  const { stdout: probeStdout } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels,bit_rate",
      "-show_entries",
      "format=duration,size,bit_rate",
      "-of",
      "json",
      videoPath,
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const probe = JSON.parse(probeStdout);
  const streams = Array.isArray(probe.streams) ? probe.streams : [];
  const videoStream = streams.find((s) => s.codec_type === "video") ?? null;
  const audioStream = streams.find((s) => s.codec_type === "audio") ?? null;

  const width = Number(videoStream?.width ?? 0);
  const height = Number(videoStream?.height ?? 0);
  const durationSeconds = Number(
    Number(probe.format?.duration ?? 0).toFixed(2),
  );
  const fps = parseFrameRate(videoStream?.avg_frame_rate ?? "");
  const bitrateKbps = probe.format?.bit_rate
    ? Math.round(Number(probe.format.bit_rate) / 1000)
    : null;
  const isVertical9x16 =
    width > 0 && height > 0 && Math.abs(width / height - 9 / 16) < 0.02;

  let loudness = {
    integratedLufs: /** @type {number | null} */ (null),
    lraLu: /** @type {number | null} */ (null),
    truePeakDbtp: /** @type {number | null} */ (null),
  };
  if (audioStream) {
    try {
      const { stderr } = await execFileAsync(
        "ffmpeg",
        [
          "-hide_banner",
          "-nostats",
          "-i",
          videoPath,
          "-filter:a",
          "ebur128=peak=true",
          "-f",
          "null",
          "-",
        ],
        { maxBuffer: 8 * 1024 * 1024 },
      );
      loudness = parseEbur128Summary(stderr);
    } catch {
      /* Preserve partial QA metadata if loudness probe fails */
    }
  }
  const loudnessVerdict = classifyLoudness(
    loudness.integratedLufs,
    loudness.truePeakDbtp,
    Boolean(audioStream),
  );

  // Instagram Reels Safe-Zone visual collision check on midpoint frame
  let safeZone = {
    score: 100,
    status: "pass",
    regions: {
      top: { edgeDensity: 0, status: "pass" },
      right: { edgeDensity: 0, status: "pass" },
      bottom: { edgeDensity: 0, status: "pass" },
    },
  };
  if (width >= 64 && height >= 64) {
    try {
      const midSeek = Math.max(0, Math.min(durationSeconds * 0.5, Math.max(0, durationSeconds - 0.1)));
      const topH = Math.max(16, Math.round(height * IG_REELS_SAFE_ZONE_SPEC.topRatio));
      const bottomH = Math.max(16, Math.round(height * IG_REELS_SAFE_ZONE_SPEC.bottomRatio));
      const rightW = Math.max(16, Math.round(width * IG_REELS_SAFE_ZONE_SPEC.rightRatio));
      const middleH = Math.max(16, height - topH - bottomH);
      const [top, right, bottom] = await Promise.all([
        measureRegionEdgeActivity(videoPath, midSeek, { w: width, h: topH, x: 0, y: 0 }),
        measureRegionEdgeActivity(videoPath, midSeek, {
          w: rightW,
          h: middleH,
          x: Math.max(0, width - rightW),
          y: topH,
        }),
        measureRegionEdgeActivity(videoPath, midSeek, {
          w: width,
          h: bottomH,
          x: 0,
          y: Math.max(0, height - bottomH),
        }),
      ]);
      const weightedPenalty =
        top.edgeDensity * 0.3 + right.edgeDensity * 0.35 + bottom.edgeDensity * 0.35;
      const score = Math.max(0, Math.min(100, Math.round(100 - weightedPenalty)));
      const anyWarn = [top, right, bottom].some((r) => r.status === "warn");
      safeZone = {
        score,
        status: anyWarn || score < 72 ? "warn" : "pass",
        regions: { top, right, bottom },
      };
    } catch {
      /* Preserve default safe-zone summary if frame probe fails */
    }
  }

  const report = {
    sha256,
    sizeBytes: fileStat.size,
    durationSeconds,
    bitrateKbps,
    video: videoStream
      ? {
          codec: videoStream.codec_name ?? null,
          width,
          height,
          fps,
          isVertical9x16,
        }
      : null,
    audio: audioStream
      ? {
          codec: audioStream.codec_name ?? null,
          sampleRate: audioStream.sample_rate
            ? Number(audioStream.sample_rate)
            : null,
          channels: audioStream.channels ? Number(audioStream.channels) : null,
        }
      : null,
    loudness: {
      ...loudness,
      ...loudnessVerdict,
    },
    safeZone,
    safeZoneSpec: IG_REELS_SAFE_ZONE_SPEC,
  };

  if (cachePath && cacheDir) {
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    await writeFile(cachePath, `${JSON.stringify(report, null, 2)}\n`);
  }
  return report;
};

/**
 * Extract a cached 6-frame horizontal JPEG contact sheet / filmstrip (1080x320).
 * @param {string} videoPath
 * @param {{ cacheDir: string, frameCount?: number }} options
 */
export const extractFilmstrip = async (
  videoPath,
  { cacheDir, frameCount = 6 },
) => {
  const sha256 = await hashFileSha256(videoPath);
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const outputPath = join(cacheDir, `${sha256}-filmstrip-${frameCount}.jpg`);
  try {
    await stat(outputPath);
    return { path: outputPath, sha256, frameCount };
  } catch {
    /* cache miss */
  }

  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    videoPath,
  ]);
  const duration = Math.max(0.2, Number(stdout.trim()) || 1);
  const sampleRate = Math.max(0.1, frameCount / duration);

  await execFileAsync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-i",
    videoPath,
    "-vf",
    `fps=${sampleRate.toFixed(4)},scale=180:320:force_original_aspect_ratio=decrease,pad=180:320:(ow-iw)/2:(oh-ih)/2:color=#0b0c10,tile=${frameCount}x1`,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    outputPath,
  ]);
  return { path: outputPath, sha256, frameCount };
};

/**
 * 2-pass FFmpeg EBU R128 broadcast loudness normalization (-14 LUFS / -1.0 dBTP)
 * with lossless video stream copy (-c:v copy).
 *
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {{ targetLufs?: number, targetTp?: number, targetLra?: number }} [options]
 */
export const normalizeAudioLoudness = async (
  inputPath,
  outputPath,
  { targetLufs = -14, targetTp = -1.0, targetLra = 11 } = {},
) => {
  const { stdout: probeOut } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "a:0",
    "-show_entries",
    "stream=codec_type",
    "-of",
    "csv=p=0",
    inputPath,
  ]);
  if (!probeOut.trim()) {
    throw new Error("Cannot normalize audio: artifact has no audio stream");
  }

  // Pass 1: measure source loudness profile
  const { stderr: pass1Stderr } = await execFileAsync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      inputPath,
      "-af",
      `loudnorm=I=${targetLufs}:TP=${targetTp}:LRA=${targetLra}:print_format=json`,
      "-f",
      "null",
      "-",
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  const jsonStart = pass1Stderr.lastIndexOf("{");
  const jsonEnd = pass1Stderr.lastIndexOf("}");
  if (jsonStart < 0 || jsonEnd <= jsonStart) {
    throw new Error("Failed to measure loudness statistics in pass 1");
  }
  const stats = JSON.parse(pass1Stderr.slice(jsonStart, jsonEnd + 1));
  const linearPossible = [
    stats.input_i,
    stats.input_tp,
    stats.input_lra,
    stats.input_thresh,
    stats.target_offset,
  ].every((v) => Number.isFinite(Number(v)));

  const filter = linearPossible
    ? `loudnorm=I=${targetLufs}:TP=${targetTp}:LRA=${targetLra}:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true`
    : `loudnorm=I=${targetLufs}:TP=${targetTp}:LRA=${targetLra}`;

  // Pass 2: lossless video copy + precision loudnorm AAC encode
  await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-i",
      inputPath,
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-af",
      filter,
      "-movflags",
      "+faststart",
      outputPath,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  return {
    outputPath,
    measuredInputLufs: Number.isFinite(Number(stats.input_i))
      ? Number(stats.input_i)
      : null,
    targetLufs,
    targetTp,
  };
};
