---
feature: clipper-studio-app
status: COMPLETE
design-reviewed: true
implementation-reconciled: true
---
# Clipper Studio Web App with Live Remotion Player

Deliver a cohesive, dark-room local web studio served at `/studio` (built from `src/studio/` into `public/studio/` via `scripts/build-studio.mjs`) uniting the 9:16 Reels Review Theater, live `@remotion/player` Broadcast Template Playground, Jev Candidate Workbench, Animated Explainer v2 Storyboard Director, and Live Pipeline Jobs + Regression Capture console — while keeping the legacy `/` publishing desk and `/debug/jobs` console backwards-compatible.

## Mermaid flowchart

```mermaid
flowchart LR
  USER[Producer in Browser /studio] --> SHELL[Clipper Studio React App]
  SHELL --> TH[Reels Review Theater & Safe-Zone HUD]
  SHELL --> PG[Live @remotion/player Template Playground]
  SHELL --> CW[Candidate & Jev Score Workbench]
  SHELL --> EX[Explainer v2 Storyboard Director + Player]
  SHELL --> JB[Live SSE Jobs & Regression Capture]
  TH --> API[scripts/publishing-server.mjs & studio-api.mjs]
  PG --> API
  CW --> API
  EX --> API
  JB --> API
  API --> LEDGER[(SQLite Ledgers & Durable Artifacts)]
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
  [*] --> StudioLoaded
  StudioLoaded --> TheaterReview: inspect video, LUFS QA, filmstrip, safe-zone HUD
  StudioLoaded --> LivePlayground: preview templates live via @remotion/player
  StudioLoaded --> CandidateSelection: compare Jev scores & select candidate
  StudioLoaded --> ExplainerDirecting: edit 8 scene blocks live & save plan
  LivePlayground --> RenderQueued: submit local Remotion render job
  RenderQueued --> TheaterReview: SSE reports completion & new queued reel
  TheaterReview --> ApprovedOrRejected: explicit human decision on publishing ledger
```

## Human approval and external-side-effect boundaries

- Clipper Studio operates exclusively against the local loopback server (`127.0.0.1`) and never invokes external OAuth, LLM, YouTube, or Instagram APIs directly from the browser.
- Every render launched from the Template Playground or Re-render drawer enqueues a new `queued` item; publishing approval, rejection, candidate selection, and explainer script approval all require explicit human clicks and server-side state/hash verification.
- The Instagram Reels Safe-Zone HUD is a purely visual preview overlay (`showSafeZone`) and is never baked into rendered production MP4 files.

## Failure and retry paths

- Network or API errors display non-destructive inline error banners and toast notifications without clearing unsaved caption or storyboard edits.
- If SSE disconnects, the header indicator switches to reconnecting and queue/job views remain refreshable via standard GET calls.
- Invalid scene block edits (e.g., wrong item counts for `comparison`, `branch`, `metric`, or `quote`) are surfaced before submission and enforced server-side by `validateScenePlan`.
- Missing optional databases (`candidate-reviews.sqlite`, `audiogram-helper-jobs.sqlite`) render helpful empty states with instructions to run `npm run studio:demo`.

## Invariants

- All existing `/` (`public/publishing/`) and `/debug/jobs` (`public/job-debug/`) routes and automated acceptance checks (`clipctl journey approval-ui`, `clipctl journey job-debug-console`) remain 100% intact.
- Zero ESLint or TypeScript suppressions (`strict: true`, `noUnusedLocals: true`).
- Live `@remotion/player` previews consume only allowlisted local assets (`/api/studio/sample-assets/*` and `/api/studio/explainer-sample`) and work completely offline.

## Changed/unchanged summary

- **Changed:** Added `@remotion/player@4.0.525`, `scripts/build-studio.mjs`, `src/studio/*` (Theater, Live Player Playground, Candidate Workbench, Explainer Storyboard Director, Live Jobs console), `public/studio/*` bundle, `npm run studio:build` / `studio:serve`, and a navigation link from `public/publishing/index.html` to `/studio`.
- **Unchanged:** Existing publishing approval APIs, SQLite schemas, offline publishing safety gates, Remotion render CLI behavior, and legacy approval UI selectors.

## Implementation reconciliation and deviations

Implemented in `src/studio/` (`index.tsx`, `App.tsx`, `api.ts`, `styles.css`, and `components/{TheaterView,PlaygroundView,CompareView,CandidatesView,ExplainerView,JobsView}.tsx`), `scripts/build-studio.mjs`, `public/studio/`, `scripts/studio-ui-browser-check.mjs`, `package.json` (`@remotion/player@4.0.525`, `studio:build`, `studio:serve`, `studio:demo`), `eslint.config.mjs`, and `public/publishing/index.html`.

- **Reconciled behavior:** `/studio` serves the bundled React 19 + `@remotion/player` local broadcast production desk across 6 views: Reels Review Theater (9:16 phone bezel, toggleable IG Safe-Zone HUD, clickable 6-frame filmstrip scrubber, real FFmpeg `ebur128` LUFS + Safe-Zone QA, caption/approve/reject/retry, re-render variation drawer, attempt history), Broadcast Template Playground (live `@remotion/player` across all 4 templates / 8 presets, live title/eyebrow editing, single & A/B matrix MP4 render launch), A/B Visual Compare Lab (synchronized dual 9:16 playback, side-by-side LUFS/Safe-Zone telemetry, winner approval), Candidate & Jev Workbench (source timeline, Jev score bars, exact-hash candidate selection), Animated Explainer v2 Director (live `@remotion/player`, storyboard selector, all 8 scene block editors, Zod-validated SQLite persistence), and Live Pipeline Jobs & Telemetry (SSE live render feed + `/api/debug/jobs` + one-click Regression Fixture Capture).
- **Deviations / additions:** Included the initial side-by-side A/B Visual Compare Lab directly in Clipper Studio alongside Theater and Playground. Scoped `@remotion/warn-native-media-tag: "off"` strictly to `src/studio/**/*.{ts,tsx}` in `eslint.config.mjs` (browser UI, not Remotion compositions) so zero inline lint suppressions exist.
- **Verification:** `npm run studio:build`, `npm run lint` (0 errors, 0 warnings, 0 suppressions), `node scripts/studio-ui-browser-check.mjs --real-renders` (verified all 6 views with real Remotion renders, live `@remotion/player`, real candidate selection, real scene save, real fixture capture, 0 console/page errors, visually inspected all 7 full-res 1440×960 screenshots), `clipctl journey approval-ui`, `npm run test:ci`, and `TEAR_NO_NAMESPACES=1 npm run test:tear` all passed.
