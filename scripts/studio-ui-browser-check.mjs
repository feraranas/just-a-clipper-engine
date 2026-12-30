// Offline headless-Chrome E2E + screenshot verification for Clipper Studio (/studio).
// Exercises all 6 views (Reels Theater + QA + Safe-Zone HUD, Live @remotion/player Playground,
// A/B Compare Lab, Candidate Workbench, Explainer v2 Director + Player, Jobs + Fixture Capture)
// against real local SQLite ledgers with zero network calls.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingServer } from "./publishing-server.mjs";
import { seedStudioDemo } from "./studio-demo-seed.mjs";

const args = process.argv.slice(2);
const evidenceFlagIndex = args.indexOf("--evidence-dir");
const evidenceDir =
  (evidenceFlagIndex >= 0 ? args[evidenceFlagIndex + 1] : null) ??
  process.env.STUDIO_UI_EVIDENCE_DIR ??
  "/tmp/studio-ui-evidence";
const renderRealVideos = args.includes("--real-renders");
await mkdir(evidenceDir, { recursive: true });

function resolveChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const macChrome =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(macChrome)) return macChrome;
  for (const bin of ["google-chrome", "chromium", "chromium-browser"]) {
    try {
      const found = execFileSync("which", [bin], { encoding: "utf8" }).trim();
      if (found) return found;
    } catch {
      /* continue */
    }
  }
  throw new Error(
    "No Chrome/Chromium binary found; set CHROME_PATH to run studio-ui-browser-check.",
  );
}

const dataRoot = await mkdtemp(join(tmpdir(), "clipper-studio-e2e-"));
const seeded = await seedStudioDemo({
  projectRoot: process.cwd(),
  dataRoot,
  renderRealVideos,
});
const ledger = createPublishingLedger(seeded.publishingDbPath);
const server = createPublishingServer({
  projectRoot: process.cwd(),
  dataRoot,
  artifactRoot: dataRoot,
  candidateDbPath: seeded.candidateDbPath,
  jobsDbPath: seeded.jobsDbPath,
  diagnosticsRoot: seeded.diagnosticsRoot,
  pipelineLogPath: join(dataRoot, "pipeline.jsonl"),
  ledger,
});

/** @type {import("node:child_process").ChildProcess | undefined} */
let chrome;
/** @type {WebSocket | undefined} */
let socket;
/** @type {Promise<any> | undefined} */
let exit;
const pending = new Map();
/** @type {string[]} */
const errors = [];
let counter = 0;

const command = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++counter;
    pending.set(id, { resolve, reject });
    if (!socket) {
      reject(new Error("CDP WebSocket is not connected"));
      return;
    }
    socket.send(JSON.stringify({ id, method, params }));
  });

const evaluate = async (expression) => {
  const result = await command("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      `${result.exceptionDetails.text}: ${result.exceptionDetails.exception?.description ?? ""}`,
    );
  }
  return result.result.value;
};

