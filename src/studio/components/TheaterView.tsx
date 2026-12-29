import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  studioApi,
  type AttemptHistoryEntry,
  type MediaQaReport,
  type PublishingItem,
  type TemplateInfo,
} from "../api";

type Props = {
  items: PublishingItem[];
  templates: TemplateInfo[];
  selectedId: string | null;
  onSelectId: (id: string) => void;
  showSafeZone: boolean;
  onToggleSafeZone: () => void;
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: "success" | "error") => void;
};

const defaultScheduleIso = () => {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  tomorrow.setSeconds(0, 0);
  return tomorrow.toISOString().slice(0, 16);
};

const lufsToPercent = (lufs: number | null): number => {
  if (lufs === null || !Number.isFinite(lufs)) return 50;
  // Map -32 LUFS -> 0%, 0 LUFS -> 100% (-14 LUFS lands at 56.25%)
  return Math.max(2, Math.min(98, ((lufs + 32) / 32) * 100));
};

export const TheaterView: React.FC<Props> = ({
  items,
  templates,
  selectedId,
  onSelectId,
  showSafeZone,
  onToggleSafeZone,
  onRefresh,
  onToast,
}) => {
  const [filter, setFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [qa, setQa] = useState<MediaQaReport | null>(null);
  const [qaLoading, setQaLoading] = useState(false);
  const [history, setHistory] = useState<AttemptHistoryEntry[]>([]);
  const [captionDraft, setCaptionDraft] = useState("");
  const [scheduleInput, setScheduleInput] = useState(defaultScheduleIso);
  const [rejectReason, setRejectReason] = useState("");
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [showRerender, setShowRerender] = useState(false);
  const [rerenderTemplate, setRerenderTemplate] = useState("editorial-kinetic");
  const [rerenderVariation, setRerenderVariation] = useState("obsidian-gold");
  const [busy, setBusy] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== "all" && item.state !== filter) return false;
      if (
        q &&
        !item.title.toLowerCase().includes(q) &&
        !(item.treatmentId ?? "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [items, filter, search]);

  const activeItem = useMemo(
    () =>
      items.find((i) => i.id === selectedId) ?? filteredItems[0] ?? items[0] ?? null,
    [items, filteredItems, selectedId],
  );

  const activeItemId = activeItem?.id ?? null;
  const activeItemHash = activeItem?.artifactHash ?? null;
  const activeItemCaption = activeItem?.caption ?? "";

  useEffect(() => {
    if (!activeItemId) return;
    setCaptionDraft(activeItemCaption);
    setShowRejectBox(false);
    setRejectReason("");
    setQa(null);
    setQaLoading(true);
    let cancelled = false;
    Promise.all([
      studioApi.getItemQa(activeItemId).catch(() => null),
      studioApi.getItemHistory(activeItemId).catch(() => ({ attempts: [] })),
    ]).then(([qaRes, histRes]) => {
      if (cancelled) return;
      setQa(qaRes?.qa ?? null);
      setHistory(histRes?.attempts ?? []);
      setQaLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [activeItemId, activeItemHash, activeItemCaption]);

  // Keyboard shortcuts: J/K to navigate items, G to toggle Safe-Zone HUD
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
      ) {
        return;
      }
      if (event.key.toLowerCase() === "g") {
        onToggleSafeZone();
      } else if (
        (event.key.toLowerCase() === "j" || event.key.toLowerCase() === "k") &&
        filteredItems.length > 1 &&
        activeItem
      ) {
        const idx = filteredItems.findIndex((i) => i.id === activeItem.id);
        if (idx >= 0) {
          const next =
            event.key.toLowerCase() === "j"
              ? (idx + 1) % filteredItems.length
              : (idx - 1 + filteredItems.length) % filteredItems.length;
          onSelectId(filteredItems[next].id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredItems, activeItem, onSelectId, onToggleSafeZone]);

  const activeTemplateObj = templates.find((t) => t.id === rerenderTemplate);

  const handleSaveCaption = async () => {
    if (!activeItem) return;
    setBusy(true);
    try {
      await studioApi.saveCaption(activeItem.id, captionDraft);
      await onRefresh();
      onToast("Caption saved. Explicit approval required before publishing.", "success");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Caption save failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!activeItem) return;
    setBusy(true);
    try {
      const iso = new Date(scheduleInput).toISOString();
      await studioApi.approveItem(activeItem.id, iso);
      await onRefresh();
      onToast("Reel approved and scheduled in local ledger.", "success");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Approve failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!activeItem || !rejectReason.trim()) return;
    setBusy(true);
    try {
      await studioApi.rejectItem(activeItem.id, rejectReason.trim());
      await onRefresh();
      setShowRejectBox(false);
      onToast("Reel rejected and logged.", "success");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Reject failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async () => {
    if (!activeItem) return;
    setBusy(true);
    try {
      await studioApi.retryItem(activeItem.id);
      await onRefresh();
      onToast("Failed item returned to queued for fresh review.", "success");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Retry failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleRerender = async () => {
    if (!activeItem) return;
    setBusy(true);
    try {
      await studioApi.rerenderItem(activeItem.id, {
        templateId: rerenderTemplate,
        variationId: rerenderVariation,
        durationSeconds: 3,
      });
      setShowRerender(false);
      onToast(
        `Rendering ${rerenderTemplate}/${rerenderVariation} — watch live SSE progress.`,
        "success",
      );
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Rerender failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleNormalizeAudio = async () => {
    if (!activeItem) return;
    setBusy(true);
    try {
      await studioApi.normalizeAudio(activeItem.id);
      onToast(
        "Normalizing audio to -14 LUFS (2-pass EBU R128, lossless video copy)…",
        "success",
      );
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Audio normalization failed",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleFilmstripClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    video.currentTime = ratio * video.duration;
  };

  return (
    <div>
      <div className="view-header">
        <div>
          <h1 className="view-title">Reels Review Theater</h1>
          <p className="view-subtitle">
            Inspect broadcast audio loudness, Instagram safe zones, and 6-frame contact strips before approving. Press <code>G</code> for Safe-Zone HUD · <code>J/K</code> to cycle clips.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${showSafeZone ? "btn-danger" : ""}`}
            data-testid="toggle-safezone-btn"
            onClick={onToggleSafeZone}
          >
            {showSafeZone ? "Hide IG Safe-Zone HUD" : "Show IG Safe-Zone HUD (G)"}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void onRefresh()}>
            Refresh
          </button>
        </div>
      </div>

      <div className="theater-grid">
        {/* Left Queue Strip */}
        <section className="panel">
          <div className="panel-title">
            <span>Publishing Queue</span>
            <span>{filteredItems.length} / {items.length}</span>
          </div>
          <input
            className="input"
            placeholder="Filter by title or template…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ marginBottom: 10 }}
          />
          <div className="queue-filters">
            {["all", "queued", "approved", "published", "failed", "rejected"].map(
              (status) => (
                <button
                  key={status}
                  type="button"
                  className={`filter-chip ${filter === status ? "active" : ""}`}
                  onClick={() => setFilter(status)}
                >
                  {status}
                </button>
              ),
            )}
          </div>
          <div className="queue-items">
            {filteredItems.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 13, padding: 12 }}>
                No reels match this filter. Launch a render from Template Playground or run <code>npm run studio:demo</code>.
              </div>
            ) : (
              filteredItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`queue-card-${item.id}`}
                  className={`queue-card ${activeItem?.id === item.id ? "selected" : ""}`}
                  onClick={() => onSelectId(item.id)}
                >
                  <div className="queue-card-title">{item.title}</div>
                  <div className="queue-card-meta">
                    <span className={`status-pill status-${item.state}`}>
                      {item.state}
                    </span>
                    <span>{item.treatmentId ?? "classic"}</span>
                  </div>
                </button>
              ))
            )}
          </div>
        </section>

        {/* Center 9:16 Phone Bezel Theater */}
        <section className="panel bezel-wrap">
          {activeItem ? (
            <>
              <div className="phone-bezel">
                <div className="phone-notch" />
                <div className="phone-screen">
                  <video
                    key={activeItem.id}
                    ref={videoRef}
                    src={`/api/items/${encodeURIComponent(activeItem.id)}/preview`}
                    controls
                    playsInline
                    preload="metadata"
                  />
                  {showSafeZone && (
                    <div className="ig-safezone-hud" data-testid="theater-safezone-hud">
                      <div className="ig-zone-top">IG TOP CHROME (200px)</div>
                      <div className="ig-zone-right">
                        <span>♡</span>
                        <span>💬</span>
                        <span>➤</span>
                        <span>⋯</span>
                      </div>
                      <div className="ig-zone-bottom">
                        @clipper.studio · IG CAPTION &amp; AUDIO DRAWER (360px)
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div style={{ width: "100%" }}>
                <div className="panel-title" style={{ marginBottom: 6 }}>
                  <span>6-Frame Scrubber</span>
                  <span>Click frame to seek</span>
                </div>
                <div
                  className="filmstrip-box"
                  onClick={handleFilmstripClick}
                  title="Click to jump video playback"
                >
                  <img
                    src={`/api/studio/items/${encodeURIComponent(activeItem.id)}/filmstrip`}
                    alt={`Filmstrip for ${activeItem.title}`}
                  />
                </div>
              </div>

              <div style={{ display: "flex", gap: 8, width: "100%" }}>
                <button
                  type="button"
                  className="btn btn-cyan btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => setShowRerender((v) => !v)}
                >
                  {showRerender ? "Close Re-render" : "Re-render in Another Template"}
                </button>
              </div>

              {showRerender && (
                <div
                  style={{
                    width: "100%",
                    background: "var(--bg-card)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 12,
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div className="panel-title" style={{ marginBottom: 0 }}>
                    <span>Re-render into New Variation</span>
                  </div>
                  <select
                    className="select"
                    value={rerenderTemplate}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setRerenderTemplate(nextId);
                      const tmpl = templates.find((t) => t.id === nextId);
                      if (tmpl) setRerenderVariation(tmpl.defaultVariationId);
                    }}
                  >
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <select
                    className="select"
                    value={rerenderVariation}
                    onChange={(e) => setRerenderVariation(e.target.value)}
                  >
                    {(activeTemplateObj?.variations ?? []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => void handleRerender()}
                  >
                    Render &amp; Enqueue Variation
                  </button>
                </div>
              )}
            </>
          ) : (
            <div style={{ color: "var(--text-muted)", padding: 24 }}>
              Select a reel to preview.
            </div>
          )}
        </section>

        {/* Right Broadcast QA + Approval + Audit Inspector */}
        <section style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {activeItem && (
            <>
              {/* Broadcast QA Card */}
              <div className="panel" data-testid="broadcast-qa-panel">
                <div className="panel-title">
                  <span>Broadcast Media QA</span>
                  {qa && (
                    <span className={`status-pill status-${qa.loudness.status}`}>
                      {qa.loudness.label}
                    </span>
                  )}
                </div>
                {qaLoading ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                    Running FFmpeg ebur128 &amp; Safe-Zone analysis…
                  </div>
                ) : qa ? (
                  <>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 12,
                        color: "var(--text-secondary)",
                      }}
                    >
                      <span>
                        Integrated Loudness:{" "}
                        <strong style={{ color: "var(--text-primary)", fontFamily: "var(--font-mono)" }}>
                          {qa.loudness.integratedLufs !== null
                            ? `${qa.loudness.integratedLufs} LUFS`
                            : "N/A"}
                        </strong>
                      </span>
                      <span>
                        True Peak:{" "}
                        <strong style={{ color: "var(--text-primary)", fontFamily: "var(--font-mono)" }}>
                          {qa.loudness.truePeakDbtp !== null
                            ? `${qa.loudness.truePeakDbtp} dBTP`
                            : "N/A"}
                        </strong>
                      </span>
                    </div>
                    <div className="lufs-meter" title="Target: -14 LUFS for Instagram Reels">
                      <div className="lufs-target-tick" />
                      {qa.loudness.integratedLufs !== null && (
                        <div
                          className="lufs-marker"
                          style={{ left: `${lufsToPercent(qa.loudness.integratedLufs)}%` }}
                        />
                      )}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 10,
                        fontFamily: "var(--font-mono)",
                        color: "var(--text-muted)",
                      }}
                    >
                      <span>-32 LUFS</span>
                      <span>TARGET -14</span>
                      <span>0 dB</span>
                    </div>

                    <div className="qa-grid">
                      <div className="qa-stat">
                        <div className="qa-stat-label">IG Safe-Zone</div>
                        <div className="qa-stat-val" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span>{qa.safeZone.score}/100</span>
                          <span className={`status-pill status-${qa.safeZone.status}`}>
                            {qa.safeZone.status}
                          </span>
                        </div>
                      </div>
                      <div className="qa-stat">
                        <div className="qa-stat-label">Video Spec</div>
                        <div className="qa-stat-val">
                          {qa.video
                            ? `${qa.video.width}×${qa.video.height} · ${qa.video.fps ?? 30}fps`
                            : "Unknown"}
                        </div>
                      </div>
                      <div className="qa-stat">
                        <div className="qa-stat-label">Duration / Size</div>
                        <div className="qa-stat-val">
                          {qa.durationSeconds}s · {(qa.sizeBytes / 1024).toFixed(0)} KB
                        </div>
                      </div>
                    </div>

                    <div
                      data-testid="safezone-regions-row"
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginTop: 10,
                        paddingTop: 10,
                        borderTop: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {(
                          [
                            ["Top", qa.safeZone.regions.top],
                            ["Right Rail", qa.safeZone.regions.right],
                            ["Bottom", qa.safeZone.regions.bottom],
                          ] as const
                        ).map(([regionLabel, region]) => (
                          <span
                            key={regionLabel}
                            className={`status-pill status-${region.status}`}
                            style={{ fontSize: 10 }}
                          >
                            {regionLabel}: {region.status} ({region.edgeDensity}%)
                          </span>
                        ))}
                      </div>
                      {["too_quiet", "too_loud", "clipping_risk"].includes(
                        qa.loudness.status,
                      ) && (
                        <button
                          type="button"
                          className="btn btn-cyan btn-sm"
                          data-testid="normalize-audio-btn"
                          disabled={busy}
                          onClick={() => void handleNormalizeAudio()}
                        >
                          Normalize Audio → -14 LUFS
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                    QA telemetry unavailable for this artifact.
                  </div>
                )}
              </div>

              {/* Caption & Explicit Approval Gate */}
              <div className="panel">
                <div className="panel-title">
                  <span>Caption &amp; Human Approval Gate</span>
                  <span className={`status-pill status-${activeItem.state}`}>
                    {activeItem.state}
                  </span>
                </div>
                <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>
                  {activeItem.title}
                </div>
                <div className="field-label">
                  <span>Instagram Reels Caption</span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>
                    {captionDraft.length} / 2200
                  </span>
                </div>
                <textarea
                  className="textarea"
                  value={captionDraft}
                  onChange={(e) => setCaptionDraft(e.target.value)}
                  disabled={!["queued", "approved"].includes(activeItem.state)}
                />
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 8,
                    marginTop: 10,
                    alignItems: "center",
                  }}
                >
                  {["queued", "approved"].includes(activeItem.state) && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void handleSaveCaption()}
                    >
                      Save Caption
                    </button>
                  )}
                  {activeItem.state === "queued" && (
                    <>
                      <input
                        type="datetime-local"
                        className="input"
                        style={{ width: 205, padding: "6px 8px", fontSize: 12 }}
                        value={scheduleInput}
                        onChange={(e) => setScheduleInput(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        data-testid="approve-reel-btn"
                        disabled={busy}
                        onClick={() => void handleApprove()}
                      >
                        Approve &amp; Schedule
                      </button>
                    </>
                  )}
                  {["queued", "approved"].includes(activeItem.state) && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busy}
                      onClick={() => setShowRejectBox((v) => !v)}
                    >
                      Reject
                    </button>
                  )}
                  {activeItem.state === "failed" && activeItem.safeToRetry && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => void handleRetry()}
                    >
                      Retry Failed Item
                    </button>
                  )}
                </div>

                {showRejectBox && (
                  <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                    <input
                      className="input"
                      placeholder="Rejection reason (required)…"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busy || !rejectReason.trim()}
                      onClick={() => void handleReject()}
                    >
                      Confirm Reject
                    </button>
                  </div>
                )}

                {activeItem.errorCode && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: 10,
                      borderRadius: 10,
                      background: "rgba(251, 113, 133, 0.12)",
                      border: "1px solid rgba(251, 113, 133, 0.3)",
                      fontSize: 12,
                      color: "#fecdd3",
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    Last error: {activeItem.errorCode}{" "}
                    {activeItem.safeToRetry ? "(safe to retry)" : "(inspect before retry)"}
                  </div>
                )}
              </div>

              {/* Attempt & Recovery Audit History */}
              <div className="panel">
                <div className="panel-title">
                  <span>Publishing Attempt &amp; Audit History</span>
                  <span>{history.length} attempt(s)</span>
                </div>
                {history.length === 0 ? (
                  <div style={{ color: "var(--text-muted)", fontSize: 12.5 }}>
                    No publishing attempts recorded yet. Artifacts remain strictly local until explicitly approved and dispatched.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {history.map((att) => (
                      <div
                        key={att.attemptId}
                        style={{
                          padding: "9px 11px",
                          borderRadius: 10,
                          background: "var(--bg-card)",
                          border: "1px solid var(--border-subtle)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          fontSize: 12.5,
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 600 }}>{att.outcome}</div>
                          <div
                            style={{
                              fontFamily: "var(--font-mono)",
                              fontSize: 11,
                              color: "var(--text-muted)",
                              marginTop: 2,
                            }}
                          >
                            phase={att.phase}
                            {att.mediaId ? ` · mediaId=${att.mediaId}` : ""}
                            {att.errorCode ? ` · ${att.errorCode}` : ""}
                          </div>
                        </div>
                        <span className={`status-pill status-${att.phase === "published" ? "published" : "failed"}`}>
                          {att.phase}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
};
