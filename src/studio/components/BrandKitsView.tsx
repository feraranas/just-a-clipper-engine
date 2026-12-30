import type { Caption } from "@remotion/captions";
import { Player } from "@remotion/player";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { EditorialKinetic } from "../../templates/broadcast/EditorialKinetic";
import { QuoteCinema } from "../../templates/broadcast/QuoteCinema";
import { WaveRibbon } from "../../templates/broadcast/WaveRibbon";
import type { BrandOverride } from "../../templates/broadcast/shared";
import {
  studioApi,
  type StudioBrandKit,
  type TemplateInfo,
} from "../api";

type Props = {
  brandKits: StudioBrandKit[];
  templates: TemplateInfo[];
  sampleCaptions: Caption[];
  onRefresh: () => Promise<void>;
  onJobStarted: () => void;
  onToast: (message: string, kind?: "success" | "error") => void;
};

type DraftKit = {
  brandKitId: string | null;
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
  templateId: string;
  variationId: string;
  logoUrl: string | null;
};

const EMPTY_DRAFT: DraftKit = {
  brandKitId: null,
  name: "New Studio Brand",
  palette: {
    bg: "#0a1019",
    surface: "#152033",
    accent: "#10b981",
    text: "#f8fafc",
    muted: "#94a3b8",
  },
  fontStyle: "sans",
  handle: "@mystudio",
  showProgressBar: true,
  showVisualizer: true,
  templateId: "editorial-kinetic",
  variationId: "obsidian-gold",
  logoUrl: null,
};

const kitToDraft = (kit: StudioBrandKit): DraftKit => ({
  brandKitId: kit.brandKitId,
  name: kit.name,
  palette: { ...kit.palette },
  fontStyle: kit.fontStyle,
  handle: kit.handle,
  showProgressBar: kit.showProgressBar,
  showVisualizer: kit.showVisualizer,
  templateId: kit.defaultTemplateSelection.templateId,
  variationId: kit.defaultTemplateSelection.variationId,
  logoUrl: kit.logoUrl,
});

const fileToBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result ?? "");
      const comma = raw.indexOf(",");
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error("Failed to read logo file"));
    reader.readAsDataURL(file);
  });

