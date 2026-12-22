import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  compareKeyframeSsim,
  compareParityRecords,
  parseSsimScore,
  readParityRecord,
} from "./verify-classic-parity.mjs";
const record = {
  width: 1080,
  height: 1920,
  fps: "30/1",
  frames: ["0,hash-a", "1,hash-b"],
  audioHash: "abc",
  sampleRate: "16000",
  channels: 1,
};
test("identical decoded records match", () =>
  assert.deepEqual(compareParityRecords(record, structuredClone(record)), {
    equal: true,
    reason: null,
  }));
for (const [field, value] of Object.entries({
  width: 720,
  height: 1080,
  fps: "25/1",
  frames: ["0,hash-a"],
  audioHash: "changed",
  sampleRate: "48000",
  channels: 2,
})) {
  test(`rejects changed ${field}`, () =>
    assert.equal(
      compareParityRecords(record, { ...record, [field]: value }).equal,
      false,
    ));
}
test("rejects a changed frame at equal frame count", () =>
  assert.equal(
    compareParityRecords(record, {
      ...record,
      frames: ["0,hash-a", "1,changed"],
    }).equal,
    false,
  ));
test("rejects missing audio on both sides", () =>
  assert.equal(
    compareParityRecords(
      { ...record, audioHash: null },
      { ...record, audioHash: null },
    ).equal,
    false,
  ));
test("missing input fails instead of matching", async () =>
  assert.rejects(readParityRecord("/no-such-classic-fixture.mp4")));

test("parseSsimScore extracts All score from ffmpeg stderr", () => {
  assert.equal(
    parseSsimScore(
      "[Parsed_ssim_0 @ 0x1] SSIM Y:0.991 U:0.994 V:0.995 All:0.992341 (21.15)",
    ),
    0.992341,
  );
  assert.throws(() => parseSsimScore("no ssim line"), /SSIM/);
});

test("compareKeyframeSsim aggregates frame scores and flags frames below threshold", async () => {
  const ok = await compareKeyframeSsim("/ref", "/cand", {
    frames: ["frame-0.png", "frame-90.png"],
    minSsim: 0.95,
    measureFrame: async () => 0.99,
  });
  assert.equal(ok.equal, true);
  assert.equal(ok.reason, null);

  const bad = await compareKeyframeSsim("/ref", "/cand", {
    frames: ["frame-0.png", "frame-90.png"],
    minSsim: 0.95,
    measureFrame: async (_r, _c, frame) => (frame === "frame-90.png" ? 0.8 : 0.99),
  });
  assert.equal(bad.equal, false);
  assert.match(bad.reason, /frame-90\.png=0\.8000/);
});

test("compareKeyframeSsim passes identical frames and fails visually altered frames with ffmpeg", async (t) => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
  } catch {
    t.skip("ffmpeg not installed on PATH");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "classic-ssim-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const refDir = join(dir, "ref");
  const candDir = join(dir, "cand");
  const badDir = join(dir, "bad");
  for (const d of [refDir, candDir, badDir]) {
    execFileSync("mkdir", ["-p", d]);
  }
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=1:size=160x120:rate=1",
    "-frames:v",
    "1",
    join(refDir, "frame-0.png"),
  ]);
  execFileSync("cp", [
    join(refDir, "frame-0.png"),
    join(candDir, "frame-0.png"),
  ]);
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=black:s=160x120",
    "-frames:v",
    "1",
    join(badDir, "frame-0.png"),
  ]);

  const same = await compareKeyframeSsim(refDir, candDir, {
    frames: ["frame-0.png"],
    minSsim: 0.95,
  });
  assert.equal(same.equal, true);
  assert.equal(same.scores["frame-0.png"], 1);

  const different = await compareKeyframeSsim(refDir, badDir, {
    frames: ["frame-0.png"],
    minSsim: 0.95,
  });
  assert.equal(different.equal, false);
  assert.match(different.reason, /SSIM below/);
});
