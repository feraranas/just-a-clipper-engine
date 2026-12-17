# Job Debug Console

- **Surface:** `/debug/jobs` served by `scripts/publishing-server.mjs` (React bundle built by `npm run debug:build` from `src/job-debug/`), backed by `scripts/job-debug-store.mjs` reading `jobs.sqlite` and per-job `pipeline.jsonl`.
- **Drive:** `skills/verify-just-a-clipper-engine/scripts/clipctl journey job-debug-console`
- **What it proves (offline, isolated temp DB & Chrome profile):**
  - Builds the real UI bundle (`npm run debug:build`).
  - Initializes `jobs.sqlite` via the production `createJobStore(..., { eventsEnabled: true })` schema (no hand-copied DDL).
  - Drives real headless Chrome through: recent jobs list, `stopped` callback delivery badge rendering, stage/status filtering, row expansion across poll refreshes, column sorting, pause/resume live JSONL append, Deliveries tab, cross-job isolation, stale-read degradation without secret leakage, mobile 390×844 layout (no horizontal overflow), publishing queue navigation link, and zero console/runtime exceptions.
- **Evidence:** `evidence/$RUN_ID/job-debug-console/{command.txt,exit-code.txt,run.log,checks.json,desktop.png,mobile.png}`.
