# WI-105 local findings

| Source | Fields available | Count |
| --- | --- | --- |
| Workspace `agentSessions.model.cache` | Provider, resource, title, description, status, archive flag, timing | 9 raw rows. 1 deduped task. |
| Workspace `agentSessions.state.cache` | Resource and read time | 2 rows linked to the task. 0 rows with `providerType`. |
| Workspace `chat.ChatSessionStore.index` | Title, session ID, timing, external flag, input-state metadata | 3 rows linked to the task. |
| Global `sessions.cloudSandbox.inventory...` | Task, cloud session, environment, repo, event type, archive flag, update time | 1 row. |
| Copilot app `data.db` | Session, repo, workspace, branch, PR, remote, usage and cloud fields | 14 sessions. 0 cloud rows. 5 export-mode rows. |
| `~/.copilot` session stores and metadata caches | Local session IDs, paths, clients, events and export-mode hints | 0 matches for any cloud ID. |
| VS Code extension stores | GitHub extension caches, session-store database and PR user caches | 0 matches for any cloud ID. |
| Copilot desktop app package folders | App, schemas and browser host | 0 chat catalog files. |

## Method

- **Verified:** Read-only SQLite access used `mode=ro`.
- **Verified:** The scan covered 109 `state.vscdb` files. It covered 23,106 regular files under VS Code workspace/global storage and `~/.copilot`.
- **Verified:** Four files over 100 MB were checked by streaming search.
- **Verified:** The scan kept chat text out of this report. IDs are shortened to eight characters.
- **Verified:** No network request was used.

## 1. VS Code cloud session caches

### Result

**Verified:** One unique cloud task exists. Its task ID starts `2b5da310`.

**Verified:** Nine `agentSessions.model.cache` rows point to that same resource. All duplicate the same task. The per-workspace copies are not nine different tasks.

**Verified:** No `copilot-cloud-agent`, `cloud-automation-run`, `cloud-sandbox`, or `remote-*` `providerType` appeared.

The legacy URI uses a remote-cloudsandbox scheme, but the provider still identifies as `cloud-sandbox-task`.

### `agentSessions.model.cache`

| Field | Value type and presence | Observation |
| --- | --- | --- |
| `providerType` | Non-empty string, 9/9 | `cloud-sandbox-task` in all rows. |
| `providerLabel` | Non-empty string, 9/9 | Same 5-character label in all rows. |
| `resource` | URI string, 9/9 | `cloud-sandbox-task:/<uuid>`. |
| `legacyResource` | URI string, 4/9 | `remote-cloudsandbox__<environment-uuid>-copilot:/<session-uuid>`. |
| `label` | Non-empty string, 9/9 | Same 20-character title. |
| `description` | String, 9/9 | Seven rows contain the same 27-character repo name. Two are empty. |
| `icon` | Non-empty string, 9/9 | Same 5-character icon identifier. |
| `status` | Integer, 9/9 | All use numeric value `1`. Its meaning is not decoded locally. |
| `statusKnown` | Boolean, 9/9 | `true` in all rows. |
| `archived` | Boolean, 9/9 | `false` in all rows. |
| `timing.created` | 13-digit integer, 9/9 | Same value in all rows. Looks like epoch milliseconds. |
| `timing.lastRequestStarted` | 13-digit integer, 9/9 | Same value in all rows. Looks like epoch milliseconds. |
| `timing.lastRequestEnded` | 13-digit integer, 9/9 | Same value in all rows. Looks like epoch milliseconds. |

Two record structures exist:

- Five rows have no `legacyResource`.
- Four rows have `legacyResource`.

**Verified:** These model rows contain no `metadata` object and no repo, PR, branch, model, prompt, job, or URL fields.

**Inferred:** `description` is the repo in seven rows. The global inventory's `repoName` equals that description.

### `agentSessions.state.cache`

**Verified:** Two state rows refer to the task resource:

| Field | Value type | Count |
| --- | --- | --- |
| `resource` | `cloud-sandbox-task:/<uuid>` | 2 |
| `read` | 13-digit integer | 2 |

These records don't carry `providerType`. They can be linked only by resource URI.

