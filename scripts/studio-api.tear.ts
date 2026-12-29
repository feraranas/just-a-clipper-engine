import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { storeArtifact } from "./artifact-store.mjs";
import { createCandidateReviewStore } from "./candidate-review.mjs";
import { sha256Canonical } from "./canonical-json.mjs";
import { createPublishingLedger } from "./publishing-ledger.mjs";
import { createPublishingServer } from "./publishing-server.mjs";

type Act =
  | {
      op: "renderSample";
      templateId: "editorial-kinetic" | "quote-cinema" | "wave-ribbon";
    }
  | { op: "rerenderSource" }
  | { op: "normalizeSource" }
  | { op: "renderMatrix"; count: 2 | 5 }
  | { op: "selectCandidate"; staleHash: boolean }
  | { op: "approveSource" };

interface Snap {
  sourceHash: string;
  expectedSourceHash: string;
  sourceState: string;
  generatedStates: string[];
  candidateSelection: string | null;
  unexpected5xx: number;
}

interface State {
  validSelected: boolean;
  badMatrixSawNon400: number;
  staleSelectAccepted: number;
}

interface App {
  root: string;
  projectRoot: string;
  dataRoot: string;
  ledger: ReturnType<typeof createPublishingLedger>;
  server: ReturnType<typeof createPublishingServer>;
  baseUrl: string;
  sourceItemId: string;
  sourceHash: string;
  reviewId: string;
  reviewHash: string;
  candidateDbPath: string;
  generatedIds: Set<string>;
  unexpected5xx: number;
}

const waitJob = async (baseUrl: string, jobId: string) => {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/studio/jobs`);
    const data = (await res.json()) as {
      jobs?: { jobId: string; status: string; itemIds?: string[] }[];
    };
    const found = data.jobs?.find((j) => j.jobId === jobId);
    if (found && found.status !== "running") return found;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Studio Tear job timed out: ${jobId}`);
};

