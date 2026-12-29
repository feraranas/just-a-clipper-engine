import React, { useState } from "react";
import { studioApi, type CandidateReview } from "../api";

type Props = {
  reviews: CandidateReview[];
  available: boolean;
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: "success" | "error") => void;
};

const formatSec = (value: number): string => {
  const s = Math.max(0, Math.floor(value));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export const CandidatesView: React.FC<Props> = ({
  reviews,
  available,
  onRefresh,
  onToast,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSelect = async (
    review: CandidateReview,
    candidateId: string,
  ) => {
    if (!review.reviewHash) return;
    setBusyId(`${review.reviewId}:${candidateId}`);
    try {
      await studioApi.selectCandidate(
        review.reviewId,
        review.reviewHash,
        candidateId,
      );
      await onRefresh();
      onToast(`Selected candidate ${candidateId} with verified fingerprint.`, "success");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Selection failed", "error");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <div className="view-header">
        <div>
          <h1 className="view-title">Candidate Moments &amp; Jev Workbench</h1>
          <p className="view-subtitle">
            Compare transcript-LLM candidate windows and Jev hook/clarity/standalone scores on a visual timeline before committing a render or explainer.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void onRefresh()}>
          Refresh
        </button>
      </div>

      {!available || reviews.length === 0 ? (
        <div className="panel" style={{ color: "var(--text-secondary)", fontSize: 13.5 }}>
          No candidate reviews found in <code>candidate-reviews.sqlite</code> yet. Run <code>npm run studio:demo</code> or <code>npm run candidates:review</code> to populate Jev-scored candidates.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {reviews.map((review) => {
            const candidates = review.review?.candidates ?? [];
            const maxEnd = Math.max(
              1,
              ...candidates.map((c) => Number(c.endSeconds ?? 0)),
              900,
            );
            return (
              <section key={review.reviewId} className="panel" data-testid={`candidate-review-${review.reviewId}`}>
                <div className="panel-title">
                  <span>{review.source?.title ?? review.reviewId}</span>
                  <span className={`status-pill status-${review.state}`}>
                    {review.state}
                  </span>
                </div>

                {/* Visual Clip Timeline Bar */}
                <div style={{ marginBottom: 16 }}>
                  <div
                    style={{
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      color: "var(--text-muted)",
                      marginBottom: 6,
                    }}
                  >
                    SOURCE VIDEO TIMELINE · {candidates.length} CANDIDATE MOMENTS
                  </div>
                  <div
                    style={{
                      position: "relative",
                      height: 28,
                      borderRadius: 8,
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      overflow: "hidden",
                    }}
                  >
                    {candidates.map((c) => {
                      const left = (c.startSeconds / maxEnd) * 100;
                      const width = Math.max(
                        3,
                        ((c.endSeconds - c.startSeconds) / maxEnd) * 100,
                      );
                      const isWinner = review.selection === c.candidateId;
                      return (
                        <div
                          key={c.candidateId}
                          title={`#${c.rank} ${c.title} (${formatSec(c.startSeconds)}–${formatSec(c.endSeconds)})`}
                          style={{
                            position: "absolute",
                            left: `${left}%`,
                            width: `${width}%`,
                            top: 4,
                            bottom: 4,
                            borderRadius: 5,
                            background: isWinner
                              ? "var(--accent-emerald)"
                              : "var(--accent-amber)",
                            opacity: isWinner ? 0.95 : 0.72,
                          }}
                        />
                      );
                    })}
                  </div>
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                    gap: 12,
                  }}
                >
                  {candidates.map((c) => {
                    const isSelected = review.selection === c.candidateId;
                    const scores: [string, number | undefined][] = [
                      ["Overall", c.jev?.overall],
                      ["Hook", c.jev?.hook],
                      ["Clarity", c.jev?.clarity],
                      ["Standalone", c.jev?.standalone],
                    ];
                    return (
                      <div
                        key={c.candidateId}
                        style={{
                          padding: 14,
                          borderRadius: 13,
                          background: "var(--bg-card)",
                          border: `1.5px solid ${isSelected ? "var(--accent-emerald)" : "var(--border-subtle)"}`,
                          display: "flex",
                          flexDirection: "column",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <div>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              marginBottom: 6,
                              fontFamily: "var(--font-mono)",
                              fontSize: 11,
                              color: "var(--accent-amber)",
                            }}
                          >
                            <span>RANK #{c.rank}</span>
                            <span>
                              {formatSec(c.startSeconds)} → {formatSec(c.endSeconds)}
                            </span>
                          </div>
                          <div style={{ fontWeight: 700, fontSize: 14.5, marginBottom: 8 }}>
                            {c.title}
                          </div>
                          <p
                            style={{
                              margin: "0 0 10px",
                              fontSize: 12.5,
                              lineHeight: 1.45,
                              color: "var(--text-secondary)",
                            }}
                          >
                            “{c.excerpt}”
                          </p>
                          {c.jev && (
                            <div
                              style={{
                                display: "grid",
                                gridTemplateColumns: "1fr 1fr",
                                gap: 8,
                                marginBottom: 8,
                              }}
                            >
                              {scores.map(([label, val]) =>
                                val !== undefined ? (
                                  <div key={label}>
                                    <div
                                      style={{
                                        display: "flex",
                                        justifyContent: "space-between",
                                        fontSize: 11,
                                        fontFamily: "var(--font-mono)",
                                        color: "var(--text-muted)",
                                      }}
                                    >
                                      <span>{label}</span>
                                      <strong style={{ color: "var(--text-primary)" }}>
                                        {Math.round(val * 100)}
                                      </strong>
                                    </div>
                                    <div className="score-bar-track">
                                      <div
                                        className="score-bar-fill"
                                        style={{ width: `${Math.round(val * 100)}%` }}
                                      />
                                    </div>
                                  </div>
                                ) : null,
                              )}
                            </div>
                          )}
                          {c.jev?.rationale && (
                            <div
                              style={{
                                fontSize: 11.5,
                                color: "var(--text-muted)",
                                fontStyle: "italic",
                              }}
                            >
                              Jev: {c.jev.rationale}
                            </div>
                          )}
                        </div>

                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                          {isSelected ? (
                            <span className="status-pill status-selected">
                              ✓ Selected Winner
                            </span>
                          ) : review.state === "awaiting_selection" && !c.blocked ? (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              data-testid={`select-candidate-${c.candidateId}`}
                              disabled={busyId !== null}
                              onClick={() => void handleSelect(review, c.candidateId)}
                            >
                              Select Candidate
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
