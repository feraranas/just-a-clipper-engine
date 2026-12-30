import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { listSceneBlocks } from "../src/Explainer/catalog.mjs";
import {
  listTemplates,
  resolveTemplateSelection,
} from "../src/templates/catalog.mjs";
import {
  artifactLocation,
  hashFile as hashArtifactFile,
  storeArtifact,
} from "./artifact-store.mjs";
import { createCandidateReviewStore } from "./candidate-review.mjs";
import { captureRegressionFixture } from "./capture-regression-fixture.mjs";
import { createExplainerWorkflow } from "./explainer/workflow.mjs";
import {
  IG_REELS_SAFE_ZONE_SPEC,
  analyzeMediaArtifact,
  extractFilmstrip,
  normalizeAudioLoudness,
} from "./media-qa.mjs";
import { resolveStorageConfig } from "./storage-config.mjs";
import {
  MAX_LOGO_BYTES,
  createStudioBrandKitStore,
  toBrandOverrideProps,
  validateBrandKitInput,
  validateLogoUpload,
} from "./studio-brand-kits.mjs";
import { runStudioPreflight } from "./studio-preflight.mjs";
import {
  MAX_UPLOAD_BYTES,
  buildTimedCaptions,
  computeWaveformPeaks,
  createStudioProjectStore,
  ingestLocalMedia,
  renderStudioProject,
  validateAndApplyProjectUpdate,
  validateUploadFilename,
} from "./studio-projects.mjs";
import { treatmentRegistry } from "./treatment-registry.mjs";
import { parseYouTubeVideoUrl } from "./youtube-url-core.mjs";

const execFileAsync = promisify(execFile);

const SAMPLE_ASSET_ALLOWLIST = new Map([
  ["dialogue.wav", "audio/wav"],
  ["captions.json", "application/json; charset=utf-8"],
  ["podcast-cover.jpeg", "image/jpeg"],
]);

const json = (response, status, payload) => {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  response.end(body);
};

const readJson = async (request, maxBytes = 2 * 1024 * 1024) => {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("Request payload exceeds size limit"), {
        statusCode: 413,
      });
    }
    chunks.push(buf);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  return body ? JSON.parse(body) : {};
};

const staticContentType = (filePath) => {
  switch (extname(filePath).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    default:
      return "application/octet-stream";
  }
};

/**
 * Stream a local file with optional HTTP Range support (206 Partial Content).
 * Falls back cleanly to 200 OK when no Range header is provided.
 * @param {import("node:http").IncomingMessage} request
 * @param {import("node:http").ServerResponse} response
 * @param {string} filePath
 * @param {string} mimeType
 */
export const streamFileWithRange = async (
  request,
  response,
  filePath,
  mimeType,
) => {
  const info = await stat(filePath);
  const rangeHeader = request.headers.range;
  if (typeof rangeHeader === "string" && /^bytes=\d*-\d*$/.test(rangeHeader)) {
    const [rawStart, rawEnd] = rangeHeader.replace(/^bytes=/, "").split("-");
    const start = rawStart ? Number(rawStart) : 0;
    const end = rawEnd ? Math.min(info.size - 1, Number(rawEnd)) : info.size - 1;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      start >= info.size
    ) {
      response.writeHead(416, {
        "content-range": `bytes */${info.size}`,
      });
      response.end();
      return;
    }
    response.writeHead(206, {
      "content-type": mimeType,
      "content-range": `bytes ${start}-${end}/${info.size}`,
      "accept-ranges": "bytes",
      "content-length": end - start + 1,
    });
    createReadStream(filePath, { start, end }).pipe(response);
    return;
  }

  response.writeHead(200, {
    "content-type": mimeType,
    "content-length": info.size,
    "accept-ranges": "bytes",
  });
  createReadStream(filePath).pipe(response);
};

/**
 * Default local Remotion sample renderer (100% offline using public/dialogue.wav + captions.json + podcast-cover.jpeg).
 * @param {{
 *   projectRoot: string,
 *   artifactRoot: string,
 *   resolved: ReturnType<typeof resolveTemplateSelection>,
 *   title: string,
 *   durationSeconds: number,
 *   brandTheme?: Record<string, any> | null,
 *   brandLogoPath?: string | null,
 *   onProgress?: (stage: string, detail: string) => void,
 * }} params
 */
