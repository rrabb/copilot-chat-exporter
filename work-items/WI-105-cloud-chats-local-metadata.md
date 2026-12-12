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
