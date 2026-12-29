import type { Caption } from "@remotion/captions";
import { useWindowedAudioData, visualizeAudio } from "@remotion/media-utils";
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { z } from "zod";

export const IG_REELS_SAFE_ZONE = Object.freeze({
  width: 1080,
  height: 1920,
  top: 200,
  bottom: 360,
  left: 64,
  right: 148,
});

export const BROADCAST_FONT_SANS =
  '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", system-ui, sans-serif';
export const BROADCAST_FONT_SERIF =
  'Georgia, "Iowan Old Style", "Palatino Linotype", "Times New Roman", serif';
export const BROADCAST_FONT_MONO =
  '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Monaco, Consolas, monospace';

export const broadcastAudiogramSchema = z.object({
  title: z.string().min(1),
  subtitle: z.string().optional(),
  audioFileName: z.string().min(1),
  captionsFileName: z
    .string()
    .refine((value) => value.endsWith(".srt") || value.endsWith(".json"), {
      message: "Subtitles file must be a .srt or .json file",
    }),
  coverImageFileName: z.string().min(1),
  captions: z.custom<Caption[]>().nullable(),
  preset: z.string().min(1),
  showSafeZone: z.boolean().optional(),
});

export type BroadcastAudiogramProps = z.infer<typeof broadcastAudiogramSchema>;

export type SpokenWord = {
  text: string;
  startMs: number;
  endMs: number;
};

export type CaptionPage = {
  words: SpokenWord[];
  startMs: number;
  endMs: number;
};

export const mergeCaptionWords = (captions: readonly Caption[]): SpokenWord[] => {
  const words: SpokenWord[] = [];
  for (const token of captions) {
    const raw = token.text ?? "";
    if (!raw.trim()) continue;
    const startsWithSpace = /^\s/.test(raw);
    const cleaned = raw.trim();
    if (!cleaned) continue;
    if (words.length === 0 || startsWithSpace) {
      words.push({
        text: cleaned,
        startMs: token.startMs,
        endMs: Math.max(token.endMs, token.startMs + 60),
      });
    } else {
      const prev = words[words.length - 1];
      prev.text += cleaned;
      prev.endMs = Math.max(prev.endMs, token.endMs);
    }
  }
  return words;
};

export const groupCaptionPages = (
  words: readonly SpokenWord[],
  maxWords = 7,
  maxChars = 44,
): CaptionPage[] => {
  const pages: CaptionPage[] = [];
  let bucket: SpokenWord[] = [];
  let chars = 0;

  const flush = () => {
    if (bucket.length === 0) return;
    pages.push({
      words: bucket,
      startMs: bucket[0].startMs,
      endMs: bucket[bucket.length - 1].endMs,
    });
    bucket = [];
    chars = 0;
  };

  for (const word of words) {
    const nextChars = chars + (bucket.length > 0 ? 1 : 0) + word.text.length;
    const longPause =
      bucket.length > 0 &&
      word.startMs - bucket[bucket.length - 1].endMs > 650;
    if (
      bucket.length > 0 &&
      (bucket.length >= maxWords || nextChars > maxChars || longPause)
    ) {
      flush();
    }
    bucket.push(word);
    chars += (bucket.length > 1 ? 1 : 0) + word.text.length;
    if (/[.!?]["')\]]*$/.test(word.text) && bucket.length >= 3) {
      flush();
    }
  }
  flush();
  return pages;
};

export const findActiveCaptionPage = (
  pages: readonly CaptionPage[],
  currentMs: number,
): CaptionPage | null => {
  if (pages.length === 0) return null;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const nextStart =
      i + 1 < pages.length ? pages[i + 1].startMs : Number.POSITIVE_INFINITY;
    if (currentMs >= page.startMs && currentMs < Math.max(page.endMs + 250, nextStart)) {
      return page;
    }
  }
  if (currentMs < pages[0].startMs) return pages[0];
  return pages[pages.length - 1];
};

