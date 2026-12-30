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
  BROADCAST_FONT_SERIF,
  BrandHandleBadge,
  IG_REELS_SAFE_ZONE,
  SafeZoneOverlay,
  findActiveCaptionPage,
  findActiveWordIndex,
  formatTimecode,
  groupCaptionPages,
  hexToRgba,
  mergeCaptionWords,
  resolveBrandFont,
  useAudioFrequencyBands,
  type BroadcastAudiogramProps,
} from "./shared";

type CinemaPalette = {
  bg: string;
  spotlight: string;
  ringPrimary: string;
  ringSecondary: string;
  quoteMark: string;
  kicker: string;
  title: string;
  wordActive: string;
  wordActiveGlow: string;
  wordPast: string;
  wordUpcoming: string;
  border: string;
  barColor: string;
};

export const QUOTE_CINEMA_PRESETS: Record<string, CinemaPalette> = {
  "midnight-neon": {
    bg: "#07080d",
    spotlight:
      "radial-gradient(circle at 46% 30%, rgba(56, 189, 248, 0.22) 0%, rgba(167, 139, 250, 0.12) 34%, rgba(7, 8, 13, 0.98) 76%)",
    ringPrimary: "#38bdf8",
    ringSecondary: "#a78bfa",
    quoteMark: "rgba(56, 189, 248, 0.34)",
    kicker: "#7dd3fc",
    title: "#f1f5f9",
    wordActive: "#ffffff",
    wordActiveGlow: "0 0 28px rgba(56, 189, 248, 0.85)",
    wordPast: "rgba(226, 232, 240, 0.84)",
    wordUpcoming: "rgba(148, 163, 184, 0.36)",
    border: "rgba(148, 163, 184, 0.2)",
    barColor: "#38bdf8",
  },
  "warm-amber": {
    bg: "#110c09",
    spotlight:
      "radial-gradient(circle at 46% 30%, rgba(245, 158, 11, 0.24) 0%, rgba(251, 146, 60, 0.1) 36%, rgba(17, 12, 9, 0.98) 76%)",
    ringPrimary: "#f59e0b",
    ringSecondary: "#fb923c",
    quoteMark: "rgba(245, 158, 11, 0.34)",
    kicker: "#fcd34d",
    title: "#faf3e6",
    wordActive: "#fffbeb",
    wordActiveGlow: "0 0 28px rgba(245, 158, 11, 0.85)",
    wordPast: "rgba(250, 243, 230, 0.84)",
    wordUpcoming: "rgba(214, 199, 178, 0.34)",
    border: "rgba(245, 158, 11, 0.24)",
    barColor: "#f59e0b",
  },
};

