# Research report: how Copilot clients store, index, list and identify chat sessions

Research date is 2026-12-07. No files were modified and no private session IDs were used.

Labels: **[DOC]** is official documentation, **[SRC]** is read directly from public source, **[ISSUE]** is a user or maintainer report, **[INF]** is my inference, and **[UNK]** is unknown.

## Summary

- **Shared SDK store.** The Copilot CLI, the standalone Copilot app and the VS Code Agent Host all use the same SDK store, `~/.copilot/session-state/<sdkSessionId>/` (events.jsonl plus workspace.yaml). The directory therefore cannot tell you which client made a session.
- **Per-session marker.** The best public discriminator is `workspace.yaml` `client_name`. Values seen: `github/cli`, `vscode-agent-host`, `vscode`, and `github/autopilot` (very likely the Copilot app).
- **VS Code Local.** It is a separate format with its own index. That format is on a retirement path.
- **Existing hook.** Your repo's use of `session.start.data.producer` is a weak discriminator and should be supplemented.

## 1. On-disk storage and formats

**SDK / CLI / app (`~/.copilot/`, overridable with `COPILOT_HOME`)**
- **[DOC]** CLI and app keep the full record in `session-state/<id>/events.jsonl`. They keep a subset in the SQLite `session-store.db` (`/chronicle`).
  - `/chronicle reindex` rebuilds the store from `session-state/`.
  - IDE-started sessions live in IDE-specific locations.
  - Sources: https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/session-data and https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
- **[DOC]** The app is "built on GitHub Copilot CLI": https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app
- **[SRC]** The SDK persistence doc shows `session-state/{sessionId}/{events.jsonl, workspace.yaml, checkpoints/, plan.md, files/}`: `github/copilot-sdk:docs/features/session-persistence.md:597-615`.
- **[ISSUE]** A real app `workspace.yaml` was pasted in https://github.com/github/app/issues/4451. Its keys are:
  - `id, cwd, git_root, repository, host_type, branch, client_name: github/autopilot, name, user_named, summary_count, fork_count, created_at, updated_at`
  - There is no archive flag in the file, so archive state lives elsewhere (see Unknowns).
- **[ISSUE]** `session-store.db` is unreliable as an index.
  - Reported in github/copilot-cli#5053: ACP sessions stopped being indexed in CLI 1.0.89, while `events.jsonl` was still written. The issue is closed.
  - github/app#5021 reports that app ≥1.1.31 stopped writing `session-store.db`. It is an unverified community report and still open.
  - Conclusion: use `session-state/` as the source and treat `session-store.db` as optional.

**VS Code Local** (all **[SRC]**, `microsoft/vscode`, `main` fetched 2026-12-07, `src/vs/workbench/contrib/chat/common/model/chatSessionStore.ts`)
- **Index key.** The index is stored under key `chat.ChatSessionStore.index` (line 40), as `{version:1, entries:{[key]: IChatSessionEntryMetadata}}` (lines 882-885, 608).
- **Index scope.** It is `StorageScope.WORKSPACE`, or `APPLICATION` for empty windows (lines 470-471).
- **Entry fields.** Each entry has `sessionId, title, lastMessageDate, timing, lastResponseState, workingDirectory?, isExternal?` and others (lines 829-868). `isExternal` is described as "loaded from an external provider (eg background/cloud)".
- **Content.** It sits at `workspaceStorage/<id>/chatSessions/<id>.json` (versions before 1.109) or `.jsonl` (append log, 1.109 and later, governed by `chat.useLogSessionStorage`) (lines 785-793). Empty windows use `globalStorage/emptyWindowChatSessions` (line 72).
- **Transfers.** `ChatSessionStore.transferIndex` and `transferredChatSessions` are short-lived (lines 41, 79).
- **Retirement.** **[DOC]** The "Local harness" is deprecated in VS Code 1.146 and removed in Feb 2027. The replacement is built on the Copilot SDK and shares its runtime with the CLI and the app: https://github.blog/changelog/2026-11-16-vs-code-retires-the-local-harness-in-february-2027/

