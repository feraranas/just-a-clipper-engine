# Render Animated Explainer

- **Surface:** Remotion composition `AnimatedExplainer` (`src/Explainer/Main.tsx`), registered in `src/Root.tsx`.
- **Drive:** `skills/verify-just-a-clipper-engine/scripts/clipctl journey render-explainer-fixture`
- **What it proves (offline, no ElevenLabs/LLM/Rhubarb calls):**
  - Stages committed `tests/fixtures/classic-v1/audio.wav` and generates synthetic presenter sprite sheets (`happy-sheet.png`, `blink-sheet.png`, `mouths-20.png`) in the isolated `public/generated/verify-$RUN_ID/` folder.
  - Rewrites `src/Explainer/sample.json` into `$STATE/explainer-props.json` and renders 72 frames (`0-71` at 24 fps, 720×1280, H.264) through the real Remotion CLI.
  - Verifies output dimensions, frame rate, frame count, H.264 codec, and audio stream via `ffprobe`.
- **Evidence:** `evidence/$RUN_ID/render-explainer-fixture/{command.txt,exit-code.txt,render-log.txt,ffprobe.json,checks.json,audio-hash.txt,frame-0.png,frame-36.png,frame-71.png,candidate.mp4}`.
- **Not proved here:** Live LLM script/scene generation, ElevenLabs narration, and Rhubarb lip-sync extraction (covered by offline contract/unit tests in `npm run test:explainer`).