export const QuoteCinema: React.FC<BroadcastAudiogramProps> = ({
  title,
  subtitle = "HIGHLIGHT REEL",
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
    QUOTE_CINEMA_PRESETS[preset] ?? QUOTE_CINEMA_PRESETS["midnight-neon"];
  const palette: CinemaPalette = brandOverride
    ? {
        ...basePalette,
        bg: brandOverride.bg ?? basePalette.bg,
        spotlight:
          brandOverride.accent || brandOverride.bg
            ? `radial-gradient(circle at 46% 30%, ${hexToRgba(brandOverride.accent ?? basePalette.ringPrimary, 0.24)} 0%, ${hexToRgba(brandOverride.surface ?? basePalette.ringSecondary, 0.14)} 36%, ${hexToRgba(brandOverride.bg ?? basePalette.bg, 0.98)} 76%)`
            : basePalette.spotlight,
        ringPrimary: brandOverride.accent ?? basePalette.ringPrimary,
        ringSecondary: brandOverride.muted ?? basePalette.ringSecondary,
        quoteMark: brandOverride.accent
          ? hexToRgba(brandOverride.accent, 0.34)
          : basePalette.quoteMark,
        kicker: brandOverride.accent ?? basePalette.kicker,
        title: brandOverride.text ?? basePalette.title,
        wordActive: brandOverride.text ?? basePalette.wordActive,
        wordActiveGlow: brandOverride.accent
          ? `0 0 28px ${hexToRgba(brandOverride.accent, 0.85)}`
          : basePalette.wordActiveGlow,
        wordPast: brandOverride.text
          ? hexToRgba(brandOverride.text, 0.84)
          : basePalette.wordPast,
        wordUpcoming: brandOverride.muted
          ? hexToRgba(brandOverride.muted, 0.42)
          : basePalette.wordUpcoming,
        border: brandOverride.accent
          ? hexToRgba(brandOverride.accent, 0.26)
          : basePalette.border,
        barColor: brandOverride.accent ?? basePalette.barColor,
      }
    : basePalette;
  const quoteFont = resolveBrandFont(
    brandOverride?.fontStyle,
    BROADCAST_FONT_SERIF,
  );
  const bodyFont = resolveBrandFont(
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

  const bands = useAudioFrequencyBands(audioSrc, 24, 64);
  const bassEnergy =
    bands.slice(0, 6).reduce((sum, v) => sum + v, 0) / 6;
  const midEnergy =
    bands.slice(6, 16).reduce((sum, v) => sum + v, 0) / 10;
  const pulse = Math.min(1, Math.sqrt(Math.max(0, bassEnergy)) * 1.8);
  const secondaryPulse = Math.min(1, Math.sqrt(Math.max(0, midEnergy)) * 1.9);

  const pages = useMemo(
    () => groupCaptionPages(mergeCaptionWords(captions ?? []), 8, 48),
    [captions],
  );
  const currentMs = (frame / fps) * 1000;
  const activePage = findActiveCaptionPage(pages, currentMs);
  const activeWordIdx = findActiveWordIndex(activePage?.words ?? [], currentMs);
  const progressRatio = Math.min(
    1,
    Math.max(0, frame / Math.max(1, durationInFrames - 1)),
  );

  return (
    <AbsoluteFill
      style={{
        backgroundColor: palette.bg,
        backgroundImage: palette.spotlight,
        fontFamily: bodyFont,
        overflow: "hidden",
      }}
    >
      <Audio src={audioSrc} />

      {/* Cinema framing rule */}
      <div
        style={{
          position: "absolute",
          top: IG_REELS_SAFE_ZONE.top + 8,
          left: IG_REELS_SAFE_ZONE.left - 16,
          right: IG_REELS_SAFE_ZONE.right - 16,
          bottom: IG_REELS_SAFE_ZONE.bottom + 8,
          border: `1px solid ${palette.border}`,
          borderRadius: 34,
          padding: "40px 40px 34px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "rgba(255, 255, 255, 0.02)",
        }}
      >
        {/* Top medallion hero with audio-reactive concentric halos */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 24,
          }}
        >
          <div
            style={{
              position: "relative",
              width: 310,
              height: 310,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {/* Outer pulsing ring */}
            <div
              style={{
                position: "absolute",
                width: 280 + pulse * 58,
                height: 280 + pulse * 58,
                borderRadius: 999,
                border: `2px solid ${palette.ringSecondary}`,
                opacity: 0.2 + pulse * 0.45,
              }}
            />
            {/* Inner glowing ring */}
            <div
              style={{
                position: "absolute",
                width: 248 + secondaryPulse * 36,
                height: 248 + secondaryPulse * 36,
                borderRadius: 999,
                border: `3px solid ${palette.ringPrimary}`,
                boxShadow: `0 0 ${24 + pulse * 44}px ${palette.ringPrimary}`,
                opacity: 0.45 + secondaryPulse * 0.5,
              }}
            />
            {/* Slow orbital dashed SVG ring */}
            <svg
              width="310"
              height="310"
              viewBox="0 0 310 310"
              style={{
                position: "absolute",
                rotate: `${(frame * 0.55) % 360}deg`,
              }}
            >
              <circle
                cx="155"
                cy="155"
                r="142"
                fill="none"
                stroke={palette.ringPrimary}
                strokeWidth="1.5"
                strokeDasharray="10 14"
                opacity="0.45"
              />
            </svg>
            <Img
              src={coverSrc}
              style={{
                width: 222,
                height: 222,
                borderRadius: 999,
                objectFit: "cover",
                border: `3px solid ${palette.ringPrimary}`,
                scale: 1 + pulse * 0.04,
              }}
            />
          </div>

          <div style={{ textAlign: "center", maxWidth: "100%", display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
            <BrandHandleBadge
              handle={brandOverride?.handle}
              logoSrc={brandOverride?.logoSrc}
              accentColor={palette.ringPrimary}
              textColor={palette.title}
              surfaceColor={hexToRgba(brandOverride?.surface ?? palette.bg, 0.72)}
            />
            <div
              style={{
                fontFamily: BROADCAST_FONT_MONO,
                fontSize: 18,
                fontWeight: 700,
                letterSpacing: 4,
                color: palette.kicker,
              }}
            >
              {subtitle.toUpperCase()}
            </div>
            <Interactive.Div
              name="Cinema Headline"
              style={{
                fontSize: 34,
                fontWeight: 700,
                lineHeight: 1.2,
                color: palette.title,
                opacity: interpolate(frame, [0, 15], [0, 1], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                  easing: Easing.bezier(0.16, 1, 0.3, 1),
                }),
              }}
            >
              {title.length > 82 ? `${title.slice(0, 81)}…` : title}
            </Interactive.Div>
          </div>
        </div>

        {/* Typographic Pull-Quote Karaoke Stage */}
        <Interactive.Div
          name="Pull Quote Captions"
          style={{
            position: "relative",
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: "20px 8px",
          }}
        >
          <div
            style={{
              fontFamily: BROADCAST_FONT_SERIF,
              fontSize: 130,
              lineHeight: 0.65,
              color: palette.quoteMark,
              marginBottom: 10,
              userSelect: "none",
            }}
          >
            “
          </div>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: "12px 15px",
              textAlign: "center",
            }}
          >
            {(activePage?.words ?? []).map((word, idx) => {
              const isActive = idx === activeWordIdx;
              const isPast = activeWordIdx >= 0 && idx < activeWordIdx;
              return (
                <span
                  key={`${word.startMs}-${idx}`}
                  style={{
                    fontFamily: quoteFont,
                    fontSize: 54,
                    fontWeight: isActive ? 700 : 400,
                    lineHeight: 1.24,
                    color: isActive
                      ? palette.wordActive
                      : isPast
                        ? palette.wordPast
                        : palette.wordUpcoming,
                    textShadow: isActive ? palette.wordActiveGlow : "none",
                    scale: isActive ? 1.06 : 1,
                    display: "inline-block",
                  }}
                >
                  {word.text}
                </span>
              );
            })}
          </div>
        </Interactive.Div>

        {/* Mirrored Audio Horizon & Timecode Bar */}
        {(showVisualizer || showProgressBar) && (
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {showVisualizer && (
              <div
                style={{
                  height: 68,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                }}
              >
                {[...bands.slice(0, 12).reverse(), ...bands.slice(0, 12)].map(
                  (v, i) => {
                    const h = Math.max(8, Math.round(8 + Math.sqrt(Math.max(0, v)) * 68));
                    return (
                      <div
                        key={i}
                        style={{
                          width: 10,
                          height: h,
                          borderRadius: 999,
                          backgroundColor: palette.barColor,
                          opacity: 0.4 + Math.min(0.6, Math.sqrt(Math.max(0, v))),
                        }}
                      />
                    );
                  },
                )}
              </div>
            )}
            {showProgressBar && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 16,
                  fontFamily: BROADCAST_FONT_MONO,
                  fontSize: 19,
                  color: palette.kicker,
                }}
              >
                <span>{formatTimecode(frame / fps)}</span>
                <div
                  style={{
                    flex: 1,
                    height: 5,
                    borderRadius: 999,
                    backgroundColor: palette.border,
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${(progressRatio * 100).toFixed(2)}%`,
                      height: "100%",
                      background: `linear-gradient(90deg, ${palette.ringPrimary}, ${palette.ringSecondary})`,
                    }}
                  />
                </div>
                <span>{formatTimecode(durationInFrames / fps)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {showSafeZone && <SafeZoneOverlay />}
    </AbsoluteFill>
  );
};
