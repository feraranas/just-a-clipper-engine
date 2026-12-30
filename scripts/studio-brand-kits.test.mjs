import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { storeArtifact } from "./artifact-store.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingServer } from "./publishing-server.mjs";
import {
  toBrandOverrideProps,
  validateBrandKitInput,
  validateLogoUpload,
} from "./studio-brand-kits.mjs";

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
          if (
            String(res.headers["content-type"] ?? "").includes(
              "application/json",
            )
          ) {
            try {
              json = JSON.parse(buffer.toString("utf8"));
            } catch {
              json = null;
            }
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            buffer,
            json,
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.end(JSON.stringify(body));
    else req.end();
  });

// Minimal valid 1x1 PNG binary
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("validateBrandKitInput & validateLogoUpload reject malformed colors, fonts, and forged image bytes", () => {
  assert.throws(
    () =>
      validateBrandKitInput({
        name: "Bad Color",
        palette: { accent: "not-a-hex" },
      }),
    /6-digit hex color/,
  );
  assert.throws(
    () => validateBrandKitInput({ name: "Bad Font", fontStyle: "comic" }),
    /fontStyle must be one of/,
  );
  assert.throws(
    () => validateLogoUpload("virus.svg", TINY_PNG),
    /Unsupported logo format/,
  );
  assert.throws(
    () => validateLogoUpload("fake.png", Buffer.from("not-really-a-png")),
    /do not match its image format/,
  );

  const valid = validateBrandKitInput({
    name: "Midnight Founder",
    palette: {
      bg: "#090D16",
      surface: "#141d30",
      accent: "#f59e0b",
      text: "#f8fafc",
      muted: "#94a3b8",
    },
    fontStyle: "serif",
    handle: "@founderdesk",
    showProgressBar: true,
    showVisualizer: false,
  });
  assert.equal(valid.palette.bg, "#090d16");
  const override = toBrandOverrideProps(valid, { logoSrc: "logo.png" });
  assert.equal(override?.accent, "#f59e0b");
  assert.equal(override?.fontStyle, "serif");
  assert.equal(override?.showVisualizer, false);
  assert.equal(override?.logoSrc, "logo.png");
});

