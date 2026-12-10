# WI-089: Copilot app chat missing from discovery

## At a glance

On 261204, the exporter couldn't select one live GitHub Copilot app chat by its full SDK session ID. Its folder, `workspace.yaml` and the first `events.jsonl` record agreed on the ID. The stable VS Code (`Code`) listing did not include that ID. A workspace folder with a matching prefix belonged to a different chat.

Research on 261207 found the missing mapping in the app's local `data.db`. The app records this chat as a local `general_chat`, with a workspace linked to a worktree. Its app session ID matches the SDK folder and `session.start` ID.

Work tree progress as of 261210: 5 of 6 accepted (WI-090, WI-091, WI-092, WI-093, WI-094). WI-098 (diagnostic report, under WI-076) was also accepted 261210. The missing app chat lists and exports. WI-095 is functionally complete; nice-to-have items remain.

The failure happened **before export**, not while reading tool calls or checking Markdown. The only output was the HTML listing. Start with the [local case file](../temp-tool-output/261204-1255-wi089/case.md) for the exact IDs, Windows paths, commands and error messages. Git ignores that file. The report below also works without it.

**Verified Copilot SDK/CLI session ID:** `40747a57-5939-463e-bd96-2fc126db6337`
| Field | Verified information |
| --- | --- |
| Copilot SDK/CLI session ID | `40747a57-5939-463e-bd96-2fc126db6337`, from the session metadata and its `session.start` record |
| Agent-host session ID | Unknown |
| Parent or child chat IDs | Parent: none. Child chat IDs: unknown |
| Chat title and status | **Meeting video analysis project**, busy when checked |
| Created and last updated | `261129-235053.780` and `261204-114520.441` local time (`-05:00`) |
| Workspace | `C:\Users\reim5052\.copilot\chats\2026-11-29\congenial-dollop-40747a57` is recorded as the workspace, but that path no longer exists<br>Workspace has been moved to: `C:\_DEV\prepositioning-meeting\` |
| Repository, branch, and worktree | Unknown. The chat metadata has no repository details, and its workspace is missing |
| Session-state folder | [Folder](#), present. Its folder UUID matches the session ID in the session-start record |
| Transcript and event log | Transcript path: unknown. The [event log](#) is present |
| Artifact directory | [Transcript images](#). Saved examples: [064f…png](#), [0b22…png](#) |
| Recorded files and references | 62 workspace-file entries, no session references, and no files in this chat’s Library. The recorded entries don’t confirm those workspace files still exist |
| Open chat link | Unknown. The available listing returned an internal session URI, not an `openLink` |
```
Session ID: 40747a57-5939-463e-bd96-2fc126db6337
Session-state folder: C:\Users\reim5052\.copilot\session-state\40747a57-5939-463e-bd96-2fc126db6337
Recorded workspace, now missing: C:\Users\reim5052\.copilot\chats\2026-11-29\congenial-dollop-40747a57
Event log: C:\Users\reim5052\.copilot\session-state\40747a57-5939-463e-bd96-2fc126db6337\events.jsonl

