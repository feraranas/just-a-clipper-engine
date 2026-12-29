---
feature: studio-loudness-qa-and-ci
status: COMPLETE
design-reviewed: true
implementation-reconciled: true
---
# Studio Broadcast Audio Normalization, Safe-Zone Telemetry & CI Gate

Add one-click 2-pass FFmpeg EBU R128 broadcast loudness normalization (`-14.0 LUFS / -1.0 dBTP` with lossless `-c:v copy`) via `POST /api/studio/items/:id/normalize-audio`, per-region Instagram Safe-Zone inspection badges in Clipper Studio, a 17th Tear concurrency model (`scripts/studio-api.tear.ts`), and permanent `clipctl journey studio-ui` headless-Chrome CI gating in `.github/workflows/pr.yml`.

## Mermaid flowchart

```mermaid
flowchart LR
  PRODUCER[Producer in Reels Theater] --> BTN[Normalize Audio to -14 LUFS]
  BTN --> API[POST /api/studio/items/:id/normalize-audio]
  API --> FFMPEG[2-Pass FFmpeg loudnorm + -c:v copy]
  FFMPEG --> STORE[storeArtifact Content-Addressed Bundle]
  STORE --> LEDGER[(Publishing Ledger SQLite: queued)]
  API --> SSE[SSE Live Progress Update]
  CI[GitHub PR CI & clipctl] --> E2E[clipctl journey studio-ui]
  CI --> TEAR[17 Tear Models incl. studio-api.tear.ts]
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
  [*] --> OriginalArtifact
  OriginalArtifact --> MeasuringLoudness: Pass 1 FFmpeg loudnorm JSON probe
  MeasuringLoudness --> NormalizingAudio: Pass 2 linear loudnorm (-14 LUFS, -c:v copy)
  NormalizingAudio --> StoringDurable: storeArtifact SHA-256 verification
  StoringDurable --> EnqueuedNormalized: fresh queued item created; original untouched
  MeasuringLoudness --> NormalizationFailed: missing audio stream or FFmpeg failure
  NormalizingAudio --> NormalizationFailed: FFmpeg failure
  EnqueuedNormalized --> [*]
  NormalizationFailed --> [*]
```

## Human approval and external-side-effect boundaries

- Audio normalization operates 100% locally via FFmpeg and **never** mutates the original artifact bytes, hash, or ledger state.
- Every normalized MP4 is stored as a brand-new durable artifact bundle via `storeArtifact(...)` and enqueued in `queued` state — requiring explicit human approval before any external dispatch.
- `clipctl journey studio-ui` runs completely offline (`AUDIOGRAM_VERIFY_OFFLINE=1`) against temporary seeded ledgers and uploads evidence screenshots in CI.

## Failure and retry paths

- Items without an audio stream fail cleanly with a descriptive error (`Cannot normalize audio: artifact has no audio stream`) without leaving partial files registered in the ledger.
- Concurrent normalization or re-render requests isolate failures per job and never corrupt the source item's state or hash.
- Any UI console error, exception, or broken view in `/studio` fails `clipctl journey studio-ui` and blocks PR merge in GitHub Actions `verify`.

## Invariants

- Original publishing item hashes and states are never mutated by `normalize-audio` or `rerender`.
- Every artifact created through Studio endpoints (`render-sample`, `rerender`, `render-matrix`, `normalize-audio`) enters the publishing ledger exclusively in `queued` state.
- `normalizeAudioLoudness` preserves the source video stream bit-for-bit (`-c:v copy`) and targets `-14 LUFS` / `-1.0 dBTP`.
- `scripts/studio-api.tear.ts` verifies these invariants across randomized concurrent HTTP actions on every push and CI run.

## Changed/unchanged summary

- **Changed:** Added `normalizeAudioLoudness` in `scripts/media-qa.mjs`, `POST /api/studio/items/:id/normalize-audio` in `scripts/studio-api.mjs`, one-click `-14 LUFS` normalize button + per-region IG Safe-Zone badges + keyboard shortcuts hint in `src/studio/`, `scripts/studio-api.tear.ts` (17th Tear model), `clipctl journey studio-ui` in `skills/verify-just-a-clipper-engine/scripts/clipctl`, and wired `studio:build` + `studio-ui` into `.github/workflows/pr.yml` and `AGENTS.md`.
- **Unchanged:** Existing publishing approval/rejection/dispatch transitions, offline safety locks, template catalog, and legacy `/debug/jobs` & `/` checks.

## Implementation reconciliation and deviations

Implemented in `scripts/media-qa.mjs`, `scripts/studio-api.mjs`, `scripts/publishing-server.mjs`, `src/studio/api.ts`, `src/studio/components/TheaterView.tsx`, `src/studio/App.tsx`, `public/studio/`, `scripts/media-qa.test.mjs`, `scripts/studio-api.test.mjs`, `scripts/studio-api.tear.ts`, `scripts/studio-ui-browser-check.mjs`, `skills/verify-just-a-clipper-engine/scripts/clipctl`, `.github/workflows/pr.yml`, and `AGENTS.md`.

- **Reconciled behavior:** `normalizeAudioLoudness` performs 2-pass FFmpeg EBU R128 loudness normalization (`-14 LUFS / -1.0 dBTP`) with lossless `-c:v copy`, stores a durable content-addressed artifact via `storeArtifact(...)`, and enqueues it in `queued` state via `POST /api/studio/items/:id/normalize-audio` without modifying the original item hash or state. Theater's Broadcast Media QA panel renders per-region IG Safe-Zone badges (`Top`, `Right Rail`, `Bottom`) and the one-click `Normalize Audio → -14 LUFS` action whenever loudness is out of spec.
- **Deviations / additions:** Hardened Chrome CDP shutdown in `scripts/studio-ui-browser-check.mjs` (`Browser.close` + retryable `rm`) after cold-start testing `clipctl journey studio-ui` caught a transient Chrome profile-flush `ENOTEMPTY` race. Added a 17th Tear concurrency model (`scripts/studio-api.tear.ts`, `concurrency: 2`, 50 runs / 500 steps) covering Studio render/normalize/matrix/candidate HTTP invariants.
- **Verification:** `npm run studio:build`, `npm run lint` (0 errors, 0 warnings, 0 suppressions), `scripts/media-qa.test.mjs` (proved real audio normalizes from `-19.2 LUFS` into `optimal` `-14 LUFS`), `scripts/studio-api.test.mjs`, `TEAR_NO_NAMESPACES=1 npx tear test scripts/studio-api.tear.ts` (50/50 runs, 500 steps), `clipctl journey studio-ui` (PASS), plus full `npm run test:ci` & all 17 Tear models via pre-push hook.
