## Agent-cost policy

- Default to no subagents; prefer inline implementation and focused diff review for small tasks.
- If delegation is explicitly required, run at most one bounded subagent at a time and prefer a fast, low-cost reasoning setting unless the user explicitly asks for higher effort.
- Do not dispatch a separate reviewer when existing tests, linters, and a focused diff review are sufficient.

# Repository guidance

## Feature flow docs and PR readiness

- For a new feature or meaningful behavioral change, use `skills/feature-flow-diagrams/SKILL.md` in `DESIGN` mode before writing code (creating/updating `docs/features/<feature>.md`) and in `RECONCILE` mode after tests pass.
- Commit and push `DESIGN` / `IN_PROGRESS` notes with honest metadata; never mark a note `COMPLETE` or bypass hooks just to push unfinished work. Keep unfinished implementation PRs in draft.
- Frontmatter, required headings, doc-only paths, and PR `Feature-docs:` / `Feature-docs-reason:` syntax are enforced mechanically by `npm run verify:feature-docs` (pre-push and CI) and `npm run pr:readiness` (PR CI). Do not make pre-commit the front gate.
- Reviewers still verify whether a `Feature-docs: none` exemption is warranted and whether declared notes cover the behavioral scope.

## Verification

Drive the real offline verification harness via `skills/verify-just-a-clipper-engine/SKILL.md`:

```bash
export RUN_ID=$(date +%s)
skills/verify-just-a-clipper-engine/scripts/clipctl launch
skills/verify-just-a-clipper-engine/scripts/clipctl doctor
skills/verify-just-a-clipper-engine/scripts/clipctl journey render-classic-fixture
skills/verify-just-a-clipper-engine/scripts/clipctl journey job-debug-console
skills/verify-just-a-clipper-engine/scripts/clipctl journey render-explainer-fixture
skills/verify-just-a-clipper-engine/scripts/clipctl journey mcp-helper
skills/verify-just-a-clipper-engine/scripts/clipctl journey mcp-events
skills/verify-just-a-clipper-engine/scripts/clipctl journey approval-ui
skills/verify-just-a-clipper-engine/scripts/clipctl journey studio-ui
skills/verify-just-a-clipper-engine/scripts/clipctl journey regressions
skills/verify-just-a-clipper-engine/scripts/clipctl cleanup
```

These run offline with `AUDIOGRAM_VERIFY_OFFLINE=1` (which mechanically blocks `publishing:run --live`, `publishing:dispatch -- --live`, and `publishing-recover.mjs --apply`) and make no OAuth, LLM, YouTube, or Instagram calls. To capture and immediately replay a real failed job as a sanitized regression fixture, run `npm run debug:triage -- --job-id <UUID> --name <slug>`. Feature recipes and unproved surfaces are mapped in `skills/verify-just-a-clipper-engine/features/README.md`.
