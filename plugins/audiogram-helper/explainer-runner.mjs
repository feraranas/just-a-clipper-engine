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
export function createExplainerRunner({
  projectRoot,
  environment = process.env,
  launch,
  requestRunner = runExplainerRequest,
}) {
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
      const operationId = randomUUID(),
        request = join(folder, `${operationId}.json`),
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
        onSpawnError: () =>
          save({ state: "failed", message: "Worker failed to start" }),
        onClose: (code, { stdout, stderr }) => {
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
          save({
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
      return {
        reviewId: args.reviewId,
        operationId,
        status: "started",
        revision: before.revision,
      };
    },
  };
}
