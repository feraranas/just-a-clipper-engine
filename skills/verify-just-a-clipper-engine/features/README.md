# Audiogram Inbox verification map

This directory is the maintained source for verifying user-facing behavior of just-a-clipper-engine.

## Baseline preconditions

- `clipctl launch` printed `READY`; `clipctl doctor` all `OK`. `launch` reinstalls dependencies when `package-lock.json` is newer than `node_modules/` (for example after `git pull`).
- Node >= 22.13 for everything except the render feature. The pipelines, approval UI and MCP helper import `node:sqlite`; on Node 20 they crash with `ERR_UNKNOWN_BUILTIN_MODULE`. `doctor` prints a `WARN` line in that case.
- No OAuth tokens, LLM keys or Instagram credentials in the environment unless a feature explicitly requires and the user approved them.
- For anything that writes the ledger, set `AUDIOGRAM_DATA_ROOT` to an absolute scratch dir (for example `$STATE/data`) so the real `~/Library/Application Support/Audiogram Inbox/` ledger is never touched. For MCP jobs also set `AUDIOGRAM_DIAGNOSTICS_ROOT` (default is `.local/audiogram-helper/runs/` in the checkout).

## Proof and skip reporting

- CLI proof = command, exit code, log, plus a second view of the output (ffprobe, extracted frames, ledger rows, `/api/items`).
- Never run `publishing:run --live`, `publishing-recover.mjs --apply` against a real ledger, `youtube:login`, `chatgpt:login` or `test:selector:live` for verification. Report those paths as unverified.

## Features

- [Render audiogram template](./render-template.md): `remotion render AudiogramBasic` on the classic-v1 fixture (`clipctl journey render-classic-fixture`). **Proved** (enforced in PR CI on render-path changes and on `main`).
- [Render animated explainer](./animated-explainer.md): `remotion render AnimatedExplainer` on `src/Explainer/sample.json` + synthetic presenter/audio fixtures (`clipctl journey render-explainer-fixture`). **Proved** (enforced in PR CI on render-path changes and on `main`).
- [Job debug console](./job-debug-console.md): `/debug/jobs` served by `publishing-server.mjs` against real `createJobStore` SQLite schema (`clipctl journey job-debug-console`). **Proved** (real headless Chrome DOM assertions + desktop/mobile screenshots).
- [MCP live events & webhook delivery](./mcp-events.md): `events/subscribe`, `standardwebhooks` signing, acked vs. stopped delivery states, and `job-debug-store` health agreement (`clipctl journey mcp-events`). **Proved** offline with a local signed receiver.
- **Offline regression fixtures:** `clipctl journey regressions` (capture and immediately replay new local failures with `npm run debug:triage -- --job-id <UUID> --name <slug>`). **Proved** offline and enforced in PR CI and `npm run test:ci`.
- [Direct-URL pipeline](./audiogram-url.md): `npm run audiogram:url -- --url ...`. **Proved** with the heatmap selector.
- [Playlist inbox pipeline](./youtube-inbox.md): `npm run youtube:inbox`. Needs the user's Google OAuth; only the missing-credentials path is driven.
- [Local approval UI](./approval-ui.md): `publishing-server.mjs` approval/caption/rejection UI and per-item attempt history (`clipctl journey approval-ui`). **Proved** (real headless Chrome DOM assertions + desktop/mobile screenshots, enforced in PR CI).
- [Instagram publishing](./instagram-publish.md): `publishing:run --live`. Never drive; mechanically blocked under `AUDIOGRAM_VERIFY_OFFLINE=1` / default CI ledger.
- [Instagram scheduled dispatcher](./instagram-dispatcher.md): `publishing:dispatch -- --live`. Never drive live; argument/config guards and offline unit suite proved.
- [Instagram upload recovery](./instagram-recovery.md): `node scripts/publishing-recover.mjs --item ID [--apply ...]`. Guards and offline inspect codes proved with network blocked; eligible inspect and apply need a real failed upload.
- [MCP helper](./mcp-helper.md): `npm run audiogram:mcp` on `127.0.0.1:7331/mcp`, modern protocol `2026-07-28` plus stateless legacy clients (`clipctl journey mcp-helper`). **Proved** offline (both protocol eras, all 10 tools, UI resource, validation, and HTTP guards; enforced in PR CI).
- [Template sample server](./template-samples.md): `npm run samples:render` / `npm run samples:serve` on :8790. Serve proved on a seeded registry; render needs macOS `say`.
