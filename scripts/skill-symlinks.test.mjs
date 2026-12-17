import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const AGENT_SKILL_DIRS = [".agents/skills", ".claude/skills", ".cursor/skills"];

test("every repo-local skill in skills/ is symlinked and readable from .agents, .claude, and .cursor", () => {
  const canonicalSkills = readdirSync(join(root, "skills"), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  assert.ok(
    canonicalSkills.length > 0,
    "Expected at least one repo-local skill under skills/",
  );

  for (const skill of canonicalSkills) {
    const canonicalPath = realpathSync(join(root, "skills", skill));
    assert.ok(
      existsSync(join(canonicalPath, "SKILL.md")),
      `skills/${skill}/SKILL.md is missing`,
    );

    for (const dir of AGENT_SKILL_DIRS) {
      const linkPath = join(root, dir, skill);
      assert.ok(
        existsSync(linkPath),
        `Missing skill symlink: ${dir}/${skill} -> skills/${skill}`,
      );
      assert.ok(
        lstatSync(linkPath).isSymbolicLink(),
        `${dir}/${skill} should be a symlink to skills/${skill}`,
      );
      assert.equal(
        realpathSync(linkPath),
        canonicalPath,
        `${dir}/${skill} does not resolve to skills/${skill}`,
      );
    }
  }
});

test("no broken symlinks exist under .agents/skills, .claude/skills, or .cursor/skills", () => {
  for (const dir of AGENT_SKILL_DIRS) {
    const entries = readdirSync(join(root, dir), { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(root, dir, entry.name);
      if (entry.isSymbolicLink()) {
        assert.ok(
          existsSync(fullPath),
          `Broken skill symlink: ${dir}/${entry.name}`,
        );
      }
    }
  }
});
