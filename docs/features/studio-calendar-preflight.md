---
feature: studio-calendar-preflight
status: COMPLETE
design-reviewed: true
implementation-reconciled: true
---
# Clipper Studio Publishing Calendar & Read-Only Local Engine Preflight Dashboard

Add a visual **Publishing Calendar** (7-day / 14-day schedule grid with gap alerts, 1-click rescheduling of `approved` Reels, and quick-scheduling of `queued` Reels) alongside a **Read-Only Local Engine Preflight Dashboard** (`GET /api/studio/preflight`) inside Clipper Studio (`/studio`) that verifies local binaries (`ffmpeg`/`ffprobe`, `yt-dlp`), OAuth/LLM/Jev/Instagram configuration readiness, and durable storage health without ever executing network calls or exposing credentials.

## Mermaid flowchart

```mermaid
flowchart LR
  USER[Producer in Calendar & Preflight] --> CAL[7-Day / 14-Day Publishing Calendar Grid]
  CAL --> RESCHED["POST /api/items/:id/reschedule"]
  CAL --> APPROVE["POST /api/items/:id/approve (Queued -> Approved)"]
  RESCHED --> LEDGER[(Publishing Ledger SQLite)]
  APPROVE --> LEDGER
  USER --> PRE["GET /api/studio/preflight (no-store)"]
  PRE --> CHECK[scripts/studio-preflight.mjs]
  CHECK --> BIN[ffmpeg / ffprobe / yt-dlp version probes]
  CHECK --> CFG[Read-only presence checks: OAuth, LLM, Jev, IG, SQLite]
  CFG --> REDACT[Boolean & Host-Only Sanitized JSON]
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
  [*] --> PreflightRequested
  PreflightRequested --> ProbingLocalEnv: binary versions + local path checks (zero network)
  ProbingLocalEnv --> SanitizedReportReturned: Cache-Control no-store, zero secret strings
  [*] --> ApprovedItemOnCalendar
  ApprovedItemOnCalendar --> Rescheduled: POST /api/items/:id/reschedule (state=approved, hash/caption intact)
  ApprovedItemOnCalendar --> RejectedReschedule: 409 if item is queued, published, failed, or rejected
  Rescheduled --> ApprovedItemOnCalendar
```

## Human approval and external-side-effect boundaries

- `GET /api/studio/preflight` is strictly read-only, makes zero outbound HTTP requests, sets `Cache-Control: no-store`, and never returns API keys, OAuth tokens, client secrets, or token substrings—only status booleans, expiry timestamps, binary version strings, and hostnames.
- `POST /api/items/:id/reschedule` mutates ONLY `scheduled_at` and `updated_at` for items already in `approved` state with intact `approved_artifact_hash` and `approved_caption`; it never bypasses human approval or triggers live publishing.
- Quick-scheduling a `queued` item from the calendar uses the existing explicit `POST /api/items/:id/approve` human-approval gate.

## Failure and retry paths

- Attempting to reschedule a nonexistent item returns `404`; attempting to reschedule a `queued`, `published`, `failed`, or `rejected` item fails closed with `409` and leaves the ledger unchanged.
- Missing optional binaries (`yt-dlp`) or unconfigured external credentials (Google OAuth, Jev, Instagram) report `warn` or `missing` with exact local setup commands (e.g., `npm run youtube:login`, `npm run chatgpt:login`) rather than crashing the Studio.
- When `AUDIOGRAM_VERIFY_OFFLINE=1` is active, the Instagram Publishing preflight check explicitly reports `offline` to reflect the mechanical live-publish lock.

## Invariants

- No secret value from environment variables or OAuth credential files (`OPENAI_API_KEY`, `INSTAGRAM_PAGE_ACCESS_TOKEN`, `TYPESAFE_JEV_API_KEY`, `refresh_token`, `access_token`, `client_secret`) can appear anywhere in `GET /api/studio/preflight` JSON responses.
- `rescheduleApprovedItem` executes inside `BEGIN IMMEDIATE` and refuses any item whose `state !== "approved"` or whose `approvedArtifactHash !== artifactHash` or `approvedCaption !== caption`.
- Every calendar reschedule validates `scheduledAt` as a valid ISO timestamp before committing to SQLite.

## Changed/unchanged summary

- **Changed:** Added `rescheduleApprovedItem` in `scripts/publishing-ledger.mjs`, `POST /api/items/:id/reschedule` in `scripts/publishing-server.mjs`, `scripts/studio-preflight.mjs`, `GET /api/studio/preflight` in `scripts/studio-api.mjs`, `src/studio/components/SchedulePreflightView.tsx`, navigation in `src/studio/App.tsx`, API client helpers in `src/studio/api.ts`, calendar/preflight styles in `src/studio/styles.css`, rebuilt `public/studio/`, plus `scripts/studio-preflight.test.mjs` and offline Chrome E2E verification in `scripts/studio-ui-browser-check.mjs`.
- **Unchanged:** Existing publishing execution/recovery state transitions, live publisher/dispatcher guards, Remotion templates, Brand Kits, and legacy `/` & `/debug/jobs` views.

## Implementation reconciliation and deviations

Implemented across `scripts/publishing-ledger.mjs`, `scripts/publishing-server.mjs`, `scripts/studio-preflight.mjs`, `scripts/studio-api.mjs`, `src/studio/api.ts`, `src/studio/App.tsx`, `src/studio/components/SchedulePreflightView.tsx`, `src/studio/styles.css`, `public/studio/`, `scripts/studio-preflight.test.mjs`, and `scripts/studio-ui-browser-check.mjs`.

- **Reconciled behavior:** `SchedulePreflightView.tsx` renders both a 7-day / 14-day Publishing Schedule board (with `TODAY` highlight, gap alerts, `+1d` / custom datetime rescheduling for `approved` items via `POST /api/items/:id/reschedule`, and explicit human-click `+ Fill Slot` approval scheduling for `queued` items) and a 7-card Read-Only Local Engine Preflight Health Matrix (`FFmpeg & FFprobe`, `yt-dlp`, `YouTube OAuth`, `LLM Clip Selector`, `TypeSafe Jev Reranker`, `Instagram Publishing Gate`, `Durable Storage & SQLite`) with actionable setup commands and zero secret exposure.
- **Deviations / additions:** Added live `ready/total` badge directly onto the `Calendar & Preflight` navigation item so producers immediately see engine health from any Studio tab, and ensured clicking any scheduled Reel title on the calendar navigates straight to that item in Reels Theater.
- **Verification:** `npm run studio:build`, `npm run verify:feature-docs`, `npm run lint` (0 errors, 0 warnings, 0 suppressions), `scripts/studio-preflight.test.mjs` (asserting 0 leaked secrets across 7 secret fixtures & atomic `rescheduleApprovedItem` invariants), `scripts/publishing-ledger.test.mjs`, `AUDIOGRAM_VERIFY_OFFLINE=1 node scripts/studio-ui-browser-check.mjs` (all 10 Studio views passing, visually verified `09-calendar-preflight.png`), plus `clipctl journey studio-ui`, `npm run test:ci`, and 17 Tear models via pre-push hook.
