import React, { useMemo, useState } from "react";
import {
  studioApi,
  type PreflightCheck,
  type PublishingItem,
  type StudioPreflightReport,
} from "../api";

type Props = {
  items: PublishingItem[];
  preflight: StudioPreflightReport | null;
  onRefresh: () => Promise<void>;
  onRefreshPreflight: () => Promise<void>;
  onOpenItem: (itemId: string) => void;
  onToast: (message: string, kind?: "success" | "error") => void;
};

const toDayKey = (date: Date): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const toLocalDatetimeInput = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day}T${hh}:${mm}`;
};

const formatTimeShort = (iso: string | null): string => {
  if (!iso) return "--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

const statusPillClass = (status: PreflightCheck["status"]): string => {
  switch (status) {
    case "ready":
      return "status-optimal";
    case "warn":
      return "status-queued";
    case "missing":
      return "status-failed";
    case "offline":
      return "status-running";
  }
};

export const SchedulePreflightView: React.FC<Props> = ({
  items,
  preflight,
  onRefresh,
  onRefreshPreflight,
  onOpenItem,
  onToast,
}) => {
  const [horizonDays, setHorizonDays] = useState<7 | 14>(7);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editDatetime, setEditDatetime] = useState<string>("");
  const [selectedQueuedId, setSelectedQueuedId] = useState<string | null>(null);
  const [refreshingPreflight, setRefreshingPreflight] = useState(false);

  const queuedItems = useMemo(
    () => items.filter((i) => i.state === "queued"),
    [items],
  );
  const activeQueuedId =
    selectedQueuedId && queuedItems.some((q) => q.id === selectedQueuedId)
      ? selectedQueuedId
      : (queuedItems[0]?.id ?? null);

  const days = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return Array.from({ length: horizonDays }, (_, offset) => {
      const date = new Date(start.getTime() + offset * 24 * 60 * 60 * 1000);
      return {
        offset,
        date,
        dayKey: toDayKey(date),
        weekday: date
          .toLocaleDateString([], { weekday: "short" })
          .toUpperCase(),
        dayNum: date.getDate(),
        monthLabel: date.toLocaleDateString([], { month: "short" }),
        isToday: offset === 0,
      };
    });
  }, [horizonDays]);

  const itemsByDay = useMemo(() => {
    const map = new Map<string, PublishingItem[]>();
    for (const item of items) {
      const rawTs =
        item.state === "published"
          ? (item.publishedAt ?? item.scheduledAt)
          : item.scheduledAt;
      if (!rawTs) continue;
      const d = new Date(rawTs);
      if (Number.isNaN(d.getTime())) continue;
      const key = toDayKey(d);
      const bucket = map.get(key) ?? [];
      bucket.push(item);
      map.set(key, bucket);
    }
    for (const bucket of map.values()) {
      bucket.sort((a, b) =>
        String(a.scheduledAt ?? a.publishedAt ?? "").localeCompare(
          String(b.scheduledAt ?? b.publishedAt ?? ""),
        ),
      );
    }
    return map;
  }, [items]);

  const gapDayCount = useMemo(
    () => days.filter((d) => (itemsByDay.get(d.dayKey)?.length ?? 0) === 0).length,
    [days, itemsByDay],
  );
  const scheduledCount = useMemo(
    () => items.filter((i) => i.state === "approved").length,
    [items],
  );
  const publishedCount = useMemo(
    () => items.filter((i) => i.state === "published").length,
    [items],
  );

  const handleShiftApproved = async (item: PublishingItem, deltaDays: number) => {
    const base = item.scheduledAt ? new Date(item.scheduledAt) : new Date();
    const next = new Date(base.getTime() + deltaDays * 24 * 60 * 60 * 1000);
    setBusyId(item.id);
    try {
      await studioApi.rescheduleItem(item.id, next.toISOString());
      await onRefresh();
      onToast(
        `Rescheduled "${item.title}" to ${next.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} ${formatTimeShort(next.toISOString())}.`,
        "success",
      );
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Reschedule failed",
        "error",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveCustomReschedule = async (item: PublishingItem) => {
    if (!editDatetime) return;
    const next = new Date(editDatetime);
    if (Number.isNaN(next.getTime())) {
      onToast("Choose a valid schedule date & time.", "error");
      return;
    }
    setBusyId(item.id);
    try {
      await studioApi.rescheduleItem(item.id, next.toISOString());
      setEditingItemId(null);
      await onRefresh();
      onToast(`Updated schedule for "${item.title}".`, "success");
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Reschedule failed",
        "error",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleScheduleQueuedOnDay = async (dayDate: Date) => {
    const queued = queuedItems.find((q) => q.id === activeQueuedId);
    if (!queued) return;
    const slot = new Date(dayDate.getTime());
    slot.setHours(9, 30, 0, 0);
    if (slot.getTime() < Date.now() + 5 * 60 * 1000) {
      slot.setTime(Date.now() + 60 * 60 * 1000);
    }
    setBusyId(queued.id);
    try {
      await studioApi.approveItem(queued.id, slot.toISOString());
      await onRefresh();
      onToast(
        `Approved & scheduled "${queued.title}" for ${slot.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} ${formatTimeShort(slot.toISOString())}.`,
        "success",
      );
    } catch (error) {
      onToast(
        error instanceof Error ? error.message : "Failed to schedule reel",
        "error",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRefreshPreflight = async () => {
    setRefreshingPreflight(true);
    try {
      await onRefreshPreflight();
      onToast("Re-verified local engine preflight checks.", "success");
    } finally {
      setRefreshingPreflight(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Header */}
      <div className="view-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="view-title">
            Publishing Calendar &amp; Local Engine Preflight
          </h1>
          <p className="view-subtitle">
            Plan your Reel cadence across upcoming days, reschedule approved items in one click, and verify local binaries &amp; credentials without exposing secrets.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            className={`btn btn-sm ${horizonDays === 7 ? "btn-cyan" : ""}`}
            data-testid="calendar-7d-btn"
            onClick={() => setHorizonDays(7)}
          >
            7-Day Sprint
          </button>
          <button
            type="button"
            className={`btn btn-sm ${horizonDays === 14 ? "btn-cyan" : ""}`}
            data-testid="calendar-14d-btn"
            onClick={() => setHorizonDays(14)}
          >
            14-Day Horizon
          </button>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="refresh-preflight-btn"
            disabled={refreshingPreflight}
            onClick={() => void handleRefreshPreflight()}
          >
            {refreshingPreflight ? "Checking…" : "Re-run Preflight"}
          </button>
        </div>
      </div>

      {/* Section 1: Publishing Calendar */}
      <section className="panel" data-testid="publishing-calendar-grid">
        <div className="panel-title">
          <span>Publishing Schedule ({horizonDays}-Day Window)</span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span className="status-pill status-approved">
              {scheduledCount} APPROVED
            </span>
            <span className="status-pill status-published">
              {publishedCount} PUBLISHED
            </span>
            <span
              className={`status-pill ${gapDayCount > 0 ? "status-queued" : "status-optimal"}`}
              data-testid="calendar-gap-badge"
            >
              {gapDayCount > 0
                ? `${gapDayCount} OPEN DAY(S)`
                : "FULL CADENCE"}
            </span>
          </div>
        </div>

        <div className="calendar-grid">
          {days.map((day) => {
            const dayItems = itemsByDay.get(day.dayKey) ?? [];
            return (
              <div
                key={day.dayKey}
                data-testid={`calendar-day-${day.dayKey}`}
                className={`calendar-day-col ${day.isToday ? "today" : ""}`}
              >
                <div className="calendar-day-header">
                  <div>
                    <div className="calendar-weekday">{day.weekday}</div>
                    <div className="calendar-date">
                      {day.monthLabel} {day.dayNum}
                    </div>
                  </div>
                  {day.isToday && (
                    <span className="status-pill status-queued">TODAY</span>
                  )}
                </div>

                <div className="calendar-day-body">
                  {dayItems.map((item) => {
                    const isApproved = item.state === "approved";
                    const isEditing = editingItemId === item.id;
                    return (
                      <div
                        key={item.id}
                        data-testid={`calendar-item-${item.id}`}
                        className="calendar-event-card"
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 4,
                          }}
                        >
                          <span
                            className={`status-pill status-${item.state}`}
                            style={{ fontSize: 9.5, padding: "1px 6px" }}
                          >
                            {item.state}
                          </span>
                          <span
                            style={{
                              fontFamily: "var(--font-mono)",
                              fontSize: 10.5,
                              color: "var(--text-muted)",
                            }}
                          >
                            {formatTimeShort(
                              item.state === "published"
                                ? (item.publishedAt ?? item.scheduledAt)
                                : item.scheduledAt,
                            )}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => onOpenItem(item.id)}
                          style={{
                            background: "transparent",
                            border: "none",
                            padding: 0,
                            textAlign: "left",
                            fontSize: 12,
                            fontWeight: 600,
                            lineHeight: 1.3,
                            color: "var(--text-primary)",
                            cursor: "pointer",
                          }}
                        >
                          {item.title}
                        </button>

                        {isApproved && !isEditing && (
                          <div style={{ display: "flex", gap: 4, marginTop: 2 }}>
                            <button
                              type="button"
                              className="filter-chip"
                              style={{ padding: "2px 6px", fontSize: 10.5 }}
                              data-testid={`reschedule-plus1d-${item.id}`}
                              disabled={busyId === item.id}
                              onClick={() => void handleShiftApproved(item, 1)}
                            >
                              +1d
                            </button>
                            <button
                              type="button"
                              className="filter-chip"
                              style={{ padding: "2px 6px", fontSize: 10.5 }}
                              disabled={busyId === item.id}
                              onClick={() => {
                                setEditingItemId(item.id);
                                setEditDatetime(
                                  item.scheduledAt
                                    ? toLocalDatetimeInput(item.scheduledAt)
                                    : "",
                                );
                              }}
                            >
                              Move
                            </button>
                          </div>
                        )}

                        {isApproved && isEditing && (
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: 5,
                              marginTop: 4,
                            }}
                          >
                            <input
                              type="datetime-local"
                              className="input"
                              style={{ padding: "4px 6px", fontSize: 11 }}
                              value={editDatetime}
                              onChange={(e) => setEditDatetime(e.target.value)}
                            />
                            <div style={{ display: "flex", gap: 4 }}>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                style={{ flex: 1, padding: "3px 6px", fontSize: 11 }}
                                disabled={busyId === item.id}
                                onClick={() =>
                                  void handleSaveCustomReschedule(item)
                                }
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ padding: "3px 6px", fontSize: 11 }}
                                onClick={() => setEditingItemId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {dayItems.length === 0 && (
                    <div className="calendar-gap-slot">
                      <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                        No Reel scheduled
                      </span>
                      {activeQueuedId && (
                        <button
                          type="button"
                          className="filter-chip"
                          data-testid={`schedule-gap-day-${day.offset}`}
                          style={{ fontSize: 10.5, padding: "3px 7px" }}
                          disabled={busyId !== null}
                          onClick={() => void handleScheduleQueuedOnDay(day.date)}
                        >
                          + Fill Slot
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Ready-to-Schedule Queued Reels Strip */}
        <div
          data-testid="queued-schedule-rail"
          style={{
            marginTop: 14,
            paddingTop: 12,
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            <strong>Queued Reels Ready to Schedule ({queuedItems.length}):</strong>{" "}
            {queuedItems.length > 0
              ? "Select a queued clip below, then click + Fill Slot on any open calendar day to approve & schedule."
              : "All queued items have been scheduled or reviewed."}
          </div>
          {queuedItems.length > 0 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {queuedItems.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  data-testid={`queued-chip-${q.id}`}
                  className={`filter-chip ${q.id === activeQueuedId ? "active" : ""}`}
                  onClick={() => setSelectedQueuedId(q.id)}
                >
                  {q.title.slice(0, 38)}
                  {q.title.length > 38 ? "…" : ""}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Section 2: Read-Only Local Engine Preflight Dashboard */}
      <section className="panel" data-testid="preflight-health-matrix">
        <div className="panel-title">
          <span>Read-Only Local Engine Preflight Health</span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              ZERO NETWORK · SECRETS REDACTED
            </span>
            {preflight && (
              <>
                <span className="status-pill status-optimal">
                  {preflight.summary.ready} READY
                </span>
                {preflight.summary.warn > 0 && (
                  <span className="status-pill status-queued">
                    {preflight.summary.warn} OPTIONAL / WARN
                  </span>
                )}
                {preflight.summary.missing > 0 && (
                  <span className="status-pill status-failed">
                    {preflight.summary.missing} MISSING
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {!preflight ? (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
            Running local preflight diagnostics…
          </div>
        ) : (
          <div className="preflight-grid">
            {preflight.checks.map((check) => (
              <div
                key={check.id}
                data-testid={`preflight-card-${check.id}`}
                className="preflight-card"
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: 8,
                  }}
                >
                  <div>
                    <div className="qa-stat-label">{check.category}</div>
                    <div
                      style={{
                        fontWeight: 700,
                        fontSize: 14,
                        marginTop: 2,
                      }}
                    >
                      {check.label}
                    </div>
                  </div>
                  <span
                    className={`status-pill ${statusPillClass(check.status)}`}
                  >
                    {check.status}
                  </span>
                </div>

                <div
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 12,
                    color: "var(--text-primary)",
                  }}
                >
                  {check.summary}
                </div>

                <div
                  style={{
                    fontSize: 12,
                    color: "var(--text-secondary)",
                    lineHeight: 1.45,
                  }}
                >
                  {check.detail}
                </div>

                {check.actionCommand && (
                  <div
                    style={{
                      marginTop: "auto",
                      padding: "6px 9px",
                      borderRadius: 8,
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      fontFamily: "var(--font-mono)",
                      fontSize: 11,
                      color: "var(--accent-cyan)",
                      wordBreak: "break-word",
                    }}
                  >
                    $ {check.actionCommand}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
