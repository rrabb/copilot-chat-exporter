# WI-100: Cleanup script generator

## At a glance

- **Goal:** turn one file-backed cleanup category into a reviewable PowerShell script.
- **Safety:** script generation never deletes or moves chat data.
- **Action model:** the generated script requires `-Apply`. Otherwise, it prints a dry run.
- **Destination:** applied actions move folders under `%USERPROFILE%\.copilot\cce-quarantine\<YYMMDD-HHmm>\`.
- **Archive:** chats with recorded prompts export to Markdown before any move.
- **Restore:** each applied run writes `restore.ps1`. `--restore <quarantine-folder>` can recreate it.
- **Limit:** index-only and `large-review-only` categories can't produce scripts.
- **Main risk:** a cleanup candidate is evidence for review, not proof that content lacks value.
- **Next step:** build the generator and focused fixture tests.

## Original goal

Generate a PowerShell script from `--review-cleanup <category>`.

The tool still reads native stores only. The script performs the user's later move after fresh path, lock and state checks.

## Done when

| # | Outcome |
| --- | --- |
| 1 | `--write-cleanup-script <file.ps1>` requires one review category and writes a PowerShell script |
| 2 | The generator refuses index-only and `large-review-only` categories with a clear message |
| 3 | Every action has one exact path, title, selector, size, category and evidence comment |
| 4 | Path checks refuse traversal and symlink or junction targets |
| 5 | `-Apply` moves folders to dated quarantine. No generated script contains a delete command |
| 6 | The script writes `manifest.json` with original path, size, file count or hash, and selector |
| 7 | Non-empty chats export before move. A failed export skips the move |
| 8 | `inuse.*.lock`, changed size or changed mtime skips the action |
| 9 | Each quarantine run writes `restore.ps1`. The tool also recreates it with `--restore <folder>` |
| 10 | Restore moves items back only when the original path is free |
| 11 | One-shot output names a recorded producer/client and groups the counts. Inferences stay labelled |
| 12 | Focused tests cover safety checks and a fixture apply/restore round trip |
| 13 | `docs/LISTING-GUIDE.md` explains use, dry run, restore and limits |

## CLI

```powershell
# Generate a script. This command only writes the script.
node src\cli.ts --review-cleanup one-shot-run `
  --write-cleanup-script temp-tool-output\cleanup\one-shot.ps1

# Print the action list. The generated script needs -Apply to move anything.
powershell -File temp-tool-output\cleanup\one-shot.ps1

# Apply after review.
powershell -File temp-tool-output\cleanup\one-shot.ps1 -Apply

# Recreate restore.ps1 from a quarantine manifest.
node src\cli.ts --restore "$env:USERPROFILE\.copilot\cce-quarantine\261210-1812"
```

| Decision | Chosen | Why |
| --- | --- | --- |
| Default | Dry run. Require `-Apply` | A generated script can't move data by accident |
| Confirmation switch | `-Apply`, not `-WhatIf` | It maps directly to the tool's side-effect boundary |
| PowerShell preview switch | Support `-WhatIf` as a dry-run alias | Standard PowerShell callers already expect the name |
| Quarantine | One dated folder per run | Every manifest and restore script travels with the moved items |
| Restore | Generate `restore.ps1` in the quarantine | It keeps exact original and quarantined paths together |
| Large chats | Refuse script generation | Export and move are too costly for this prototype |

## Action record

| Field | Source |
| --- | --- |
| Exact source path | Verified cleanup occurrence |
| Relative path | Path below `%USERPROFILE%\.copilot\session-state` |
| Title and selector | Cleanup review candidate |
| Expected bytes and mtime | Fresh review-time filesystem stat |
| Prompt count | Cleanup review candidate |
| Category and evidence | Cleanup review evidence |
| Producer/client | Recorded `workspace.yaml` or event evidence, otherwise `inferred` |

At script run time, every target must still:

- resolve below the expected session store root
- avoid symlink and junction traversal
- match the embedded size and latest mtime
- have no `inuse.*.lock`
- exist as a real folder

## Quarantine and restore

The move destination keeps the original relative path:

```text
cce-quarantine\261210-1812\<session-id>
```

The script writes one `manifest.json` after the moves finish. Each entry records the original path, quarantine path, expected and observed bytes, file count, selector, category and export result.

`restore.ps1` requires `-Apply` too. It moves an entry back only when its exact original path doesn't exist. It creates missing parent folders after all checks pass. It prints conflicts and continues with other entries.

## One-shot source grouping

