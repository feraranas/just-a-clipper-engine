import { randomUUID } from "node:crypto";
import { extname } from "node:path";

import { resolveTemplateSelection } from "../src/templates/catalog.mjs";
import { openSqlite } from "./sqlite-open.mjs";

export const MAX_LOGO_BYTES = 5 * 1024 * 1024;
export const ALLOWED_LOGO_FORMATS = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const FONT_STYLES = new Set(["sans", "serif", "mono"]);

const badRequest = (message) =>
  Object.assign(new Error(message), { statusCode: 400 });

const requireHex = (value, field, fallback) => {
  const candidate = value === undefined ? fallback : value;
  if (typeof candidate !== "string" || !HEX_COLOR_RE.test(candidate.trim())) {
    throw badRequest(`${field} must be a 6-digit hex color like #f4c15d`);
  }
  return candidate.trim().toLowerCase();
};

/**
 * Validate and normalize Brand Kit create/update input.
 * @param {Record<string, any>} input
 * @param {Record<string, any> | null} [existing]
 */
export const validateBrandKitInput = (input, existing = null) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw badRequest("Brand kit payload must be an object");
  }
  const rawName = input.name ?? existing?.name;
  if (typeof rawName !== "string" || !rawName.trim()) {
    throw badRequest("name must be a non-empty string");
  }
  const name = rawName.trim().slice(0, 80);

  const paletteIn =
    input.palette && typeof input.palette === "object" ? input.palette : {};
  const prevPalette = existing?.palette ?? {
    bg: "#0b0c10",
    surface: "#161922",
    accent: "#f4c15d",
    text: "#f8f6f0",
    muted: "#9aa4b8",
  };
  const palette = {
    bg: requireHex(paletteIn.bg ?? input.bg, "palette.bg", prevPalette.bg),
    surface: requireHex(
      paletteIn.surface ?? input.surface,
      "palette.surface",
      prevPalette.surface,
    ),
    accent: requireHex(
      paletteIn.accent ?? input.accent,
      "palette.accent",
      prevPalette.accent,
    ),
    text: requireHex(
      paletteIn.text ?? input.text,
      "palette.text",
      prevPalette.text,
    ),
    muted: requireHex(
      paletteIn.muted ?? input.muted,
      "palette.muted",
      prevPalette.muted,
    ),
  };

  const fontStyle = String(
    input.fontStyle ?? existing?.fontStyle ?? "sans",
  ).trim();
  if (!FONT_STYLES.has(fontStyle)) {
    throw badRequest("fontStyle must be one of: sans, serif, mono");
  }

  const rawHandle = input.handle ?? existing?.handle ?? "";
  if (typeof rawHandle !== "string") {
    throw badRequest("handle must be a string");
  }
  const handle = rawHandle.trim().slice(0, 40);

  const showProgressBar =
    typeof input.showProgressBar === "boolean"
      ? input.showProgressBar
      : (existing?.showProgressBar ?? true);
  const showVisualizer =
    typeof input.showVisualizer === "boolean"
      ? input.showVisualizer
      : (existing?.showVisualizer ?? true);

  let defaultTemplateSelection = existing?.defaultTemplateSelection ?? {
    templateId: "editorial-kinetic",
    templateVersion: "1",
    variationId: "obsidian-gold",
  };
  if (input.defaultTemplateSelection !== undefined) {
    if (
      !input.defaultTemplateSelection ||
      typeof input.defaultTemplateSelection !== "object"
    ) {
      throw badRequest("defaultTemplateSelection must be an object");
    }
    try {
      const resolved = resolveTemplateSelection({
        templateId: input.defaultTemplateSelection.templateId,
        templateVersion:
          input.defaultTemplateSelection.templateVersion ?? "1",
        variationId: input.defaultTemplateSelection.variationId,
      });
      defaultTemplateSelection = resolved.selection;
    } catch (error) {
      throw badRequest(
        error instanceof Error
          ? error.message
          : "Invalid defaultTemplateSelection",
      );
    }
  }

  const now = new Date().toISOString();
  return {
    brandKitId: existing?.brandKitId ?? `kit-${randomUUID().slice(0, 12)}`,
    name,
    palette,
    fontStyle,
    handle,
    showProgressBar,
    showVisualizer,
    defaultTemplateSelection,
    logoPath: existing?.logoPath ?? null,
    logoMime: existing?.logoMime ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
};