### Workspace occurrences

**Verified:** The nine model rows occur in six identified workspaces and three workspace directories without `workspace.json`.

| Trace | Workspace | Current local state |
| --- | --- | --- |
| Model | `wi-093-agent-host-v2` | Folder no longer exists. |
| Model | `wi-094-095-cleanup` | Folder no longer exists. |
| Model | `wi-098-diagnostic-report` | Folder no longer exists. |
| Model | `wi-099-cleanup-review` | Folder exists, but isn't currently recognized as a Git worktree. |
| Model, state, index | `small-fixes-261210` | Folder no longer exists. |
| Model, index | `wi-102-isolate-copilot-home` | Folder exists. Git remote matches the cloud repo. |
| Model | Three numeric workspace directories without `workspace.json` | Folder identity is unknown. |
| State, index | Main `copilot-chat-exporter` folder | Folder exists. Git remote matches the cloud repo. |

That is ten distinct workspace-storage directories across all three trace types.

## 2. Other local traces for the cloud IDs

### ID map

| ID prefix | Role | Verified local traces |
| --- | --- | --- |
| `2b5da310` | Task ID and model resource ID | Model `resource` in 9 rows. State `resource` in 2. Chat index resource and `sessionId` in 3. Global inventory key and `sessions[].taskId` in 1. |
| `425c538c` | Cloud environment ID | Model `legacyResource` in 4 rows. Global `sessions[].environmentId` in 1. One editor-override URI cache entry. |
| `5c2adc93` | Cloud session ID | Model `legacyResource` in 4 rows. Global `sessions[].sessionId` in 1. |

**Verified:** The cloud task's index `sessionId` is `2b5da310...`. The global inventory's `sessionId` is `5c2adc93...`. These are different IDs and must not be merged.

### Global inventory record

**Verified:** Global `state.vscdb` contains one key named `sessions.cloudSandbox.inventory...` and one inventory version.

The value has:

| Field | Type or format |
| --- | --- |
| `version` | Integer `1`. |
| `sessions` | Array with one object. |
| `environmentId` | UUID, prefix `425c538c`. |
| `sessionId` | UUID, prefix `5c2adc93`. |
| `taskId` | UUID, prefix `2b5da310`. |
| `name` | 20-character string. Equals the model `label`. |
| `repoName` | 27-character `owner/name` string. Equals `rrabb/copilot-chat-exporter`. |
| `eventType` | 15-character string. Meaning isn't defined locally. |
| `hasRepository` | Boolean `true`. |
| `isArchived` | Boolean `false`. |
| `updatedAt` | ISO timestamp-like string with 30 characters. |

**Verified:** The key also contains an opaque GitHub scope and numeric identifier. No field identifies that number as a repository ID.

### Chat index fields

**Verified:** Three workspaces have a `chat.ChatSessionStore.index` entry for the cloud resource.

Common fields:

- `title`
- `sessionId`
- `timing` with `created`, `lastRequestStarted`, and `lastRequestEnded`
- `isEmpty`
- `isExternal`
- `lastMessageDate`
- `lastResponseState`
- `hasPendingEdits`
- `initialLocation`

Two entries also contain:

- `permissionLevel`
- `inputState`

`inputState` includes `attachments`, `contrib`, `inputText`, `mode`, `permissionLevel`, and `selections`.

This is UI and draft metadata, not a local transcript. No cloud journal or transcript matched any cloud ID.

### Stores with no ID match

**Verified:** No exact cloud ID appeared in:

- `~/.copilot/data.db`
- `~/.copilot/session-store.db`
- `~/.copilot/vscode.session.metadata.cache.json`
- `~/.copilot/open-sessions-state.json`
- `~/.copilot/sidebar-sessions-state`
- `~/.copilot/session-state/`
- VS Code `globalStorage/github.copilot-chat/`
- VS Code `globalStorage/github.vscode-pull-request-github/`
- Other workspace journals, transcripts, debug logs, or databases

The four files over 100 MB were checked by streaming search. None contained the cloud IDs.

The global `__$__targetStorageMarker` record repeats the global inventory key. The editor override cache contains the environment ID in one URI-like value. These are storage-support traces, not extra sessions.

