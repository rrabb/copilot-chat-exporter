Part of WI-089, created after separating app catalog discovery from shared SDK history discovery.

# WI-094: Uncatalogued SDK folder discovery

## At a glance

- Goal: list SDK folders that no supported client catalog currently owns.
- This is a history and recovery view, not proof of active client ownership.
- Label the route as `sdk-folder-scan`.
- Label an unmatched folder as `uncatalogued`, not automatically as orphaned or deleted.
- Show a separate inference when local evidence suggests historical or orphaned state.
- Depends on [WI-090](WI-090-source-model-and-listing-terms.md) and [WI-095](WI-095-rich-session-metadata-for-listing.md).
- Parent: [WI-089](WI-089-copilot-app-session-discovery.md).
- Next step: define the bounded client catalog set and the evidence used for history inferences.

## Original goal

Discover valid Copilot SDK histories under the configured Copilot home even when the VS Code, Agent Host or app catalog no longer has a matching row.

This lets the exporter show historical, migrated or potentially orphaned sessions without pretending they are active in one client.

## Done when

1. The scanner reads immediate session folders only under an approved Copilot home.
2. A folder contributes a row only after validating supported SDK identity evidence.
3. The row keeps `route: sdk-folder-scan`.
4. The listing says whether matching records were found in:
   - Copilot app catalog
   - Agent Host catalog
   - CLI or session-store catalog
   - no supported catalog
5. A no-match row has the factual label `uncatalogued SDK folder`.
6. The renderer does not label a no-match row `orphaned` or `historical` as a proven fact.
7. A detail panel may show bounded inferences:
   - possible historical folder
   - possible orphaned folder
   - unknown
8. Every inference names its evidence, such as missing events, stale timestamps, no catalog row or a conflicting client marker.
9. A matching catalog row later joins to the folder by checked ID. Duplicate histories aren't added.
10. Invalid, incomplete or changed files produce diagnostics.
11. A focused fixture covers active catalog match, archived catalog match, no catalog match, stale metadata, conflicting client markers and malformed identity.
12. Valid uncatalogued folders feed the same metadata extractor as catalogued sessions.

## Current understanding

**Observed here:** the shared SDK tree had more folders than the app catalog. Some folders lacked `events.jsonl`. Others lacked a client marker.

**Unknown:** a folder missing from a current catalog could be:

- a historical session
- an orphaned or incomplete folder
- a cloud session with metadata only
- a session owned by an unscanned client
- a valid record from an old catalog version

The local files don't prove which explanation applies.

## Decisions and tradeoffs

| Decision | Reason |
| --- | --- |
| Use `uncatalogued` as the factual state | It says only that no supported catalog match was found. |
| Keep `orphaned` and `historical` as inferences | The current files don't prove deletion or ownership history. |
| Keep this out of WI-091 | App catalog discovery should answer what the app currently lists. |
| Keep the route visible | Users should know whether app metadata or a folder supplied the row. |
| Don't add a history row if a catalog match exists | The same SDK session must not count twice. |

## Proposed implementation

1. Enumerate bounded immediate SDK session folders.
2. Read YAML and the event records needed for inventory metadata.
3. Query supported app, Agent Host and CLI catalog records.
4. Join by checked IDs.
5. Add `uncatalogued` rows for unmatched valid folders.
6. Record evidence for any history inference.
7. In rich or detailed listing mode, parse enough event content to populate shared search and cleanup fields.

## References

- [Observed local SDK inventory](notes/WI-089/copilot-session-storage-research-261207.md#observed-local-sdk-inventory)
- [Discovery limits](notes/WI-089/copilot-session-storage-research-261207.md#can-the-exporter-list-all-app-sessions)
- [Risks and counterarguments](notes/WI-089/copilot-session-storage-research-261207.md#risks-and-counterarguments)
- [WI-090](WI-090-source-model-and-listing-terms.md)
