# MCP Live Events & Webhook Delivery

- **Surface:** `plugins/audiogram-helper/server.mjs` (`events/subscribe` over `MCP-Protocol-Version: 2026-07-28`), `mcp-event-dispatcher.mjs`, `mcp-webhook.mjs`, and `scripts/job-debug-store.mjs`.
- **Drive:** `skills/verify-just-a-clipper-engine/scripts/clipctl journey mcp-events`
- **What it proves (offline, isolated temp SQLite + in-process signed webhook receiver):**
  - Real MCP JSON-RPC `events/subscribe` handshake with challenge verification.
  - Durable progress + finish event capture and dispatch across two jobs: one receiving HTTP 200 (`acked`) and one receiving HTTP 400 (`stopped`).
  - Cryptographic signature verification via `standardwebhooks` on all 4 delivered webhooks.
  - Agreement between delivery rows and `createJobDebugReader.getJob(...).notification.delivery` (`active` vs. `stopped`).
- **Evidence:** `evidence/$RUN_ID/mcp-events/{command.txt,exit-code.txt,run.log,checks.json,deliveries.json}`.
