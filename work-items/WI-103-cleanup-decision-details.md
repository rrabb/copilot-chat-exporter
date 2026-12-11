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
