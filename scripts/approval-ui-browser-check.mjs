// Offline headless-Chrome acceptance check for the local publishing approval queue UI.
// Uses only temporary SQLite ledgers, synthetic MP4 fixtures, and a private Chrome profile.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingExecution } from "./publishing-execution.mjs";
import { createPublishingServer } from "./publishing-server.mjs";

const evidenceFlagIndex = process.argv.indexOf("--evidence-dir");
const evidenceDir =
  (evidenceFlagIndex >= 0 ? process.argv[evidenceFlagIndex + 1] : null) ??
  process.env.APPROVAL_UI_EVIDENCE_DIR ??
  "/tmp";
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
      /* continue searching */
    }
  }
  throw new Error(
    "No Chrome/Chromium binary found; set CHROME_PATH to run approval-ui-browser-check.",
  );
}

const root = await mkdtemp(join(tmpdir(), "approval-ui-browser-"));
const projectRoot = join(root, "repo");
const artifactRoot = join(root, "data");
await mkdir(join(projectRoot, "out", "reels"), { recursive: true });
await mkdir(artifactRoot, { recursive: true });

const makeSampleMp4 = async (relPath, color) => {
  const fullPath = join(projectRoot, relPath);
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=360x640:d=0.5:r=24`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      fullPath,
    ],
    { stdio: "ignore" },
  );
  const hash = `sha256:${createHash("sha256").update(await readFile(fullPath)).digest("hex")}`;
  return { relPath, hash };
};

const mp4Primary = await makeSampleMp4("out/reels/sample-approval.mp4", "#0f172a");
const mp4History = await makeSampleMp4("out/reels/sample-history.mp4", "#1e293b");

const dbPath = join(artifactRoot, "publishing.sqlite");
const ledger = createPublishingLedger(dbPath);
const execution = createPublishingExecution(dbPath);

const queuedItem = ledger.enqueueArtifact({
  artifactRelativePath: mp4Primary.relPath,
  artifactHash: mp4Primary.hash,
  title: "Primary Reel — Awaiting Review",
  caption: "Initial caption text",
  accountId: "ig-offline-1",
});

const failedItem = ledger.enqueueArtifact({
  artifactRelativePath: mp4History.relPath,
  artifactHash: mp4History.hash,
  title: "Previous Upload — Attempt History",
  caption: "Second caption",
  accountId: "ig-offline-1",
});
assert.ok(queuedItem, "Expected queuedItem to be created");
assert.ok(failedItem, "Expected failedItem to be created");
ledger.approveItem(failedItem.id, "2026-10-01T10:00:00Z");
ledger.claimDueApprovedItem("2026-10-02T10:00:00Z", { itemId: failedItem.id });
const attemptId = execution.beginAttempt(failedItem.id);
execution.checkpoint(attemptId, "create_requested", {});
execution.checkpoint(attemptId, "container_created", {
  containerId: "999001",
  uploadUri: "https://rupload.facebook.com/ig-api-upload/v23.0/999001",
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
  safeToRetry: false,
});

const server = createPublishingServer({
  projectRoot,
  artifactRoot,
  publicRoot: join(process.cwd(), "public", "publishing"),
  debugPublicRoot: join(process.cwd(), "public", "job-debug"),
  ledger,
});

let chrome;
let socket;
let exit;
const pending = new Map();
const errors = [];
let counter = 0;

const command = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++counter;
    pending.set(id, { resolve, reject });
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

const waitFor = async (expression) => {
  const until = Date.now() + 12000;
  while (Date.now() < until) {
    if (await evaluate(expression)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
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
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const chromePath = resolveChromePath();
  chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--remote-debugging-port=0",
      `--user-data-dir=${join(root, "profile")}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  exit = once(chrome, "exit");
  const ws = await new Promise((resolve, reject) => {
    let text = "";
    const timer = setTimeout(
      () => reject(new Error("Chrome start timeout")),
      15000,
    );
    chrome.once("error", reject);
    chrome.stderr.on("data", (chunk) => {
      text += chunk;
      const match = text.match(/DevTools listening on (ws:\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  const targets = await (
    await fetch(`http://127.0.0.1:${new URL(ws).port}/json`)
  ).json();
  socket = new WebSocket(
    targets.find((target) => target.type === "page").webSocketDebuggerUrl,
  );
  await once(socket, "open");
  socket.addEventListener("message", (message) => {
    const parsed = JSON.parse(message.data);
    if (parsed.id) {
      const entry = pending.get(parsed.id);
      pending.delete(parsed.id);
      if (parsed.error) entry.reject(new Error(parsed.error.message));
      else entry.resolve(parsed.result);
    }
    if (parsed.method === "Runtime.exceptionThrown") {
      errors.push(parsed.params.exceptionDetails);
    }
  });

  await command("Runtime.enable");
  await command("Page.enable");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await command("Page.navigate", { url: `${base}/` });
  await waitFor("document.querySelectorAll('.queue-card').length === 2");
  await waitFor(
    "document.body.innerText.includes('UPLOAD_PHASE_ERROR') && document.body.innerText.includes('1363008')",
  );
  // Wait for video preview metadata without error
  await waitFor(
    "document.querySelectorAll('.preview-error').length === 0 && [...document.querySelectorAll('video.queue-preview')].every(v => v.readyState >= 1)",
  );

  // Desktop screenshot with queued + failed-history cards
  await captureScreenshot("desktop.png");

  // 1. Edit caption on queued item and save via UI
  await evaluate(`(() => {
    const card = [...document.querySelectorAll('.queue-card')].find(c => c.innerText.includes('Primary Reel'));
    card.querySelector('.caption-input').value = 'Edited caption from headless Chrome';
    [...card.querySelectorAll('button')].find(b => b.textContent === 'Save caption').click();
  })()`);
  await waitFor(
    "document.querySelector('#queue-message').textContent.includes('Caption saved')",
  );
  const savedRow = ledger.getPublishingItem(queuedItem.id);
  assert.ok(savedRow);
  assert.equal(savedRow.caption, "Edited caption from headless Chrome");

  // 2. Empty schedule guard before approve
  await evaluate(`(() => {
    const card = [...document.querySelectorAll('.queue-card')].find(c => c.innerText.includes('Primary Reel'));
    card.querySelector('.button-primary').click();
  })()`);
  await waitFor(
    "document.querySelector('#queue-message').textContent.includes('Choose a schedule')",
  );

  // 3. Approve + schedule via UI
  await evaluate(`(() => {
    const card = [...document.querySelectorAll('.queue-card')].find(c => c.innerText.includes('Primary Reel'));
    card.querySelector('.schedule-input').value = '2026-12-25T15:30';
    card.querySelector('.button-primary').click();
  })()`);
  await waitFor(
    "[...document.querySelectorAll('.queue-card')].find(c => c.innerText.includes('Primary Reel'))?.querySelector('.queue-state')?.textContent === 'approved'",
  );
  const approvedRow = ledger.getPublishingItem(queuedItem.id);
  assert.ok(approvedRow);
  assert.equal(approvedRow.state, "approved");
  assert.equal(
    approvedRow.approvedCaption,
    "Edited caption from headless Chrome",
  );
  assert.ok(approvedRow.approvedAt);

  // 4. Reject approved item via UI and verify approval snapshot is cleared in SQLite
  await evaluate(`(() => {
    const card = [...document.querySelectorAll('.queue-card')].find(c => c.innerText.includes('Primary Reel'));
    card.querySelector('.rejection-input').value = 'Pulled in browser acceptance check';
    card.querySelector('.button-danger').click();
  })()`);
  await waitFor(
    "[...document.querySelectorAll('.queue-card')].find(c => c.innerText.includes('Primary Reel'))?.querySelector('.queue-state')?.textContent === 'rejected'",
  );
  const rejectedRow = ledger.getPublishingItem(queuedItem.id);
  assert.ok(rejectedRow);
  assert.equal(rejectedRow.state, "rejected");
  assert.equal(rejectedRow.approvedAt, null);
  assert.equal(rejectedRow.approvedCaption, null);
  assert.equal(rejectedRow.scheduledAt, null);

  // Mobile viewport check + screenshot
  await command("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const noHorizontalOverflow = await evaluate(
    "document.documentElement.scrollWidth <= window.innerWidth + 1",
  );
  assert.equal(noHorizontalOverflow, true, "Mobile approval UI overflowed horizontally");
  await captureScreenshot("mobile.png");

  assert.equal(
    errors.length,
    0,
    `Uncaught browser exceptions: ${JSON.stringify(errors)}`,
  );

  const checks = {
    renderedCards: 2,
    attemptHistoryVisible: true,
    previewLoadedWithoutError: true,
    captionSavedAndPersisted: true,
    emptyScheduleGuardWorked: true,
    approveTransitionPersisted: true,
    rejectClearedApprovalSnapshot: true,
    mobileNoHorizontalOverflow: noHorizontalOverflow,
    browserExceptions: errors.length,
    pass: true,
  };
  await writeFile(
    join(evidenceDir, "checks.json"),
    `${JSON.stringify(checks, null, 2)}\n`,
  );
  console.log(JSON.stringify(checks));
} finally {
  socket?.close();
  if (chrome) {
    chrome.kill("SIGTERM");
    await Promise.race([
      exit,
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
    if (chrome.exitCode === null) chrome.kill("SIGKILL");
  }
  await new Promise((resolve) => server.close(() => resolve(undefined)));
  execution.close();
  ledger.close();
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  }).catch(() => {});
}