test("Studio Brand Kits API supports CRUD, logo upload/streaming, and render brandOverride propagation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "studio-brand-kits-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const ledger = createPublishingLedger(join(root, "publishing.sqlite"));
  let capturedSampleRender = null;
  let capturedProjectRender = null;

  const mockStoreVideo = async (artifactRoot, tag) => {
    const raw = join(artifactRoot, `mock-${tag}-${Date.now()}.mp4`);
    const bytes = Buffer.from(`video-${tag}`);
    await writeFile(raw, bytes);
    const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const ref = await storeArtifact({
      projectRoot: process.cwd(),
      videoPath: raw,
      artifactRoot,
      expectedHash: hash,
    });
    return { ref, hash };
  };

  const server = createPublishingServer({
    projectRoot: process.cwd(),
    dataRoot: root,
    artifactRoot: root,
    ledger,
    renderSampleImpl: async ({
      artifactRoot,
      resolved,
      brandTheme,
      brandLogoPath,
    }) => {
      capturedSampleRender = { brandTheme, brandLogoPath };
      const { ref, hash } = await mockStoreVideo(artifactRoot, "sample");
      return {
        artifactRelativePath: ref,
        artifactHash: hash,
        treatmentId: resolved.treatment.id,
        treatmentVersion: resolved.treatment.version,
      };
    },
    renderProjectImpl: async ({
      artifactRoot,
      resolved,
      brandTheme,
      brandLogoPath,
    }) => {
      capturedProjectRender = { brandTheme, brandLogoPath };
      const { ref, hash } = await mockStoreVideo(artifactRoot, "proj");
      return {
        artifactRelativePath: ref,
        artifactHash: hash,
        treatmentId: resolved.treatment.id,
        treatmentVersion: resolved.treatment.version,
      };
    },
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  t.after(() => {
    server.close();
    ledger.close();
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  // 1. Create Brand Kit
  const created = await httpReq(baseUrl, "POST", "/api/studio/brand-kits", {
    name: "Emerald Studio",
    palette: {
      bg: "#071412",
      surface: "#102320",
      accent: "#10b981",
      text: "#ecfdf5",
      muted: "#6ee7b7",
    },
    fontStyle: "serif",
    handle: "@emeraldcast",
    showProgressBar: true,
    showVisualizer: true,
    defaultTemplateSelection: {
      templateId: "editorial-kinetic",
      variationId: "obsidian-gold",
    },
  });
  assert.equal(created.status, 201);
  const kitId = created.json.brandKit.brandKitId;
  assert.equal(created.json.brandKit.name, "Emerald Studio");
  assert.equal(created.json.brandKit.logoUrl, null);

  // 2. Upload Logo (reject spoofed bytes, accept valid PNG)
  const badLogo = await httpReq(
    baseUrl,
    "POST",
    `/api/studio/brand-kits/${kitId}/logo`,
    { filename: "bad.png", base64Data: Buffer.from("nope").toString("base64") },
  );
  assert.equal(badLogo.status, 400);

  const goodLogo = await httpReq(
    baseUrl,
    "POST",
    `/api/studio/brand-kits/${kitId}/logo`,
    { filename: "mark.png", base64Data: TINY_PNG.toString("base64") },
  );
  assert.equal(goodLogo.status, 200);
  assert.ok(goodLogo.json.brandKit.logoUrl?.includes(`/brand-kits/${kitId}/logo`));

  const streamedLogo = await httpReq(
    baseUrl,
    "GET",
    goodLogo.json.brandKit.logoUrl,
  );
  assert.equal(streamedLogo.status, 200);
  assert.equal(streamedLogo.headers["content-type"], "image/png");
  assert.deepEqual(streamedLogo.buffer, TINY_PNG);

  // 3. Update Brand Kit
  const updated = await httpReq(
    baseUrl,
    "PUT",
    `/api/studio/brand-kits/${kitId}`,
    { handle: "@emeraldpro", fontStyle: "mono" },
  );
  assert.equal(updated.status, 200);
  assert.equal(updated.json.brandKit.handle, "@emeraldpro");
  assert.equal(updated.json.brandKit.fontStyle, "mono");

  // 4. Verify brandOverride + logoPath propagate to sample render AND project render
  const sampleJob = await httpReq(
    baseUrl,
    "POST",
    "/api/studio/jobs/render-sample",
    {
      templateId: "editorial-kinetic",
      variationId: "obsidian-gold",
      title: "Branded Sample",
      brandKitId: kitId,
    },
  );
  assert.equal(sampleJob.status, 202);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(capturedSampleRender?.brandTheme?.accent, "#10b981");
  assert.equal(capturedSampleRender?.brandTheme?.handle, "@emeraldpro");
  assert.ok(capturedSampleRender?.brandLogoPath?.endsWith("logo.png"));

  const proj = await httpReq(
    baseUrl,
    "POST",
    "/api/studio/projects/from-sample",
    {},
  );
  assert.equal(proj.status, 201);
  const patched = await httpReq(
    baseUrl,
    "PATCH",
    `/api/studio/projects/${proj.json.project.projectId}`,
    { brandKitId: kitId },
  );
  assert.equal(patched.status, 200);
  assert.equal(patched.json.project.brandKitId, kitId);

  const projJob = await httpReq(
    baseUrl,
    "POST",
    `/api/studio/projects/${proj.json.project.projectId}/render`,
    { templateId: "wave-ribbon", variationId: "aurora" },
  );
  assert.equal(projJob.status, 202);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(capturedProjectRender?.brandTheme?.fontStyle, "mono");
  assert.ok(capturedProjectRender?.brandLogoPath?.endsWith("logo.png"));

  // 5. Delete Brand Kit cleans SQLite & logo
  const del = await httpReq(baseUrl, "DELETE", `/api/studio/brand-kits/${kitId}`);
  assert.equal(del.status, 200);
  assert.equal(del.json.deleted, true);
  const listAfter = await httpReq(baseUrl, "GET", "/api/studio/brand-kits");
  assert.equal(listAfter.json.brandKits.length, 0);
});
