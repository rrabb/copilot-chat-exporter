# Copilot session storage and discovery research

Research date: 261207. Scope: local VS Code, VS Code Agent Host, Copilot CLI and the GitHub Copilot app.

## Decision summary

**The GitHub Copilot app should be a distinct client, not a distinct file parser.**

The app, Copilot CLI and VS Code Agent Host can all use the Copilot SDK event log:

```text
<COPILOT_HOME>/session-state/<sdk-session-id>/
  events.jsonl
  workspace.yaml
  other optional session files
```

The clients need different discovery records:

| Client | Current discovery record | Content source |
| --- | --- | --- |
| VS Code Local | `state.vscdb` and a Local journal | `chatSessions/<id>.jsonl` |
| VS Code Agent Host | `agent-host.db` session and chat catalogs | SDK `events.jsonl` |
| Copilot CLI | SDK session folder and optional session store | SDK `events.jsonl` |
| GitHub Copilot app | App `data.db`, SDK session folder and `workspace.yaml` | SDK `events.jsonl` when local content exists |

The current exporter uses one flat provider field for two different ideas:

- where the conversation is stored
- which client created or owns it

That model can't describe the app clearly. It also can't describe sessions resumed by another client.

## Approved identity model, 261208

Keep separate fields.

| Field | Purpose | Example values |
| --- | --- | --- |
| `storage` | Reader and parser | `vscode-journal`, `sdk-events`, `remote-only` |
| `client` | Product that created or owns the item | `vscode`, `copilot-cli`, `copilot-app`, `unknown` |
| `route` | Record used to find it | `vscode-index`, `agent-host-catalog`, `app-catalog`, `sdk-folder-scan`, `direct-path` |
| `itemKind` | Product object the user sees | `chat`, `agent-session`, `cli-session`, `project`, `sub-agent` |
| `execution` | Where work runs | `local`, `remote-host`, `cloud`, `unknown` |
| `itemId` | ID in the owning product's catalog | App session ID or VS Code catalog ID |
| `sdkSessionId` | SDK backing ID | ID from `session.start` and the SDK folder |
| `chatId` | Client-level chat identity | Agent Host chat URI |
| `parentId` | Parent conversation | Parent session or chat ID |
| `selector` | Exact copy-ready CLI selector | Qualified key with a stable route prefix |

The main listing should show a readable `TYPE` built from `client` and `itemKind`. Both HTML listings should also show `storage`, `client`, `route`, `itemKind` and `execution`. The terminal listing may stay compact, but it must explain the labels and show the selector.

Don't use `SDK` as the visible conversation type. The SDK provides shared runtime and storage rules. It doesn't tell the user which client owns the chat.

Don't use `Local` for all sessions that run on this computer. A VS Code Local journal and a local app session use different storage and discovery rules.

Approved user-facing labels:

| Source item | Label |
| --- | --- |
| VS Code Local journal | `VS Code chat` |
| VS Code Agent Host chat | `VS Code Agent Host chat` |
| Copilot CLI SDK session | `Copilot CLI session` |
| Any item created by the Copilot app | `Copilot app` with its `itemKind` |

For Copilot app rows, keep the app's native item type available. Normalize `general_chat` to `chat`, `agent` to `agent-session`, `project` to `project` and `cli_session` to `cli-session`.

## Evidence labels

- **Documented:** stated in official GitHub docs or the Copilot SDK source.
- **Inferred from source:** read from public or local source without a public compatibility promise.
- **Observed here:** measured on this machine on 261207.
- **Unknown:** no reliable source was found.

The SDK and app formats are private runtime formats unless official docs say otherwise. Unknown fields must stay unknown.

## How the clients store sessions

### VS Code Local

**Inferred from source:** VS Code keeps an index at the `chat.ChatSessionStore.index` key in `state.vscdb`.

The index entry names a Local chat. The content lives under a workspace or global storage folder:

```text
User/workspaceStorage/<workspace-hash>/chatSessions/<session-id>.jsonl
User/globalStorage/emptyWindowChatSessions/<session-id>.jsonl
```

The current exporter supports this route.

Source: [VS Code `chatSessionStore.ts`](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/chat/common/model/chatSessionStore.ts).

