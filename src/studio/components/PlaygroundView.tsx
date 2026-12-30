import type { Caption } from "@remotion/captions";
import { Player } from "@remotion/player";
import React, { useMemo, useState } from "react";
import { AudiogramBasic } from "../../Audiogram/Main";
import { EditorialKinetic } from "../../templates/broadcast/EditorialKinetic";
import { QuoteCinema } from "../../templates/broadcast/QuoteCinema";
import { WaveRibbon } from "../../templates/broadcast/WaveRibbon";
import { classicDefaults } from "../../templates/catalog.mjs";
import {
  brandKitToOverride,
  studioApi,
  type StudioBrandKit,
  type TemplateInfo,
} from "../api";

type Props = {
  templates: TemplateInfo[];
  brandKits: StudioBrandKit[];
  sampleCaptions: Caption[];
  initialTitle?: string;
  initialSubtitle?: string;
  audioUrl?: string;
  coverUrl?: string;
  onToast: (message: string, kind?: "success" | "error") => void;
  onJobStarted: () => void;
};

export const PlaygroundView: React.FC<Props> = ({
  templates,
  brandKits,
  sampleCaptions,
  initialTitle,
  initialSubtitle,
  audioUrl,
  coverUrl,
  onToast,
  onJobStarted,
}) => {
  const [templateId, setTemplateId] = useState("editorial-kinetic");
  const [variationId, setVariationId] = useState("obsidian-gold");
  const [brandKitId, setBrandKitId] = useState<string>("");
  const [title, setTitle] = useState(
    initialTitle ?? "Ep 550 - Supper Club × Remotion React",
  );
  const [subtitle, setSubtitle] = useState(initialSubtitle ?? "CLIPPER STUDIO");
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [durationSeconds, setDurationSeconds] = useState(4);
  const [matrixChoices, setMatrixChoices] = useState<string[]>([
    "editorial-kinetic:obsidian-gold",
    "quote-cinema:midnight-neon",
    "wave-ribbon:aurora",
  ]);
  const [busy, setBusy] = useState(false);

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
    if (selectedVariation?.compositionId === "AudiogramBasic") {
      return {
        ...classicDefaults,
        title,
        audioFileName: "dialogue.wav",
        captionsFileName: "captions.json",
        coverImageFileName: "podcast-cover.jpeg",
        captions: sampleCaptions,
      };
    }
    return {
      title,
      subtitle,
      audioFileName: audioUrl ?? "/api/studio/sample-assets/dialogue.wav",
      captionsFileName: "captions.json",
      coverImageFileName: coverUrl ?? "/api/studio/sample-assets/podcast-cover.jpeg",
      captions: sampleCaptions,
      preset: selectedVariation?.preset ?? "obsidian-gold",
      showSafeZone,
      ...(brandOverride ? { brandOverride } : {}),
    };
  }, [
    selectedVariation?.compositionId,
    selectedVariation?.preset,
    title,
    subtitle,
    audioUrl,
    coverUrl,
    sampleCaptions,
    showSafeZone,
    brandOverride,
  ]);

  const toggleMatrixChoice = (key: string) => {
    setMatrixChoices((prev) => {
      if (prev.includes(key)) return prev.filter((k) => k !== key);
      if (prev.length >= 4) return prev;
      return [...prev, key];
    });
  };

  const handleRenderSingle = async () => {
    if (!selectedTemplate || !selectedVariation) return;
    setBusy(true);
    try {
      await studioApi.renderSample({
        templateId: selectedTemplate.id,
        variationId: selectedVariation.id,
        title,
        durationSeconds,
        brandKitId: brandKitId || null,
      });
      onToast(
        `Queued live render: ${selectedTemplate.label} (${selectedVariation.label}).`,
        "success",
      );
      onJobStarted();
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Render failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleRenderMatrix = async () => {
    if (matrixChoices.length === 0) return;
    setBusy(true);
    try {
      const selections = matrixChoices.map((key) => {
        const [tId, vId] = key.split(":");
        return { templateId: tId, variationId: vId };
      });
      await studioApi.renderMatrix({
        title,
        selections,
        durationSeconds,
        brandKitId: brandKitId || null,
      });
      onToast(
        `Launched A/B Matrix Render (${selections.length} variations) — watch SSE feed.`,
        "success",
      );
      onJobStarted();
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Matrix failed", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="view-header">
        <div>
          <h1 className="view-title">Broadcast Template Playground</h1>
          <p className="view-subtitle">
            Scrub real Remotion compositions live in your browser via <code>@remotion/player</code>, test Instagram Reels safe zones, and render MP4s straight to the approval queue.
          </p>
        </div>
        <button
          type="button"
          className={`btn btn-sm ${showSafeZone ? "btn-danger" : ""}`}
          data-testid="playground-safezone-btn"
          onClick={() => setShowSafeZone((v) => !v)}
        >
          {showSafeZone ? "IG Safe-Zone HUD: ON" : "IG Safe-Zone HUD: OFF"}
        </button>
      </div>

      <div className="playground-grid">
        {/* Left Controls */}
        <section style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="panel">
            <div className="panel-title">
              <span>Template &amp; Theme Preset</span>
              <span>{templates.length} families</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {templates.map((tmpl) => (
                <div key={tmpl.id}>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      marginBottom: 6,
                      color:
                        tmpl.id === templateId
                          ? "var(--accent-amber)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {tmpl.name}
                  </div>
                  <div className="swatch-grid">
                    {tmpl.variations.map((v) => {
                      const active =
                        tmpl.id === templateId && v.id === variationId;
                      return (
                        <button
                          key={`${tmpl.id}:${v.id}`}
                          type="button"
                          data-testid={`preset-${tmpl.id}-${v.id}`}
                          className={`swatch-card ${active ? "active" : ""}`}
                          onClick={() => {
                            setTemplateId(tmpl.id);
                            setVariationId(v.id);
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                            }}
                          >
                            <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                              {v.label}
                            </span>
                            <div className="swatch-dots">
                              <span
                                className="swatch-dot"
                                style={{ background: v.theme.bg }}
                              />
                              <span
                                className="swatch-dot"
                                style={{ background: v.theme.accent }}
                              />
                            </div>
                          </div>
                          <span
                            style={{
                              fontSize: 11,
                              color: "var(--text-muted)",
                              lineHeight: 1.3,
                            }}
                          >
                            {v.description}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="panel">
            <div className="panel-title">
              <span>Live Copy &amp; Render Export</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div>
                <div className="field-label">
                  <span>Apply Saved Brand Kit</span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>
                    {brandKits.length} saved
                  </span>
                </div>
                <select
                  className="select"
                  data-testid="playground-brand-kit-select"
                  value={brandKitId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setBrandKitId(id);
                    const kit = brandKits.find((k) => k.brandKitId === id);
                    if (kit) {
                      setTemplateId(kit.defaultTemplateSelection.templateId);
                      setVariationId(kit.defaultTemplateSelection.variationId);
                    }
                  }}
                >
                  <option value="">Template Default Palette</option>
                  {brandKits.map((k) => (
                    <option key={k.brandKitId} value={k.brandKitId}>
                      {k.name} ({k.handle || k.fontStyle})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="field-label">
                  <span>Episode / Clip Title</span>
                </div>
                <input
                  className="input"
                  data-testid="playground-title-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div>
                <div className="field-label">
                  <span>Eyebrow Label</span>
                </div>
                <input
                  className="input"
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                />
              </div>
              <div>
                <div className="field-label">
                  <span>Export Clip Length</span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>
                    {durationSeconds}s ({durationSeconds * 30} frames)
                  </span>
                </div>
                <select
                  className="select"
                  value={durationSeconds}
                  onChange={(e) => setDurationSeconds(Number(e.target.value))}
                >
                  <option value={3}>3 seconds (fast preview render)</option>
                  <option value={4}>4 seconds</option>
                  <option value={6}>6 seconds</option>
                </select>
              </div>

              <button
                type="button"
                className="btn btn-primary"
                data-testid="render-sample-btn"
                disabled={busy}
                onClick={() => void handleRenderSingle()}
              >
                Render Real MP4 to Approval Queue
              </button>
            </div>
          </div>

          <div className="panel">
            <div className="panel-title">
              <span>Batch A/B Matrix Render</span>
              <span>{matrixChoices.length} / 4 selected</span>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
              {templates.flatMap((t) =>
                t.variations.map((v) => {
                  const key = `${t.id}:${v.id}`;
                  const checked = matrixChoices.includes(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`filter-chip ${checked ? "active" : ""}`}
                      onClick={() => toggleMatrixChoice(key)}
                    >
                      {checked ? "✓ " : "+ "}
                      {t.label} · {v.label}
                    </button>
                  );
                }),
              )}
            </div>
            <button
              type="button"
              className="btn btn-cyan"
              style={{ width: "100%" }}
              disabled={busy || matrixChoices.length === 0}
              onClick={() => void handleRenderMatrix()}
            >
              Render {matrixChoices.length}-Variation Matrix for A/B Compare
            </button>
          </div>
        </section>

        {/* Right Live Remotion Player Stage */}
        <section
          className="panel"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 14,
            padding: 22,
          }}
        >
          <div className="panel-title" style={{ width: "100%" }}>
            <span>
              Live Remotion Player · {selectedVariation?.compositionId ?? "EditorialKinetic"}
            </span>
            <span className="status-pill status-optimal">1080×1920 · 30 FPS</span>
          </div>
          <div
            data-testid="live-remotion-player"
            style={{
              width: 360,
              maxWidth: "100%",
              aspectRatio: "9 / 16",
              borderRadius: 26,
              overflow: "hidden",
              border: "1px solid var(--border-strong)",
              boxShadow: "0 28px 80px rgba(0, 0, 0, 0.65)",
              background: "#000",
            }}
          >
            <Player
              key={`${selectedVariation?.compositionId}:${selectedVariation?.preset}`}
              component={component as React.ComponentType<Record<string, unknown>>}
              inputProps={inputProps as Record<string, unknown>}
              durationInFrames={Math.max(150, durationSeconds * 30 * 3)}
              fps={30}
              compositionWidth={1080}
              compositionHeight={1920}
              initialFrame={120}
              controls
              loop
              style={{ width: "100%", height: "100%" }}
            />
          </div>
          <div
            style={{
              fontSize: 12.5,
              color: "var(--text-secondary)",
              textAlign: "center",
              maxWidth: 460,
            }}
          >
            {selectedTemplate?.description}
          </div>
        </section>
      </div>
    </div>
  );
};
