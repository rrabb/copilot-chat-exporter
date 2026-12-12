# WI-105 Cloud chats: list what VS Code and the Copilot app already know

Status: 🔬 Research · Medium · S-M after research. Created 261211.

## Goal

Show every cloud chat that VS Code or the GitHub Copilot app knows about, clearly marked as cloud, using local data only. No GitHub token, no network calls.

## Decided (261211)

- Option A: local data only. No public REST API (needs a token), no undocumented log API.
- Use everything VS Code and the Copilot app store locally about cloud chats.
- Mark cloud rows clearly. Explain limits in an appendix or the listing guide.
- Add a `location` field: `local-folder`, `local-repo`, `worktree`, `repo-only`, `no-workspace`, `cloud-github`, `remote-host`.

## Background

See [source research](notes/WI-105/research.md) and [local findings](notes/WI-105/local-findings.md). Local findings 261212: only 1 cloud task (copied into 9 workspace caches); no local conversation, prompts, model, PR or branch.

- VS Code lists cloud sessions from a per-workspace cache (`agentSessions.model.cache` in `state.vscdb`): type, resource, label, timing, metadata, archived.
- VS Code fetches the conversation from GitHub when you open it (source-based; not checked offline).
- This machine has 9 `cloud-sandbox-task` entries in that cache.
- CLI and Copilot app sessions sync to github.com as view-only copies. The local folder stays the source.

## Research questions (step 1, read-only)

1. What fields does each `cloud-sandbox-task` and `copilot-cloud-agent` cache entry hold (repo, PR, branch, status, prompt, model, dates, archived)?
2. Does VS Code keep any other local trace after opening a cloud chat: workspaceStorage, globalStorage, `chatSessions` files, the `~/.copilot` stores (`session-store.db`, `data.db`, `vscode.session.metadata.cache.json`, `open-sessions-state.json`)?
3. What does the Copilot app store about cloud or synced chats (its catalog and databases)?
4. Can a cloud entry be matched to a local session or a repo folder?
5. Offline test (by the user): does a cloud chat open in VS Code with the network off?

## Build (step 2, after research)

- List cloud entries as rows: title, dates, repo, PR or branch when known, `location: cloud-github`, "conversation on GitHub".
- `--info` for a cloud row shows all known fields. Export says plainly that the conversation isn't stored locally.
- `location` appears in the listing, `--info`, JSON and HTML. Filter by location if cheap.
- Appendix in the listing guide: what we can and can't see for cloud and remote chats.

## Out of scope

Fetching conversations from GitHub. Remote agent hosts beyond marking them.

## Added 261212 (user decisions)

- **`--repo <text>` filter** on the normal listing and `--review-cleanup`. Partial, case-insensitive match on `owner/name` (e.g. `copilot-chat-exporter`).
- **Repo summary** in `--review-cleanup`: a short "By repo" block (chats, known size), top entries only.
- **Main folder hint** for chats whose folder is gone: show a local folder of the same repo, found only among paths the tool already knows (other chats' workspace paths). No disk scanning.
- **Duplicate cache rows:** when the same session appears in several workspace caches (seen: 1 cloud task in 9 caches), show one row with "seen in N workspaces". Check whether Agent Host or Local rows are duplicated the same way, and report counts before and after.
- Build on WI-104 (repo, branch, folder status).

## Implementation and real-data evidence 261212

Implemented in the prototype branch:

- `agentSessions.model.cache`, `agentSessions.state.cache`, `chat.ChatSessionStore.index` and global `sessions.cloudSandbox.inventory...` records are read locally and grouped by task ID.
- VS Code cloud and remote rows show `location`, repository, timing, raw status, archive state, environment and workspace-reference count.
- Copilot app `data.db` cloud rows keep repository, branch, PR, remote-state and recorded usage columns when the installed schema has them.
- `--info` and JSON keep the complete local cloud metadata. Direct export stops with a plain explanation and tells the user to open the conversation from VS Code's Chat Sessions view.
- `--location`, `--repo`, cleanup "By repo" totals and same-repository main-folder hints are implemented.
- Console, JSON and both HTML listings use the shared metadata and grouping path.

Observed here on read-only real data:

- 1 cloud conversation came from 12 local source references. The model cache reported it in 9 workspaces.
- The inventory had 990 source occurrences and 778 conversations after dedupe.
- Agent Host: 792 source occurrences became 595 conversations. Local: 130 became 130. Copilot CLI: 25 became 24.
- The default main-chat selection had 219 rows: 86 `local-repo`, 122 `local-folder`, 7 `worktree`, 3 `no-workspace` and 1 `cloud-github`.
- The current Copilot app catalog had 0 cloud rows. A synthetic fixture proves that future cloud rows are read.
- `--repo copilot-chat-exporter` selected 69 rows on this machine. Cleanup review found 3 matching candidates in one repository group.

Limits confirmed by this run:

- The cloud status number and event type still have no local meaning. The UI labels them as unknown.
- The cloud task has no local conversation body, prompt, model, PR or branch.
- Main-folder hints use only workspace paths already known from listed chats. No disk scan is performed.
- The offline "open cloud chat with network off" check remains for the user.
