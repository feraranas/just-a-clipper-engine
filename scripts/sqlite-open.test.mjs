import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openSqlite } from "./sqlite-open.mjs";

test("openSqlite configures WAL, foreign_keys, busy_timeout, and 0600 permissions", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sqlite-open-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "nested", "test.sqlite");
  const db = openSqlite(file, {
    ensureDir: true,
    securePermissions: true,
    busyTimeoutMs: 2500,
  });
  t.after(() => db.close());

  assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  assert.equal(
    db.prepare("PRAGMA journal_mode").get().journal_mode.toLowerCase(),
    "wal",
  );
  assert.equal(db.prepare("PRAGMA busy_timeout").get().timeout, 2500);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("openSqlite readOnly enforces query_only and rejects writes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sqlite-open-ro-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ro.sqlite");
  const writer = openSqlite(file);
  writer.exec("CREATE TABLE items(id INTEGER PRIMARY KEY)");
  writer.close();

  const reader = openSqlite(file, { readOnly: true, busyTimeoutMs: 1000 });
  t.after(() => reader.close());
  assert.equal(reader.prepare("PRAGMA query_only").get().query_only, 1);
  assert.throws(() => reader.exec("INSERT INTO items VALUES(1)"));
});

test("openSqlite rejects invalid busyTimeoutMs and synchronous values", () => {
  assert.throws(() => openSqlite(":memory:", { busyTimeoutMs: -1 }), /timeout/i);
  assert.throws(
    () => openSqlite(":memory:", { busyTimeoutMs: 60001 }),
    /timeout/i,
  );
  assert.throws(
    () => openSqlite(":memory:", { synchronous: "INVALID" }),
    /synchronous/i,
  );
});
