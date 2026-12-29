import React from "react";
import {
  AbsoluteFill,
  Audio,
  Easing,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { SceneBlock } from "./SceneBlock";
import { LikenessPresenter } from "../PresenterDemo/LikenessPresenter";
import type { Scene } from "./catalog.mjs";
export type ExplainerProps = {
  title: string;
  audioSrc: string;
  duration: number;
  scenes: (Scene & { text: string; start: number; end: number })[];
  mouthCues: { start: number; end: number; value: string }[];
  words: { text: string; start: number; end: number }[];
  presenterAssets: string;
};
const BuiltinPresenterAvatar: React.FC<{
  cues: { start: number; end: number; value: string }[];
}> = ({ cues }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const seconds = frame / fps;
  const activeCue =
    cues.find((c) => seconds >= c.start && seconds < c.end)?.value ?? "X";
  const mouthOpen =
    activeCue === "D"
      ? 14
      : activeCue === "C" || activeCue === "E"
        ? 10
        : activeCue === "B" || activeCue === "F"
          ? 7
          : activeCue === "G" || activeCue === "H"
            ? 5
            : 2;
  const mouthWidth = activeCue === "E" || activeCue === "F" ? 18 : 28;
  const blink = frame % 110 >= 106 ? 0.15 : 1;
  return (
    <svg
      width="240"
      height="320"
      viewBox="0 0 240 320"
      style={{ display: "block", background: "linear-gradient(180deg,#1d2d47,#121c2e)" }}
    >
      <circle cx="120" cy="116" r="56" fill="#2c3e5e" stroke="#90c6ff" strokeWidth="2.5" />
      <path d="M44 316 C48 232 82 204 120 204 C158 204 192 232 196 316 Z" fill="#23344f" stroke="#536d94" strokeWidth="2" />
      <ellipse cx="100" cy="108" rx="6" ry={6 * blink} fill="#f7f4e9" />
      <ellipse cx="140" cy="108" rx="6" ry={6 * blink} fill="#f7f4e9" />
      <rect
        x={120 - mouthWidth / 2}
        y={136 - mouthOpen / 2}
        width={mouthWidth}
        height={Math.max(3, mouthOpen)}
        rx={mouthOpen / 2}
        fill="#ffcf7b"
      />
      <text x="120" y="276" textAnchor="middle" fill="#90c6ff" fontSize="13" fontWeight="700" letterSpacing="2">
        HOST · LIVE SYNC
      </text>
    </svg>
  );
};

export const Explainer: React.FC<ExplainerProps> = ({
  title,
  audioSrc,
  scenes,
  mouthCues,
  words,
  presenterAssets,
}) => {
  const frame = useCurrentFrame(),
    { fps } = useVideoConfig();
  const seconds = frame / fps;
  const index = Math.max(
    0,
    scenes.findLastIndex((s) => seconds >= s.start),
  );
  const scene = scenes[index];
  const wi = words.findIndex((w) => seconds >= w.start && seconds < w.end);
  const current =
    wi < 0
      ? Math.max(
          0,
          words.findLastIndex((w) => w.start <= seconds),
        )
      : wi;
  const group = words.slice(
    Math.floor(current / 7) * 7,
    Math.floor(current / 7) * 7 + 7,
  );
  return (
    <AbsoluteFill
      style={{
        background: "linear-gradient(145deg,#182337,#111b2d)",
        color: "#f7f4e9",
        fontFamily: "Arial, sans-serif",
        padding: 44,
      }}
    >
      <Audio
        src={
          audioSrc.startsWith("http") || audioSrc.startsWith("/")
            ? audioSrc
            : staticFile(audioSrc)
        }
      />
      <div
        style={{
          fontSize: 15,
          letterSpacing: 4,
          color: "#ffcf7b",
          fontWeight: 700,
        }}
      >
        AGENT ENGINEERING
      </div>
      <div
        style={{
          fontSize: 43,
          lineHeight: 1.12,
          fontWeight: 800,
          marginTop: 20,
          minHeight: 105,
        }}
      >
        {title}
      </div>
      <div style={{ display: "flex", gap: 7, marginTop: 25, marginBottom: 28 }}>
        {scenes.map((s, i) => (
          <div
            key={s.segmentId}
            style={{
              height: 4,
              flex: 1,
              background: i <= index ? "#90c6ff" : "#35415a",
            }}
          />
        ))}
      </div>
      <div
        style={{
          fontSize: 14,
          letterSpacing: 2,
          color: "#9faec7",
          marginBottom: 17,
        }}
      >
        {String(index + 1).padStart(2, "0")} /{" "}
        {String(scenes.length).padStart(2, "0")}
      </div>
      <div
        style={{
          opacity: interpolate(
            frame - Math.floor(scene.start * fps),
            [0, 8],
            [0, 1],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: Easing.bezier(0.16, 1, 0.3, 1),
            },
          ),
          translate: interpolate(
            frame - Math.floor(scene.start * fps),
            [0, 8],
            ["0px 14px", "0px 0px"],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: Easing.bezier(0.16, 1, 0.3, 1),
            },
          ),
        }}
      >
        <SceneBlock
          scene={scene}
          frame={frame - Math.floor(scene.start * fps)}
          frames={Math.ceil((scene.end - scene.start) * fps)}
        />
      </div>
      <div
        style={{
          position: "absolute",
          left: 34,
          top: 760,
          width: 240,
          height: 320,
          overflow: "hidden",
          borderRadius: 28,
          border: "1px solid #45536b",
        }}
      >
        {presenterAssets === "builtin-avatar" ? (
          <BuiltinPresenterAvatar cues={mouthCues} />
        ) : (
          <LikenessPresenter cues={mouthCues} assets={presenterAssets} inset />
        )}
      </div>
      <div
        style={{
          position: "absolute",
          left: 300,
          top: 800,
          right: 44,
          fontSize: 28,
          lineHeight: 1.25,
          fontWeight: 700,
          color: "#ffcf7b",
        }}
      >
        {scene.title}
      </div>
      <div
        style={{
          position: "absolute",
          left: 300,
          top: 997,
          right: 44,
          color: "#9faec7",
          fontSize: 15,
        }}
      >
        EXPLAINED WITH DIAGRAMS
      </div>
      <div
        style={{
          position: "absolute",
          left: 36,
          right: 36,
          bottom: 45,
          minHeight: 105,
          display: "flex",
          flexWrap: "wrap",
          alignContent: "center",
          justifyContent: "center",
          gap: "4px 7px",
          padding: 18,
          borderRadius: 18,
          background: "#0b1423",
          fontSize: 28,
          lineHeight: 1.35,
        }}
      >
        {group.map((w, i) => {
          const active = seconds >= w.start && seconds < w.end;
          return (
            <span
              key={i}
              style={{
                color: active ? "#111b2d" : "#f7f4e9",
                backgroundColor: active ? "#ffcf7b" : "transparent",
                padding: active ? "2px 10px" : "2px 3px",
                borderRadius: 10,
                fontWeight: active ? 800 : 600,
              }}
            >
              {w.text}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
