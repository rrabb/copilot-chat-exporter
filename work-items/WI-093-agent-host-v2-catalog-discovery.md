WI-093 arose while checking which catalog stores the current Agent Host mapping.

# WI-093: Agent Host V2 catalog discovery

## At a glance

- Goal: read current VS Code Agent Host `sessions_v2` and `chats_v2` catalogs.
- Keep older Agent Host databases working through their legacy catalog.
- Use the approved model for source, client, route, item and execution fields.
- Resolve provider identity from the V2 catalog, not only from a `session_chats` projection.
- Depends on [WI-090](WI-090-source-model-and-listing-terms.md) and [WI-095](WI-095-rich-session-metadata-for-listing.md).
- Parent: [WI-089](WI-089-copilot-app-session-discovery.md).
- Next step: capture synthetic V1 and V2 database fixtures, then approve the resolver order.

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

## References

- [Agent Host storage findings](notes/WI-089/copilot-session-storage-research-261207.md#vs-code-agent-host)
- [Approved identity model](notes/WI-089/copilot-session-storage-research-261207.md#approved-identity-model-261208)
- [VS Code V2 catalog design](https://github.com/microsoft/vscode/blob/main/src/vs/platform/agentHost/node/agentHostChatCatalogV2.md)
- [WI-090](WI-090-source-model-and-listing-terms.md)
- [WI-095](WI-095-rich-session-metadata-for-listing.md)