**VS Code Agent Host** (**[SRC]**)
- **Central DB.** The central database is `<appSettingsHome>/globalStorage/agent-host.db` (`agentHostBootstrap.ts:127`).
- **Session registry.** `sessions_v2` is the durable list of which sessions exist: `{sessionUri → {provider, startTime, external, source}}` (`src/vs/platform/agentHost/AGENTS.md:304, 382`).
- **Per-session DBs.** Per-session/per-chat DBs live under `{userDataPath}/agentSessionData` (AGENTS.md:408).
- **Chat catalog.** Schema 14 adds a global `chats_v2` catalog with `owner_session_uri` and `origin_session_uri` (`agentHostChatCatalogV2.md:3, 14`; AGENTS.md:460).
- **Copilot backing.** The Copilot provider's `/session-state` maps to `COPILOT_HOME/session-state/<sdk-session-id>` (AGENTS.md:143).
- **Provider per chat.** `agent-host.db` `metadata` stores `chatAgentProvider:<chat>` (AGENTS.md:504).

## 2. Discovery and index records (visible chat → backing events)

- **VS Code Local.** `state.vscdb` index entry → `chatSessions/<sessionId>.jsonl`. This is verified. **[SRC]**
- **Agent Host.** The route is `sessions_v2` / `chats_v2` in `agent-host.db` → opaque provider backing → SDK session directory.
  - The default chat's backing is stored as `defaultChatProviderData` (AGENTS.md:348).
  - **Risk, likely.** The legacy `session_chats` table is now only a one-way compatibility projection for older builds (agentHostChatCatalogV2.md:3, 9).
    - The projection "excludes the exact physical default".
    - It is not authoritative after activation, and `chats_v2` is the authority.
    - Your repo's `session_chats.provider_data` route may therefore miss default chats on VS Code builds with normalized catalogs.
    - Re-verify against a real schema (version marker: 1.141 and older read the legacy table; 1.142 and later write `chats_v2`) **[INF]**.
- **Orphaned and partial directories.**
  - VS Code treats `events.jsonl`, `workspace.yaml` and `vscode.metadata.json` as "readiness files" (`copilotSessionDiscoveryWatchers.ts:14`).
  - Partial or orphaned scaffold folders are a known occurrence: https://github.com/github/copilot-cli/issues/2836.
  - Tolerate directories without `events.jsonl`.
- **VS Code marker.**
  - **[SRC]** `vscode.metadata.json` is written beside `events.jsonl` with `origin: 'vscode' | 'other' | (absent)`, plus `customTitle, workspaceFolder, modified` (`copilotLegacyMarkerFallback.test.ts:51-62`).
  - Origin-less entries count as VS Code only if they carry VS Code workspace properties (`legacySessionMetadataBackfill.ts:396-409`).
  - So `origin` marks "owned/adoptable by VS Code". It is not a client name.
- **App list.**
  - **[ISSUE]** A user reported that the app's Chats list is populated from `session-state/*/workspace.yaml` by `cwd` and `client_name`: https://github.com/github/app/issues/4156 (closed as stale, not confirmed by maintainers).
  - **[ISSUE]** The app has a setting "Show Copilot CLI Sessions": https://github.com/github/copilot-cli/issues/4082 (comment, 2026-10-14).
  - **[DOC]** CLI sessions appear in the app's My work view: https://github.blog/changelog/2026-06-02-expanded-technical-preview-availability-for-the-github-copilot-app/

## 3. Identity types

| Identity | Evidence | Can it locate content? |
|---|---|---|
| SDK `sessionId` | `session.start.data.sessionId` (`github/copilot-sdk:nodejs/src/generated/session-events.ts:2682`) and the dir name (SDK doc 597). **[SRC]** | Yes, if you know the root (`COPILOT_HOME`). Not guaranteed to be a UUID: the SDK doc recommends caller-chosen IDs such as `user-alice-pr-review-42` (doc ~620-635). |
| VS Code Local `sessionId` | Index entry and `chatSessions/<id>.jsonl`. **[SRC]** | Yes, within one workspace-storage hash directory. |
| VS Code Agent Host session or chat URI | `sessions_v2` / `chats_v2`. **[SRC]** | No. The chat identity is not the SDK ID. Recreating a deleted session keeps the session URI but allocates a fresh default-chat URI with a generation query (catalog doc:65). One session can have several peer chats, and each chat can have its own agent (AGENTS.md:504). |
| App link `ghapp://sessions/<id>` | https://github.com/github/app/issues/5518 says "No session with that ID was found on this device". **[ISSUE]** | Likely the SDK session ID, resolved locally. Unverified. **[INF]** |