```

**The exporter failed while selecting the chat.** The event header, `workspace.yaml` and app database agree on the target ID. The stable `Code` listing has no matching entry because the exporter only reads VS Code indexes. It doesn't read the app database or scan Copilot SDK session folders.

## Original goal

Find out how the exporter can identify the intended app chat without selecting another chat from the same workspace. The requested archive uses completion order for parallel tool calls.

## Done when

1. ✅ Establish which record, if any, links the app chat to its SDK log. The app `data.db` `sessions` row uses the same ID as the SDK folder and `session.start` record. The matching app workspace is recorded as a worktree.
2. Show that the proposed selection rule identifies the target and rejects the other chat with the matching workspace name.
3. Demonstrate a supported export and saved-file verification, or document why selection must stop and what the user can do. If tested, record whether closing the chat affects selection.

## Work tree

| # | Item | Type | Size | Do after |
| --- | --- | --- | --- | --- |
| 1 | [WI-090 Source model and listing terms](WI-090-source-model-and-listing-terms.md) | [build] | M | - |
| 2 | [WI-095 Rich session metadata for listing](WI-095-rich-session-metadata-for-listing.md) | [build] | M | WI-090 |
| 3 | [WI-091 Copilot app session discovery](WI-091-copilot-app-session-discovery.md) | [build] | M | WI-090, WI-095 |
| 4 | [WI-092 Copilot app exact-ID export](WI-092-copilot-app-exact-id-export.md) | [build] | M | WI-091 |
| 5 | [WI-093 Agent Host V2 catalog discovery](WI-093-agent-host-v2-catalog-discovery.md) | [build] | M | WI-090, WI-095 |
| 6 | [WI-094 Uncatalogued SDK folder discovery](WI-094-uncatalogued-sdk-folder-discovery.md) | [build] | M | WI-090, WI-095 |

## Findings and outcomes

**Observed here:** Node `v24.18.0` ran the source CLI on Windows without an install or build. The open chat's log measured 64,631,673 bytes at inspection. It had a version 1 `session.start` header. The workspace metadata reported `client_name: github/autopilot`. Only the header was checked, not the whole log.

| Attempt | What happened |
| --- | --- |
| Check the app database on 261207 | Exit 0. The target was a local `general_chat` in `data.db`, not archived, with one linked `worktree` workspace. `session-store.db` also had the ID. |
| List without choosing a VS Code root | Exit 1. The CLI found both `Code` and `Code - Insiders` and required `--user-data-root`. |
| List with `--full-ids` and the stable `Code` root | Exit 0. The HTML listed 651 conversations after merging duplicates: 422 rows and 229 hidden by default. The target ID wasn't in the HTML, including the hidden section. No console row matched it. |
| Inspect the apparent prefix match | Its source card had a different provider key, backing session ID and event path. Only the workspace folder name matched. |
| Export by the full SDK ID with the stable root | Exit 1. The CLI reported `No Local chat session matching` and suggested an exact `.jsonl` path. |
| Export by the same ID without the root | Exit 1. The CLI again required a choice between stable and Insiders. This did not test a different SDK source. |
| Retry, try the event filename, or test a copied chat | Permission checks stopped separate attempts before the CLI ran. No export of the raw path took place. A second raw-path probe on 261204 was also stopped. |
| Copied chat, cache inside this worktree (261204) | Exit 1 before reading the chat: `Private capture destinations must be outside native session stores.` This worktree lives under `.copilot\repos`. The cache guard in `src/session/source-cache.ts` rejects any path with a `.copilot` folder. |
| Copied chat, cache under `%TEMP%` (261204) | ✅ Export exit 0 in 5.6 s. Saved-file `--verify` exit 0 in 4.7 s, "passed with warnings". Details below. |

The listing reported 10 distinct source issues, one identity warning and one child-scope warning. The output did not tie these warnings to this chat. The real-root selection produced no Markdown, companions, receipt or verification report.

**Copied-chat export, observed 261204-1310 -5.** The sandbox held a copy of the log (66,474,799 bytes) and `workspace.yaml`. It added a made-up `copilotcli:/<id>` index entry and used `--tool-group-order completion --keep-source`.

| Result | Value |
| --- | --- |
| Turns, tool calls, reasoning items | 53, 645, 377 |
| Archive | 5,704,837 bytes, 72,081 lines, 113 companion files (31.4 MB) |
| Source-text check (source text found in the archive) | 2,926 pieces present, 0 partial, 0 absent. 1,249 ordered pieces, 0 out of order |
| Images | 62 of 62 found, 0 unresolved |
| Left out on purpose | 1,240 permission prompts, 2,430 hook records, 45 usage checkpoints, 62 external-tool duplicates |
| Warnings | 7 unreviewed event types (42 records), 2 changed payload types (445 records), one source record needing review |
| Skipped | Markdown parser check, because `markdown-it` isn't installed in this worktree |
| Usage | 430 per-call receipts, 2,490.32 credits. The last running total says 2,669.92. `session-store.db` wasn't copied |

## Current understanding

**Confirmed 261207:** the app catalog has a usable reference. The `data.db` session ID matches the SDK folder, event header and YAML ID. The stable Code inventory doesn't read `data.db`. It also doesn't scan Copilot's shared `session-state` tree. The current listing therefore omits the app record.

**Inferred from source at `a602b45`:** a direct `.jsonl` path takes the Local journal branch in `resolveSession`. It requires a UUID filename before opening the file. The name `events.jsonl` fails that check. Renaming it wouldn't convert SDK events into the version 3 Local snapshot that the validator expects. The error's path suggestion is therefore misleading for this case.

**Decision:** don't infer an SDK key from a workspace name. The documented copied-chat demo creates its own index entry. It can test rendering given a mapping, but it can't establish which mapping the real app recorded.

**Observed 261204:** the copied-chat route works for this chat. The saved-file verification passes with warnings. The 261207 app database check met item 1 under **Done when**. Item 2 still needs an implemented selection rule. Item 3 is met only for the copied route.

**Research 261207, documented:** Copilot app, Copilot CLI and VS Code Agent Host can share the same SDK event store. They still need different discovery records.

**Observed here:** A folder scan found `github/autopilot`, `github/cli`, `vscode-agent-host`, `vscode` and missing-client records. The app's private `data.db` adds `agent`, `general_chat`, `project` and `cli_session` types, archive fields and workspace links.

**Inferred from source:** the stable Agent Host database uses `chats_v2` as its current authority. The exporter still reads only the legacy `session_chats` projection.

**Recommendation:** split the model into storage kind, client, discovery route, item kind and execution location. Inventory the SDK folder tree and enrich app-owned rows from `data.db`. Show Cloud rows and rows that contain metadata only in the listing, but mark them as not exportable. Export by exact SDK ID after checking identity in a frozen copy. Don't create a synthetic `copilotcli:/` mapping.

**Decision 261208:** the dev approved these fields:

| Group | Fields |
| --- | --- |
| Classification | `storage`, `client`, `route`, `itemKind`, `execution` |
| Identity | `itemId`, `chatId`, `sdkSessionId`, `parentId`, `selector` |

Rename current labels without changing selection behavior first. Create a separate child item for the source model and listing migration. App discovery and direct export follow as separate items.

**Decision 261208:** WI-092 accepts `copilot-app:/<itemId>` for catalog-backed export and `--sdk-events <events.jsonl>` for direct-file recovery. Raw file input keeps `route: direct-path`. It doesn't imply app ownership.

**Decision 261208:** listing and discovery may parse full records when needed to extract search, state, cleanup and usage metadata. WI-095 owns the shared metadata contract. This replaces the earlier preference for bounded header-only listing.

**Side finding:** Copilot app worktrees live under `~/.copilot/repos`. So the `cli-sandbox.mjs` helper fails there unless `CCE_CACHE_DIR` points outside `.copilot`. The dashboard Inbox records this finding.

## References

- [Copilot session storage and discovery research](notes/WI-089/copilot-session-storage-research-261207.md)
- [Local case file: both chat identities, exact commands and outputs](../temp-tool-output/261204-1255-wi089/case.md)
- [SDK discovery and identity rules](../docs/CHAT-SESSION-SCHEMA.md) and [source selection](../work-items/WI-015-discovery-and-selection.md)
- [`resolveSession`: direct paths and missing Local matches](../src/session/locate.ts) and [Local snapshot validation](../src/session/journal-validation.ts)
- [Copied-chat setup and missing-index error](../README.md#cli-sandbox)
- [Local sandbox script and run logs](../temp-tool-output/261204-sdk-sandbox/run.mjs)
