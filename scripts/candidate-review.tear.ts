import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCandidateReviewStore,
  prepareCandidateReview,
} from "./candidate-review.mjs";
import { computeTranscriptIdentity } from "./youtube-transcript-core.mjs";

type PrepScenario = "happy" | "transcriptFail" | "draftTimeout" | "jevIncomplete";

type Act =
  | { op: "prepare"; id: "r1" | "r2"; scenario: PrepScenario; useRetryFromR1: boolean }
  | { op: "select"; id: "r1" | "r2"; candidate: "candidate-1" | "candidate-2" }
  | { op: "simulateDeadOwner"; id: "r1" | "r2" }
  | { op: "get"; id: "r1" | "r2" };

interface ReviewSnap {
  id: string;
  state: string;
  step: string;
  selection: string | null;
  hasReview: boolean;
  diagnosticCode: string | null;
  retryOf: string | null;
}

interface Snap {
  reviews: ReviewSnap[];
  draftCalls: number;
  jevCalls: number;
}

interface State {
  selectedCandidateById: Record<string, string>;
}

interface App {
  root: string;
  store: ReturnType<typeof createCandidateReviewStore>;
  draftCalls: number;
  jevCalls: number;
}

const REVIEW_IDS = {
  r1: "11111111-1111-4111-8111-111111111111",
  r2: "22222222-2222-4222-8222-222222222222",
} as const;

const VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

function makeTranscript() {
  const cues = [
    { id: "c1", startMs: 0, endMs: 15000, text: "First clear point about engineering systems." },
    { id: "c2", startMs: 15000, endMs: 30000, text: "Second clear point with concrete example." },
    { id: "c3", startMs: 30000, endMs: 45000, text: "Third point explaining the tradeoff cleanly." },
  ];
  const base = { source: "youtube_creator", language: "en", cues };
  const identity = computeTranscriptIdentity(base);
  return { ...base, ...identity };
}

const candHost = host<App, Act, { ok: boolean; state?: string; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-cand-review-"));
    const store = createCandidateReviewStore(join(root, "reviews.sqlite"));
    return {
      root,
      store,
      draftCalls: 0,
      jevCalls: 0,
    };
  },
  close(app) {
    app.store.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    const id = REVIEW_IDS[a.id];
    try {
      if (a.op === "get") {
        const rec = app.store.get(id);
        return { ok: true, state: rec?.state ?? "missing" };
      }
      if (a.op === "simulateDeadOwner") {
        const rec = app.store.get(id);
        if (!rec) return { ok: false, error: "missing" };
        // Use a guaranteed-nonexistent PID (999999) to exercise ESRCH stale-owner recovery
        if (rec.state === "preparing") {
          app.store.save({ ...rec, ownerPid: 999999 });
        }
        return { ok: true };
      }
      if (a.op === "select") {
        const rec = app.store.get(id);
        if (!rec) return { ok: false, error: "missing" };
        const updated = app.store.select(id, rec.reviewHash ?? "none", a.candidate);
        return { ok: true, state: updated.state };
      }
      if (a.op === "prepare") {
        const retryFrom = a.useRetryFromR1 && a.id === "r2" ? REVIEW_IDS.r1 : undefined;
        const result = await prepareCandidateReview({
          store: app.store,
          url: VIDEO_URL,
          reviewId: id,
          retryFrom,
          fetchTranscript: async () => {
            await Promise.resolve();
            if (a.scenario === "transcriptFail") {
              throw new Error("Transcript unavailable");
            }
            return makeTranscript();
          },
          draft: async () => {
            await Promise.resolve();
            app.draftCalls++;
            if (a.scenario === "draftTimeout") {
              throw Object.assign(new Error("OAuth response timed out"), {
                code: "oauth_responses_timeout",
              });
            }
            return {
              provenance: { providerId: "test", model: "test" },
              packages: [
                {
                  candidateId: "cand-1",
                  rank: 1,
                  title: "Engineering Systems",
                  summary: "Concrete systems summary",
                  startMs: 0,
                  endMs: 30000,
                  score: 0.9,
                  evidenceCueIds: ["c1", "c2"],
                },
                {
                  candidateId: "cand-2",
                  rank: 2,
                  title: "Tradeoff Analysis",
                  summary: "Concrete tradeoff summary",
                  startMs: 15000,
                  endMs: 45000,
                  score: 0.8,
                  evidenceCueIds: ["c2", "c3"],
                },
              ],
            };
          },
          jevClient: {
            judgeCandidates: async ({ questions }: { questions: Record<string, { type: string }> }) => {
              await Promise.resolve();
              app.jevCalls++;
              if (a.scenario === "jevIncomplete") {
                return {};
              }
              const answers: Record<string, { score?: number; confidence?: number; noul?: number }> = {};
              for (const [key, q] of Object.entries(questions)) {
                answers[key] =
                  q.type === "score"
                    ? { score: 4, confidence: 0.9 }
                    : { noul: key.endsWith("containsSponsorOrCta") ? 0 : 1, confidence: 0.9 };
              }
              return answers;
            },
          },
        });
        return { ok: true, state: result.state };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const reviews: ReviewSnap[] = [];
    for (const [alias, id] of Object.entries(REVIEW_IDS)) {
      const rec = app.store.get(id);
      if (!rec) continue;
      reviews.push({
        id: alias,
        state: rec.state,
        step: rec.step,
        selection: rec.selection ?? null,
        hasReview: Boolean(rec.review),
        diagnosticCode: rec.diagnosticCode ?? null,
        retryOf: rec.retryOf ? "r1" : null,
      });
    }
    return {
      reviews,
      draftCalls: app.draftCalls,
      jevCalls: app.jevCalls,
    };
  },
});

