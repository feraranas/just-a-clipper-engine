#!/usr/bin/env node
// Offline end-to-end verification of the Audiogram MCP helper across modern
// (2026-07-28) and stateless legacy clients, tool discovery, inline UI resource,
// input validation, Host-header guard, malformed JSON, and header/body checks.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { startMcpServer } from "../../../plugins/audiogram-helper/server.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const EXPECTED_TOOLS = [
  "continue_explainer",
  "create_audiogram",
  "get_audiogram_status",
  "get_candidate_review",
  "list_scene_blocks",
  "list_video_templates",
  "prepare_candidate_review",
  "retry_audiogram",
  "retry_candidate_review",
  "select_candidate_review",
];

const evidenceFlag = process.argv.indexOf("--evidence-dir");
const evidenceDir =
  evidenceFlag >= 0 ? process.argv[evidenceFlag + 1] : "/tmp/verify-mcp-helper";
await mkdir(evidenceDir, { recursive: true });

function rawPost(urlString, { headers = {}, body = "" }) {
  const target = new URL(urlString);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: "POST",
        headers: {
          "content-length": Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

function parseRpcPayload(contentType, text) {
  const raw = String(contentType ?? "").includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .at(-1)
        ?.slice(6) ?? ""
    : text;
  return JSON.parse(raw);
}

const root = await mkdtemp(join(tmpdir(), "verify-mcp-helper-"));
const dataRoot = join(root, "data");
const runsDir = join(root, "runs");
const dbPath = join(root, "jobs.sqlite");
await mkdir(dataRoot, { recursive: true });
await mkdir(runsDir, { recursive: true });

const env = {
  ...process.env,
  AUDIOGRAM_VERIFY_OFFLINE: "1",
  AUDIOGRAM_CLIP_SELECTOR: "youtube-heatmap",
  AUDIOGRAM_DATA_ROOT: dataRoot,
  AUDIOGRAM_DIAGNOSTICS_ROOT: runsDir,
  AUDIOGRAM_JOB_STORE: dbPath,
  AUDIOGRAM_MCP_EVENTS_ENABLED: "0",
};
delete env.TYPESAFE_JEV_ENDPOINT;
delete env.TYPESAFE_JEV_API_KEY;

const server = await startMcpServer({
  projectRoot: REPO_ROOT,
  port: 0,
  environment: env,
});

const transcript = {};
const client = new Client(
  { name: "clipctl-mcp-helper", version: "1.0.0" },
  { versionNegotiation: { mode: { pin: "2026-07-28" } } },
);

try {
  // 1. Modern protocol 2026-07-28 handshake & tool discovery
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
  const era = client.getProtocolEra();
  const listedTools = (await client.listTools()).tools
    .map((t) => t.name)
    .sort();
  transcript.modern = { era, tools: listedTools };

  // 2. Modern list_video_templates + inline MCP App UI resource
  const templatesRes = await client.callTool({
    name: "list_video_templates",
    arguments: {},
  });
  const templateIds = (templatesRes.structuredContent?.templates ?? []).map(
    (t) => t.templateId,
  );
  const uiRes = await client.readResource({
    uri: "ui://video-templates/v1.html",
  });
  const uiContent = uiRes.contents?.[0];
  transcript.templates = {
    contractVersion: templatesRes.structuredContent?.contractVersion,
    templateIds,
    uiMimeType: uiContent?.mimeType ?? null,
    uiLength: typeof uiContent?.text === "string" ? uiContent.text.length : 0,
  };

  // 3. Input validation over modern MCP wire (no network/pipeline launched)
  const badUrlRes = await client.callTool({
    name: "create_audiogram",
    arguments: { url: "https://example.com/not-youtube" },
  });
  const badUrlText = badUrlRes.content?.[0]?.text ?? "";

  const badTemplateRes = await client.callTool({
    name: "create_audiogram",
    arguments: {
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      templateId: "nope",
    },
  });
  const badTemplateText = badTemplateRes.content?.[0]?.text ?? "";

  const unknownJobRes = await client.callTool({
    name: "get_audiogram_status",
    arguments: { jobId: "00000000-0000-4000-8000-000000000000" },
  });
  const unknownJobText = unknownJobRes.content?.[0]?.text ?? "";
  transcript.validation = {
    badUrl: { isError: Boolean(badUrlRes.isError), text: badUrlText },
    badTemplate: {
      isError: Boolean(badTemplateRes.isError),
      text: badTemplateText,
    },
    unknownJob: {
      isError: Boolean(unknownJobRes.isError),
      text: unknownJobText,
    },
  };

  // 4. Stateless legacy client call (no modern MCP-Protocol-Version header)
  const legacyHttp = await rawPost(server.url, {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_video_templates", arguments: {} },
    }),
  });
  const legacyRpc = parseRpcPayload(
    legacyHttp.headers["content-type"],
    legacyHttp.text,
  );
  transcript.legacy = {
    status: legacyHttp.status,
    contractVersion: legacyRpc?.result?.structuredContent?.contractVersion,
  };

  // 5. Host header guard (non-loopback Host must receive 403)
  const hostileHost = await rawPost(server.url, {
    headers: {
      host: "evil.example",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
  transcript.hostGuard = { status: hostileHost.status };

  // 6. Malformed JSON must receive 400
  const malformed = await rawPost(server.url, {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: "{not-json",
  });
  transcript.malformedJson = { status: malformed.status };

  // 7. Modern header/body mismatch (Mcp-Method disagrees with body) must receive 400 / -32020
  const mismatch = await rawPost(server.url, {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": {
            name: "clipctl-mcp-helper",
            version: "1.0.0",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  let mismatchCode = null;
  try {
    mismatchCode = parseRpcPayload(
      mismatch.headers["content-type"],
      mismatch.text,
    )?.error?.code;
  } catch {
    mismatchCode = null;
  }
  transcript.modernMismatch = {
    status: mismatch.status,
    errorCode: mismatchCode,
  };

  const checks = {
    modernEraNegotiated: era === "modern",
    allTenToolsRegistered:
      JSON.stringify(listedTools) === JSON.stringify(EXPECTED_TOOLS),
    templateCatalogAndUiResource:
      templatesRes.structuredContent?.contractVersion === 1 &&
      templateIds.includes("classic") &&
      templateIds.includes("animated-explainer") &&
      uiContent?.mimeType === "text/html;profile=mcp-app" &&
      typeof uiContent?.text === "string" &&
      uiContent.text.length > 100,
    validationRejectsBadUrl:
      Boolean(badUrlRes.isError) && /supported YouTube host/i.test(badUrlText),
    validationRejectsBadTemplate:
      Boolean(badTemplateRes.isError) &&
      /Unknown template selection/i.test(badTemplateText),
    validationRejectsUnknownJob:
      Boolean(unknownJobRes.isError) && /not found/i.test(unknownJobText),
    legacyStatelessToolsCall:
      legacyHttp.status === 200 &&
      legacyRpc?.result?.structuredContent?.contractVersion === 1,
    hostGuardBlocksNonLoopback: hostileHost.status === 403,
    malformedJsonReturns400: malformed.status === 400,
    modernHeaderMismatchReturns400AndMinus32020:
      mismatch.status === 400 && mismatchCode === -32020,
  };
  const pass = Object.values(checks).every(Boolean);

  await writeFile(
    join(evidenceDir, "transcript.json"),
    JSON.stringify(transcript, null, 2) + "\n",
  );
  await writeFile(
    join(evidenceDir, "checks.json"),
    JSON.stringify({ checks, pass }, null, 2) + "\n",
  );
  assert.ok(pass, `MCP helper checks failed: ${JSON.stringify(checks)}`);
  console.log(
    "PASS mcp-helper: modern (2026-07-28) + legacy eras, 10 tools, UI resource, validation, and HTTP guards verified.",
  );
} finally {
  await client.close().catch(() => {});
  await server.close();
  await rm(root, { recursive: true, force: true });
}
