import React, { useState } from "react";
import { studioApi, type DebugJobSummary, type StudioJob } from "../api";

type Props = {
  studioJobs: StudioJob[];
  debugJobs: DebugJobSummary[];
  onOpenItem: (itemId: string) => void;
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: "success" | "error") => void;
};

export const JobsView: React.FC<Props> = ({
  studioJobs,
  debugJobs,
  onOpenItem,
  onRefresh,
  onToast,
}) => {
  const [capturingId, setCapturingId] = useState<string | null>(null);

  const handleCapture = async (jobId: string) => {
    setCapturingId(jobId);
    try {
      const res = await studioApi.captureFixture(jobId);
      onToast(
        `Captured sanitized regression fixture (${res.eventCount} events) for job ${jobId.slice(0, 8)}…`,
        "success",
      );
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Fixture capture failed",
        "error",
      );
    } finally {
      setCapturingId(null);
    }
  };

  return (
    <div>
      <div className="view-header">
        <div>
          <h1 className="view-title">Live Pipeline Jobs &amp; Telemetry</h1>
          <p className="view-subtitle">
            Real-time Server-Sent Events stream for local Remotion renders plus diagnostic job history with one-click Regression Fixture Capture.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <a
            href="/debug/jobs"
            className="btn btn-sm"
            style={{ textDecoration: "none" }}
          >
            Open Full Debug Table ↗
          </a>
          <button type="button" className="btn btn-sm" onClick={() => void onRefresh()}>
            Refresh
          </button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
        <section className="panel">
          <div className="panel-title">
            <span>Live Studio Render Jobs (SSE)</span>
            <span>{studioJobs.length} job(s)</span>
          </div>
          {studioJobs.length === 0 ? (
            <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
              No renders launched in this session yet. Use Template Playground or Re-render in Theater to stream live progress here.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {studioJobs.map((job) => (
                <div
                  key={job.jobId}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: "var(--bg-card)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <strong style={{ fontSize: 13.5 }}>{job.title}</strong>
                    <span className={`status-pill status-${job.status}`}>
                      {job.status}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                    {job.message}
                  </div>
                  <div className="score-bar-track">
                    <div
                      className="score-bar-fill"
                      style={{
                        width: `${Math.round(
                          ((job.status === "completed"
                            ? job.totalCount
                            : job.completedCount) /
                            Math.max(1, job.totalCount)) *
                            100,
                        )}%`,
                      }}
                    />
                  </div>
                  {job.itemIds.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {job.itemIds.map((itemId, idx) => (
                        <button
                          key={itemId}
                          type="button"
                          className="btn btn-cyan btn-sm"
                          onClick={() => onOpenItem(itemId)}
                        >
                          Inspect Reel #{idx + 1} in Theater →
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-title">
            <span>Diagnostic Jobs &amp; Regression Triage</span>
            <span>{debugJobs.length} job(s)</span>
          </div>
          {debugJobs.length === 0 ? (
            <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
              No diagnostic jobs recorded in the local job store yet.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {debugJobs.map((job) => (
                <div
                  key={job.jobId}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: "var(--bg-card)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {job.title || `Video ${job.videoId}`}
                    </div>
                    <div
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                        color: "var(--text-muted)",
                        marginTop: 3,
                      }}
                    >
                      {job.jobId.slice(0, 12)}… · {job.renderKey ?? "audiogram-basic@1"}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <span className={`status-pill status-${job.status}`}>
                      {job.status}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid={`capture-fixture-${job.jobId}`}
                      disabled={capturingId === job.jobId}
                      onClick={() => void handleCapture(job.jobId)}
                    >
                      {capturingId === job.jobId ? "Capturing…" : "Capture Fixture"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