export default test<Act, State, { cand: typeof candHost }>({
  id: "candidate-review",
  maxSteps: 12,
  concurrency: 2,
  hosts: { cand: candHost },
  state: () => ({ selectedCandidateById: {} }),
  choices(w): Choice<Act>[] {
    const r1 = w.snapshots.cand.reviews.find((r) => r.id === "r1");
    return [
      choice<Act>({ op: "prepare", id: "r1", scenario: "happy", useRetryFromR1: false }, r1 ? 1 : 3),
      choice<Act>({ op: "prepare", id: "r1", scenario: "transcriptFail", useRetryFromR1: false }, 2),
      choice<Act>({ op: "prepare", id: "r1", scenario: "draftTimeout", useRetryFromR1: false }, 3),
      choice<Act>({ op: "prepare", id: "r1", scenario: "jevIncomplete", useRetryFromR1: false }, 2),
      choice<Act>({ op: "prepare", id: "r2", scenario: "happy", useRetryFromR1: true }, r1?.diagnosticCode === "oauth_responses_timeout" ? 4 : 1),
      choice<Act>({ op: "select", id: "r1", candidate: "candidate-1" }, r1?.state === "awaiting_selection" || r1?.state === "selected" ? 4 : 1),
      choice<Act>({ op: "select", id: "r1", candidate: "candidate-2" }, r1?.state === "awaiting_selection" || r1?.state === "selected" ? 4 : 1),
      choice<Act>({ op: "select", id: "r2", candidate: "candidate-1" }, 1),
      choice<Act>({ op: "simulateDeadOwner", id: "r1" }, 2),
      choice<Act>({ op: "get", id: "r1" }, 1),
    ];
  },
  act(w, a) {
    w.hosts.cand.send(a);
  },
  reply(w) {
    for (const r of w.snapshots.cand.reviews) {
      if (r.selection && !(r.id in w.state.selectedCandidateById)) {
        w.state.selectedCandidateById[r.id] = r.selection;
      }
    }
  },
  check(w) {
    const s = w.snapshots.cand;

    // 1. At rest, no review may remain stuck in state='preparing'
    for (const r of s.reviews) {
      assert(
        r.state !== "preparing",
        "no-stuck-preparing",
        `Review ${r.id} stuck in preparing at rest (step=${r.step})`,
      );
      // 2. Once a candidate is selected, selection must never change or vanish
      const chosen = w.state.selectedCandidateById[r.id];
      if (chosen !== undefined) {
        assert(
          r.selection === chosen && r.state === "selected",
          "selection-immutable",
          `Review ${r.id} selection changed from ${chosen} to ${r.selection} (state=${r.state})`,
        );
      }
      // 3. awaiting_selection and selected require a valid stored review
      if (r.state === "awaiting_selection" || r.state === "selected") {
        assert(r.hasReview, "ready-state-has-review", `Review ${r.id} in ${r.state} missing review payload`);
      }
    }

    // 4. Paid draft() is called at most once per unique reviewId
    assert(
      s.draftCalls <= s.reviews.length,
      "at-most-one-draft-per-review",
      `draft() invoked ${s.draftCalls} times for ${s.reviews.length} reviews`,
    );
  },
});
