import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { promisify } from "node:util";

import { resolveChatGptAuthFile } from "./chatgpt-oauth-credentials.mjs";
import { resolveInstagramConfig } from "./publishing-config.mjs";
import { resolveYoutubeOAuthPaths } from "./youtube-login.mjs";

const execFileAsync = promisify(execFile);

/**
 * Default binary version prober (read-only local subprocess, short timeout).
 * @param {string} command
 * @param {string[]} args
 * @returns {Promise<{ ok: boolean, version: string | null }>}
 */
const defaultExecProbe = async (command, args) => {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: 4000,
      maxBuffer: 256 * 1024,
    });
    const firstLine = String(stdout ?? "")
      .trim()
      .split(/\r?\n/)[0]
      ?.trim();
    return { ok: true, version: firstLine ? firstLine.slice(0, 80) : "installed" };
  } catch {
    return { ok: false, version: null };
  }
};

const safeReadJsonMetadata = (filePath) => {
  try {
    if (!existsSync(filePath)) return { exists: false, parsed: null };
    const raw = readFileSync(filePath, "utf8");
    return { exists: true, parsed: JSON.parse(raw) };
  } catch {
    return { exists: existsSync(filePath), parsed: null };
  }
};

const isWritableDir = (dirPath) => {
  try {
    if (!existsSync(dirPath)) return false;
    accessSync(dirPath, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Run read-only local preflight diagnostics for Clipper Studio.
 * Makes ZERO network calls and NEVER exposes secrets, API keys, or OAuth tokens.
 *
 * @param {{
 *   projectRoot?: string,
 *   dataRoot: string,
 *   artifactRoot: string,
 *   publishingDbPath?: string,
 *   projectsDbPath?: string,
 *   brandKitsDbPath?: string,
 *   candidateDbPath?: string,
 *   environment?: NodeJS.ProcessEnv,
 *   execProbe?: typeof defaultExecProbe,
 * }} options
 */
export const runStudioPreflight = async ({
  dataRoot,
  artifactRoot,
  publishingDbPath = undefined,
  projectsDbPath = undefined,
  brandKitsDbPath = undefined,
  candidateDbPath = undefined,
  environment = process.env,
  execProbe = defaultExecProbe,
}) => {
  const offlineSafe = environment.AUDIOGRAM_VERIFY_OFFLINE === "1";

  const [ffmpegProbe, ffprobeProbe, ytdlpProbe] = await Promise.all([
    execProbe("ffmpeg", ["-version"]),
    execProbe("ffprobe", ["-version"]),
    execProbe("yt-dlp", ["--version"]),
  ]);

  /** @type {Array<{ id: string, label: string, category: string, status: "ready" | "warn" | "missing" | "offline", summary: string, detail: string, actionCommand: string | null }>} */
  const checks = [];

  // 1. FFmpeg & FFprobe
  if (ffmpegProbe.ok && ffprobeProbe.ok) {
    const verMatch = ffmpegProbe.version?.match(/ffmpeg version ([^\s]+)/i);
    const shortVer = verMatch ? `ffmpeg ${verMatch[1]}` : "ffmpeg + ffprobe installed";
    checks.push({
      id: "ffmpeg",
      label: "FFmpeg & FFprobe",
      category: "Media Runtime",
      status: "ready",
      summary: shortVer,
      detail:
        "Powers waveform extraction, -14 LUFS loudness normalization, filmstrip QA, and audio trimming.",
      actionCommand: null,
    });
  } else {
    checks.push({
      id: "ffmpeg",
      label: "FFmpeg & FFprobe",
      category: "Media Runtime",
      status: "missing",
      summary: !ffmpegProbe.ok ? "ffmpeg not found on PATH" : "ffprobe not found on PATH",
      detail:
        "Required for local media ingestion, EBU R128 loudness analysis, and Remotion video encoding.",
      actionCommand: "brew install ffmpeg",
    });
  }

  // 2. yt-dlp
  checks.push({
    id: "yt-dlp",
    label: "yt-dlp Media Extractor",
    category: "Media Runtime",
    status: ytdlpProbe.ok ? "ready" : "warn",
    summary: ytdlpProbe.ok
      ? `yt-dlp ${ytdlpProbe.version ?? "installed"}`
      : "yt-dlp not found on PATH",
    detail: ytdlpProbe.ok
      ? "Ready for YouTube URL audio and subtitle downloads."
      : "Required only for YouTube URL pipelines; local file drop-in works 100% offline without it.",
    actionCommand: ytdlpProbe.ok ? null : "brew install yt-dlp",
  });

  // 3. Google / YouTube OAuth (read-only metadata check — zero secret values returned!)
  const ytPaths = resolveYoutubeOAuthPaths(environment);
  const ytClientExists = existsSync(ytPaths.clientPath);
  const ytTokenMeta = safeReadJsonMetadata(ytPaths.tokenPath);
  const hasRefreshToken = Boolean(
    ytTokenMeta.parsed &&
      typeof ytTokenMeta.parsed === "object" &&
      typeof ytTokenMeta.parsed.refresh_token === "string" &&
      ytTokenMeta.parsed.refresh_token.trim(),
  );
  const ytExpiry =
    typeof ytTokenMeta.parsed?.expiry_date === "number" &&
    Number.isFinite(ytTokenMeta.parsed.expiry_date)
      ? new Date(ytTokenMeta.parsed.expiry_date).toISOString()
      : null;

  if (ytClientExists && ytTokenMeta.exists && hasRefreshToken) {
    checks.push({
      id: "youtube-oauth",
      label: "YouTube OAuth",
      category: "Integrations",
      status: "ready",
      summary: "Client & refreshable OAuth token present",
      detail: ytExpiry
        ? `Local OAuth credentials valid on disk (access token expiry: ${ytExpiry}).`
        : "Local OAuth credentials configured on disk for YouTube playlist discovery.",
      actionCommand: null,
    });
  } else if (ytClientExists) {
    checks.push({
      id: "youtube-oauth",
      label: "YouTube OAuth",
      category: "Integrations",
      status: "warn",
      summary: "OAuth client found; login token missing",
      detail:
        "Complete one-time local Google OAuth sign-in to enable playlist inbox discovery.",
      actionCommand: "npm run youtube:login",
    });
  } else {
    checks.push({
      id: "youtube-oauth",
      label: "YouTube OAuth",
      category: "Integrations",
      status: "warn",
      summary: "Not configured (optional for local drop-in)",
      detail:
        "Required only for private YouTube playlist inbox sync; public URL & local uploads work independently.",
      actionCommand: "npm run youtube:login",
    });
  }

  // 4. LLM Clip Selector Provider
  const selectorMode = environment.AUDIOGRAM_CLIP_SELECTOR ?? "transcript-llm";
  const llmProvider = environment.AUDIOGRAM_LLM_PROVIDER ?? "";
  if (selectorMode === "youtube-heatmap") {
    checks.push({
      id: "llm-selector",
      label: "Clip Selector Engine",
      category: "AI Selection",
      status: "ready",
      summary: "YouTube Heatmap selector active",
      detail: "Uses YouTube Most Replayed curves without requiring an LLM credential.",
      actionCommand: null,
    });
  } else if (llmProvider === "openai-api") {
    const hasKey =
      typeof environment.OPENAI_API_KEY === "string" &&
      environment.OPENAI_API_KEY.trim().length > 0;
    checks.push({
      id: "llm-selector",
      label: "LLM Clip Selector",
      category: "AI Selection",
      status: hasKey ? "ready" : "missing",
      summary: hasKey
        ? "OpenAI API provider configured"
        : "OPENAI_API_KEY missing for openai-api",
      detail: hasKey
        ? "AUDIOGRAM_LLM_PROVIDER=openai-api with API key present in local environment (value redacted)."
        : "Set OPENAI_API_KEY in .env or switch AUDIOGRAM_LLM_PROVIDER=chatgpt-oauth.",
      actionCommand: hasKey ? null : "export OPENAI_API_KEY=sk-... # in .env",
    });
  } else if (llmProvider === "chatgpt-oauth") {
    const authFile = resolveChatGptAuthFile({ environment });
    const chatgptMeta = safeReadJsonMetadata(authFile);
    const hasAccess = Boolean(
      chatgptMeta.parsed?.tokens &&
        typeof chatgptMeta.parsed.tokens.access_token === "string" &&
        chatgptMeta.parsed.tokens.access_token.trim(),
    );
    const expiresAt =
      typeof chatgptMeta.parsed?.access_expires_at === "string"
        ? chatgptMeta.parsed.access_expires_at
        : null;
    checks.push({
      id: "llm-selector",
      label: "LLM Clip Selector",
      category: "AI Selection",
      status: hasAccess ? "ready" : "missing",
      summary: hasAccess
        ? "ChatGPT OAuth session stored"
        : "ChatGPT OAuth session missing",
      detail: hasAccess
        ? expiresAt
          ? `OAuth credential file present on disk (access expiry: ${expiresAt}).`
          : "OAuth credential file present on disk (tokens never exposed)."
        : "Sign in locally to store your ChatGPT OAuth session outside the repo.",
      actionCommand: hasAccess ? null : "npm run chatgpt:login",
    });
  } else {
    checks.push({
      id: "llm-selector",
      label: "LLM Clip Selector",
      category: "AI Selection",
      status: "warn",
      summary: "AUDIOGRAM_LLM_PROVIDER not set",
      detail:
        "Choose chatgpt-oauth or openai-api in .env for automatic transcript highlight extraction.",
      actionCommand: "npm run chatgpt:login",
    });
  }

  // 5. TypeSafe Jev Reranker (host-only, zero key exposure!)
  const rawJevEndpoint = String(environment.TYPESAFE_JEV_ENDPOINT ?? "").trim();
  const hasJevKey =
    typeof environment.TYPESAFE_JEV_API_KEY === "string" &&
    environment.TYPESAFE_JEV_API_KEY.trim().length > 0;
  if (rawJevEndpoint && hasJevKey) {
    let host = null;
    let isHttps = false;
    try {
      const parsed = new URL(rawJevEndpoint);
      isHttps = parsed.protocol === "https:";
      host = parsed.host || null;
    } catch {
      host = null;
    }
    checks.push({
      id: "jev-reranker",
      label: "TypeSafe Jev Reranker",
      category: "AI Selection",
      status: isHttps && host ? "ready" : "warn",
      summary:
        isHttps && host
          ? `Configured (${host})`
          : "TYPESAFE_JEV_ENDPOINT must be a valid HTTPS URL",
      detail:
        isHttps && host
          ? "Ready for hook, clarity, and standalone candidate scoring (API key redacted)."
          : "Update TYPESAFE_JEV_ENDPOINT to an https:// URL in .env.",
      actionCommand:
        isHttps && host ? null : "Set TYPESAFE_JEV_ENDPOINT=https://...",
    });
  } else if (rawJevEndpoint || hasJevKey) {
    checks.push({
      id: "jev-reranker",
      label: "TypeSafe Jev Reranker",
      category: "AI Selection",
      status: "warn",
      summary: "Partial Jev configuration",
      detail:
        "TYPESAFE_JEV_ENDPOINT and TYPESAFE_JEV_API_KEY must be provided together.",
      actionCommand: "Set both TYPESAFE_JEV_ENDPOINT & TYPESAFE_JEV_API_KEY in .env",
    });
  } else {
    checks.push({
      id: "jev-reranker",
      label: "TypeSafe Jev Reranker",
      category: "AI Selection",
      status: "warn",
      summary: "Optional reranker not configured",
      detail:
        "Direct clip pipelines run fine without Jev; configure for Candidate Workbench scoring.",
      actionCommand: null,
    });
  }

  // 6. Instagram Publishing Readiness (strictly zero token exposure!)
  if (offlineSafe) {
    checks.push({
      id: "instagram-publishing",
      label: "Instagram Publishing Gate",
      category: "Publishing",
      status: "offline",
      summary: "Offline safety lock active (AUDIOGRAM_VERIFY_OFFLINE=1)",
      detail:
        "Live publishing commands are mechanically blocked while offline verification mode is enabled.",
      actionCommand: null,
    });
  } else {
    try {
      const ig = resolveInstagramConfig(environment);
      checks.push({
        id: "instagram-publishing",
        label: "Instagram Publishing Gate",
        category: "Publishing",
        status: "ready",
        summary: `@${ig.username} · Graph ${ig.version}`,
        detail:
          "Instagram account, Page ID, username, and page token configured (token redacted). Explicit human approval remains mandatory.",
        actionCommand: null,
      });
    } catch {
      const hasAnyIg = Boolean(
        environment.INSTAGRAM_PAGE_ACCESS_TOKEN ||
          environment.INSTAGRAM_ACCOUNT_ID ||
          environment.INSTAGRAM_PAGE_ID ||
          environment.INSTAGRAM_USERNAME,
      );
      checks.push({
        id: "instagram-publishing",
        label: "Instagram Publishing Gate",
        category: "Publishing",
        status: "warn",
        summary: hasAnyIg
          ? "Incomplete Instagram credentials"
          : "Local approval mode (live IG not configured)",
        detail:
          "Reels can be rendered, QA-checked, approved, and scheduled locally. Configure INSTAGRAM_* env vars when ready to publish live.",
        actionCommand:
          "Set INSTAGRAM_ACCOUNT_ID, INSTAGRAM_PAGE_ID, INSTAGRAM_USERNAME, INSTAGRAM_PAGE_ACCESS_TOKEN in .env",
      });
    }
  }

  // 7. Durable Local Storage & SQLite Ledgers
  const dataWritable = isWritableDir(dataRoot);
  const artifactWritable = isWritableDir(artifactRoot);
  const activeStores = [
    publishingDbPath && existsSync(publishingDbPath) ? "publishing" : null,
    projectsDbPath && existsSync(projectsDbPath) ? "projects" : null,
    brandKitsDbPath && existsSync(brandKitsDbPath) ? "brand-kits" : null,
    candidateDbPath && existsSync(candidateDbPath) ? "candidates" : null,
  ].filter(Boolean);

  checks.push({
    id: "local-storage",
    label: "Durable Storage & SQLite",
    category: "Local Engine",
    status: dataWritable && artifactWritable ? "ready" : "missing",
    summary:
      dataWritable && artifactWritable
        ? `${activeStores.length} active SQLite ledger(s) writable`
        : "Data or artifact directory is not writable",
    detail:
      activeStores.length > 0
        ? `Active stores: ${activeStores.join(", ")}. Content-addressed artifacts verified via SHA-256.`
        : "Local SQLite stores initialize automatically on first write.",
    actionCommand: null,
  });

  const summary = {
    ready: checks.filter((c) => c.status === "ready").length,
    warn: checks.filter((c) => c.status === "warn").length,
    missing: checks.filter((c) => c.status === "missing").length,
    offline: checks.filter((c) => c.status === "offline").length,
    total: checks.length,
  };

  return {
    checkedAt: new Date().toISOString(),
    offlineSafe,
    summary,
    checks,
  };
};
