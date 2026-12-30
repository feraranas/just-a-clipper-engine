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

type RibbonPalette = {
  bg: string;
  gridLine: string;
  text: string;
  muted: string;
  accent: string;
  ribbon1: string;
  ribbon2: string;
  ribbon3: string;
  captionBoxBg: string;
  captionBoxBorder: string;
  wordActive: string;
  wordPast: string;
  wordUpcoming: string;
};

export const WAVE_RIBBON_PRESETS: Record<string, RibbonPalette> = {
  aurora: {
    bg: "#070c14",
    gridLine: "rgba(148, 163, 184, 0.14)",
    text: "#f8fafc",
    muted: "#94a3b8",
    accent: "#34d399",
    ribbon1: "#34d399",
    ribbon2: "#38bdf8",
    ribbon3: "#818cf8",
    captionBoxBg: "rgba(15, 23, 42, 0.72)",
    captionBoxBorder: "rgba(52, 211, 153, 0.3)",
    wordActive: "#34d399",
    wordPast: "#f8fafc",
    wordUpcoming: "rgba(248, 250, 252, 0.38)",
  },
  "swiss-mono": {
    bg: "#f4f2ec",
    gridLine: "rgba(17, 17, 17, 0.14)",
    text: "#111111",
    muted: "#57534e",
    accent: "#e13924",
    ribbon1: "#e13924",
    ribbon2: "#111111",
    ribbon3: "#78716c",
    captionBoxBg: "rgba(255, 255, 255, 0.88)",
    captionBoxBorder: "rgba(17, 17, 17, 0.18)",
    wordActive: "#e13924",
    wordPast: "#111111",
    wordUpcoming: "rgba(17, 17, 17, 0.34)",
  },
};

const buildSmoothRibbonPath = (
  bands: readonly number[],
  width: number,
  midY: number,
  amplitude: number,
  phaseOffset: number,
  frame: number,
): string => {
  const count = bands.length;
  const points = bands.map((raw, i) => {
    const t = i / Math.max(1, count - 1);
    const x = t * width;
    const envelope = Math.sin(t * Math.PI);
    const energy = Math.sqrt(Math.max(0, raw));
    const wave =
      Math.sin(t * Math.PI * 3.5 + frame * 0.11 + phaseOffset) *
      (16 + energy * amplitude) *
      envelope;
    return { x, y: midY + wave };
  });
  if (points.length < 2) return `M 0 ${midY} L ${width} ${midY}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    const cy = ((p0.y + p1.y) / 2).toFixed(1);
    d += ` Q ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} ${cx} ${cy}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
};

