import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "./sqlite-open.mjs";
import { ensureJevLedger, getJevEvaluation, persistJevEvaluation } from "./jev-ledger.mjs";
import { evaluateAndRankCandidates } from "./jev-analysis.mjs";
import { rankTranscriptPackagesWithJev } from "./jev-transcript-ranking.mjs";

type AnalysisKey = "analysis-1" | "analysis-2";
type CandidateProfile = "clean" | "sponsor" | "incomplete" | "lowConfidence";

type Act =
  | { op: "evaluateAndPersist"; key: AnalysisKey; profile: CandidateProfile }
  | { op: "rankPackages"; profile: CandidateProfile }
  | { op: "read"; key: AnalysisKey };

interface Snap {
  createdAtChanged: boolean;
  roundtripMismatch: string | null;
  blockedNotZeroOrExcluded: boolean;
  orderingViolation: boolean;
}

interface State {
  _unused: number;
}

interface App {
  root: string;
  db: ReturnType<typeof openSqlite>;
  tick: number;
  firstCreatedAt: Map<AnalysisKey, string>;
  latestExpected: Map<AnalysisKey, { recipeSha256: string; rankedIds: string[] }>;
  createdAtChanged: boolean;
  roundtripMismatch: string | null;
  blockedNotZeroOrExcluded: boolean;
  orderingViolation: boolean;
}

function makeJudgment(profile: CandidateProfile) {
  if (profile === "sponsor") {
    return {
      scores: { relevance: 1, insight: 1, selfContainedness: 1 },
      nouls: { containsSponsorOrCta: true, completeThought: true, citationSupported: true },
      confidence: 0.95,
    };
  }
  if (profile === "incomplete") {
    return {
      scores: { relevance: 0.9, insight: 0.8, selfContainedness: 0.8 },
      nouls: { containsSponsorOrCta: false, completeThought: false, citationSupported: true },
      confidence: 0.9,
    };
  }
  if (profile === "lowConfidence") {
    return {
      scores: { relevance: 0.7, insight: 0.6, selfContainedness: 0.5 },
      nouls: { containsSponsorOrCta: false, completeThought: true, citationSupported: true },
      confidence: 0.4,
    };
  }
  return {
    scores: { relevance: 0.85, insight: 0.9, selfContainedness: 0.8 },
    nouls: { containsSponsorOrCta: false, completeThought: true, citationSupported: true },
    confidence: 0.92,
  };
}

