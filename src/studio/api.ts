import type { Caption } from "@remotion/captions";
import type { Scene, SceneKind } from "../Explainer/catalog.mjs";
import type { BrandOverride } from "../templates/broadcast/shared";

export type PublishingItem = {
  id: string;
  artifactRelativePath: string;
  artifactHash: string;
  sourceVideoId: string | null;
  clipPackageId: number | null;
  treatmentId: string | null;
  treatmentVersion: string | null;
  title: string;
  caption: string;
  accountId: string;
  state: string;
  scheduledAt: string | null;
  approvedAt: string | null;
  approvedCaption: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  publishedAt: string | null;
  mediaId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  safeToRetry: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AttemptHistoryEntry = {
  attemptId: string;
  phase: string;
  outcome: string;
  errorCode?: string | null;
  containerId?: string | null;
  mediaId?: string | null;
  safeToRetry?: boolean;
  recoveredAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type MediaQaReport = {
  sha256: string;
  sizeBytes: number;
  durationSeconds: number;
  bitrateKbps: number | null;
  video: {
    codec: string | null;
    width: number;
    height: number;
    fps: number | null;
    isVertical9x16: boolean;
  } | null;
  audio: {
    codec: string | null;
    sampleRate: number | null;
    channels: number | null;
  } | null;
  loudness: {
    integratedLufs: number | null;
    lraLu: number | null;
    truePeakDbtp: number | null;
    status: string;
    label: string;
    targetLufs: number;
  };
  safeZone: {
    score: number;
    status: "pass" | "warn";
    regions: {
      top: { edgeDensity: number; status: "pass" | "warn" };
      right: { edgeDensity: number; status: "pass" | "warn" };
      bottom: { edgeDensity: number; status: "pass" | "warn" };
    };
  };
};

export type TemplateVariationInfo = {
  id: string;
  label: string;
  description: string;
  treatment: { id: string; version: string };
  compositionId: string;
  preset: string;
  theme: { bg: string; surface: string; accent: string; text: string };
};

export type TemplateInfo = {
  id: string;
  version: string;
  label: string;
  name: string;
  description: string;
  defaultVariationId: string;
  variations: TemplateVariationInfo[];
};

export type SceneBlockInfo = {
  id: SceneKind;
  version: number;
  purpose: string;
  minItems: number;
  maxItems: number;
};

export type StudioOverview = {
  queue: { total: number; byState: Record<string, number> };
  templates: { count: number; variationCount: number; sceneBlockCount: number };
  projects?: { total: number };
  brandKits?: { total: number };
  candidates: {
    available: boolean;
    total: number;
    awaitingSelection: number;
    explainers: number;
  };
  studioJobs: { total: number; running: number };
  offlineSafe: boolean;
};

export type StudioBrandKit = {
  brandKitId: string;
  name: string;
  palette: {
    bg: string;
    surface: string;
    accent: string;
    text: string;
    muted: string;
  };
  fontStyle: "sans" | "serif" | "mono";
  handle: string;
  showProgressBar: boolean;
  showVisualizer: boolean;
  defaultTemplateSelection: {
    templateId: string;
    templateVersion: string;
    variationId: string;
  };
  logoUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

export const brandKitToOverride = (
  kit: StudioBrandKit | null | undefined,
): BrandOverride | undefined => {
  if (!kit) return undefined;
  return {
    bg: kit.palette.bg,
    surface: kit.palette.surface,
    accent: kit.palette.accent,
    text: kit.palette.text,
    muted: kit.palette.muted,
    fontStyle: kit.fontStyle,
    handle: kit.handle || undefined,
    showProgressBar: kit.showProgressBar,
    showVisualizer: kit.showVisualizer,
    ...(kit.logoUrl ? { logoSrc: kit.logoUrl } : {}),
  };
};

export type PreflightCheck = {
  id: string;
  label: string;
  category: string;
  status: "ready" | "warn" | "missing" | "offline";
  summary: string;
  detail: string;
  actionCommand: string | null;
};

export type StudioPreflightReport = {
  checkedAt: string;
  offlineSafe: boolean;
  summary: {
    ready: number;
    warn: number;
    missing: number;
    offline: number;
    total: number;
  };
  checks: PreflightCheck[];
};

export type StudioProject = {
  projectId: string;
  title: string;
  subtitle: string;
  sourceKind: "upload" | "sample";
  originalFilename: string;
  durationSeconds: number;
  trimStartSeconds: number;
  trimEndSeconds: number;
  waveformPeaks: number[];
  captions: Caption[];
  templateSelection: {
    templateId: string;
    templateVersion: string;
    variationId: string;
  };
  brandKitId: string | null;
  audioUrl: string;
  coverUrl: string;
  createdAt: string;
  updatedAt: string;
};

export type CandidateEntry = {
  candidateId: string;
  rank: number;
  title: string;
  startSeconds: number;
  endSeconds: number;
  excerpt: string;
  blocked?: boolean;
  jev?: {
    overall?: number;
    hook?: number;
    clarity?: number;
    standalone?: number;
    rationale?: string;
  };
};

export type CandidateReview = {
  reviewId: string;
  source?: { videoId?: string; title?: string; sourceUrl?: string };
  state: string;
  step?: string;
  selection: string | null;
  reviewHash?: string;
  createdAt?: string;
  review?: { candidates: CandidateEntry[] };
};

export type ExplainerStoryboard = {
  reviewId: string;
  source?: { videoId?: string; title?: string; sourceUrl?: string } | null;
  selectedCandidate: CandidateEntry | null;
  revision: number;
  state: string;
  scriptHash: string | null;
  scriptApproved: boolean;
  audioApproved: boolean;
  lastError: string | null;
  script: {
    title: string;
    segments: { id: string; text: string; kind: string; sourceIds: string[] }[];
  } | null;
  plan: { scenes: Scene[] } | null;
  audio: {
    duration: number;
    sha256: string;
    wordCount: number;
    cueCount: number;
    words: { text: string; start: number; end: number }[];
    mouthCues: { start: number; end: number; value: string }[];
  } | null;
};

export type StudioJob = {
  jobId: string;
  kind:
    | "render-sample"
    | "rerender"
    | "render-matrix"
    | "normalize-audio"
    | "render-project"
    | "youtube-url";
  status: "running" | "completed" | "failed";
  stage: string;
  message: string;
  title: string;
  sourceItemId: string | null;
  selections: { templateId: string; templateVersion: string; variationId: string }[];
  createdAt: string;
  updatedAt: string;
  completedCount: number;
  totalCount: number;
  itemIds: string[];
  error: string | null;
};

export type DebugJobSummary = {
  jobId: string;
  videoId: string;
  status: string;
  title?: string | null;
  createdAt: string;
  updatedAt: string;
  renderKey?: string;
  artifactCount?: number;
  failures?: { stage: string; code: string }[];
};

const requestJson = async <T>(
  url: string,
  init?: { method?: string; body?: unknown },
): Promise<T> => {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers:
      init?.body !== undefined
        ? { "content-type": "application/json" }
        : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!response.ok) {
    throw new Error(
      typeof payload.error === "string"
        ? payload.error
        : `Request failed (${response.status})`,
    );
  }
  return payload as T;
};

export const studioApi = {
  getOverview: () => requestJson<StudioOverview>("/api/studio/overview"),
  getQueue: () => requestJson<{ items: PublishingItem[] }>("/api/items"),
  getItemHistory: (id: string) =>
    requestJson<{ attempts: AttemptHistoryEntry[] }>(
      `/api/items/${encodeURIComponent(id)}/history`,
    ),
  getItemQa: (id: string) =>
    requestJson<{ itemId: string; qa: MediaQaReport }>(
      `/api/studio/items/${encodeURIComponent(id)}/qa`,
    ),
  saveCaption: (id: string, caption: string) =>
    requestJson<{ item: PublishingItem }>(
      `/api/items/${encodeURIComponent(id)}/caption`,
      { method: "POST", body: { caption } },
    ),
  approveItem: (id: string, scheduledAt: string) =>
    requestJson<{ item: PublishingItem }>(
      `/api/items/${encodeURIComponent(id)}/approve`,
      { method: "POST", body: { scheduledAt } },
    ),
  rescheduleItem: (id: string, scheduledAt: string) =>
    requestJson<{ item: PublishingItem }>(
      `/api/items/${encodeURIComponent(id)}/reschedule`,
      { method: "POST", body: { scheduledAt } },
    ),
  getPreflight: () =>
    requestJson<StudioPreflightReport>("/api/studio/preflight"),
  rejectItem: (id: string, reason: string) =>
    requestJson<{ item: PublishingItem }>(
      `/api/items/${encodeURIComponent(id)}/reject`,
      { method: "POST", body: { reason } },
    ),
  retryItem: (id: string) =>
    requestJson<{ item: PublishingItem }>(
      `/api/items/${encodeURIComponent(id)}/retry`,
      { method: "POST", body: {} },
    ),
  rerenderItem: (
    id: string,
    body: {
      templateId: string;
      templateVersion?: string;
      variationId: string;
      title?: string;
      durationSeconds?: number;
    },
  ) =>
    requestJson<{ job: StudioJob }>(
      `/api/studio/items/${encodeURIComponent(id)}/rerender`,
      { method: "POST", body },
    ),
  normalizeAudio: (id: string) =>
    requestJson<{ job: StudioJob }>(
      `/api/studio/items/${encodeURIComponent(id)}/normalize-audio`,
      { method: "POST", body: {} },
    ),
  getTemplates: () =>
    requestJson<{
      templates: TemplateInfo[];
      sceneBlocks: SceneBlockInfo[];
      sampleAssets: {
        audioUrl: string;
        captionsUrl: string;
        coverUrl: string;
        explainerSampleUrl: string;
      };
    }>("/api/studio/templates"),
  getSampleCaptions: () =>
    requestJson<Caption[]>("/api/studio/sample-assets/captions.json"),
  getCandidates: () =>
    requestJson<{ available: boolean; reviews: CandidateReview[] }>(
      "/api/studio/candidates",
    ),
  selectCandidate: (
    reviewId: string,
    reviewHash: string,
    candidateId: string,
  ) =>
    requestJson<{ review: CandidateReview }>(
      `/api/studio/candidates/${encodeURIComponent(reviewId)}/select`,
      { method: "POST", body: { reviewHash, candidateId } },
    ),
  getExplainers: () =>
    requestJson<{ available: boolean; explainers: ExplainerStoryboard[] }>(
      "/api/studio/explainers",
    ),
  saveExplainerScenes: (
    reviewId: string,
    revision: number,
    plan: { scenes: Scene[] },
  ) =>
    requestJson<{ explainer: ExplainerStoryboard }>(
      `/api/studio/explainers/${encodeURIComponent(reviewId)}/scenes`,
      { method: "POST", body: { revision, plan } },
    ),
  approveExplainerScript: (reviewId: string, revision: number, hash: string) =>
    requestJson<{ explainer: ExplainerStoryboard }>(
      `/api/studio/explainers/${encodeURIComponent(reviewId)}/approve-script`,
      { method: "POST", body: { revision, hash } },
    ),
  getStudioJobs: () => requestJson<{ jobs: StudioJob[] }>("/api/studio/jobs"),
  renderSample: (body: {
    templateId: string;
    variationId: string;
    title: string;
    caption?: string;
    durationSeconds?: number;
    brandKitId?: string | null;
  }) =>
    requestJson<{ job: StudioJob }>("/api/studio/jobs/render-sample", {
      method: "POST",
      body,
    }),
  renderMatrix: (body: {
    title: string;
    selections: { templateId: string; variationId: string }[];
    durationSeconds?: number;
    brandKitId?: string | null;
  }) =>
    requestJson<{ job: StudioJob }>("/api/studio/jobs/render-matrix", {
      method: "POST",
      body,
    }),
  getBrandKits: () =>
    requestJson<{ brandKits: StudioBrandKit[] }>("/api/studio/brand-kits"),
  createBrandKit: (body: {
    name: string;
    palette: StudioBrandKit["palette"];
    fontStyle: StudioBrandKit["fontStyle"];
    handle?: string;
    showProgressBar?: boolean;
    showVisualizer?: boolean;
    defaultTemplateSelection?: {
      templateId: string;
      templateVersion?: string;
      variationId: string;
    };
  }) =>
    requestJson<{ brandKit: StudioBrandKit }>("/api/studio/brand-kits", {
      method: "POST",
      body,
    }),
  updateBrandKit: (
    brandKitId: string,
    body: {
      name?: string;
      palette?: Partial<StudioBrandKit["palette"]>;
      fontStyle?: StudioBrandKit["fontStyle"];
      handle?: string;
      showProgressBar?: boolean;
      showVisualizer?: boolean;
      defaultTemplateSelection?: {
        templateId: string;
        templateVersion?: string;
        variationId: string;
      };
    },
  ) =>
    requestJson<{ brandKit: StudioBrandKit }>(
      `/api/studio/brand-kits/${encodeURIComponent(brandKitId)}`,
      { method: "PUT", body },
    ),
  deleteBrandKit: (brandKitId: string) =>
    requestJson<{ deleted: boolean; brandKitId: string }>(
      `/api/studio/brand-kits/${encodeURIComponent(brandKitId)}`,
      { method: "DELETE" },
    ),
  uploadBrandKitLogo: (
    brandKitId: string,
    body: { filename: string; base64Data: string },
  ) =>
    requestJson<{ brandKit: StudioBrandKit }>(
      `/api/studio/brand-kits/${encodeURIComponent(brandKitId)}/logo`,
      { method: "POST", body },
    ),
  launchYouTubeUrl: (body: {
    url: string;
    mode: "direct-render" | "candidate-review";
    selector: "transcript-llm" | "youtube-heatmap";
    templateId: string;
    variationId: string;
  }) =>
    requestJson<{ job: StudioJob; source: { videoId: string; sourceUrl: string } }>(
      "/api/studio/jobs/youtube-url",
      { method: "POST", body },
    ),
  getProjects: () =>
    requestJson<{ projects: StudioProject[] }>("/api/studio/projects"),
  createSampleProject: (body?: { title?: string; subtitle?: string }) =>
    requestJson<{ project: StudioProject }>("/api/studio/projects/from-sample", {
      method: "POST",
      body: body ?? {},
    }),
  uploadProjectMedia: (body: {
    filename: string;
    base64Data: string;
    title: string;
    subtitle?: string;
    transcript?: string;
  }) =>
    requestJson<{ project: StudioProject }>("/api/studio/projects/upload", {
      method: "POST",
      body,
    }),
  renderProject: (
    projectId: string,
    body: {
      templateId: string;
      variationId: string;
      title?: string;
      brandKitId?: string | null;
    },
  ) =>
    requestJson<{ job: StudioJob }>(
      `/api/studio/projects/${encodeURIComponent(projectId)}/render`,
      { method: "POST", body },
    ),
  updateProject: (
    projectId: string,
    patch: {
      title?: string;
      subtitle?: string;
      trimStartSeconds?: number;
      trimEndSeconds?: number;
      captions?: Caption[];
      templateSelection?: {
        templateId: string;
        templateVersion?: string;
        variationId: string;
      };
      brandKitId?: string | null;
    },
  ) =>
    requestJson<{ project: StudioProject }>(
      `/api/studio/projects/${encodeURIComponent(projectId)}`,
      { method: "PATCH", body: patch },
    ),
  getDebugJobs: async (): Promise<DebugJobSummary[]> => {
    try {
      const data = await requestJson<{ jobs?: DebugJobSummary[] }>(
        "/api/debug/jobs?limit=25",
      );
      return Array.isArray(data.jobs) ? data.jobs : [];
    } catch {
      return [];
    }
  },
  captureFixture: (jobId: string) =>
    requestJson<{ captured: boolean; jobId: string; eventCount: number }>(
      `/api/studio/jobs/${encodeURIComponent(jobId)}/capture-fixture`,
      { method: "POST", body: {} },
    ),
};
