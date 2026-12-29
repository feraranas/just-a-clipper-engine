import React, { useEffect, useRef, useState } from "react";
import {
  studioApi,
  type MediaQaReport,
  type PublishingItem,
} from "../api";

type Props = {
  items: PublishingItem[];
  showSafeZone: boolean;
  onToggleSafeZone: () => void;
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: "success" | "error") => void;
};

export const CompareView: React.FC<Props> = ({
  items,
  showSafeZone,
  onToggleSafeZone,
  onRefresh,
  onToast,
}) => {
  const [leftId, setLeftId] = useState<string>(items[0]?.id ?? "");
  const [rightId, setRightId] = useState<string>(items[1]?.id ?? items[0]?.id ?? "");
  const [leftQa, setLeftQa] = useState<MediaQaReport | null>(null);
  const [rightQa, setRightQa] = useState<MediaQaReport | null>(null);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const leftVideo = useRef<HTMLVideoElement | null>(null);
  const rightVideo = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!leftId && items[0]) setLeftId(items[0].id);
    if (!rightId && items[1]) setRightId(items[1].id);
  }, [items, leftId, rightId]);

  useEffect(() => {
    if (!leftId) return;
    studioApi
      .getItemQa(leftId)
      .then((res) => setLeftQa(res.qa))
      .catch(() => setLeftQa(null));
  }, [leftId]);

  useEffect(() => {
    if (!rightId) return;
    studioApi
      .getItemQa(rightId)
      .then((res) => setRightQa(res.qa))
      .catch(() => setRightQa(null));
  }, [rightId]);

  const leftItem = items.find((i) => i.id === leftId) ?? null;
  const rightItem = items.find((i) => i.id === rightId) ?? null;

  const toggleSyncPlay = async () => {
    const a = leftVideo.current;
    const b = rightVideo.current;
    if (!a || !b) return;
    if (playing) {
      a.pause();
      b.pause();
      setPlaying(false);
    } else {
      const t = a.currentTime;
      b.currentTime = Number.isFinite(b.duration) ? Math.min(t, b.duration) : 0;
      await Promise.allSettled([a.play(), b.play()]);
      setPlaying(true);
    }
  };

  const resetSync = () => {
    if (leftVideo.current) leftVideo.current.currentTime = 0;
    if (rightVideo.current) rightVideo.current.currentTime = 0;
  };

  const approveWinner = async (winner: PublishingItem, loser: PublishingItem | null) => {
    setBusy(true);
    try {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      if (winner.state === "queued") {
        await studioApi.approveItem(winner.id, tomorrow);
      }
      if (
        loser &&
        loser.id !== winner.id &&
        ["queued", "approved"].includes(loser.state)
      ) {
        await studioApi.rejectItem(
          loser.id,
          `Outperformed in A/B Compare Lab by ${winner.title}`,
        );
      }
      await onRefresh();
      onToast(`Approved winner: ${winner.title}`, "success");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Action failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const renderSlot = (
    label: string,
    selected: string,
    onChange: (id: string) => void,
    item: PublishingItem | null,
    qa: MediaQaReport | null,
    other: PublishingItem | null,
    ref: React.MutableRefObject<HTMLVideoElement | null>,
  ) => (
    <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="panel-title" style={{ marginBottom: 0 }}>
        <span>{label}</span>
        {item && (
          <span className={`status-pill status-${item.state}`}>{item.state}</span>
        )}
      </div>
      <select
        className="select"
        value={selected}
        onChange={(e) => onChange(e.target.value)}
      >
        {items.map((entry) => (
          <option key={entry.id} value={entry.id}>
            [{entry.state}] {entry.title} ({entry.treatmentId ?? "classic"})
          </option>
        ))}
      </select>

      {item && (
        <>
          <div style={{ display: "flex", justifyContent: "center" }}>
            <div className="phone-bezel" style={{ width: 274 }}>
              <div className="phone-notch" />
              <div className="phone-screen">
                <video
                  key={item.id}
                  ref={ref}
                  src={`/api/items/${encodeURIComponent(item.id)}/preview`}
                  controls
                  playsInline
                  muted={label === "Candidate B"}
                />
                {showSafeZone && (
                  <div className="ig-safezone-hud">
                    <div className="ig-zone-top">IG TOP CHROME</div>
                    <div className="ig-zone-right">
                      <span>♡</span>
                      <span>💬</span>
                      <span>➤</span>
                    </div>
                    <div className="ig-zone-bottom">IG CAPTION DRAWER</div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="qa-grid">
            <div className="qa-stat">
              <div className="qa-stat-label">Loudness</div>
              <div className="qa-stat-val">
                {qa?.loudness.integratedLufs !== null && qa?.loudness.integratedLufs !== undefined
                  ? `${qa.loudness.integratedLufs} LUFS`
                  : "—"}
              </div>
            </div>
            <div className="qa-stat">
              <div className="qa-stat-label">Safe-Zone</div>
              <div className="qa-stat-val">
                {qa ? `${qa.safeZone.score}/100` : "—"}
              </div>
            </div>
            <div className="qa-stat">
              <div className="qa-stat-label">Size</div>
              <div className="qa-stat-val">
                {qa ? `${(qa.sizeBytes / 1024).toFixed(0)} KB` : "—"}
              </div>
            </div>
          </div>

          {item.state === "queued" && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => void approveWinner(item, other)}
            >
              Approve {label} as Winner
            </button>
          )}
        </>
      )}
    </div>
  );

  return (
    <div>
      <div className="view-header">
        <div>
          <h1 className="view-title">A/B Visual Compare Lab</h1>
          <p className="view-subtitle">
            Compare two template variations side-by-side with synchronized playback, shared IG Safe-Zone overlay, and quantitative LUFS &amp; Safe-Zone telemetry.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void toggleSyncPlay()}>
            {playing ? "Pause Both" : "Play Synchronized"}
          </button>
          <button type="button" className="btn btn-sm" onClick={resetSync}>
            Restart Both
          </button>
          <button
            type="button"
            className={`btn btn-sm ${showSafeZone ? "btn-danger" : ""}`}
            onClick={onToggleSafeZone}
          >
            {showSafeZone ? "Hide Safe-Zone" : "Show Safe-Zone"}
          </button>
        </div>
      </div>

      {items.length < 2 ? (
        <div className="panel" style={{ color: "var(--text-secondary)" }}>
          Render at least two variations (try Batch A/B Matrix Render in Template Playground) to compare side-by-side.
        </div>
      ) : (
        <div className="compare-grid" data-testid="compare-lab-grid">
          {renderSlot("Candidate A", leftId, setLeftId, leftItem, leftQa, rightItem, leftVideo)}
          {renderSlot("Candidate B", rightId, setRightId, rightItem, rightQa, leftItem, rightVideo)}
        </div>
      )}
    </div>
  );
};
