import type { Caption } from "@remotion/captions";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  studioApi,
  type CandidateReview,
  type DebugJobSummary,
  type ExplainerStoryboard,
  type PublishingItem,
  type SceneBlockInfo,
  type StudioBrandKit,
  type StudioJob,
  type StudioOverview,
  type StudioPreflightReport,
  type StudioProject,
  type TemplateInfo,
} from "./api";
import { BrandKitsView } from "./components/BrandKitsView";
import { CandidatesView } from "./components/CandidatesView";
import { CompareView } from "./components/CompareView";
import { CreateView } from "./components/CreateView";
import { EditorView } from "./components/EditorView";
import { ExplainerView } from "./components/ExplainerView";
import { JobsView } from "./components/JobsView";
import { PlaygroundView } from "./components/PlaygroundView";
import { SchedulePreflightView } from "./components/SchedulePreflightView";
import { TheaterView } from "./components/TheaterView";

type TabId =
  | "create"
  | "editor"
  | "theater"
  | "calendar"
  | "playground"
  | "brand-kits"
  | "compare"
  | "candidates"
  | "explainer"
  | "jobs";

type ToastEntry = { id: number; message: string; kind: "success" | "error" };

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>("theater");
  const [overview, setOverview] = useState<StudioOverview | null>(null);
  const [items, setItems] = useState<PublishingItem[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [sceneBlocks, setSceneBlocks] = useState<SceneBlockInfo[]>([]);
  const [sampleCaptions, setSampleCaptions] = useState<Caption[]>([]);
  const [candidatesAvailable, setCandidatesAvailable] = useState(false);
  const [candidates, setCandidates] = useState<CandidateReview[]>([]);
  const [explainersAvailable, setExplainersAvailable] = useState(false);
  const [explainers, setExplainers] = useState<ExplainerStoryboard[]>([]);
  const [studioJobs, setStudioJobs] = useState<StudioJob[]>([]);
  const [debugJobs, setDebugJobs] = useState<DebugJobSummary[]>([]);
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [brandKits, setBrandKits] = useState<StudioBrandKit[]>([]);
  const [preflight, setPreflight] = useState<StudioPreflightReport | null>(
    null,
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null,
  );
  const [activePlaygroundProject, setActivePlaygroundProject] =
    useState<StudioProject | null>(null);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const toastSeqRef = useRef(0);

  const pushToast = useCallback(
    (message: string, kind: "success" | "error" = "success") => {
      toastSeqRef.current += 1;
      const id = toastSeqRef.current;
      setToasts((prev) => [...prev.slice(-3), { id, message, kind }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    [],
  );

  const refreshAll = useCallback(async () => {
    const [
      overviewRes,
      queueRes,
      templatesRes,
      captionsRes,
      candRes,
      expRes,
      jobsRes,
      dbgRes,
      projRes,
      kitsRes,
    ] = await Promise.all([
      studioApi.getOverview().catch(() => null),
      studioApi.getQueue().catch(() => ({ items: [] })),
      studioApi.getTemplates().catch(() => null),
      studioApi.getSampleCaptions().catch(() => []),
      studioApi.getCandidates().catch(() => ({ available: false, reviews: [] })),
      studioApi
        .getExplainers()
        .catch(() => ({ available: false, explainers: [] })),
      studioApi.getStudioJobs().catch(() => ({ jobs: [] })),
      studioApi.getDebugJobs().catch(() => []),
      studioApi.getProjects().catch(() => ({ projects: [] })),
      studioApi.getBrandKits().catch(() => ({ brandKits: [] })),
    ]);

    if (overviewRes) setOverview(overviewRes);
    setItems(queueRes.items);
    if (queueRes.items.length > 0) {
      setSelectedItemId((prev) =>
        prev && queueRes.items.some((i) => i.id === prev)
          ? prev
          : queueRes.items[0].id,
      );
    }
    if (templatesRes) {
      setTemplates(templatesRes.templates);
      setSceneBlocks(templatesRes.sceneBlocks);
    }
    setSampleCaptions(captionsRes);
    setCandidatesAvailable(candRes.available);
    setCandidates(candRes.reviews);
    setExplainersAvailable(expRes.available);
    setExplainers(expRes.explainers);
    setStudioJobs(jobsRes.jobs);
    setDebugJobs(dbgRes);
    setProjects(projRes.projects);
    setBrandKits(kitsRes.brandKits);
    if (projRes.projects.length > 0) {
      setSelectedProjectId((prev) =>
        prev && projRes.projects.some((p) => p.projectId === prev)
          ? prev
          : projRes.projects[0].projectId,
      );
    }
  }, []);

  const refreshPreflight = useCallback(async () => {
    const report = await studioApi.getPreflight().catch(() => null);
    if (report) setPreflight(report);
  }, []);

  useEffect(() => {
    void refreshAll();
    void refreshPreflight();
  }, [refreshAll, refreshPreflight]);

  // Subscribe to live Server-Sent Events for render job & queue updates
  useEffect(() => {
    const source = new EventSource("/api/studio/events");
    source.addEventListener("connected", () => setSseConnected(true));
    source.addEventListener("job.updated", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as {
          job?: StudioJob;
        };
        if (!parsed.job) return;
        const incoming = parsed.job;
        setStudioJobs((prev) => {
          const rest = prev.filter((j) => j.jobId !== incoming.jobId);
          return [incoming, ...rest].slice(0, 40);
        });
        if (incoming.status === "completed") {
          void refreshAll();
          pushToast(incoming.message, "success");
        } else if (incoming.status === "failed") {
          pushToast(incoming.message, "error");
        }
      } catch {
        /* ignore malformed SSE */
      }
    });
    source.addEventListener("queue.updated", () => {
      void refreshAll();
    });
    source.addEventListener("projects.updated", () => {
      void refreshAll();
    });
    source.addEventListener("brand-kits.updated", () => {
      void refreshAll();
    });
    source.onerror = () => setSseConnected(false);
    return () => source.close();
  }, [refreshAll, pushToast]);

  const runningJobs = studioJobs.filter((j) => j.status === "running").length;

  const navItems: { id: TabId; label: string; badge?: string | number }[] = [
    { id: "create", label: "Create Studio", badge: projects.length },
    { id: "editor", label: "Waveform & Captions" },
    { id: "theater", label: "Reels Theater", badge: items.length },
    {
      id: "calendar",
      label: "Calendar & Preflight",
      badge: preflight
        ? `${preflight.summary.ready}/${preflight.summary.total}`
        : undefined,
    },
    {
      id: "playground",
      label: "Template Playground",
      badge: overview?.templates.variationCount ?? 8,
    },
    {
      id: "brand-kits",
      label: "Brand Kits",
      badge: brandKits.length,
    },
    { id: "compare", label: "A/B Compare Lab" },
    {
      id: "candidates",
      label: "Candidate Workbench",
      badge: candidates.length,
    },
    {
      id: "explainer",
      label: "Explainer Director",
      badge: explainers.length,
    },
    {
      id: "jobs",
      label: "Jobs & Telemetry",
      badge: runningJobs > 0 ? `${runningJobs} live` : debugJobs.length,
    },
  ];

  return (
    <div className="studio-shell">
      <header className="studio-topbar">
        <div className="brand-group">
          <div className="brand-mark">CS</div>
          <div>
            <span className="brand-title">Clipper Studio</span>
            <span className="brand-sub">LOCAL BROADCAST DESK</span>
          </div>
        </div>
        <div className="topbar-metrics">
          <div className="metric-chip">
            <span>Queued</span>
            <strong>{overview?.queue.byState.queued ?? 0}</strong>
          </div>
          <div className="metric-chip">
            <span>Approved</span>
            <strong>{overview?.queue.byState.approved ?? 0}</strong>
          </div>
          <div className="metric-chip">
            <span>Published</span>
            <strong>{overview?.queue.byState.published ?? 0}</strong>
          </div>
          <div className="sse-pill" data-testid="sse-status-pill">
            <span className="sse-dot" />
            <span>{sseConnected ? "LIVE SSE" : "CONNECTING"}</span>
          </div>
        </div>
      </header>

      <aside className="studio-sidebar">
        <div>
          <div className="nav-section-label">Production Desk</div>
          <nav className="nav-list">
            {navItems.map((entry) => (
              <button
                key={entry.id}
                type="button"
                data-testid={`nav-${entry.id}`}
                className={`nav-btn ${tab === entry.id ? "active" : ""}`}
                onClick={() => setTab(entry.id)}
              >
                <span>{entry.label}</span>
                {entry.badge !== undefined && (
                  <span className="nav-badge">{entry.badge}</span>
                )}
              </button>
            ))}
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="nav-section-label" style={{ paddingBottom: 2 }}>
            Connected Surfaces
          </div>
          <a className="sidebar-link" href="/">
            <span>Legacy Queue Desk</span>
            <span>↗</span>
          </a>
          <a className="sidebar-link" href="/debug/jobs">
            <span>Full Job Debug Table</span>
            <span>↗</span>
          </a>
          <div
            style={{
              padding: "6px 10px",
              fontFamily: "var(--font-mono)",
              fontSize: 10.5,
              color: "var(--text-muted)",
              lineHeight: 1.5,
            }}
          >
            KEYS: <code>G</code> SAFE-ZONE · <code>J/K</code> CYCLE
            <br />
            100% LOCAL · ZERO CLOUD LOCK-IN
          </div>
        </div>
      </aside>

      <main className="studio-main">
        {tab === "create" && (
          <CreateView
            templates={templates}
            projects={projects}
            offlineSafe={Boolean(overview?.offlineSafe)}
            onRefresh={refreshAll}
            onJobStarted={() => setTab("jobs")}
            onOpenProjectInEditor={(proj) => {
              setSelectedProjectId(proj.projectId);
              setTab("editor");
            }}
            onOpenProjectInPlayground={(proj) => {
              setActivePlaygroundProject(proj);
              setTab("playground");
            }}
            onToast={pushToast}
          />
        )}
        {tab === "editor" && (
          <EditorView
            projects={projects}
            templates={templates}
            brandKits={brandKits}
            selectedProjectId={selectedProjectId}
            onSelectProjectId={setSelectedProjectId}
            onRefresh={refreshAll}
            onJobStarted={() => setTab("jobs")}
            onToast={pushToast}
          />
        )}
        {tab === "theater" && (
          <TheaterView
            items={items}
            templates={templates}
            selectedId={selectedItemId}
            onSelectId={setSelectedItemId}
            showSafeZone={showSafeZone}
            onToggleSafeZone={() => setShowSafeZone((v) => !v)}
            onRefresh={refreshAll}
            onToast={pushToast}
          />
        )}
        {tab === "calendar" && (
          <SchedulePreflightView
            items={items}
            preflight={preflight}
            onRefresh={refreshAll}
            onRefreshPreflight={refreshPreflight}
            onOpenItem={(itemId) => {
              setSelectedItemId(itemId);
              setTab("theater");
            }}
            onToast={pushToast}
          />
        )}
        {tab === "playground" && (
          <PlaygroundView
            templates={templates}
            brandKits={brandKits}
            sampleCaptions={
              activePlaygroundProject?.captions ?? sampleCaptions
            }
            initialTitle={activePlaygroundProject?.title}
            initialSubtitle={activePlaygroundProject?.subtitle}
            audioUrl={activePlaygroundProject?.audioUrl}
            coverUrl={activePlaygroundProject?.coverUrl}
            onToast={pushToast}
            onJobStarted={() => setTab("jobs")}
          />
        )}
        {tab === "brand-kits" && (
          <BrandKitsView
            brandKits={brandKits}
            templates={templates}
            sampleCaptions={sampleCaptions}
            onRefresh={refreshAll}
            onJobStarted={() => setTab("jobs")}
            onToast={pushToast}
          />
        )}
        {tab === "compare" && (
          <CompareView
            items={items}
            showSafeZone={showSafeZone}
            onToggleSafeZone={() => setShowSafeZone((v) => !v)}
            onRefresh={refreshAll}
            onToast={pushToast}
          />
        )}
        {tab === "candidates" && (
          <CandidatesView
            reviews={candidates}
            available={candidatesAvailable}
            onRefresh={refreshAll}
            onToast={pushToast}
          />
        )}
        {tab === "explainer" && (
          <ExplainerView
            explainers={explainers}
            sceneBlocks={sceneBlocks}
            available={explainersAvailable}
            onRefresh={refreshAll}
            onToast={pushToast}
          />
        )}
        {tab === "jobs" && (
          <JobsView
            studioJobs={studioJobs}
            debugJobs={debugJobs}
            onOpenItem={(itemId) => {
              setSelectedItemId(itemId);
              setTab("theater");
            }}
            onRefresh={refreshAll}
            onToast={pushToast}
          />
        )}
      </main>

      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.kind}`}>
              {t.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
