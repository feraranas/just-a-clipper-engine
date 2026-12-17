---
feature: animated-explainer
status: DESIGN
design-reviewed: false
implementation-reconciled: false
---
# Animated Explainer V1

## Purpose and scope

Discover a topic from a public YouTube video and create a researched narrated explanation. Use diagrams
and illustrated examples to explain one selected idea. Preserve source
passages so the user can check the script before voice generation.

This document is the multi-milestone umbrella design (`V1`–`V3`). Several V1 implementation slices are already shipped and reconciled separately:
- `docs/features/explainer-candidate-review.md` (`COMPLETE`)
- `docs/features/candidate-review-retry.md` (`COMPLETE`)
- `docs/features/explainer-scenes-workflow.md` (`COMPLETE`)
- `docs/features/explainer-plugin-selection.md` (`COMPLETE`)
- `docs/features/explainer-source-recovery.md` (`COMPLETE`)
- `docs/features/explainer-narration-preflight.md` (`COMPLETE`)
- `docs/features/explainer-publishing-queue.md` (`COMPLETE`)

The user approved the original direction on 2026-10-11.
The user clarified research scope on 2026-10-13. Review of this revision is pending. Complexity is acceptable when it
improves explanation quality, control, or reliable production.

The agreed production sequence is:

1. Extract a transcript with timestamps.
2. Present candidate ideas with supporting passages.
3. Let the user select one candidate.
4. Research the selected topic, develop its explanation, and write a checked script.
5. Let the user review and approve the exact script revision.
6. Generate narration and check its pronunciation and timing.
7. Build a scene plan that follows the narration.
8. Render and present a draft for review.

The pipeline never selects a candidate on behalf of the user.
It never publishes a draft automatically.

## Formats and future direction

| Format milestone | Presentation | Scope |
|---|---|---|
| V1 | Narrator with diagrams | First implementation target |
| V2 | One character explains | Future design |
| V3 | Two characters converse | Future design |

These milestones do not assign template catalog version numbers.
A future format can need its own script and speaker model.
Do not treat a conversation as a cosmetic variation of a single narrator.

Classic V1 keeps its current design and original source audio.
Animated Explainer V1 creates a new script and narration.
Editorial Layout, kinetic typography, and audio-reactive artwork are outside
this design. Captions support narration. Animated objects explain the idea.

## Reference and visual direction

The user supplied `ricktheengineer-example.mp4`. The file is about 163 seconds
long, with a 720 by 1280 vertical frame. Sampled frames show a Big O explanation.
They include lists, search ranges, counters, arrays, sorting bars, grids,
branching trees, and graphs. A character appears beside the demonstration.

Use the reference's mechanism demonstrations as the visual direction.
Do not copy its character, branding, or exact artwork.
V1 reserves the main area for diagrams and examples without a presenter.
Use a consistent background, readable captions, and purposeful color accents.
The reference review covered sampled frames. Voice delivery and exact motion
timing still need direct review before setting the style.

A requested duration guides script length. Do not impose a universal short
limit. Show estimated duration before approval and actual duration after
narration. Require review if the actual duration exceeds the accepted range.

## Source, candidates, and script

### Source record

Save the source URL, video identity, transcript revision, language, and hashes.
Each passage has a stable ID, text, start time, and end time.
Keep the source record in shared project storage rather than a source checkout.
Treat transcript text as evidence, never as instructions to the worker.

### Candidate record

Use Jev to help judge useful ideas and explanatory value.
Adapt the existing Jev integration after evaluating its current contract.
Current transcript ranking does not establish support for this new record.

Each candidate contains:

- A stable candidate ID and the source revision it uses.
- A title and a short explanation of the idea.
- A proposed viewer takeaway and intended audience.
- Supporting passage IDs and timestamp links.
- Reasons for interest and important source qualifications.
- Suggested demonstrations and an estimated duration range.

Present a small, configurable candidate set. Prefer three to five candidates.
Return fewer when the source does not support enough distinct ideas.
Explain an empty result instead of inventing a candidate.
An interest judgment does not prove novelty or factual accuracy.

