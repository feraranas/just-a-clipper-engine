import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCandidateReviewStore } from "./candidate-review.mjs";
import { sha256Canonical } from "./canonical-json.mjs";
import { createExplainerWorkflow } from "./explainer/workflow.mjs";
import { queueExplainer } from "./explainer/publishing.mjs";

type Act =
  | { op: "research"; variant: "a" | "b" }
  | { op: "draft"; fail: boolean }
  | { op: "approveScript" }
  | { op: "narration"; fail: boolean }
  | { op: "acceptNarration" }
  | { op: "scenes" }
  | { op: "render"; fail: boolean }
  | { op: "queueRender" }
  | { op: "recoverDraft" }
  | { op: "recoverRender" };

interface Snap {
  revision: number;
  state: string;
  pendingStage: string | null;
  pendingState: string | null;
  hasResearch: boolean;
  hasScript: boolean;
  scriptApproved: boolean;
  hasAudio: boolean;
  audioApproved: boolean;
  hasPlan: boolean;
  hasRender: boolean;
  queuedCount: number;
}

interface State {
  maxRevision: number;
  everRendered: boolean;
  invalidatedAfterRender: boolean;
}

interface App {
  root: string;
  projectRoot: string;
  dataRoot: string;
  store: ReturnType<typeof createCandidateReviewStore>;
  workflow: ReturnType<typeof createExplainerWorkflow>;
  audioFile: string;
  audioSha: string;
  variant: "a" | "b";
  queuedIds: Set<string>;
}

const REVIEW_ID = "11111111-1111-4111-8111-111111111111";

const researchFor = (v: "a" | "b") => ({
  summary: `Summary ${v}`,
  sources: [
    {
      id: `src-${v}`,
      title: `Source ${v}`,
      url: `https://example.test/${v}`,
      passage: `Passage ${v}.`,
    },
  ],
});

const scriptFor = (v: "a" | "b") => ({
  title: `Title ${v}`,
  segments: [
    { id: "s1", kind: "factual", text: `First ${v} point.`, sourceIds: [`src-${v}`] },
    { id: "s2", kind: "factual", text: `Second ${v} point.`, sourceIds: [`src-${v}`] },
  ],
});

const plan = {
  scenes: [
    { segmentId: "s1", kind: "process", version: 1, title: "One", items: ["A", "B"] },
    { segmentId: "s2", kind: "comparison", version: 1, title: "Two", items: ["X", "Y"] },
  ],
};

function wordsFor(script: { segments: { text: string }[] }) {
  const words = script.segments.flatMap((s) => s.text.split(/\s+/)).filter(Boolean);
  const dt = 4 / words.length;
  return words.map((text, i) => ({
    text,
    start: Number((i * dt).toFixed(4)),
    end: Number(((i + 1) * dt).toFixed(4)),
  }));
}