Conclusion: a bare UUID can find SDK content, but it cannot tell you which client or visible chat owns it. It also cannot find Agent Host content without the registry or catalog.

## 4. Provider and client names

- **`workspace.yaml` `client_name`**
  - **[SRC]** VS Code's telemetry allow-list is `vscode` (extension host), `vscode-agent-host`, `github/cli`, and `github/autopilot`. Anything else is "unrecognized" (`AGENTS.md:935`).
  - **[SRC]** `AGENT_HOST_COPILOT_CLIENT_NAME = 'vscode-agent-host'` (`copilotManagedSettings.ts`, used at `copilotSessionLauncher.ts:1251,1957`).
- **SDK metadata**
  - **[SRC]** `clientName` is the "Runtime client name that created this session" (example `github/cli`) and `lastClientName` is the client that most recently ran it (`github/copilot-sdk:nodejs/src/types.ts:3674-3684`, `generated/rpc.ts:31808-31830`).
  - **[UNK]** I did not verify that `lastClientName` is persisted in `workspace.yaml`.
- **`github/autopilot` = Copilot app**
  - **[INF]** VS Code treats `github/autopilot` as only a named client.
  - Three independent sources tie it to the app: the app issue #4451 (the pasted `workspace.yaml` has `client_name: github/autopilot` and a `copilot-worktrees` path), plus third-party readers `jhlee0409/omnilogue` (`providers/copilot_cli.rs`: `Some("github/autopilot") => ClientKind::Desktop`) and `codemie-ai/codemie-code` (`COPILOT_DESKTOP_CLIENT_NAME`). All three are consistent.
  - **[UNK]** There is no official GitHub statement of this mapping.
