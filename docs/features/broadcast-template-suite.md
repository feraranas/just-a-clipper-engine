---
feature: broadcast-template-suite
status: COMPLETE
design-reviewed: true
implementation-reconciled: true
---
# Broadcast Template Suite and Explainer v2 Scene Blocks

Expand the vertical 9:16 video rendering catalog beyond `Classic V1` (`audiogram-basic@1`) with three studio-grade, audio-reactive Remotion audiogram templates (seven visual variations) and five new animated motion-graphics scene blocks for `AnimatedExplainer`, while preserving `Classic V1` and the existing three explainer blocks byte-for-byte compatible.

## Mermaid flowchart

```mermaid
flowchart LR
  A[Template selection or Explainer scene plan] --> B[src/templates/catalog.mjs & src/Explainer/catalog.mjs]
  B --> C[scripts/treatment-registry.mjs]
  C --> D[Remotion Compositions in src/Root.tsx]
  D --> E[AudiogramBasic / EditorialKinetic / QuoteCinema / WaveRibbon / AnimatedExplainer]
  E --> F[Local Remotion Renderer & FFmpeg H.264 MP4]
  F --> G[Durable Artifact Store & SQLite Processing Ledger]
  G --> H[Local Publishing Approval Queue]
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
  [*] --> SelectionRequested
  SelectionRequested --> ValidationFailed: unknown template, variation, or invalid scene block
  SelectionRequested --> Resolved: frozen catalog & treatment lookup succeeds
  Resolved --> Rendering: Remotion renderComposition with validated props
  Rendering --> RenderFailed: missing asset or codec failure
  Rendering --> Rendered: H.264 MP4 written & verified
  Rendered --> QueuedForApproval: enqueued into local publishing ledger
  QueuedForApproval --> [*]
```

## Human approval and external-side-effect boundaries

- Adding templates and scene blocks introduces **no** autonomous publishing, external API calls, or paid generation.
- Every newly rendered artifact still enters the local publishing ledger in `queued` state and requires explicit human approval before any external dispatch.
- `Classic V1` (`classic / 1 / default` -> `audiogram-basic@1`) remains the default when no template is specified so existing automated pipelines and MCP callers experience zero silent visual drift.
- New explainer scene blocks (`metric`, `timeline`, `quote`, `bars`, `checklist`) obey strict Zod v4 schemas with bounded lengths and never accept executable code or raw HTML/SVG strings from an LLM.

## Failure and retry paths

- Unknown template IDs, versions, or variation IDs fail closed with `INVALID_TEMPLATE_SELECTION` before allocating ledger rows or starting Remotion.
- Unknown treatment IDs fail closed in `treatmentRegistry.get(...)`.
- Invalid explainer scene block shapes (wrong `kind`, wrong item counts, oversized titles/labels, or mismatched `segmentId` order) fail closed in `validateScenePlan(...)` before rendering.
- Missing required clip package assets (`audio`, `captions`, `thumbnail`) fail closed in `assertRequiredAssets(...)` before invoking Remotion.

## Invariants

- `listTemplates()[0]` remains `classic / 1 / default` (`audiogram-basic@1` / `AudiogramBasic`), deeply frozen against caller mutation.
- Every audiogram variation in `src/templates/catalog.mjs` maps 1:1 to a registered treatment in `scripts/treatment-registry.mjs` and a registered 1080×1920 30fps `<Composition>` in `src/Root.tsx`.
- Every new audiogram composition places critical text (title, captions, visualizer) inside the Instagram Reels safe zone (top ≥ 180px, bottom ≥ 340px, right ≥ 130px) and drives 100% of animations deterministically via `useCurrentFrame()` / `interpolate()` / `Easing`.
- All 8 `AnimatedExplainer` scene blocks (`comparison`, `process`, `branch`, `metric`, `timeline`, `quote`, `bars`, `checklist`) share the strict version-1 `sceneSchema` contract and remain deterministic across arbitrary frame seeks.

## Changed/unchanged summary

- **Changed:** Added `EditorialKinetic` (3 variations: `obsidian-gold`, `paper-editorial`, `electric-cobalt`), `QuoteCinema` (2 variations: `midnight-neon`, `warm-amber`), and `WaveRibbon` (2 variations: `aurora`, `swiss-mono`) compositions, catalog entries, and treatments; added 5 animated `AnimatedExplainer` scene blocks (`metric`, `timeline`, `quote`, `bars`, `checklist`) plus cross-scene spring transitions and polished typography; updated scene planner instructions and template listing tests.
- **Unchanged:** `Classic V1` (`AudiogramBasic` / `audiogram-basic@1`), existing `comparison`/`process`/`branch` explainer blocks, SQLite schemas, approval gates, publishing safety, and offline verification guarantees.

## Implementation reconciliation and deviations

Implemented in `src/templates/broadcast/` (`shared.tsx`, `EditorialKinetic.tsx`, `QuoteCinema.tsx`, `WaveRibbon.tsx`), `src/templates/catalog.mjs`, `src/templates/catalog.d.mts`, `scripts/treatment-registry.mjs`, `src/Root.tsx`, `src/Explainer/` (`catalog.mjs`, `catalog.d.mts`, `SceneBlock.tsx`, `Main.tsx`), and `scripts/explainer/generation.mjs`.

- **Reconciled behavior:** All 4 audiogram templates (8 variations total: `classic/default`, `editorial-kinetic/{obsidian-gold,paper-editorial,electric-cobalt}`, `quote-cinema/{midnight-neon,warm-amber}`, `wave-ribbon/{aurora,swiss-mono}`) resolve through `resolveTemplateSelection` (defaulting `variationId` to `template.defaultVariationId` when omitted), map 1:1 to registered treatments in `treatmentRegistry`, and render 1080×1920 30fps H.264 MP4s inside the Instagram Reels safe zone (`top ≥ 200px`, `bottom ≥ 360px`, `right ≥ 148px`).
- **Deviations / additions:** Added an optional `"builtin-avatar"` presenter mode in `src/Explainer/Main.tsx` (used only when `presenterAssets === "builtin-avatar"`) so offline Explainer previews and the interactive Studio Storyboard work without private local sprite sheets while preserving `LikenessPresenter` unchanged for real renders and committed fixtures. Also added voice-band mirrored FFT mapping and single-word active highlight resolution (`findActiveWordIndex`) after visual inspection of initial still renders.
- **Verification:** `npm run lint` (0 errors, 0 suppressions), `npm run test:ci`, `npm run test:tear`, `clipctl journey render-classic-fixture`, `clipctl journey render-explainer-fixture`, plus direct visual inspection of rendered PNG stills across all 3 Broadcast Suite templates (including safe-zone HUD) and all 5 new Explainer v2 scene blocks, and an H.264/AAC MP4 verified via `ffprobe`.
