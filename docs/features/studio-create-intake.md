---
feature: studio-create-intake
status: COMPLETE
design-reviewed: true
implementation-reconciled: true
---
# Clipper Studio Create Intake (YouTube URL & Local Media Drop-In)

Add a zero-terminal **Create Studio** intake workflow inside Clipper Studio (`/studio`) supporting both YouTube URL pipeline launches (`audiogram-url.mjs` / `candidate-review-run.mjs`) and offline local audio/video drop-in projects stored in `studio-projects.sqlite` with FFmpeg audio extraction, 120-point RMS waveform peak analysis, caption import/alignment, and deterministic Remotion rendering into the local approval queue.

## Mermaid flowchart

```mermaid
flowchart LR
  USER[Producer in Create Studio] --> YT[YouTube URL Intake Form]
  USER --> UP[Local Audio/Video Drop-In]
  YT --> API[scripts/studio-api.mjs]
  UP --> API
  API --> PROJ[scripts/studio-projects.mjs & studio-projects.sqlite]
  PROJ --> FFMPEG[FFmpeg Audio WAV + 120-pt RMS Waveform]
  API --> SUB[audiogram-url.mjs / candidate-review-run.mjs]
  PROJ --> REM[Local Remotion Renderer + storeArtifact]
  REM --> PUB[(Publishing Ledger SQLite: queued)]
  SUB --> PUB
  API --> SSE[SSE Live Progress Stream]
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
  [*] --> IntakeSubmitted
  IntakeSubmitted --> ValidationFailed: invalid YouTube URL, unsupported file, or offline block
  IntakeSubmitted --> AnalyzingMedia: FFmpeg WAV extract + RMS peaks + caption parse
  AnalyzingMedia --> ProjectReady: saved to studio-projects.sqlite
  ProjectReady --> Rendering: local Remotion render with trim & template
  Rendering --> QueuedForApproval: durable storeArtifact -> publishing ledger (queued)
  IntakeSubmitted --> YouTubeJobRunning: subprocess launched (online mode)
  YouTubeJobRunning --> Completed: outputs enqueued or candidates ready
  YouTubeJobRunning --> Failed: subprocess error reported via SSE
  QueuedForApproval --> [*]
```

## Human approval and external-side-effect boundaries

- Local media uploads, FFmpeg audio/waveform extraction, and project renders run 100% locally with zero network calls.
- YouTube URL pipeline launches (`POST /api/studio/jobs/youtube-url`) respect `AUDIOGRAM_VERIFY_OFFLINE=1` (failing closed with `403` when offline mode is active) and never execute live publishing; every rendered clip enters the publishing ledger in `queued` state and requires explicit human approval.
- Uploaded files are bounded in size (50 MB max), allowlisted by extension (`.wav`, `.mp3`, `.m4a`, `.aac`, `.ogg`, `.flac`, `.mp4`, `.mov`, `.webm`), sanitized against path traversal, and stored under `<dataRoot>/studio-projects/<projectId>/`.

## Failure and retry paths

- Invalid YouTube URLs fail closed via `parseYouTubeVideoUrl` before creating jobs or spawning subprocesses.
- Oversized or malformed media uploads fail cleanly with `400`/`413` and remove any partial temp directory before returning.
- Failed Remotion or YouTube subprocess jobs record `status: "failed"` on the tracked Studio job and emit SSE notifications without corrupting existing projects or ledger items.

## Invariants

- Every Studio project persists its audio WAV, cover JPEG, 120-point RMS peaks, trim bounds (`0 <= trimStart < trimEnd <= duration`), and timed captions atomically in `studio-projects.sqlite`.
- Rendered project artifacts are promoted via `storeArtifact(...)` and always enqueued in `queued` state (never auto-approved or auto-published).
- YouTube URL launches fail closed when `AUDIOGRAM_VERIFY_OFFLINE=1` is set unless explicitly stubbed in tests.

## Changed/unchanged summary

- **Changed:** Added `scripts/studio-projects.mjs` (SQLite project store, FFmpeg WAV/cover/RMS waveform extractor, SRT/transcript timed caption parser, trimmed Remotion project renderer), new `/api/studio/projects/*` and `/api/studio/jobs/youtube-url` endpoints in `scripts/studio-api.mjs`, `src/studio/components/CreateView.tsx` in Clipper Studio, and seeded a sample project in `scripts/studio-demo-seed.mjs`.
- **Unchanged:** Existing publishing ledger transitions, approval/rejection gates, live publishing worker/dispatcher safety, MCP tools, and legacy `/` & `/debug/jobs` views.

## Implementation reconciliation and deviations

Implemented in `scripts/studio-projects.mjs`, `scripts/studio-api.mjs`, `scripts/publishing-server.mjs`, `scripts/studio-demo-seed.mjs`, `src/studio/api.ts`, `src/studio/App.tsx`, `src/studio/components/CreateView.tsx`, `src/studio/components/PlaygroundView.tsx`, `public/studio/`, `scripts/studio-projects.test.mjs`, and `scripts/studio-ui-browser-check.mjs`.

- **Reconciled behavior:** Create Studio (`/studio` -> Create Studio tab) exposes both a YouTube URL pipeline deck (strict `parseYouTubeVideoUrl` validation, Direct Render vs Candidate Review + Jev mode, `transcript-llm` vs `youtube-heatmap` selector, Broadcast Suite template/variation selection, `AUDIOGRAM_VERIFY_OFFLINE=1` fail-closed guard) and an offline Local Audio/Video Drop-In deck (extension allowlist, 50 MB upload cap, FFmpeg WAV + cover extraction, 120-pt RMS waveform peak analysis, SRT/JSON/plain-text caption timing, SQLite `studio-projects.sqlite` persistence, Range-capable audio/cover streaming, and local Remotion rendering into `queued` approval items via `storeArtifact`).
- **Deviations / additions:** Added a 1-click `+ Load Built-In Podcast Sample` button (`POST /api/studio/projects/from-sample`), seeded a demo project in `studio-demo-seed.mjs`, wired `Preview in Playground` so any Studio Project loads its own audio, cover, title, and captions straight into the live `@remotion/player` Playground, and aligned project card badge alignment after visually inspecting `00-create-studio.png`.
- **Verification:** `npm run studio:build`, `npm run lint` (0 errors, 0 warnings, 0 suppressions), `scripts/studio-projects.test.mjs` & `scripts/studio-api.test.mjs`, `scripts/studio-ui-browser-check.mjs` (all 7 views passing, visually inspected `00-create-studio.png`), plus full `npm run test:ci` & 17 Tear models via pre-push hook.
