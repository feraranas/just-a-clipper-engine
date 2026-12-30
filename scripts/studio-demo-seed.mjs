import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createJobStore } from "../plugins/audiogram-helper/job-store.mjs";
import { resolveTemplateSelection } from "../src/templates/catalog.mjs";
import { storeArtifact } from "./artifact-store.mjs";
import { createCandidateReviewStore } from "./candidate-review.mjs";
import { sha256Canonical } from "./canonical-json.mjs";
import { createExplainerWorkflow } from "./explainer/workflow.mjs";
import { createPublishingExecution } from "./publishing-execution.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingServer } from "./publishing-server.mjs";
import { createStudioBrandKitStore } from "./studio-brand-kits.mjs";
import {
  buildTimedCaptions,
  computeWaveformPeaks,
  createStudioProjectStore,
} from "./studio-projects.mjs";
import { treatmentRegistry } from "./treatment-registry.mjs";

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));

const hashFile = async (filePath) => {
  const bytes = await readFile(filePath);
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
};

const createSyntheticDemoMp4 = async ({
  projectRoot,
  outputPath,
  color,
  durationSeconds = 3,
}) => {
  const sampleAudio = join(projectRoot, "public", "dialogue.wav");
  await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=540x960:d=${durationSeconds}:r=30`,
      "-i",
      sampleAudio,
      "-t",
      String(durationSeconds),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-shortest",
      "-movflags",
      "+faststart",
      outputPath,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
};

const renderRealDemoMp4 = async ({
  projectRoot,
  bundleDir,
  outputPath,
  propsPath,
  resolved,
  title,
  frames = 90,
}) => {
  const treatment = treatmentRegistry.get(
    resolved.treatment.id,
    resolved.treatment.version,
  );
  const props = treatment.buildProps({
    title,
    assets: [
      { role: "audio", relativePath: "public/dialogue.wav" },
      { role: "captions", relativePath: "public/captions.json" },
      { role: "thumbnail", relativePath: "public/podcast-cover.jpeg" },
    ],
  });
  await writeFile(propsPath, `${JSON.stringify(props, null, 2)}\n`);
  const remotionBin = join(projectRoot, "node_modules/.bin/remotion");
  await execFileAsync(
    remotionBin,
    [
      "render",
      bundleDir,
      resolved.compositionId,
      outputPath,
      `--props=${propsPath}`,
      `--frames=0-${frames - 1}`,
      "--codec=h264",
      "--log=error",
    ],
    { cwd: projectRoot, maxBuffer: 16 * 1024 * 1024 },
  );
};

/**
 * Seed a self-contained offline Clipper Studio workspace with realistic reels,
 * Jev-scored candidate reviews, an Animated Explainer v2 storyboard (using all
 * new scene blocks), and diagnostic job histories.
 *
 * @param {{
 *   projectRoot?: string,
 *   dataRoot: string,
 *   renderRealVideos?: boolean,
 *   fresh?: boolean,
 * }} options
 */
export const seedStudioDemo = async ({
  projectRoot = REPO_ROOT,
  dataRoot,
  renderRealVideos = false,
  fresh = false,
}) => {
  const root = resolve(dataRoot);
  if (fresh && existsSync(root)) {
    await rm(root, { recursive: true, force: true });
  }
  const reelsDir = join(root, "out", "demo-reels");
  const runsDir = join(root, "runs");
  const propsDir = join(root, ".demo-props");
  await mkdir(reelsDir, { recursive: true });
  await mkdir(runsDir, { recursive: true });
  await mkdir(propsDir, { recursive: true });

  let bundleDir = null;
  if (renderRealVideos) {
    bundleDir = join(root, ".demo-bundle");
    const remotionBin = join(projectRoot, "node_modules/.bin/remotion");
    await execFileAsync(
      remotionBin,
      ["bundle", "src/index.ts", "--out-dir", bundleDir],
      { cwd: projectRoot, maxBuffer: 16 * 1024 * 1024 },
    );
  }

  const demoSpecs = [
    {
      slug: "editorial-obsidian-queued",
      title: "Why Mechanical Constraints Beat Review Comments",
      caption:
        "Push recurring engineering rules up the inverted pyramid: APIs > lint/types > prose. #softwareengineering #devtools",
      selection: {
        templateId: "editorial-kinetic",
        templateVersion: "1",
        variationId: "obsidian-gold",
      },
      color: "#111622",
      targetState: "queued",
    },
    {
      slug: "quote-neon-queued",
      title: "Supper Club × Remotion: React Video at Scale",
      caption:
        "Deterministic frames, audio-reactive motion graphics, and zero cloud lock-in. #remotion #react",
      selection: {
        templateId: "quote-cinema",
        templateVersion: "1",
        variationId: "midnight-neon",
      },
      color: "#091526",
      targetState: "queued",
    },
    {
      slug: "wave-aurora-approved",
      title: "Designing Audio-Reactive Bezier Ribbons in SVG",
      caption:
        "Three phase-shifted FFT voice ribbons rendered locally at 1080x1920 30fps. Scheduled for tomorrow morning.",
      selection: {
        templateId: "wave-ribbon",
        templateVersion: "1",
        variationId: "aurora",
      },
      color: "#071b18",
      targetState: "approved",
    },
    {
      slug: "editorial-paper-published",
      title: "Zero-Suppression TypeScript on 120 Node Modules",
      caption:
        "How strictNullChecks across plain .mjs files eliminated an entire class of silent runtime crashes.",
      selection: {
        templateId: "editorial-kinetic",
        templateVersion: "1",
        variationId: "paper-editorial",
      },
      color: "#2b2119",
      targetState: "published",
    },
    {
      slug: "quote-amber-failed",
      title: "Building Crash-Safe Publishing State Machines",
      caption:
        "Simulated Meta container upload error so you can inspect the attempt history and recovery audit drawer.",
      selection: {
        templateId: "quote-cinema",
        templateVersion: "1",
        variationId: "warm-amber",
      },
      color: "#24160e",
      targetState: "failed",
    },
  ];

  const publishingDbPath = join(root, "instagram-publishing.sqlite");
  const ledger = createPublishingLedger(publishingDbPath);
  const execution = createPublishingExecution(publishingDbPath);
  /** @type {string[]} */
  const itemIds = [];

  try {
    for (const spec of demoSpecs) {
      const resolved = resolveTemplateSelection(spec.selection);
      const rawPath = join(reelsDir, `${spec.slug}.mp4`);
      if (!existsSync(rawPath)) {
        if (renderRealVideos && bundleDir) {
          await renderRealDemoMp4({
            projectRoot,
            bundleDir,
            outputPath: rawPath,
            propsPath: join(propsDir, `${spec.slug}.json`),
            resolved,
            title: spec.title,
            frames: 90,
          });
        } else {
          await createSyntheticDemoMp4({
            projectRoot,
            outputPath: rawPath,
            color: spec.color,
            durationSeconds: 3,
          });
        }
      }
      const artifactHash = await hashFile(rawPath);
      const durableRef = await storeArtifact({
        projectRoot,
        videoPath: rawPath,
        artifactRoot: root,
        expectedHash: artifactHash,
      });
      const item = ledger.enqueueArtifact({
        artifactRelativePath: durableRef,
        artifactHash,
        treatmentId: resolved.treatment.id,
        treatmentVersion: resolved.treatment.version,
        title: spec.title,
        caption: spec.caption,
        accountId: "ig-studio-demo",
      });
      if (!item) continue;
      itemIds.push(item.id);

      if (spec.targetState === "approved" && item.state === "queued") {
        const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        ledger.approveItem(item.id, tomorrow);
      } else if (spec.targetState === "published" && item.state === "queued") {
        const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        ledger.approveItem(item.id, past);
        ledger.claimDueApprovedItem(new Date().toISOString(), {
          itemId: item.id,
        });
        const attemptId = execution.beginAttempt(item.id);
        execution.checkpoint(attemptId, "create_requested", {});
        execution.checkpoint(attemptId, "container_created", {
          containerId: "7788001",
          uploadUri: "https://rupload.facebook.com/ig-api-upload/v23.0/7788001",
        });
        execution.checkpoint(attemptId, "upload_requested", {});
        execution.checkpoint(attemptId, "processing", {});
        execution.checkpoint(attemptId, "publish_requested", {});
        execution.checkpoint(attemptId, "published", { mediaId: "99001122" });
      } else if (spec.targetState === "failed" && item.state === "queued") {
        const past = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
        ledger.approveItem(item.id, past);
        ledger.claimDueApprovedItem(new Date().toISOString(), {
          itemId: item.id,
        });
        const attemptId = execution.beginAttempt(item.id);
        execution.checkpoint(attemptId, "create_requested", {});
        execution.checkpoint(attemptId, "container_created", {
          containerId: "7788009",
          uploadUri: "https://rupload.facebook.com/ig-api-upload/v23.0/7788009",
        });
        execution.recordDiagnostic(attemptId, {
          operation: "container_status",
          statusCode: "ERROR",
          uploadPhase: "error",
          processingPhase: "not_started",
          providerCodes: [1363008],
        });
        execution.checkpoint(attemptId, "failed", {
          errorCode: "UPLOAD_PHASE_ERROR",
          safeToRetry: true,
        });
      }
    }
  } finally {
    execution.close();
    ledger.close();
  }

  // Seed Candidate Reviews + Explainer v2 Storyboard
  const candidateDbPath = join(root, "candidate-reviews.sqlite");
  const candidateStore = createCandidateReviewStore(candidateDbPath);
  const reviewAwaitingId = "demo-review-awaiting-001";
  const reviewExplainerId = "demo-review-explainer-002";
  try {
    if (!candidateStore.get(reviewAwaitingId)) {
      const reviewPayload = {
        candidates: [
          {
            candidateId: "cand-1",
            rank: 1,
            title: "The Inverted Pyramid of Agent Constraints",
            startSeconds: 112,
            endSeconds: 158,
            excerpt:
              "Every time a reviewer repeats the same comment twice, promote it up the pyramid into a type, a lint rule, or an API that makes the wrong path unexpressable.",
            jev: {
              overall: 0.94,
              hook: 0.96,
              clarity: 0.93,
              standalone: 0.92,
              rationale:
                "Crisp opening hook with immediate takeaway and zero external context needed.",
            },
            blocked: false,
          },
          {
            candidateId: "cand-2",
            rank: 2,
            title: "Why State-Machine Model Testing Catches Bugs Unit Tests Miss",
            startSeconds: 428,
            endSeconds: 476,
            excerpt:
              "Randomly interleaving retries, crashes, and concurrent readers found nine real bugs across our event and publishing ledgers in twelve seconds.",
            jev: {
              overall: 0.89,
              hook: 0.87,
              clarity: 0.91,
              standalone: 0.89,
              rationale:
                "Strong concrete proof point with memorable twelve-second benchmark.",
            },
            blocked: false,
          },
          {
            candidateId: "cand-3",
            rank: 3,
            title: "Offline Deterministic Video Verification with SSIM",
            startSeconds: 705,
            endSeconds: 749,
            excerpt:
              "Instead of hoping a Remotion CSS tweak looks right, render golden frames on every PR and gate merges on structural similarity above 0.99.",
            jev: {
              overall: 0.83,
              hook: 0.81,
              clarity: 0.86,
              standalone: 0.82,
              rationale: "Practical engineering tip; slightly denser opening.",
            },
            blocked: false,
          },
        ],
      };
      candidateStore.save({
        reviewId: reviewAwaitingId,
        source: {
          videoId: "dQw4w9WgXcQ",
          title: "Engineering Agents That Verify Their Own Work",
          sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        },
        state: "awaiting_selection",
        step: "completed",
        selection: null,
        review: reviewPayload,
        reviewHash: sha256Canonical(reviewPayload),
        createdAt: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
      });
    }

    if (!candidateStore.get(reviewExplainerId)) {
      const explainerReviewPayload = {
        candidates: [
          {
            candidateId: "exp-cand-1",
            rank: 1,
            title: "How Clipper Studio Turns One URL Into Broadcast Reels",
            startSeconds: 20,
            endSeconds: 72,
            excerpt:
              "Walk through transcript selection, Jev ranking, Remotion broadcast templates, audio LUFS QA, and explicit human approval.",
            jev: { overall: 0.95, hook: 0.95, clarity: 0.96, standalone: 0.94 },
            blocked: false,
          },
        ],
      };
      candidateStore.save({
        reviewId: reviewExplainerId,
        source: {
          videoId: "M7lc1UVf-VE",
          title: "Inside the Local-First Clipper Studio Architecture",
          sourceUrl: "https://www.youtube.com/watch?v=M7lc1UVf-VE",
        },
        state: "selected",
        step: "completed",
        selection: "exp-cand-1",
        review: explainerReviewPayload,
        reviewHash: sha256Canonical(explainerReviewPayload),
        createdAt: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
      });

      const workflow = createExplainerWorkflow({ store: candidateStore, root });
      const research = {
        summary:
          "Clipper Studio combines deterministic Remotion templates, broadcast FFmpeg QA, and explicit SQLite human approval gates.",
        sources: [
          {
            id: "src-arch",
            url: "https://github.com/feraranas/just-a-clipper-engine",
            title: "Clipper Engine Repository Architecture",
            passage:
              "Every render enters the local publishing ledger in queued state and requires explicit human approval.",
          },
        ],
      };
      const r1 = await workflow.research(reviewExplainerId, 0, research);
      const script = {
        title: "Inside Clipper Studio",
        segments: [
          {
            id: "seg-1",
            text: "Four broadcast metrics prove every clip is ready before it ever touches social media.",
            kind: "factual",
            sourceIds: ["src-arch"],
          },
          {
            id: "seg-2",
            text: "Each video moves through four explicit local stages from selection to human approval.",
            kind: "factual",
            sourceIds: ["src-arch"],
          },
          {
            id: "seg-3",
            text: "Mechanical constraints beat repeated review comments every single time.",
            kind: "illustration",
            sourceIds: [],
          },
          {
            id: "seg-4",
            text: "Automated verification combines strict types, Tear state models, SSIM renders, and browser E2E checks.",
            kind: "factual",
            sourceIds: ["src-arch"],
          },
          {
            id: "seg-5",
            text: "Every ship gate checks zero suppressions, safe zones, loudness, and explicit sign-off.",
            kind: "factual",
            sourceIds: ["src-arch"],
          },
        ],
      };
      const r2 = await workflow.script(reviewExplainerId, r1.revision, script);
      const r3 = await workflow.approveScript(
        reviewExplainerId,
        r2.revision,
        r2.script.hash,
      );

      // Attach offline narration metadata using public/dialogue.wav so scene editing works immediately!
      const audioBytes = await readFile(
        join(projectRoot, "public", "dialogue.wav"),
      );
      const audioSha = createHash("sha256").update(audioBytes).digest("hex");
      const allWords = [];
      let cursor = 0.2;
      for (const seg of script.segments) {
        const tokens = seg.text.split(/\s+/).filter(Boolean);
        for (const token of tokens) {
          allWords.push({
            text: token,
            start: Number(cursor.toFixed(2)),
            end: Number((cursor + 0.22).toFixed(2)),
          });
          cursor += 0.24;
        }
      }
      const totalDuration = Number((cursor + 0.5).toFixed(2));
      const mouthCues = [
        { start: 0, end: totalDuration * 0.25, value: "C" },
        { start: totalDuration * 0.25, end: totalDuration * 0.5, value: "D" },
        { start: totalDuration * 0.5, end: totalDuration * 0.75, value: "B" },
        { start: totalDuration * 0.75, end: totalDuration, value: "X" },
      ];
      const r4 = await workflow.narration(
        reviewExplainerId,
        r3.revision,
        async () => ({
          path: join(projectRoot, "public", "dialogue.wav"),
          sha256: audioSha,
          duration: totalDuration,
          words: allWords,
          mouthCues,
        }),
      );
      const r5 = await workflow.acceptNarration(
        reviewExplainerId,
        r4.revision,
        audioSha,
      );
      await workflow.scenes(reviewExplainerId, r5.revision, {
        scenes: [
          {
            segmentId: "seg-1",
            kind: "metric",
            version: 1,
            title: "Broadcast QA Benchmarks",
            items: [
              "Render Speed: 14s",
              "SSIM Score: 0.998",
              "Tear Models: 16",
              "Suppressions: 0",
            ],
          },
          {
            segmentId: "seg-2",
            kind: "timeline",
            version: 1,
            title: "Four-Stage Local Pipeline",
            items: [
              "Transcript & Jev ranking",
              "Remotion 9:16 rendering",
              "LUFS & safe-zone QA",
              "Explicit human approval",
            ],
          },
          {
            segmentId: "seg-3",
            kind: "quote",
            version: 1,
            title: "Core SDLC Rule",
            items: [
              "Mechanical constraints beat repeated review comments.",
              "Clipper Studio",
              "INVERTED PYRAMID",
            ],
          },
          {
            segmentId: "seg-4",
            kind: "bars",
            version: 1,
            title: "Verification Coverage",
            items: [
              "Strict Types & Lint: 100%",
              "Offline SSIM Renders: 99%",
              "Tear State Models: 94%",
              "Headless Browser E2E: 91%",
            ],
          },
          {
            segmentId: "seg-5",
            kind: "checklist",
            version: 1,
            title: "Pre-Publish Gate",
            items: [
              "Zero lint or TS suppressions",
              "IG Reels safe zone verified",
              "Broadcast -14 LUFS loudness",
              "Human approval recorded",
            ],
          },
        ],
      });
    }
  } finally {
    candidateStore.close();
  }

  // Seed Diagnostic Jobs store & pipeline.jsonl so Job Debug + Capture Fixture work live!
  const jobsDbPath = join(root, "audiogram-helper-jobs.sqlite");
  const jobStore = createJobStore(jobsDbPath, {
    eventsEnabled: true,
    eventOwnerMode: "private-tunnel",
    ownerId: "local-owner",
  });
  let sampleJobId = null;
  try {
    const sampleResolved = resolveTemplateSelection({
      templateId: "editorial-kinetic",
      templateVersion: "1",
      variationId: "obsidian-gold",
    });
    const created = jobStore.createOrGetJob({
      videoId: "dQw4w9WgXcQ",
      sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      selection: sampleResolved.selection,
      renderKey: sampleResolved.renderKey,
      ownerId: "local-owner",
    });
    sampleJobId = created.job.jobId;
    if (created.created) {
      jobStore.setFailed(
        sampleJobId,
        "Sample diagnostic failure ready for one-click regression capture",
      );
      const runFolder = join(runsDir, sampleJobId);
      await mkdir(runFolder, { recursive: true });
      const now = new Date().toISOString();
      const events = [
        {
          jobId: sampleJobId,
          runId: sampleJobId,
          stage: "metadata",
          status: "completed",
          durationMs: 240,
          timestamp: now,
        },
        {
          jobId: sampleJobId,
          runId: sampleJobId,
          stage: "selection",
          status: "completed",
          durationMs: 1420,
          timestamp: now,
        },
        {
          jobId: sampleJobId,
          runId: sampleJobId,
          stage: "render",
          status: "failed",
          durationMs: 880,
          errorCode: "WORKER_FAILED",
          timestamp: now,
        },
      ];
      await writeFile(
        join(runFolder, "pipeline.jsonl"),
        `${events.map((e) => JSON.stringify(e)).join("\n")}\n`,
      );
    }
  } finally {
    jobStore.close();
  }

  // Seed 1 Local Studio Project with real FFmpeg 120-pt RMS waveform peaks
  const projectsDbPath = join(root, "studio-projects.sqlite");
  const projectStore = createStudioProjectStore(projectsDbPath);
  const demoProjectId = "demo-project-001";
  try {
    if (!projectStore.get(demoProjectId)) {
      const projDir = join(root, "studio-projects", demoProjectId);
      await mkdir(projDir, { recursive: true });
      const audioPath = join(projDir, "audio.wav");
      const coverPath = join(projDir, "cover.jpg");
      await copyFile(join(projectRoot, "public", "dialogue.wav"), audioPath);
      await copyFile(
        join(projectRoot, "public", "podcast-cover.jpeg"),
        coverPath,
      );
      const captionsRaw = JSON.parse(
        await readFile(join(projectRoot, "public", "captions.json"), "utf8"),
      );
      const waveformPeaks = await computeWaveformPeaks(audioPath, 120);
      const maxSec = Math.max(
        6,
        ...captionsRaw.map((c) => Number(c.endMs || 0) / 1000),
      );
      const durationSeconds = Number(Math.min(30, maxSec).toFixed(2));
      const now = new Date().toISOString();
      projectStore.save({
        projectId: demoProjectId,
        title: "Ep 550 - Supper Club × Remotion React",
        subtitle: "STUDIO DEMO PROJECT",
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
      });
    }
  } finally {
    projectStore.close();
  }

  // Seed 2 Custom Brand Kits (Midnight Founder & Editorial Magazine)
  const brandKitsDbPath = join(root, "studio-brand-kits.sqlite");
  const brandKitStore = createStudioBrandKitStore(brandKitsDbPath);
  try {
    const now = new Date().toISOString();
    if (!brandKitStore.get("kit-midnight-founder")) {
      brandKitStore.save({
        brandKitId: "kit-midnight-founder",
        name: "Midnight Founder",
        palette: {
          bg: "#090d16",
          surface: "#141d30",
          accent: "#f59e0b",
          text: "#f8fafc",
          muted: "#94a3b8",
        },
        fontStyle: "sans",
        handle: "@founderdesk",
        showProgressBar: true,
        showVisualizer: true,
        defaultTemplateSelection: {
          templateId: "editorial-kinetic",
          templateVersion: "1",
          variationId: "obsidian-gold",
        },
        logoPath: null,
        logoMime: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    if (!brandKitStore.get("kit-editorial-mag")) {
      brandKitStore.save({
        brandKitId: "kit-editorial-mag",
        name: "Editorial Magazine",
        palette: {
          bg: "#f6efe2",
          surface: "#fffdf8",
          accent: "#be3428",
          text: "#181614",
          muted: "#6d655b",
        },
        fontStyle: "serif",
        handle: "@sundaydispatch",
        showProgressBar: true,
        showVisualizer: true,
        defaultTemplateSelection: {
          templateId: "wave-ribbon",
          templateVersion: "1",
          variationId: "swiss-mono",
        },
        logoPath: null,
        logoMime: null,
        createdAt: now,
        updatedAt: now,
      });
    }
  } finally {
    brandKitStore.close();
  }

  return {
    dataRoot: root,
    publishingDbPath,
    candidateDbPath,
    projectsDbPath,
    brandKitsDbPath,
    jobsDbPath,
    diagnosticsRoot: runsDir,
    itemIds,
    reviewAwaitingId,
    reviewExplainerId,
    demoProjectId,
    sampleJobId,
  };
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)
) {
  const args = new Set(process.argv.slice(2));
  const dataRoot = resolve(
    process.env.STUDIO_DEMO_ROOT ?? join(tmpdir(), "clipper-studio-demo"),
  );
  const renderRealVideos = !args.has("--fast");
  const fresh = args.has("--fresh");
  console.log(
    `Seeding Clipper Studio demo workspace at ${dataRoot} (${renderRealVideos ? "real Remotion renders" : "fast synthetic clips"})…`,
  );
  const seeded = await seedStudioDemo({
    projectRoot: REPO_ROOT,
    dataRoot,
    renderRealVideos,
    fresh,
  });
  console.log(
    `Seeded ${seeded.itemIds.length} reels, 2 candidate/explainer reviews, and diagnostic jobs.`,
  );
  if (args.has("--serve")) {
    const ledger = createPublishingLedger(seeded.publishingDbPath);
    const server = createPublishingServer({
      projectRoot: REPO_ROOT,
      dataRoot: seeded.dataRoot,
      artifactRoot: seeded.dataRoot,
      candidateDbPath: seeded.candidateDbPath,
      jobsDbPath: seeded.jobsDbPath,
      diagnosticsRoot: seeded.diagnosticsRoot,
      pipelineLogPath: join(seeded.dataRoot, "pipeline.jsonl"),
      ledger,
    });
    const port = Number(process.env.PORT ?? 4173);
    server.listen(port, "127.0.0.1", () => {
      console.log(`Clipper Studio ready at http://127.0.0.1:${port}/studio`);
      console.log(`Legacy queue desk at  http://127.0.0.1:${port}/`);
      console.log(`Job debug console at  http://127.0.0.1:${port}/debug/jobs`);
    });
  }
}