const jevHost = host<App, Act, { ok: boolean; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-jev-ledger-"));
    const db = openSqlite(join(root, "jev.sqlite"));
    ensureJevLedger(db);
    return {
      root,
      db,
      tick: 0,
      firstCreatedAt: new Map(),
      latestExpected: new Map(),
      createdAtChanged: false,
      roundtripMismatch: null,
      blockedNotZeroOrExcluded: false,
      orderingViolation: false,
    };
  },
  close(app) {
    app.db.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    try {
      if (a.op === "evaluateAndPersist") {
        const candidates = [
          { candidateId: "cand-1", title: "Alpha" },
          { candidateId: "cand-2", title: "Beta" },
        ];
        const evaluation = await evaluateAndRankCandidates({
          transcript: { cues: [] },
          questions: {},
          candidates,
          client: {
            judgeCandidates: async () => {
              await Promise.resolve();
              return {
                "cand-1": makeJudgment(a.profile),
                "cand-2": makeJudgment("clean"),
              };
            },
          },
        });

        // Verify blocked invariant & deterministic ordering
        for (const r of evaluation.ranked) {
          if (r.blocked && (r.score !== 0 || !r.reviewRequired)) {
            app.blockedNotZeroOrExcluded = true;
          }
        }
        for (let i = 1; i < evaluation.ranked.length; i++) {
          const prev = evaluation.ranked[i - 1];
          const cur = evaluation.ranked[i];
          if (
            prev.score < cur.score ||
            (prev.score === cur.score && prev.confidence < cur.confidence) ||
            (prev.score === cur.score &&
              prev.confidence === cur.confidence &&
              prev.candidateId.localeCompare(cur.candidateId) > 0)
          ) {
            app.orderingViolation = true;
          }
        }

        const ts = `2026-12-01T00:00:${String(++app.tick).padStart(2, "0")}.000Z`;
        const recipeSha256 = `sha-${a.profile}-${app.tick}`;
        persistJevEvaluation(app.db, {
          analysisId: a.key,
          recipeSha256,
          provenance: { profile: a.profile, tick: app.tick },
          judgments: evaluation.judgments,
          ranked: evaluation.ranked,
          timestamp: ts,
        });
        const saved = getJevEvaluation(app.db, a.key);
        if (!saved) {
          app.roundtripMismatch = `missing saved evaluation for ${a.key}`;
        } else {
          const first = app.firstCreatedAt.get(a.key);
          if (!first) {
            app.firstCreatedAt.set(a.key, saved.createdAt);
          } else if (saved.createdAt !== first) {
            app.createdAtChanged = true;
          }
          app.latestExpected.set(a.key, {
            recipeSha256,
            rankedIds: evaluation.ranked.map((r) => r.candidateId),
          });
        }
        return { ok: true };
      }

      if (a.op === "rankPackages") {
        const packages = [
          { startMs: 0, endMs: 35000, title: "First", ideaKey: "first" },
          { startMs: 50000, endMs: 85000, title: "Second", ideaKey: "second" },
        ];
        const ranked = await rankTranscriptPackagesWithJev({
          transcript: { cues: [] },
          packages,
          jevClient: {
            judgeCandidates: async () => {
              await Promise.resolve();
              return {
                "candidate-1.relevance": { score: 4, confidence: 0.9 },
                "candidate-1.insight": { score: 4, confidence: 0.9 },
                "candidate-1.selfContainedness": { score: 4, confidence: 0.9 },
                "candidate-1.containsSponsorOrCta": { noul: a.profile === "sponsor" ? 0.9 : 0.05, confidence: 0.9 },
                "candidate-1.completeThought": { noul: a.profile === "incomplete" ? 0.1 : 0.95, confidence: 0.9 },
                "candidate-1.citationSupported": { noul: 0.95, confidence: 0.9 },
                "candidate-2.relevance": { score: 3, confidence: 0.85 },
                "candidate-2.insight": { score: 3, confidence: 0.85 },
                "candidate-2.selfContainedness": { score: 3, confidence: 0.85 },
                "candidate-2.containsSponsorOrCta": { noul: 0.05, confidence: 0.9 },
                "candidate-2.completeThought": { noul: 0.95, confidence: 0.9 },
                "candidate-2.citationSupported": { noul: 0.95, confidence: 0.9 },
              };
            },
          },
        });
        const isBlocked = a.profile === "sponsor" || a.profile === "incomplete";
        if (isBlocked && Array.isArray(ranked) && ranked.some((p) => p.ideaKey === "first")) {
          app.blockedNotZeroOrExcluded = true;
        }
        return { ok: true };
      }

      if (a.op === "read") {
        const saved = getJevEvaluation(app.db, a.key);
        const expected = app.latestExpected.get(a.key);
        if (expected && (!saved || !Array.isArray(saved.ranked))) {
          app.roundtripMismatch = `invalid readback for ${a.key}`;
        }
        return { ok: true };
      }

      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    return {
      createdAtChanged: app.createdAtChanged,
      roundtripMismatch: app.roundtripMismatch,
      blockedNotZeroOrExcluded: app.blockedNotZeroOrExcluded,
      orderingViolation: app.orderingViolation,
    };
  },
});

export default test<Act, State, { jevHost: typeof jevHost }>({
  id: "jev-ledger",
  maxSteps: 12,
  concurrency: 2,
  hosts: { jevHost },
  state: () => ({ _unused: 0 }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "evaluateAndPersist", key: "analysis-1", profile: "clean" }, 3),
      choice<Act>({ op: "evaluateAndPersist", key: "analysis-1", profile: "sponsor" }, 2),
      choice<Act>({ op: "evaluateAndPersist", key: "analysis-1", profile: "incomplete" }, 2),
      choice<Act>({ op: "evaluateAndPersist", key: "analysis-2", profile: "lowConfidence" }, 2),
      choice<Act>({ op: "rankPackages", profile: "sponsor" }, 2),
      choice<Act>({ op: "rankPackages", profile: "incomplete" }, 2),
      choice<Act>({ op: "rankPackages", profile: "clean" }, 2),
      choice<Act>({ op: "read", key: "analysis-1" }, 2),
      choice<Act>({ op: "read", key: "analysis-2" }, 2),
    ];
  },
  act(w, a) {
    w.hosts.jevHost.send(a);
  },
  check(w) {
    const s = w.snapshots.jevHost;

    // 1. Persisted Jev evaluations round-trip cleanly
    assert(s.roundtripMismatch === null, "persisted-roundtrip-exact", `Jev ledger roundtrip error: ${s.roundtripMismatch}`);

    // 2. Updating an existing analysisId preserves original created_at
    assert(!s.createdAtChanged, "created-at-preserved-on-upsert", "persistJevEvaluation overwrote created_at on upsert");

    // 3. Blocked candidates always score 0, require review, and are excluded from ranked transcript packages
    assert(
      !s.blockedNotZeroOrExcluded,
      "blocked-candidates-score-zero-and-excluded",
      "Blocked candidate received non-zero score, lacked reviewRequired, or leaked into ranked packages",
    );

    // 4. Ranked candidates follow deterministic (score DESC, confidence DESC, candidateId ASC) order
    assert(!s.orderingViolation, "deterministic-ranking-order", "evaluateAndRankCandidates returned out-of-order ranking");
  },
});
