---
feature: studio-brand-kits
status: COMPLETE
design-reviewed: true
implementation-reconciled: true
---
# Clipper Studio Custom Brand Kits & Saved Template Presets

Add persistent **Custom Brand Kits** (`studio-brand-kits.sqlite`) and deterministic `brandOverride` theming across the Broadcast Template Suite (`EditorialKinetic`, `QuoteCinema`, `WaveRibbon`), allowing producers to save reusable visual identities (palette colors, typography style, `@handle` watermark, custom logo mark, visualizer/progress toggles, and default template preset), preview them live in `@remotion/player`, apply them in one click from Template Playground or Clip & Caption Editor, and render branded MP4s straight into the local approval queue.

## Mermaid flowchart

```mermaid
flowchart LR
  USER[Producer in Brand Kits Studio] --> API["scripts/studio-api.mjs (/api/studio/brand-kits/*)"]
  API --> STORE["scripts/studio-brand-kits.mjs & studio-brand-kits.sqlite"]
  STORE --> LOGO["Local Logo Storage (<dataRoot>/studio-brand-kits/:id/)"]
  USER --> PLAY["Live @remotion/player (brandOverride props)"]
  USER --> PG[Template Playground & Clip Editor 1-Click Brand Selector]
  PG --> RENDER["POST /api/studio/jobs/render-sample or /projects/:id/render"]
  RENDER --> COMP["Remotion Compositions (EditorialKinetic / QuoteCinema / WaveRibbon)"]
  COMP --> ART[storeArtifact -> Publishing Ledger: queued]
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
  [*] --> BrandKitDraft
  BrandKitDraft --> ValidationFailed: invalid hex color, fontStyle, or disallowed logo file
  ValidationFailed --> BrandKitDraft: 400 error returned, SQLite unchanged
  BrandKitDraft --> SavedInSqlite: POST or PUT /api/studio/brand-kits
  SavedInSqlite --> LogoAttached: POST /api/studio/brand-kits/:id/logo (PNG/JPEG/WebP <= 5 MB)
  SavedInSqlite --> AppliedToPreview: live @remotion/player brandOverride
  LogoAttached --> AppliedToPreview
  AppliedToPreview --> RenderingBranded: Remotion CLI render with brandOverride props
  RenderingBranded --> QueuedForApproval: durable storeArtifact -> publishing ledger (queued)
  SavedInSqlite --> Deleted: DELETE /api/studio/brand-kits/:id
  Deleted --> [*]
```

## Human approval and external-side-effect boundaries

- Brand kit CRUD, logo uploads, live `@remotion/player` preview, and branded Remotion renders execute 100% locally with zero network calls or external API access.
- Uploaded logos are bounded to 5 MB, verified by both file extension and magic bytes (PNG, JPEG, WebP), stored under `<dataRoot>/studio-brand-kits/<brandKitId>/`, and staged/cleaned cleanly during Remotion CLI renders.
- Branded MP4 exports always enter the publishing ledger in `queued` state and require explicit human approval before any publishing.

## Failure and retry paths

- Invalid `#RRGGBB` hex colors, unsupported `fontStyle`, oversized/non-image logo uploads, or unknown default templates fail closed with `400`/`413` and leave existing SQLite rows and logo files untouched.
- Deleting a Brand Kit removes its SQLite record and local logo folder; existing Studio projects referencing that `brandKitId` gracefully fall back to the selected template's built-in palette without throwing.
- Existing renders without `brandOverride` retain byte-identical default styling.

## Invariants

- Every persisted Brand Kit validates `#RRGGBB` hex colors, `fontStyle` in `["sans", "serif", "mono"]`, bounded `@handle` length (`<= 40`), and catalog-valid default `templateSelection`.
- Active caption pill text contrast automatically adapts via luminance computation (`pickContrastText`) so user-chosen accents remain legible.
- Brand watermarks and logos render strictly inside `IG_REELS_SAFE_ZONE` bounds (`top >= 200`, `right >= 148`, `bottom >= 360`).

## Changed/unchanged summary

- **Changed:** Extended `broadcastAudiogramSchema` with optional `brandOverride` and `<BrandHandleBadge />` in `src/templates/broadcast/shared.tsx`, wired theming/toggles across `EditorialKinetic.tsx`, `QuoteCinema.tsx`, and `WaveRibbon.tsx`; added `scripts/studio-brand-kits.mjs` (`studio-brand-kits.sqlite`), `/api/studio/brand-kits/*` routes and render prop/logo staging in `scripts/studio-api.mjs`, `scripts/studio-projects.mjs`, and `scripts/publishing-server.mjs`; seeded *Midnight Founder* and *Editorial Magazine* kits in `scripts/studio-demo-seed.mjs`; added `src/studio/components/BrandKitsView.tsx` and 1-click brand selectors in `PlaygroundView.tsx` and `EditorView.tsx`; rebuilt `public/studio/`; added `scripts/studio-brand-kits.test.mjs` and extended `scripts/studio-ui-browser-check.mjs`.
- **Unchanged:** `AudiogramBasic` (`Classic V1`), existing publishing ledger transitions and approval gates, live publishing worker/dispatcher, MCP tools, and legacy `/` & `/debug/jobs` views.

## Implementation reconciliation and deviations

Implemented across `src/templates/broadcast/{shared,EditorialKinetic,QuoteCinema,WaveRibbon}.tsx`, `scripts/studio-brand-kits.mjs`, `scripts/studio-api.mjs`, `scripts/studio-projects.mjs`, `scripts/publishing-server.mjs`, `scripts/studio-demo-seed.mjs`, `src/studio/api.ts`, `src/studio/App.tsx`, `src/studio/components/{BrandKitsView,PlaygroundView,EditorView}.tsx`, `src/studio/styles.css`, `public/studio/`, `scripts/studio-brand-kits.test.mjs`, and `scripts/studio-ui-browser-check.mjs`.

- **Reconciled behavior:** Brand Kits persist in `studio-brand-kits.sqlite` with strict hex/font/template validation and magic-byte logo verification (`PNG`, `JPEG`, `WebP`, <= 5 MB). Brand Kits Studio provides live color pickers, typography selection (`Sans`, `Serif`, `Swiss Mono`), `@handle` watermark, custom logo upload, visualizer/progress toggles, live `@remotion/player` preview, and 1-click application inside Template Playground and Waveform & Captions Editor. Both sample renders and project renders stage custom logos transiently into `public/generated/` (cleaned in `finally`) and inject `brandOverride` deterministically into Remotion CLI renders.
- **Deviations / visual polish caught during verification:** Tightened `<BrandHandleBadge />` padding/spacing and eyebrow truncation in `EditorialKinetic.tsx` after inspecting the rendered 1080×1920 Remotion still so long subtitles + `@handle` + timecode maintain crisp safe-zone clearance; fixed a React selection race in `BrandKitsView.tsx` so newly created kits stay selected immediately after save while `refreshAll()` completes.
- **Verification:** `npm run studio:build`, `npm run lint` (0 errors, 0 warnings, 0 suppressions), `scripts/studio-brand-kits.test.mjs`, real 1080×1920 Remotion still render of `EditorialKinetic` with `brandOverride` (visually inspected), `AUDIOGRAM_VERIFY_OFFLINE=1 node scripts/studio-ui-browser-check.mjs` (all 9 views passing, visually inspected `08-brand-kits-studio.png`), plus full `npm run test:ci` and 17 Tear models via pre-push hook.
