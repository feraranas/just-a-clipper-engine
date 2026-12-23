import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import {
  captureRegressionFixture,
  replayRegressionFixture,
} from "./capture-regression-fixture.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_REGRESSIONS_ROOT = join(
  REPO_ROOT,
  "tests",
  "fixtures",
  "regressions",
);
const FIXTURE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;

/**
 * Capture a sanitized regression fixture from a real job run and immediately
 * replay it offline to prove deterministic reproduction.
 *
 * @param {{
 *   jobId: string,
 *   name: string,
 *   description?: string,
 *   jobsDbPath?: string,
 *   diagnosticsRoot?: string,
 *   regressionsRoot?: string,
 *   force?: boolean,
 * }} options
 */
export async function triageRegression({
  jobId,
  name,
  description = undefined,
  jobsDbPath = join(REPO_ROOT, ".local", "audiogram-helper-jobs.sqlite"),
  diagnosticsRoot = join(REPO_ROOT, ".local", "audiogram-helper", "runs"),
  regressionsRoot = DEFAULT_REGRESSIONS_ROOT,
  force = false,
}) {
  if (typeof name !== "string" || !FIXTURE_NAME_PATTERN.test(name)) {
    throw new Error(
      "Fixture --name must match ^[a-z0-9][a-z0-9-]{1,63}$ (lowercase slug, no path separators).",
    );
  }
  const outDir = join(regressionsRoot, name);
  if (!force) {
    let exists = false;
    try {
      await access(join(outDir, "fixture.json"));
      exists = true;
    } catch {
      exists = false;
    }
    if (exists) {
      throw new Error(
        `Regression fixture already exists at ${outDir}; pass --force to overwrite.`,
      );
    }
  }

  const captured = await captureRegressionFixture({
    jobsDbPath,
    diagnosticsRoot,
    jobId,
    outDir,
    ...(description ? { description } : {}),
  });
  const replayed = await replayRegressionFixture(outDir);

  return {
    name,
    fixtureDir: outDir,
    jobId: captured.job.jobId,
    status: captured.expected.status,
    notificationDelivery: captured.expected.notificationDelivery,
    failureCodes: captured.expected.failureCodes,
    eventCount: captured.expected.eventCount,
    replayed: replayed.pass,
    verifyCommand:
      "skills/verify-just-a-clipper-engine/scripts/clipctl journey regressions",
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { values } = parseArgs({
    options: {
      "job-id": { type: "string" },
      name: { type: "string" },
      description: { type: "string" },
      "jobs-db": { type: "string" },
      "diagnostics-root": { type: "string" },
      "regressions-root": { type: "string" },
      force: { type: "boolean" },
    },
    strict: true,
  });
  if (!values["job-id"] || !values.name) {
    throw new Error(
      "Usage: triage-regression.mjs --job-id UUID --name <slug> [--description TEXT] [--jobs-db PATH] [--diagnostics-root DIR] [--regressions-root DIR] [--force]",
    );
  }
  const report = await triageRegression({
    jobId: values["job-id"],
    name: values.name,
    description: values.description,
    jobsDbPath: values["jobs-db"],
    diagnosticsRoot: values["diagnostics-root"],
    regressionsRoot: values["regressions-root"],
    force: Boolean(values.force),
  });
  console.log(JSON.stringify(report, null, 2));
}
