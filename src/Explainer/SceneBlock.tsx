import React from "react";
import { Easing, interpolate } from "remotion";
import type { Scene } from "./catalog.mjs";

const ink = "#f7f4e9";
const amber = "#ffcf7b";
const blue = "#90c6ff";
const mint = "#6ee7b7";
const coral = "#f39b91";

const progress = (frame: number, start: number, end: number) =>
  interpolate(frame, [start, end], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

const springReveal = (frame: number, start: number, duration = 14) =>
  interpolate(frame, [start, start + duration], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.spring({ damping: 16, stiffness: 160 }),
  });

const parseMetricItem = (raw: string): { label: string; value: string } => {
  const colon = raw.indexOf(":");
  if (colon > 0 && colon < raw.length - 1) {
    return {
      label: raw.slice(0, colon).trim(),
      value: raw.slice(colon + 1).trim(),
    };
  }
  const pipe = raw.indexOf("|");
  if (pipe > 0 && pipe < raw.length - 1) {
    return {
      value: raw.slice(0, pipe).trim(),
      label: raw.slice(pipe + 1).trim(),
    };
  }
  return { label: "SIGNAL", value: raw.trim() };
};

const animateMetricValue = (rawValue: string, t: number): string => {
  const match = rawValue.match(/^([^0-9.-]*)(-?\d+(?:\.\d+)?)(.*)$/);
  if (!match) return rawValue;
  const [, prefix, numStr, suffix] = match;
  const target = Number(numStr);
  if (!Number.isFinite(target)) return rawValue;
  const decimals = numStr.includes(".") ? numStr.split(".")[1].length : 0;
  const current = target * t;
  return `${prefix}${current.toFixed(decimals)}${suffix}`;
};

const parseBarItem = (
  raw: string,
  index: number,
  total: number,
): { label: string; displayValue: string; numericWeight: number } => {
  const colon = raw.indexOf(":");
  if (colon > 0 && colon < raw.length - 1) {
    const label = raw.slice(0, colon).trim();
    const displayValue = raw.slice(colon + 1).trim();
    const numMatch = displayValue.match(/(\d+(?:\.\d+)?)/);
    const parsed = numMatch ? Number(numMatch[1]) : null;
    if (parsed !== null && Number.isFinite(parsed) && parsed > 0) {
      return { label, displayValue, numericWeight: parsed };
    }
    return {
      label,
      displayValue,
      numericWeight: Math.max(25, 100 - index * Math.floor(65 / Math.max(1, total))),
    };
  }
  return {
    label: raw.trim(),
    displayValue: `#${index + 1}`,
    numericWeight: Math.max(28, 100 - index * Math.floor(60 / Math.max(1, total))),
  };
};

