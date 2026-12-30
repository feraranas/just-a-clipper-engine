import { Audio } from "@remotion/media";
import React, { useMemo } from "react";
import {
  AbsoluteFill,
  Easing,
  Img,
  Interactive,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import {
  BROADCAST_FONT_MONO,
  BROADCAST_FONT_SANS,
  BrandHandleBadge,
  IG_REELS_SAFE_ZONE,
  SafeZoneOverlay,
  findActiveCaptionPage,
  findActiveWordIndex,
  formatTimecode,
  groupCaptionPages,
  hexToRgba,
  mergeCaptionWords,
  pickContrastText,
  resolveBrandFont,
  useAudioFrequencyBands,
  type BroadcastAudiogramProps,
} from "./shared";

type EditorialPalette = {
  bg: string;
  backdropOverlay: string;
  cardBg: string;
  cardBorder: string;
  eyebrow: string;
  title: string;
  muted: string;
  captionPast: string;
  captionUpcoming: string;
  activePillBg: string;
  activePillText: string;
  activeGlow: string;
  barStart: string;
  barEnd: string;
  trackBg: string;
  trackFill: string;
};

export const EDITORIAL_KINETIC_PRESETS: Record<string, EditorialPalette> = {
  "obsidian-gold": {
    bg: "#0b0c10",
    backdropOverlay:
      "linear-gradient(180deg, rgba(11,12,16,0.72) 0%, rgba(11,12,16,0.88) 46%, rgba(11,12,16,0.96) 100%)",
    cardBg: "rgba(22, 25, 34, 0.78)",
    cardBorder: "rgba(244, 193, 93, 0.28)",
    eyebrow: "#f4c15d",
    title: "#f8f6f0",
    muted: "#9aa4b8",
    captionPast: "rgba(248, 246, 240, 0.86)",
    captionUpcoming: "rgba(248, 246, 240, 0.36)",
    activePillBg: "#f4c15d",
    activePillText: "#121318",
    activeGlow: "0 10px 34px rgba(244, 193, 93, 0.34)",
    barStart: "#f4c15d",
    barEnd: "#fb923c",
    trackBg: "rgba(255, 255, 255, 0.14)",
    trackFill: "#f4c15d",
  },
  "paper-editorial": {
    bg: "#f5efe4",
    backdropOverlay:
      "linear-gradient(180deg, rgba(245,239,228,0.84) 0%, rgba(245,239,228,0.92) 48%, rgba(245,239,228,0.97) 100%)",
    cardBg: "rgba(255, 252, 246, 0.9)",
    cardBorder: "rgba(25, 23, 20, 0.14)",
    eyebrow: "#c8553d",
    title: "#191714",
    muted: "#6b6359",
    captionPast: "rgba(25, 23, 20, 0.9)",
    captionUpcoming: "rgba(25, 23, 20, 0.34)",
    activePillBg: "#c8553d",
    activePillText: "#fffaf2",
    activeGlow: "0 10px 28px rgba(200, 85, 61, 0.28)",
    barStart: "#c8553d",
    barEnd: "#191714",
    trackBg: "rgba(25, 23, 20, 0.14)",
    trackFill: "#c8553d",
  },
  "electric-cobalt": {
    bg: "#070d1b",
    backdropOverlay:
      "linear-gradient(180deg, rgba(7,13,27,0.72) 0%, rgba(7,13,27,0.88) 46%, rgba(7,13,27,0.96) 100%)",
    cardBg: "rgba(15, 26, 51, 0.8)",
    cardBorder: "rgba(79, 140, 255, 0.34)",
    eyebrow: "#7dd3fc",
    title: "#f8fafc",
    muted: "#94a3b8",
    captionPast: "rgba(248, 250, 252, 0.88)",
    captionUpcoming: "rgba(248, 250, 252, 0.36)",
    activePillBg: "#4f8cff",
    activePillText: "#ffffff",
    activeGlow: "0 10px 36px rgba(79, 140, 255, 0.45)",
    barStart: "#38bdf8",
    barEnd: "#6366f1",
    trackBg: "rgba(148, 163, 184, 0.22)",
    trackFill: "#4f8cff",
  },
};

export const EditorialKinetic: React.FC<BroadcastAudiogramProps> = ({
  title,
  subtitle = "AUDIOGRAM EDITION",
  audioFileName,
  coverImageFileName,
  captions,
  preset,
  showSafeZone = false,
  brandOverride,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const basePalette =
    EDITORIAL_KINETIC_PRESETS[preset] ??
    EDITORIAL_KINETIC_PRESETS["obsidian-gold"];
  const palette: EditorialPalette = brandOverride
    ? {
        ...basePalette,
        bg: brandOverride.bg ?? basePalette.bg,
        backdropOverlay: brandOverride.bg
          ? `linear-gradient(180deg, ${hexToRgba(brandOverride.bg, 0.74)} 0%, ${hexToRgba(brandOverride.bg, 0.89)} 46%, ${hexToRgba(brandOverride.bg, 0.96)} 100%)`
          : basePalette.backdropOverlay,
        cardBg: brandOverride.surface
          ? hexToRgba(brandOverride.surface, 0.86)
          : basePalette.cardBg,
        cardBorder: brandOverride.accent
          ? hexToRgba(brandOverride.accent, 0.34)
          : basePalette.cardBorder,
        eyebrow: brandOverride.accent ?? basePalette.eyebrow,
        title: brandOverride.text ?? basePalette.title,
        muted: brandOverride.muted ?? basePalette.muted,
        captionPast: brandOverride.text
          ? hexToRgba(brandOverride.text, 0.88)
          : basePalette.captionPast,
        captionUpcoming: brandOverride.text
          ? hexToRgba(brandOverride.text, 0.36)
          : basePalette.captionUpcoming,
        activePillBg: brandOverride.accent ?? basePalette.activePillBg,
        activePillText: brandOverride.accent
          ? pickContrastText(brandOverride.accent)
          : basePalette.activePillText,
        activeGlow: brandOverride.accent
          ? `0 10px 34px ${hexToRgba(brandOverride.accent, 0.38)}`
          : basePalette.activeGlow,
        barStart: brandOverride.accent ?? basePalette.barStart,
        barEnd: brandOverride.text ?? basePalette.barEnd,
        trackFill: brandOverride.accent ?? basePalette.trackFill,
      }
    : basePalette;
  const primaryFont = resolveBrandFont(
    brandOverride?.fontStyle,
    BROADCAST_FONT_SANS,
  );
  const showVisualizer = brandOverride?.showVisualizer ?? true;
  const showProgressBar = brandOverride?.showProgressBar ?? true;

  const audioSrc = audioFileName.startsWith("http") || audioFileName.startsWith("/")
    ? audioFileName
    : staticFile(audioFileName);
  const coverSrc = coverImageFileName.startsWith("http") || coverImageFileName.startsWith("/")
    ? coverImageFileName
    : staticFile(coverImageFileName);

  const bands = useAudioFrequencyBands(audioSrc, 32, 64);

  const pages = useMemo(
    () => groupCaptionPages(mergeCaptionWords(captions ?? []), 7, 42),
    [captions],
  );
  const currentMs = (frame / fps) * 1000;
  const activePage = findActiveCaptionPage(pages, currentMs);
  const activeWordIdx = findActiveWordIndex(activePage?.words ?? [], currentMs);
  const progressRatio = Math.min(
    1,
    Math.max(0, frame / Math.max(1, durationInFrames - 1)),
  );
  const totalSeconds = durationInFrames / fps;
  const currentSeconds = frame / fps;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: palette.bg,
        fontFamily: primaryFont,
        overflow: "hidden",
      }}
    >
      <Audio src={audioSrc} />

      {/* Atmospheric blurred cover backdrop with subtle Ken Burns drift */}
      <AbsoluteFill style={{ overflow: "hidden" }}>
        <Img
          src={coverSrc}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            filter: "blur(48px) saturate(1.25)",
            opacity: 0.42,
            scale: interpolate(frame, [0, Math.max(1, durationInFrames)], [1.14, 1.24], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            }),
          }}
        />
        <AbsoluteFill style={{ background: palette.backdropOverlay }} />
      </AbsoluteFill>

      {/* Safe-zone framed editorial stack */}
      <div
        style={{
          position: "absolute",
          top: IG_REELS_SAFE_ZONE.top + 16,
          left: IG_REELS_SAFE_ZONE.left,
          right: IG_REELS_SAFE_ZONE.right,
          bottom: IG_REELS_SAFE_ZONE.bottom + 18,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
        }}
      >
        {/* Top studio eyebrow & live status */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            marginBottom: 14,
            opacity: interpolate(frame, [0, 12], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            }),
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <div
              style={{
                width: 10,
                height: 10,
                borderRadius: 999,
                flexShrink: 0,
                backgroundColor: palette.eyebrow,
                boxShadow: `0 0 14px ${palette.eyebrow}`,
              }}
            />
            <span
              style={{
                fontFamily: BROADCAST_FONT_MONO,
                fontSize: brandOverride?.handle ? 17 : 20,
                fontWeight: 700,
                letterSpacing: brandOverride?.handle ? 2 : 3,
                color: palette.eyebrow,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {subtitle.toUpperCase()}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexShrink: 0 }}>
            <BrandHandleBadge
              handle={brandOverride?.handle}
              logoSrc={brandOverride?.logoSrc}
              accentColor={palette.eyebrow}
              textColor={palette.title}
              surfaceColor={palette.cardBg}
            />
            <span
              style={{
                fontFamily: BROADCAST_FONT_MONO,
                fontSize: 18,
                fontWeight: 600,
                color: palette.muted,
                whiteSpace: "nowrap",
              }}
            >
              {formatTimecode(currentSeconds)} / {formatTimecode(totalSeconds)}
            </span>
          </div>
        </div>

        {/* Frosted glass Episode Card */}
        <Interactive.Div
          name="Episode Header Card"
          style={{
            display: "flex",
            flexDirection: "row",
            alignItems: "center",
            gap: 28,
            padding: 26,
            borderRadius: 28,
            background: palette.cardBg,
            border: `1.5px solid ${palette.cardBorder}`,
            boxShadow: "0 24px 64px rgba(0, 0, 0, 0.28)",
            opacity: interpolate(frame, [0, 16], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: Easing.bezier(0.16, 1, 0.3, 1),
            }),
            translate: interpolate(frame, [0, 16], ["0px 18px", "0px 0px"], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: Easing.bezier(0.16, 1, 0.3, 1),
            }),
          }}
        >
          <Img
            src={coverSrc}
            style={{
              width: 156,
              height: 156,
              borderRadius: 20,
              objectFit: "cover",
              flexShrink: 0,
              border: `1.5px solid ${palette.cardBorder}`,
            }}
          />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                fontFamily: BROADCAST_FONT_MONO,
                fontSize: 17,
                fontWeight: 700,
                letterSpacing: 2.5,
                color: palette.eyebrow,
                marginBottom: 10,
              }}
            >
              NOW PLAYING
            </div>
            <div
              style={{
                fontSize: 33,
                fontWeight: 800,
                lineHeight: 1.18,
                color: palette.title,
                overflowWrap: "anywhere",
              }}
            >
              {title.length > 96 ? `${title.slice(0, 95)}…` : title}
            </div>
          </div>
        </Interactive.Div>

        {/* Kinetic Word-Pop Caption Stage */}
        <Interactive.Div
          name="Kinetic Captions"
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-start",
            padding: "24px 4px",
          }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "16px 14px",
              width: "100%",
            }}
          >
            {(activePage?.words ?? []).map((word, idx) => {
              const isActive = idx === activeWordIdx;
              const isPast = activeWordIdx >= 0 && idx < activeWordIdx;
              const wordStartFrame = (word.startMs / 1000) * fps;
              const pop = isActive
                ? interpolate(
                    frame - wordStartFrame,
                    [0, 6],
                    [0.92, 1.05],
                    {
                      extrapolateLeft: "clamp",
                      extrapolateRight: "clamp",
                      easing: Easing.spring({ damping: 14, stiffness: 220 }),
                    },
                  )
                : 1;
              return (
                <span
                  key={`${word.startMs}-${idx}`}
                  style={{
                    fontSize: 56,
                    fontWeight: 800,
                    lineHeight: 1.22,
                    letterSpacing: -0.6,
                    padding: isActive ? "6px 18px" : "6px 4px",
                    borderRadius: 16,
                    backgroundColor: isActive
                      ? palette.activePillBg
                      : "transparent",
                    color: isActive
                      ? palette.activePillText
                      : isPast
                        ? palette.captionPast
                        : palette.captionUpcoming,
                    boxShadow: isActive ? palette.activeGlow : "none",
                    scale: pop,
                    display: "inline-block",
                  }}
                >
                  {word.text}
                </span>
              );
            })}
          </div>
        </Interactive.Div>

        {/* Audio-Reactive Multi-Bar Spectrum & Progress */}
        {(showVisualizer || showProgressBar) && (
          <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
            {showVisualizer && (
              <div
                style={{
                  height: 150,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  padding: "0 4px",
                }}
              >
                {bands.map((value, i) => {
                  const shaped = Math.min(1, Math.sqrt(Math.max(0, value)) * 1.45);
                  const height = Math.max(14, Math.round(14 + shaped * 128));
                  const barOpacity = 0.45 + 0.55 * shaped;
                  return (
                    <div
                      key={i}
                      style={{
                        flex: 1,
                        height,
                        borderRadius: 999,
                        background: `linear-gradient(180deg, ${palette.barStart} 0%, ${palette.barEnd} 100%)`,
                        opacity: barOpacity,
                      }}
                    />
                  );
                })}
              </div>
            )}

            {showProgressBar && (
              <div
                style={{
                  height: 8,
                  borderRadius: 999,
                  backgroundColor: palette.trackBg,
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${(progressRatio * 100).toFixed(2)}%`,
                    height: "100%",
                    borderRadius: 999,
                    backgroundColor: palette.trackFill,
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {showSafeZone && <SafeZoneOverlay />}
    </AbsoluteFill>
  );
};