const defaultRenderSample = async ({
  projectRoot,
  artifactRoot,
  resolved,
  title,
  durationSeconds,
  brandTheme = null,
  brandLogoPath = null,
  onProgress,
}) => {
  const treatment = treatmentRegistry.get(
    resolved.treatment.id,
    resolved.treatment.version,
  );
  const clipPackage = {
    title,
    assets: [
      { role: "audio", relativePath: "public/dialogue.wav" },
      { role: "captions", relativePath: "public/captions.json" },
      { role: "thumbnail", relativePath: "public/podcast-cover.jpeg" },
    ],
  };
  const props = treatment.buildProps(clipPackage);
  const slug = `${resolved.treatment.id}-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const tmpDir = join(artifactRoot, ".studio-tmp");
  const rawOutputPath = join(tmpDir, `${slug}.mp4`);
  const propsFile = join(tmpDir, `${slug}.props.json`);
  let logoStageAbsDir = null;
  await mkdir(tmpDir, { recursive: true, mode: 0o700 });

  try {
    if (brandTheme && resolved.compositionId !== "AudiogramBasic") {
      let stagedLogoSrc = brandTheme.logoSrc;
      if (brandLogoPath && existsSync(brandLogoPath)) {
        const logoStageRel = `generated/studio-logo-${randomUUID().slice(0, 10)}`;
        logoStageAbsDir = join(projectRoot, "public", logoStageRel);
        await mkdir(logoStageAbsDir, { recursive: true });
        const logoExt = extname(brandLogoPath).toLowerCase() || ".png";
        const logoFile = `brand-logo${logoExt}`;
        await copyFile(brandLogoPath, join(logoStageAbsDir, logoFile));
        stagedLogoSrc = `${logoStageRel}/${logoFile}`;
      }
      props.brandOverride = {
        ...brandTheme,
        ...(stagedLogoSrc ? { logoSrc: stagedLogoSrc } : {}),
      };
    }

    await writeFile(propsFile, `${JSON.stringify(props, null, 2)}\n`);

    const frames = Math.max(30, Math.min(300, Math.round(durationSeconds * 30)));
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
    if (logoStageAbsDir) {
      await rm(logoStageAbsDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }
};

/**
 * @param {{
 *   projectRoot: string,
 *   artifactRoot: string,
 *   sourcePath: string,
 *   item: any,
 * }} params
 */
const defaultNormalizeAudio = async ({
  projectRoot,
  artifactRoot,
  sourcePath,
  item,
}) => {
  const tmpDir = join(artifactRoot, ".studio-tmp");
  await mkdir(tmpDir, { recursive: true, mode: 0o700 });
  const rawOutputPath = join(
    tmpDir,
    `norm-${Date.now()}-${randomUUID().slice(0, 8)}.mp4`,
  );
  await normalizeAudioLoudness(sourcePath, rawOutputPath, {
    targetLufs: -14,
    targetTp: -1.0,
    targetLra: 11,
  });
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
    treatmentId: item.treatmentId ?? "audiogram-basic",
    treatmentVersion: item.treatmentVersion ?? "1",
  };
};

/**
 * Default local subprocess launcher for YouTube URL intake (audiogram-url.mjs or candidate-review-run.mjs).
 * @param {{
 *   projectRoot: string,
 *   dataRoot: string,
 *   sourceUrl: string,
 *   mode: "direct-render" | "candidate-review",
 *   selector: "transcript-llm" | "youtube-heatmap",
 *   selection: { templateId: string, templateVersion: string, variationId: string },
 *   onProgress?: (stage: string, detail: string) => void,
 * }} params
 */
const defaultRunYouTubeJob = async ({
  projectRoot,
  dataRoot,
  sourceUrl,
  mode,
  selector,
  selection,
  onProgress,
}) => {
  const scriptPath =
    mode === "candidate-review"
      ? join(projectRoot, "scripts", "candidate-review-run.mjs")
      : join(projectRoot, "scripts", "audiogram-url.mjs");
  const cliArgs =
    mode === "candidate-review"
      ? [scriptPath, "--url", sourceUrl, "--db", join(dataRoot, "candidate-reviews.sqlite")]
      : [
          scriptPath,
          "--url",
          sourceUrl,
          "--template",
          selection.templateId,
          "--template-version",
          selection.templateVersion,
          "--variation",
          selection.variationId,
        ];
  onProgress?.(
    "running",
    mode === "candidate-review"
      ? "Running transcript & Jev candidate review…"
      : `Running YouTube URL pipeline (${selection.templateId}/${selection.variationId})…`,
  );
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, cliArgs, {
      cwd: projectRoot,
      env: {
        ...process.env,
        AUDIOGRAM_DATA_ROOT: dataRoot,
        AUDIOGRAM_ARTIFACT_ROOT: dataRoot,
        AUDIOGRAM_CLIP_SELECTOR: selector,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8").slice(0, 64 * 1024);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8").slice(0, 16 * 1024);
    });
    child.on("error", rejectRun);
    child.on("close", (code) => {
      if (code !== 0) {
        rejectRun(
          new Error(
            stderr.trim().split("\n").at(-1) ||
              `YouTube pipeline exited with code ${code}`,
          ),
        );
        return;
      }
      let parsed = null;
      try {
        parsed = JSON.parse(stdout.trim());
      } catch {
        parsed = null;
      }
      if (parsed && parsed.status === "failed") {
        rejectRun(
          new Error(
            parsed.error?.message || "YouTube pipeline reported failure",
          ),
        );
        return;
      }
      resolveRun({
        mode,
        summary: parsed,
        message:
          mode === "candidate-review"
            ? "Candidate review completed and ready in Candidate Workbench."
            : "YouTube pipeline completed; check Reels Theater for new items.",
      });
    });
  });
};

/**
 * @param {{
 *   projectRoot?: string,
 *   dataRoot?: string,
 *   artifactRoot?: string,
 *   ledger: any,
 *   candidateDbPath?: string,
 *   projectsDbPath?: string,
 *   brandKitsDbPath?: string,
 *   jobsDbPath?: string,
 *   diagnosticsRoot?: string,
 *   studioPublicRoot?: string,
 *   renderSampleImpl?: typeof defaultRenderSample,
 *   renderProjectImpl?: typeof renderStudioProject,
 *   normalizeAudioImpl?: typeof defaultNormalizeAudio,
 *   runYouTubeJobImpl?: typeof defaultRunYouTubeJob,
 * }} options
 */
export const createStudioHandler = ({
  projectRoot = process.cwd(),
  dataRoot = undefined,
  artifactRoot = resolveStorageConfig().artifactRoot,
  ledger,
  candidateDbPath = undefined,
  projectsDbPath = undefined,
  brandKitsDbPath = undefined,
  jobsDbPath = undefined,
  diagnosticsRoot = undefined,
  studioPublicRoot = join(projectRoot, "public/studio"),
  renderSampleImpl = defaultRenderSample,
  renderProjectImpl = renderStudioProject,
  normalizeAudioImpl = defaultNormalizeAudio,
  runYouTubeJobImpl = undefined,
}) => {
  const effectiveDataRoot = dataRoot ?? artifactRoot;
  const effectiveCandidateDb =
    candidateDbPath ??
    process.env.AUDIOGRAM_CANDIDATE_DB ??
    join(effectiveDataRoot, "candidate-reviews.sqlite");
  const effectiveProjectsDb =
    projectsDbPath ?? join(effectiveDataRoot, "studio-projects.sqlite");
  const effectiveBrandKitsDb =
    brandKitsDbPath ?? join(effectiveDataRoot, "studio-brand-kits.sqlite");
  const effectiveJobsDb =
    jobsDbPath ??
    process.env.AUDIOGRAM_DEBUG_JOBS_DB_PATH ??
    process.env.AUDIOGRAM_JOB_STORE ??
    join(projectRoot, ".local/audiogram-helper-jobs.sqlite");
  const effectiveDiagnosticsRoot =
    diagnosticsRoot ??
    process.env.AUDIOGRAM_DEBUG_DIAGNOSTICS_ROOT ??
    process.env.AUDIOGRAM_DIAGNOSTICS_ROOT ??
    join(projectRoot, ".local/audiogram-helper/runs");
  const qaCacheDir = join(effectiveDataRoot, ".studio-qa-cache");

  /** @type {Array<Record<string, any>>} */
  const studioJobs = [];
  /** @type {Set<import("node:http").ServerResponse>} */
  const sseClients = new Set();

  const broadcast = (eventName, payload) => {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const withProjectStore = (fn) => {
    const store = createStudioProjectStore(effectiveProjectsDb);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };

  const withBrandKitStore = (fn) => {
    const store = createStudioBrandKitStore(effectiveBrandKitsDb);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };

  const toPublicBrandKitView = (kit) => ({
    brandKitId: kit.brandKitId,
    name: kit.name,
    palette: kit.palette,
    fontStyle: kit.fontStyle,
    handle: kit.handle ?? "",
    showProgressBar: kit.showProgressBar ?? true,
    showVisualizer: kit.showVisualizer ?? true,
    defaultTemplateSelection: kit.defaultTemplateSelection,
    logoUrl: kit.logoPath
      ? `/api/studio/brand-kits/${encodeURIComponent(kit.brandKitId)}/logo?v=${encodeURIComponent(kit.updatedAt ?? "")}`
      : null,
    createdAt: kit.createdAt,
    updatedAt: kit.updatedAt,
  });

  const resolveBrandThemeForRender = (brandKitId) => {
    if (!brandKitId || !existsSync(effectiveBrandKitsDb)) {
      return { brandTheme: null, brandLogoPath: null };
    }
    const kit = withBrandKitStore((store) => store.get(brandKitId));
    if (!kit) return { brandTheme: null, brandLogoPath: null };
    return {
      brandTheme: toBrandOverrideProps(kit),
      brandLogoPath: kit.logoPath ?? null,
    };
  };

  const toPublicProjectView = (project) => ({
    projectId: project.projectId,
    title: project.title,
    subtitle: project.subtitle ?? "CLIPPER STUDIO",
    sourceKind: project.sourceKind,
    originalFilename: project.originalFilename,
    durationSeconds: project.durationSeconds,
    trimStartSeconds: project.trimStartSeconds ?? 0,
    trimEndSeconds: project.trimEndSeconds ?? project.durationSeconds,
    waveformPeaks: project.waveformPeaks ?? [],
    captions: project.captions ?? [],
    templateSelection: project.templateSelection ?? {
      templateId: "editorial-kinetic",
      templateVersion: "1",
      variationId: "obsidian-gold",
    },
    brandKitId: project.brandKitId ?? null,
    audioUrl: `/api/studio/projects/${encodeURIComponent(project.projectId)}/audio`,
    coverUrl: `/api/studio/projects/${encodeURIComponent(project.projectId)}/cover`,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  });

  const withCandidateStore = (fn) => {
    if (!existsSync(effectiveCandidateDb)) {
      return { available: false, value: null };
    }
    const store = createCandidateReviewStore(effectiveCandidateDb);
    try {
      return { available: true, value: fn(store) };
    } finally {
      store.close();
    }
  };

  const withExplainerWorkflow = async (fn) => {
    if (!existsSync(effectiveCandidateDb)) {
      return { available: false, value: null };
    }
    const store = createCandidateReviewStore(effectiveCandidateDb);
    try {
      const workflow = createExplainerWorkflow({
        store,
        root: effectiveDataRoot,
      });
      return { available: true, value: await fn(store, workflow) };
    } finally {
      store.close();
    }
  };

  const hydrateExplainer = async (record, workflow) => {
    const production = record.production ?? { revision: 0, state: "selected" };
    const safeLoad = async (ref) => {
      if (!ref) return null;
      try {
        return await workflow.load(ref);
      } catch {
        return null;
      }
    };
    const [research, script, plan, audio] = await Promise.all([
      safeLoad(production.research),
      safeLoad(production.script),
      safeLoad(production.plan),
      safeLoad(production.audio),
    ]);
    const selectedCandidate =
      record.review?.candidates?.find(
        (c) => c.candidateId === record.selection,
      ) ?? null;
    return {
      reviewId: record.reviewId,
      source: record.source ?? null,
      selectedCandidate,
      revision: production.revision ?? 0,
      state: production.state ?? "selected",
      scriptHash: production.script?.hash ?? null,
      scriptApproved:
        Boolean(production.script?.hash) &&
        production.scriptApproval === production.script?.hash,
      audioApproved:
        Boolean(audio?.sha256) && production.audioApproval === audio?.sha256,
      lastError: production.lastError ?? null,
      research,
      script,
      plan,
      audio: audio
        ? {
            duration: audio.duration,
            sha256: audio.sha256,
            wordCount: Array.isArray(audio.words) ? audio.words.length : 0,
            cueCount: Array.isArray(audio.mouthCues)
              ? audio.mouthCues.length
              : 0,
            words: audio.words ?? [],
            mouthCues: audio.mouthCues ?? [],
          }
        : null,
    };
  };

  /**
   * Launch a tracked studio render job for 1 or more template selections.
   * @param {{
   *   kind: "render-sample" | "rerender" | "render-matrix",
   *   selections: Array<ReturnType<typeof resolveTemplateSelection>>,
   *   title: string,
   *   caption: string,
   *   accountId: string,
   *   durationSeconds: number,
   *   sourceItemId?: string | null,
   *   brandKitId?: string | null,
   * }} config
   */
  const startRenderJob = ({
    kind,
    selections,
    title,
    caption,
    accountId,
    durationSeconds,
    sourceItemId = null,
    brandKitId = null,
  }) => {
    const { brandTheme, brandLogoPath } = resolveBrandThemeForRender(brandKitId);
    const job = {
      jobId: randomUUID(),
      kind,
      status: "running",
      stage: "queued",
      message: `Preparing ${selections.length} render(s)…`,
      title,
      sourceItemId,
      selections: selections.map((s) => s.selection),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedCount: 0,
      totalCount: selections.length,
      itemIds: /** @type {string[]} */ ([]),
      error: /** @type {string | null} */ (null),
    };
    studioJobs.unshift(job);
    if (studioJobs.length > 40) studioJobs.length = 40;
    broadcast("job.updated", { job });

    const run = async () => {
      try {
        for (let i = 0; i < selections.length; i++) {
          const resolved = selections[i];
          const variationTitle =
            selections.length > 1
              ? `${title} · ${resolved.selection.templateId}/${resolved.selection.variationId}`
              : title;
          job.stage = "rendering";
          job.message = `Rendering ${i + 1}/${selections.length}: ${resolved.selection.templateId} (${resolved.selection.variationId})`;
          job.updatedAt = new Date().toISOString();
          broadcast("job.updated", { job });

          const rendered = await renderSampleImpl({
            projectRoot,
            artifactRoot,
            resolved,
            title: variationTitle,
            durationSeconds,
            brandTheme,
            brandLogoPath,
            onProgress: (stage, message) => {
              job.stage = stage;
              job.message = message;
              job.updatedAt = new Date().toISOString();
              broadcast("job.updated", { job });
            },
          });

          job.stage = "enqueueing";
          job.message = `Enqueuing ${resolved.selection.templateId} (${resolved.selection.variationId}) for human approval…`;
          job.updatedAt = new Date().toISOString();
          broadcast("job.updated", { job });

          const enqueued = ledger.enqueueArtifact({
            artifactRelativePath: rendered.artifactRelativePath,
            artifactHash: rendered.artifactHash,
            treatmentId: rendered.treatmentId,
            treatmentVersion: rendered.treatmentVersion,
            title: variationTitle,
            caption,
            accountId,
          });
          if (enqueued?.id) {
            job.itemIds.push(enqueued.id);
          }
          job.completedCount = i + 1;
          job.updatedAt = new Date().toISOString();
          broadcast("queue.updated", { itemId: enqueued?.id ?? null });
          broadcast("job.updated", { job });
        }

        job.status = "completed";
        job.stage = "completed";
        job.message = `Rendered ${job.completedCount} reel(s) into approval queue.`;
        job.updatedAt = new Date().toISOString();
        broadcast("job.updated", { job });
      } catch (error) {
        job.status = "failed";
        job.stage = "failed";
        job.error =
          error instanceof Error ? error.message : "Studio render failed";
        job.message = job.error;
        job.updatedAt = new Date().toISOString();
        broadcast("job.updated", { job });
      }
    };

    const done = run();
    return { job, done };
  };

  /**
   * @param {import("node:http").IncomingMessage} request
   * @param {import("node:http").ServerResponse} response
   * @returns {Promise<boolean>}
   */
  const handle = async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    const parts = pathname.split("/").filter(Boolean);

    // Serve Clipper Studio SPA under /studio
    if (
      request.method === "GET" &&
      (pathname === "/studio" || pathname.startsWith("/studio/"))
    ) {
      const relative =
        pathname === "/studio" || pathname === "/studio/"
          ? "index.html"
          : pathname.slice("/studio/".length);
      const target = resolve(studioPublicRoot, relative);
      const safeRoot = resolve(studioPublicRoot) + sep;
      if (!target.startsWith(safeRoot)) {
        json(response, 404, { error: "Not found" });
        return true;
      }
      try {
        const body = await readFile(target);
        response.writeHead(200, {
          "content-type": staticContentType(target),
        });
        response.end(body);
      } catch {
        // SPA client-side route fallback
        try {
          const indexHtml = await readFile(join(studioPublicRoot, "index.html"));
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          response.end(indexHtml);
        } catch {
          json(response, 404, {
            error:
              "Clipper Studio frontend is not built yet. Run npm run studio:build.",
          });
        }
      }
      return true;
    }

    if (parts[0] !== "api" || parts[1] !== "studio") {
      return false;
    }

    // SSE live stream
    if (request.method === "GET" && pathname === "/api/studio/events") {
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      response.write(
        `event: connected\ndata: ${JSON.stringify({ now: new Date().toISOString(), jobs: studioJobs })}\n\n`,
      );
      sseClients.add(response);
      request.on("close", () => {
        sseClients.delete(response);
      });
      return true;
    }

    // Read-only Local Engine Preflight Diagnostics (zero network calls, zero secrets)
    if (request.method === "GET" && pathname === "/api/studio/preflight") {
      const report = await runStudioPreflight({
        projectRoot,
        dataRoot: effectiveDataRoot,
        artifactRoot,
        publishingDbPath: join(effectiveDataRoot, "instagram-publishing.sqlite"),
        projectsDbPath: effectiveProjectsDb,
        brandKitsDbPath: effectiveBrandKitsDb,
        candidateDbPath: effectiveCandidateDb,
      });
      json(response, 200, report);
      return true;
    }

    // Overview metrics
    if (request.method === "GET" && pathname === "/api/studio/overview") {
      const queue = ledger.getQueue();
      /** @type {Record<string, number>} */
      const byState = {
        queued: 0,
        approved: 0,
        published: 0,
        failed: 0,
        rejected: 0,
      };
      for (const item of queue) {
        const s = String(item.state ?? "unknown");
        byState[s] = (byState[s] ?? 0) + 1;
      }
      const candidatesResult = withCandidateStore((store) => store.list());
      const reviews = Array.isArray(candidatesResult.value)
        ? candidatesResult.value
        : [];
      const explainerCount = reviews.filter((r) => r.state === "selected").length;
      const templates = listTemplates();
      const variationCount = templates.reduce(
        (sum, t) => sum + t.variations.length,
        0,
      );
      const projectCount = existsSync(effectiveProjectsDb)
        ? withProjectStore((store) => store.list().length)
        : 0;
      const brandKitCount = existsSync(effectiveBrandKitsDb)
        ? withBrandKitStore((store) => store.list().length)
        : 0;
      json(response, 200, {
        queue: { total: queue.length, byState },
        templates: {
          count: templates.length,
          variationCount,
          sceneBlockCount: listSceneBlocks().length,
        },
        projects: { total: projectCount },
        brandKits: { total: brandKitCount },
        candidates: {
          available: candidatesResult.available,
          total: reviews.length,
          awaitingSelection: reviews.filter(
            (r) => r.state === "awaiting_selection",
          ).length,
          explainers: explainerCount,
        },
        studioJobs: {
          total: studioJobs.length,
          running: studioJobs.filter((j) => j.status === "running").length,
        },
        offlineSafe: process.env.AUDIOGRAM_VERIFY_OFFLINE === "1",
      });
      return true;
    }

    // Custom Brand Kits CRUD + Logo Upload/Streaming
    if (request.method === "GET" && pathname === "/api/studio/brand-kits") {
      const brandKits = existsSync(effectiveBrandKitsDb)
        ? withBrandKitStore((store) => store.list().map(toPublicBrandKitView))
        : [];
      json(response, 200, { brandKits });
      return true;
    }

    if (request.method === "POST" && pathname === "/api/studio/brand-kits") {
      const body = await readJson(request);
      const record = validateBrandKitInput(body, null);
      const saved = withBrandKitStore((store) => store.save(record));
      broadcast("brand-kits.updated", { brandKitId: saved.brandKitId });
      json(response, 201, { brandKit: toPublicBrandKitView(saved) });
      return true;
    }

    if (
      (request.method === "PUT" || request.method === "PATCH") &&
      parts.length === 4 &&
      parts[2] === "brand-kits"
    ) {
      const brandKitId = parts[3];
      const existing = existsSync(effectiveBrandKitsDb)
        ? withBrandKitStore((store) => store.get(brandKitId))
        : null;
      if (!existing) {
        json(response, 404, { error: "Brand kit not found" });
        return true;
      }
      const body = await readJson(request);
      const updated = validateBrandKitInput(body, existing);
      const saved = withBrandKitStore((store) => store.save(updated));
      broadcast("brand-kits.updated", { brandKitId: saved.brandKitId });
      json(response, 200, { brandKit: toPublicBrandKitView(saved) });
      return true;
    }

    if (
      request.method === "DELETE" &&
      parts.length === 4 &&
      parts[2] === "brand-kits"
    ) {
      const brandKitId = parts[3];
      const deleted = existsSync(effectiveBrandKitsDb)
        ? withBrandKitStore((store) => store.delete(brandKitId))
        : false;
      if (!deleted) {
        json(response, 404, { error: "Brand kit not found" });
        return true;
      }
      await rm(join(effectiveDataRoot, "studio-brand-kits", brandKitId), {
        recursive: true,
        force: true,
      }).catch(() => undefined);
      broadcast("brand-kits.updated", { brandKitId, deleted: true });
      json(response, 200, { deleted: true, brandKitId });
      return true;
    }

    if (
      request.method === "POST" &&
      parts.length === 5 &&
      parts[2] === "brand-kits" &&
      parts[4] === "logo"
    ) {
      const brandKitId = parts[3];
      const existing = existsSync(effectiveBrandKitsDb)
        ? withBrandKitStore((store) => store.get(brandKitId))
        : null;
      if (!existing) {
        json(response, 404, { error: "Brand kit not found" });
        return true;
      }
      const body = await readJson(request, Math.ceil(MAX_LOGO_BYTES * 1.45));
      if (typeof body.base64Data !== "string" || !body.base64Data.trim()) {
        json(response, 400, { error: "base64Data is required" });
        return true;
      }
      const binary = Buffer.from(body.base64Data, "base64");
      const { ext, mime } = validateLogoUpload(body.filename, binary);
      const logoDir = join(effectiveDataRoot, "studio-brand-kits", brandKitId);
      await mkdir(logoDir, { recursive: true, mode: 0o700 });
      const logoPath = join(logoDir, `logo${ext}`);
      await writeFile(logoPath, binary, { mode: 0o600 });
      const saved = withBrandKitStore((store) =>
        store.save({ ...existing, logoPath, logoMime: mime }),
      );
      broadcast("brand-kits.updated", { brandKitId: saved.brandKitId });
      json(response, 200, { brandKit: toPublicBrandKitView(saved) });
      return true;
    }

    if (
      request.method === "GET" &&
      parts.length === 5 &&
      parts[2] === "brand-kits" &&
      parts[4] === "logo"
    ) {
      const brandKitId = parts[3];
      const kit = existsSync(effectiveBrandKitsDb)
        ? withBrandKitStore((store) => store.get(brandKitId))
        : null;
      if (!kit || !kit.logoPath || !existsSync(kit.logoPath)) {
        json(response, 404, { error: "Brand kit logo not found" });
        return true;
      }
      await streamFileWithRange(
        request,
        response,
        kit.logoPath,
        kit.logoMime ?? "image/png",
      );
      return true;
    }

    // Studio local media projects (list / detail / audio / cover / upload / from-sample / render)
    if (request.method === "GET" && pathname === "/api/studio/projects") {
      const projects = existsSync(effectiveProjectsDb)
        ? withProjectStore((store) => store.list().map(toPublicProjectView))
        : [];
      json(response, 200, { projects });
      return true;
    }

    if (
      request.method === "POST" &&
      pathname === "/api/studio/projects/from-sample"
    ) {
      const body = await readJson(request);
      const projectId = `proj-${randomUUID().slice(0, 12)}`;
      const projectDir = join(effectiveDataRoot, "studio-projects", projectId);
      await mkdir(projectDir, { recursive: true, mode: 0o700 });
      const audioPath = join(projectDir, "audio.wav");
      const coverPath = join(projectDir, "cover.jpg");
      await copyFile(join(projectRoot, "public", "dialogue.wav"), audioPath);
      await copyFile(
        join(projectRoot, "public", "podcast-cover.jpeg"),
        coverPath,
      );
      const captionsRaw = JSON.parse(
        await readFile(join(projectRoot, "public", "captions.json"), "utf8"),
      );
      const waveformPeaks = await computeWaveformPeaks(audioPath, 120);
      const maxCaptionSec = Math.max(
        6,
        ...captionsRaw.map((c) => Number(c.endMs || 0) / 1000),
      );
      const durationSeconds = Number(Math.min(30, maxCaptionSec).toFixed(2));
      const now = new Date().toISOString();
      const saved = withProjectStore((store) =>
        store.save({
          projectId,
          title:
            typeof body.title === "string" && body.title.trim()
              ? body.title.trim().slice(0, 140)
              : "Ep 550 - Supper Club × Remotion React",
          subtitle:
            typeof body.subtitle === "string" && body.subtitle.trim()
              ? body.subtitle.trim().slice(0, 60)
              : "LOCAL STUDIO PROJECT",
          sourceKind: "sample",
          originalFilename: "dialogue.wav",
          audioPath,
          coverPath,
          durationSeconds,
          trimStartSeconds: 0,
          trimEndSeconds: Math.min(durationSeconds, 12),
          waveformPeaks,
          captions: buildTimedCaptions(captionsRaw, durationSeconds),
          templateSelection: {
            templateId: "editorial-kinetic",
            templateVersion: "1",
            variationId: "obsidian-gold",
          },
          brandKitId: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
      broadcast("projects.updated", { projectId: saved.projectId });
      json(response, 201, { project: toPublicProjectView(saved) });
      return true;
    }

    if (
      request.method === "POST" &&
      pathname === "/api/studio/projects/upload"
    ) {
      // Allow base64 payload up to ~70 MB JSON (~50 MB binary)
      const body = await readJson(request, Math.ceil(MAX_UPLOAD_BYTES * 1.45));
      if (typeof body.base64Data !== "string" || !body.base64Data.trim()) {
        json(response, 400, { error: "base64Data is required" });
        return true;
      }
      const { safeBase } = validateUploadFilename(body.filename);
      const binary = Buffer.from(body.base64Data, "base64");
      if (binary.length === 0 || binary.length > MAX_UPLOAD_BYTES) {
        json(response, 413, {
          error: `Media upload must be between 1 byte and ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB`,
        });
        return true;
      }
      const projectId = `proj-${randomUUID().slice(0, 12)}`;
      const projectDir = join(effectiveDataRoot, "studio-projects", projectId);
      const rawUploadPath = join(projectDir, `raw-${safeBase}`);
      await mkdir(projectDir, { recursive: true, mode: 0o700 });
      try {
        await writeFile(rawUploadPath, binary, { mode: 0o600 });
        const ingested = await ingestLocalMedia({
          inputPath: rawUploadPath,
          outputDir: projectDir,
          fallbackCoverPath: join(projectRoot, "public", "podcast-cover.jpeg"),
        });
        await rm(rawUploadPath, { force: true }).catch(() => undefined);
        const title =
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim().slice(0, 140)
            : safeBase.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
        const subtitle =
          typeof body.subtitle === "string" && body.subtitle.trim()
            ? body.subtitle.trim().slice(0, 60)
            : "LOCAL MEDIA";
        const captions = buildTimedCaptions(
          body.transcript,
          ingested.durationSeconds,
        );
        const now = new Date().toISOString();
        const saved = withProjectStore((store) =>
          store.save({
            projectId,
            title,
            subtitle,
            sourceKind: "upload",
            originalFilename: safeBase,
            audioPath: ingested.audioPath,
            coverPath: ingested.coverPath,
            durationSeconds: ingested.durationSeconds,
            trimStartSeconds: 0,
            trimEndSeconds: Math.min(ingested.durationSeconds, 60),
            waveformPeaks: ingested.waveformPeaks,
            captions,
            templateSelection: {
              templateId: "editorial-kinetic",
              templateVersion: "1",
              variationId: "obsidian-gold",
            },
            brandKitId: null,
            createdAt: now,
            updatedAt: now,
          }),
        );
        broadcast("projects.updated", { projectId: saved.projectId });
        json(response, 201, { project: toPublicProjectView(saved) });
      } catch (error) {
        await rm(projectDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
        throw error;
      }
      return true;
    }

    if (
      request.method === "GET" &&
      parts.length === 4 &&
      parts[2] === "projects"
    ) {
      const projectId = parts[3];
      const project = existsSync(effectiveProjectsDb)
        ? withProjectStore((store) => store.get(projectId))
        : null;
      if (!project) {
        json(response, 404, { error: "Studio project not found" });
        return true;
      }
      json(response, 200, { project: toPublicProjectView(project) });
      return true;
    }

    if (
      (request.method === "PATCH" || request.method === "PUT") &&
      parts.length === 4 &&
      parts[2] === "projects"
    ) {
      const projectId = parts[3];
      const existing = existsSync(effectiveProjectsDb)
        ? withProjectStore((store) => store.get(projectId))
        : null;
      if (!existing) {
        json(response, 404, { error: "Studio project not found" });
        return true;
      }
      const body = await readJson(request, 4 * 1024 * 1024);
      const updatedRecord = validateAndApplyProjectUpdate(existing, body);
      const saved = withProjectStore((store) => store.save(updatedRecord));
      broadcast("projects.updated", { projectId: saved.projectId });
      json(response, 200, { project: toPublicProjectView(saved) });
      return true;
    }

    if (
      request.method === "GET" &&
      parts.length === 5 &&
      parts[2] === "projects" &&
      (parts[4] === "audio" || parts[4] === "cover")
    ) {
      const projectId = parts[3];
      const project = existsSync(effectiveProjectsDb)
        ? withProjectStore((store) => store.get(projectId))
        : null;
      if (!project) {
        json(response, 404, { error: "Studio project not found" });
        return true;
      }
      if (parts[4] === "audio") {
        await streamFileWithRange(request, response, project.audioPath, "audio/wav");
        return true;
      }
      await streamFileWithRange(request, response, project.coverPath, "image/jpeg");
      return true;
    }

    if (
      request.method === "POST" &&
      parts.length === 5 &&
      parts[2] === "projects" &&
      parts[4] === "render"
    ) {
      const projectId = parts[3];
      const project = existsSync(effectiveProjectsDb)
        ? withProjectStore((store) => store.get(projectId))
        : null;
      if (!project) {
        json(response, 404, { error: "Studio project not found" });
        return true;
      }
      const body = await readJson(request);
      const resolved = resolveTemplateSelection({
        templateId: body.templateId ?? project.templateSelection?.templateId,
        templateVersion:
          body.templateVersion ?? project.templateSelection?.templateVersion ?? "1",
        variationId: body.variationId ?? project.templateSelection?.variationId,
      });
      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 140)
          : project.title;
      const caption =
        typeof body.caption === "string"
          ? body.caption.slice(0, 2000)
          : `${title} — rendered locally from Studio Project.`;
      const accountId =
        typeof body.accountId === "string" && body.accountId.trim()
          ? body.accountId.trim()
          : "studio-local";
      const job = {
        jobId: randomUUID(),
        kind: "render-project",
        status: "running",
        stage: "queued",
        message: `Preparing project render: ${title} (${resolved.selection.templateId}/${resolved.selection.variationId})…`,
        title,
        sourceItemId: null,
        projectId,
        selections: [resolved.selection],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        completedCount: 0,
        totalCount: 1,
        itemIds: /** @type {string[]} */ ([]),
        error: /** @type {string | null} */ (null),
      };
      studioJobs.unshift(job);
      if (studioJobs.length > 40) studioJobs.length = 40;
      broadcast("job.updated", { job });

      const resolvedBrandKitId =
        body.brandKitId !== undefined ? body.brandKitId : project.brandKitId;
      const { brandTheme, brandLogoPath } =
        resolveBrandThemeForRender(resolvedBrandKitId);

      void (async () => {
        try {
          const rendered = await renderProjectImpl({
            projectRoot,
            artifactRoot,
            project: { ...project, title },
            resolved,
            brandTheme,
            brandLogoPath,
            onProgress: (stage, message) => {
              job.stage = stage;
              job.message = message;
              job.updatedAt = new Date().toISOString();
              broadcast("job.updated", { job });
            },
          });
          const enqueued = ledger.enqueueArtifact({
            artifactRelativePath: rendered.artifactRelativePath,
            artifactHash: rendered.artifactHash,
            treatmentId: rendered.treatmentId,
            treatmentVersion: rendered.treatmentVersion,
            title,
            caption,
            accountId,
          });
          if (enqueued?.id) job.itemIds.push(enqueued.id);
          job.completedCount = 1;
          job.status = "completed";
          job.stage = "completed";
          job.message = `Rendered project "${title}" into approval queue.`;
          job.updatedAt = new Date().toISOString();
          broadcast("queue.updated", { itemId: enqueued?.id ?? null });
          broadcast("job.updated", { job });
        } catch (error) {
          job.status = "failed";
          job.stage = "failed";
          job.error =
            error instanceof Error ? error.message : "Project render failed";
          job.message = job.error;
          job.updatedAt = new Date().toISOString();
          broadcast("job.updated", { job });
        }
      })();

      json(response, 202, { job });
      return true;
    }

    // YouTube URL pipeline intake (Direct Render or Candidate Review + Jev)
    if (
      request.method === "POST" &&
      pathname === "/api/studio/jobs/youtube-url"
    ) {
      const body = await readJson(request);
      const parsed = parseYouTubeVideoUrl(String(body.url ?? "").trim());
      const mode =
        body.mode === "candidate-review" ? "candidate-review" : "direct-render";
      const selector =
        body.selector === "youtube-heatmap"
          ? "youtube-heatmap"
          : "transcript-llm";
      const resolved = resolveTemplateSelection({
        templateId: body.templateId ?? "editorial-kinetic",
        templateVersion: body.templateVersion ?? "1",
        variationId: body.variationId,
      });
      if (
        process.env.AUDIOGRAM_VERIFY_OFFLINE === "1" &&
        !runYouTubeJobImpl
      ) {
        json(response, 403, {
          error:
            "YouTube network intake is disabled while AUDIOGRAM_VERIFY_OFFLINE=1. Use Local Media Drop-In or unset AUDIOGRAM_VERIFY_OFFLINE for live YouTube URLs.",
          code: "OFFLINE_MODE_ACTIVE",
        });
        return true;
      }
      const runner = runYouTubeJobImpl ?? defaultRunYouTubeJob;
      const job = {
        jobId: randomUUID(),
        kind: "youtube-url",
        status: "running",
        stage: "queued",
        message: `Starting YouTube ${mode} for ${parsed.videoId}…`,
        title: `YouTube · ${parsed.videoId}`,
        sourceItemId: null,
        sourceUrl: parsed.sourceUrl,
        selections: [resolved.selection],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        completedCount: 0,
        totalCount: 1,
        itemIds: /** @type {string[]} */ ([]),
        error: /** @type {string | null} */ (null),
      };
      studioJobs.unshift(job);
      if (studioJobs.length > 40) studioJobs.length = 40;
      broadcast("job.updated", { job });

      void (async () => {
        try {
          const outcome = await runner({
            projectRoot,
            dataRoot: effectiveDataRoot,
            sourceUrl: parsed.sourceUrl,
            mode,
            selector,
            selection: resolved.selection,
            onProgress: (stage, message) => {
              job.stage = stage;
              job.message = message;
              job.updatedAt = new Date().toISOString();
              broadcast("job.updated", { job });
            },
          });
          job.completedCount = 1;
          job.status = "completed";
          job.stage = "completed";
          job.message =
            outcome?.message ?? `Completed YouTube ${mode} for ${parsed.videoId}.`;
          job.updatedAt = new Date().toISOString();
          broadcast("queue.updated", { sourceUrl: parsed.sourceUrl });
          broadcast("job.updated", { job });
        } catch (error) {
          job.status = "failed";
          job.stage = "failed";
          job.error =
            error instanceof Error ? error.message : "YouTube intake failed";
          job.message = job.error;
          job.updatedAt = new Date().toISOString();
          broadcast("job.updated", { job });
        }
      })();

      json(response, 202, { job, source: parsed });
      return true;
    }

    // Templates & Explainer blocks catalog
    if (request.method === "GET" && pathname === "/api/studio/templates") {
      json(response, 200, {
        templates: listTemplates(),
        sceneBlocks: listSceneBlocks(),
        safeZoneSpec: IG_REELS_SAFE_ZONE_SPEC,
        sampleAssets: {
          audioUrl: "/api/studio/sample-assets/dialogue.wav",
          captionsUrl: "/api/studio/sample-assets/captions.json",
          coverUrl: "/api/studio/sample-assets/podcast-cover.jpeg",
          explainerSampleUrl: "/api/studio/explainer-sample",
        },
      });
      return true;
    }

    // Allowlisted sample preview assets for live @remotion/player
    if (
      request.method === "GET" &&
      parts.length === 4 &&
      parts[2] === "sample-assets"
    ) {
      const name = parts[3];
      const mime = SAMPLE_ASSET_ALLOWLIST.get(name);
      if (!mime) {
        json(response, 404, { error: "Sample asset not found" });
        return true;
      }
      const assetPath = join(projectRoot, "public", name);
      await streamFileWithRange(request, response, assetPath, mime);
      return true;
    }

    // Offline-ready Explainer sample props for live @remotion/player
    if (
      request.method === "GET" &&
      pathname === "/api/studio/explainer-sample"
    ) {
      const raw = JSON.parse(
        await readFile(join(projectRoot, "src/Explainer/sample.json"), "utf8"),
      );
      json(response, 200, {
        ...raw,
        audioSrc: "/api/studio/sample-assets/dialogue.wav",
        presenterAssets: "builtin-avatar",
      });
      return true;
    }

    // Candidate reviews
    if (request.method === "GET" && pathname === "/api/studio/candidates") {
      const result = withCandidateStore((store) => store.list());
      const reviews = Array.isArray(result.value) ? result.value : [];
      json(response, 200, {
        available: result.available,
        reviews: reviews.sort((a, b) =>
          String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")),
        ),
      });
      return true;
    }

    if (
      request.method === "POST" &&
      parts.length === 5 &&
      parts[2] === "candidates" &&
      parts[4] === "select"
    ) {
      const reviewId = parts[3];
      const body = await readJson(request);
      const result = withCandidateStore((store) =>
        store.select(reviewId, body.reviewHash, body.candidateId),
      );
      if (!result.available) {
        json(response, 404, { error: "Candidate review store unavailable" });
        return true;
      }
      json(response, 200, { review: result.value });
      return true;
    }

    // Explainer storyboards
    if (request.method === "GET" && pathname === "/api/studio/explainers") {
      const result = await withExplainerWorkflow(async (store, workflow) => {
        const selectedRecords = store
          .list()
          .filter((r) => r.state === "selected");
        return Promise.all(
          selectedRecords.map((record) => hydrateExplainer(record, workflow)),
        );
      });
      json(response, 200, {
        available: result.available,
        explainers: result.value ?? [],
      });
      return true;
    }

    if (
      request.method === "GET" &&
      parts.length === 4 &&
      parts[2] === "explainers"
    ) {
      const reviewId = parts[3];
      const result = await withExplainerWorkflow(async (store, workflow) => {
        const record = store.get(reviewId);
        if (!record || record.state !== "selected") return null;
        return hydrateExplainer(record, workflow);
      });
      if (!result.value) {
        json(response, 404, { error: "Explainer storyboard not found" });
        return true;
      }
      json(response, 200, { explainer: result.value });
      return true;
    }

    if (
      request.method === "POST" &&
      parts.length === 5 &&
      parts[2] === "explainers" &&
      parts[4] === "scenes"
    ) {
      const reviewId = parts[3];
      const body = await readJson(request);
      const result = await withExplainerWorkflow(async (store, workflow) => {
        await workflow.scenes(reviewId, body.revision, body.plan);
        const updated = store.get(reviewId);
        return updated ? hydrateExplainer(updated, workflow) : null;
      });
      if (!result.available || !result.value) {
        json(response, 404, { error: "Explainer storyboard not found" });
        return true;
      }
      json(response, 200, { explainer: result.value });
      return true;
    }

    if (
      request.method === "POST" &&
      parts.length === 5 &&
      parts[2] === "explainers" &&
      parts[4] === "approve-script"
    ) {
      const reviewId = parts[3];
      const body = await readJson(request);
      const result = await withExplainerWorkflow(async (store, workflow) => {
        await workflow.approveScript(reviewId, body.revision, body.hash);
        const updated = store.get(reviewId);
        return updated ? hydrateExplainer(updated, workflow) : null;
      });
      if (!result.available || !result.value) {
        json(response, 404, { error: "Explainer storyboard not found" });
        return true;
      }
      json(response, 200, { explainer: result.value });
      return true;
    }

    // Broadcast QA & Filmstrip for publishing items
    if (
      request.method === "GET" &&
      parts.length === 5 &&
      parts[2] === "items" &&
      (parts[4] === "qa" || parts[4] === "filmstrip")
    ) {
      const itemId = parts[3];
      const item = ledger.getPublishingItem(itemId);
      if (!item) {
        json(response, 404, { error: "Item not found" });
        return true;
      }
      const { path: mediaPath } = await artifactLocation(
        projectRoot,
        item.artifactRelativePath,
        { artifactRoot },
      );
      if (parts[4] === "qa") {
        const report = await analyzeMediaArtifact(mediaPath, {
          cacheDir: qaCacheDir,
        });
        json(response, 200, { itemId, qa: report });
        return true;
      }
      const filmstrip = await extractFilmstrip(mediaPath, {
        cacheDir: qaCacheDir,
        frameCount: 6,
      });
      const bytes = await readFile(filmstrip.path);
      response.writeHead(200, {
        "content-type": "image/jpeg",
        "content-length": bytes.length,
        "cache-control": "public, max-age=3600",
      });
      response.end(bytes);
      return true;
    }

    // Re-render an existing queue item in another Broadcast Suite template/variation
    if (
      request.method === "POST" &&
      parts.length === 5 &&
      parts[2] === "items" &&
      parts[4] === "rerender"
    ) {
      const itemId = parts[3];
      const item = ledger.getPublishingItem(itemId);
      if (!item) {
        json(response, 404, { error: "Item not found" });
        return true;
      }
      const body = await readJson(request);
      const resolved = resolveTemplateSelection({
        templateId: body.templateId,
        templateVersion: body.templateVersion ?? "1",
        variationId: body.variationId,
      });
      const durationSeconds = Math.max(
        2,
        Math.min(10, Number(body.durationSeconds ?? 4) || 4),
      );
      const { job } = startRenderJob({
        kind: "rerender",
        selections: [resolved],
        title:
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : `${item.title} (${resolved.selection.templateId}/${resolved.selection.variationId})`,
        caption: item.caption ?? "",
        accountId: item.accountId ?? "studio-local",
        durationSeconds,
        sourceItemId: item.id,
      });
      json(response, 202, { job });
      return true;
    }

    // One-click 2-pass broadcast audio normalization (-14 LUFS, lossless -c:v copy)
    if (
      request.method === "POST" &&
      parts.length === 5 &&
      parts[2] === "items" &&
      parts[4] === "normalize-audio"
    ) {
      const itemId = parts[3];
      const item = ledger.getPublishingItem(itemId);
      if (!item) {
        json(response, 404, { error: "Item not found" });
        return true;
      }
      const { path: sourcePath } = await artifactLocation(
        projectRoot,
        item.artifactRelativePath,
        { artifactRoot },
      );
      const normalizedTitle = item.title.includes("-14 LUFS")
        ? item.title
        : `${item.title} (-14 LUFS Master)`;
      const job = {
        jobId: randomUUID(),
        kind: "normalize-audio",
        status: "running",
        stage: "normalizing",
        message: `Running 2-pass EBU R128 loudness normalization (-14 LUFS) for ${item.title}…`,
        title: normalizedTitle,
        sourceItemId: item.id,
        selections: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        completedCount: 0,
        totalCount: 1,
        itemIds: /** @type {string[]} */ ([]),
        error: /** @type {string | null} */ (null),
      };
      studioJobs.unshift(job);
      if (studioJobs.length > 40) studioJobs.length = 40;
      broadcast("job.updated", { job });

      void (async () => {
        try {
          const normalized = await normalizeAudioImpl({
            projectRoot,
            artifactRoot,
            sourcePath,
            item,
          });
          const enqueued = ledger.enqueueArtifact({
            artifactRelativePath: normalized.artifactRelativePath,
            artifactHash: normalized.artifactHash,
            treatmentId: normalized.treatmentId,
            treatmentVersion: normalized.treatmentVersion,
            title: normalizedTitle,
            caption: item.caption ?? "",
            accountId: item.accountId ?? "studio-local",
          });
          if (enqueued?.id) job.itemIds.push(enqueued.id);
          job.completedCount = 1;
          job.status = "completed";
          job.stage = "completed";
          job.message = `Normalized audio to -14 LUFS and enqueued for approval (original untouched).`;
          job.updatedAt = new Date().toISOString();
          broadcast("queue.updated", { itemId: enqueued?.id ?? null });
          broadcast("job.updated", { job });
        } catch (error) {
          job.status = "failed";
          job.stage = "failed";
          job.error =
            error instanceof Error
              ? error.message
              : "Audio normalization failed";
          job.message = job.error;
          job.updatedAt = new Date().toISOString();
          broadcast("job.updated", { job });
        }
      })();

      json(response, 202, { job });
      return true;
    }

    // Studio Jobs list & launches
    if (request.method === "GET" && pathname === "/api/studio/jobs") {
      json(response, 200, { jobs: studioJobs });
      return true;
    }

    if (
      request.method === "POST" &&
      pathname === "/api/studio/jobs/render-sample"
    ) {
      const body = await readJson(request);
      const resolved = resolveTemplateSelection({
        templateId: body.templateId,
        templateVersion: body.templateVersion ?? "1",
        variationId: body.variationId,
      });
      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 140)
          : "Ep 550 - Supper Club × Remotion React";
      const caption =
        typeof body.caption === "string"
          ? body.caption.slice(0, 2000)
          : `${title} — rendered locally with Clipper Studio.`;
      const durationSeconds = Math.max(
        2,
        Math.min(10, Number(body.durationSeconds ?? 4) || 4),
      );
      const { job } = startRenderJob({
        kind: "render-sample",
        selections: [resolved],
        title,
        caption,
        accountId:
          typeof body.accountId === "string" && body.accountId.trim()
            ? body.accountId.trim()
            : "studio-local",
        durationSeconds,
        brandKitId:
          typeof body.brandKitId === "string" && body.brandKitId.trim()
            ? body.brandKitId.trim()
            : null,
      });
      json(response, 202, { job });
      return true;
    }

    if (
      request.method === "POST" &&
      pathname === "/api/studio/jobs/render-matrix"
    ) {
      const body = await readJson(request);
      if (
        !Array.isArray(body.selections) ||
        body.selections.length === 0 ||
        body.selections.length > 4
      ) {
        json(response, 400, {
          error: "selections must be an array of 1 to 4 template choices",
        });
        return true;
      }
      const resolvedList = body.selections.map((entry) =>
        resolveTemplateSelection({
          templateId: entry.templateId,
          templateVersion: entry.templateVersion ?? "1",
          variationId: entry.variationId,
        }),
      );
      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 120)
          : "A/B Matrix Comparison Clip";
      const caption =
        typeof body.caption === "string"
          ? body.caption.slice(0, 2000)
          : `${title} — rendered via Clipper Studio A/B Matrix.`;
      const durationSeconds = Math.max(
        2,
        Math.min(8, Number(body.durationSeconds ?? 3) || 3),
      );
      const { job } = startRenderJob({
        kind: "render-matrix",
        selections: resolvedList,
        title,
        caption,
        accountId:
          typeof body.accountId === "string" && body.accountId.trim()
            ? body.accountId.trim()
            : "studio-local",
        durationSeconds,
        brandKitId:
          typeof body.brandKitId === "string" && body.brandKitId.trim()
            ? body.brandKitId.trim()
            : null,
      });
      json(response, 202, { job });
      return true;
    }

    if (
      request.method === "POST" &&
      parts.length === 5 &&
      parts[2] === "jobs" &&
      parts[4] === "capture-fixture"
    ) {
      const jobId = parts[3];
      if (!/^[0-9a-f-]{8,64}$/i.test(jobId)) {
        json(response, 400, { error: "Invalid jobId" });
        return true;
      }
      const outDir = join(
        effectiveDataRoot,
        "captured-regressions",
        `${jobId}-${Date.now()}`,
      );
      const fixture = await captureRegressionFixture({
        jobsDbPath: effectiveJobsDb,
        diagnosticsRoot: effectiveDiagnosticsRoot,
        jobId,
        outDir,
        description: `Captured from Clipper Studio (${jobId})`,
      });
      json(response, 200, {
        captured: true,
        jobId,
        eventCount: fixture.expected?.eventCount ?? 0,
        status: fixture.expected?.status ?? "unknown",
      });
      return true;
    }

    json(response, 404, { error: "Studio route not found" });
    return true;
  };

  return {
    handle,
    close: () => {
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          /* ignore */
        }
      }
      sseClients.clear();
    },
  };
};