const waitFor = async (expression, timeoutMs = 14000) => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await evaluate(expression)) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Browser condition timed out: ${expression}`);
};

const captureScreenshot = async (filename) => {
  const { data } = await command("Page.captureScreenshot", { format: "png" });
  await writeFile(join(evidenceDir, filename), Buffer.from(data, "base64"));
};

try {
  await new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(undefined)),
  );
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  const chromePath = resolveChromePath();
  chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--remote-debugging-port=0",
      `--user-data-dir=${join(dataRoot, "chrome-profile")}`,
      "--window-size=1440,960",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  exit = once(chrome, "exit");

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(
      () => reject(new Error(`Chrome startup timed out: ${stderr}`)),
      15000,
    );
    chrome?.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    chrome?.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });

  const targetListUrl = new URL("/json/list", wsUrl.replace(/^ws:/, "http:"));
  const targets = await (await fetch(targetListUrl)).json();
  const pageTarget = targets.find((t) => t.type === "page");
  assert.ok(pageTarget?.webSocketDebuggerUrl, "Expected Chrome page target");

  socket = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket?.addEventListener("open", () => resolve(undefined), { once: true });
    socket?.addEventListener("error", reject, { once: true });
  });
  socket.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const waiter = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message));
      else waiter.resolve(msg.result);
    } else if (msg.method === "Runtime.exceptionThrown") {
      errors.push(
        `Exception: ${msg.params?.exceptionDetails?.text ?? "unknown"}`,
      );
    } else if (
      msg.method === "Runtime.consoleAPICalled" &&
      msg.params?.type === "error"
    ) {
      errors.push(
        `ConsoleError: ${(msg.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ")}`,
      );
    }
  });

  await command("Page.enable");
  await command("Runtime.enable");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 960,
    deviceScaleFactor: 1,
    mobile: false,
  });

  // 1. Reels Theater + Broadcast QA + Safe-Zone HUD + -14 LUFS Normalize Button
  await command("Page.navigate", { url: `${base}/studio` });
  await waitFor(`document.querySelectorAll('[data-testid^="queue-card-"]').length === 5`);
  await waitFor(`document.querySelector('[data-testid="sse-status-pill"]')?.textContent?.includes('LIVE SSE')`);
  await waitFor(`document.querySelector('[data-testid="broadcast-qa-panel"]')?.textContent?.includes('LUFS')`);
  await waitFor(`Boolean(document.querySelector('[data-testid="safezone-regions-row"]'))`);
  await waitFor(`Boolean(document.querySelector('[data-testid="normalize-audio-btn"]'))`);
  await evaluate(`document.querySelector('[data-testid="toggle-safezone-btn"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid="theater-safezone-hud"]'))`);
  await new Promise((r) => setTimeout(r, 350));
  await captureScreenshot("01-theater-qa.png");

  // 1a. Publishing Calendar + Read-Only Local Engine Preflight Dashboard
  await evaluate(`document.querySelector('[data-testid="nav-calendar"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid="publishing-calendar-grid"]'))`);
  await waitFor(`document.querySelectorAll('[data-testid^="preflight-card-"]').length === 7`);
  await waitFor(`Boolean(document.querySelector('[data-testid^="reschedule-plus1d-"]'))`);
  await evaluate(`document.querySelector('[data-testid^="reschedule-plus1d-"]')?.click()`);
  await waitFor(`document.body.textContent.includes('Rescheduled')`);
  await waitFor(`Boolean(document.querySelector('[data-testid^="schedule-gap-day-"]'))`);
  await evaluate(`document.querySelector('[data-testid^="schedule-gap-day-"]')?.click()`);
  await waitFor(`document.body.textContent.includes('Approved & scheduled')`);
  await new Promise((r) => setTimeout(r, 300));
  await captureScreenshot("09-calendar-preflight.png");

  // 1b. Create Studio (YouTube URL intake + Local Media Drop-In + Studio Projects)
  await evaluate(`document.querySelector('[data-testid="nav-create"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid="youtube-intake-deck"]'))`);
  await waitFor(`document.querySelectorAll('[data-testid^="studio-project-card-"]').length >= 1`);
  await evaluate(`(() => {
    const input = document.querySelector('[data-testid="youtube-url-input"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'https://youtu.be/dQw4w9WgXcQ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(`document.querySelector('[data-testid="youtube-intake-deck"]')?.textContent?.includes('dQw4w9WgXcQ')`);
  await evaluate(`document.querySelector('[data-testid="create-sample-project-btn"]')?.click()`);
  await waitFor(`document.querySelectorAll('[data-testid^="studio-project-card-"]').length >= 2`);
  await new Promise((r) => setTimeout(r, 250));
  await captureScreenshot("00-create-studio.png");

  // 1c. Interactive Waveform Trimmer & Inline Caption Word Editor
  await evaluate(`document.querySelector('[data-testid="nav-editor"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid="waveform-trimmer"]'))`);
  await waitFor(`Boolean(document.querySelector('[data-testid="editor-live-player"]'))`);
  await waitFor(`document.querySelectorAll('[data-testid^="caption-chip-"]').length >= 5`);
  await evaluate(`document.querySelector('[data-testid="merge-subwords-btn"]')?.click()`);
  await evaluate(`document.querySelector('[data-testid="trim-start-plus-btn"]')?.click()`);
  await evaluate(`document.querySelector('[data-testid="trim-end-minus-btn"]')?.click()`);
  await evaluate(`document.querySelector('[data-testid="caption-chip-0"]')?.click()`);
  await evaluate(`(() => {
    const input = document.querySelector('[data-testid="caption-word-text-input"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'ClipperStudio');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(`!document.querySelector('[data-testid="save-project-edits-btn"]')?.disabled`);
  await evaluate(`document.querySelector('[data-testid="save-project-edits-btn"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="save-project-edits-btn"]')?.textContent?.trim() === 'Saved'`);
  await new Promise((r) => setTimeout(r, 600));
  await captureScreenshot("07-waveform-caption-editor.png");

  // 2. Live @remotion/player Broadcast Template Playground
  await evaluate(`document.querySelector('[data-testid="nav-playground"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid="live-remotion-player"]'))`);
  await new Promise((r) => setTimeout(r, 900));
  await captureScreenshot("02-playground-editorial.png");
  await evaluate(`document.querySelector('[data-testid="preset-quote-cinema-midnight-neon"]')?.click()`);
  await new Promise((r) => setTimeout(r, 600));
  await captureScreenshot("02b-playground-quote-cinema.png");

  // 2b. Custom Brand Kits Studio (verify seeded kits, create new kit, inspect live Player!)
  await evaluate(`document.querySelector('[data-testid="nav-brand-kits"]')?.click()`);
  await waitFor(`document.querySelectorAll('[data-testid^="brand-kit-card-"]').length >= 2`);
  await waitFor(`Boolean(document.querySelector('[data-testid="brand-kit-live-player"]'))`);
  await evaluate(`document.querySelector('[data-testid="new-brand-kit-btn"]')?.click()`);
  await evaluate(`(() => {
    const setVal = (sel, val) => {
      const el = document.querySelector(sel);
      const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, val);
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    };
    setVal('[data-testid="brand-kit-name-input"]', 'Emerald Broadcast');
    setVal('[data-testid="brand-kit-handle-input"]', '@clipperstudio');
    setVal('[data-testid="brand-kit-accent-input"]', '#10b981');
    setVal('[data-testid="brand-kit-font-select"]', 'serif');
  })()`);
  await evaluate(`document.querySelector('[data-testid="save-brand-kit-btn"]')?.click()`);
  await waitFor(`document.querySelectorAll('[data-testid^="brand-kit-card-"]').length >= 3`);
  await new Promise((r) => setTimeout(r, 700));
  await captureScreenshot("08-brand-kits-studio.png");

  // 3. A/B Compare Lab
  await evaluate(`document.querySelector('[data-testid="nav-compare"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid="compare-lab-grid"]'))`);
  await new Promise((r) => setTimeout(r, 450));
  await captureScreenshot("03-compare-lab.png");

  // 4. Candidate Moments & Jev Workbench (plus real candidate selection!)
  await evaluate(`document.querySelector('[data-testid="nav-candidates"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid="select-candidate-cand-1"]'))`);
  await captureScreenshot("04-candidates-jev.png");
  await evaluate(`document.querySelector('[data-testid="select-candidate-cand-1"]')?.click()`);
  await waitFor(`!document.querySelector('[data-testid="select-candidate-cand-1"]')`);

  // 5. Animated Explainer v2 Director + Live Player (plus real scene save!)
  await evaluate(`document.querySelector('[data-testid="nav-explainer"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid="explainer-live-player"]'))`);
  await new Promise((r) => setTimeout(r, 700));
  await captureScreenshot("05-explainer-director.png");
  await evaluate(`document.querySelector('[data-testid="explainer-scene-1"]')?.click()`);
  await evaluate(`(() => {
    const input = document.querySelector('[data-testid="explainer-scene-title-input"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Verified Four-Stage Pipeline');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(`!document.querySelector('[data-testid="save-explainer-scenes-btn"]')?.disabled`);
  await evaluate(`document.querySelector('[data-testid="save-explainer-scenes-btn"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="save-explainer-scenes-btn"]')?.textContent?.includes('Saved')`);

  // 6. Live Jobs & Telemetry + Capture Regression Fixture
  await evaluate(`document.querySelector('[data-testid="nav-jobs"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-testid^="capture-fixture-"]'))`);
  await evaluate(`document.querySelector('[data-testid^="capture-fixture-"]')?.click()`);
  await waitFor(`document.body.textContent.includes('Captured sanitized regression fixture')`);
  await new Promise((r) => setTimeout(r, 300));
  await captureScreenshot("06-jobs-telemetry.png");

  assert.deepEqual(errors, [], `Browser errors detected: ${errors.join("; ")}`);
  const summary = {
    passed: true,
    viewsVerified: 10,
    realVideos: renderRealVideos,
    screenshots: [
      "00-create-studio.png",
      "07-waveform-caption-editor.png",
      "01-theater-qa.png",
      "09-calendar-preflight.png",
      "02-playground-editorial.png",
      "02b-playground-quote-cinema.png",
      "08-brand-kits-studio.png",
      "03-compare-lab.png",
      "04-candidates-jev.png",
      "05-explainer-director.png",
      "06-jobs-telemetry.png",
    ],
  };
  await writeFile(
    join(evidenceDir, "studio-ui-summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  console.log(JSON.stringify(summary));
} finally {
  try {
    await command("Browser.close").catch(() => undefined);
    socket?.close();
  } catch {
    /* ignore */
  }
  try {
    chrome?.kill("SIGTERM");
    if (exit) await Promise.race([exit, new Promise((r) => setTimeout(r, 3000))]);
  } catch {
    /* ignore */
  }
  server.close();
  ledger.close();
  await rm(dataRoot, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 150,
  }).catch(() => undefined);
}
