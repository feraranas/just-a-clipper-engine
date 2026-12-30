---
feature: studio-waveform-caption-editor
status: COMPLETE
design-reviewed: true
implementation-reconciled: true
---
# Clipper Studio Waveform Trimmer & Inline Caption Word Editor

Add a precision **Clip & Caption Editor** view inside Clipper Studio (`/studio`) backed by `PATCH /api/studio/projects/:projectId` so producers can interactively drag In/Out trim handles over a project's 120-point RMS waveform, scrub and edit individual spoken caption words (inline text fix, ms timing nudges, split/merge/delete, Whisper subword merging, global find-and-replace) with instant frame-accurate `@remotion/player` preview, persist edits to `studio-projects.sqlite`, and render the trimmed final MP4 directly into the local approval queue.

## Mermaid flowchart

```mermaid
flowchart LR
  USER[Producer in Clip & Caption Editor] --> WAVE[Interactive SVG Waveform Trimmer]
  USER --> CAPS[Inline Word Transcript Editor & Find/Replace]
  WAVE --> PLAYER["Live @remotion/player Preview (inFrame / outFrame)"]
  CAPS --> PLAYER
  USER --> SAVE["PATCH /api/studio/projects/:id"]
  SAVE --> VAL[validateAndApplyProjectUpdate]
  VAL --> DB[(studio-projects.sqlite)]
  DB --> SSE[SSE projects.updated]
  USER --> RENDER["POST /api/studio/projects/:id/render"]
  RENDER --> FFMPEG[FFmpeg Trim + trimAndRebaseProjectCaptions + Remotion Render]
  FFMPEG --> PUB[(Publishing Ledger SQLite: queued)]
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
  [*] --> ProjectLoaded
  ProjectLoaded --> EditingDraft: drag In/Out handles, edit words, find/replace, or change template
  EditingDraft --> ValidationRejected: invalid trim bounds (<0.5s or out of range) or empty captions
  ValidationRejected --> EditingDraft: inline error toast, draft preserved
  EditingDraft --> Persisted: PATCH /api/studio/projects/:id -> studio-projects.sqlite
  Persisted --> RenderingTrimmed: POST /api/studio/projects/:id/render
  RenderingTrimmed --> QueuedForApproval: storeArtifact -> publishing ledger (queued)
  QueuedForApproval --> [*]
```

## Human approval and external-side-effect boundaries

- All waveform interaction, caption word editing, live `@remotion/player` preview, SQLite persistence, and Remotion rendering run 100% locally with zero network calls or external API access.
- Rendering a trimmed/edited project produces a new content-addressed artifact via `storeArtifact(...)` and enqueues it in `queued` state; explicit human approval remains mandatory before any publishing can occur.
- `PATCH /api/studio/projects/:projectId` mutates only the local `studio-projects.sqlite` project record and never modifies already-approved or published ledger artifacts.

## Failure and retry paths

- Invalid trim bounds (`trimStart < 0`, `trimEnd > durationSeconds`, or `trimEnd - trimStart < 0.5`), malformed captions, or unknown template selections fail closed with `400` and leave the stored SQLite record unchanged.
- Attempting to update a nonexistent project returns `404`.
- Unsaved edits remain local in React draft state until the producer clicks Save or Render, and failed save/render requests surface explicit error toasts without losing unsaved edits.

## Invariants

- Every persisted Studio project enforces `0 <= trimStartSeconds < trimEndSeconds <= durationSeconds` with `trimEndSeconds - trimStartSeconds >= 0.5`.
- Persisted caption arrays contain only non-empty text tokens with `0 <= startMs < endMs`, sorted monotonically by `startMs`.
- Final MP4 renders trim audio with FFmpeg (`-ss trimStart -t clipDuration`) and rebase captions with `trimAndRebaseProjectCaptions` so rendered timing matches the live editor preview.

## Changed/unchanged summary

- **Changed:** Added `validateAndApplyProjectUpdate` in `scripts/studio-projects.mjs`, `PATCH /api/studio/projects/:projectId` in `scripts/studio-api.mjs`, `src/studio/components/EditorView.tsx`, navigation and `"Trim & Captions"` deep-link in `src/studio/App.tsx` and `src/studio/components/CreateView.tsx`, client helper in `src/studio/api.ts`, NLE styles in `src/studio/styles.css`, rebuilt `public/studio/`, plus unit/HTTP tests in `scripts/studio-projects.test.mjs` and offline Chrome E2E verification in `scripts/studio-ui-browser-check.mjs`.
- **Unchanged:** Existing publishing ledger approval/retry state machine, live publisher/dispatcher guards, MCP tools, Broadcast template compositions, and legacy `/` & `/debug/jobs` surfaces.

## Implementation reconciliation and deviations

Implemented across `scripts/studio-projects.mjs`, `scripts/studio-api.mjs`, `src/studio/api.ts`, `src/studio/App.tsx`, `src/studio/components/CreateView.tsx`, `src/studio/components/EditorView.tsx`, `src/studio/styles.css`, `public/studio/`, `scripts/studio-projects.test.mjs`, and `scripts/studio-ui-browser-check.mjs`.

- **Reconciled behavior:** `PATCH /api/studio/projects/:projectId` validates title/subtitle, strict `[0, duration]` trim windows (`>= 0.5s` span), sorted non-empty caption arrays, and catalog-verified `templateSelection` before saving atomically to `studio-projects.sqlite` and broadcasting `projects.updated`. `EditorView.tsx` provides pointer-draggable SVG waveform In/Out handles with live playhead tracking via `@remotion/player` `frameupdate`, click-to-seek, inline word text + ms timing editing, split/merge/delete, global Find & Replace, live trimmed `<Player inFrame outFrame>` preview, and 1-click Save + Render Trimmed MP4 into the approval queue.
- **Deviations / additions:** Added a 1-click **Merge Subwords** button using `mergeCaptionWords` so Whisper.cpp subword tokens collapse cleanly into whole editable words, and added a direct `Trim & Captions` action button on every project card in Create Studio.
- **Verification:** `npm run studio:build`, `npm run lint` (0 errors, 0 warnings, 0 suppressions), `scripts/studio-projects.test.mjs`, `scripts/studio-api.test.mjs`, `AUDIOGRAM_VERIFY_OFFLINE=1 node scripts/studio-ui-browser-check.mjs` (all 8 views passing, visually verified `07-waveform-caption-editor.png`), plus full `npm run test:ci` and 17 Tear models via pre-push hook.
