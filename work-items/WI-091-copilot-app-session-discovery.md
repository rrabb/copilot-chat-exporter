Part of WI-089, found while defining how to list Copilot app sessions.

# WI-091: Copilot app session discovery

## At a glance

- Goal: list sessions and chats owned or displayed in the Copilot app catalog.
- Read app catalog metadata without replacing the SDK event log as content.
- Join app rows, SDK folders and optional session-store enrichment only through checked IDs.
- Keep cloud rows and rows with metadata only visible when the app catalog records them. Mark them as not exportable.
- Depends on [WI-090](WI-090-source-model-and-listing-terms.md) and [WI-095](WI-095-rich-session-metadata-for-listing.md).
- Parent: [WI-089](WI-089-copilot-app-session-discovery.md).
- Next step: approve supported app schema fields and scan roots, then implement.

## Original goal

Discover Copilot app chats, agent sessions, projects and app-visible CLI sessions by reading the app's local catalog.

List app catalog rows and join them to checked local SDK folders.

Folder-only SDK discovery belongs to [WI-094](WI-094-uncatalogued-sdk-folder-discovery.md). It isn't part of this item.

## Done when

1. The inventory can read the approved schema from Copilot app `data.db` in read-only mode.
2. A supported root comes from the default Copilot home or a user-set override.
3. App rows populate:
   - `client: copilot-app` or the creating client recorded by evidence
   - `route: app-catalog`
   - normalized `itemKind`
   - `itemId`
   - `sdkSessionId`
   - `execution`
4. App `session_type` values map to reviewed item kinds:
   - `general_chat` -> `chat`
   - `agent` -> `agent-session`
   - `project` -> `project`
   - `cli_session` -> `cli-session`
5. Workspace, project, branch, archive and title metadata enrich the row without becoming transcript content.
6. An app row with matching `events.jsonl` is verified as locally exportable.
7. A cloud row or row without local events stays visible with a clear availability reason.
8. A CLI-created session shown by the app keeps `client: copilot-cli`. Its app relationship is separately recorded.
9. An SDK folder joins a catalog row only after checked ID agreement.
10. Unknown app schema versions or columns produce a diagnostic. They don't become guessed exportable sources.
11. Each row reports `route: app-catalog`, plus the matching SDK folder when one exists.
12. The listing keeps `createdByClient` and `lastUsedByClient` separately when both are recorded.
13. The app row feeds the shared metadata extractor in [WI-095](WI-095-rich-session-metadata-for-listing.md) when event content is available.
14. A focused synthetic fixture covers app chat, app agent session, project, CLI session, cloud session, resumed-client evidence and missing event content.

## Current understanding

**Observed here:** app `data.db` contains `sessions`, `projects`, `workspaces`, archive fields and item types.

**Observed here:** the original WI-089 chat is a local `general_chat`. Its app session ID matches the SDK folder, `session.start` and `workspace.yaml`.

**Observed here:** the shared SDK tree has many more records than the current app catalog. Rows found only in folders have unknown or unresolved identity unless supported metadata establishes a client.

**Documented:** app and CLI sessions can store complete local records under `~/.copilot/session-state/`.

**Unknown:** the app database isn't a documented public API. Supported versions and migration rules need fixtures.

The evidence and limits are in [the discovery research](notes/WI-089/copilot-session-storage-research-261207.md#can-the-exporter-list-all-app-sessions).

## Decisions and tradeoffs

| Decision | Reason |
| --- | --- |
| Use `data.db` for product metadata | It records app item kind, archive state and workspace links. |
| Use `events.jsonl` for transcript content | `data.db` doesn't hold the complete SDK event history. |
| Use `session-store.db` only as enrichment | It can miss sessions and doesn't prove app ownership. |
| Keep catalog rows with metadata only | Removing them would hide real cloud or stale app items without explanation. |
| Don't infer cloud state from a missing file alone | Missing local content can have several causes. |
| Don't scan unrelated home directories | It would cross intended privacy and scope boundaries. |
| Pin supported app schema versions | The database is private and can change without a compatibility promise. |
| Fail each unsupported row or table with a diagnostic | One unsupported item shouldn't hide unrelated readable sessions. |

## Proposed implementation

1. Add a read-only Copilot home resolver.
2. Copy or read app metadata with a stable snapshot policy.
3. Validate the approved app schema.
4. Parse `sessions`, `projects`, `workspaces` and needed link tables.
5. Capture a schema fixture and field map for each supported version.
6. Join matching SDK folder evidence by checked ID.
7. Send each verified local event source to the shared metadata extractor.
8. Attach availability and schema diagnostics.
9. Add listing and selector tests without requiring export.

## References

- [App storage research](notes/WI-089/copilot-session-storage-research-261207.md#github-copilot-app)
- [Observed SDK inventory](notes/WI-089/copilot-session-storage-research-261207.md#observed-local-sdk-inventory)
- [Discovery limits](notes/WI-089/copilot-session-storage-research-261207.md#can-the-exporter-list-all-app-sessions)
- [Risks and counterarguments](notes/WI-089/copilot-session-storage-research-261207.md#risks-and-counterarguments)
- [WI-090](WI-090-source-model-and-listing-terms.md)
- [WI-095](WI-095-rich-session-metadata-for-listing.md)
