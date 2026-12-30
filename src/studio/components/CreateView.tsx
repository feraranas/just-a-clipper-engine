import React, { useMemo, useRef, useState } from "react";
import {
  studioApi,
  type StudioProject,
  type TemplateInfo,
} from "../api";

type Props = {
  templates: TemplateInfo[];
  projects: StudioProject[];
  offlineSafe: boolean;
  onRefresh: () => Promise<void>;
  onJobStarted: () => void;
  onOpenProjectInEditor: (project: StudioProject) => void;
  onOpenProjectInPlayground: (project: StudioProject) => void;
  onToast: (message: string, kind?: "success" | "error") => void;
};

const extractYouTubeIdPreview = (raw: string): string | null => {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.toLowerCase();
    if (host === "youtu.be") {
      const id = u.pathname.replace(/^\//, "").split("/")[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (
      ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host)
    ) {
      if (u.pathname === "/watch") {
        const v = u.searchParams.get("v") ?? "";
        return /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;
      }
      const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})$/);
      return m ? m[1] : null;
    }
    return null;
  } catch {
    return null;
  }
};

const fileToBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result ?? "");
      const comma = raw.indexOf(",");
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error("Failed to read selected file"));
    reader.readAsDataURL(file);
  });

export const CreateView: React.FC<Props> = ({
  templates,
  projects,
  offlineSafe,
  onRefresh,
  onJobStarted,
  onOpenProjectInEditor,
  onOpenProjectInPlayground,
  onToast,
}) => {
  // YouTube Intake State
  const [ytUrl, setYtUrl] = useState("");
  const [ytMode, setYtMode] = useState<"direct-render" | "candidate-review">(
    "direct-render",
  );
  const [ytSelector, setYtSelector] = useState<
    "transcript-llm" | "youtube-heatmap"
  >("transcript-llm");
  const [ytTemplate, setYtTemplate] = useState("editorial-kinetic");
  const [ytVariation, setYtVariation] = useState("obsidian-gold");
  const [ytBusy, setYtBusy] = useState(false);

  // Local Drop-In State
  const [dropActive, setDropActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadSubtitle, setUploadSubtitle] = useState("LOCAL PODCAST CLIP");
  const [uploadTranscript, setUploadTranscript] = useState("");
  const [uploadBusy, setUploadBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Per-project render template overrides
  const [projectTemplates, setProjectTemplates] = useState<
    Record<string, { templateId: string; variationId: string }>
  >({});
  const [renderingId, setRenderingId] = useState<string | null>(null);

  const detectedVideoId = useMemo(
    () => extractYouTubeIdPreview(ytUrl),
    [ytUrl],
  );
  const selectedYtTemplateObj = templates.find((t) => t.id === ytTemplate);

  const handleLaunchYouTube = async () => {
    if (!ytUrl.trim()) return;
    setYtBusy(true);
    try {
      const res = await studioApi.launchYouTubeUrl({
        url: ytUrl.trim(),
        mode: ytMode,
        selector: ytSelector,
        templateId: ytTemplate,
        variationId: ytVariation,
      });
      onToast(
        `Launched YouTube ${ytMode} for ${res.source.videoId} — streaming progress in Jobs.`,
        "success",
      );
      onJobStarted();
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "YouTube launch failed",
        "error",
      );
    } finally {
      setYtBusy(false);
    }
  };

  const handleFileChosen = (file: File | null) => {
    if (!file) return;
    setSelectedFile(file);
    if (!uploadTitle.trim()) {
      setUploadTitle(file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "));
    }
  };

  const handleUploadLocal = async () => {
    if (!selectedFile) return;
    setUploadBusy(true);
    try {
      const base64Data = await fileToBase64(selectedFile);
      const res = await studioApi.uploadProjectMedia({
        filename: selectedFile.name,
        base64Data,
        title: uploadTitle.trim() || selectedFile.name,
        subtitle: uploadSubtitle.trim() || "LOCAL MEDIA",
        transcript: uploadTranscript.trim() || undefined,
      });
      setSelectedFile(null);
      setUploadTitle("");
      setUploadTranscript("");
      await onRefresh();
      onToast(
        `Ingested "${res.project.title}" (${res.project.durationSeconds}s, ${res.project.waveformPeaks.length}-pt waveform).`,
        "success",
      );
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Local upload failed",
        "error",
      );
    } finally {
      setUploadBusy(false);
    }
  };

  const handleCreateSampleProject = async () => {
    setUploadBusy(true);
    try {
      const res = await studioApi.createSampleProject({
        title: `Studio Clip · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
      });
      await onRefresh();
      onToast(
        `Created offline project "${res.project.title}" with real 120-pt RMS waveform.`,
        "success",
      );
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Sample creation failed",
        "error",
      );
    } finally {
      setUploadBusy(false);
    }
  };

  const handleRenderProject = async (project: StudioProject) => {
    const choice = projectTemplates[project.projectId] ?? {
      templateId: project.templateSelection.templateId,
      variationId: project.templateSelection.variationId,
    };
    setRenderingId(project.projectId);
    try {
      await studioApi.renderProject(project.projectId, {
        templateId: choice.templateId,
        variationId: choice.variationId,
        title: project.title,
      });
      onToast(
        `Rendering "${project.title}" in ${choice.templateId}/${choice.variationId}…`,
        "success",
      );
      onJobStarted();
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Project render failed",
        "error",
      );
    } finally {
      setRenderingId(null);
    }
  };

  return (
    <div>
      <div className="view-header">
        <div>
          <h1 className="view-title">Create Studio · Zero-Terminal Intake</h1>
          <p className="view-subtitle">
            Start a new clip from any public YouTube URL or drop a local audio/video recording for instant offline waveform extraction and Remotion rendering.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-cyan btn-sm"
          data-testid="create-sample-project-btn"
          disabled={uploadBusy}
          onClick={() => void handleCreateSampleProject()}
        >
          + Load Built-In Podcast Sample
        </button>
      </div>

      {/* Two Intake Decks */}
      <div className="compare-grid" style={{ marginBottom: 20 }}>
        {/* Deck A: YouTube URL Pipeline */}
        <section className="panel" data-testid="youtube-intake-deck">
          <div className="panel-title">
            <span>YouTube URL Pipeline</span>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {detectedVideoId && (
                <span
                  className="status-pill status-optimal"
                  data-testid="detected-youtube-id"
                >
                  ID: {detectedVideoId}
                </span>
              )}
              {offlineSafe ? (
                <span className="status-pill status-warn">OFFLINE LOCK</span>
              ) : !detectedVideoId ? (
                <span className="status-pill status-queued">READY</span>
              ) : null}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <div className="field-label">
                <span>Public YouTube Video URL</span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>
                  watch / youtu.be / shorts / live
                </span>
              </div>
              <input
                className="input"
                data-testid="youtube-url-input"
                placeholder="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
                value={ytUrl}
                onChange={(e) => setYtUrl(e.target.value)}
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div>
                <div className="field-label">
                  <span>Workflow Mode</span>
                </div>
                <select
                  className="select"
                  data-testid="youtube-mode-select"
                  value={ytMode}
                  onChange={(e) =>
                    setYtMode(
                      e.target.value as "direct-render" | "candidate-review",
                    )
                  }
                >
                  <option value="direct-render">
                    Direct Render → Approval Queue
                  </option>
                  <option value="candidate-review">
                    Candidate Review + Jev Ranking
                  </option>
                </select>
              </div>
              <div>
                <div className="field-label">
                  <span>Clip Selector</span>
                </div>
                <select
                  className="select"
                  value={ytSelector}
                  onChange={(e) =>
                    setYtSelector(
                      e.target.value as "transcript-llm" | "youtube-heatmap",
                    )
                  }
                >
                  <option value="transcript-llm">
                    Transcript LLM (default)
                  </option>
                  <option value="youtube-heatmap">
                    YouTube Most Replayed Heatmap
                  </option>
                </select>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div>
                <div className="field-label">
                  <span>Broadcast Template</span>
                </div>
                <select
                  className="select"
                  value={ytTemplate}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setYtTemplate(nextId);
                    const found = templates.find((t) => t.id === nextId);
                    if (found) setYtVariation(found.defaultVariationId);
                  }}
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="field-label">
                  <span>Visual Variation</span>
                </div>
                <select
                  className="select"
                  value={ytVariation}
                  onChange={(e) => setYtVariation(e.target.value)}
                >
                  {(selectedYtTemplateObj?.variations ?? []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              data-testid="launch-youtube-btn"
              disabled={ytBusy || !detectedVideoId}
              onClick={() => void handleLaunchYouTube()}
            >
              {ytBusy
                ? "Launching YouTube Pipeline…"
                : ytMode === "candidate-review"
                  ? "Prepare Jev-Ranked Candidates"
                  : "Extract & Render into Approval Queue"}
            </button>

            {offlineSafe && (
              <div
                style={{
                  fontSize: 12,
                  color: "var(--text-muted)",
                  fontFamily: "var(--font-mono)",
                }}
              >
                AUDIOGRAM_VERIFY_OFFLINE=1 is active — YouTube network fetches are mechanically blocked; use Local Media Drop-In on the right.
              </div>
            )}
          </div>
        </section>

        {/* Deck B: Local Audio / Video Drop-In (100% Offline) */}
        <section className="panel" data-testid="local-upload-deck">
          <div className="panel-title">
            <span>Local Audio / Video Drop-In</span>
            <span className="status-pill status-optimal">100% OFFLINE</span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDropActive(true);
              }}
              onDragLeave={() => setDropActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDropActive(false);
                handleFileChosen(e.dataTransfer.files?.[0] ?? null);
              }}
              onClick={() => fileInputRef.current?.click()}
              style={{
                border: `1.5px dashed ${dropActive || selectedFile ? "var(--accent-cyan)" : "var(--border-strong)"}`,
                borderRadius: 12,
                padding: "16px 14px",
                textAlign: "center",
                cursor: "pointer",
                background: dropActive
                  ? "rgba(56, 189, 248, 0.08)"
                  : "var(--bg-input)",
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".wav,.mp3,.m4a,.aac,.ogg,.flac,.mp4,.mov,.webm"
                style={{ display: "none" }}
                onChange={(e) => handleFileChosen(e.target.files?.[0] ?? null)}
              />
              {selectedFile ? (
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5, color: "var(--accent-cyan)" }}>
                    {selectedFile.name}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 3 }}>
                    {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB · Click to change file
                  </div>
                </div>
              ) : (
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                    Drop .wav, .mp3, .m4a, .mp4, or .mov here
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 3 }}>
                    FFmpeg extracts audio + 120-pt RMS waveform locally (up to 50 MB)
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 10 }}>
              <div>
                <div className="field-label">
                  <span>Clip Title</span>
                </div>
                <input
                  className="input"
                  placeholder="Episode highlight title…"
                  value={uploadTitle}
                  onChange={(e) => setUploadTitle(e.target.value)}
                />
              </div>
              <div>
                <div className="field-label">
                  <span>Eyebrow Badge</span>
                </div>
                <input
                  className="input"
                  value={uploadSubtitle}
                  onChange={(e) => setUploadSubtitle(e.target.value)}
                />
              </div>
            </div>

            <div>
              <div className="field-label">
                <span>Transcript Text, SRT, or Captions JSON (Optional)</span>
              </div>
              <textarea
                className="textarea"
                style={{ minHeight: 58 }}
                placeholder="Paste spoken transcript text or SRT cues to auto-time captions across your audio…"
                value={uploadTranscript}
                onChange={(e) => setUploadTranscript(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="btn btn-primary"
              disabled={uploadBusy || !selectedFile}
              onClick={() => void handleUploadLocal()}
            >
              {uploadBusy
                ? "Analyzing Audio & Waveform…"
                : "Ingest Local File into Studio Project"}
            </button>
          </div>
        </section>
      </div>

      {/* Local Studio Projects Shelf */}
      <section className="panel" data-testid="studio-projects-shelf">
        <div className="panel-title">
          <span>Local Studio Projects</span>
          <span>{projects.length} project(s)</span>
        </div>

        {projects.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
            No local projects yet. Drop an audio/video file above or click{" "}
            <strong>+ Load Built-In Podcast Sample</strong>.
          </div>
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))",
              gap: 14,
            }}
          >
            {projects.map((proj) => {
              const choice = projectTemplates[proj.projectId] ?? {
                templateId: proj.templateSelection.templateId,
                variationId: proj.templateSelection.variationId,
              };
              const tmplObj = templates.find((t) => t.id === choice.templateId);
              const peaks = proj.waveformPeaks.length
                ? proj.waveformPeaks
                : Array.from({ length: 48 }, () => 0.25);

              return (
                <div
                  key={proj.projectId}
                  data-testid={`studio-project-card-${proj.projectId}`}
                  style={{
                    padding: 14,
                    borderRadius: 13,
                    background: "var(--bg-card)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>{proj.title}</div>
                      <div
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: 11,
                          color: "var(--text-muted)",
                          marginTop: 2,
                        }}
                      >
                        {proj.originalFilename} · {proj.durationSeconds}s ·{" "}
                        {proj.captions.length} caption cues
                      </div>
                    </div>
                    <span className="status-pill status-approved">
                      {proj.sourceKind}
                    </span>
                  </div>

                  {/* Mini 120-point real RMS Waveform Silhouette */}
                  <div
                    style={{
                      height: 44,
                      borderRadius: 9,
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      padding: "6px 8px",
                      display: "flex",
                      alignItems: "center",
                      gap: 1.5,
                    }}
                  >
                    {peaks.filter((_, i) => i % 2 === 0).map((amp, i) => (
                      <div
                        key={i}
                        style={{
                          flex: 1,
                          height: `${Math.max(14, Math.round(amp * 100))}%`,
                          borderRadius: 99,
                          background: "linear-gradient(180deg, var(--accent-amber), #fb923c)",
                          opacity: 0.85,
                        }}
                      />
                    ))}
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <select
                      className="select"
                      style={{ padding: "6px 8px", fontSize: 12 }}
                      value={choice.templateId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        const t = templates.find((item) => item.id === nextId);
                        setProjectTemplates((prev) => ({
                          ...prev,
                          [proj.projectId]: {
                            templateId: nextId,
                            variationId: t?.defaultVariationId ?? "default",
                          },
                        }));
                      }}
                    >
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    <select
                      className="select"
                      style={{ padding: "6px 8px", fontSize: 12 }}
                      value={choice.variationId}
                      onChange={(e) =>
                        setProjectTemplates((prev) => ({
                          ...prev,
                          [proj.projectId]: {
                            templateId: choice.templateId,
                            variationId: e.target.value,
                          },
                        }))
                      }
                    >
                      {(tmplObj?.variations ?? []).map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-cyan btn-sm"
                      data-testid={`edit-project-btn-${proj.projectId}`}
                      style={{ flex: 1 }}
                      onClick={() => onOpenProjectInEditor(proj)}
                    >
                      Trim &amp; Captions
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onOpenProjectInPlayground(proj)}
                    >
                      Playground
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={renderingId === proj.projectId}
                      onClick={() => void handleRenderProject(proj)}
                    >
                      {renderingId === proj.projectId
                        ? "Launching…"
                        : "Render"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
