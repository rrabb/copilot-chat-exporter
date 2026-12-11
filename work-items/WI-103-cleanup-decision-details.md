# WI-103 Cleanup decision details

Status: 📋 Backlog · Medium · build · S-M. Created 261211.

## Goal

When you review a cleanup category, each row should hold enough facts for you to decide "keep, export, or remove" without opening the chat.

## Found 261211

`--review-cleanup possible-orphaned-chat` on real data:

- **Bug 1: column headers don't line up with the data.** The separator row and the header use different widths from the data rows.
- **Bug 2: a title with a line break splits its row in two** (for example "Question 1:" then a new line).
- One flagged row was a chat from 261210 with 10 prompts. It looked like a deletion candidate, but it was real work whose worktree had been removed. The row didn't make that obvious.

## Scope

Fix both bugs. Replace line breaks and tabs in every cell with a single space, and size columns from the data.

Add these facts to each row (terminal, `--format json` and HTML):

| Fact | Why it helps the decision |
| --- | --- |
| Last activity date and age | A chat created long ago may still be in use. The age should count from last activity, not creation. |
| Responses and tool calls | Tells a working session apart from a quick question. |
| Sub-agent count | Explains why a chat with few prompts is large. |
| Workspace path, and whether it still exists | Shows which project the chat belonged to. |
| Full flag reason | The current reason text is cut off. |
| Already exported? | Whether an export with this chat's ID exists in the cleanup export folder. Safe to remove once you have one. |
| Running now? | Mirrors the cleanup script's `inuse.*.lock` check, so you see it before the script refuses. |
| Wider title, or first prompt | Titles are cut to about 20 characters. Show more in the terminal and the full text in HTML and JSON. |

## Added 261211 (accepted)

- **`--only <selector>` and `--exclude <selector>` for `--write-cleanup-script`** (repeatable). Today you must hand-edit the script to keep one chat.
- **Copy-friendly full selectors.** Category lists shorten selectors, so they can't be pasted into an export command. Show the full selector (or a numbered row plus `--only <row>`), and full IDs in JSON and HTML.
- **A "Next step" line under each category list** with the exact commands: export one, write the script, dry run.

## Suggested extras (decide at kickoff)

| Idea | Value | Cost |
| --- | --- | --- |
| A "recent" warning on rows active in the last 7 days | Prevents the 261210 mistake | Low |
| Files-edited count | A chat that edited files may hold useful history | Low if the parser already counts them |
| Model name | Context only | Low |
| `--sort size\|age\|prompts` for category lists | Biggest savings first | Low |
| `--review-cleanup <code> --show <selector>`: a one-chat summary (first and last prompt, counts) | Decide without a full export | Medium |
| Mark row confidence (strong/weak signal) | Tells the user which rows deserve a look | Medium; needs rules |

## Out of scope

- Deleting anything. The cleanup script (WI-100) stays the only route.
- Index-only categories: they have no file to measure.

## Done when

- Real-data category lists line up in a normal terminal and with `NO_COLOR`.
- No row wraps because of title content.
- The new facts appear in the terminal, JSON and HTML, with `?` for unknown values.
- Targeted tests cover a title with a line break, an unknown last-activity value and a running chat.
- [LISTING-GUIDE.md](../docs/LISTING-GUIDE.md) shows the new columns and the review workflow.

## Implementation notes 261211

- Cleanup category tables now calculate widths from headers and row values. They collapse newlines, tabs and repeated spaces in every displayed cell.
- Category rows show last activity, activity age, counts, a wider title, a recent marker, and copyable full selectors.
- Detail lines show creation time, full title, response and tool counts, shared sub-agent scopes, files edited, model, workspace existence, full reason, export state and lock state.
- JSON and HTML include the same facts. Unknown values use `null` in JSON and `?` in terminal and HTML.
- "Already exported" requires an export Markdown file below `cce-quarantine\<run>\exports\` with the same Session ID metadata. The scan doesn't search other export folders.
- `--only` and `--exclude` accept row numbers or full selectors. They can repeat. Script generation rejects a value that isn't in the named category.
- The cheap extras `files-edited count` and `model name` were added.
- Deferred: `--sort age|prompts`, `--show`, and confidence labels. Existing cleanup sorting still supports `updated`, `created`, `size` and prompt-backed `turns`.

### Real-data evidence 261211

Runs used `$env:CCE_USER_DATA_ROOT="$env:APPDATA\Code"` and `--no-html`, except the HTML probe, which used an explicit temporary `--html-output`.

| Check | Observed result |
| --- | --- |
| `possible-orphaned-chat` | 3 rows. Columns aligned. Recent work showed 10 prompts, 23 responses, 26 tool calls, 0 known sub-agents, a missing worktree and no export. |
| `deleted-in-client` | 1 row. The full qualified selector, 27 prompts, 456 responses, 831 tool calls and 19 shared sub-agent scopes appeared. |
| `empty-sdk-folder` | 44 rows. Missing facts stayed `?`. One active row showed `RUNNING` from `inuse.*.lock`. |
| `one-shot-run` | 1 row. The row showed the full selector, workspace existence, an existing quarantine export, 17 responses, 32 tool calls and 1 sub-agent. |
| JSON and HTML | Both showed created and last-activity dates, counts, workspace state, full selectors, full reasons, export state and running state. |
| `--only 1` script | The generated PowerShell file contained one action. A run without `-Apply` reported `Dry run only: 1 planned, 0 skipped.` |

No real UUID was added to this topic or another tracked file.

### Terminal layout redesign 261211

- Cleanup category drill-ins now use cards for up to 10 rows and a table for larger lists.
- `--details` forces cards. `--brief` forces the table.
- Cards keep full reasons and selectors. Titles stop after three wrapped lines.
- Tables keep selectors last on a fully dim second line.
- Alternate-row dimming was removed. Piped and `NO_COLOR` output keeps the same layout without ANSI codes.

### Safety review 261211

- SDK folder discovery now accepts only UUID-named immediate `session-state` children. It ignores dot-folders and non-session names such as optimistic placeholders.
- Cleanup script generation repeats the UUID-name check before measuring an SDK folder.
- Table detail lines omit unknown and repeated facts, and always keep the selector last.
- Empty categories skip the export example when the selected row has no prompts.
- Card continuation lines now share one title start column, and counts use singular or plural words.
