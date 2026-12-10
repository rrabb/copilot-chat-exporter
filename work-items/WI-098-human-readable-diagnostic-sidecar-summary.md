Part of [WI-076](WI-076-plain-english-verification-report.md), found while working on: a plain-English verification report for saved checks and normal exports.

Related: [WI-077](WI-077-ai-verification-diagnostics.md) owns the AI diagnostic bundle. [WI-092](WI-092-copilot-app-exact-id-export.md) is where the real export was reviewed.

# WI-098: Plain-English report for diagnostic runs

## At a glance

- **Goal:** after a run that writes diagnostics, a newcomer reads one file and knows whether the export is usable, what each count means and which file to open next.
- **Found 261209:** the meeting-chat export passed normal verification. The dev still had to assemble counts from the terminal, the AI task `.md`, the JSON manifest and the archive footer.
- **Existing report:** WI-076's `--explain` report (`<archive>.verification.md`) already leads with a verdict. It explains Layer D, order, repeats, images, left-out records, the 451 usage warning and the 7 unreviewed types. A sandbox rerun on 261209 confirmed this.
- **Gaps:** the report is written only with `--explain`. It has no file guide, no unreadable-reasoning count, no per-variant split and no note about telemetry image locators.
- **Decision 261209 (Option A):** write that report automatically whenever a diagnostic bundle is written, then fill the gaps. Don't add a second summary to the AI task file.
- **Pointer:** the terminal and the AI task file point to the report's path. They don't suggest a rerun, because the frozen source is usually removed after the run.
- **Unreadable reasoning:** in scope. Show the top-level count the export already computes.
- **Parent:** moved from WI-092 to WI-076 on 261209, because WI-076 owns the report and its opt-in rule.
- **Out of scope:** a flag that forces a diagnostic bundle on clean runs, changes to triggers or exit codes, and rewriting the AI task body.
- **Next:** an agent implements [Plan](#plan) items 1-6 and settles the [write order](#open-design-question-write-order). Then the dev reviews a sandbox rerun of the meeting chat.

## Original goal

Give an end user who may be completely new to the tool enough plain-English context to understand a diagnostic sidecar without reading every finding signature and source locator. Present key results, overview, summary and any important caveats up front.

## Done when

1. **Verdict and next step.** Above the details, the report says what was written, whether verification passed, failed or couldn't finish, and whether strict mode ran. For schema warnings alone, it says "No re-export needed. Maintainers can review the unfamiliar records." It doesn't call a passing archive "complete."
2. **Counts in plain English.** The report explains what Layer D checked: recognized source text compared with the archive and linked text files. It shows text, order, repeat, image, companion and omission results from structured data. It keeps unhandled types, affected records and grouped findings distinct. It lists each unhandled type with its count and gives the total (for the meeting chat: 7 types across 49 records). It splits changed-field records by variant from structured schema data (fusion: 6 with a null `finalSourcePhaseId`, 12 with `reasoningEffort`. Usage: 451 with `data.apiCallIdFromUsageId`). It never infers totals from samples.
3. **Limits aren't failures.** Telemetry image locators stay separate from missing images or broken links. The locator note appears only when the image check passed. The SDK unreadable-reasoning count appears with its scope ("top-level turns"). An unknown count shows "not recorded", never 0. Local chats show no row. No new JSON field is required just to render Markdown.
4. **File guide and evidence.** The report lists only files this run actually wrote, what each is for, and which stay private (raw records aren't redacted). Existing evidence, locators and replay details stay below the summary. No raw values are copied into the summary. Parsers, verification rules and exit codes don't change.
5. **Auto-write and pointer.** Every run that writes a diagnostic bundle also writes `<archive>.verification.md`, with or without `--explain`. The terminal prints `Plain-English report: <path>`. The AI task file's first line says it's for AI agents and tools and links the report. When no report exists (verifier exception), both say so instead of linking a missing file. Clean runs still write no bundle. `--explain` on a clean run behaves as before. `--json` still prints one machine-readable document on stdout.
6. **Synthetic checks.** Focused tests cover: a clean run that creates no bundle, an SDK warning-only run with telemetry locators, a real verification failure, a verifier exception with no report, and a Local case for the shared summary. Golden output changes only through a reviewed `pnpm run golden:update`.
7. **Docs.** SPEC, `docs/VERIFICATION.md`, README and CHANGELOG describe the new trigger. Today they say normal exports write the report only with `--explain` (see [Current understanding](#current-understanding)).
8. **Dev review.** A sandbox rerun of the meeting chat answers these questions from the top of the report alone: is the export usable, what do 3,075, 7, 451, 18, 108 and the image locators mean, and which file to open next. The dev accepts or requests changes.

## Current understanding

**Observed here (261209 sandbox rerun with `--explain`):** the `.verification.md` report already has:

- a WARNING verdict ("Verification passed with warnings") and a one-sentence summary
- an export summary: 58 turns, 679 tool calls, 381 readable reasoning items, 120 resources and 120 companion files
- What passed: 3,075 conversation pieces, 1,297 order checks, 78 repeated-text groups, 62 of 62 images, 5 Markdown checks and 0 repairs
- Warnings to review: "7 event types across 49 records are not reviewed yet" and "2 known event types changed across 469 records"
- Your next step: "No content repair is required"
- a collapsed details block that explains Layer D and lists each type with its count

**Observed here:** the same report lacks the unreadable-reasoning count, the fusion 6 and 12 split, the telemetry image-locator explanation and a file guide. Each unreviewed type says "This SDK event type isn't reviewed yet" with no meaning.

**Observed here:** the original run (no `--explain`) wrote the AI task `.md`, the JSON manifest, `.raw-records.jsonl` (44 records, not redacted) and the `_evidence/` folder. It wrote no `.verification.md`.

**Observed here:** the AI task file shows 20 image locators and counts 48 more. Each points at `tool.execution_complete data.toolTelemetry.properties`, for example "unresolved at `line 198 ...`, image/png". The image check found 62 of 62 unique images, 0 missing and 0 unresolved.

**Observed here:** the census reports 7 unhandled types: `session.tool_baseline` (22), `session.warning` (12), `human_response.recorded` (7), `session.permission_grants_recorded` (4), `session.tool_outcomes_recorded` (2), `tool_search.activated` (1) and `session.canvas.recorded` (1). It also reports `session.usage_record:unsupported` (451) and `session.fusion_completed:unsupported` (18). Six fusion records send a null `finalSourcePhaseId` and twelve add `reasoningEffort`.

**Observed here:** the archive footer reports 108 assistant messages whose reasoning was stored only as an encrypted token.

**Inferred from source:** 33 findings means 33 grouped finding signatures, not 33 event types. The 23 schema groups cluster 524 structural evidence records by field names and value types.

**Inferred from source:** the 451 flagged usage receipts still count toward token and credit totals. The parser records the unknown field as an issue but still builds the call (`sdk-usage-record.ts:40`, `:211`). `parseUsageRecords` pushes every call to `result.calls` and sends issues only to `result.diagnostics` (`:215-233`). `selectUsage` uses the calls and reports the issue count as `unsupportedReceipts` (`sdk-usage.ts:136-147`).

**Inferred from source:** the unreadable count is already in memory. `sdk-export.ts:52` sums `turn.scalar.opaqueReasoningBlocks` over top-level turns. `buildExportSummary` (`export-summary.ts:42`) receives the same session, so it can compute the same sum. Nested child counts aren't included yet ([WI-036](../work-log.md#wi-036)). This replaces the earlier limit that said a new manifest field was needed.

**Inferred from source:** the report is written only when `options.explain` is set (`sdk-cli.ts:474`, `cli.ts:926`). The bundle is written first (`sdk-cli.ts:436`). `writeDiagnosticsForCli` has 9 call sites: `sdk-cli.ts` lines 133, 351, 436 and 528, and `cli.ts` lines 607, 733, 777, 951 and 984. Two are exception paths with no verification report (`sdk-cli.ts:133`, `cli.ts:607`). The agent should check what the other seven have before changing them.

**Documented:** `docs/VERIFICATION.md:320`, `docs/SPEC.md:933`, `README.md:59` and `README.md:475` say a normal export writes the report only with `--explain`.

## Decisions and tradeoffs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Where the summary lives | Improve the `.verification.md` report and write it on diagnostic runs (Option A). "Diagnostic sidecar" in the Original goal now means this report. | A new summary at the top of the AI task `.md` | WI-076 already explains most counts. One plain-English file is easier to find. The AI task file stays focused on agents. |
| Hint in the terminal | Point to the report's path | "Rerun with `--explain`" | The frozen source is removed after the run (64.8 MiB here). A rerun means a full re-export of a chat that may have changed. |
| Unreadable reasoning | In scope, labeled "top-level turns" | Wait for a manifest field | The value is already computed during export. |
| Forced-bundle flag | Rejected | A flag that writes the full bundle on clean runs | Raw records aren't redacted. `--explain` already gives the plain-English report on clean runs. |
| Meanings of unreviewed types | "Not reviewed yet" by default | Name-based meanings | A guess reads like a fact. The dev can override with meanings labeled as guesses. |
| Parent | WI-076 | WI-092 (where found), WI-077 | WI-076 owns `explanation.ts` and the opt-in rule. The handbook prefers the item where the work was found. The dev chose the subject parent on 261209. Precedent: WI-081 was filed by subject, and open children already sit under Done parents (WI-033 under WI-020, WI-078 and WI-032 under WI-021). |

### Plan

| # | Change | Files | Size |
| --- | --- | --- | --- |
| 1 | Write `<archive>.verification.md` whenever a diagnostic bundle is written and a verification report or failure exists, with or without `--explain`. `--verify <session> <archive>` already writes it. `--verify <session>` with no archive keeps printing to the console. Clean runs, triggers and exit codes don't change. | `src/cli.ts`, `src/sdk-cli.ts` | M |
| 2 | Print `Plain-English report: <path>` next to the `Diagnostic task:` lines (stderr in `--json` mode). Make the AI task file's first line say it's for AI agents and tools and link the report. When no report exists, say so in both places. | `src/verify/diagnostic-bundle.ts`, CLI files | S |
| 3 | Add a "Files from this run" guide: archive, companions, report, AI task, manifest, raw records (local only, not redacted), evidence folder, failure log and kept capture. List only files that exist. | `src/verify/explanation.ts` | S |
| 4 | Add an image-locator note when the image check passed and the bundle lists unresolved telemetry locators: they're telemetry metadata with no image bytes, not missing images. Give the shown and counted totals. | `explanation.ts`, bundle input | S |
| 5 | Split changed-field records by variant from structured schema groups, for example fusion 6 and 12, usage 451. | `explanation.ts`, possibly `src/session/sdk-schema.ts` | S-M |
| 6 | Add an optional unreadable-reasoning count to `ExportSummary`, using the same sum as `sdk-export.ts:52`. Label it "top-level turns". Show "not recorded" when unknown. Omit it for Local chats. | `src/export-summary.ts`, `explanation.ts` | S |

### Open design question: write order

The report's file guide needs the bundle paths. The AI task file's first line needs the report path. Both names get collision suffixes, so neither path is known until its file is written. **Inferred from source:** today the bundle is written first (`sdk-cli.ts:436`, then `:474`).

| Option | How | Tradeoff |
| --- | --- | --- |
| A (recommended) | Reserve the report path first, pass it to the bundle writer, then write the report with the bundle paths | One extra step in each call site. Both links are exact. |
| B | Write the bundle, then the report, then add the link line to the task file | Rewrites a file just written. |
| C | Link the report by name pattern (`<archive>.verification*.md`) | No exact link. A reader may open an older report. |

**Decision 261210: Option A.** The CLI reserves the collision-safe report path first, passes that exact path into the bundle writer, then writes the report with the bundle's returned file paths. The task file and terminal can link one exact report without rewriting either file.


## Implementation 261210

- Added automatic `<archive>.verification.md` output beside every diagnostic bundle that has a verification result or failure.
- Added an exact report pointer to the AI task's first line and to the terminal output. Verifier exceptions without a complete result say no report was written.
- Added the top-level file guide with privacy notes, companion results, grouped changed-field variants, telemetry image-locator notes and SDK unreadable reasoning scoped to top-level turns.
- Unknown SDK unreadable counts say `not recorded`. Local reports omit that row. Unreviewed event types stay labeled `not reviewed yet` without guessed meanings.
- Kept clean-run and `--json` behavior unchanged. Goldens weren't updated because archive rendering didn't change.
- Validation: focused tests, then `pnpm run verify` are recorded in the final response.

## Findings and outcomes

- The real export is usable. Normal verification exited 0, passed 3,075 Layer D checks and found no content, order or repeated-text failures.
- The 451 usage warnings come from one field the usage parser doesn't know. Token and credit totals still include those receipts.
- The 18 fusion warnings split into 6 null final-phase records and 12 records with `reasoningEffort`.
- The 7 unhandled event types are unreviewed records, not failed tool calls.
- The 108 unreadable reasoning messages are an export limit, not a verification failure.
- The image locators come from tool telemetry. No image is missing.
- None of this justifies changing verification strictness or hiding the raw evidence. It justifies one readable summary that a newcomer finds without a rerun.

## Resume point

1. Read `writeExplanationForCli` (`sdk-cli.ts:58`, `cli.ts:101`) and the `--explain` branches (`sdk-cli.ts:474-497`, `cli.ts:926`).
2. Read `writeDiagnosticsForCli` and its 9 call sites. Note which have a verification report.
3. Settle the [write order](#open-design-question-write-order).
4. Add the synthetic test cases from Done when item 6 before broad changes. Start near `test/diagnostic-bundle.test.ts:395`.
5. Change `explanation.ts`: `summarySection` (line 377), readable reasoning (line 393), `warningSection` (line 422) and the main report (lines 570-680).

## References

- [WI-076 Plain-English verification report](WI-076-plain-english-verification-report.md) (parent)
- [WI-077 AI verification diagnostics](WI-077-ai-verification-diagnostics.md)
- [WI-078 Reusable verification report fixtures](WI-078-verification-report-fixtures.md)
- [WI-092 Copilot app exact-ID export](WI-092-copilot-app-exact-id-export.md)
- [Plain-English report renderer](../src/verify/explanation.ts)
- [Export summary](../src/export-summary.ts)
- [Diagnostic bundle generator](../src/verify/diagnostic-bundle.ts)
- [Verification JSON report](../src/verify/json-report.ts)
- [SDK usage parser](../src/session/sdk-usage-record.ts)
- [SDK fusion renderer](../src/session/sdk-fusion.ts)
- [SDK drift classification](../src/session/sdk-schema.ts)
- [Verification output guide](../docs/VERIFICATION.md)
- Local only (git-ignored `temp-tool-output/`, in the `wi-092-app-export` worktree):
  - [Real AI task file](../temp-tool-output/meeting-video-analysis.diagnostics-261209-131413.md)
  - [Real machine manifest](../temp-tool-output/meeting-video-analysis.diagnostics-261209-131413.json)
  - [Sandbox `--explain` report](../temp-tool-output/261209-1510-wi098-review/explain/meeting-video-analysis.verification.md)
  - [WI-098 before the 261209 restructure](../temp-tool-output/261209-1510-wi098-review/WI-098-before-restructure.md)

## Notes

### Dev notes 261209

The dev wrote these notes when filing the item. Agent edits on 261209: paths replaced with placeholders, one typo fixed, the mockup's gaps filled, and verified claims marked. Decisions above win where they differ.

**Original At a glance (dev):**

- Goal: turn the verification sidecar's machine counts and evidence findings into a short, human-readable summary.
- Trigger: a verification warning or failure creates a diagnostic Markdown sidecar. Normal clean verification creates no bundle. However, the sidecar must be generated when the user asks for it via CLI flag. *(Decision 261209: `--explain` already does this for the plain-English report. A flag that forces the full bundle was rejected.)*
- Start with an explanation, whether export was success, table of the outputs and terminal means, another table with what the files mean, table that explains verification results, schema drift and export limits.
- Keep raw findings, exact evidence, locators and privacy warnings after the summary.
- Real review: the meeting-chat export passed normal verification, but the sidecar required manual assembly of the counts.
- Found in the real export: 7 unhandled event types, 451 unsupported usage receipts, 18 unsupported fusion completions and 108 unreadable reasoning messages.
- The 108 unreadable thoughts come from the main archive's turn totals. The current diagnostic manifest does not own that field. *(Decision 261209: show it from the export summary instead.)*

**Critiques:**

- The sidecar should lead with the result and explain what each count means.
- The sidecar is evidence-oriented, not reader-oriented.
- The sidecar appears to be an evidence dump, not a triage summary.
- The sidecar has raw findings and selected samples, but it does not aggregate census counts or export-completeness totals.
- There's a lot of warnings like 'Unreviewed SDK event: human_response.recorded', we need a list of all of those unhandled/unreviewed events and summary and samples. the exported md has an export provenance, but we also need that in the sidecar file. Maybe we should put that export provence in the sidecar file as well e.g.

```
## Export Provenance

- Source event log (definitive): `<user-home>/.copilot/session-state/<session-id>/events.jsonl`
- Single source: conversation order, reasoning, tool calls and results come from the Copilot SDK `events.jsonl`. Permission prompts, hook records and model request copies were counted and left out; system prompts, skill files and images are saved as linked companion files.
- Redaction masks common authorization, token, API-key, password, and client-secret assignment forms.
- Rendering: colored badges use inline HTML and render in the VS Code Markdown preview; GitHub strips inline styles and shows the text without color.
- Reasoning shown is the readable thinking text or model-written summary the SDK recorded. Reasoning stored only as an encrypted token is counted but cannot be read and is not reconstructed.
- Export warning: session.usage_record has 451 unsupported receipts (data.apiCallIdFromUsageId: unknown field). Example lines: 15, 27, 39, 50, 72.

> [!WARNING]
> 7 SDK event types remain unhandled: `session.tool_baseline` (22), `session.warning` (12), `human_response.recorded` (7), `session.permission_grants_recorded` (4), `session.tool_outcomes_recorded` (2), `tool_search.activated` (1), `session.canvas.recorded` (1). Their payloads are shown as collapsed diagnostic records and are still checked by `--strict`.

> 2 reviewed SDK event types have unsupported payload fields: `session.usage_record` (451), `session.fusion_completed` (18). Reviewed content still renders. Unknown fields stay in collapsed diagnostic records and fail `--strict`.

## Left out of this export

These record kinds were counted and deliberately not exported (permissions, hooks and model request copies are noise; see the project notes).

| What | Records |
|---|---|
| external-tool duplicates | 68 |
| hook records | 2,590 |
| permission prompts | 1,246 |
| usage and cache checkpoints (running totals; the last one is shown in the Cost section) | 50 |

Reasoning recorded only as an encrypted token and therefore not readable: 108 assistant message(s).
```

**Desired output:**

Here's an example of what a good human readable/understandable diagnostic sidecar summary should look like for the given meeting video analysis at `<output-dir>` and with below terminal output.
Our goal is to let a completely new user to the tool understand what the terminal output represents and how to interpret it, and then delve into details for diagnostics, machine verification, and evidence aggregation.

Critiques, we had to aggregate and read multiple different places/lines to understand the full picture like below:

- nowhere does it say what LayerD means *(the `--explain` report does explain it, inside its collapsed details)*
- **7 unhandled types:** derived from `census.unhandled`, excluding entries ending in `:unsupported`. The sidecar lists them separately but never totals them.
- **451 usage receipts:** the JSON uses `session.usage_record:unsupported: 451`. The parser flags `data.apiCallIdFromUsageId` as unknown.
- **18 fusion completions:** 18 records have unsupported payload fields. Evidence separates 6 null phase IDs and 12 records with `reasoningEffort`.
- **108 unreadable thoughts:** taken from the main archive footer and turn totals. This value is absent from the diagnostic manifest.
- **3,075 checks:** read from `verification.layerD.checked` in the JSON manifest.
- **33 findings:** grouped finding signatures, not 33 event types.
- **23 schema groups:** field-name and value-type clusters across 524 evidence records.

**Terminal output** (paths replaced with `<output-dir>`):

```
PS> node src/cli.ts 40747a57 <output-dir>\meeting-video-analysis.md
SDK event census
- Scoped events: 7,476
- UNHANDLED event types: session.tool_baseline=22, session.warning=12, human_response.recorded=7, session.permission_grants_recorded=4, session.tool_outcomes_recorded=2, tool_search.activated=1, session.canvas.recorded=1
- Unsupported payload variants: session.usage_record=451, session.fusion_completed=18
- Questions not fully read: none
- Left out on purpose: permission prompts 1246; hook records 2590; usage and cache checkpoints (running totals; the last one is shown in the Cost section) 50; external-tool duplicates 68
Layer D - recorded content vs the given file and its linked companions (independent of the parser and renderer)
- Content pieces checked: 3,075 (prompts, answers, reasoning, tool input/output, errors)
  - assistant-text: 206 present, 0 partial, 0 absent
  - compaction-summary: 15 present, 0 partial, 0 absent
  - fusion-handoff: 2 present, 0 partial, 0 absent
  - fusion-phase: 14 present, 0 partial, 0 absent
  - instruction-update: 1 present, 0 partial, 0 absent
  - prompt: 58 present, 0 partial, 0 absent
  - reasoning: 381 present, 0 partial, 0 absent
  - skill-file: 2 present, 0 partial, 0 absent
  - system-prompt: 17 present, 0 partial, 0 absent
  - tool-detail: 392 present, 0 partial, 0 absent
  - tool-error: 20 present, 0 partial, 0 absent
  - tool-input: 660 present, 0 partial, 0 absent
  - tool-intent: 635 present, 0 partial, 0 absent
  - tool-output: 672 present, 0 partial, 0 absent
- Every checked piece of recorded content appears in the export.
- Source-ordered message text: 1,297 piece(s) checked, 0 out of order
- Repeated source-distinct message text: 78 group(s) checked, 0 occurrence(s) missing
  Local order checks prompts/prose; SDK order checks prompts, reasoning, prose and tool intent per agent scope. Other text is checked for presence; non-text content such as images is not checked.
Images: 62 unique, 62 found, 0 missing; 0 unresolved, 0 reference-only.
Parser check (markdown-it, the given file, 67 ms)
- OK   turn anchors outside code: anchors=58, turns=58
- OK   request headings outside code: headings=58, turns=58
- OK   assistant headings parse as headings: headings=58, turns=58
- OK   section headings parse as headings: sections=9
- OK   unknown blocks hold exactly one json code block: blocks=0, linked=0
Code fences closed by the exporter: 0 before the end of a turn, 0 at the end of a turn; HTML escapes: 0. Only early closes fail --strict.
Diagnostic task: <output-dir>/meeting-video-analysis.diagnostics-261209-131413.md
Diagnostic manifest: <output-dir>/meeting-video-analysis.diagnostics-261209-131413.json
Diagnostic evidence: <output-dir>/meeting-video-analysis.diagnostics-261209-131413_evidence
Diagnostic privacy scan: 0 common pattern(s) found. Review before sharing; a zero is not a clean bill of health.
Exported session agent-host-copilotcli:/40747a57-5939-463e-bd96-2fc126db6337:
Title: Meeting video analysis project
First Prompt: can u analyze that video of a meeting in details. I want to files that are presented and discussed …
Last Prompt: /get-session-info
Session from 261129 23:53 to 261207 14:03
Turns: 58; tool calls: 679; reasoning thoughts: 381; resources: 120.
Output: <output-dir>/meeting-video-analysis.md (5,110,518 bytes)
Companion files: 120 in <output-dir>/meeting-video-analysis_assets_261209_131413 (system prompts, skill files, images)
Left out (counted, not exported): permission prompts 1,246; hook records 2,590; usage and cache checkpoints (running totals; the last one is shown in the Cost section) 50; external-tool duplicates 68.
Schema drift: 7 unhandled SDK event type(s) - session.tool_baseline=22, session.warning=12, human_response.recorded=7, session.permission_grants_recorded=4, session.tool_outcomes_recorded=2, tool_search.activated=1, session.canvas.recorded=1; 2 unsupported SDK payload variant(s) - session.usage_record=451, session.fusion_completed=18.
Frozen source removed (64.8 MiB). This run can't be replayed from its exact source later. Rerun with --keep-source-on-problem to keep it.
```

**Desired sample summary explanation** (mockup). Agent edits 261209: "complete archive" became "passed normal verification", the image gaps were filled, a report row was added to the file guide, "etc" lines became real items, and guessed meanings are labeled.

```
## Bottom line

This run passed normal verification. The normal verifier exited with 0, found no content failures and found no out-of-order or missing repeated records. This diagnostic bundle is mostly a catalog of SDK schema variants. It is not an export failure and does not ask for a re-export.
This also lists raw image telemetry locators that it could not resolve. It reports no missing image hashes. The machine verification is the stronger result: 62 unique images found, 62 found, 0 missing and 0 unresolved.


## What the diagnostics mean

| Result | Meaning |
|---|---|
| Exit 0, strict false | The normal saved-file verification passed. Strict mode was not run. |
| 3,075 Layer D checks | Prompts, reasoning, assistant text, tool inputs and outputs, errors, compaction, system prompts and skill files were checked. There were no absent or partial results. |
| 33 finding signatures, 23 schema groups | The exporter saw new or unsupported SDK record variants. These warnings account for schema coverage, not missing chat content. |
| 451 usage records | Every receipt has the extra field `data.apiCallIdFromUsageId`. The current usage parser flags it as unknown. Token and credit totals still include them. |
| 18 fusion completion records | 6 use a null `finalSourcePhaseId`; 12 include `reasoningEffort`. Both variants need schema support. |
| 7 event types remain unhandled | Tool baseline, warning, human response, permission grant, tool outcome, tool search and canvas records are preserved in the archive but strict verification may reject them. |
| 108 unreadable reasoning records (top-level turns) | The SDK logged encrypted or unreadable reasoning for 108 assistant messages. The exporter cannot reconstruct them. |


## File guide

| File or folder | What it contains | When to use it |
|---|---|---|
| `meeting-video-analysis.md` | The 5.11 MB human-readable archive: 58 requests, 511 assistant replies, 679 tool calls, 381 readable thoughts and usage summaries. | Start here for chat review. |
| `meeting-video-analysis_assets_261209_131413` | 120 companion files, including 62 unique images. The verifier found all 62 images and 120 links have no missing or unlinked files. | Review screenshots and linked text companions. |
| `meeting-video-analysis.verification.md` | This plain-English report. | Read first after a diagnostic run. |
| `meeting-video-analysis.diagnostics-261209-131413.md` | AI repair task: schema findings, image locators, omitted records and reproduction facts. | Give it to an AI agent or maintainer. |
| `meeting-video-analysis.diagnostics-261209-131413.json` | Machine-readable manifest: runtime, source hash, verification counts, schema census and replay command. | Use for reproducible diagnosis and automated checks. |
| `meeting-video-analysis.diagnostics-261209-131413.raw-records.jsonl` | 44 exact sampled SDK records. Strings are clipped, but this file is not redacted. | Review locally only. Don't upload or share it. |
| `meeting-video-analysis.diagnostics-261209-131413_evidence` | A structural evidence manifest: `schema-and-content.json`. | Use for field names and value types without the raw file. |


## Image locators listed as unresolved

The AI task file shows 20 image locators and counts 48 more. All come from `tool.execution_complete data.toolTelemetry.properties`.
It means the diagnostic found an image reference inside telemetry. It did not find image bytes or an asset ID.
The 20 displayed locators plus 48 omitted locators in the diagnostic sidecar come from telemetry metadata. The machine manifest confirms no image bytes are missing.
No image is missing from the archive. Nothing needs fixing.

## `451 usage receipts`

This means there are 451 `session.usage_record` event records in the source log.
They contain this extra field: `data.apiCallIdFromUsageId`
The usage parser does not recognize that field. It therefore marks the record as unsupported. Normal verification still passes because strict mode is false.
It does not mean 451 usage calls or credits were lost. The usage fields inside these records can still provide token and credit values. (Verified from source 261209.)

## Unhandled event types

“Unhandled” means no dedicated exporter branch reviewed this event type. It does not mean the event was automatically dropped.
Strict verification fails on these unreviewed types. Normal verification allows them and keeps a warning.

Meanings below are guesses from the type names. They are not reviewed. (Decision 261209: the report shows "Not reviewed yet" unless the dev approves labeled guesses.)

| Event type | Count | Meaning (guess) |
|---|---:|---|
| `session.tool_baseline` | 22 | Available-tool configuration snapshot |
| `session.warning` | 12 | Session warning record |
| `human_response.recorded` | 7 | Recorded response to a human question or approval |
| `session.permission_grants_recorded` | 4 | Recorded permission grant state |
| `session.tool_outcomes_recorded` | 2 | Recorded tool outcome summary |
| `tool_search.activated` | 1 | Tool-search activation record |
| `session.canvas.recorded` | 1 | Recorded canvas state |


## Actionable Findings

For you: no re-export is needed. Open the archive.

For maintainers:
- Add `data.apiCallIdFromUsageId` to the usage parser's known fields (451 receipts).
- Accept a null `finalSourcePhaseId` and the `reasoningEffort` field in fusion completions (6 and 12 records).
- Review the seven unhandled event types and decide whether each one renders or is left out.

No action:
- Image references found in telemetry but not in image bytes. No image is missing.
- 108 assistant messages with reasoning stored only as an encrypted token. The exporter can't read them.
```

**Original Done when (dev):** merged into [Done when](#done-when) items 1-4 and 6.

1) Verdict and next step. Above the repair details, say what was written, whether verification passed, failed, or couldn't finish, and whether strict mode ran. For schema warnings alone, say "No re-export needed. Maintainers can review the unfamiliar records." Don't call a passing archive "complete."
2) Counts in plain English. Explain what Layer D checked: recognized source text compared with the archive and linked text files. Show text, order, repeat, image, companion, and omission results from structured data. Keep unhandled types, affected records, and grouped findings distinct. List each unhandled type and its count. Don't infer totals from samples.
3) Limits aren't failures. Keep telemetry image references separate from missing images or broken links. Show the existing SDK unreadable-reasoning count where available and label its scope. Don't treat an unavailable count as zero or require a new JSON field just to render Markdown.
4) File guide and evidence. List the files that were actually written, what each is for, and which should stay private. Keep the existing evidence, locators, and replay details below the summary. Don't copy raw values into it or change parsers, verification rules, or exit codes.
5) Synthetic checks. Show a clean run still creates no bundle. Check an SDK warning-only run with telemetry references, a real verification failure, and an exception with no report. Cover the shared summary with a Local case too.
