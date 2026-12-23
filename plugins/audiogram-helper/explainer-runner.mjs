import { mkdir, writeFile, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { runExplainerRequest } from "../../scripts/explainer/run.mjs";
import { resolveStorageConfig } from "../../scripts/storage-config.mjs";
import { launchWorkerProcess } from "./worker-process.mjs";
export class ScriptApprovalRequiredError extends Error {
  constructor() {
    super("Approve the exact current script before starting narration.");
  }
}
/**
 * @param {{
 *   projectRoot: string,
 *   environment?: NodeJS.ProcessEnv,
 *   launch?: any,
 *   requestRunner?: any,
 * }} options
 */
export function createExplainerRunner({
  projectRoot,
  environment = process.env,
  launch = undefined,
  requestRunner = runExplainerRequest,
}) {
  const activeReviews = new Map();
  return {
    async run(args) {
      if (args.action === "get" && args.operationId) {
        if (!/^[a-f0-9-]{36}$/i.test(args.operationId))
          throw Error("Invalid operation ID");
        const folder = join(
          resolveStorageConfig(environment).dataRoot,
          "explainer-requests",
        );
        const request = JSON.parse(
          await readFile(join(folder, `${args.operationId}.json`), "utf8"),
        );
        if (request.reviewId !== args.reviewId)
          throw Error("Operation belongs to another review");
        let operation;
        try {
          operation = JSON.parse(
            await readFile(
              join(folder, `${args.operationId}.outcome.json`),
              "utf8",
            ),
          );
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          operation = {
            state: "unconfirmed",
            message:
              "No completion record. Inspect saved progress before retrying.",
          };
        }
        return {
          ...(await requestRunner(
            { action: "get", reviewId: args.reviewId },
            environment,
          )),
          operationId: args.operationId,
          operation,
        };
      }
      if (!["draft", "narrate", "plan", "render"].includes(args.action))
        return requestRunner(args, environment);
      if (!Number.isInteger(args.revision))
        throw Error("Current revision is required");
      if (
        typeof args.reviewId !== "string" ||
        !/^[a-zA-Z0-9_-]{1,100}$/.test(args.reviewId)
      )
        throw Error("Invalid review ID");
      if (activeReviews.has(args.reviewId))
        throw Error("Refresh saved progress before starting");
      const operationId = randomUUID();
      activeReviews.set(args.reviewId, operationId);
      let lockPath = null;
      const releaseLock = async () => {
        if (activeReviews.get(args.reviewId) === operationId) {
          activeReviews.delete(args.reviewId);
        }
        if (!lockPath) return;
        const target = lockPath;
        lockPath = null;
        try {
          const current = JSON.parse(await readFile(target, "utf8"));
          if (current?.operationId === operationId) {
            await unlink(target).catch(() => {});
          }
        } catch {
          /* already removed or replaced */
        }
      };
      try {
        const before = await requestRunner(
          { action: "get", reviewId: args.reviewId },
          environment,
        );
        if (before.revision !== args.revision || before.pending)
          throw Error("Refresh saved progress before starting");
        if (
          args.action === "narrate" &&
          (!before.script?.hash || before.scriptApproval !== before.script.hash)
        )
          throw new ScriptApprovalRequiredError();
        const folder = join(
          resolveStorageConfig(environment).dataRoot,
          "explainer-requests",
        );
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const candidateLockPath = join(folder, `.active-${args.reviewId}.lock`);
        const lockPayload = JSON.stringify({
          operationId,
          pid: process.pid,
          revision: args.revision,
          action: args.action,
        });
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await writeFile(candidateLockPath, lockPayload, {
              flag: "wx",
              mode: 0o600,
            });
            lockPath = candidateLockPath;
            break;
          } catch (error) {
            if (error.code !== "EEXIST") throw error;
            let stale = false;
            try {
              const existing = JSON.parse(
                await readFile(candidateLockPath, "utf8"),
              );
              if (existing?.revision !== before.revision) {
                stale = true;
              } else if (Number.isInteger(existing?.pid)) {
                try {
                  process.kill(existing.pid, 0);
                } catch (killErr) {
                  if (killErr.code === "ESRCH") stale = true;
                }
              }
            } catch {
              stale = false;
            }
            if (!stale || attempt === 1) {
              throw Error("Refresh saved progress before starting");
            }
            await unlink(candidateLockPath).catch(() => {});
          }
        }
        const request = join(folder, `${operationId}.json`),
          outcome = join(folder, `${operationId}.outcome.json`);
        await writeFile(request, JSON.stringify(args), {
          flag: "wx",
          mode: 0o600,
        });
        const save = async (value) => {
          const tmp = `${outcome}.${randomUUID()}.tmp`;
          try {
            await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
            await rename(tmp, outcome);
          } catch {
            await unlink(tmp).catch(() => {});
          }
        };
        try {
          launchWorkerProcess({
            args: [
              join(projectRoot, "scripts/explainer/run.mjs"),
              "--request",
              request,
            ],
            cwd: projectRoot,
            environment,
            stdio: ["ignore", "pipe", "pipe"],
            ...(launch ? { spawnProcess: launch } : {}),
            onSpawnError: () => {
              void releaseLock();
              void save({ state: "failed", message: "Worker failed to start" });
            },
            onClose: (code, { stdout, stderr }) => {
              void releaseLock();
              let queueState;
              if (code === 0 && args.action === "render") {
                try {
                  queueState = JSON.parse(stdout).publishingQueue?.state;
                } catch {
                  /* report uncertain */
                }
              }
              const queueFailure =
                code === 0 &&
                args.action === "render" &&
                ![
                  "queued",
                  "approved",
                  "uploading",
                  "container_created",
                  "processing",
                  "published",
                  "failed",
                  "unknown",
                ].includes(queueState);
              void save({
                state:
                  code !== 0
                    ? "failed"
                    : queueFailure
                      ? "queue_registration_failed"
                      : "complete",
                message:
                  code !== 0
                    ? "Inspect saved progress and local worker diagnostics"
                    : queueFailure
                      ? "Render saved; inspect progress and use queue_render to reconcile its local approval queue entry."
                      : "Read saved progress",
                diagnostic: stderr,
              });
            },
          });
        } catch (error) {
          await releaseLock();
          await save({ state: "failed", message: "Worker failed to start" });
          throw error;
        }
        return {
          reviewId: args.reviewId,
          operationId,
          status: "started",
          revision: before.revision,
        };
      } catch (error) {
        await releaseLock();
        throw error;
      }
    },
  };
}