- **`session.start.data.producer`**
  - **[SRC]** It is "Identifier of the software producing the events (e.g., "copilot-agent")", required (`session-events.ts:2638-2640`).
  - **[INF]** Third-party samples show `copilot-agent` and `agency`. It is not documented as a per-client field, so treat it as weak.
  - `copilotVersion` can be `0.0.0` for ACP sessions (github/copilot-cli#5053).

## 5. Security and privacy

- **Content.** `events.jsonl` and `files/` can hold prompts, tool output, file contents, secrets and PII. **[DOC/INF]**
- **Plaintext secrets nearby.** The same `~/.copilot` holds `providers.json` (BYOK keys and bearer tokens in plain text), `mcp-secrets/`, `mcp-oauth-config/` and `config.json`. **[DOC]** Never enumerate or log them. Restrict scans to `session-state/*/{events.jsonl,workspace.yaml,vscode.metadata.json}`.
- **Sync and delete.** Local CLI and app sessions sync to the user's GitHub account by default (`remoteExport`). Deleting an app session also deletes the synced copy, and `/chronicle` can send session data to the model. **[DOC]**
- **Read-only.** Opening files can still trigger watchers: VS Code's own test notes that "Windows reports the scan's own read of a marker as a change" (`copilotChatDiscovery.test.ts`). Use read-only handles and never write `vscode.metadata.json`. **[SRC]**
- **Paths.** `cwd`, `git_root` and `repository` are sensitive metadata. Redact them in reports; VS Code itself scrubs `github/cli` to `github-cli` in telemetry for path-scrubber reasons (AGENTS.md:935).

## 6. Evidence limits and implementation risks

- **Private formats.** None of the layouts is a documented public API except the CLI `session-state` layout. Pin versions, treat unknown schema values as `unknown`, and expect `chats_v2` and the Local harness removal (Feb 2027) to change inputs.
- **Stale or incomplete indexes.** Do not trust `session-store.db` (see section 1). Manual deletion of `session-state/` directories does not update it **[DOC]**.
- **`client_name` semantics.**
  - It records the creator, not who resumed the session.
  - A session created by the CLI and resumed in the app, or the reverse, keeps the creator's value.
  - The app has a setting that mixes CLI sessions into its lists.
  - **Unknown:** values for ACP clients, JetBrains, and third-party SDK users.
- **WSL.** Windows and WSL home directories are separate roots. The CLI-to-app sync issue notes that "the same goes for Windows and WSL sessions" (https://github.com/github/copilot-cli/issues/4082). WSL sessions may be outside the Windows `.copilot`. **[INF/UNK]**
- **Relocated storage.** The app is asking for configurable session storage (https://github.com/github/app/issues/5812, open). Support a root override and do not hardcode `%USERPROFILE%\.copilot`.
- **Unknowns**
  - The app's private metadata store: where archive state, project membership and the Chats-vs-Sessions flag live.
  - Whether an app "Chat" and an app "Session" differ on disk. **[DOC]** They are different concepts: https://docs.github.com/en/copilot/how-tos/github-copilot-app/agent-sessions. Only the `copilot-worktrees` path pattern is a weak hint. **[INF]**
  - The exact `producer` value the app writes.
  - The Electron or Tauri user-data location. The `github/app` repo is issue-tracker only, so there is no app source.

## Provider taxonomy proposal

Use three separate fields. Avoid a single flat "provider" enum, because storage format, client and routing are independent.

1. **`storage`**: `vscode-journal` or `sdk-session-state`.
2. **`client`** (from per-session evidence, never from the directory):
   - `vscode-local`: VS Code journal, or legacy `client_name: vscode`.
   - `vscode-agent-host`: `client_name: vscode-agent-host`, or a registry `provider` association.
   - `copilot-cli`: `github/cli`.
   - `copilot-app`: `github/autopilot`. This mapping is inferred.
   - `sdk-unknown`: missing or other value.
3. **`route`**: `vscode-index`, `agent-host-registry` or `session-state-scan`. Also carry `sdkSessionId`, `vscodeChatUri`, `producer`, `copilotVersion`, `cwd`, and optionally `lastClient`.

**Should the app be a distinct provider/type?** Yes, as a `client` value, with the same `sdk-session-state` reader. The reasons are:
- The app has different documented semantics (Sessions vs Chats vs Projects, archive and delete-with-sync behavior).
- The public tracker shows a stable `client_name` for it.
- The app itself filters sessions by `client_name` per **[ISSUE]** #4156.

The caveats: the `github/autopilot` ⇒ app mapping is inferred, `client_name` records the creator only, and the fallback `sdk-unknown` is mandatory. Add a documented version note to any report that says "app".

## Source index

Docs
- https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/session-data
- https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
- https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app
- https://docs.github.com/en/copilot/how-tos/github-copilot-app/agent-sessions
- https://github.blog/changelog/2026-06-02-expanded-technical-preview-availability-for-the-github-copilot-app/
- https://github.blog/changelog/2026-11-16-vs-code-retires-the-local-harness-in-february-2027/

Source
- `microsoft/vscode`, `main` as of 2026-12-07 (indexed commit `a0a27bd31de88356f7d2987455c630a646d66462`): `src/vs/workbench/contrib/chat/common/model/chatSessionStore.ts`, `src/vs/platform/agentHost/AGENTS.md`, `src/vs/platform/agentHost/node/agentHostChatCatalogV2.md`, `src/vs/platform/agentHost/node/agentHostBootstrap.ts`, `src/vs/platform/agentHost/node/copilot/copilotSessionDiscoveryWatchers.ts`, `src/vs/platform/agentHost/node/copilot/copilotManagedSettings.ts`, `src/vs/platform/agentHost/node/copilot/copilotSessionLauncher.ts`, `extensions/copilot/src/extension/chatSessions/vscode-node/legacySessionMetadataBackfill.ts`, and `src/vs/platform/agentHost/test/node/copilotLegacyMarkerFallback.test.ts`.
- `github/copilot-sdk`, `main` as of 2026-12-07: `nodejs/src/generated/session-events.ts`, `nodejs/src/generated/rpc.ts`, `nodejs/src/types.ts`, and `docs/features/session-persistence.md`.

Issues
- github/app#4451, #4156, #5021, #5518, #5812
- github/copilot-cli#5053, #4082, #2836

Third-party references (supporting only, not primary): `jhlee0409/omnilogue` (`src-tauri/src/providers/copilot_cli.rs`) and `codemie-ai/codemie-code` (`src/agents/plugins/copilot-cli/copilot-cli.constants.ts`).