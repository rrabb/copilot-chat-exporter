# Find, list and export your Copilot chats

This guide is for new users. It shows how to find a chat among hundreds, see what's taking up space, and export one chat to Markdown. The tool reads chats from VS Code (Local and Agent Host), the Copilot CLI and the GitHub Copilot app. It never changes or deletes them.

For every flag and the exact rules, see [Listing and export commands](../README.md#listing-and-export-commands) in the README.

## Quick start

Run these from the repository folder. They need Node.js 22.18 or newer.

1. List your chats, newest first:

   ```powershell
   node src/cli.ts --list --limit 25
   ```

2. Copy the value in the `ID/PREFIX` column for the chat you want.
3. Export it to Markdown:

   ```powershell
   node src/cli.ts <ID/PREFIX> temp-tool-output\my-chat.md
   ```

If the list is empty or misses VS Code chats, point the tool at your VS Code data folder. Use `--user-data-root "$env:APPDATA\Code"`, or set it once per terminal with `$env:CCE_USER_DATA_ROOT = "$env:APPDATA\Code"`. The flag wins over the variable.

## Common tasks

| I want to... | Command |
| --- | --- |
| See my latest 50 chats | `node src/cli.ts --list --limit 50` |
| See chats from the last 2 days | `node src/cli.ts --list --past 2d` |
| See chats between two dates | `node src/cli.ts --list --since 2026-12-01 --until 2026-12-07` |
| Find a chat by words in its title, first or last prompt, or workspace | `node src/cli.ts --list --find "golden test"` |
| See chats for one project | `node src/cli.ts --list --workspace copilot-chat-exporter` |
| Match only an `owner/name` repository field | `node src/cli.ts --list --repo copilot-chat-exporter` |
| See chats stored on GitHub | `node src/cli.ts --list --location cloud-github` |
| See which projects I chat in most | `node src/cli.ts --list --past 30d --group-by workspace` |
| See only Copilot app chats | `node src/cli.ts --list --client copilot-app` |
| Include likely automated SDK one-shot runs | `node src/cli.ts --list --uncatalogued` |
| See chats deleted in VS Code | `node src/cli.ts --list --hint deleted-in-client` |
| See only SDK folders missing from every catalog | `node src/cli.ts --list --uncatalogued only` |
| Find chats with missing recorded workspaces | `node src/cli.ts --list --hint workspace-missing` |
| Find the biggest chats | `node src/cli.ts --list --sort size --limit 10` |
| Find chats over 20 MB | `node src/cli.ts --list --min-size 20MB` |
| Review likely cleanup candidates | `node src/cli.ts --review-cleanup --no-html` |
| Generate a cleanup quarantine script | `node src/cli.ts --review-cleanup one-shot-run --write-cleanup-script temp-tool-output\cleanup.ps1` |
| Recreate a cleanup restore script | `node src/cli.ts --restore "$env:USERPROFILE\.copilot\cce-quarantine\<YYMMDD-HHmm>"` |
| See chats I can't export yet, and why | `node src/cli.ts --list --not-exportable` |
| Look at one chat before exporting | `node src/cli.ts --info <ID/PREFIX> --full` |
| Export an app-only chat | `node src/cli.ts copilot-app:/<itemId> temp-tool-output\app-chat.md` |
| Export one explicit SDK event file | `node src/cli.ts --sdk-events <path-to-events.jsonl> temp-tool-output\sdk-chat.md` |
| Open the HTML report in my browser | add `--open` to any listing command |
| Save every output for one selection in a folder | `node src/cli.ts --list --limit 50 --report-dir temp-tool-output\latest50` |
| Load the list into Excel | `node src/cli.ts --list --format csv > temp-tool-output\chats.csv` |
| Use the list in a script | `node src/cli.ts --list --format json` |

You can combine filters. For example, `--past 7d --client copilot-app --min-size 1MB` keeps only chats that match all three.

## The flags at a glance

| Group | Flags | Notes |
| --- | --- | --- |
| How many | `--limit N` | Keeps the first N after sorting. `--last25` is an older shortcut for `--limit 25`. |
| When | `--past 12h`, `--past 7d`, `--past 2w` | A rolling window back from now. Units are hours, days and weeks. |
| | `--since YYYY-MM-DD`, `--until YYYY-MM-DD` | Whole local calendar days, inclusive. `--since` can't be combined with `--past`. |
| | `--date-field updated\|created` | Which date the date filters check. Default: last activity (`updated`). |
| What | `--client` | `vscode-local`, `vscode-agent-host`, `copilot-cli`, `copilot-app`. Comma-separate to pick several. |
| | `--kind` | `chat`, `agent-session`, `project`, `cli-session`, `sub-agent`. |
| | `--workspace <text>` | Matches part of the folder, repository, project or branch name. Commas mean "any of these". |
| | `--repo <text>` | Matches part of the recorded `owner/name` repository, without case sensitivity. It also works with `--review-cleanup`. |
| | `--location <value>` | Matches `local-folder`, `local-repo`, `worktree`, `repo-only`, `no-workspace`, `cloud-github` or `remote-host`. |
| | `--find <text>` | Searches the title, ID, selector, client, workspace, and first and last prompts. Prompts in the middle aren't searched. |
| Recovery | `--uncatalogued` | Includes hidden uncatalogued SDK folders with 0-2 recorded user prompts. A folder with a recorded VS Code client marker stays visible by default. Add `only` to limit the whole list to uncatalogued folders. |
| | `--show-ignored` | Shows all rows hidden by default, including chats tombstoned in the Agent Host V2 catalog. |
| Cleanup | `--hint <code>` | Repeat the flag or use commas. Codes: `deleted-in-client`, `one-shot-run`, `possible-orphaned-chat`, `workspace-missing`, `forked`, `duplicate-content`. |
| | `--review-cleanup [category]` | Summarizes all cleanup categories, or lists rows for one category code. It includes hidden and uncatalogued rows. It doesn't delete anything. |
| | `--details`, `--brief` | Force card or table rows for one cleanup category. Cards are automatic for up to 10 rows. Tables are automatic above 10. |
| | `--write-cleanup-script <file.ps1>` | Writes a PowerShell script for the named review category. Add repeatable `--only` or `--exclude` with a row number or full selector. |
| | `--restore <quarantine-folder>` | Recreates `restore.ps1` from that run's `manifest.json`. |
| Size | `--min-size`, `--max-size` | Plain bytes or `KB`, `MB`, `GB` (all 1024-based, so `1MB` is 1,048,576 bytes). |
| State | `--exportable`, `--not-exportable` | Whether the tool can export the chat today. |
| | `--archived`, `--active` | Only chats with a recorded archive state. See the limitations. |
| Order | `--sort updated\|created\|size\|turns` | Always newest or largest first. Default: `updated`. |
| Output | `--format text\|json\|csv` | What the terminal prints. |
| | `--group-by workspace` | One summary line per workspace instead of one line per chat. |
| | `--detailed` | Writes the detailed HTML report instead of the regular one. |
| | `--report-dir <folder>` | Writes the terminal text, both HTML reports, JSON, CSV and a manifest into one folder. |
| | `--open` | Opens the regular HTML report when it's written. |
| | `--no-html`, `--html-output <file>` | Skip the HTML file, or choose where it goes. |

## How to read the output

- **The banner** at the top shows the selected count, the count that matched before `--limit`, total size and date range. The range uses `MMDD-HH:MM` local time, for example `1201-09:30`.
- **`ID/PREFIX`** is what you pass to export or `--info`. Copilot app rows also print a copyable `copilot-app:/<itemId>` note. A `-` means no verified local content is available.
- **`?`** means unknown, not zero.
- **Repository details** use `workspace.yaml` first, then the SDK `session.start` context. The fields are repository, repository host, branch, Git root and head commit. JSON keeps each field separate. Checked Local journals didn't record equivalent repository fields, so those values remain unknown unless another checked source records them.
- **Folder status** always keeps the recorded folder path. `exists` means the path resolves. `gone · worktree` means it is missing and has strong worktree evidence. `gone` means it is missing without that evidence. Unknown remains `?`.
- **Location** tells you where the conversation and its workspace metadata point. The terminal, `--info`, JSON and both HTML reports show one location value.
- **Main folder hint** appears when a recorded folder is gone. It uses one existing folder from another listed chat with the same repository. The tool doesn't scan the disk for clones.
- **Sub-agents** are hidden by default. Exporting a parent chat includes its sub-agents. Add `--subagents` to list them as rows.
- **Uncatalogued SDK folders** have the factual label `Uncatalogued SDK folder`. Folders with 3 or more recorded user prompts appear by default. Rows with 0-2 prompts are hidden in the terminal and collapsed in HTML when no recorded client marker starts with `vscode`. This likely-automated label is an inference, not proof. Short folders recorded by a VS Code client stay visible with `possible-orphaned-chat`, which is also only an inference. `--uncatalogued` includes them in terminal, JSON and CSV output.
- **Client markers do not identify a creator.** For SDK chats, `workspace.yaml:client_name` is the last client that opened the chat, not proof of origin. The tool doesn't derive a creating client from it.
- **Cleanup hints** are explicit evidence. `deleted-in-client` records that the Agent Host V2 catalog tombstoned the chat. `one-shot-run` and `possible-orphaned-chat` are inferred. `workspace-missing`, `forked` and `duplicate-content` use recorded paths, counts or exact SHA-256 values. Unknown isn't treated as zero.
- **SDK folder export** uses the row's `sdk-folder:/<sessionId>` selector or its unique short ID. The existing SDK export path validates the copied log again before export.
- **The HTML reports** have search boxes and dropdowns, including Workspace, that work together. Open a row's details for the repository, branch, host, recorded folder, folder status, Git root, head commit and export support. The detailed report adds per-chat evidence, charts and storage details.

## Location values

| Value | Meaning |
| --- | --- |
| `local-folder` | A local folder is recorded, but no repository root is known. |
| `local-repo` | The conversation records a local folder and repository root. |
| `worktree` | The folder is inside a `.worktrees` path or has strong worktree evidence. |
| `repo-only` | A repository is known, but no existing local folder is available. |
| `no-workspace` | Neither a local folder nor repository is known. |
| `cloud-github` | The conversation lives on GitHub. VS Code or the Copilot app stores list metadata only. |
| `remote-host` | The conversation lives on another host. The local cache has list metadata only. |

`sdkEventLogBytes` means the measured `events.jsonl` file size. It is not a recursive SDK folder size.

## Review cleanup candidates

Run `node src/cli.ts --review-cleanup --no-html` for a compact summary in three groups: files on disk, index entries only and review-only large chats. Zero-count categories appear once in `Nothing found:`. Add a category code, for example `--review-cleanup one-shot-run`, to see that category's rows. Invalid codes print the accepted list. `--help` lists every category code.

The `large-review-only` category uses a 20 MiB threshold and appears as `Large chats (20mb or more)`. It sits in the review-only group because size alone isn't a cleanup signal. Other category totals overlap. Use the distinct cleanup total instead of adding them. Bytes are measured source bytes, not disk space that removal would free. Unknown terminal sizes show `?`. A measured zero-byte source shows `0b`. The drill-in table keeps the byte basis beside each size.

Terminal dates use `MMDD` with one header year when all shown rows share a year. Other rows use `YYMMDD`. Terminal sizes use `b`, `kb`, `mb` and `gb` with a 1024 basis. The summary keeps aligned numeric columns. The tool writes no ANSI codes when output is piped or `NO_COLOR` is set. JSON and CSV keep raw integer bytes and ISO dates. `--report-dir` keeps every candidate and every category, even when the terminal command names one category.

The compact row shows last activity, age, prompts, responses, tool calls, sub-agent count, size and a `RECENT`, `EXPORTED` or `RUNNING` marker. `P/R/T/S` means prompts, responses, tool calls and sub-agents. Cards show a `repo` line and the full recorded folder path. The state line combines prior export, current exportability, running state and recency. Table mode puts a short `repo owner/name@branch`, the full folder path and exportability on line 2.

The summary adds **By repo (top 5)** when a cleanup candidate has a repository. It shows chat count and known source size.

`export yes` means the verified source log parsed during this review. A missing workspace folder doesn't block export. `export no` keeps the parse failure reason.

The `possible-orphaned-chat` category remains one selection category for `--only` and `--exclude`. Its review splits rows into two labelled groups. `worktree removed` has a missing folder that is classified as a worktree, or a missing folder with a recorded repository. `possibly orphaned` contains the rest. Worktree-removed cards start with `NOT orphaned · worktree removed` in cyan and keep the original category row numbers.

Age counts from last activity, not creation. `RECENT` means activity in the last 7 days. It is a warning, not proof that a chat must stay. `RUNNING` means the cleanup source contains an `inuse.*.lock`, using the same recursive check as the generated script.

Categories with up to 10 rows use cards. Larger categories use a compact table. Add `--details` to force cards, or `--brief` to force the table. Cards wrap full reasons and keep titles to three lines. The table keeps known values on its second line and puts the full selector last. Unknown and repeated values are omitted there. Add `--details` or open the HTML report when you need the full reason and title.

Interactive terminals use `✓` and `✗` for folder state, plus limited ANSI color. Piped and redirected output uses `ok` and `gone`, with no ANSI codes, including when `NO_COLOR` is set. Cards add `gone · worktree` when the missing path has strong worktree evidence.

The worktree label uses two conservative rules:

1. The missing path is below a folder whose name ends in `.worktrees`.
2. The final branch segment matches the recorded folder or `git_root` basename.

These rules identify recorded worktree-shaped paths. They don't search for another local clone.

The SDK scan accepts only UUID-named immediate children of `session-state`. It skips internal folders such as `.session-operation-locks` and optimistic placeholder folders. The cleanup script refuses a non-UUID SDK target even if a caller creates a review record manually.

`EXPORTED` means a Markdown file below `%USERPROFILE%\.copilot\cce-quarantine\<run>\exports\` records the same Session ID in its `Session ID` metadata. The check reads files only. It does not search exports elsewhere. It proves that a matching export exists, not that the export is complete or current.

Unknown values show `?`, not `0`. JSON uses `null`. A recorded zero is a real zero. SDK parent rows use the complete `events.jsonl` size. Separate `mainBytes` and `subagentBytes` fields explain the composition. Sub-agent records stay inside the parent log.

The command never deletes or modifies chat data. It doesn't follow symlinks. Deletion remains a separate feature.

### Review and remove a chat

Follow this path. The exporter never runs the final cleanup.

1. Review the category:

   ```powershell
   node src\cli.ts --review-cleanup possible-orphaned-chat --no-html
   ```

2. Copy the full selector from the row's detail line, or use its row number. Export that chat first:

   ```powershell
   node src\cli.ts sdk-folder:/<sessionId> temp-tool-output\chat-export.md
   ```

3. Generate a script for only that row:

   ```powershell
   node src\cli.ts --review-cleanup possible-orphaned-chat `
     --write-cleanup-script temp-tool-output\cleanup.ps1 --only 1 --no-html
   ```

   Repeat `--only` to include several rows. Use repeatable `--exclude` with a selector or row number to remove rows from the category selection. The command errors if a selector or row number isn't in that category.

4. Run the generated script without `-Apply`:

   ```powershell
   powershell -File temp-tool-output\cleanup.ps1
   ```

5. Review every action, path, evidence line and exported Markdown file. Add `-Apply` only when you have approved the exact list. The script moves files into quarantine and writes a restore script. It doesn't delete them.

### Generate a quarantine script

First review a category. Then pass the same category and an output file:

```powershell
node src\cli.ts --review-cleanup one-shot-run `
  --write-cleanup-script temp-tool-output\one-shot-cleanup.ps1 --only 1
```

The command writes the script and checks every source path again. It refuses index-only categories and `large-review-only`. Index entries such as `/fix` have no folder to move. Large chats aren't scripted in this version.

Run the script without switches to print a dry run:

```powershell
powershell -File temp-tool-output\one-shot-cleanup.ps1
```

`-WhatIf` also performs the dry run. Add `-Apply` only after reviewing the comments, evidence and exact paths:

```powershell
powershell -File temp-tool-output\one-shot-cleanup.ps1 -Apply
```

The script requires `-Apply`. It never uses a delete command. It moves each approved folder into `%USERPROFILE%\.copilot\cce-quarantine\<YYMMDD-HHmm>\<original-relative-path>`.

Before a move, the script:

- refuses paths outside the expected store root
- refuses symlinks and junctions
- checks the review-time recursive bytes, file count and latest mtime
- skips a folder with `inuse.*.lock`
- exports chats with prompts to Markdown before the move
- skips the move when that export fails

Each applied run writes `manifest.json` and `restore.ps1` in the dated quarantine folder. The manifest records the original path, moved path, byte count, file count, selector and export path.

Run restore without a switch to preview it. Add `-Apply` to move an item back:

```powershell
powershell -File "$env:USERPROFILE\.copilot\cce-quarantine\261210-1812\restore.ps1"
powershell -File "$env:USERPROFILE\.copilot\cce-quarantine\261210-1812\restore.ps1" -Apply
```

Restore refuses to replace an occupied original path. Recreate a missing `restore.ps1` with `--restore <quarantine-folder>`.

For one-shot runs, the post-row `Recorded source groups and client evidence` section groups exact recorded `cwd` values with a 40-character first-prompt prefix. It appears in both card and table mode. Prompt whitespace is normalized. A longer prompt ends with `…`, so the tool doesn't print the full prompt. Counts and measured bytes appear beside each group. The producer and last-opened client appear as secondary detail. A `cwd` match below `temp-tool-output` or `.copilot\repos` is labelled as an inferred test sandbox only for producer grouping. Unknown values stay unknown.

The script keeps the checkout path used to generate it. It stops with a helpful message if that tool entry no longer exists.

Run `--no-cache` to compare a listing without cache reads or writes. Run `--clear-cache` to rebuild it. The cache lives under the configured `CCE_CACHE_DIR` in `listing-cache/` and contains no prompt, response or title text.

## Limitations and caveats

These are known today. Items with a work-item number are tracked for a fix.

### Speed

| Caveat | What it means for you |
| --- | --- |
| ⏳ The first run builds the cache | The first run still reads supported journals and event logs. Later runs reuse the private numbers-only cache. The SDK-folder scan also uses that cache and avoids storing chat text. Changed or truncated files are rechecked. Detailed mode still reads full selected records for turn detail. Filters run after inventory, so they don't limit the first scan. |

### Missing or unknown values

| Caveat | What it means for you |
| --- | --- |
| ⚠️ Unknown values never match a bounded filter | A chat with an unknown date, size or workspace is left out by `--past`, `--since`, `--min-size` or `--workspace`. It sorts last with `--sort`. If you can't find a chat, try without filters. |
| ⚠️ `--archived` and `--active` see few chats | Only the Copilot app records archive state. On one real history, 196 of 210 chats had no recorded state, so they match neither flag. |
| ℹ️ "Last activity" is a best guess | The tool uses the last recorded event or journal entry, then the app catalog, then the VS Code index. The detailed report shows which one it used for each chat. |
| ℹ️ Workspace can be empty | Chats with no recorded folder go in the `(no workspace)` group and match no `--workspace` filter. |
| ℹ️ Other local clones aren't checked | A missing worktree remains `gone · worktree`. The tool doesn't search other folders for the same repository. |

### Counting and sizes

| Caveat | What it means for you |
| --- | --- |
| ⚠️ Sizes aren't disk usage | Listing size counts each source log. It can leave out shared files, editing history and other side data. Cleanup review also names recursive SDK folder bytes when it measured them safely. Don't add category totals to estimate space you could free. |
| ℹ️ Some sizes are partial | If only part of a chat could be measured, its known part is used and the banner counts it as incomplete. |
| ℹ️ `--group-by` runs after `--limit` | `--limit 50 --group-by workspace` summarizes those 50 chats, not your whole history. Leave out `--limit` to group everything. |
| ℹ️ A chat found in several places counts once | It's listed under the app of the copy chosen to represent it, for example Agent Host instead of Copilot app. |
| ℹ️ Chat counts differ between views | The default list counts main chats you can see. Hidden placeholder chats, duplicates and sub-agents are counted separately. Use `--show-ignored` or `--subagents` to include them. |

### Export

| Caveat | What it means for you |
| --- | --- |
| ℹ️ Copilot app export needs a local event log | Exportable app rows use `copilot-app:/<itemId>`. A row still shows `-` when it has only catalog or cloud metadata, with no checked local `events.jsonl`. |
| ⚠️ Older sub-agent IDs may not work | Short IDs shown for sub-agent rows by `--subagents` sometimes don't resolve. Export the parent chat instead. It includes its sub-agents. |
| ℹ️ Terminal and HTML IDs can differ | The terminal shows a shorter ID than the HTML report for the same chat. Both work. |

### Sources the tool may not see yet

| Caveat | What it means for you |
| --- | --- |
| ⚠️ The Copilot app reader expects one database version | If an app update changes its database, app-only chats drop out of the list and the tool prints a warning. Chats with their own event logs still appear. |
| ℹ️ SDK-folder discovery is bounded | The scan checks only immediate child folders under the resolved Copilot home. It doesn't follow symlinks. A row requires a matching `session.start` ID and a matching `workspace.yaml` ID when that file records one. Cleanup review lists folders without `events.jsonl`. The normal listing still reports only the count. |
| ℹ️ Catalogued and uncatalogued are factual states | A folder is uncatalogued when no checked VS Code, Agent Host, CLI or app catalog row supplied that SDK session ID. The local files do not prove that a folder is orphaned or historical. |
| ℹ️ Agent Host V2 authority is per session | For each session, `session_chat_catalogs.authority_version` picks either `chats_v2` or the legacy `session_chats` projection. The exporter doesn't merge the row sets. Private child chats can lack provider data without a warning. |

## Cloud and remote chats: what we can and can't see

The exporter uses local data only. It makes no network request and reads no GitHub token.

| Local source | What the listing can show |
| --- | --- |
| VS Code `agentSessions.model.cache` | Provider, resource, title, timing, numeric status, archive flag and, when present, a legacy resource. |
| VS Code `agentSessions.state.cache` | Read time linked by resource URI. |
| VS Code `chat.ChatSessionStore.index` | Title, timing and UI state. This isn't a transcript. |
| Global `sessions.cloudSandbox.inventory...` | Task, cloud session, environment, repository, event type, archive flag and update time. |
| Copilot app `data.db` | Catalog cloud or remote execution, repository, workspace, branch, PR, remote state and recorded usage columns when present. |

One cloud row can appear in several workspace caches. The exporter groups the same task into one conversation and reports `seen in N workspaces`. It keeps the raw status and event type because local data doesn't define their meanings.

These limits apply:

- The cloud conversation body, prompts and model replies aren't stored in a local journal or transcript.
- A cloud row has no exportable Markdown conversation. `--info` shows local metadata. A direct export explains that the conversation lives on GitHub and tells you to open it from VS Code's **Chat Sessions** view.
- Remote-host conversation bodies stay on the remote machine.
- The unique cache entry on one machine doesn't prove that the cache lists every cloud task.
- A repository match doesn't prove which local worktree created or last opened the task.
- Cloud task, environment and cloud-session IDs don't match a local Copilot session unless an exact stored link says so.
- VS Code and Copilot app storage schemas are private and can change.
- No local field proves that a GitHub sync completed or records its success time.
- `remote_session_mode='export'` is a mode hint, not proof of a successful sync. `remoteSteerable=false` means steering wasn't available. It doesn't mean the session wasn't copied.
- A cloud or remote row may lack PR, branch, model, environment and conversation metadata. Unknown stays unknown.

### Reports and privacy

| Caveat | What it means for you |
| --- | --- |
| 🔒 Reports contain your prompts and local paths | Redaction of credentials is best-effort only. Keep reports, JSON and CSV files private. |
| ℹ️ The HTML has two folder dropdowns | In the detailed report, **Workspace** is the one folder picked for each chat, and **Project** lists every folder a chat was opened from. They usually agree. |
| ℹ️ Banner dates omit the year | `MMDD-HH:MM` is short but can be unclear across a new year. |
| ℹ️ Some flags can't be combined | `--report-dir` can't be used with `--detailed`, `--html-output`, `--no-html` or compression. `--open` needs an HTML file, so it can't be used with `--no-html` alone. |
| ℹ️ Don't add `--` after `pnpm run list` | pnpm passes it on and the tool rejects it. |
