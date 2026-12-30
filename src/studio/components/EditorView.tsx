import type { Caption } from "@remotion/captions";
import { Player, type PlayerRef } from "@remotion/player";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AudiogramBasic } from "../../Audiogram/Main";
import { EditorialKinetic } from "../../templates/broadcast/EditorialKinetic";
import { QuoteCinema } from "../../templates/broadcast/QuoteCinema";
import { WaveRibbon } from "../../templates/broadcast/WaveRibbon";
import { mergeCaptionWords } from "../../templates/broadcast/shared";
import { classicDefaults } from "../../templates/catalog.mjs";
import {
  brandKitToOverride,
  studioApi,
  type StudioBrandKit,
  type StudioProject,
  type TemplateInfo,
} from "../api";

type Props = {
  projects: StudioProject[];
  templates: TemplateInfo[];
  brandKits: StudioBrandKit[];
  selectedProjectId: string | null;
  onSelectProjectId: (projectId: string) => void;
  onRefresh: () => Promise<void>;
  onJobStarted: () => void;
  onToast: (message: string, kind?: "success" | "error") => void;
};

const FPS = 30;

const fmtSec = (sec: number): string => {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
};

const round2 = (v: number): number => Math.round(v * 100) / 100;

export const EditorView: React.FC<Props> = ({
  projects,
  templates,
  brandKits,
  selectedProjectId,
  onSelectProjectId,
  onRefresh,
  onJobStarted,
  onToast,
}) => {
  const activeProject = useMemo(
    () =>
      projects.find((p) => p.projectId === selectedProjectId) ??
      projects[0] ??
      null,
    [projects, selectedProjectId],
  );

  // Local editable draft state
  const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [subtitle, setSubtitle] = useState("CLIPPER STUDIO");
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(12);
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [templateId, setTemplateId] = useState("editorial-kinetic");
  const [variationId, setVariationId] = useState("obsidian-gold");
  const [brandKitId, setBrandKitId] = useState<string | null>(null);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [dirty, setDirty] = useState(false);

  // Caption editing & playback controls
  const [selectedCueIdx, setSelectedCueIdx] = useState<number>(0);
  const [windowOnly, setWindowOnly] = useState(true);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [currentFrame, setCurrentFrame] = useState(0);
  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [creatingSample, setCreatingSample] = useState(false);

  // Dragging state for SVG waveform handles
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragModeRef = useRef<"start" | "end" | "scrub" | null>(null);
  const playerRef = useRef<PlayerRef | null>(null);

  // Hydrate draft whenever the active project changes
  useEffect(() => {
    if (!activeProject) return;
    if (activeProject.projectId === loadedProjectId && dirty) return;
    setLoadedProjectId(activeProject.projectId);
    setTitle(activeProject.title);
    setSubtitle(activeProject.subtitle || "CLIPPER STUDIO");
    setTrimStart(round2(activeProject.trimStartSeconds ?? 0));
    setTrimEnd(
      round2(
        Math.min(
          activeProject.durationSeconds,
          Math.max(
            (activeProject.trimStartSeconds ?? 0) + 0.5,
            activeProject.trimEndSeconds ?? activeProject.durationSeconds,
          ),
        ),
      ),
    );
    setCaptions(activeProject.captions.map((c) => ({ ...c })));
    setTemplateId(
      activeProject.templateSelection?.templateId ?? "editorial-kinetic",
    );
    setVariationId(
      activeProject.templateSelection?.variationId ?? "obsidian-gold",
    );
    setBrandKitId(activeProject.brandKitId ?? null);
    setSelectedCueIdx(0);
    setCurrentFrame(Math.round((activeProject.trimStartSeconds ?? 0) * FPS));
    setDirty(false);
  }, [activeProject, loadedProjectId, dirty]);

  // Listen to live @remotion/player frame updates to drive the waveform playhead
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    const onFrameUpdate = (event: { detail: { frame: number } }) => {
      setCurrentFrame(event.detail.frame);
    };
    player.addEventListener("frameupdate", onFrameUpdate);
    return () => {
      player.removeEventListener("frameupdate", onFrameUpdate);
    };
  }, [activeProject?.projectId, templateId, variationId]);

  const duration = Math.max(0.5, activeProject?.durationSeconds ?? 12);
  const totalFrames = Math.max(30, Math.ceil(duration * FPS));
  const inFrame = Math.max(
    0,
    Math.min(totalFrames - 16, Math.round(trimStart * FPS)),
  );
  const outFrame = Math.max(
    inFrame + 15,
    Math.min(totalFrames - 1, Math.round(trimEnd * FPS)),
  );
  const clipLength = round2(Math.max(0.5, trimEnd - trimStart));
  const currentMs = (currentFrame / FPS) * 1000;

  const selectedTemplate =
    templates.find((t) => t.id === templateId) ?? templates[0];
  const selectedVariation =
    selectedTemplate?.variations.find((v) => v.id === variationId) ??
    selectedTemplate?.variations[0];

  const component = useMemo(() => {
    switch (selectedVariation?.compositionId) {
      case "EditorialKinetic":
        return EditorialKinetic;
      case "QuoteCinema":
        return QuoteCinema;
      case "WaveRibbon":
        return WaveRibbon;
      default:
        return AudiogramBasic;
    }
  }, [selectedVariation?.compositionId]);

  const selectedBrandKit =
    brandKits.find((k) => k.brandKitId === brandKitId) ?? null;
  const brandOverride = useMemo(
    () => brandKitToOverride(selectedBrandKit),
    [selectedBrandKit],
  );

  const inputProps = useMemo(() => {
    if (!activeProject) return {};
    if (selectedVariation?.compositionId === "AudiogramBasic") {
      return {
        ...classicDefaults,
        title,
        audioFileName: "dialogue.wav",
        captionsFileName: "captions.json",
        coverImageFileName: "podcast-cover.jpeg",
        captions,
      };
    }
    return {
      title,
      subtitle,
      audioFileName: activeProject.audioUrl,
      captionsFileName: "captions.json",
      coverImageFileName: activeProject.coverUrl,
      captions,
      preset: selectedVariation?.preset ?? "obsidian-gold",
      showSafeZone,
      ...(brandOverride ? { brandOverride } : {}),
    };
  }, [
    activeProject,
    selectedVariation?.compositionId,
    selectedVariation?.preset,
    title,
    subtitle,
    captions,
    showSafeZone,
    brandOverride,
  ]);

  const seekToSeconds = (sec: number) => {
    const clamped = Math.max(trimStart, Math.min(trimEnd, sec));
    const frame = Math.max(inFrame, Math.min(outFrame, Math.round(clamped * FPS)));
    setCurrentFrame(frame);
    playerRef.current?.seekTo(frame);
  };

  const applyTrimStart = (raw: number) => {
    const next = round2(Math.max(0, Math.min(trimEnd - 0.5, raw)));
    setTrimStart(next);
    setDirty(true);
    if (currentFrame < Math.round(next * FPS)) {
      const f = Math.round(next * FPS);
      setCurrentFrame(f);
      playerRef.current?.seekTo(f);
    }
  };

  const applyTrimEnd = (raw: number) => {
    const next = round2(Math.min(duration, Math.max(trimStart + 0.5, raw)));
    setTrimEnd(next);
    setDirty(true);
    if (currentFrame > Math.round(next * FPS)) {
      const f = Math.round(next * FPS);
      setCurrentFrame(f);
      playerRef.current?.seekTo(f);
    }
  };

  const pointerToSeconds = (clientX: number): number => {
    const svg = svgRef.current;
    if (!svg) return 0;
    const rect = svg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return round2(ratio * duration);
  };

  const handleWaveformPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const mode = dragModeRef.current;
    if (!mode) return;
    const sec = pointerToSeconds(e.clientX);
    if (mode === "start") applyTrimStart(sec);
    else if (mode === "end") applyTrimEnd(sec);
    else seekToSeconds(sec);
  };

  const handleWaveformPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragModeRef.current) {
      dragModeRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* pointer already released */
      }
    }
  };

  const visibleCues = useMemo(() => {
    const startMs = Math.round(trimStart * 1000);
    const endMs = Math.round(trimEnd * 1000);
    return captions
      .map((cue, index) => ({
        cue,
        index,
        inWindow: cue.endMs > startMs && cue.startMs < endMs,
      }))
      .filter((entry) => (!windowOnly ? true : entry.inWindow));
  }, [captions, trimStart, trimEnd, windowOnly]);

  const activeCue =
    selectedCueIdx >= 0 && selectedCueIdx < captions.length
      ? captions[selectedCueIdx]
      : null;

  const updateCue = (index: number, updater: (prev: Caption) => Caption) => {
    setCaptions((prev) => {
      if (index < 0 || index >= prev.length) return prev;
      const next = prev.slice();
      next[index] = updater(prev[index]);
      return next;
    });
    setDirty(true);
  };

  const handleCueTextChange = (rawInput: string) => {
    if (!activeCue) return;
    const hadLeadingSpace = /^\s/.test(activeCue.text);
    const cleaned = rawInput.replace(/^\s+/, "");
    const nextText = hadLeadingSpace && selectedCueIdx > 0 ? ` ${cleaned}` : cleaned;
    updateCue(selectedCueIdx, (prev) => ({ ...prev, text: nextText }));
  };

  const handleNudgeCue = (field: "startMs" | "endMs", deltaMs: number) => {
    if (!activeCue) return;
    updateCue(selectedCueIdx, (prev) => {
      if (field === "startMs") {
        const nextStart = Math.max(0, Math.min(prev.endMs - 60, prev.startMs + deltaMs));
        return {
          ...prev,
          startMs: nextStart,
          timestampMs: Math.round((nextStart + prev.endMs) / 2),
        };
      }
      const maxMs = Math.round(duration * 1000);
      const nextEnd = Math.min(maxMs, Math.max(prev.startMs + 60, prev.endMs + deltaMs));
      return {
        ...prev,
        endMs: nextEnd,
        timestampMs: Math.round((prev.startMs + nextEnd) / 2),
      };
    });
  };

  const handleSplitCue = () => {
    if (!activeCue) return;
    const trimmed = activeCue.text.trim();
    const parts = trimmed.split(/\s+/).filter(Boolean);
    const leftWord = parts.length > 1 ? parts.slice(0, Math.ceil(parts.length / 2)).join(" ") : trimmed;
    const rightWord = parts.length > 1 ? parts.slice(Math.ceil(parts.length / 2)).join(" ") : trimmed;
    const midMs = Math.max(
      activeCue.startMs + 60,
      Math.round((activeCue.startMs + activeCue.endMs) / 2),
    );
    const endMs = Math.max(midMs + 60, activeCue.endMs);
    const hadSpace = /^\s/.test(activeCue.text);
    const first: Caption = {
      ...activeCue,
      text: hadSpace && selectedCueIdx > 0 ? ` ${leftWord}` : leftWord,
      startMs: activeCue.startMs,
      endMs: midMs,
      timestampMs: Math.round((activeCue.startMs + midMs) / 2),
    };
    const second: Caption = {
      ...activeCue,
      text: ` ${rightWord}`,
      startMs: midMs,
      endMs,
      timestampMs: Math.round((midMs + endMs) / 2),
    };
    setCaptions((prev) => [
      ...prev.slice(0, selectedCueIdx),
      first,
      second,
      ...prev.slice(selectedCueIdx + 1),
    ]);
    setDirty(true);
    onToast("Split caption cue into two timed segments.", "success");
  };

  const handleMergeWithNext = () => {
    if (!activeCue || selectedCueIdx >= captions.length - 1) return;
    const nextCue = captions[selectedCueIdx + 1];
    const joinedText = `${activeCue.text}${nextCue.text}`;
    const merged: Caption = {
      ...activeCue,
      text: joinedText,
      startMs: Math.min(activeCue.startMs, nextCue.startMs),
      endMs: Math.max(activeCue.endMs, nextCue.endMs),
      timestampMs: Math.round(
        (Math.min(activeCue.startMs, nextCue.startMs) +
          Math.max(activeCue.endMs, nextCue.endMs)) /
          2,
      ),
    };
    setCaptions((prev) => [
      ...prev.slice(0, selectedCueIdx),
      merged,
      ...prev.slice(selectedCueIdx + 2),
    ]);
    setDirty(true);
  };

  const handleDeleteCue = () => {
    if (captions.length <= 1 || !activeCue) return;
    setCaptions((prev) => prev.filter((_, idx) => idx !== selectedCueIdx));
    setSelectedCueIdx((idx) => Math.max(0, idx - 1));
    setDirty(true);
  };

  const handleInsertCue = () => {
    const baseMs = activeCue
      ? activeCue.endMs
      : Math.round(trimStart * 1000);
    const maxMs = Math.round(duration * 1000);
    const startMs = Math.min(Math.max(0, baseMs), Math.max(0, maxMs - 250));
    const endMs = Math.min(maxMs, startMs + 350);
    const newCue: Caption = {
      text: captions.length === 0 ? "New" : " New",
      startMs,
      endMs: Math.max(startMs + 60, endMs),
      timestampMs: Math.round((startMs + Math.max(startMs + 60, endMs)) / 2),
      confidence: null,
    };
    const insertAt = Math.min(captions.length, selectedCueIdx + 1);
    setCaptions((prev) => [
      ...prev.slice(0, insertAt),
      newCue,
      ...prev.slice(insertAt),
    ]);
    setSelectedCueIdx(insertAt);
    setDirty(true);
  };

  const handleMergeSubwords = () => {
    const merged = mergeCaptionWords(captions);
    if (merged.length === 0) return;
    const normalized: Caption[] = merged.map((w, idx) => ({
      text: idx === 0 ? w.text : ` ${w.text}`,
      startMs: w.startMs,
      endMs: Math.max(w.startMs + 60, w.endMs),
      timestampMs: Math.round((w.startMs + Math.max(w.startMs + 60, w.endMs)) / 2),
      confidence: null,
    }));
    setCaptions(normalized);
    setSelectedCueIdx(0);
    setDirty(true);
    onToast(
      `Merged subword tokens into ${normalized.length} whole spoken words.`,
      "success",
    );
  };

  const handleFindReplaceAll = () => {
    const query = findQuery.trim();
    if (!query) return;
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "gi");
    let count = 0;
    setCaptions((prev) =>
      prev.map((cue) => {
        const matches = cue.text.match(regex);
        if (!matches) return cue;
        count += matches.length;
        return { ...cue, text: cue.text.replace(regex, replaceQuery) };
      }),
    );
    if (count > 0) {
      setDirty(true);
      onToast(
        `Replaced ${count} occurrence(s) of "${query}" with "${replaceQuery}".`,
        "success",
      );
    } else {
      onToast(`No caption tokens matched "${query}".`, "error");
    }
  };

  const handleSave = async (): Promise<boolean> => {
    if (!activeProject) return false;
    setSaving(true);
    try {
      const cleanedCaptions = captions.filter((c) => c.text.trim().length > 0);
      await studioApi.updateProject(activeProject.projectId, {
        title: title.trim() || activeProject.title,
        subtitle: subtitle.trim() || "CLIPPER STUDIO",
        trimStartSeconds: trimStart,
        trimEndSeconds: trimEnd,
        captions: cleanedCaptions,
        templateSelection: {
          templateId,
          templateVersion: selectedTemplate?.version ?? "1",
          variationId,
        },
        brandKitId,
      });
      setDirty(false);
      await onRefresh();
      onToast(
        `Saved edits (${fmtSec(trimStart)} → ${fmtSec(trimEnd)}, ${cleanedCaptions.length} captions).`,
        "success",
      );
      return true;
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Failed to save project edits",
        "error",
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleRenderTrimmed = async () => {
    if (!activeProject) return;
    setRendering(true);
    try {
      if (dirty) {
        const ok = await handleSave();
        if (!ok) return;
      }
      await studioApi.renderProject(activeProject.projectId, {
        templateId,
        variationId,
        title: title.trim() || activeProject.title,
        brandKitId,
      });
      onToast(
        `Rendering trimmed ${clipLength.toFixed(1)}s clip into approval queue…`,
        "success",
      );
      onJobStarted();
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Trimmed render failed",
        "error",
      );
    } finally {
      setRendering(false);
    }
  };

  const handleCreateSample = async () => {
    setCreatingSample(true);
    try {
      const res = await studioApi.createSampleProject({
        title: "Ep 550 - Supper Club × Remotion React",
      });
      await onRefresh();
      onSelectProjectId(res.project.projectId);
      onToast("Loaded built-in podcast sample for editing.", "success");
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Sample creation failed",
        "error",
      );
    } finally {
      setCreatingSample(false);
    }
  };

  if (!activeProject) {
    return (
      <div className="panel" style={{ padding: 32, textAlign: "center" }}>
        <h2 style={{ marginTop: 0 }}>No Local Studio Projects Yet</h2>
        <p style={{ color: "var(--text-secondary)", marginBottom: 18 }}>
          Upload an audio/video file in Create Studio or load the built-in podcast sample to unlock the interactive Waveform Trimmer and Inline Word Caption Editor.
        </p>
        <button
          type="button"
          className="btn btn-primary"
          disabled={creatingSample}
          onClick={() => void handleCreateSample()}
        >
          {creatingSample ? "Loading Sample…" : "+ Load Built-In Podcast Sample"}
        </button>
      </div>
    );
  }

  const peaks = activeProject.waveformPeaks.length
    ? activeProject.waveformPeaks
    : Array.from({ length: 120 }, () => 0.25);

  const svgWidth = 1000;
  const svgHeight = 132;
  const startX = (trimStart / duration) * svgWidth;
  const endX = (trimEnd / duration) * svgWidth;
  const playheadX = Math.max(
    0,
    Math.min(svgWidth, (currentFrame / Math.max(1, totalFrames)) * svgWidth),
  );

  return (
    <div>
      {/* Header Bar */}
      <div className="view-header">
        <div>
          <h1 className="view-title">
            Waveform Trimmer &amp; Inline Caption Editor
          </h1>
          <p className="view-subtitle">
            Drag In/Out handles directly on the 120-pt RMS waveform, click any spoken word to fix typos or timing, preview live in <code>@remotion/player</code>, and export your trimmed MP4.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "flex-end", flexWrap: "nowrap", flexShrink: 0 }}>
          <select
            className="select"
            style={{ width: 195, padding: "6px 10px", fontSize: 12.5 }}
            data-testid="editor-project-select"
            value={activeProject.projectId}
            onChange={(e) => {
              setDirty(false);
              onSelectProjectId(e.target.value);
            }}
          >
            {projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`btn btn-sm ${showSafeZone ? "btn-danger" : ""}`}
            onClick={() => setShowSafeZone((v) => !v)}
          >
            {showSafeZone ? "Safe-Zone: ON" : "Safe-Zone: OFF"}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${dirty ? "btn-cyan" : ""}`}
            data-testid="save-project-edits-btn"
            disabled={saving || !dirty}
            onClick={() => void handleSave()}
          >
            {saving ? "Saving…" : dirty ? "Save Edits *" : "Saved"}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="render-trimmed-project-btn"
            disabled={rendering}
            onClick={() => void handleRenderTrimmed()}
          >
            {rendering ? "Launching…" : `Render ${clipLength.toFixed(1)}s MP4`}
          </button>
        </div>
      </div>

      <div className="editor-grid">
        {/* Left Column: Waveform Trimmer + Inline Caption Word Editor */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {/* Panel 1: Interactive Audio Waveform Trimmer */}
          <section className="panel" data-testid="waveform-trimmer">
            <div className="panel-title">
              <span>Interactive Audio Waveform Trimmer</span>
              <span className="status-pill status-optimal" data-testid="trim-duration-badge">
                CLIP {clipLength.toFixed(2)}s / {duration.toFixed(2)}s
              </span>
            </div>

            <div className="waveform-stage">
              <svg
                ref={svgRef}
                viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                preserveAspectRatio="none"
                style={{ width: "100%", height: 132, display: "block", cursor: "crosshair", touchAction: "none" }}
                onPointerDown={(e) => {
                  const sec = pointerToSeconds(e.clientX);
                  dragModeRef.current = "scrub";
                  e.currentTarget.setPointerCapture(e.pointerId);
                  seekToSeconds(sec);
                }}
                onPointerMove={handleWaveformPointerMove}
                onPointerUp={handleWaveformPointerUp}
              >
                {/* Center baseline */}
                <line
                  x1={0}
                  y1={svgHeight / 2}
                  x2={svgWidth}
                  y2={svgHeight / 2}
                  stroke="rgba(148,163,184,0.16)"
                  strokeWidth="1"
                />

                {/* 120 RMS Waveform Bars */}
                {peaks.map((amp, i) => {
                  const barWidth = svgWidth / peaks.length;
                  const x = i * barWidth;
                  const barSec = (i / peaks.length) * duration;
                  const inSelection = barSec >= trimStart && barSec <= trimEnd;
                  const h = Math.max(8, Math.round(amp * (svgHeight - 24)));
                  const y = (svgHeight - h) / 2;
                  return (
                    <rect
                      key={i}
                      x={x + 1}
                      y={y}
                      width={Math.max(2, barWidth - 2.2)}
                      height={h}
                      rx={2}
                      fill={inSelection ? "#f4c15d" : "#475569"}
                      opacity={inSelection ? 0.92 : 0.35}
                    />
                  );
                })}

                {/* Dimmed Out-of-Range Masks */}
                <rect
                  x={0}
                  y={0}
                  width={Math.max(0, startX)}
                  height={svgHeight}
                  fill="rgba(7, 9, 14, 0.56)"
                />
                <rect
                  x={endX}
                  y={0}
                  width={Math.max(0, svgWidth - endX)}
                  height={svgHeight}
                  fill="rgba(7, 9, 14, 0.56)"
                />

                {/* Active Selection Top/Bottom Framing Lines */}
                <rect
                  x={startX}
                  y={1}
                  width={Math.max(2, endX - startX)}
                  height={svgHeight - 2}
                  fill="rgba(244, 193, 93, 0.06)"
                  stroke="#f4c15d"
                  strokeWidth="2"
                />

                {/* Live Playhead Needle */}
                <line
                  x1={playheadX}
                  y1={0}
                  x2={playheadX}
                  y2={svgHeight}
                  stroke="#38bdf8"
                  strokeWidth="2.5"
                />
                <circle cx={playheadX} cy={8} r={5} fill="#38bdf8" />

                {/* Draggable Left Trim Handle (In Point) */}
                <g
                  data-testid="trim-handle-start"
                  style={{ cursor: "ew-resize" }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    dragModeRef.current = "start";
                    svgRef.current?.setPointerCapture(e.pointerId);
                  }}
                >
                  <rect
                    x={Math.max(0, startX - 9)}
                    y={0}
                    width={18}
                    height={svgHeight}
                    rx={4}
                    fill="#f4c15d"
                  />
                  <line
                    x1={Math.max(4, startX - 2)}
                    y1={46}
                    x2={Math.max(4, startX - 2)}
                    y2={86}
                    stroke="#090b10"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <line
                    x1={Math.max(8, startX + 2)}
                    y1={46}
                    x2={Math.max(8, startX + 2)}
                    y2={86}
                    stroke="#090b10"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </g>

                {/* Draggable Right Trim Handle (Out Point) */}
                <g
                  data-testid="trim-handle-end"
                  style={{ cursor: "ew-resize" }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    dragModeRef.current = "end";
                    svgRef.current?.setPointerCapture(e.pointerId);
                  }}
                >
                  <rect
                    x={Math.min(svgWidth - 18, endX - 9)}
                    y={0}
                    width={18}
                    height={svgHeight}
                    rx={4}
                    fill="#f4c15d"
                  />
                  <line
                    x1={Math.min(svgWidth - 11, endX - 2)}
                    y1={46}
                    x2={Math.min(svgWidth - 11, endX - 2)}
                    y2={86}
                    stroke="#090b10"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <line
                    x1={Math.min(svgWidth - 7, endX + 2)}
                    y1={46}
                    x2={Math.min(svgWidth - 7, endX + 2)}
                    y2={86}
                    stroke="#090b10"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </g>
              </svg>
            </div>

            {/* Precision Trim Numeric Controls & Quick Spans */}
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                marginTop: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className="qa-stat-label">IN</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => applyTrimStart(trimStart - 0.25)}
                >
                  -0.25s
                </button>
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  max={round2(trimEnd - 0.5)}
                  className="input"
                  data-testid="trim-start-input"
                  style={{ width: 82, padding: "5px 8px", fontFamily: "var(--font-mono)", fontSize: 12.5 }}
                  value={trimStart}
                  onChange={(e) => applyTrimStart(Number(e.target.value))}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="trim-start-plus-btn"
                  onClick={() => applyTrimStart(trimStart + 0.25)}
                >
                  +0.25s
                </button>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className="qa-stat-label">OUT</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="trim-end-minus-btn"
                  onClick={() => applyTrimEnd(trimEnd - 0.25)}
                >
                  -0.25s
                </button>
                <input
                  type="number"
                  step={0.1}
                  min={round2(trimStart + 0.5)}
                  max={duration}
                  className="input"
                  data-testid="trim-end-input"
                  style={{ width: 82, padding: "5px 8px", fontFamily: "var(--font-mono)", fontSize: 12.5 }}
                  value={trimEnd}
                  onChange={(e) => applyTrimEnd(Number(e.target.value))}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => applyTrimEnd(trimEnd + 0.25)}
                >
                  +0.25s
                </button>
              </div>

              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="filter-chip"
                  onClick={() => {
                    setTrimStart(0);
                    setTrimEnd(round2(Math.min(duration, 6)));
                    setDirty(true);
                  }}
                >
                  First 6s
                </button>
                <button
                  type="button"
                  className="filter-chip"
                  onClick={() => {
                    setTrimStart(0);
                    setTrimEnd(round2(Math.min(duration, 12)));
                    setDirty(true);
                  }}
                >
                  First 12s
                </button>
                <button
                  type="button"
                  className="filter-chip"
                  onClick={() => {
                    setTrimStart(0);
                    setTrimEnd(round2(duration));
                    setDirty(true);
                  }}
                >
                  Full ({duration.toFixed(1)}s)
                </button>
              </div>
            </div>
          </section>

          {/* Panel 2: Inline Caption Word Editor */}
          <section className="panel" data-testid="caption-word-editor">
            <div className="panel-title">
              <span>Inline Caption Word Editor</span>
              <span>
                {visibleCues.length} shown · {captions.length} total cues
              </span>
            </div>

            {/* Find & Replace + Toolbar */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr auto auto auto",
                gap: 8,
                marginBottom: 12,
                alignItems: "center",
              }}
            >
              <input
                className="input"
                style={{ padding: "6px 10px", fontSize: 12.5 }}
                data-testid="caption-find-input"
                placeholder="Find word or typo…"
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
              />
              <input
                className="input"
                style={{ padding: "6px 10px", fontSize: 12.5 }}
                data-testid="caption-replace-input"
                placeholder="Replace with…"
                value={replaceQuery}
                onChange={(e) => setReplaceQuery(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                data-testid="caption-replace-all-btn"
                disabled={!findQuery.trim()}
                onClick={handleFindReplaceAll}
              >
                Replace All
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="merge-subwords-btn"
                title="Collapse Whisper subword fragments into whole spoken words"
                onClick={handleMergeSubwords}
              >
                Merge Subwords
              </button>
              <button
                type="button"
                className="btn btn-cyan btn-sm"
                onClick={handleInsertCue}
              >
                + Word
              </button>
            </div>

            {/* Selected Word Precision Inspector */}
            {activeCue && (
              <div
                data-testid="selected-cue-inspector"
                style={{
                  padding: 12,
                  borderRadius: 12,
                  background: "var(--bg-card)",
                  border: "1px solid rgba(244, 193, 93, 0.35)",
                  marginBottom: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--accent-amber)" }}>
                    EDITING CUE #{selectedCueIdx + 1} · {fmtSec(activeCue.startMs / 1000)} → {fmtSec(activeCue.endMs / 1000)}
                  </span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleSplitCue}
                    >
                      Split
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={selectedCueIdx >= captions.length - 1}
                      onClick={handleMergeWithNext}
                    >
                      Merge Next
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={captions.length <= 1}
                      onClick={handleDeleteCue}
                    >
                      Delete
                    </button>
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: 10 }}>
                  <div>
                    <div className="field-label">
                      <span>Spoken Word / Token</span>
                    </div>
                    <input
                      className="input"
                      data-testid="caption-word-text-input"
                      value={activeCue.text.trimStart()}
                      onChange={(e) => handleCueTextChange(e.target.value)}
                    />
                  </div>
                  <div>
                    <div className="field-label">
                      <span>Start (ms)</span>
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleNudgeCue("startMs", -50)}
                      >
                        -50
                      </button>
                      <input
                        type="number"
                        className="input"
                        style={{ padding: "5px 7px", fontFamily: "var(--font-mono)", fontSize: 12 }}
                        value={activeCue.startMs}
                        onChange={(e) => {
                          const val = Math.max(0, Math.round(Number(e.target.value) || 0));
                          updateCue(selectedCueIdx, (prev) => ({
                            ...prev,
                            startMs: Math.min(val, prev.endMs - 60),
                          }));
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleNudgeCue("startMs", 50)}
                      >
                        +50
                      </button>
                    </div>
                  </div>
                  <div>
                    <div className="field-label">
                      <span>End (ms)</span>
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleNudgeCue("endMs", -50)}
                      >
                        -50
                      </button>
                      <input
                        type="number"
                        className="input"
                        style={{ padding: "5px 7px", fontFamily: "var(--font-mono)", fontSize: 12 }}
                        value={activeCue.endMs}
                        onChange={(e) => {
                          const val = Math.round(Number(e.target.value) || 0);
                          updateCue(selectedCueIdx, (prev) => ({
                            ...prev,
                            endMs: Math.max(prev.startMs + 60, val),
                          }));
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleNudgeCue("endMs", 50)}
                      >
                        +50
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Filter Chips */}
            <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
              <button
                type="button"
                className={`filter-chip ${windowOnly ? "active" : ""}`}
                onClick={() => setWindowOnly(true)}
              >
                Active Trim Window Only
              </button>
              <button
                type="button"
                className={`filter-chip ${!windowOnly ? "active" : ""}`}
                onClick={() => setWindowOnly(false)}
              >
                All Transcript Cues ({captions.length})
              </button>
            </div>

            {/* Clickable Word Chip Cloud */}
            <div
              data-testid="caption-word-chips"
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 6,
                maxHeight: 240,
                overflowY: "auto",
                padding: 10,
                borderRadius: 11,
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {visibleCues.map(({ cue, index, inWindow }) => {
                const isSelected = index === selectedCueIdx;
                const isPlaying =
                  currentMs >= cue.startMs && currentMs < cue.endMs;
                return (
                  <button
                    key={`${index}-${cue.startMs}`}
                    type="button"
                    data-testid={`caption-chip-${index}`}
                    className={`word-chip ${isSelected ? "selected" : ""} ${isPlaying ? "playing" : ""} ${!inWindow ? "outside" : ""}`}
                    onClick={() => {
                      setSelectedCueIdx(index);
                      seekToSeconds(cue.startMs / 1000);
                    }}
                  >
                    <span>{cue.text.trim()}</span>
                    <span className="word-chip-ts">
                      {(cue.startMs / 1000).toFixed(1)}s
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Panel 3: Copy & Template Overrides */}
          <section className="panel">
            <div className="panel-title">
              <span>Clip Metadata &amp; Broadcast Template</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 10, marginBottom: 10 }}>
              <div>
                <div className="field-label">
                  <span>Episode / Clip Title</span>
                </div>
                <input
                  className="input"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setDirty(true);
                  }}
                />
              </div>
              <div>
                <div className="field-label">
                  <span>Eyebrow Badge</span>
                </div>
                <input
                  className="input"
                  value={subtitle}
                  onChange={(e) => {
                    setSubtitle(e.target.value);
                    setDirty(true);
                  }}
                />
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
              <div>
                <div className="field-label">
                  <span>Template Family</span>
                </div>
                <select
                  className="select"
                  value={templateId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setTemplateId(nextId);
                    const found = templates.find((t) => t.id === nextId);
                    if (found) setVariationId(found.defaultVariationId);
                    setDirty(true);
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
                  value={variationId}
                  onChange={(e) => {
                    setVariationId(e.target.value);
                    setDirty(true);
                  }}
                >
                  {(selectedTemplate?.variations ?? []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="field-label">
                  <span>Brand Kit Override</span>
                </div>
                <select
                  className="select"
                  data-testid="editor-brand-kit-select"
                  value={brandKitId ?? ""}
                  onChange={(e) => {
                    setBrandKitId(e.target.value || null);
                    setDirty(true);
                  }}
                >
                  <option value="">Template Default</option>
                  {brandKits.map((k) => (
                    <option key={k.brandKitId} value={k.brandKitId}>
                      {k.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>
        </div>

        {/* Right Sticky Column: Live @remotion/player Broadcast Monitor */}
        <section
          className="panel"
          style={{
            position: "sticky",
            top: 76,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 12,
            padding: 18,
          }}
        >
          <div className="panel-title" style={{ width: "100%", marginBottom: 4 }}>
            <span>Live Trimmed Preview</span>
            <span className="status-pill status-approved">
              {fmtSec(currentFrame / FPS)}
            </span>
          </div>

          <div
            data-testid="editor-live-player"
            style={{
              width: 320,
              maxWidth: "100%",
              aspectRatio: "9 / 16",
              borderRadius: 24,
              overflow: "hidden",
              border: "1px solid var(--border-strong)",
              boxShadow: "0 24px 68px rgba(0, 0, 0, 0.65)",
              background: "#000",
            }}
          >
            <Player
              ref={playerRef}
              key={`${activeProject.projectId}:${selectedVariation?.compositionId}:${selectedVariation?.preset}`}
              component={component as React.ComponentType<Record<string, unknown>>}
              inputProps={inputProps as Record<string, unknown>}
              durationInFrames={totalFrames}
              inFrame={inFrame}
              outFrame={outFrame}
              initialFrame={inFrame}
              fps={FPS}
              compositionWidth={1080}
              compositionHeight={1920}
              controls
              loop
              style={{ width: "100%", height: "100%" }}
            />
          </div>

          <div
            style={{
              width: "100%",
              display: "flex",
              justifyContent: "space-between",
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              color: "var(--text-muted)",
            }}
          >
            <span>IN {fmtSec(trimStart)}</span>
            <span>SPAN {clipLength.toFixed(2)}s</span>
            <span>OUT {fmtSec(trimEnd)}</span>
          </div>
        </section>
      </div>
    </div>
  );
};
