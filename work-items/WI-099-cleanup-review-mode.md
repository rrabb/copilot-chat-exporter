# WI-099: Cleanup review mode

## At a glance

- **Goal:** list likely cleanup candidates with bytes, evidence and overlap-aware totals. Never delete or change source data.
- **User problem:** the exporter can already find several cleanup signals, but the user must combine flags and read several outputs.
- **Proposed command:** `node src/cli.ts --list --review-cleanup`.
- **Output:** group candidates by category in text and HTML. Return distinct candidates with a category list in JSON and CSV.
- **First phase:** combine existing inventory, folder discovery, visibility and size signals. Add the empty-folder rows missing from JSON.
- **Large logs:** recommend a default threshold of 20 MiB, matching the guide's existing large-chat example.
- **Real data 261210:** 140 uncatalogued SDK histories, 137 likely one-shot runs, 44 SDK folders without event logs and 38 logs at least 20 MiB.
- **Real-data hidden rows:** 52. These include 37 `/fix` titles, 13 confirmed-empty chats, 1 unknown `New Chat` row and 1 tombstone.
- **Safety:** review mode is read-only for native chat stores. It may write reports only outside native stores.
- **Main risk:** a candidate can matter even when a signal is true. A one-shot run can hold a decision. A large chat can be useful.
- **Unknown:** the disk files don't prove that a chat is closed, backed up or safe to remove.
- **Next step:** answer the [open questions](#open-questions), then build Phase 1.

## User problem

Users already have useful cleanup evidence, but it is split across commands and output fields.

They must combine these flags and inspect the results:

- `--uncatalogued` for hidden SDK folder rows
- `--show-ignored` for rows hidden by inventory rules
- `--hint` for one cleanup signal at a time
- `--min-size` for large chats
- SDK folder summary lines for folders with no `events.jsonl`

This is hard to review. A user can also mistake a category subtotal for removable disk space.

Cleanup review mode should give one candidate list. It should explain why each item appears. It should show known and unknown bytes. It should never imply that a candidate is safe to delete.

## Original goal

Add one listing mode that gathers cleanup candidates from Local, Agent Host, Copilot app, CLI and SDK folder records. Group the results by category. Keep all source data read-only. Leave deletion for a separate feature that requires an approval step.

## Done when

1. `--review-cleanup` works only with `--list` and fails in any deletion or export mode.
2. The mode includes all first-phase categories in this spec without running the same file parser once per category.
3. Each candidate has a stable candidate key, selector, title, source, route, category list, byte field and byte basis.
4. Each category shows count, known bytes, unknown-byte count, evidence and confidence.
5. Text and HTML group by category. JSON and CSV list each distinct candidate once.
6. The top summary reports distinct candidates and known bytes after removing category overlap.
7. The output says that bytes are measured source bytes. They aren't a promise of disk space that deletion would free.
8. Empty SDK folders become review candidates instead of a summary-only count.
9. Hidden rows expose their actual reason: `confirmed-empty`, `new-chat-unknown`, `fix`, `deleted-in-client`, `uncatalogued-one-shot` or `ambiguous`.
10. Tombstoned chats keep the `deleted-in-client` evidence locator from `chats_v2`.
11. The mode never deletes, renames, moves, truncates or rewrites a native session store.
12. `--format json`, `--format csv` and `--report-dir` write the cleanup model. Machine output stays parseable.
13. Focused fixtures cover overlaps, unknown bytes, empty folders, source changes, symlinks and every category in Phase 1.
14. A real read-only run reports the measured 261210 results within the expected live-data range.
15. README, `docs/LISTING-GUIDE.md` and `docs/SPEC.md` explain the command, evidence limits and deletion boundary.

## Current understanding

### Existing signals that can be reused

| Signal | Existing source | What is already computed | What cleanup review adds |
| --- | --- | --- | --- |
| Uncatalogued SDK folder | `sdk-folder-discovery.ts` | Immediate folders with a verified SDK identity and no supported catalog match | Add a distinct candidate and exact category evidence |
| One-shot SDK run | `applyCleanupHints` | `one-shot-run` for uncatalogued rows with 0-2 prompts and no recorded VS Code client marker | Reuse the hint and show prompt count in the candidate evidence |
| Missing workspace | `workspaceMissingHint` | `workspace-missing` after a read-only `lstat` of an absolute recorded `cwd` | Reuse it. Don't prove that the workspace was deleted |
| Duplicate content | `applyCleanupHints` | `duplicate-content` when distinct verified source paths have the same SHA-256 | Show each source path and shared hash count without calling one copy removable |
| Possible orphaned VS Code chat | `applyCleanupHints` | `possible-orphaned-chat` for an uncatalogued folder with a recorded VS Code client marker | Keep `inferred` confidence |
| Forked SDK history | `forkHint` | `forked` from `workspace.yaml:fork_count` | Include as related evidence, not a first-phase deletion category |
| Deleted in VS Code | `provider-sources.ts` | V2 `chats_v2.tombstoned`, plus `deleted-in-client` evidence | Reuse the locator and hidden reason |
| Confirmed empty | Local inventory and provider resolution | No parsed requests, pending requests or pending edits for Local. SDK resolver can also report `confirmedEmpty` | Expose the hidden reason and byte state |
| `/fix` title | `inventory.ts` | Titles matching `^/fix(?:\s|$)` become hidden with reason `fix` | Add a `fix-title` review category |
| Unknown `New Chat` row | `inventory.ts` | A `New Chat` title with unknown creation and prompt count becomes `new-chat-unknown` | Add a `new-chat-unknown` category |
| Ambiguous row | provider resolution | A mapping or scope failure can set reason `ambiguous` | Show it as a review warning. Don't call it safe cleanup |
| Empty SDK folder | `sdk-folder-discovery.ts` summary | Counts immediate folders with no `events.jsonl` | Add an inventory candidate with recursive regular-file bytes |
| Large source log | listing evidence and `--min-size` | `sizeBytes`, with `null` when not measured | Add a `large-log` category and show the byte basis |
| Listing controls | `listing-selection.ts` | `--show-ignored`, `--uncatalogued`, `--hint`, `--min-size`, `--group-by workspace` | Compose them once in the cleanup selector |
| Output | `args.ts`, listing output and report code | Text, JSON, CSV, HTML and `--report-dir` | Reuse the writers with cleanup-specific fields and grouped files |

### Signals that need new work

| Work | Why |
| --- | --- |
| Cleanup candidate model | Existing output has hints but not hidden reasons, category overlap or exact byte basis |
| Category grouping and distinct totals | Current `--group-by` groups by workspace and isn't overlap-aware |
| Empty SDK folder records | Current discovery returns only a count |
| Exact source-byte measurement | `sizeBytes` and `sdkEventLogBytes` differ on SDK folder rows |
| Visibility reason in JSON and CSV | Current machine output includes `stateLabel`, but not `visibility.reason` |
| Candidate merge key | One conversation may have several category matches and several source occurrences |
| Review report schema | `manifest.json` and current listing JSON don't own cleanup categories and overlap totals |
| Default large threshold | No current listing policy says which size should count as a cleanup signal |

## Real-data baseline 261210

**Observed here:** the command below wrote only scratch output. The source stores stayed read-only.

```powershell
$env:CCE_USER_DATA_ROOT="$env:APPDATA\Code"
node src\cli.ts --list --show-ignored --uncatalogued --format json --no-html
```

The joined output contained 528 selected main conversations, 1,068 source occurrences and 877 grouped conversations before sub-agent filtering. It reported 184 unknown conversation sizes and 2.2 GiB of known listing sizes.

| Category | Count | Known bytes | Evidence and byte basis |
| --- | ---: | ---: | --- |
| Uncatalogued SDK folders | 140 | 40,032,266 | Exact `events.jsonl` bytes from folder discovery |
| `one-shot-run` | 137 | 32,393,184 | Exact `events.jsonl` bytes. This category is a subset of uncatalogued |
| `possible-orphaned-chat` | 2 | 7,355,650 | Exact `events.jsonl` bytes. This is inferred |
| `workspace-missing` | 3 | 320,994 | Exact `events.jsonl` bytes. All are a subset of uncatalogued |
| `duplicate-content` | 0 | 0 | No exact cross-path hash match |
| `forked` | 0 | 0 | No positive `fork_count` |
| Empty SDK folders | 44 | 17,329 | Recursive regular-file bytes. No candidate has `events.jsonl` |
| Hidden by existing rules | 52 | 31,559,097 | 38 rows have unknown bytes |
| - Confirmed empty | 13 | 22,919 | Measured journal bytes |
| - `/fix` title | 37 | unknown | The index rows have no measured backing bytes |
| - Unknown `New Chat` | 1 | unknown | No creation date or prompt count |
| - Deleted in VS Code | 1 | 31,536,178 | Current listing `sizeBytes` |
| Large log at least 20 MiB | 38 | 1,756,569,258 | Current listing `sizeBytes`. Overlaps one tombstoned chat |

The category counts overlap. They don't add into a safe disk total.

The 44 folders without event logs weren't file-empty. They held 863 files: 783 `.lock` files, 38 `.yaml` files, 38 `.md` files and 4 `.hold` files. Two folders held no regular files. "Empty SDK folder" in this feature must mean "no `events.jsonl`," not zero files.

For a first implementation, the measured union would be 273 records:

- 140 uncatalogued histories
- 52 hidden rows
- 38 large logs, minus the 1 tombstoned large log already counted
- 44 SDK folders without event logs

That union has 1,796,641,772 known bytes, about 1.67 GiB, and 38 rows with unknown bytes. This is a review estimate, not reclaimable space.

### Important byte finding

**Observed here:** `sizeBytes` was 32,370,287 for the 137 one-shot folder rows. The exact `sdkEventLogBytes` sum was 32,393,184. Every one-shot row differed.

Cleanup review must name the byte basis for each row. It should prefer the exact regular-file size for the candidate source. It must not silently add `sizeBytes`, `sdkEventLogBytes` and recursive folder bytes.

### Research into more cleanup signals

| Signal | Evidence and 261210 observation | Recommendation | Main risk |
| --- | --- | --- | --- |
| Old idle chats | 112 selected chats were at least 90 days old, 69 at least 180 days, and 31 at least 365 days. The 31 oldest had unknown sizes and were old `/fix` index rows | Show `updated` and offer an age filter later. Don't make age alone a candidate category | Age doesn't say that a chat lacks value |
| Empty Local chat-editing state | 357 `chatEditingSessions` folders held 357 `state.json` files and 6,389 content files. Total was 167,142,583 bytes | Defer. Parse the versioned state only in a later phase. Require zero entries and no restorable content | These folders can hold snapshots and undo data |
| Orphaned `workspaceStorage` folder | 104 folders existed. 18 held chat session files. 2 lacked `workspace.json`. | Defer. Report `possible` only after exact identity and index checks | VS Code can keep old copied storage after migration. Missing current use isn't proof of orphan status |
| Copilot app worktree | Public Copilot Chat source records a session-to-worktree mapping, branch, base commit and auto-commit policy | Add only after a Git status and mapping check | A stale-looking worktree can hold unmerged or committed changes |
| Large attachments and images | Current export code records and hashes images. The listing does not report their distinct bytes by chat | Defer to detailed review mode after defining inline, companion and reference-only cases | Image and attachment bytes can be privacy-sensitive and shared |
| Local editing leftovers | VS Code source now clears an empty state. Older private versions may leave files | Scan exact supported state versions later. Treat unknown versions as unknown | A format change can turn a false negative into a data-loss risk |

**Documented by current VS Code source on 261210:**

- Local chat history uses `workspaceStorage/<id>/chatSessions` or the empty-window folder.
- Workspace migration copies chat files and keeps the originals.
- Chat deletion has index and model-cache work beyond removing one JSONL file.
- V2 catalog deletion is represented by a tombstoned `chats_v2` row.
- Chat editing storage can hold `state.json` plus content-addressed file bytes.

These facts make broad filesystem rules unsafe.

## Proposed CLI

### Commands

```powershell
# Review all Phase 1 cleanup candidates
node src\cli.ts --list --review-cleanup

# Machine-readable output
node src\cli.ts --list --review-cleanup --format json --no-html
node src\cli.ts --list --review-cleanup --format csv --no-html

# Write terminal, JSON, CSV, HTML and manifest files
node src\cli.ts --list --review-cleanup --report-dir temp-tool-output\cleanup-review
```

`--review-cleanup` is a listing modifier. It:

1. Includes hidden rows.
2. Includes all immediate uncatalogued SDK folder rows.
3. Adds SDK folders without event logs.
4. Applies the `large-log` threshold.
5. Does not imply deletion.
6. Doesn't include sub-agents unless the user adds `--subagents`.

The mode should reject:

- a command without `--list`
- `--hint` filters that would hide the full review, unless the user asks for a single-category mode
- `--group-by workspace`, because cleanup review already groups by category
- `--detailed` and `--compressed` conflicts that remain incompatible with `--report-dir`

Existing `--client`, `--workspace`, `--since`, `--until`, `--past`, `--sort` and `--limit` can narrow or order the candidate set. `--limit` applies after deduplication and category assignment.

### Output columns

| Column | Meaning |
| --- | --- |
| Candidate | Stable review key. It isn't a deletion handle |
| Category | One or more cleanup category codes |
| Title | Redacted display title |
| Selector | Existing export selector when one exists |
| Source | Local journal, SDK event log, catalog row or SDK folder |
| Route | Existing discovery route |
| Updated | Best measured activity time |
| Prompts | Recorded prompt count, or unknown |
| Bytes | Exact measured bytes, or unknown |
| Byte basis | `source-file`, `source-group`, `empty-folder-files` or `unmeasured` |
| Evidence | Short exact facts used by each category |
| Confidence | `recorded` or `inferred` |
| State | Visibility reason, tombstone state or ambiguity |
| Notes | Missing-byte, changed-source or open-chat warning |

### Category grouping

Text and HTML repeat a candidate under every category it matches. Every repeated table says `Category totals overlap. Use the distinct total above.`

JSON and CSV list each candidate once. JSON fields include:

```json
{
  "candidateId": "stable-review-key",
  "categories": ["uncatalogued-sdk-folder", "one-shot-run"],
  "bytes": {
    "value": 264893,
    "basis": "source-file",
    "complete": true
  },
  "evidence": [
    {
      "code": "one-shot-run",
      "confidence": "inferred",
      "text": "0-2 recorded user prompts",
      "source": "events.jsonl prompt scan"
    }
  ]
}
```

CSV repeats category and evidence codes as a delimiter-safe list. It keeps raw local values private by following existing listing redaction rules.

### Totals

The summary has:

| Field | Rule |
| --- | --- |
| Distinct candidates | Count each candidate once |
| Category candidate counts | Count membership. These may overlap |
| Known bytes | Sum each distinct physical file or folder once |
| Unknown-byte candidates | Count candidates with no safe byte measurement |
| Changed during review | Count candidates whose stat or identity changed during the scan |
| Reclaimable bytes | Never reported by review mode |

The default `large-log` threshold is 20 MiB. It uses 1024-based `MB` parsing, consistent with current listing size options. The threshold is a review choice, not proof that a chat is disposable.

### `--report-dir`

Reuse the existing files:

| File | Content |
| --- | --- |
| `terminal.txt` | Human review summary and category tables |
| `regular.html` | Searchable category view |
| `detailed.html` | Per-candidate evidence and diagnostics |
| `conversations.json` | Distinct candidates and summaries |
| `conversations.csv` | Spreadsheet-ready distinct candidates |
| `groups.json` and `groups.csv` | Optional category membership rows |
| `manifest.json` | Flags, byte rules, category totals, diagnostics and timings |

The existing report-directory guard must continue to reject destinations inside native session stores.

## Reused code and new code

### Reuse

- `inventorySessions` for bounded discovery and visibility
- `discoverUncataloguedSdkFolders` and `applyCleanupHints`
- `collectListingEvidence` for prompts, byte checks and paths
- `selectListingSessions` for normal filters
- V2 catalog tombstone checks in `resolveProviderOccurrences`
- existing redaction
- existing JSON, CSV, HTML and report-directory writers

### Add

- a cleanup candidate type with categories, exact byte basis and hidden reason
- a cleanup candidate builder that runs after normal inventory grouping
- empty SDK folder candidates, including file count and recursive regular-file bytes
- a `large-log` category with a threshold
- overlap-aware category and distinct totals
- category grouping in text and HTML
- cleanup schema fields in JSON, CSV and the report manifest
- source-change diagnostics when a candidate's size or identity changes during review
- documentation and focused fixtures

## Safety rules

1. Review mode never deletes files, rows, indexes, folders, branches or worktrees.
2. Review mode never writes inside `chatSessions`, `workspaceStorage`, `globalStorage`, `session-state` or Copilot app stores.
3. Native databases open read-only. Existing report files are separate output.
4. Report directories must stay outside native source roots. Reuse `assertSafeListingReportDirectory`.
5. Symlinks remain refused or skipped. The output says what was skipped.
6. Unknown bytes stay unknown. They never become zero.
7. A missing workspace path isn't deletion evidence. Offline and moved workspaces are common.
8. A tombstone is recorded evidence of deletion in VS Code, not proof that the backing log has no value.
9. An exact duplicate isn't proof that either copy is redundant. Hash evidence never sets `safeToDelete: true`.
10. Review output never says that a chat is closed or unused. Native files don't prove live memory state.
11. A source changed during review stays unapproved for any later action. A future cleanup feature must reread identity before use.
12. Deletion is a separate WI. It needs an exact target list, a fresh dry run, user confirmation and revalidation.

## Risks and false positives

| Risk | Why it matters | Control |
| --- | --- | --- |
| A one-shot chat has a decision | Prompt count doesn't measure value | Label it inferred. Don't suggest deletion in the output |
| A tombstoned chat was deleted intentionally but still matters | A user may want to archive it before cleanup | Treat the tombstone as recorded state, not an action |
| A large chat is useful | Large can mean dense tool output or one important project | Use a category heading, not a warning severity |
| VS Code has a chat open | The process may still own in-memory state | Report open state as unknown. Any future deletion must check live state |
| A workspace path is temporarily unavailable | Network mounts and external drives can be offline | Call the path missing, not the chat stale |
| A folder without `events.jsonl` is being created | Active setup can briefly create metadata and lock files first | Show folder age, file names and byte count. Never call it empty on disk |
| A duplicate is a backup | The same bytes can exist by design | Show all paths. Never select a winner |
| `/fix` index rows have unknown backing | A cleanup view can't estimate their cost from title alone | Keep bytes unknown and don't infer a file |
| `workspaceStorage` has migration copies | VS Code source says originals are preserved after copy migration | Keep orphaned-storage scanning out of Phase 1 |
| Chat editing state supports undo | It can contain restore content even when the parent chat isn't current | Require exact format checks in a later phase |
| A Copilot worktree holds work | Git work can be uncommitted or committed but not merged | Don't scan it in Phase 1 |

## Decisions and tradeoffs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Scope | Read-only review | Review plus delete | Review can be useful now without introducing data-loss rules |
| Entry point | One `--review-cleanup` flag | Several new flags for each source | The goal is one complete review command |
| Grouping | Category view with overlap labels | Assign each row to only one category | One row can honestly match several signals |
| Machine output | One distinct candidate per row | Repeat rows per category | Repeated machine rows double totals |
| Byte basis | Per-candidate measured bytes and a named basis | One opaque `bytes` field | Existing byte fields don't have the same meaning |
| Large threshold | 20 MiB by default, recommended | Every size, or age alone | It matches the existing guide example and finds 38 rows here |
| Empty folder | Recursive regular-file bytes | Count as zero bytes | The 44 folders contain 17,329 bytes of residual files |
| Open state | `unknown` unless checked | Assume missing from a catalog means closed | Current disk evidence can't prove process state |
| Old chats | Show age, defer automatic category | Delete by age | The 31 oldest rows here had unknown sizes and were `/fix` index rows |
| Worktrees and editing state | Later bounded scanners | Include in Phase 1 | They can hold work or restore data |

## Open questions

| Recommendation first | Pros | Cons and repercussion | If chosen wrong |
| --- | --- | --- | --- |
| **1. Use 20 MiB as the default large-log threshold. Allow a later `--review-large-bytes <size>` override.** | Matches current docs and yields a reviewable 38 rows | It can miss smaller repeated noise or include important chats | A higher value misses candidates. A lower value creates more review noise |
| **2. Include all hidden and uncatalogued main-chat rows automatically. Keep sub-agents hidden unless `--subagents` is set.** | The mode is complete without flag combinations | It can expose more private titles and paths in reports | Including sub-agents by default would duplicate parent history and inflate counts |
| **3. Keep age as an output field and later filter, not a candidate signal.** | Users can judge age with stronger evidence | The first report won't find "old but otherwise normal" chats | Treating age as cleanup would produce weak candidates |
| **4. Count exact source-file bytes for normal candidates and recursive regular-file bytes for no-event folders.** | Each number has a clear basis | It doesn't estimate total folder or disk-block use | Combining folder and file sizes without a basis would give a false disk estimate |
| **5. Reuse `--report-dir` and its existing six-file bundle. Add category files only if needed.** | Fewer report formats to support | A single conversation JSON must now carry cleanup fields | A new parallel bundle would duplicate writers and safety checks |

## Phases and effort

| Phase | Work | Size | Depends on |
| --- | --- | ---: | --- |
| 1. Cleanup model | Add `--review-cleanup`, aggregate existing hints and hidden reasons, exact byte basis, distinct totals and unknown-byte handling | M | WI-099 decisions |
| 2. Review outputs | Category text and HTML, cleanup JSON and CSV, `--report-dir` manifest fields, privacy notes and source-change diagnostics | M | Phase 1 |
| 3. Measured review details | Add candidate age, byte-composition details and optional age filters. Keep open state unknown | S-M | Phase 2 |
| 4. Research scanners | Prototype orphaned `workspaceStorage`, old `chatEditingSessions`, attachments and images with synthetic fixtures. Do not enable deletion | L | Phase 2 and source-version fixtures |
| 5. Worktree review | Read Copilot session-worktree mappings, inspect Git state read-only and report possible stale worktrees | L | Phase 4 and an approved worktree identity rule |
| 6. Separate deletion feature | Design dry run, exact selectors, backup checks, user confirmation and live revalidation | L | A new approved WI |

Prototype guidance: build Phases 1-3 first. Defer Phases 4-5 if their scans need private-format work beyond the initial value.

## Acceptance tests

### Candidate selection

1. A fixture with one row in three categories appears three times in grouped text and once in JSON and CSV.
2. One-shot, uncatalogued, possible-orphaned and workspace-missing evidence stays on the same candidate.
3. An unmeasured `/fix` row stays in the report with `bytes.value: null`, not zero.
4. A confirmed-empty Local row keeps its hidden reason and measured file bytes.
5. A `New Chat` row with unknown date and prompt count appears as `new-chat-unknown`.
6. A V2 tombstone appears with the exact `chats_v2` locator and `deleted-in-client`.
7. An uncatalogued 2-prompt row without a VS Code marker gets `one-shot-run`.
8. An uncatalogued 2-prompt row with a VS Code marker gets `possible-orphaned-chat`.
9. A folder without `events.jsonl` appears once with its file count and recursive regular-file bytes.
10. A symlink folder or symlink file isn't followed and gets a diagnostic.
11. A large-log boundary fixture reports exactly 20 MiB but not one byte less.

### Totals and bytes

12. Category totals overlap and the distinct total doesn't.
13. A duplicate physical path contributes bytes once in the distinct total.
14. Different byte bases stay named and don't get added under a misleading reclaimable field.
15. A changed file invalidates its candidate byte measurement and reports `changed during review`.
16. A read failure produces unknown bytes and a warning. It doesn't omit the known candidate identity.

### Output

17. `--format json` prints one parseable JSON document on stdout and keeps progress on stderr.
18. `--format csv` is spreadsheet-safe and escapes formula-like content.
19. `--no-html` writes no HTML.
20. `--report-dir` writes the existing bundle outside native stores and fills cleanup manifest fields.
21. A report destination inside `session-state`, `workspaceStorage` or `globalStorage` fails.
22. Text and HTML show category overlap and byte privacy warnings.

### Safety

23. Run cleanup mode against a frozen fixture and compare source file bytes, mtimes and SQLite state before and after. All remain unchanged.
24. Run the real command with native stores under a filesystem snapshot. No source path is created, renamed or removed.
25. The parser rejects every deletion option with `--review-cleanup`.
26. A future deletion target has no code path in this work item.

## Research method

**Code read 261210:**

- `src/session/sdk-folder-discovery.ts`
- `src/session/listing-selection.ts`
- `src/session/listing-output.ts`
- `src/session/inventory.ts`
- `src/session/provider-sources.ts`
- `src/args.ts`
- `docs/LISTING-GUIDE.md`

**Real read-only runs 261210:**

- Joined the JSON output of the command in this topic
- Compared it with the same selection without `--show-ignored`
- Counted immediate SDK folders without `events.jsonl` and their recursive regular-file bytes
- Counted VS Code `workspaceStorage` chat and editing folders
- Counted chats by 90, 180 and 365-day age

No user chat data was changed.

## Findings and outcomes

- Existing code already computes every core chat-level signal except the large-log category and cleanup candidate model.
- Empty SDK folders are the biggest missing output record. They are counted now but not returned as candidates.
- Exact SDK file bytes and normal listing bytes differ. Cleanup output needs a named byte basis.
- The 52 ignored rows are not one category. They need distinct reasons and unknown-byte handling.
- Age alone is weak. The oldest 31 selected rows here had unknown sizes.
- Editing-session and worktree scans can hold real work. They should remain separate from the first review implementation.
- Deletion has no safe shortcut. The review report should help a user inspect evidence, not decide value.

## References

- [WI-094 Uncatalogued SDK folder discovery](WI-094-uncatalogued-sdk-folder-discovery.md)
- [WI-093 Agent Host V2 catalog discovery](WI-093-agent-host-v2-catalog-discovery.md)
- [WI-095 Rich session metadata for listing](WI-095-rich-session-metadata-for-listing.md)
- [Listing guide](../docs/LISTING-GUIDE.md)
- [VS Code chat session store](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/chat/common/model/chatSessionStore.ts)
- [VS Code Agent Host V2 catalog design](https://github.com/microsoft/vscode/blob/main/src/vs/platform/agentHost/node/agentHostChatCatalogV2.md)
- [VS Code chat editing state storage](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/chat/browser/chatEditing/chatEditingSessionStorage.ts)
- [Copilot Chat session worktree service](https://github.com/microsoft/vscode-copilot-chat/blob/main/src/extension/chatSessions/vscode-node/chatSessionWorktreeServiceImpl.ts)
- Scratch evidence is git-ignored under `temp-tool-output\261210-wi099\`.

## Decisions 261210

| Question | Decision |
| --- | --- |
| Goal | A tidier listing first. Disk space is secondary. |
| 1. Large-log threshold | 20 MiB default. An override flag can come later. |
| 2. Hidden and uncatalogued rows | Include them all automatically. Sub-agents stay behind `--subagents`. |
| 3. Age | An output column only, not a cleanup signal. |
| 4. Bytes | Exact file bytes per row, with a stated byte basis. Never mix bases in one total. |
| 5. Output | Reuse the `--report-dir` bundle. |
| Sub-agent sizes | Option A. Show a per-chat size breakdown (main chat share and sub-agent share). Never offer to delete single sub-agents, because they live inside the parent's `events.jsonl`. |
| Parent undercount | Fix it. On real data the parent row showed 16,658,917 bytes while its `events.jsonl` was 68,053,669 bytes; the 22 sub-agent rows held the rest. The default parent row must show the whole log size, with the sub-agent share in its own field. |
| WI-095 workspace bytes | Moved into this item. |
| Leftover `chatEditingSessions` (357 folders, 167,142,583 bytes) | Time-boxed spike after Phase 1. Report-only. Drop it if the private format looks risky. |

Build Phases 1-3 now.

## Implementation 261210

Phases 1-3 now share one `CleanupReview` model. The model keeps category membership, evidence, hidden reasons, age, measured bytes, byte basis and byte composition on one distinct candidate.

| Area | Implementation |
| --- | --- |
| CLI | `--review-cleanup` prints an aligned category summary. `--review-cleanup <category>` prints one category's rows. It rejects unknown codes, `--hint`, `--group-by` and compressed HTML. `--help` lists accepted codes. |
| Categories | The terminal groups verified file-backed rows, index-only rows and review-only large chats. One-shot, possible-orphan and missing-workspace rows are indented only when the live candidate set proves they are strict uncatalogued subsets. `large-review-only` displays as "Large chats (20mb or more)". |
| Totals | Category counts and bytes overlap. The distinct cleanup summary removes repeated physical paths and excludes rows that match only `large-review-only`. Large review-only bytes have a separate total. Reclaimable bytes are never reported. |
| Empty SDK folders | A folder without `events.jsonl` becomes a candidate with recursive regular-file count and bytes. Symlinks aren't followed. A changed or unreadable folder keeps bytes unknown. |
| Parent bytes | A main SDK row now uses the complete event-log length for listing size and `--min-size`. Separate fields report the main remainder and scoped sub-agent record bytes. |
| Workspace bytes | Uncatalogued SDK candidates report recursive folder bytes and file count when the scan was stable. Other candidate types keep this field unknown instead of guessing. |
| Output | Default terminal text is an aligned summary with zero-count categories collapsed. Drill-in uses short local dates, aligned numbers and `?` for unknown size values. ANSI bold and zebra dimming run only for a TTY without `NO_COLOR`. JSON, CSV and `--report-dir` keep the original fields, all rows, raw ISO dates and integer bytes. `--report-dir` writes the existing bundle plus category membership files. |
| Safety | The mode only reads native sources. Existing report-directory guards still reject native-store destinations. No delete path exists. |

Deviation from the phase table: age filters were not added. The approved decision requires age as an output field only. Byte composition is shown in review text, HTML and machine output. A compressed cleanup report was rejected rather than forcing the detailed compression format onto a different HTML report.

## Acceptance 261210

Accepted by the user 261210 and merged into `main`. Phases 4-6 are not built: the chat-editing scan moved to WI-101 and the cleanup script to WI-100. Deletion stays outside this tool.