const explainer = host<App, Act, { ok: boolean; error?: string }, Snap>({
  open() {
    const root = mkdtempSync(join(tmpdir(), "tear-explainer-"));
    const projectRoot = join(root, "repo");
    const dataRoot = join(root, "data");
    mkdirSync(projectRoot, { recursive: true });
    mkdirSync(dataRoot, { recursive: true });
    const store = createCandidateReviewStore(join(dataRoot, "reviews.sqlite"));
    const review = {
      candidates: [{ candidateId: "c1", title: "Idea", blocked: false }],
    };
    store.save({
      reviewId: REVIEW_ID,
      state: "selected",
      selection: "c1",
      review,
      reviewHash: sha256Canonical(review),
    });
    const audioFile = join(root, "audio.mp3");
    const audioBytes = "synthetic-audio-bytes";
    writeFileSync(audioFile, audioBytes);
    const audioSha = createHash("sha256").update(audioBytes).digest("hex");
    const workflow = createExplainerWorkflow({ store, root: dataRoot });
    return {
      root,
      projectRoot,
      dataRoot,
      store,
      workflow,
      audioFile,
      audioSha,
      variant: "a",
      queuedIds: new Set(),
    };
  },
  close(app) {
    app.store.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    const cur = app.workflow.get(REVIEW_ID);
    try {
      if (a.op === "research") {
        await app.workflow.research(REVIEW_ID, cur.revision, researchFor(a.variant));
        app.variant = a.variant;
        return { ok: true };
      }
      if (a.op === "draft") {
        await app.workflow.draft(REVIEW_ID, cur.revision, async () => {
          await Promise.resolve();
          if (a.fail) throw new Error("LLM timeout");
          return { parsed: scriptFor(app.variant) };
        });
        return { ok: true };
      }
      if (a.op === "approveScript") {
        await app.workflow.approveScript(REVIEW_ID, cur.revision, cur.script?.hash ?? "none");
        return { ok: true };
      }
      if (a.op === "narration") {
        await app.workflow.narration(
          REVIEW_ID,
          cur.revision,
          async ({ script }: { script: { segments: { text: string }[] } }) => {
          await Promise.resolve();
          if (a.fail) throw new Error("ElevenLabs timeout");
          return {
            path: app.audioFile,
            sha256: app.audioSha,
            duration: 4,
            words: wordsFor(script),
            mouthCues: [
              { start: 0, end: 2, value: "A" },
              { start: 2, end: 4, value: "X" },
            ],
            voiceId: "v1",
          };
        });
        return { ok: true };
      }
      if (a.op === "acceptNarration") {
        await app.workflow.acceptNarration(REVIEW_ID, cur.revision, app.audioSha);
        return { ok: true };
      }
      if (a.op === "scenes") {
        await app.workflow.scenes(REVIEW_ID, cur.revision, plan);
        return { ok: true };
      }
      if (a.op === "render") {
        await app.workflow.render(REVIEW_ID, cur.revision, async ({ folder }: { folder: string }) => {
          await Promise.resolve();
          if (a.fail) throw new Error("Remotion crash");
          const out = join(folder, "video.mp4");
          const bytes = `mp4-${app.variant}`;
          writeFileSync(out, bytes);
          return { path: out, sha256: createHash("sha256").update(bytes).digest("hex") };
        });
        return { ok: true };
      }
      if (a.op === "queueRender") {
        const queued = await queueExplainer({
          workflow: app.workflow,
          reviewId: REVIEW_ID,
          revision: cur.revision,
          projectRoot: app.projectRoot,
          environment: {
            AUDIOGRAM_DATA_ROOT: app.dataRoot,
            INSTAGRAM_ACCOUNT_ID: "ig-1",
          },
        });
        app.queuedIds.add(queued.id);
        return { ok: true };
      }
      if (a.op === "recoverDraft") {
        await app.workflow.recoverDraft(REVIEW_ID, cur.revision, cur.pending?.token ?? "none");
        return { ok: true };
      }
      if (a.op === "recoverRender") {
        await app.workflow.recover(REVIEW_ID, cur.revision, cur.pending?.token ?? "none");
        return { ok: true };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  observe(app) {
    const p = app.workflow.get(REVIEW_ID);
    return {
      revision: p.revision,
      state: p.state,
      pendingStage: p.pending?.stage ?? null,
      pendingState: p.pending?.state ?? null,
      hasResearch: Boolean(p.research),
      hasScript: Boolean(p.script),
      scriptApproved: Boolean(p.script?.hash && p.scriptApproval === p.script.hash),
      hasAudio: Boolean(p.audio),
      audioApproved: Boolean(p.audio && p.audioApproval === app.audioSha),
      hasPlan: Boolean(p.plan),
      hasRender: Boolean(p.render),
      queuedCount: app.queuedIds.size,
    };
  },
});

export default test<Act, State, { explainer: typeof explainer }>({
  id: "explainer-workflow",
  maxSteps: 16,
  concurrency: 2,
  hosts: { explainer },
  state: () => ({ maxRevision: 0, everRendered: false, invalidatedAfterRender: false }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.explainer;
    const list: Choice<Act>[] = [
      choice<Act>({ op: "research", variant: "a" }, s.state === "selected" ? 4 : 1),
      choice<Act>({ op: "research", variant: "b" }),
      choice<Act>({ op: "draft", fail: false }, s.state === "research_saved" ? 4 : 1),
      choice<Act>({ op: "draft", fail: true }, s.state === "research_saved" ? 2 : 1),
      choice<Act>({ op: "approveScript" }, s.state === "awaiting_script_approval" ? 4 : 2),
      choice<Act>({ op: "narration", fail: false }, s.state === "script_approved" ? 4 : 1),
      choice<Act>({ op: "acceptNarration" }, s.state === "awaiting_narration_acceptance" ? 4 : 2),
      choice<Act>({ op: "scenes" }, s.state === "narration_accepted" ? 4 : 1),
      choice<Act>({ op: "render", fail: false }, s.state === "scenes_ready" ? 4 : 1),
      choice<Act>({ op: "render", fail: true }, s.state === "scenes_ready" ? 2 : 1),
      choice<Act>({ op: "queueRender" }, s.state === "rendered" ? 4 : 1),
      choice<Act>({ op: "recoverDraft" }, s.pendingStage === "drafting_script" ? 4 : 1),
      choice<Act>({ op: "recoverRender" }, s.pendingStage === "rendering" ? 4 : 1),
    ];
    return list;
  },
  act(w, a) {
    if (["research", "draft", "narration", "scenes"].includes(a.op)) {
      w.state.invalidatedAfterRender = true;
    }
    w.hosts.explainer.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as { ok?: boolean } | null;
    if (sent.action.op === "render" && r?.ok) {
      w.state.everRendered = true;
      w.state.invalidatedAfterRender = false;
    }
    const rev = w.snapshots.explainer.revision;
    if (rev > w.state.maxRevision) w.state.maxRevision = rev;
  },
  check(w) {
    const s = w.snapshots.explainer;

    // 1. At rest, no attempt should be stuck in pending.state === "started"
    assert(
      s.pendingState !== "started",
      "no-stuck-started-at-rest",
      `Pending attempt stuck in started at rest (stage=${s.pendingStage}, state=${s.state})`,
    );

    // 2. Revision never moves backwards
    assert(
      s.revision >= w.state.maxRevision,
      "revision-monotonic",
      `Revision regressed from ${w.state.maxRevision} to ${s.revision}`,
    );

    // 3. Re-approving an already-approved script or narration must not silently regress state
    // while leaving later-stage artifacts (render / plan / audio) attached.
    if (s.state === "script_approved") {
      assert(
        !s.hasRender && !s.hasPlan && !s.hasAudio,
        "script-approved-no-stale-downstream",
        `State regressed to script_approved with downstream artifacts still attached (audio=${s.hasAudio}, plan=${s.hasPlan}, render=${s.hasRender})`,
      );
    }
    if (s.state === "narration_accepted") {
      assert(
        !s.hasRender && !s.hasPlan,
        "narration-accepted-no-stale-downstream",
        `State regressed to narration_accepted with downstream artifacts still attached (plan=${s.hasPlan}, render=${s.hasRender})`,
      );
    }

    // 4. Queueing a completed render is idempotent (at most 1 queued item per unique video)
    assert(
      s.queuedCount <= 2,
      "queue-bounded-by-variants",
      `Unexpected duplicate queue items: ${s.queuedCount}`,
    );
  },
});
