import { join } from "node:path";
import { launchWorkerProcess } from "./worker-process.mjs";
import { sha256Canonical } from "../../scripts/canonical-json.mjs";
import {
  candidateDependencies,
  reviewDatabase,
} from "../../scripts/candidate-review-run.mjs";
import {
  createCandidateReviewStore,
  publicCandidateReview,
  retryCandidateTranscript,
} from "../../scripts/candidate-review.mjs";
import { parseYouTubeVideoUrl } from "../../scripts/youtube-url-core.mjs";

/**
 * @param {{
 *   projectRoot: string,
 *   environment?: NodeJS.ProcessEnv,
 *   launch?: any,
 * }} options
 */
export function createCandidateReviewRunner({
  projectRoot,
  environment = process.env,
  launch = undefined,
}) {
  const access = (operation) => {
    const store = createCandidateReviewStore(reviewDatabase(environment));
    try {
      return operation(store);
    } finally {
      store.close();
    }
  };
  const start = (requestId, args) => {
    const finish = () =>
      access((s) => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const current = s.get(requestId);
          if (current?.state !== "preparing") return;
          try {
            s.update(requestId, sha256Canonical(current), (record) => {
              if (record.state !== "preparing") return record;
              return {
                ...record,
                state: record.step === "queued" ? "failed" : "unknown",
                error:
                  "Processing ended before a complete review was saved. Inspect before retrying.",
              };
            });
            return;
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !/Saved progress changed/.test(error.message)
            ) {
              throw error;
            }
          }
        }
      });
    try {
      launchWorkerProcess({
        args: [join(projectRoot, "scripts/candidate-review-run.mjs"), ...args],
        cwd: projectRoot,
        environment,
        stdio: "ignore",
        ...(launch ? { spawnProcess: launch } : {}),
        onSpawnError: finish,
        onExit: finish,
      });
    } catch (error) {
      finish();
      throw error;
    }
  };
  return {
    async prepare({ url, requestId }) {
      const source = parseYouTubeVideoUrl(url);
      const existing = access((s) => s.get(requestId));
      if (existing) {
        if (existing.source.videoId !== source.videoId)
          throw Error("Request ID already belongs to another source");
        return publicCandidateReview(existing);
      }
      candidateDependencies(environment);
      const record = {
        reviewId: requestId,
        source,
        state: "preparing",
        step: "queued",
        selection: null,
        createdAt: new Date().toISOString(),
      };
      const reserved = access((s) => s.reserve(record));
      if (!reserved.created) {
        if (reserved.record.source.videoId !== source.videoId)
          throw Error("Request ID belongs to another source");
        return publicCandidateReview(reserved.record);
      }
      start(requestId, ["--url", url, "--review-id", requestId]);
      return publicCandidateReview(record);
    },
    async retry({ reviewId, requestId }) {
      const prior = access((s) => s.get(reviewId));
      retryCandidateTranscript(prior, prior?.source?.videoId);
      candidateDependencies(environment);
      const record = {
        reviewId: requestId,
        source: prior.source,
        state: "preparing",
        step: "queued",
        selection: null,
        createdAt: new Date().toISOString(),
        retryOf: reviewId,
      };
      const reservation = access((s) => s.reserve(record));
      if (!reservation.created) {
        if (reservation.record.retryOf !== reviewId)
          throw Error("Request ID belongs to another attempt");
        return publicCandidateReview(reservation.record);
      }
      start(requestId, ["--retry-review", reviewId, "--review-id", requestId]);
      return publicCandidateReview(record);
    },
    async get({ reviewId }) {
      const record = access((s) => s.get(reviewId));
      if (!record) throw Error("Review not found");
      return publicCandidateReview(record);
    },
    async select({ reviewId, reviewHash, candidateId }) {
      return publicCandidateReview(
        access((s) => s.select(reviewId, reviewHash, candidateId)),
      );
    },
  };
}