export const BrandKitsView: React.FC<Props> = ({
  brandKits,
  templates,
  sampleCaptions,
  onRefresh,
  onJobStarted,
  onToast,
}) => {
  const broadcastTemplates = useMemo(
    () => templates.filter((t) => t.id !== "classic"),
    [templates],
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    brandKits[0]?.brandKitId ?? null,
  );
  const [draft, setDraft] = useState<DraftKit>(
    brandKits[0] ? kitToDraft(brandKits[0]) : EMPTY_DRAFT,
  );
  const [isNewMode, setIsNewMode] = useState(brandKits.length === 0);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [rendering, setRendering] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isNewMode) return;
    if (!selectedId) {
      if (brandKits[0]) {
        setSelectedId(brandKits[0].brandKitId);
        setDraft(kitToDraft(brandKits[0]));
      }
      return;
    }
    const found = brandKits.find((k) => k.brandKitId === selectedId);
    if (found) {
      setDraft(kitToDraft(found));
    }
  }, [brandKits, selectedId, isNewMode]);

  const selectedTemplate =
    broadcastTemplates.find((t) => t.id === draft.templateId) ??
    broadcastTemplates[0];
  const selectedVariation =
    selectedTemplate?.variations.find((v) => v.id === draft.variationId) ??
    selectedTemplate?.variations[0];

  const component = useMemo(() => {
    switch (selectedVariation?.compositionId) {
      case "QuoteCinema":
        return QuoteCinema;
      case "WaveRibbon":
        return WaveRibbon;
      default:
        return EditorialKinetic;
    }
  }, [selectedVariation?.compositionId]);

  const liveBrandOverride: BrandOverride = useMemo(
    () => ({
      bg: draft.palette.bg,
      surface: draft.palette.surface,
      accent: draft.palette.accent,
      text: draft.palette.text,
      muted: draft.palette.muted,
      fontStyle: draft.fontStyle,
      handle: draft.handle || undefined,
      showProgressBar: draft.showProgressBar,
      showVisualizer: draft.showVisualizer,
      ...(draft.logoUrl ? { logoSrc: draft.logoUrl } : {}),
    }),
    [draft],
  );

  const inputProps = useMemo(
    () => ({
      title: `${draft.name} · Broadcast Brand Preview`,
      subtitle: draft.handle ? draft.handle.toUpperCase() : "BRAND KIT STUDIO",
      audioFileName: "/api/studio/sample-assets/dialogue.wav",
      captionsFileName: "captions.json",
      coverImageFileName: "/api/studio/sample-assets/podcast-cover.jpeg",
      captions: sampleCaptions,
      preset: selectedVariation?.preset ?? "obsidian-gold",
      showSafeZone,
      brandOverride: liveBrandOverride,
    }),
    [
      draft.name,
      draft.handle,
      sampleCaptions,
      selectedVariation?.preset,
      showSafeZone,
      liveBrandOverride,
    ],
  );

  const handleStartNew = () => {
    setIsNewMode(true);
    setSelectedId(null);
    setDraft({ ...EMPTY_DRAFT, palette: { ...EMPTY_DRAFT.palette } });
  };

  const handleSelectKit = (kit: StudioBrandKit) => {
    setIsNewMode(false);
    setSelectedId(kit.brandKitId);
    setDraft(kitToDraft(kit));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload = {
        name: draft.name.trim(),
        palette: draft.palette,
        fontStyle: draft.fontStyle,
        handle: draft.handle.trim(),
        showProgressBar: draft.showProgressBar,
        showVisualizer: draft.showVisualizer,
        defaultTemplateSelection: {
          templateId: draft.templateId,
          templateVersion: selectedTemplate?.version ?? "1",
          variationId: selectedVariation?.id ?? draft.variationId,
        },
      };
      const res =
        isNewMode || !draft.brandKitId
          ? await studioApi.createBrandKit(payload)
          : await studioApi.updateBrandKit(draft.brandKitId, payload);
      setIsNewMode(false);
      setSelectedId(res.brandKit.brandKitId);
      setDraft(kitToDraft(res.brandKit));
      await onRefresh();
      onToast(`Saved brand kit "${res.brandKit.name}".`, "success");
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Failed to save brand kit",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!draft.brandKitId) return;
    setDeleting(true);
    try {
      await studioApi.deleteBrandKit(draft.brandKitId);
      const remaining = brandKits.filter(
        (k) => k.brandKitId !== draft.brandKitId,
      );
      setSelectedId(remaining[0]?.brandKitId ?? null);
      setIsNewMode(remaining.length === 0);
      if (remaining[0]) setDraft(kitToDraft(remaining[0]));
      else setDraft({ ...EMPTY_DRAFT, palette: { ...EMPTY_DRAFT.palette } });
      await onRefresh();
      onToast("Deleted brand kit.", "success");
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Failed to delete brand kit",
        "error",
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleLogoFile = async (file: File | null) => {
    if (!file || !draft.brandKitId) return;
    setUploadingLogo(true);
    try {
      const base64Data = await fileToBase64(file);
      const res = await studioApi.uploadBrandKitLogo(draft.brandKitId, {
        filename: file.name,
        base64Data,
      });
      setDraft(kitToDraft(res.brandKit));
      await onRefresh();
      onToast(`Uploaded brand logo (${file.name}).`, "success");
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Logo upload failed",
        "error",
      );
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleRenderBranded = async () => {
    if (!draft.brandKitId) {
      onToast("Save the brand kit first before rendering an MP4.", "error");
      return;
    }
    setRendering(true);
    try {
      await studioApi.renderSample({
        templateId: draft.templateId,
        variationId: selectedVariation?.id ?? draft.variationId,
        title: `${draft.name} · Branded Sample Reel`,
        durationSeconds: 4,
        brandKitId: draft.brandKitId,
      });
      onToast(`Queued branded MP4 render with "${draft.name}".`, "success");
      onJobStarted();
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Branded render failed",
        "error",
      );
    } finally {
      setRendering(false);
    }
  };

  const updatePalette = (
    key: keyof DraftKit["palette"],
    value: string,
  ) => {
    setDraft((prev) => ({
      ...prev,
      palette: { ...prev.palette, [key]: value },
    }));
  };

  return (
    <div>
      <div className="view-header">
        <div>
          <h1 className="view-title">Custom Brand Kits &amp; Saved Presets</h1>
          <p className="view-subtitle">
            Build reusable broadcast identities with custom palettes, typography pairs, <code>@handle</code> watermarks, and logos—rendered deterministically inside Remotion.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            className={`btn btn-sm ${showSafeZone ? "btn-danger" : ""}`}
            style={{ whiteSpace: "nowrap" }}
            onClick={() => setShowSafeZone((v) => !v)}
          >
            {showSafeZone ? "Safe-Zone: ON" : "Safe-Zone: OFF"}
          </button>
          <button
            type="button"
            className="btn btn-cyan btn-sm"
            style={{ whiteSpace: "nowrap" }}
            data-testid="new-brand-kit-btn"
            onClick={handleStartNew}
          >
            + New Brand Kit
          </button>
        </div>
      </div>

      <div className="brand-kits-grid">
        {/* Column 1: Saved Brand Kits Shelf */}
        <section className="panel" data-testid="brand-kits-list">
          <div className="panel-title">
            <span>Saved Kits</span>
            <span>{brandKits.length}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {brandKits.map((kit) => {
              const active = !isNewMode && kit.brandKitId === selectedId;
              return (
                <button
                  key={kit.brandKitId}
                  type="button"
                  data-testid={`brand-kit-card-${kit.brandKitId}`}
                  className={`queue-card ${active ? "selected" : ""}`}
                  onClick={() => handleSelectKit(kit)}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <span className="queue-card-title">{kit.name}</span>
                    <div className="swatch-dots">
                      <span
                        className="swatch-dot"
                        style={{ background: kit.palette.bg }}
                      />
                      <span
                        className="swatch-dot"
                        style={{ background: kit.palette.accent }}
                      />
                      <span
                        className="swatch-dot"
                        style={{ background: kit.palette.text }}
                      />
                    </div>
                  </div>
                  <div className="queue-card-meta">
                    <span>{kit.handle || "No handle"}</span>
                    <span>{kit.fontStyle.toUpperCase()}</span>
                  </div>
                </button>
              );
            })}
            {brandKits.length === 0 && (
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Create your first Brand Kit on the right.
              </div>
            )}
          </div>
        </section>

        {/* Column 2: Brand Identity Controls */}
        <section className="panel" data-testid="brand-kit-editor">
          <div className="panel-title">
            <span>{isNewMode ? "Create Brand Kit" : "Edit Brand Kit"}</span>
            <span className="status-pill status-approved">
              {draft.fontStyle}
            </span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 10 }}>
              <div>
                <div className="field-label">
                  <span>Brand Kit Name</span>
                </div>
                <input
                  className="input"
                  data-testid="brand-kit-name-input"
                  value={draft.name}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, name: e.target.value }))
                  }
                />
              </div>
              <div>
                <div className="field-label">
                  <span>@Handle Watermark</span>
                </div>
                <input
                  className="input"
                  data-testid="brand-kit-handle-input"
                  placeholder="@yourshow"
                  value={draft.handle}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, handle: e.target.value }))
                  }
                />
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
              <div>
                <div className="field-label">
                  <span>Typography</span>
                </div>
                <select
                  className="select"
                  data-testid="brand-kit-font-select"
                  value={draft.fontStyle}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      fontStyle: e.target.value as "sans" | "serif" | "mono",
                    }))
                  }
                >
                  <option value="sans">Modern Sans</option>
                  <option value="serif">Editorial Serif</option>
                  <option value="mono">Swiss Mono</option>
                </select>
              </div>
              <div>
                <div className="field-label">
                  <span>Default Template</span>
                </div>
                <select
                  className="select"
                  value={draft.templateId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const found = broadcastTemplates.find((t) => t.id === nextId);
                    setDraft((p) => ({
                      ...p,
                      templateId: nextId,
                      variationId: found?.defaultVariationId ?? p.variationId,
                    }));
                  }}
                >
                  {broadcastTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="field-label">
                  <span>Base Preset</span>
                </div>
                <select
                  className="select"
                  value={draft.variationId}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, variationId: e.target.value }))
                  }
                >
                  {(selectedTemplate?.variations ?? []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* 5 Color Palette Pickers */}
            <div>
              <div className="field-label">
                <span>Brand Color Palette (Hex)</span>
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(5, 1fr)",
                  gap: 8,
                }}
              >
                {(
                  [
                    ["bg", "Canvas"],
                    ["surface", "Card"],
                    ["accent", "Accent"],
                    ["text", "Text"],
                    ["muted", "Muted"],
                  ] as const
                ).map(([key, label]) => (
                  <div
                    key={key}
                    style={{
                      background: "var(--bg-card)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: 10,
                      padding: 7,
                      display: "flex",
                      flexDirection: "column",
                      gap: 5,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 10,
                        color: "var(--text-muted)",
                        textTransform: "uppercase",
                      }}
                    >
                      {label}
                    </span>
                    <input
                      type="color"
                      value={
                        /^#[0-9a-fA-F]{6}$/.test(draft.palette[key])
                          ? draft.palette[key]
                          : "#000000"
                      }
                      onChange={(e) => updatePalette(key, e.target.value)}
                      style={{
                        width: "100%",
                        height: 28,
                        border: "none",
                        borderRadius: 6,
                        background: "transparent",
                        cursor: "pointer",
                      }}
                    />
                    <input
                      className="input"
                      data-testid={`brand-kit-${key}-input`}
                      style={{
                        padding: "4px 6px",
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                      }}
                      value={draft.palette[key]}
                      onChange={(e) => updatePalette(key, e.target.value)}
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Visual Element Toggles */}
            <div style={{ display: "flex", gap: 10 }}>
              <label
                style={{
                  flex: 1,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "9px 11px",
                  borderRadius: 10,
                  background: "var(--bg-card)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: 12.5,
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={draft.showVisualizer}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, showVisualizer: e.target.checked }))
                  }
                />
                <span>Audio-Reactive Visualizer</span>
              </label>
              <label
                style={{
                  flex: 1,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "9px 11px",
                  borderRadius: 10,
                  background: "var(--bg-card)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: 12.5,
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={draft.showProgressBar}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      showProgressBar: e.target.checked,
                    }))
                  }
                />
                <span>Bottom Progress Bar</span>
              </label>
            </div>

            {/* Custom Brand Logo Upload */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                padding: "10px 12px",
                borderRadius: 10,
                background: "var(--bg-input)",
                border: "1px dashed var(--border-strong)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {draft.logoUrl ? (
                  <img
                    src={draft.logoUrl}
                    alt="Brand logo"
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 8,
                      objectFit: "cover",
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 8,
                      background: "var(--bg-card)",
                      display: "grid",
                      placeItems: "center",
                      fontSize: 11,
                      color: "var(--text-muted)",
                    }}
                  >
                    PNG
                  </div>
                )}
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                    Custom Brand Mark / Logo
                  </div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {draft.brandKitId
                      ? "PNG, JPEG, or WebP (max 5 MB) — rendered inside IG safe zone"
                      : "Save this brand kit first to attach a custom logo"}
                  </div>
                </div>
              </div>
              <input
                ref={logoInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp"
                style={{ display: "none" }}
                onChange={(e) =>
                  void handleLogoFile(e.target.files?.[0] ?? null)
                }
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={!draft.brandKitId || uploadingLogo}
                onClick={() => logoInputRef.current?.click()}
              >
                {uploadingLogo ? "Uploading…" : "Upload Logo"}
              </button>
            </div>

            {/* Save / Delete / Render Actions */}
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="save-brand-kit-btn"
                style={{ flex: 1 }}
                disabled={saving || !draft.name.trim()}
                onClick={() => void handleSave()}
              >
                {saving
                  ? "Saving…"
                  : isNewMode
                    ? "Create Brand Kit"
                    : "Save Brand Kit"}
              </button>
              <button
                type="button"
                className="btn btn-cyan"
                data-testid="render-branded-sample-btn"
                disabled={rendering || !draft.brandKitId}
                onClick={() => void handleRenderBranded()}
              >
                {rendering ? "Queueing…" : "Render Branded MP4"}
              </button>
              {!isNewMode && draft.brandKitId && (
                <button
                  type="button"
                  className="btn btn-danger"
                  data-testid="delete-brand-kit-btn"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                >
                  Delete
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Column 3: Live Branded @remotion/player Preview */}
        <section
          className="panel"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 12,
            padding: 18,
          }}
        >
          <div className="panel-title" style={{ width: "100%", marginBottom: 2 }}>
            <span>Live Branded Preview</span>
            <span className="status-pill status-optimal">
              {selectedVariation?.compositionId ?? "EditorialKinetic"}
            </span>
          </div>
          <div
            data-testid="brand-kit-live-player"
            style={{
              width: 318,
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
              key={`${selectedVariation?.compositionId}:${selectedVariation?.preset}`}
              component={component as React.ComponentType<Record<string, unknown>>}
              inputProps={inputProps as Record<string, unknown>}
              durationInFrames={360}
              initialFrame={90}
              fps={30}
              compositionWidth={1080}
              compositionHeight={1920}
              controls
              loop
              style={{ width: "100%", height: "100%" }}
            />
          </div>
        </section>
      </div>
    </div>
  );
};
