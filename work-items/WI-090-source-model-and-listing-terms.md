Part of WI-089, found while defining how to identify Copilot app sessions without guessing.

# WI-090: Source model and listing terms

## At a glance

- Goal: replace the flat provider model with separate source, client, route, item and execution fields.
- Keep current discovery, selection and export behavior unchanged.
- Update terminal, basic HTML and detailed HTML terminology.
- Make all five classification fields available in listing reports.
- Keep current IDs usable while adding separate identity fields.
- Give listing rows a common metadata record with evidence and confidence.
- Parent: [WI-089](WI-089-copilot-app-session-discovery.md).
- Review the [regular listing](../temp-tool-output/261208-1318-wi090/regular-after.html) and [detailed listing](../temp-tool-output/261208-1318-wi090/detailed-after.html). Both use invented chats.

## Original goal

Give every listed conversation one source model. It says how the exporter stores, owns, finds, classifies and runs the item.

Keep identity separate from classification.

## Done when

1. `SessionOccurrence` and its source types keep the approved fields:
   - classification: `storage`, `client`, `route`, `itemKind`, `execution`
   - identity: `itemId`, `chatId`, `sdkSessionId`, `parentId`, `selector`
   - client history: `createdByClient`, `lastUsedByClient`
2. Existing VS Code Local, Agent Host and Copilot CLI records populate the fields without losing current grouping or selection behavior.
3. The terminal listing uses these visible labels:
   - `VS Code chat`
   - `VS Code Agent Host chat`
   - `Copilot CLI session`
   - `Copilot app` plus a readable item kind
4. The terminal listing no longer uses `SDK` as a conversation type.
5. Basic and detailed HTML reports show or expose all five classification fields.
6. Detailed source information shows each available ID field.
7. Unknown values stay unknown. No fallback guesses from titles, folder names or paths.
8. Existing selector tests, listing tests and representative real listings keep their prior grouping and export choices.
9. Every inference in the shared model has `value`, `confidence`, `sourceRoute` and source evidence.
10. Listing and `--info` data use the same normalized metadata fields.
11. User-facing docs that describe listing types use the new terms.

## Current understanding

**Before this change:** the main listing derived `local`, `agent`, `CLI agent` and `sub-agent` from one `SessionProvider` field. Existing discovery routes still use that field. The display labels now use the separate source metadata.

**Research decision:** the app, CLI and Agent Host can share `sdk-events` storage. Storage alone can't name the client.

**Research decision:** the route records where the row came from. A catalog row and a folder row can represent one conversation. Group them only when their checked identities match.

The approved terms and values are in [the research model](notes/WI-089/copilot-session-storage-research-261207.md#approved-identity-model-261208).

## Decisions and tradeoffs

| Decision | Reason |
| --- | --- |
| Add all five classification fields in the internal model now | Nullable fields cost less than another later refactor. |
| Keep the terminal table compact | The table has limited width. Put raw field values in details and explanations. |
| Show all five fields in HTML | HTML has room for exact values and source evidence. |
| Don't infer client from `sdkSessionId` or a folder name | Those values identify storage, not the creating product. |
| Don't make `route` part of grouping identity | A conversation can be found through multiple discovery routes. |
| Keep existing selectors during this item | This item changes vocabulary, not discovery or export behavior. |
| Keep creator and last client separate | The app may display a CLI session, or another client may resume an old session. |
| Freeze current behavior before renaming | Label changes shouldn't alter grouping or selection. |

## Proposed implementation

1. Add typed classification and identity records.
2. Add a shared metadata record with field-level evidence and confidence.
3. Capture a frozen synthetic and representative real baseline for current grouping, selection and labels.
4. Populate the new fields in Local, Agent Host and CLI inventory paths.
5. Keep the old provider field only if needed as a private migration detail.
6. Update grouping to use verified identity rather than display labels.
7. Update terminal labels and legends.
8. Update basic HTML badges and detailed source cards.
9. Add focused synthetic tests for every current source type.
10. Compare the baseline before intentional label changes.
11. Run listing regression tests and `pnpm run verify`.

## Implementation and review, 261208

The terminal shows the client item. Both HTML reports show classification per reference. Detailed HTML and `--info` distinguish the exact selector from the catalog, chat, backing and immediate parent IDs. The regular report omits repeated evidence explanations. Client history comes from matching SDK workspace metadata, not the directory name.

**Observed here:** the frozen Code inventory kept the same grouping, membership, representatives, visibility, order and terminal selectors. The client label didn't become part of the grouping key. On the fixed three-chat sample, the built CLI listed each chat, resolved its prefix through `--info`, exported the exact selector and verified the saved Markdown. The Agent Host example uses three different identities: an owning item ID, a chat URI and an SDK backing ID.

**Review finding:** taking the text before a child key's query or fragment can select the wrong Agent Host peer. The detailed exact selector must identify the verified main conversation that owns the backing, not a parent guessed from the key. An immediate parent can itself be a child. Missing evidence stays unknown.

Two workspaces can use the same provider key for different chats. The exporter now withholds the exact selector for both chats and their children in that case. The [live selector check](../temp-tool-output/261208-1318-wi090/selector-audit.json) checked the chosen backing and chat identity. It didn't export live chats.

**Limits and follow-ups:**

- This doesn't add the app catalog or discover an app-only session. An app last-client marker on an existing row isn't catalog membership.
- On the frozen listing, three legacy child display selectors didn't resolve. These optional `--subagents` entries predate this change. Use the detailed exact selector for the owning conversation. Changing those compact display choices needs a separate compatibility decision.
- The Local golden check has checkout-depth-dependent Markdown links. Unedited code also failed in a deeper checkout. The digest matched. An independent comparison found that only the relative links to the same eight fixture references differed. No expected file was changed.

**Fix 261210:** Compact terminal rows for sub-agents inherited a parent selector, so `--info` opened the parent instead of the shown child. Verified child rows now print the exact child key. `--info` groups duplicate references before selecting the child. Export maps that child key to the owning parent archive, and unresolved or ambiguous child rows print `-`. A child key shared across distinct backings remains ambiguous. Real `--info` and scratch export probes passed for the three legacy compact examples. Full child keys with percent-encoded Agent Host queries are also accepted as session arguments.

For the before/after comparison, see the [old regular listing](../temp-tool-output/261208-1318-wi090/regular-before.html), [old detailed listing](../temp-tool-output/261208-1318-wi090/detailed-before.html) and [synthetic `--info` JSON](../temp-tool-output/261208-1318-wi090/info-after.json). These machine-local artifacts are Git-ignored.

## References

- [Approved identity model](notes/WI-089/copilot-session-storage-research-261207.md#approved-identity-model-261208)
- [Current gaps](notes/WI-089/copilot-session-storage-research-261207.md#current-gaps-in-this-repository)
- [WI-089 parent](WI-089-copilot-app-session-discovery.md)
- [WI-015 discovery rules](WI-015-discovery-and-selection.md)