### VS Code Agent Host

**Documented:** GitHub describes session data and its local stores.

**Inferred from source:** VS Code's Agent Host uses a central catalog. It resolves each chat to provider data and an SDK session.

Current VS Code source treats `chats_v2` as the normalized authority. It keeps `sessions_v2` and the older `session_chats` projection for compatibility.

The important route is:

```text
agent-host.db
  sessions_v2
  chats_v2
    chat URI + provider data
      -> SDK session ID
         -> ~/.copilot/session-state/<id>/events.jsonl
```

**Observed here:** the stable Code database was schema version 22.

| Table | Rows |
| --- | ---: |
| `sessions_v2` | 126 |
| `chats_v2` | 408 |
| `session_chats` | 16 |

The exporter resolves only `session_chats`. It therefore misses records on this machine.

Source: [VS Code `agentHostChatCatalogV2.md`](https://github.com/microsoft/vscode/blob/main/src/vs/platform/agentHost/node/agentHostChatCatalogV2.md).

### Copilot CLI

**Documented:** Copilot CLI stores the complete local record under `~/.copilot/session-state/`.

The session store is a local SQLite index for history queries and `/chronicle`. The event log holds the conversation content.

Sources:

- [About GitHub Copilot session data](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/session-data)
- [Copilot CLI configuration directory](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference)

### GitHub Copilot app

**Documented:** the app is built on Copilot CLI. Local app and CLI sessions use the same `session-state` directory.

The app also has product data the shared SDK folder doesn't contain:

- agent sessions
- general chats
- projects
- archive state
- project and workspace links
- local, remote-host or cloud execution

Sources:

- [GitHub Copilot app](https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app)
- [Working with agent sessions](https://docs.github.com/en/copilot/how-tos/github-copilot-app/agent-sessions)

**Observed here:** `~/.copilot/data.db` had current app records with these item types:

| `session_type` | Count |
| --- | ---: |
| `agent` | 2 |
| `general_chat` | 2 |
| `project` | 1 |
| `cli_session` | 9 |

All 14 rows had a matching `events.jsonl` folder. Five rows were created by `github/autopilot`. Nine were `github/cli` sessions visible through the app.

The original WI-089 target was one of the five app-created rows. Its app `sessions.id` matched the SDK folder and `session.start` ID. The app classified it as `general_chat`, ran it locally and linked it to one `worktree` workspace. The row wasn't archived. `session-store.db` also contained the same ID.

That check completes WI-089's first requirement. The mapping exists in `data.db`. The current exporter doesn't read it.

This proves two different ideas of "app session":

1. A session created by the app, marked `github/autopilot`.
2. A CLI-created session that the app knows about and lists.

The UI should keep both facts.

## Client and creator markers

**Inferred from public source and observed here:** `workspace.yaml` can carry:

- `client_name`
- `last_client_name`
- `name`
- `cwd`
- `git_root`
- `repository`
- `branch`
- `host_type`
- timestamps

Treat `client_name` as the creator when present. Treat `last_client_name` as fallback evidence about the last client, not the sole identity.

A session can resume in another client. Show both client values instead of relabeling the whole SDK session.

The public Copilot SDK persistence guide describes session IDs as caller-chosen values. Don't require a UUID for every SDK folder.

Source: [Copilot SDK session persistence](https://github.com/github/copilot-sdk/blob/main/docs/features/session-persistence.md).

## Observed local SDK inventory

These counts are one machine snapshot. They are not storage guarantees.

| Effective client | SDK folders | Folders with `events.jsonl` |
| --- | ---: | ---: |
| Copilot CLI or last used by CLI | 143 | 140 |
| VS Code Agent Host | 94 | 93 |
| GitHub Copilot app | 39 | 5 |
| VS Code | 2 | 2 |
| Missing creator and last-client metadata | 10 | 4 |
| **Total** | **288** | **244** |

Other measured facts:

- 282 folders had `workspace.yaml`.
- 244 folders had a version 1 `session.start` header.
- 218 sessions existed in `session-store.db`.
- Four folders had a `vscode.metadata.json`.
- No `events.N.jsonl` rotated journals were present.

The key result is the app count. Only 5 of 39 app-marked folders had local event content. The other 34 had metadata but no local event content in this snapshot.

The exporter must list them as unresolved or as records without local event content. It must not count them as exportable chats.

Likely causes include cloud execution, removed local history, stale app metadata or incomplete creation. The local files don't prove which cause applies to each row.

## What each local database can and can't prove

### `session-store.db`

It contains:

- session summary and repository fields
- turn text
- usage
- checkpoints
- files and references

It had 218 session rows, while 244 event logs existed. It can add details, but it can't find every session.

### Copilot app `data.db`

It contains:

- app sessions and item types
- projects and workspaces
- archive fields
- local, remote-host and cloud execution fields
- parent, alias and side-chat links

It had 14 current session rows here. It doesn't contain all 244 SDK histories.

Use it to enrich rows the app manages. Don't let it hide orphaned, deleted or CLI-only SDK histories.

### Agent Host `agent-host.db`

It maps VS Code Agent Host session and chat identities to provider backings.

Use `sessions_v2`, `chats_v2` and the catalog authority marker. Keep legacy tables for older VS Code versions, but don't treat their projection as the only source.

## Can the exporter list all app sessions?

Yes, but "all" needs a boundary.

### Recommended local definition

List the union of:

1. sessions in the app `data.db`
2. SDK folders whose creator or last client is `github/autopilot`
3. SDK folders without enough metadata, marked `unknown`

Keep them separate from CLI and Agent Host rows. Merge duplicate references only when an identity check proves the same SDK session.

Use a source route such as:

```text
copilot-home default:
  ~/.copilot

optional additional roots:
  user-supplied --copilot-home
  WSL home
```

Don't scan unrelated home directories automatically.

### Cloud sessions

**Documented:** the app can run a session in a GitHub-hosted cloud sandbox. It can also steer that session from another client.

A cloud row may appear in app metadata without a complete local event log. The exporter can't export its transcript from local files.

List the row as `cloud / content unavailable locally`. A separate feature can add authenticated remote retrieval later. Don't pretend the YAML folder is the cloud transcript.

### Archived sessions and chats

The app database has archive fields. The SDK folder alone has no reliable archive flag in the observed sample.

Use app metadata for archive state. If a folder has no app row, report archive state as unknown.

## Selector and export plan

The listing should emit one exact selector per exportable row.

Proposed qualified routes:

| Source | Selector |
| --- | --- |
| Copilot CLI SDK session | `copilotcli:/<id>` |
| VS Code Agent Host | `agent-host-copilotcli:/<session-id>#<chat>` |
| Copilot app item | `copilot-app:/<id>` |
| Unknown direct SDK folder | `sdk:/<id>` |
| File path fallback | `--sdk-events <events.jsonl>` |

Keep the existing short-ID behavior only when the ID is unique across all source kinds. If the same prefix matches a Local journal and an SDK session, refuse and print the qualified choices.

For an SDK session export:

1. Locate metadata without reading the full event log.
2. Snapshot the fixed event bytes and optional usage rows.
3. Validate the frozen log's `session.start` ID and version.
4. Check `workspace.yaml` and app or Agent Host identity records.
5. Parse and render from the frozen copy.
6. Write the source receipt used by saved-file verification.

Do not rebuild a fake `copilotcli:/` index entry. That hides the discovery problem and makes the selector claim an identity the app didn't record.

## Approved work items

The dev created these child items on 261208:

| Phase | Goal | Size | Risk |
| --- | --- | --- | --- |
| 1. Taxonomy | Add separate source, client, item, discovery and execution fields | M | Refactor many listing types |
| 2. App catalog | Read app `sessions`, `workspaces` and project links from `data.db` | M | Private schema and fields that may contain private data |
| 3. Direct export | Select an app or SDK ID, snapshot it, export and verify with the existing SDK renderer | M | Must keep collision and receipt rules |
| 4. Agent Host catalog update | Read `sessions_v2` and `chats_v2`, while keeping legacy compatibility | M | Identity mapping is easy to get wrong |
| 5. SDK folder discovery | List uncatalogued SDK folders with factual and inferred state kept separate | M | Needs privacy, progress and performance review for large logs |
| 6. Cloud and remote content | Research authenticated retrieval for local metadata rows without a transcript | L | Different security and API model |
| 7. Rich metadata | Parse Local and SDK records for search, state, usage and cleanup fields | M | More private content is read, so extraction and redaction need review |

Recommended first implementation: taxonomy, rich metadata, then app catalog discovery. Direct export then uses the exact verified identity. Agent Host V2 and uncatalogued folder discovery follow when their source readers are ready.

Created items:

1. [WI-090 Source model and listing terms](../WI-090-source-model-and-listing-terms.md)
2. [WI-095 Rich session metadata for listing](../WI-095-rich-session-metadata-for-listing.md)
3. [WI-091 Copilot app session discovery](../WI-091-copilot-app-session-discovery.md)
4. [WI-092 Copilot app exact-ID export](../WI-092-copilot-app-exact-id-export.md)
5. [WI-093 Agent Host V2 catalog discovery](../WI-093-agent-host-v2-catalog-discovery.md)
6. [WI-094 Uncatalogued SDK folder discovery](../WI-094-uncatalogued-sdk-folder-discovery.md)

## Risks and counterarguments

### Scanning `session-state` is not enough

A folder scan finds local SDK histories, but it doesn't establish:

- whether the app still lists the session
- archive state
- whether it was a chat, project or agent session
- parent, side-chat and project links
- cloud transcript availability

Use app enrichment when available and keep all absent values unknown.

### `data.db` isn't the source of truth for transcript content

The app database had 14 current rows, while `session-state` had 244 event logs. It isn't a replacement for the event store.

Use `data.db` as product metadata, not transcript content.

### Full log parsing during listing can be too expensive

The known app log is tens of megabytes. Listing every SDK log can become slow and noisy.

**Decision 261208:** the dev's goal is to find, compare and clean up sessions. Parsing complete records is allowed when it supplies meaningful metadata. WI-095 defines the shared fields, redaction and evidence rules. Timing should be visible, but a fixed parse limit isn't a product requirement.

### Private schema changes can break discovery

VS Code already changed Agent Host authority from legacy tables to `chats_v2`. The app database has no public compatibility guarantee.

Pin accepted schemas, keep unknown rows visible and report unsupported versions. Don't silently drop new clients or types.

### Linked journals can change the export scope

The public SDK persistence guide supports linked `events.N.jsonl` rotation. This machine had no rotated journals, but the exporter currently reads one event file.

An SDK export that keeps nearly all event data may need a separate requirement for linked journals later. Selection and basic direct export can proceed first.

## Current gaps in this repository

The exporter currently:

- uses one `SessionProvider` union in `src/session/sources.ts`
- builds inventory from VS Code workspace and global storage in `src/session/inventory.ts`
- classifies SDK sources from index-key prefixes
- resolves Agent Host provider data through legacy `session_chats`
- sends all `.jsonl` paths to the Local journal reader
- snapshots an SDK source only after a provider mapping exists

The shared renderer is already usable. The main build work is identity discovery, not Markdown rendering.

## Primary and supporting sources

Primary:

- [GitHub Copilot session data](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/session-data)
- [GitHub Copilot app overview](https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app)
- [GitHub Copilot app agent sessions](https://docs.github.com/en/copilot/how-tos/github-copilot-app/agent-sessions)
- [Copilot SDK session persistence](https://github.com/github/copilot-sdk/blob/main/docs/features/session-persistence.md)
- [VS Code Agent Host catalog design](https://github.com/microsoft/vscode/blob/main/src/vs/platform/agentHost/node/agentHostChatCatalogV2.md)
- [VS Code Local chat session store](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/chat/common/model/chatSessionStore.ts)

Supporting issue reports:

- [github/app#4451](https://github.com/github/app/issues/4451)
- [github/app#4156](https://github.com/github/app/issues/4156)
- [github/app#5021](https://github.com/github/app/issues/5021)
- [github/copilot-cli#5053](https://github.com/github/copilot-cli/issues/5053)

Issue reports don't establish a supported format. They only add compatibility evidence.
