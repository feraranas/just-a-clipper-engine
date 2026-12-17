import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const VALID_SYNCHRONOUS = new Set(["OFF", "NORMAL", "FULL", "EXTRA"]);

export function openSqlite(
  filename,
  {
    readOnly = false,
    busyTimeoutMs = 5000,
    wal = !readOnly,
    foreignKeys = !readOnly,
    synchronous = readOnly ? null : "FULL",
    ensureDir = false,
    securePermissions = false,
  } = {},
) {
  if (
    !Number.isInteger(busyTimeoutMs) ||
    busyTimeoutMs < 0 ||
    busyTimeoutMs > 60000
  ) {
    throw new Error("Invalid SQLite busy timeout.");
  }
  if (synchronous !== null && !VALID_SYNCHRONOUS.has(synchronous)) {
    throw new Error("Invalid SQLite synchronous mode.");
  }

  const isFile = typeof filename === "string" && filename !== ":memory:";
  if (!readOnly && ensureDir && isFile) {
    mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(filename, {
    ...(readOnly ? { readOnly: true } : {}),
    timeout: busyTimeoutMs,
  });

  try {
    if (readOnly) {
      db.exec(`PRAGMA query_only=ON; PRAGMA busy_timeout=${busyTimeoutMs};`);
      return db;
    }

    if (securePermissions && isFile) {
      chmodSync(filename, 0o600);
      chmodSync(path.dirname(filename), 0o700);
    }

    const pragmas = [`PRAGMA busy_timeout=${busyTimeoutMs}`];
    if (foreignKeys) pragmas.push("PRAGMA foreign_keys=ON");
    if (wal && isFile) pragmas.push("PRAGMA journal_mode=WAL");
    if (synchronous) pragmas.push(`PRAGMA synchronous=${synchronous}`);
    db.exec(`${pragmas.join("; ")};`);

    if (securePermissions && isFile) {
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(filename + suffix)) chmodSync(filename + suffix, 0o600);
      }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
