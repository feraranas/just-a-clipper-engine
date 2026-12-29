---
feature: clipper-studio-api
status: COMPLETE
design-reviewed: true
implementation-reconciled: true
---
# Clipper Studio Unified API, Media QA Engine, and Offline Demo Seeder

Expose a unified local-only `/api/studio/*` REST + Server-Sent Events (SSE) surface on `scripts/publishing-server.mjs` uniting templates, candidate reviews, explainer storyboards, broadcast media QA (`LUFS` loudness, true peak, Instagram Reels safe-zone collision score, 6-frame filmstrips), local Remotion re-render / A/B matrix render jobs, and an offline `npm run studio:demo` workspace seeder.

## Mermaid flowchart

```mermaid
flowchart LR
  UI[Clipper Studio Web UI / Local Client] --> SRV[scripts/publishing-server.mjs]
  SRV --> PUB[Publishing Ledger SQLite]
  SRV --> API[scripts/studio-api.mjs]
  API --> CAT[Templates & Explainer Block Catalog]
  API --> CAND[candidate-reviews.sqlite & Explainer Workflow]
  API --> QA[scripts/media-qa.mjs via FFmpeg & FFprobe]
  API --> REM[Local Remotion Renderer]
  REM --> PUB
  API --> SSE[SSE Live Job Progress Stream]
  SEED[scripts/studio-demo-seed.mjs] --> PUB
  SEED --> CAND
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
  [*] --> StudioJobQueued
  StudioJobQueued --> ValidatingSelection: resolveTemplateSelection
  ValidatingSelection --> StudioJobFailed: unknown template or invalid input
  ValidatingSelection --> Rendering: local Remotion render
  Rendering --> Enqueueing: SHA-256 hash & artifact verify
  Rendering --> StudioJobFailed: render error
  Enqueueing --> StudioJobCompleted: enqueued as queued publishing item
  StudioJobCompleted --> [*]
  StudioJobFailed --> [*]
```

## Human approval and external-side-effect boundaries

- Every `/api/studio/*` endpoint is **100% local-only** (loopback HTTP server) and makes **zero** external OAuth, LLM, YouTube, or Instagram API calls.
- Studio render jobs (`render-sample`, `items/:id/rerender`, `render-matrix`) always enqueue newly rendered MP4s into the publishing ledger in `queued` state — they never auto-approve or auto-publish.
- Candidate selection (`POST /api/studio/candidates/:reviewId/select`) and explainer script approval (`POST /api/studio/explainers/:reviewId/approve-script`) enforce exact content-hash matching through the existing `createCandidateReviewStore` and `createExplainerWorkflow` gates.
- `npm run studio:demo` writes only into an isolated outside-checkout demo data directory (`$TMPDIR/clipper-studio-demo` by default, using durable content-addressed `storeArtifact` storage) and never modifies the user's real application-support ledgers.

## Failure and retry paths

- Missing optional databases (`candidate-reviews.sqlite`, `audiogram-helper-jobs.sqlite`) degrade cleanly to empty collections with `available: false` instead of crashing the Studio server.
- Media QA (`analyzeMediaArtifact`, `auditSafeZones`, `extractFilmstrip`) caches deterministic results by artifact SHA-256; invalid/missing artifacts return `404 ARTIFACT_UNAVAILABLE` and FFmpeg errors return bounded JSON errors without leaking credentials or absolute host paths.
- Studio render jobs isolate failures per job (`status: "failed"`) and emit SSE failure updates without leaving partial files registered in the publishing ledger.
- Sample asset serving strictly allowlists exact filenames (`dialogue.wav`, `captions.json`, `podcast-cover.jpeg`) to prevent path traversal.

## Invariants

- All existing `/api/items/*`, `/api/logs`, `/debug/jobs/*`, and `public/publishing/*` behaviors remain backwards-compatible; `/api/items/:id/preview` adds HTTP `Range` (`206 Partial Content`) support while preserving `200 OK` for non-range requests.
- Safe-zone scores are bounded `[0, 100]` and derived strictly from Instagram Reels danger regions (`top`, `right`, `bottom`).
- Every matrix render is capped at 4 variations per request to prevent runaway local CPU load.
- Demo seeding is idempotent and offline-safe (`AUDIOGRAM_VERIFY_OFFLINE=1` compatible).

## Changed/unchanged summary

- **Changed:** Added `scripts/media-qa.mjs` (LUFS loudness, true peak, safe-zone collision score, 6-frame filmstrip), `scripts/studio-api.mjs` (unified `/api/studio/*` REST + SSE endpoints), `scripts/studio-demo-seed.mjs` (`npm run studio:demo`), HTTP Range streaming on `/api/items/:id/preview`, and mounted `/api/studio/*` in `scripts/publishing-server.mjs`.
- **Unchanged:** Publishing state machine transitions, approval/rejection hash enforcement, live publishing worker/dispatcher safety, MCP protocol, and existing `/api/items/*` & `/debug/jobs/*` contracts.

## Implementation reconciliation and deviations

Implemented in `scripts/media-qa.mjs`, `scripts/studio-api.mjs`, `scripts/publishing-server.mjs`, `scripts/studio-demo-seed.mjs`, and `package.json` (`studio:demo`).

- **Reconciled behavior:** All `/api/studio/*` routes (overview, templates, allowlisted Range-capable sample assets, offline explainer sample, candidate reviews & exact-hash selection, explainer storyboards & schema-validated scene updates, cached FFmpeg `ebur128` LUFS + true-peak + IG safe-zone collision QA, 6-frame JPEG filmstrips, sample/rerender/A-B matrix jobs with SSE progress stream, and regression fixture capture) are mounted on `scripts/publishing-server.mjs` without altering any existing `/api/items/*`, `/api/logs`, or `/debug/jobs/*` contract.
- **Deviations / additions:** Upgraded `/api/items/:id/preview` with HTTP `Range` (`206 Partial Content`) support for smooth HTML5 video scrubbing while retaining `200 OK` when no `Range` header is sent. Added `scripts/studio-demo-seed.mjs` (`npm run studio:demo`) targeting an isolated outside-checkout `$TMPDIR/clipper-studio-demo` root with durable `storeArtifact` content-addressed MP4 bundles in both full Remotion render and `--fast` synthetic modes.
- **Verification:** `npm run lint` (0 errors, 0 suppressions), `scripts/media-qa.test.mjs`, `scripts/studio-api.test.mjs`, `scripts/publishing-server.test.mjs`, `npm run test:ci`, and `TEAR_NO_NAMESPACES=1 npm run test:tear` all passed.