export const WaveRibbon: React.FC<BroadcastAudiogramProps> = ({
  title,
  subtitle = "STUDIO EDITION",
  audioFileName,
  coverImageFileName,
  captions,
  preset,
  showSafeZone = false,
  brandOverride,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const basePalette = WAVE_RIBBON_PRESETS[preset] ?? WAVE_RIBBON_PRESETS.aurora;
  const palette: RibbonPalette = brandOverride
    ? {
        ...basePalette,
        bg: brandOverride.bg ?? basePalette.bg,
        gridLine: brandOverride.text
          ? hexToRgba(brandOverride.text, 0.16)
          : basePalette.gridLine,
        text: brandOverride.text ?? basePalette.text,
        muted: brandOverride.muted ?? basePalette.muted,
        accent: brandOverride.accent ?? basePalette.accent,
        ribbon1: brandOverride.accent ?? basePalette.ribbon1,
        ribbon2: brandOverride.text ?? basePalette.ribbon2,
        ribbon3: brandOverride.muted ?? basePalette.ribbon3,
        captionBoxBg: brandOverride.surface
          ? hexToRgba(brandOverride.surface, 0.86)
          : basePalette.captionBoxBg,
        captionBoxBorder: brandOverride.accent
          ? hexToRgba(brandOverride.accent, 0.34)
          : basePalette.captionBoxBorder,
        wordActive: brandOverride.accent ?? basePalette.wordActive,
        wordPast: brandOverride.text ?? basePalette.wordPast,
        wordUpcoming: brandOverride.text
          ? hexToRgba(brandOverride.text, 0.36)
          : basePalette.wordUpcoming,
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

  const bands = useAudioFrequencyBands(audioSrc, 28, 64);

  const pages = useMemo(
    () => groupCaptionPages(mergeCaptionWords(captions ?? []), 7, 44),
    [captions],
  );
  const currentMs = (frame / fps) * 1000;
  const activePage = findActiveCaptionPage(pages, currentMs);
  const activeWordIdx = findActiveWordIndex(activePage?.words ?? [], currentMs);
  const progressRatio = Math.min(
    1,
    Math.max(0, frame / Math.max(1, durationInFrames - 1)),
  );
  const remainingSeconds = Math.max(0, (durationInFrames - frame) / fps);

  const svgWidth = 860;
  const svgHeight = 320;
  const path1 = buildSmoothRibbonPath(bands, svgWidth, 160, 155, 0, frame);
  const path2 = buildSmoothRibbonPath(bands, svgWidth, 160, 125, 1.4, frame);
  const path3 = buildSmoothRibbonPath(bands, svgWidth, 160, 95, 2.8, frame);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: palette.bg,
        fontFamily: primaryFont,
        color: palette.text,
        overflow: "hidden",
      }}
    >
      <Audio src={audioSrc} />

      <div
        style={{
          position: "absolute",
          top: IG_REELS_SAFE_ZONE.top + 14,
          left: IG_REELS_SAFE_ZONE.left,
          right: IG_REELS_SAFE_ZONE.right,
          bottom: IG_REELS_SAFE_ZONE.bottom + 14,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
        }}
      >
        {/* Swiss Editorial Header */}
        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              paddingBottom: 16,
              borderBottom: `2px solid ${palette.gridLine}`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <span
                style={{
                  fontFamily: BROADCAST_FONT_MONO,
                  fontSize: 19,
                  fontWeight: 700,
                  padding: "4px 12px",
                  borderRadius: 6,
                  backgroundColor: palette.accent,
                  color: brandOverride?.accent
                    ? pickContrastText(brandOverride.accent)
                    : preset === "swiss-mono"
                      ? "#ffffff"
                      : "#070c14",
                }}
              >
                01
              </span>
              <span
                style={{
                  fontFamily: BROADCAST_FONT_MONO,
                  fontSize: 19,
                  fontWeight: 700,
                  letterSpacing: 3,
                  color: palette.muted,
                }}
              >
                {subtitle.toUpperCase()}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <BrandHandleBadge
                handle={brandOverride?.handle}
                logoSrc={brandOverride?.logoSrc}
                accentColor={palette.accent}
                textColor={palette.text}
                surfaceColor={palette.captionBoxBg}
              />
              <span
                style={{
                  fontFamily: BROADCAST_FONT_MONO,
                  fontSize: 19,
                  fontWeight: 600,
                  color: palette.muted,
                }}
              >
                -{formatTimecode(remainingSeconds)}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "flex-start", gap: 24 }}>
            <Img
              src={coverSrc}
              style={{
                width: 124,
                height: 124,
                borderRadius: 14,
                objectFit: "cover",
                flexShrink: 0,
                border: `1.5px solid ${palette.gridLine}`,
              }}
            />
            <Interactive.Div
              name="Swiss Display Title"
              style={{
                fontSize: 42,
                fontWeight: 800,
                lineHeight: 1.1,
                letterSpacing: -1,
                color: palette.text,
                opacity: interpolate(frame, [0, 14], [0, 1], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                  easing: Easing.bezier(0.16, 1, 0.3, 1),
                }),
              }}
            >
              {title.length > 74 ? `${title.slice(0, 73)}…` : title}
            </Interactive.Div>
          </div>
        </div>

        {/* Layered FFT SVG Bezier Ribbons */}
        {showVisualizer && (
          <div
            style={{
              position: "relative",
              width: "100%",
              height: 320,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg
              width="100%"
              height="100%"
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              preserveAspectRatio="none"
            >
              <line
                x1="0"
                y1="160"
                x2={svgWidth}
                y2="160"
                stroke={palette.gridLine}
                strokeWidth="1.5"
                strokeDasharray="6 8"
              />
              <path
                d={path3}
                fill="none"
                stroke={palette.ribbon3}
                strokeWidth="5"
                strokeLinecap="round"
                opacity="0.48"
              />
              <path
                d={path2}
                fill="none"
                stroke={palette.ribbon2}
                strokeWidth="7"
                strokeLinecap="round"
                opacity="0.72"
              />
              <path
                d={path1}
                fill="none"
                stroke={palette.ribbon1}
                strokeWidth="9"
                strokeLinecap="round"
                opacity="0.96"
              />
            </svg>
          </div>
        )}

        {/* Crisp Lower-Third Editorial Caption Stage */}
        <Interactive.Div
          name="Swiss Caption Card"
          style={{
            borderRadius: 24,
            backgroundColor: palette.captionBoxBg,
            border: `1.5px solid ${palette.captionBoxBorder}`,
            padding: "30px 32px",
            display: "flex",
            flexDirection: "column",
            gap: 24,
          }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "10px 14px",
              minHeight: 196,
              alignContent: "center",
            }}
          >
            {(activePage?.words ?? []).map((word, idx) => {
              const isActive = idx === activeWordIdx;
              const isPast = activeWordIdx >= 0 && idx < activeWordIdx;
              return (
                <span
                  key={`${word.startMs}-${idx}`}
                  style={{
                    fontSize: 48,
                    fontWeight: 800,
                    lineHeight: 1.24,
                    letterSpacing: -0.5,
                    color: isActive
                      ? palette.wordActive
                      : isPast
                        ? palette.wordPast
                        : palette.wordUpcoming,
                    borderBottom: isActive
                      ? `4px solid ${palette.accent}`
                      : "4px solid transparent",
                    paddingBottom: 2,
                  }}
                >
                  {word.text}
                </span>
              );
            })}
          </div>

          {showProgressBar && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 16,
                paddingTop: 14,
                borderTop: `1.5px solid ${palette.gridLine}`,
              }}
            >
              <span
                style={{
                  fontFamily: BROADCAST_FONT_MONO,
                  fontSize: 18,
                  fontWeight: 700,
                  color: palette.accent,
                }}
              >
                {formatTimecode(frame / fps)}
              </span>
              <div
                style={{
                  flex: 1,
                  height: 6,
                  backgroundColor: palette.gridLine,
                  borderRadius: 999,
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${(progressRatio * 100).toFixed(2)}%`,
                    height: "100%",
                    backgroundColor: palette.accent,
                  }}
                />
              </div>
              <span
                style={{
                  fontFamily: BROADCAST_FONT_MONO,
                  fontSize: 18,
                  fontWeight: 600,
                  color: palette.muted,
                }}
              >
                {formatTimecode(durationInFrames / fps)}
              </span>
            </div>
          )}
        </Interactive.Div>
      </div>

      {showSafeZone && <SafeZoneOverlay />}
    </AbsoluteFill>
  );
};