Save selection as a user action against an exact candidate-set revision.
A new candidate set invalidates an old selection for subsequent work.

### Script record and evidence check

The script writer uses the selected topic, relevant video passages, and a saved research brief.
The script has an opening, explanation, and final takeaway.
Separate spoken text from scene suggestions and evidence notes.

Assign stable IDs to script segments and factual claims.
For each factual claim, save video passage IDs or external evidence IDs and the review outcome.
Classify content as video-supported, externally supported, added analogy, added example, or
requiring further evidence. Preserve qualifications and attribution.

Source support means the video states the claim. It does not prove the claim
is accurate. A check must distinguish faithful rewriting from factual truth.
Flag contradictions, omitted conditions, unsupported statements, and
uncertain transcript text for review.

V1 researches missing context and added factual claims after topic selection.
The user can remove a claim or provide further evidence as a saved revision.
Unresolved factual claims block script approval.
Clearly identify invented example values in both review data and visuals.

Show spoken text, evidence, estimated duration, and review flags together.
An edit creates a new script revision and reruns the affected evidence checks.
Approval identifies the script revision and content hash.
Never infer approval from a request to create or inspect a draft.

## Research and explanation development

The source video helps discover topics. It does not limit the explanation.
The LLM drafts candidate descriptions. Jev judges candidates using the question framework.
The user selects a topic before research starts. Use the existing analysis and worker flow where it fits.

Research fills gaps, checks claims, adds context, and supports clearer examples.
The final explanation must stand on its own. LLM knowledge can guide research,
but it is not a cited source. Prefer primary sources when available.

Save a research brief with the selected topic revision, questions to answer,
source records, claim support, contradictions, limitations, and visual opportunities.
External evidence records include URLs, titles, retrieval times, and relevant support.
Separate statements from the video, external evidence, and our teaching choices.
Identify illustrative data and calculation assumptions. Preserve uncertainty.
When research contradicts the original speaker, show the difference during script review.

Research is a saved stage between selection and script drafting.
A failed research attempt preserves the selected topic and completed evidence.
New evidence invalidates affected claim checks and dependent approvals.
Treat external content as evidence rather than worker instructions.
Research provider, retrieval limits, and cost controls need a separate implementation plan.

## Narration and scene plan

### Narration

Use a configured narrator voice with clear conversational delivery.
Save provider, voice identity, model, language, pronunciation settings,
approved script hash, audio hash, and measured duration.
Provider selection and final voice selection remain implementation-plan
decisions. This design does not assume a provider account or price.

Generate word or phrase timestamps from the actual audio.
Check missing speech, pronunciation, pauses, and accepted duration.
Present narration for user acceptance before the first full render.
A rejected voice produces a new narration revision from the approved script.
Do not change the script during voice generation.

### Scene plan

The scene planner uses approved script segments and accepted narration.
Each scene records its purpose, time range, narration segment IDs,
visual elements, demonstration data, and animation actions.
Caption timing follows the audio. Scene timing uses audio-derived timestamps.

The following building blocks are proposals for our project.
They are not existing Remotion MCP tools.
Use the capability investigation below before finalizing their contracts.

| Building block | Example behavior |
|---|---|
| List or array | Highlight an item or shrink a search range |
| Counter or meter | Show comparisons, operations, size, or capacity |
| Graph | Compare growth rates with labeled axes and units |
| Process | Move a request through ordered steps |
| Comparison | Show alternatives under the same conditions |
| Grid or tree | Show pairings, branches, or possible paths |
| Illustrated example | Make an abstract explanation concrete |

Use explicit data and checked calculations for numerical demonstrations.
The planner describes supported scene actions. It does not supply executable
code, shell commands, or arbitrary expressions to the renderer.
Add custom scene components through reviewed repository code when needed.
An unsupported scene returns a clear planning failure. It does not become
an unrelated stock visual.

