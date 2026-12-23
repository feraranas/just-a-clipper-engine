---
name: Bug report (triage-to-regression)
about: Report a pipeline, MCP, or publishing failure with reproducible job evidence
title: "bug: "
labels: ["bug"]
---

## Summary
Describe what happened vs. what you expected.

## Job / Run Context (if available)
- **Job ID (UUID):**
- **Surface:** (`audiogram:url` | `audiogram:mcp` | `publishing-server` | `explainer` | `Remotion render`)
- **Failure code / state:**

## Agent Triage-to-Evidence Loop
1. Capture a sanitized offline regression fixture from the local run (never commit raw secrets or callback URLs):
   ```bash
   npm run debug:triage -- --job-id <UUID> --name <short-slug> --description "<one-line summary>"
   ```
2. Verify all offline journeys and committed regressions:
   ```bash
   export RUN_ID=$(date +%s)
   skills/verify-just-a-clipper-engine/scripts/clipctl launch
   skills/verify-just-a-clipper-engine/scripts/clipctl journey regressions
   skills/verify-just-a-clipper-engine/scripts/clipctl cleanup
   ```
3. Fix the root cause (plus a Tear model or lint/type rule if the bug came from a recurring pattern), confirm `npm run lint`, `npm run test:ci`, `TEAR_NO_NAMESPACES=1 npm run test:tear`, and `clipctl journey regressions` pass, and attach evidence to the PR.