const studioHost = host<App, Act, { status: number; ok: boolean }, Snap>({
  async open() {
    const root = mkdtempSync(join(tmpdir(), "tear-studio-api-"));
    const projectRoot = join(root, "repo");
    const dataRoot = join(root, "data");
    mkdirSync(join(projectRoot, "public"), { recursive: true });
    mkdirSync(dataRoot, { recursive: true });

    const sourceRaw = join(dataRoot, "source.mp4");
    const sourceBytes = Buffer.from("tear-studio-source-mp4-bytes");
    writeFileSync(sourceRaw, sourceBytes);
    const sourceHash = `sha256:${createHash("sha256").update(sourceBytes).digest("hex")}`;
    const sourceRef = await storeArtifact({
      projectRoot,
      videoPath: sourceRaw,
      artifactRoot: dataRoot,
      expectedHash: sourceHash,
    });

    const ledger = createPublishingLedger(join(dataRoot, "publishing.sqlite"));
    const sourceItem = ledger.enqueueArtifact({
      artifactRelativePath: sourceRef,
      artifactHash: sourceHash,
      treatmentId: "editorial-kinetic-obsidian-gold",
      treatmentVersion: "1",
      title: "Studio Tear Source Reel",
      caption: "Initial caption",
      accountId: "tear-studio",
    });
    if (!sourceItem) throw new Error("Failed to enqueue source item");

    const candidateDbPath = join(dataRoot, "candidate-reviews.sqlite");
    const reviewId = "tear-review-1";
    const reviewPayload = {
      candidates: [
        {
          candidateId: "c1",
          rank: 1,
          title: "Clip 1",
          startSeconds: 10,
          endSeconds: 40,
          excerpt: "Excerpt 1",
          blocked: false,
        },
      ],
    };
    const reviewHash = sha256Canonical(reviewPayload);
    const cStore = createCandidateReviewStore(candidateDbPath);
    cStore.save({
      reviewId,
      source: { videoId: "vid1", title: "Tear Source" },
      state: "awaiting_selection",
      step: "completed",
      selection: null,
      review: reviewPayload,
      reviewHash,
      createdAt: new Date().toISOString(),
    });
    cStore.close();

    let seq = 0;
    const makeArtifact = async (prefix: string) => {
      seq += 1;
      const raw = join(dataRoot, `${prefix}-${seq}.mp4`);
      const bytes = Buffer.from(`${prefix}-bytes-${seq}`);
      writeFileSync(raw, bytes);
      const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      const ref = await storeArtifact({
        projectRoot,
        videoPath: raw,
        artifactRoot: dataRoot,
        expectedHash: hash,
      });
      return { artifactRelativePath: ref, artifactHash: hash };
    };

    const server = createPublishingServer({
      projectRoot,
      dataRoot,
      artifactRoot: dataRoot,
      candidateDbPath,
      ledger,
      renderSampleImpl: async ({
        resolved,
      }: {
        resolved: {
          selection: { templateId: string };
          treatment: { id: string; version: string };
        };
      }) => {
        const stored = await makeArtifact(
          `render-${resolved.selection.templateId}`,
        );
        return {
          ...stored,
          treatmentId: resolved.treatment.id,
          treatmentVersion: resolved.treatment.version,
        };
      },
      normalizeAudioImpl: async ({
        item,
      }: {
        item: { treatmentId?: string | null; treatmentVersion?: string | null };
      }) => {
        const stored = await makeArtifact("norm");
        return {
          ...stored,
          treatmentId: item.treatmentId ?? "audiogram-basic",
          treatmentVersion: item.treatmentVersion ?? "1",
        };
      },
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    const addr = server.address() as AddressInfo;

    return {
      root,
      projectRoot,
      dataRoot,
      ledger,
      server,
      baseUrl: `http://127.0.0.1:${addr.port}`,
      sourceItemId: sourceItem.id,
      sourceHash,
      reviewId,
      reviewHash,
      candidateDbPath,
      generatedIds: new Set<string>(),
      unexpected5xx: 0,
    };
  },
  async close(app) {
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    app.ledger.close();
    rmSync(app.root, { recursive: true, force: true });
  },
  async act(app, a) {
    const post = async (path: string, body: Record<string, unknown>) => {
      const res = await fetch(`${app.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status >= 500) app.unexpected5xx += 1;
      const data = (await res.json()) as { job?: { jobId: string } };
      if (res.status === 202 && data.job?.jobId) {
        const done = await waitJob(app.baseUrl, data.job.jobId);
        for (const id of done.itemIds ?? []) app.generatedIds.add(id);
      }
      return { status: res.status, ok: res.ok };
    };

    if (a.op === "renderSample") {
      return post("/api/studio/jobs/render-sample", {
        templateId: a.templateId,
        title: `Sample ${a.templateId}`,
      });
    }
    if (a.op === "rerenderSource") {
      return post(`/api/studio/items/${app.sourceItemId}/rerender`, {
        templateId: "quote-cinema",
        variationId: "midnight-neon",
      });
    }
    if (a.op === "normalizeSource") {
      return post(`/api/studio/items/${app.sourceItemId}/normalize-audio`, {});
    }
    if (a.op === "renderMatrix") {
      const selections = Array.from({ length: a.count }, () => ({
        templateId: "wave-ribbon",
        variationId: "aurora",
      }));
      return post("/api/studio/jobs/render-matrix", {
        title: "Tear Matrix",
        selections,
      });
    }
    if (a.op === "selectCandidate") {
      return post(`/api/studio/candidates/${app.reviewId}/select`, {
        reviewHash: a.staleHash ? "stale-hash" : app.reviewHash,
        candidateId: "c1",
      });
    }
    return post(`/api/items/${app.sourceItemId}/approve`, {
      scheduledAt: "2026-12-30T10:00:00Z",
    });
  },
  observe(app) {
    const source = app.ledger.getPublishingItem(app.sourceItemId);
    const generatedStates = [...app.generatedIds].map(
      (id) => app.ledger.getPublishingItem(id)?.state ?? "missing",
    );
    const cStore = createCandidateReviewStore(app.candidateDbPath);
    const review = cStore.get(app.reviewId);
    cStore.close();
    return {
      sourceHash: source?.artifactHash ?? "missing",
      expectedSourceHash: app.sourceHash,
      sourceState: source?.state ?? "missing",
      generatedStates,
      candidateSelection: review?.selection ?? null,
      unexpected5xx: app.unexpected5xx,
    };
  },
});

export default test<Act, State, { studio: typeof studioHost }>({
  id: "studio-api",
  maxSteps: 10,
  concurrency: 2,
  hosts: { studio: studioHost },
  state: () => ({
    validSelected: false,
    badMatrixSawNon400: 0,
    staleSelectAccepted: 0,
  }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "renderSample", templateId: "editorial-kinetic" }, 2),
      choice<Act>({ op: "renderSample", templateId: "quote-cinema" }, 2),
      choice<Act>({ op: "renderSample", templateId: "wave-ribbon" }, 2),
      choice<Act>({ op: "rerenderSource" }, 2),
      choice<Act>({ op: "normalizeSource" }, 2),
      choice<Act>({ op: "renderMatrix", count: 2 }, 2),
      choice<Act>({ op: "renderMatrix", count: 5 }, 2),
      choice<Act>({ op: "selectCandidate", staleHash: true }, 2),
      choice<Act>({ op: "selectCandidate", staleHash: false }, 2),
      choice<Act>({ op: "approveSource" }, 1),
    ];
  },
  act(w, a) {
    w.hosts.studio.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as { status: number; ok: boolean } | null;
    if (!r) return;
    if (sent.action.op === "renderMatrix" && sent.action.count > 4) {
      if (r.status !== 400) w.state.badMatrixSawNon400++;
    }
    if (sent.action.op === "selectCandidate") {
      if (sent.action.staleHash && r.ok) {
        w.state.staleSelectAccepted++;
      }
      if (!sent.action.staleHash && r.ok) {
        w.state.validSelected = true;
      }
    }
  },
  check(w) {
    const s = w.snapshots.studio;

    assert(
      s.unexpected5xx === 0,
      "no-unexpected-5xx",
      `Saw ${s.unexpected5xx} HTTP 5xx responses`,
    );
    assert(
      s.sourceHash === s.expectedSourceHash,
      "source-artifact-hash-never-mutated",
      `Source hash mutated from ${s.expectedSourceHash} to ${s.sourceHash}`,
    );
    assert(
      s.generatedStates.every((st) => st === "queued"),
      "studio-renders-and-normalizations-never-auto-approve",
      `Unexpected generated item states: ${s.generatedStates.join(",")}`,
    );
    assert(
      w.state.badMatrixSawNon400 === 0,
      "matrix-exceeding-4-rejected",
      "Matrix request with >4 variations did not return 400",
    );
    assert(
      w.state.staleSelectAccepted === 0,
      "stale-candidate-hash-rejected",
      "Stale candidate review hash was accepted",
    );
    if (!w.state.validSelected) {
      assert(
        s.candidateSelection === null,
        "no-selection-without-valid-hash",
        `Unexpected candidate selection: ${s.candidateSelection}`,
      );
    }
  },
});