export const findActiveWordIndex = (
  words: readonly SpokenWord[],
  currentMs: number,
): number => {
  if (words.length === 0) return -1;
  for (let i = 0; i < words.length; i++) {
    if (currentMs >= words[i].startMs && currentMs < words[i].endMs) {
      return i;
    }
  }
  for (let i = words.length - 1; i >= 0; i--) {
    if (currentMs >= words[i].startMs) {
      return i;
    }
  }
  return -1;
};

export const formatTimecode = (seconds: number): string => {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
};

export const useAudioFrequencyBands = (
  audioSrc: string,
  bandCount: number,
  numberOfSamples = 64,
): number[] => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const { audioData, dataOffsetInSeconds } = useWindowedAudioData({
    src: audioSrc,
    fps,
    frame,
    windowInSeconds: 10,
  });

  if (!audioData) {
    // Deterministic gentle breathing wave while audio decodes in browser preview
    return Array.from({ length: bandCount }, (_, i) => {
      const phase = frame * 0.12 + i * 0.45;
      return 0.08 + 0.1 * (0.5 + 0.5 * Math.sin(phase));
    });
  }

  const spectrum = visualizeAudio({
    fps,
    frame,
    audioData,
    numberOfSamples: Math.max(64, numberOfSamples),
    optimizeFor: "speed",
    dataOffsetInSeconds,
  });

  // Map voice-rich lower/mid frequency bins smoothly across all bands (mirrored arch for balanced motion)
  const voiceBins = Math.min(spectrum.length, 24);
  const half = Math.ceil(bandCount / 2);
  const halfValues = Array.from({ length: half }, (_, i) => {
    const t = i / Math.max(1, half - 1);
    const binFloat = Math.pow(t, 1.35) * (voiceBins - 1);
    const lo = Math.floor(binFloat);
    const hi = Math.min(voiceBins - 1, lo + 1);
    const frac = binFloat - lo;
    const raw = (spectrum[lo] ?? 0) * (1 - frac) + (spectrum[hi] ?? 0) * frac;
    // Slight perceptual treble boost so mid/upper speech harmonics stay expressive
    return Math.min(1, raw * (1.1 + t * 1.6));
  });
  return Array.from({ length: bandCount }, (_, i) => {
    const mirrorIdx = i < half ? half - 1 - i : i - half;
    return halfValues[Math.min(halfValues.length - 1, mirrorIdx)] ?? 0;
  });
};

export const SafeZoneOverlay: React.FC = () => {
  const { top, bottom, right } = IG_REELS_SAFE_ZONE;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        zIndex: 50,
        fontFamily: BROADCAST_FONT_MONO,
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          height: top,
          background: "rgba(239, 68, 68, 0.22)",
          borderBottom: "2px dashed rgba(248, 113, 113, 0.85)",
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "center",
          paddingBottom: 12,
          color: "#fecaca",
          fontSize: 20,
          fontWeight: 700,
          letterSpacing: 2,
        }}
      >
        IG REELS TOP CHROME ZONE ({top}px)
      </div>
      <div
        style={{
          position: "absolute",
          top,
          right: 0,
          bottom,
          width: right,
          background: "rgba(239, 68, 68, 0.18)",
          borderLeft: "2px dashed rgba(248, 113, 113, 0.85)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 34,
          paddingBottom: 42,
        }}
      >
        {["♡", "💬", "➤", "⋯"].map((icon, i) => (
          <div
            key={i}
            style={{
              width: 68,
              height: 68,
              borderRadius: 999,
              border: "2px solid rgba(254, 202, 202, 0.7)",
              background: "rgba(15, 23, 42, 0.45)",
              color: "#fecaca",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 28,
            }}
          >
            {icon}
          </div>
        ))}
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: bottom,
          background: "rgba(239, 68, 68, 0.22)",
          borderTop: "2px dashed rgba(248, 113, 113, 0.85)",
          display: "flex",
          flexDirection: "column",
          justifyContent: "flex-start",
          padding: "20px 36px",
          color: "#fecaca",
          fontSize: 20,
          fontWeight: 700,
          letterSpacing: 2,
        }}
      >
        IG REELS CAPTION & AUDIO DRAWER ({bottom}px)
      </div>
    </div>
  );
};
