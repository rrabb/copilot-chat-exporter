WI-092 arose while defining how to export a discovered Copilot app item.

# WI-092: Copilot app exact-ID export

## At a glance

- Goal: export and verify a discovered Copilot app item by an exact selector.
- Use the existing SDK renderer after a checked app-to-SDK mapping.
- Snapshot the live event log before reading the full content.
- Use app catalog evidence. Don't require a fake `copilotcli:/` entry or isolated VS Code profile.
- Depends on [WI-091](WI-091-copilot-app-session-discovery.md).
- Parent: [WI-089](WI-089-copilot-app-session-discovery.md).
- Next step: approve selector syntax and source receipt fields, then implement.

## Original goal

Let a user copy an app selector from the listing and export that exact chat or agent session.

The selected app identity must map to one SDK event source that passes identity checks. A bare ID remains subject to collision checks across all clients.

## Done when

1. The listing prints `copilot-app:/<itemId>` for an exportable app row.
2. A qualified app selector resolves to one app catalog row.
3. A bare full ID or prefix is checked against VS Code Local, Agent Host, CLI and app candidates.
4. Ambiguous bare selectors list exact alternatives and write no output.
5. The selected frozen event copy has the same SDK session ID as the app row.
6. When both provide identity evidence, `workspace.yaml` and app metadata identify the same session.
7. The existing SDK capture, render and verification paths produce the Markdown and companions.
8. Saved-file verification uses the kept frozen copy. It doesn't substitute a newer live log.
9. Cloud rows and rows with metadata only fail with an availability explanation before creating artifacts.
10. `--sdk-events <path>` creates a direct-file source with `route: direct-path`. It doesn't claim `client: copilot-app` without supported metadata.
11. Raw file input validates the frozen `session.start` ID and accepts caller-chosen SDK IDs, including IDs that aren't UUIDs.
12. Raw file input has no product archive, project or app-item claim unless matching app or Agent Host metadata is supplied through a separate checked route.
13. Catalog and raw-file selectors use the same normalized identity fields once metadata is known.
14. Focused CLI tests cover exact app ID, raw file input, prefix ambiguity, changed mapping, missing events and live-file growth.
15. The original WI-089 selection case can be exported through the normal CLI and verified.

## Current understanding

**Observed here:** the original app chat renders and verifies through the SDK pipeline after a synthetic catalog entry is supplied.

**Confirmed 261207:** the real app row and SDK event source have the same ID. The synthetic index was only a workaround for missing app discovery.

**Inferred from source:** direct `.jsonl` paths currently enter the Local journal branch. The file name and Local schema checks reject SDK `events.jsonl`.

The proposed capture and verification steps are in [the research selector plan](notes/WI-089/copilot-session-storage-research-261207.md#selector-and-export-plan).

## Decisions and tradeoffs

| Decision | Reason |
| --- | --- |
| Use `copilot-app:/<itemId>` | It names the catalog that established identity. |
| Snapshot before full parsing | Live app sessions can grow while the export runs. |
| Reuse the SDK renderer | WI-089 already proved the event format is supported. |
| Reject a changed app-to-SDK mapping during capture | A selector must not silently switch to another session. |
| Keep direct file input separate | A file path proves bytes, not app identity, project or archive state. |

## Decision 261208

The dev approved both selectors for this item:

1. `copilot-app:/<itemId>` for an app catalog row.
2. `--sdk-events <events.jsonl>` for direct SDK event-file recovery.

Raw file input uses a separate direct-file identity. It does not become an app, CLI or Agent Host record solely because the file lives under a Copilot home.

## References

- [Selector and export plan](notes/WI-089/copilot-session-storage-research-261207.md#selector-and-export-plan)
- [WI-089 copied export evidence](WI-089-copilot-app-session-discovery.md#findings-and-outcomes)
- [Current direct-path limit](WI-089-copilot-app-session-discovery.md#current-understanding)
- [WI-091](WI-091-copilot-app-session-discovery.md)