| Evidence | Label |
| --- | --- |
| `workspace.yaml` identifies a client or producer | recorded |
| Events record a client or command | recorded |
| `cwd` points below this project's `temp-tool-output` or `.copilot\repos` | `inferred: this project's test sandbox` |
| No usable evidence | `unknown` |

Drill-in and generated action comments group counts by producer/client. The tool doesn't infer identity from a title.

## Safety rules

1. The generator writes only the requested script. It never moves or deletes source data.
2. The generated script has no delete commands.
3. The script stops on unexpected errors.
4. A skipped candidate never blocks later independent candidates.
5. A failed export always skips that candidate's move.
6. Restore checks the manifest target and refuses an occupied original path.
7. Existing quarantine paths and manifests aren't overwritten.
8. Real-data development checks only generate scripts and run them without `-Apply`.

## Risks and limits

| Risk | Control |
| --- | --- |
| A candidate gains content after review | Recheck size and mtime before move |
| A session becomes active | Skip `inuse.*.lock` |
| Path evidence points through a link | Resolve each segment and refuse links |
| Quarantine fills the disk during export | Export failure skips the move and reports it |
| A user restores over current data | Restore refuses an occupied destination |
| Large chats consume time and space | Refuse `large-review-only` generation |
| Index-only rows have no backing folder | Refuse index-only category generation |

## Acceptance tests

1. Keep a path inside the expected store root.
2. Refuse `..\` traversal and paths outside the root.
3. Refuse symlink and junction source paths.
4. Refuse index-only and `large-review-only` categories.
5. Skip a fixture folder with `inuse.42.lock`.
6. Skip a fixture whose size changed after generation.
7. Verify generated text has no `Remove-Item`, `Delete`, `rimraf` or equivalent delete command.
8. Run an applied fixture script, then run generated `restore.ps1` and recover the folder.
9. Skip a move when export returns an error.
10. Print a final action summary.

## Decisions 261210

| Question | Decision |
| --- | --- |
| Apply model | Require `-Apply`. Default and `-WhatIf` only print planned work |
| Restore design | Cleanup script writes `restore.ps1`; `--restore` regenerates it from the manifest |
| Large chats | Refuse in this version |
| Source producer | Use recorded evidence only. Label cwd-based test-sandbox names as inferred |
| File identity | Use exact source path, size and latest mtime. Version 1 doesn't require a content hash for every folder |

## Implementation 261210

| Area | Outcome |
| --- | --- |
| CLI | `--review-cleanup <category> --write-cleanup-script <file.ps1>` writes one script. `--restore <quarantine-folder>` writes or recreates `restore.ps1` |
| Safety | Scripts require `-Apply`. `-WhatIf` and the default mode print only. Runtime checks reparse points, containment, locks, recursive bytes, file count and latest mtime |
| Quarantine | Applied runs use one timestamped folder, write `manifest.json` after each move and keep exports beside moved paths |
| Export | A candidate with recorded prompts exports before its move. Export failure skips that move |
| Restore | Restore has the same dry-run default, checks the manifest paths and refuses occupied original paths |
| Source groups | One-shot drill-in and script headers group recorded cwd plus a normalized 40-character first-prompt prefix, count and measured bytes. Producer/client stays secondary |
| Limits | Index-only, `large-review-only`, incomplete, changed and link-containing targets are refused |
| Tests | Focused fixtures cover containment, link refusal, category refusal, locks, changed state, export failure, command absence and apply/restore round trips |

Real 261210 dry runs generated 45 empty-folder actions and 139 one-shot actions. The empty-folder script planned 40 and skipped 5 active-lock folders. The one-shot script planned 139 and skipped 0. No script received `-Apply`.

One-shot producer grouping was 138 `producer copilot-agent; client copilot CLI (recorded)` and 1 `producer copilot-agent (recorded)`.

Review follow-up 261210: source groups now lead with recorded cwd and truncated first-prompt prefixes. The generated script also fails clearly when its recorded checkout tool entry disappears.

The final dry runs planned 139 one-shot moves with 0 skips and 40 empty-folder moves with 5 active-lock skips. No script received `-Apply`.

Top regenerated source groups:

| Recorded cwd and first-prompt prefix | Count | Bytes |
| --- | ---: | ---: |
| `C:\_DEV\copilot-chat-exporter` + `You are an advisory writing reviewer. Re…` | 58 | 14.50mb |
| `C:\_DEV\copilot-chat-exporter` + `CORE WRITING RULES (.github/instructions…` | 45 | 11.73mb |
| `C:\_DEV\copilot-chat-exporter` + `You are a strict writing-style reviewer.…` | 19 | 3.17mb |

## References

- Scratch scripts and dry-run logs: `temp-tool-output\261210-wi100\`
- Implementation: `src\session\cleanup-script.ts`
- Guide: `docs\LISTING-GUIDE.md`