/**
 * Verify logo upload extension, byte size, and magic bytes (PNG/JPEG/WebP).
 * @param {string} filename
 * @param {Buffer} buffer
 */
export const validateLogoUpload = (filename, buffer) => {
  const safeBase = String(filename || "logo.png")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 100);
  const ext = extname(safeBase).toLowerCase();
  const mime = ALLOWED_LOGO_FORMATS.get(ext);
  if (!mime) {
    throw badRequest(
      `Unsupported logo format (${ext || "none"}). Allowed: .png, .jpg, .jpeg, .webp`,
    );
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw badRequest("Logo image payload is empty");
  }
  if (buffer.length > MAX_LOGO_BYTES) {
    throw Object.assign(new Error("Logo image exceeds 5 MB limit"), {
      statusCode: 413,
    });
  }
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  const isJpeg =
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP";
  if (
    (ext === ".png" && !isPng) ||
    ((ext === ".jpg" || ext === ".jpeg") && !isJpeg) ||
    (ext === ".webp" && !isWebp)
  ) {
    throw badRequest("Uploaded logo bytes do not match its image format");
  }
  return { ext, mime };
};

/**
 * Convert a stored Brand Kit record into the Remotion `brandOverride` prop shape.
 * @param {Record<string, any> | null | undefined} kit
 * @param {{ logoSrc?: string }} [options]
 */
export const toBrandOverrideProps = (kit, { logoSrc } = {}) => {
  if (!kit) return null;
  return {
    bg: kit.palette?.bg,
    surface: kit.palette?.surface,
    accent: kit.palette?.accent,
    text: kit.palette?.text,
    muted: kit.palette?.muted,
    fontStyle: kit.fontStyle ?? "sans",
    handle: kit.handle || undefined,
    showProgressBar: kit.showProgressBar ?? true,
    showVisualizer: kit.showVisualizer ?? true,
    ...(logoSrc ? { logoSrc } : {}),
  };
};

/**
 * SQLite store for local Clipper Studio Brand Kits (`studio-brand-kits.sqlite`).
 * @param {string} dbPath
 */
export const createStudioBrandKitStore = (dbPath) => {
  const db = openSqlite(dbPath, {
    ensureDir: true,
    securePermissions: true,
  });
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_brand_kits (
      id TEXT PRIMARY KEY,
      record TEXT NOT NULL CHECK(json_valid(record)),
      updated_at TEXT NOT NULL
    ) STRICT;
  `);

  const decode = (row) => (row ? JSON.parse(String(row.record)) : null);

  return {
    list: () =>
      db
        .prepare("SELECT record FROM studio_brand_kits ORDER BY updated_at DESC")
        .all()
        .map(decode),
    get: (id) =>
      decode(
        db
          .prepare("SELECT record FROM studio_brand_kits WHERE id = ?")
          .get(id),
      ),
    save: (kit) => {
      const updated = {
        ...kit,
        updatedAt: new Date().toISOString(),
      };
      db.prepare(
        `INSERT INTO studio_brand_kits(id, record, updated_at)
         VALUES(?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`,
      ).run(updated.brandKitId, JSON.stringify(updated), updated.updatedAt);
      return updated;
    },
    delete: (id) => {
      const res = db
        .prepare("DELETE FROM studio_brand_kits WHERE id = ?")
        .run(id);
      return Number(res.changes ?? 0) > 0;
    },
    close: () => db.close(),
  };
};