## 3. Copilot desktop app

### Windows folders

**Verified:** The desktop executable is at `%LOCALAPPDATA%\Programs\GitHub Copilot\github.exe`.

**Verified:** Related package and browser-host folders exist:

- `%LOCALAPPDATA%\copilot\`
- `%LOCALAPPDATA%\GitHub\Copilot Browser\`
- `%LOCALAPPDATA%\github-copilot-git-...`
- `%LOCALAPPDATA%\github-copilot-sdk\`

The browser folder contains install manifests and a native host. The package folders contain binaries, plugins, and schemas.

No chat catalog database was found in `%APPDATA%` or `%LOCALAPPDATA%` under a `GitHub Copilot`, `github-copilot`, or `autopilot` data folder.

**Verified:** The app uses `%USERPROFILE%\.copilot\data.db` for its session catalog. `app-catalog.ts` reads that same database.

### `data.db` catalog

**Verified:** The database has schema version `229`.

| Table | Rows | Relevant fields |
| --- | --- | --- |
| `sessions` | 14 | `id`, title, type, model, timing, archive, fork, execution, cloud flag, remote mode/state, usage |
| `projects` | 3 | Name, repo path, GitHub owner/repo/ID, default branch, branch and sandbox settings |
| `workspaces` | 10 | Project, workspace type, branch, source path, session ID, host, source PR and created PR fields |
| `workspace_session_aliases` | 1 | Session ID, workspace ID, created time |
| `workspace_side_chats` | 0 | Session ID, workspace ID, created time |

Cloud and PR fields on this machine:

- All 14 sessions have `execution_location='local'`.
- All 14 have `is_cloud_worker=0`.
- No cloud or remote-host catalog row exists.
- Five sessions have `remote_session_mode='export'`.
- No workspace has a populated source PR or created PR repo, number, or URL.
- All 10 workspaces have a branch. Nine have a source path.
- One project has GitHub owner, repo, repository ID, and remote default branch fields.

The cloud task from VS Code is not in `data.db`.

### Existing repository readers

**Verified:** `inventory.ts:25,73-114,209-216` opens `state.vscdb` read-only and reads only `chat.ChatSessionStore.index`.

It doesn't read:

- `agentSessions.model.cache`
- `agentSessions.state.cache`
- `sessions.cloudSandbox.inventory...`

An index key containing `:/` becomes provider `external` through `inventory.ts:46-51`. It remains index-only because no verified backing exists.

**Verified:** `app-catalog.ts:14-20,64-71,120-142` validates schema `229` and reads `data.db` read-only.

Its query uses only a subset of the database:

- Sessions: ID, title, type, created/updated/archive times, execution, cloud worker, fork
- Workspaces: ID, project, type, name, branch, source path, session, archive
- Projects: name and main repo path

The reader ignores currently available fields for:

- model
- GitHub owner/repo/ID
- PR details
- `remote_session_mode`
- remote availability and create state

It treats `execution_location='cloud'` or `is_cloud_worker=1` as a cloud row. If local SDK events are absent, it marks that row `remote-only`.

## 4. Matches and sync evidence

| Match target | Answer for the unique cloud task |
| --- | --- |
| GitHub repo | **Yes, verified.** `rrabb/copilot-chat-exporter`. |
| Local repo | **Yes, verified.** The main folder and `wi-102-isolate-copilot-home` resolve to that Git remote. |
| Specific local checkout | **Partial.** The global task metadata has no path. Workspace cache occurrences provide candidate folders. |
| Local session UUID | **No.** No cloud ID occurs in `~/.copilot/session-state` or the VS Code journal/transcript stores. |
| PR | **No.** No PR number, URL, ID, or title is stored for this task. |
| Branch | **No.** No branch is stored with this cloud task. |
| Model | **No.** No model field is stored with this cloud task. |
| Local conversation | **No.** Only list, UI, and inventory metadata exist locally. |

### Can local sessions show `synced to github.com`?

**Verified:** The app catalog has a `remote_session_mode` field. Five of 14 rows use the string `export`.

**Inferred:** Those five rows request or use an export mode. That is the best persisted hint of a GitHub-hosted view-only copy.

**Verified:** The installed Copilot package schema distinguishes:

- `remoteExport`: a host export preference
- `syncSession`: the synchronization preference set by the caller
- `remoteExporting`: telemetry-only export state
- `remoteSteerable`: remote steering capability

**Verified:** Active `session-state` events contain `data.remoteSteerable=false` 275 times across 118 of 120 event files.

That flag says a local session isn't remotely steerable. It doesn't say the session wasn't exported to GitHub.

**Verified:** Active `workspace.yaml` files contain no `remoteExport`, `remoteSteerable`, `syncSession`, or equivalent key.

**Conclusion:** No verified local field confirms a successful GitHub sync. `remote_session_mode='export'` is useful. It is a preference or mode, not a confirmed-sync record.

## Proposed cloud row model

| Field | Source |
| --- | --- |
| `kind` | Fixed `cloud` or `cloud-github`. |
| `location` | Fixed `cloud-github`. |
| `providerType` | `agentSessions.model.cache`. |
| `taskId` | Model resource UUID or global inventory `taskId`. |
| `cloudSessionId` | Global inventory `sessionId`, distinct from task ID. |
| `environmentId` | Global inventory `environmentId` or legacy resource. |
| `title` | Prefer model `label`, then index title, then global `name`. |
| `repository` | Global `repoName`. Fall back to non-empty model `description` with inferred confidence. |
| `localFolderCandidates` | Existing workspace folders from `workspace.json`, deduped by path. |
| `archived` | Model `archived` and global `isArchived`. |
| `status` | Keep raw numeric `status`, `statusKnown`, and opaque `eventType`. |
| `createdAt` | Model timing. |
| `lastRequestStartedAt` | Model/index timing. |
| `lastRequestEndedAt` | Model/index timing. |
| `updatedAt` | Global inventory. |
| `readAt` | State cache. |
| `resource` | Canonical model resource URI. |
| `legacyResource` | Keep when present. |
| `localSessionId` | `null` for this task unless an exact ID match is later found. |
| `pullRequest` | `null` for this task. |
| `branch` | `null` for this task. |
| `model` | `null` for this task. |
| `conversationAvailableLocally` | `false`. |
| `syncState` | `unknown`, not inferred from `remote_session_mode` alone. |
| `sources` | Keep each workspace cache path and global inventory key for evidence. |

## Limitations for the user-facing appendix

- VS Code and app storage are private formats. They can change without notice.
- Cache rows are per workspace and can be stale. Dedupe by provider and canonical resource, not by display text.
- The unique cloud task in this scan doesn't prove the local cache is complete.
- `status=1` and `eventType` have no local mapping. The exporter should show raw values, not invent labels.
- The cache contains no PR, branch, model, prompt, or full conversation.
- The cloud conversation isn't stored in a local journal or transcript.
- A repository match doesn't prove which local worktree produced or last opened the cloud task.
- The cloud environment/session IDs don't match a local Copilot session UUID.
- A `cloud-sandbox-task` URI can have a legacy `remote-*` URI. The provider type should win for classification.
- A local app session with `remote_session_mode='export'` might be published as a view-only GitHub copy.
- `remoteSteerable=false` means steering is unavailable. It doesn't mean the session wasn't synced.
- No local field proves that a GitHub sync completed or reports a successful sync time.

## Evidence

- VS Code databases: `%APPDATA%\Code\User\workspaceStorage\*\state.vscdb` and `%APPDATA%\Code\User\globalStorage\state.vscdb`.
- Copilot app catalog: `%USERPROFILE%\.copilot\data.db`.
- Copilot session metadata: `%USERPROFILE%\.copilot\session-state`, `open-sessions-state.json`, `vscode.session.metadata.cache.json`, and `sidebar-sessions-state`.
- Existing readers: `src\session\inventory.ts:25,46-51,73-114,209-216,398` and `src\session\app-catalog.ts:14-20,64-71,120-142,173,308-327`.
- Installed schema: `%LOCALAPPDATA%\copilot\pkg\win32-x64\1.0.125\schemas\api.schema.json` and `session-events.schema.json`.