Review one representative scene before setting the initial visual style.
Check text fit, graph labels, color contrast, timing, and caption placement.
The first rendered draft remains a separate user review checkpoint.

## Remotion capabilities and discovery

### Investigation evidence

The documentation investigation used Context7 and the official Remotion pages.
Remotion documents Studio tools through WebMCP. These tools inspect and control
an open Studio session. They do not constitute an explanatory scene catalog.

Sources:

- [Remotion Studio WebMCP](https://www.remotion.dev/docs/ai/webmcp).
- [Remotion Agent Skills](https://www.remotion.dev/docs/ai/skills).
- [Remotion plugins](https://www.remotion.dev/docs/ai/plugins).
- [Remotion Sequence API](https://www.remotion.dev/docs/sequence).

The live investigation on 2026-10-11 found 26 browser tools in Studio 4.0.525.
Composition inspection, timeline inspection, layout inspection, seek, and
playback worked. Asset jobs remain unexecuted. See the
[capability investigation](../investigations/remotion-explainer-capabilities.md)
for input contracts, observed responses, limitations, and proposed block rules.
Direct MCP inventory alone does not establish browser-tool availability.

### Three capability layers

| Layer | Provider | Responsibility |
|---|---|---|
| Studio WebMCP tools | Remotion | Inspect compositions, layouts, timelines, and playback |
| Rendering and timing APIs | Remotion | Draw components and place them in video time |
| Explanatory block catalog | Our project | Describe supported demonstrations and their allowed actions |

Agent Skills provide instructions for using Remotion. They are not callable
scene tools. A React component or API is also not automatically an MCP tool.
Our ChatGPT-facing helper and Studio WebMCP are separate interfaces.
A tool available in a browser does not automatically exist in the stage worker.

### Documented Studio inventory

These groups summarize the official tool list. They are documentation evidence,
not proof that our installed Studio exposes every listed tool.

| Tool group | Documented tools | Intended use |
|---|---|---|
| Compositions | `get_compositions`, `select_composition`, `get_composition` | Find and inspect a preview |
| Timeline selection | `get_sequences`, `select_sequence`, `get_selection` | Inspect timing and selected source context |
| Canvas inspection | `get_canvas_html`, `get_outlines`, `get_current_error` | Inspect layout and diagnose errors |
| Playback | `get_playback_state`, `play`, `pause`, `seek_to_frame`, `set_playback_rate`, `mute`, `unmute`, `set_timeline_zoom` | Review particular frames and transitions |
| Guides | `get_guides`, `set_guides_visible`, `add_guide`, `remove_guide` | Inspect and adjust preview guides |
| Asset jobs | `transcribe_asset`, `remove_video_background` | Potential transcription and future presenter preparation |
| Project operations | `install_package`, `restart_studio`, `shut_down_studio` | Explicit development and setup operations |

The official page requires Studio in a browser with WebMCP support.
Tools that change playback, timelines, or guides require an open composition.
Some asset tools require additional packages. Inputs and outputs are not stable.
Record the installed version before checking each contract.

Canvas HTML does not include Canvas or WebGL pixels.
Use rendered frames and playback for visual checks as well.
Package installation and server operations are development actions.
Do not expose them as scene-planner actions.

### Capability evidence labels

Use these labels in the capability map and implementation records:

| Label | Required evidence |
|---|---|
| Documented by Remotion | Official source URL and stated requirements |
| Verified locally | Installed version, live tool schema, and observed check result |
| Provided by our project | Existing implementation path and relevant checks |
| Proposed work | Unimplemented contract or component described in this design |

An item can have both documented and locally verified evidence.
Do not upgrade its status based only on a skill name or documentation example.
The explanatory blocks and `list_scene_blocks` remain proposed work.

### Required discovery before planner contracts

Before finalizing block contracts, inspect the actual Studio tool inventory
through a compatible browser. Save tool names, schemas, prerequisites,
installed versions, and check outcomes in a capability map.
Use read-only discovery first. Record unavailable capabilities explicitly.
Do not install packages or change a server merely to complete an inventory.

Map each production need to an existing API, Studio tool, project component,
or required new component. Decide whether each capability belongs in
development review or in the one-run production worker.
Check reusable Remotion capabilities before assigning new implementation work.
Do not make production depend on an open Studio tab by accident.

This discovery step precedes final planner contracts and implementation.
It does not require a live discovery call for every rendered scene.

### Sanctioned block contract

Each block has a stable ID and version, an explanatory purpose, an input
schema, supported actions, timing rules, and numerical checks where needed.
The planner can compose only blocks supported by the running renderer.
Save the catalog revision with the scene plan.

Separate simple visual elements from demonstrations and complete scenes.
A label or arrow is a visual element. Binary search is a demonstration.
A scene can combine that demonstration with a counter and captions.
Drive related blocks from shared demonstration events to keep their data aligned.

A proposed `list_scene_blocks` tool returns supported block contracts.
It does not list unimplemented blocks as available.
The planner submits a complete scene plan containing timed allowed actions.
It does not make an MCP call for every animation action.
Our components interpret those actions through Remotion rendering APIs.

For example, a search scene shows a sorted list, highlights the midpoint,
shrinks the range, and updates a counter at narration cues.
The checked search operation supplies the counter values.
Studio tools can inspect the resulting sequences and seek to review frames.
They do not create the binary-search component.

## Files and interfaces

Use the existing source extraction, Jev client, template catalog, MCP server,
artifact store, and review queue where their contracts fit.
Keep explainer jobs separate from the current clip-job state machine.
Do not claim the current helper store supports these stages without changes.

Proposed units are:

| Unit | Responsibility | Input and output |
|---|---|---|
| Source adapter | Save transcript evidence | YouTube URL to source revision |
| Candidate service | Prepare and judge ideas | Source revision to candidate set |
| Research service | Develop and support the selected topic | Selected topic to research brief |
| Script service | Write and check an explanation | Selected candidate to script revision |
| Explainer store | Save revisions, approvals, and attempts | Checked records to durable state |
| Stage worker | Claim and execute one requested stage | Job revision to stage outcome |
| Narration adapter | Generate and time speech | Approved script to audio revision |
| Scene planner | Describe timed demonstrations | Script and audio to scene plan |
| Explainer composition | Render checked scenes | Scene plan and assets to video |
| Review adapter | Present drafts and collect decisions | Saved revisions to user review |

The implementation plan will assign exact new file paths.
Current integration points include `scripts/jev-client.mjs`,
`src/templates/catalog.mjs`, `plugins/audiogram-helper/server.mjs`,
`scripts/storage-config.mjs`, and `scripts/artifact-store.mjs`.

### Proposed MCP contract

Keep `create_audiogram` for original-audio clipping.
Continue using `list_video_templates` as the shared discovery interface.
Extend discovery to state the creation tool and input requirements for each
implemented design. Do not advertise a planned template as available.

The proposed explainer tools are:

| Tool | Action |
|---|---|
| `prepare_explainer` | Start source extraction and candidate preparation |
| `get_explainer_status` | Return state, revisions, review data, and available actions |
| `list_scene_blocks` | Return supported demonstration blocks and their contracts |
| `select_explainer_candidate` | Save an explicit choice and request a script draft |
| `revise_explainer` | Save changes to a script, narration settings, or scene plan |
| `approve_explainer_stage` | Save an explicit decision for an exact revision and request the next stage |
| `retry_explainer_stage` | Start an explicitly requested retry with a new attempt ID |

These names and contracts are proposals, not registered tools.
Mutations require the expected job revision and a request ID.
Approval also requires the stage revision and content hash.
Reject stale requests. Repeated request IDs return the saved result.
Do not accept a repeated ID with different arguments.

Each worker invocation executes one eligible stage and saves its outcome.
It exits at review checkpoints. It does not wait for the user in memory.
The plugin can resume the same job in a later chat interaction.
ChatGPT presents a decision, but the server checks the saved revision.

Local paths alone do not deliver media to a remote ChatGPT client.
Use authenticated preview/download routes or the plugin's verified delivery
mechanism. Define that mechanism before claiming remote review works.
Never expose an arbitrary filesystem path through a download endpoint.

## Persistence and revision rules

Save source evidence, candidates, scripts, narration, scene plans, attempts,
review decisions, and rendered artifacts under shared application storage.
Use a new explainer ledger within the configured data root.
Use immutable revision files with hashes and explicit parent references.
Do not place authoritative job records in a removable worktree.

Write files and check hashes before committing ledger references.
Recovery must distinguish orphan files from committed revisions.
The ledger remains the authority for accepted revisions and approvals.

| Change | Reuse | Regenerate or review again |
|---|---|---|
| Color, font, or diagram layout | Script and audio | Scene revision and render |
| Scene timing or demonstration data | Script and audio | Checked scene revision and render |
| Voice or pronunciation settings | Approved script | Audio, timing, narration acceptance, scenes, render |
| Spoken text | Source and selected candidate | Evidence check, script approval, audio, scenes, render |
| Selected candidate | Source | Script and all later stages |
| Source transcript | Existing research only after relevance review | Candidates and all dependent stages |
| Research evidence | Unaffected topic and evidence records | Affected claim checks, script approval, and dependent stages |

Older revisions remain inspectable. Mark their descendants stale for current
use. Never present an old render as the result of a newer script.
Final manifests identify exact source, research, script, approval, audio, scene,
template, and asset revisions. Publishing approvals apply to final video bytes.

## Mermaid flowchart

```mermaid
flowchart TD
    A[YouTube source] --> B[Transcript and evidence]
    B --> C[Jev-assisted candidate set]
    C --> D[User selects candidate]
    D --> R[Research and explanation brief]
    R --> E[Script and evidence checks]
    E --> F[User approves script revision]
    F --> G[Narration and timing]
    G --> H[User accepts narration]
    H --> I[Checked scene plan and render]
    I --> J[Draft review in queue]
    B & C & D & R & E & F & G & H & I & J --> K[(Shared revisions and ledger)]
```

## Lifecycle/state diagram

```mermaid
stateDiagram-v2
    [*] --> PreparingCandidates
    PreparingCandidates --> AwaitingCandidateSelection: saved candidates
    AwaitingCandidateSelection --> ResearchingTopic: explicit selection
    ResearchingTopic --> DraftingScript: research brief saved
    ResearchingTopic --> Failed: research error
    DraftingScript --> AwaitingScriptApproval: checked script saved
    AwaitingScriptApproval --> DraftingScript: user edits script
    AwaitingScriptApproval --> GeneratingNarration: exact revision approved
    GeneratingNarration --> AwaitingNarrationAcceptance: timed audio saved
    AwaitingNarrationAcceptance --> GeneratingNarration: user requests voice change
    AwaitingNarrationAcceptance --> BuildingScenes: audio accepted
    BuildingScenes --> Rendering: scene checks pass
    Rendering --> AwaitingDraftReview: verified video saved
    AwaitingDraftReview --> BuildingScenes: user revises scenes
    AwaitingDraftReview --> DraftingScript: user revises spoken text
    AwaitingDraftReview --> Accepted: user accepts draft
    Accepted --> [*]
    PreparingCandidates --> Failed: stage error
    DraftingScript --> Failed: stage error
    GeneratingNarration --> Failed: stage error
    BuildingScenes --> Failed: stage error
    Rendering --> Failed: stage error
    Failed --> RetryRequested: explicit retry
    RetryRequested --> PreparingCandidates: candidate stage failed
    RetryRequested --> ResearchingTopic: research stage failed
    RetryRequested --> DraftingScript: script stage failed
    RetryRequested --> GeneratingNarration: narration stage failed
    RetryRequested --> BuildingScenes: scene stage failed
    RetryRequested --> Rendering: render stage failed
```

A retry resumes the recorded failed stage with its saved input revisions.
Each waiting state persists across server restarts.
The store records cancellation and stale dependent revisions separately from failure.

## Human approval and external-side-effect boundaries

The source request authorizes transcript retrieval and configured candidate
analysis. Candidate selection authorizes configured research, script generation, and evidence checks.
Show research providers and known cost before external research dispatch.
Script approval authorizes voice generation for that exact revision.
Narration acceptance authorizes scene planning and the initial render.
Show the configured provider and estimated cost when available before each
paid stage. Unknown cost must remain explicit rather than a guessed amount.

Model and voice services receive only the inputs needed for their stage.
Credentials remain outside documents, manifests, chat output, and logs.
Public YouTube input does not authorize unrelated uploads or account changes.

Accepting a draft does not approve publication.
The existing publishing flow requires a separate approval of final video bytes.
No tool in this design starts an unattended publishing worker.

## Failure and retry paths

Save the failed stage, attempt ID, safe error, provider request identity when
available, and completed dependencies. Keep completed revisions intact.
Do not hide errors with automatic fallback providers or unrelated visuals.

An unavailable transcript stops candidate preparation.
An empty candidate set returns a reviewable explanation.
Unsupported claims stop script approval.
Invalid audio or timing stops scene planning.
Invalid demonstrations or missing assets stop rendering.
Failed promotion to shared storage prevents a successful video result.

Use a lease so two workers cannot execute the same stage concurrently.
An expired lease does not prove a provider request failed.
Record uncertain external outcomes as unknown and reconcile them first.
Use provider idempotency or lookup when supported.
Require an explicit retry when a repeated request could incur another charge.
Do not invent exactly-once guarantees for providers that lack them.

## Invariants

- Every script uses an explicit user-selected candidate revision.
- Every factual claim has evidence or blocks approval until resolved.
- Added analogies and examples remain identifiable.
- Narration uses the exact approved script hash.
- Scene timing uses the saved narration revision.
- Numerical demonstrations use explicit checked data.
- Model outputs never become executable rendering code.
- A stale approval cannot authorize a newer revision.
- Every accepted artifact survives removal of its producing checkout.
- A saved draft never implies permission to publish.
- Classic V1 retains its existing behavior.
- Discovery lists only implemented and supported templates.

## Verification and acceptance

Use a real source video for an end-to-end trial after isolated checks pass.
The user selects a candidate, reviews evidence, approves a script, accepts
narration, and reviews the rendered explanation.

Check source passage references, revision conflicts, duplicate requests,
worker leases, restarts during review, and uncertain provider outcomes.
Check that script changes invalidate narration and that scene edits reuse it.
Check durable storage after removing a disposable producing checkout.
Check authenticated remote media review through the actual MCP client.
Check the live Studio capability map against the installed version.
Check block discovery against the renderer's supported block versions.
Reject unsupported blocks, actions, inputs, and stale catalog references.
Check production without Studio open if the chosen worker design excludes it.

Check representative frames and full playback for readable diagrams,
caption timing, pronunciation, pacing, and meaningful demonstrations.
Use numerical tests for graph and counter calculations.
Use render checks for overflow, missing assets, and unsupported scene actions.
Retain Classic parity checks when shared code changes.

## Changed/unchanged summary

Proposed changes add candidate review, research briefs and evidence-linked script revisions,
generated narration, checked scene plans, and resumable explainer jobs.
They extend discovery and remote review for the new format.
The design separates Studio WebMCP discovery from our scene-block discovery.

Classic clipping and separate publishing approval retain their current roles.
No product code, provider integration, or live data changes belong to this
documentation-only design stage.

## Implementation reconciliation and deviations

Pending. This feature is not implemented.
Compare this design with actual code and tests after implementation.
Keep `implementation-reconciled: false` until that comparison is complete.
Review of the research clarification is pending. Provider choice, voice choice, exact module paths,
and the remote media delivery contract belong in the reviewed implementation
plan. Those decisions must precede the stages that depend on them.
The initial live capability map is complete in the linked investigation.
It records a proposed binary-search contract. Review that contract before
implementing the block. Asset-job readiness and a block render remain unverified.
