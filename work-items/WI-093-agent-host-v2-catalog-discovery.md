WI-093 arose while checking which catalog stores the current Agent Host mapping.

# WI-093: Agent Host V2 catalog discovery

## At a glance

- Goal: read current VS Code Agent Host `sessions_v2` and `chats_v2` catalogs.
- Keep older Agent Host databases working through their legacy catalog.
- Use the approved model for source, client, route, item and execution fields.
- Resolve provider identity from the V2 catalog, not only from a `session_chats` projection.
- Depends on [WI-090](WI-090-source-model-and-listing-terms.md) and [WI-095](WI-095-rich-session-metadata-for-listing.md).
- Parent: [WI-089](WI-089-copilot-app-session-discovery.md).
- Decided 261210: build a slim version. See [Scope decision 261210](#scope-decision-261210).

## Original goal

Resolve Agent Host sessions and chats from the catalog that the installed VS Code version treats as authoritative.

## Done when

1. The reader checks the Agent Host schema and catalog authority marker.
2. Normalized sessions use `sessions_v2` and `chats_v2`.
3. Legacy sessions keep the supported `session_chats` path.
4. The exact default chat and peer chat identities remain distinct.
5. Resolve opaque provider data to one SDK session ID, then apply the existing identity checks.
6. Tombstoned, archived, private and moved chats follow the source's documented visibility rules.
7. Missing or malformed V2 rows produce a source diagnostic. The reader doesn't silently fall back to a stale projection when V2 is authoritative.
8. Existing Agent Host selectors and exports keep working.
9. Listing fields show `client: vscode`, `route: agent-host-catalog` and the correct item kind and execution value.
10. Synthetic fixtures cover V1-only, V2 authority, mixed migration, missing projection and corrupt provider data.
11. A real stable VS Code inventory matches the V2 catalog counts within the documented limits.
12. Agent Host rows feed the same shared metadata extractor used for app, CLI and Local sessions.

## Current understanding

**Observed here:** stable VS Code's Agent Host database was schema version 22. It had 408 `chats_v2` rows and 16 `session_chats` rows.

**Inferred from public VS Code source:** `chats_v2` is the normalized authority for migrated catalogs. `session_chats` remains a compatibility projection for older builds.

**Inferred from this repository:** the current exporter reads only the legacy table for provider data. That can omit current default chats and mappings.

The migration evidence is in [the Agent Host storage research](notes/WI-089/copilot-session-storage-research-261207.md#vs-code-agent-host).

## Decisions and tradeoffs

| Decision | Reason |
| --- | --- |
| Read authority per catalog version | One global table-order rule can select stale data. |
| Keep legacy support | Older stable or Insiders installs may not have V2 tables. |
| Don't merge V1 and V2 rows without checking authority | The V2 source can contain exact default and private chats that a legacy projection excludes. |
| Keep selector compatibility | Existing copied commands should continue to work when identity is unchanged. |
| Read enough metadata for user search | Catalog authority fixes identity. Event metadata supplies prompts, models, tools, files and usage. |

## Proposed implementation

1. Add a catalog schema reader.
2. Read the authority marker and session rows.
3. Resolve V2 default, public peer and child rows.
4. Keep the current V1 resolver behind a versioned branch.
5. Verify provider data and SDK header identity.
6. Add migration fixtures and real-corpus checks.
7. Update HTML source cards to name the catalog version and authority.

## Scope decision 261210

**Decision:** build a slim, read-only V2 reader. Don't reproduce VS Code's full V2 catalog logic.

### Why

Measured on stable VS Code (`%APPDATA%\Code\User\globalStorage\agent-host.db`, read-only):

| Fact | Value |
| --- | --- |
| Database `user_version` | 22 |
| Sessions with `session_chat_catalogs.authority_version = 2` (V2 is the authority) | 139 of 139 |
| Rows in `chats_v2` | 450: 155 live public, 217 live private (child chats with `parent_chat`), 78 tombstoned |
| Rows in legacy `session_chats` | 16 |
| SDK session IDs found in live `chats_v2.provider_data` | 118 (102 aren't in `session_chats`) |
| Of those 118, already listed through the VS Code chat index | 97 (plus 3 through the app catalog) |
| Not listed | 18, and none has a local `events.jsonl`, so none can be exported |
| Chats tombstoned in V2 that the listing still shows as live | **2** |

So the listing finds almost every exportable Agent Host chat today. The practical gaps are deleted chats shown as live, titles and SDK mappings that only V2 holds, and no warning when V2 data is missing.

### Complexity we're skipping

VS Code's [V2 catalog design](https://github.com/microsoft/vscode/blob/main/src/vs/platform/agentHost/node/agentHostChatCatalogV2.md) is much more than a table swap:

- Authority is per session. `session_chat_catalogs.authority_version` 1 means the legacy table is the authority, and 2 means V2 is. Readers must never merge the two row sets.
- After activation, `session_chats` becomes a one-way projection for older builds (1.141 and earlier). It lists only live visible peers. It excludes the default chat and private child chats.
- Older builds can still edit the projection. VS Code imports those edits back with three-way merges for titles, drafts, archive and read state, tracked by `projected_revision` and `legacy_mirrored_revision`.
- Chats can move between sessions (`chats_v2.origin_session_uri`). Older builds route renames to the old address. VS Code neutralizes them on import.
- Titles live in several places: V2 metadata, `customChatTitle:<chat>` keys in the session database, and `customTitle` in the peer's own database. Publication runs in pending and published steps.
- Private child chats have no order slot. Tombstoning a peer also tombstones its private closure.

Reproducing this would be large and fragile, and it tracks a design that is still changing. The exporter is read-only, so it doesn't need the write-side import and projection rules.

### Slim scope

1. Read `chats_v2` read-only, and only for sessions whose header has `authority_version = 2`. Otherwise keep the legacy `session_chats` path.
2. Mark tombstoned V2 chats with a `deleted-in-client` hint and hide them by default, like one-shot runs. Show them with a flag.
3. Use V2 `provider_data.sdkSessionId` for SDK mapping, and the V2 title, where the legacy table has none. Apply the existing SDK identity checks.
4. Add a diagnostic when V2 is the authority but a chat's provider data is missing or malformed.
5. Keep existing Agent Host selectors and exports working.

### Recorded limits

- Moved chats, older-build edit imports, drafts and the multi-store title publication are not modelled. Titles may differ from what VS Code shows in rare cases.
- Private child chats keep using the existing event-log child-scope logic.
- The 18 V2 chats without a local event log stay unlisted.
## References

- [Agent Host storage findings](notes/WI-089/copilot-session-storage-research-261207.md#vs-code-agent-host)
- [Approved identity model](notes/WI-089/copilot-session-storage-research-261207.md#approved-identity-model-261208)
- [VS Code V2 catalog design](https://github.com/microsoft/vscode/blob/main/src/vs/platform/agentHost/node/agentHostChatCatalogV2.md)
- [WI-090](WI-090-source-model-and-listing-terms.md)
- [WI-095](WI-095-rich-session-metadata-for-listing.md)

## Implementation 261210

Built the approved slim reader in prototype mode.

- Each session now checks `session_chat_catalogs.authority_version`. Authority 2 uses `chats_v2`. All other supported cases keep `session_chats`.
- V2 mappings use `provider_data.sdkSessionId` and a `chats_v2.provider_data` evidence locator. Capture-time checks re-read that locator.
- V2 `metadata.data.summary` supplies a title only when the indexed occurrence has no title.
- Tombstoned V2 chats get the recorded `deleted-in-client` cleanup hint and are hidden by default. `--show-ignored` restores all hidden rows. `--hint deleted-in-client` selects only matching cleanup rows.
- Live public V2 chats with missing or malformed `provider_data` produce diagnostics. Private child rows with `parent_chat` don't produce that warning.
- The storage guide names V2 authority and the legacy fallback. The listing cache version did not change because catalog fields are re-read and aren't stored in cached SDK summaries.

### Validation and real-data results

Focused tests cover V1-only, V2 authority over stale legacy rows, tombstones, provider-data diagnostics, mixed authority, deleted-hint selection and V2 capture-time identity checks.

On stable VS Code at 261210, the main-branch listing selected 215 conversations. The implementation selected 214. There is one tombstoned chat still represented in the current VS Code indexes, not the two recorded earlier in the scope decision. The listing prints `1 chat deleted in VS Code is hidden. Add --show-ignored to show it.` Both runs found 1,058 source occurrences across 870 conversations, with 188 duplicates merged.

The real run added no occurrence rows, no title changes and no SDK backing changes. It reported 35 missing `provider_data` values and 0 malformed values across live public V2 chats. Those 35 diagnostics increased listing source warnings from 10 to 45. This is measurable noise to reconsider if future catalog rows commonly represent metadata-only chats.

A real Agent Host export completed with exit 0. Command: `node src/cli.ts 1a34dfae temp-tool-output\261210-wi093\agent-host-export-small.md --user-data-root "$env:APPDATA\Code"`. It exported 1 turn, 0 tool calls, 3 reasoning thoughts and 1 resource. The Markdown is 93,871 bytes. The run warned about one unsupported `session.usage_record` payload variant.

Three warm `--no-html` listing runs measured:

| Source | Run 1 | Run 2 | Run 3 |
| --- | ---: | ---: | ---: |
| Main `7887295` | 2,618 ms | 2,289 ms | 2,283 ms |
| WI-093 | 2,064 ms | 2,083 ms | 2,079 ms |

### Decisions, limits and deferred ideas

- Kept `--show-ignored` as the broad reveal flag instead of adding `--show-deleted`. The new hint provides a narrow path.
- Kept moved chats, old-build edit imports, drafts and title publication outside this slim implementation.
- Private V2 rows remain part of existing event-log child-scope handling. They don't become independent catalog discoveries.
- The 35 missing-provider diagnostics are a risk. A later item could summarize them by catalog session instead of retaining one warning per public chat.
