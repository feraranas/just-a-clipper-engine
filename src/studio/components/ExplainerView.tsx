import { Player, type PlayerRef } from "@remotion/player";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Explainer, type ExplainerProps } from "../../Explainer/Main";
import type { Scene, SceneKind } from "../../Explainer/catalog.mjs";
import {
  studioApi,
  type ExplainerStoryboard,
  type SceneBlockInfo,
} from "../api";

type Props = {
  explainers: ExplainerStoryboard[];
  sceneBlocks: SceneBlockInfo[];
  available: boolean;
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: "success" | "error") => void;
};

const adjustItemsForKind = (
  items: string[],
  block: SceneBlockInfo,
): string[] => {
  const next = items.slice(0, block.maxItems);
  while (next.length < block.minItems) {
    next.push(
      block.id === "metric"
        ? `Metric ${next.length + 1}: 100%`
        : block.id === "bars"
          ? `Signal ${next.length + 1}: 75%`
          : `Item ${next.length + 1}`,
    );
  }
  return next;
};

export const ExplainerView: React.FC<Props> = ({
  explainers,
  sceneBlocks,
  available,
  onRefresh,
  onToast,
}) => {
  const preferredExplainer =
    explainers.find((e) => (e.plan?.scenes?.length ?? 0) > 0) ?? explainers[0];
  const [selectedReviewId, setSelectedReviewId] = useState<string>(
    preferredExplainer?.reviewId ?? "",
  );
  const [draftScenes, setDraftScenes] = useState<Scene[]>([]);
  const [activeSceneIndex, setActiveSceneIndex] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const playerRef = useRef<PlayerRef | null>(null);

  const activeExplainer =
    explainers.find((e) => e.reviewId === selectedReviewId) ??
    preferredExplainer ??
    null;

  const activeReviewId = activeExplainer?.reviewId ?? "";
  const activeRevision = activeExplainer?.revision ?? 0;
  const activePlanScenes = activeExplainer?.plan?.scenes;

  useEffect(() => {
    if (!activeReviewId) return;
    setSelectedReviewId(activeReviewId);
    setDraftScenes(structuredClone(activePlanScenes ?? []));
    setActiveSceneIndex(0);
    setDirty(false);
  }, [activeReviewId, activeRevision, activePlanScenes]);

  const activeScene = draftScenes[activeSceneIndex] ?? null;
  const activeBlockMeta = sceneBlocks.find((b) => b.id === activeScene?.kind);

  const playerProps = useMemo<ExplainerProps | null>(() => {
    if (!activeExplainer || draftScenes.length === 0) return null;
    const duration = Math.max(
      activeExplainer.audio?.duration ?? draftScenes.length * 3,
      draftScenes.length * 2.5,
    );
    const segmentSpan = duration / draftScenes.length;
    const segments = activeExplainer.script?.segments ?? [];
    return {
      title: activeExplainer.script?.title ?? "Animated Explainer",
      audioSrc: "/api/studio/sample-assets/dialogue.wav",
      duration,
      presenterAssets: "builtin-avatar",
      mouthCues: activeExplainer.audio?.mouthCues ?? [
        { start: 0, end: duration * 0.5, value: "C" },
        { start: duration * 0.5, end: duration, value: "D" },
      ],
      words: activeExplainer.audio?.words ?? [],
      scenes: draftScenes.map((scene, idx) => ({
        ...scene,
        text: segments[idx]?.text ?? scene.title,
        start: Number((idx * segmentSpan).toFixed(2)),
        end: Number(((idx + 1) * segmentSpan).toFixed(2)),
      })),
    };
  }, [activeExplainer, draftScenes]);

  const jumpToScene = (idx: number) => {
    setActiveSceneIndex(idx);
    if (playerProps && playerRef.current) {
      const target = playerProps.scenes[idx];
      if (target) {
        const targetFrame = Math.min(
          Math.floor(playerProps.duration * 24) - 2,
          Math.floor(target.start * 24) + 20,
        );
        playerRef.current.seekTo(Math.max(0, targetFrame));
      }
    }
  };

  const updateActiveScene = (updater: (scene: Scene) => Scene) => {
    setDraftScenes((prev) =>
      prev.map((s, idx) => (idx === activeSceneIndex ? updater(s) : s)),
    );
    setDirty(true);
  };

  const handleSaveStoryboard = async () => {
    if (!activeExplainer) return;
    setBusy(true);
    try {
      await studioApi.saveExplainerScenes(
        activeExplainer.reviewId,
        activeExplainer.revision,
        { scenes: draftScenes },
      );
      setDirty(false);
      await onRefresh();
      onToast("Storyboard scenes validated and persisted to SQLite.", "success");
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Failed to save scenes",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="view-header">
        <div>
          <h1 className="view-title">Animated Explainer v2 Director</h1>
          <p className="view-subtitle">
            Direct all 8 animated motion-graphics scene blocks with instant live <code>@remotion/player</code> preview and strict Zod schema validation.
          </p>
        </div>
        {activeExplainer && (
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span className={`status-pill status-${activeExplainer.state === "scenes_ready" ? "completed" : "queued"}`}>
              rev {activeExplainer.revision} · {activeExplainer.state}
            </span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="save-explainer-scenes-btn"
              disabled={busy || !dirty || draftScenes.length === 0}
              onClick={() => void handleSaveStoryboard()}
            >
              {dirty ? "Save Storyboard Changes" : "Storyboard Saved"}
            </button>
          </div>
        )}
      </div>

      {!available || !activeExplainer ? (
        <div className="panel" style={{ color: "var(--text-secondary)" }}>
          No Explainer storyboards found yet. Run <code>npm run studio:demo</code> or select a candidate in the Candidate Workbench to start directing an Explainer.
        </div>
      ) : (
        <div className="explainer-grid">
          {/* Left Scene List */}
          <section className="panel">
            <div className="panel-title">
              <span>Storyboard Scenes</span>
              <span>{draftScenes.length} scenes</span>
            </div>
            {explainers.length > 1 && (
              <select
                className="select"
                style={{ marginBottom: 10 }}
                value={activeExplainer.reviewId}
                onChange={(e) => setSelectedReviewId(e.target.value)}
              >
                {explainers.map((exp) => (
                  <option key={exp.reviewId} value={exp.reviewId}>
                    {exp.script?.title ?? exp.source?.title ?? exp.reviewId} (
                    {exp.plan?.scenes.length ?? 0} scenes)
                  </option>
                ))}
              </select>
            )}
            <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 10 }}>
              {activeExplainer.script?.title ?? activeExplainer.reviewId}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {draftScenes.map((scene, idx) => (
                <button
                  key={scene.segmentId}
                  type="button"
                  data-testid={`explainer-scene-${idx}`}
                  className={`queue-card ${idx === activeSceneIndex ? "selected" : ""}`}
                  onClick={() => jumpToScene(idx)}
                >
                  <div className="queue-card-meta">
                    <span>SCENE 0{idx + 1}</span>
                    <span className="status-pill status-approved">
                      {scene.kind}
                    </span>
                  </div>
                  <div className="queue-card-title">{scene.title}</div>
                </button>
              ))}
            </div>
          </section>

          {/* Center Live Remotion Player */}
          <section
            className="panel"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
            }}
          >
            <div className="panel-title" style={{ width: "100%" }}>
              <span>Live Explainer Canvas</span>
              <span>720×1280 · 24fps</span>
            </div>
            {playerProps && (
              <div
                data-testid="explainer-live-player"
                style={{
                  width: 300,
                  aspectRatio: "9 / 16",
                  borderRadius: 22,
                  overflow: "hidden",
                  border: "1px solid var(--border-strong)",
                  boxShadow: "0 24px 64px rgba(0,0,0,0.55)",
                }}
              >
                <Player
                  ref={playerRef}
                  component={Explainer as React.ComponentType<Record<string, unknown>>}
                  inputProps={playerProps as unknown as Record<string, unknown>}
                  durationInFrames={Math.max(48, Math.ceil(playerProps.duration * 24))}
                  fps={24}
                  compositionWidth={720}
                  compositionHeight={1280}
                  initialFrame={24}
                  controls
                  loop
                  style={{ width: "100%", height: "100%" }}
                />
              </div>
            )}
          </section>

          {/* Right Scene Block Inspector */}
          <section className="panel">
            {activeScene ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="panel-title" style={{ marginBottom: 0 }}>
                  <span>Scene 0{activeSceneIndex + 1} Block Editor</span>
                  <span>{activeScene.segmentId}</span>
                </div>

                <div>
                  <div className="field-label">
                    <span>Motion-Graphics Block Type (8 Available)</span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {sceneBlocks.map((block) => (
                      <button
                        key={block.id}
                        type="button"
                        data-testid={`scene-kind-${block.id}`}
                        className={`filter-chip ${activeScene.kind === block.id ? "active" : ""}`}
                        onClick={() =>
                          updateActiveScene((s) => ({
                            ...s,
                            kind: block.id as SceneKind,
                            items: adjustItemsForKind(s.items, block),
                          }))
                        }
                      >
                        {block.id}
                      </button>
                    ))}
                  </div>
                  {activeBlockMeta && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: "var(--text-muted)",
                        marginTop: 6,
                      }}
                    >
                      {activeBlockMeta.purpose} ({activeBlockMeta.minItems}–
                      {activeBlockMeta.maxItems} items)
                    </div>
                  )}
                </div>

                <div>
                  <div className="field-label">
                    <span>Scene Title</span>
                    <span style={{ fontFamily: "var(--font-mono)" }}>
                      {activeScene.title.length}/70
                    </span>
                  </div>
                  <input
                    className="input"
                    data-testid="explainer-scene-title-input"
                    maxLength={70}
                    value={activeScene.title}
                    onChange={(e) =>
                      updateActiveScene((s) => ({ ...s, title: e.target.value }))
                    }
                  />
                </div>

                <div>
                  <div className="field-label">
                    <span>Visual Items</span>
                    {activeBlockMeta &&
                      activeScene.items.length < activeBlockMeta.maxItems && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ padding: "2px 8px", fontSize: 11 }}
                          onClick={() =>
                            updateActiveScene((s) => ({
                              ...s,
                              items: [...s.items, "New item"],
                            }))
                          }
                        >
                          + Add Item
                        </button>
                      )}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {activeScene.items.map((item, idx) => (
                      <div key={idx} style={{ display: "flex", gap: 6 }}>
                        <input
                          className="input"
                          maxLength={70}
                          value={item}
                          onChange={(e) =>
                            updateActiveScene((s) => ({
                              ...s,
                              items: s.items.map((v, i) =>
                                i === idx ? e.target.value : v,
                              ),
                            }))
                          }
                        />
                        {activeBlockMeta &&
                          activeScene.items.length > activeBlockMeta.minItems && (
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() =>
                                updateActiveScene((s) => ({
                                  ...s,
                                  items: s.items.filter((_, i) => i !== idx),
                                }))
                              }
                            >
                              ×
                            </button>
                          )}
                      </div>
                    ))}
                  </div>
                </div>

                {activeExplainer.script?.segments[activeSceneIndex] && (
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 11,
                      background: "var(--bg-card)",
                      border: "1px solid var(--border-subtle)",
                      fontSize: 12.5,
                      color: "var(--text-secondary)",
                    }}
                  >
                    <div
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 10,
                        color: "var(--text-muted)",
                        marginBottom: 4,
                      }}
                    >
                      LOCKED NARRATION SCRIPT SEGMENT
                    </div>
                    “{activeExplainer.script.segments[activeSceneIndex].text}”
                  </div>
                )}
              </div>
            ) : (
              <div style={{ color: "var(--text-muted)" }}>
                Select a scene to edit.
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