export const SceneBlock: React.FC<{
  scene: Scene;
  frame: number;
  frames: number;
}> = ({ scene, frame, frames }) => {
  const phase = frame / Math.max(1, frames);
  const reveal = (i: number) => progress(frame, i * 6, i * 6 + 10);

  return (
    <div style={{ position: "relative", height: 500 }}>
      <div
        style={{
          fontSize: 32,
          lineHeight: 1.1,
          fontWeight: 700,
          marginBottom: 26,
          color: ink,
        }}
      >
        {scene.title}
      </div>

      {scene.kind === "comparison" && (
        <div style={{ display: "flex", gap: 16, alignItems: "stretch" }}>
          {scene.items.map((text, i) => (
            <div
              key={i}
              style={{
                width: "50%",
                height: 280,
                background: i ? "#183a43" : "#293148",
                border: `2px solid ${i ? blue : "#58627d"}`,
                borderRadius: 24,
                padding: 24,
                opacity: reveal(i),
                translate: `0 ${20 * (1 - reveal(i))}px`,
              }}
            >
              <div
                style={{
                  fontSize: 17,
                  letterSpacing: 3,
                  color: i ? blue : amber,
                  marginBottom: 22,
                }}
              >
                0{i + 1}
              </div>
              <svg
                width="64"
                height="64"
                viewBox="0 0 64 64"
                style={{ marginBottom: 20 }}
              >
                <rect
                  x="5"
                  y="5"
                  width="54"
                  height="54"
                  rx="14"
                  stroke={i ? blue : amber}
                  strokeWidth="2"
                  fill="none"
                />
                {i ? (
                  <path
                    d="M18 33 L28 43 L47 22"
                    stroke={blue}
                    strokeWidth="4"
                    fill="none"
                  />
                ) : (
                  <path
                    d="M18 23 H45 M18 32 H40 M18 41 H35"
                    stroke={amber}
                    strokeWidth="3"
                  />
                )}
              </svg>
              <div style={{ fontSize: 27, fontWeight: 600, lineHeight: 1.25 }}>
                {text}
              </div>
            </div>
          ))}
        </div>
      )}

      {scene.kind === "process" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {scene.items.map((text, i) => {
            const active = Math.min(
              scene.items.length - 1,
              Math.floor(phase * scene.items.length),
            );
            return (
              <div
                key={i}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 20,
                  minHeight: 67,
                  padding: "13px 20px",
                  background: active === i ? "#263e4d" : "#222b3d",
                  border: `1px solid ${active === i ? blue : "#3a4559"}`,
                  borderRadius: 16,
                  opacity: reveal(i),
                  translate: `${12 * (1 - reveal(i))}px 0`,
                }}
              >
                <div
                  style={{
                    borderRadius: 30,
                    background: active === i ? blue : "#3a4559",
                    color: active === i ? "#142338" : ink,
                    width: 36,
                    height: 36,
                    display: "grid",
                    placeItems: "center",
                    fontSize: 18,
                    flexShrink: 0,
                  }}
                >
                  {i + 1}
                </div>
                <div style={{ fontSize: 25, fontWeight: 600 }}>{text}</div>
              </div>
            );
          })}
        </div>
      )}

      {scene.kind === "branch" && (
        <div
          style={{
            border: "1px solid #48526b",
            borderRadius: 24,
            background: "#222b3d",
            padding: "22px 12px",
          }}
        >
          <div
            style={{
              fontSize: 16,
              letterSpacing: 2,
              color: amber,
              marginLeft: 12,
            }}
          >
            SHARED HISTORY · ILLUSTRATION
          </div>
          <svg width="100%" height="290" viewBox="0 0 600 290">
            <path d="M65 100 H530" stroke="#657089" strokeWidth="4" />
            {scene.items.map((t, i) => (
              <g
                key={i}
                opacity={
                  i > 1
                    ? 1 - progress(frame, frames * 0.35, frames * 0.65) * 0.7
                    : 1
                }
              >
                <circle
                  cx={65 + i * 155}
                  cy="100"
                  r="21"
                  fill={i < 2 ? blue : coral}
                />
                <text
                  x={65 + i * 155}
                  y="107"
                  textAnchor="middle"
                  fontSize="18"
                  fill="#162235"
                >
                  {String.fromCharCode(65 + i)}
                </text>
                <text
                  x={65 + i * 155}
                  y="151"
                  textAnchor="middle"
                  fontSize="17"
                  fill={ink}
                >
                  {t.length > 18 ? t.slice(0, 17) + "…" : t}
                </text>
              </g>
            ))}
            <path
              d="M220 100 Q275 100 310 220 H530"
              stroke={amber}
              strokeWidth="5"
              fill="none"
              pathLength="1"
              strokeDasharray="1"
              strokeDashoffset={
                1 - progress(frame, frames * 0.25, frames * 0.6)
              }
            />
            <circle
              cx="530"
              cy="220"
              r="20"
              fill={amber}
              opacity={progress(frame, frames * 0.55, frames * 0.65)}
            />
            <text
              x="385"
              y="264"
              fill={amber}
              fontSize="18"
              textAnchor="middle"
            >
              Replacement history
            </text>
          </svg>
        </div>
      )}

      {scene.kind === "metric" && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns:
              scene.items.length === 2 ? "1fr 1fr" : "repeat(2, 1fr)",
            gap: 16,
          }}
        >
          {scene.items.map((raw, i) => {
            const { label, value } = parseMetricItem(raw);
            const t = springReveal(frame, i * 5, 18);
            const accentColor = [amber, blue, mint, coral][i % 4];
            const sparklineProgress = progress(frame, i * 5 + 4, i * 5 + 22);
            return (
              <div
                key={i}
                style={{
                  background: "rgba(34, 43, 61, 0.92)",
                  border: `1.5px solid ${accentColor}55`,
                  borderRadius: 22,
                  padding: "20px 22px",
                  minHeight: scene.items.length <= 2 ? 250 : 176,
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  opacity: t,
                  translate: `0px ${(1 - t) * 18}px`,
                }}
              >
                <div
                  style={{
                    fontSize: 15,
                    letterSpacing: 2,
                    color: "#9faec7",
                    textTransform: "uppercase",
                    fontWeight: 700,
                  }}
                >
                  {label}
                </div>
                <div
                  style={{
                    fontSize: scene.items.length <= 2 ? 48 : 38,
                    fontWeight: 800,
                    color: accentColor,
                    lineHeight: 1.05,
                  }}
                >
                  {animateMetricValue(value, t)}
                </div>
                <svg width="100%" height="36" viewBox="0 0 220 36">
                  <path
                    d={`M 4 ${28 - (i % 2) * 4} Q 55 ${10 + (i % 3) * 5} 110 ${20 - (i % 2) * 6} T 216 8`}
                    fill="none"
                    stroke={accentColor}
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    pathLength="1"
                    strokeDasharray="1"
                    strokeDashoffset={1 - sparklineProgress}
                  />
                </svg>
              </div>
            );
          })}
        </div>
      )}

      {scene.kind === "timeline" && (
        <div
          style={{
            position: "relative",
            paddingLeft: 44,
            display: "flex",
            flexDirection: "column",
            gap: 16,
          }}
        >
          <div
            style={{
              position: "absolute",
              left: 16,
              top: 14,
              bottom: 14,
              width: 4,
              borderRadius: 4,
              background: "#314059",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: "100%",
                height: `${Math.round(progress(frame, 0, Math.max(12, frames * 0.8)) * 100)}%`,
                background: `linear-gradient(180deg, ${blue}, ${amber})`,
              }}
            />
          </div>
          {scene.items.map((text, i) => {
            const activeIdx = Math.min(
              scene.items.length - 1,
              Math.floor(phase * scene.items.length),
            );
            const isActive = activeIdx === i;
            const t = springReveal(frame, i * 6, 12);
            return (
              <div
                key={i}
                style={{
                  position: "relative",
                  padding: "14px 20px",
                  borderRadius: 16,
                  background: isActive ? "#233c4d" : "#1f293b",
                  border: `1.5px solid ${isActive ? amber : "#36445d"}`,
                  opacity: t,
                  translate: `${(1 - t) * 16}px 0px`,
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    left: -36,
                    top: "50%",
                    marginTop: -9,
                    width: 18,
                    height: 18,
                    borderRadius: 999,
                    background: isActive ? amber : blue,
                    boxShadow: isActive ? `0 0 16px ${amber}` : "none",
                    border: "3px solid #131d30",
                  }}
                />
                <div
                  style={{
                    fontSize: 13,
                    letterSpacing: 2,
                    color: isActive ? amber : "#9faec7",
                    marginBottom: 4,
                    fontWeight: 700,
                  }}
                >
                  STAGE 0{i + 1}
                </div>
                <div style={{ fontSize: 23, fontWeight: 600, lineHeight: 1.2 }}>
                  {text}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {scene.kind === "quote" && (
        <div
          style={{
            position: "relative",
            borderRadius: 26,
            background: "linear-gradient(145deg, #212c42, #182235)",
            border: `1.5px solid ${amber}55`,
            padding: "32px 34px 32px 42px",
            minHeight: 310,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            opacity: springReveal(frame, 0, 14),
          }}
        >
          <div
            style={{
              position: "absolute",
              left: 0,
              top: 26,
              bottom: 26,
              width: 8,
              borderRadius: "0 8px 8px 0",
              background: amber,
              scale: `1 ${progress(frame, 0, 14)}`,
            }}
          />
          <div
            style={{
              fontSize: 78,
              lineHeight: 0.65,
              color: amber,
              opacity: 0.55,
              fontFamily: "Georgia, serif",
            }}
          >
            “
          </div>
          <div
            style={{
              fontSize: 31,
              fontWeight: 700,
              lineHeight: 1.28,
              color: ink,
              margin: "10px 0 22px",
            }}
          >
            {scene.items[0]}
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              borderTop: "1px solid #35445f",
              paddingTop: 16,
            }}
          >
            <div style={{ fontSize: 20, fontWeight: 700, color: amber }}>
              — {scene.items[1]}
            </div>
            {scene.items[2] && (
              <div
                style={{
                  fontSize: 15,
                  letterSpacing: 1.5,
                  padding: "5px 12px",
                  borderRadius: 999,
                  background: "#26384d",
                  color: blue,
                  fontWeight: 700,
                }}
              >
                {scene.items[2].toUpperCase()}
              </div>
            )}
          </div>
        </div>
      )}

      {scene.kind === "bars" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {(() => {
            const parsed = scene.items.map((item, idx) =>
              parseBarItem(item, idx, scene.items.length),
            );
            const maxWeight = Math.max(
              1,
              ...parsed.map((entry) => entry.numericWeight),
            );
            return parsed.map((entry, i) => {
              const fillRatio = entry.numericWeight / maxWeight;
              const anim = springReveal(frame, i * 5, 18);
              const barColor = i === 0 ? amber : i === 1 ? blue : mint;
              return (
                <div
                  key={i}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    opacity: reveal(i),
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "baseline",
                      gap: 12,
                    }}
                  >
                    <span style={{ fontSize: 23, fontWeight: 600, color: ink }}>
                      {entry.label}
                    </span>
                    <span
                      style={{
                        fontSize: 22,
                        fontWeight: 800,
                        color: barColor,
                      }}
                    >
                      {entry.displayValue}
                    </span>
                  </div>
                  <div
                    style={{
                      height: 22,
                      borderRadius: 999,
                      background: "#202b40",
                      border: "1px solid #33425c",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.max(8, Math.round(fillRatio * anim * 100))}%`,
                        height: "100%",
                        borderRadius: 999,
                        background: `linear-gradient(90deg, ${barColor}cc, ${barColor})`,
                      }}
                    />
                  </div>
                </div>
              );
            });
          })()}
        </div>
      )}

      {scene.kind === "checklist" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
          {scene.items.map((text, i) => {
            const checkDraw = progress(frame, i * 7 + 4, i * 7 + 16);
            const t = springReveal(frame, i * 6, 12);
            return (
              <div
                key={i}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 18,
                  padding: "14px 20px",
                  borderRadius: 16,
                  background: checkDraw > 0.8 ? "#1b363a" : "#212b3d",
                  border: `1.5px solid ${checkDraw > 0.8 ? mint : "#36435a"}`,
                  opacity: t,
                  translate: `0px ${(1 - t) * 14}px`,
                }}
              >
                <svg
                  width="36"
                  height="36"
                  viewBox="0 0 36 36"
                  style={{ flexShrink: 0 }}
                >
                  <circle
                    cx="18"
                    cy="18"
                    r="16"
                    fill={checkDraw > 0.8 ? `${mint}22` : "none"}
                    stroke={checkDraw > 0.2 ? mint : "#586783"}
                    strokeWidth="2.5"
                  />
                  <path
                    d="M11 18.5 L16 23.5 L25.5 13"
                    fill="none"
                    stroke={mint}
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    pathLength="1"
                    strokeDasharray="1"
                    strokeDashoffset={1 - checkDraw}
                  />
                </svg>
                <div style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.22 }}>
                  {text}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
