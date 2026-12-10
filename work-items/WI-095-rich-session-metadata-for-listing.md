Part of WI-089, created because session discovery alone doesn't support finding and cleaning up chats.

# WI-095: Rich session metadata for listing

## At a glance

- Goal: extract useful searchable metadata from Local journals and SDK event logs.
- Reuse one metadata record across terminal, basic HTML, detailed HTML and `--info`.
- Read enough event content to answer "what is this chat?" without making a full Markdown export.
- Show facts, inferred values and unknown values separately.
- Support cleanup decisions through size, availability, archive, duplicate and usage evidence.
- Depends on [WI-090](WI-090-source-model-and-listing-terms.md).
- Parent: [WI-089](WI-089-copilot-app-session-discovery.md).
- Status 261210: ✅ Done. Workspace bytes moved to WI-099; other nice-to-have items went to the Inbox. See [Status 261210](#status-261210).

## Original goal

Give the user enough information to find a conversation, understand its work and decide whether to keep, archive, export or investigate it.

The listing may parse complete session records. It doesn't need to render every response, tool result or attachment as a listing.

## Metadata to extract

| Area | Fields |
| --- | --- |
| Identity | all WI-090 IDs, creator client, last client, parent and child links |
| Search | title, title source, first prompt, last prompt, prompt preview, prompt and response counts |
| Time | created, updated, first event, last event, idle age, duration |
| Work | repository, branch, workspace, worktree, project, issue, pull request and recorded file references |
| Models | selected models, answering models, reasoning effort and producer |
| Activity | user turns, assistant turns, tools, tool failures, child agents, questions, reasoning records |
| Usage | token totals, credits, per-model counts and known calculation source |
| Storage | event bytes, companion or attachment bytes, workspace bytes when safely known, capture availability |
| State | running, interrupted, archived, cloud, local content missing, exportable, verification warnings |
| Findings | schema drift, unsupported events, missing identities, ambiguities and source diagnostics |
| Cleanup | duplicate content hashes, forks, stale paths, missing companions, failed or partial verification evidence |

## Done when

1. One normalized metadata record is shared by Local, SDK and app catalog sources.
2. Each field stores its value, source route, evidence locator and confidence.
3. A missing value stays unknown. A parser never turns unknown into zero.
4. First and last prompt text is included for search with the existing redaction rules.
5. Full records can be parsed when needed for prompt counts, models, tools, files, usage and child relationships.
6. Detailed HTML exposes the complete metadata record and source locators.
7. The terminal listing stays compact, but its `--find` search uses the approved searchable fields.
8. The listing offers filters or visible fields for client, item kind, execution, archive, availability and age.
9. Cleanup rows show source bytes and available workspace bytes without modifying files.
10. Duplicate detection uses checked IDs, content hashes or exact storage paths. Similar titles alone never prove duplication.
11. Private values are redacted with the exporter policy before they enter HTML or companion files.
12. Unknown event types remain counted and visible in diagnostics.
13. Focused fixtures cover Local, Agent Host, Copilot CLI, Copilot app and direct-file sources.
14. Performance timing is reported for metadata extraction, but a fixed parse limit doesn't block the requested feature.

## Privacy and cleanup limits

- Don't read or list files outside approved source roots only to enrich a listing.
- Treat paths, repository names, issue references, prompts and tool output as private.
- Don't follow symlinks into unrelated locations.
- Never mutate source stores or app workspaces during inventory or cleanup views.
- A cleanup suggestion isn't permission to delete. Deletion remains a separate feature and approval.

## Decisions and tradeoffs

| Decision | Reason |
| --- | --- |
| Parse full records when they supply missing search metadata | The goal is discovery and cleanup, not only fast date or title listing. |
| Keep normalized metadata separate from Markdown rendering | Listing can gather facts without building an archive. |
| Keep field evidence | Users need to distinguish catalog facts, event facts and inferences. |
| Keep terminal output compact | Detailed HTML and `--info` can hold the complete record. |
| Don't infer deletion or duplication from a title | Checked IDs, hashes and paths provide stronger evidence. |

## Proposed implementation

1. Define the metadata record and evidence types.
2. Reuse existing Local and SDK listing readers where they already parse records.
3. Add one extractor per storage kind.
4. Merge catalog enrichment by checked IDs.
5. Apply redaction before report output.
6. Add search keys, filters and cleanup fields.
7. Add timing and privacy-safe metadata fixtures.
8. Run focused listing tests and `pnpm run verify`.

## Performance findings 261208

**Observed here:** the detailed listing took 60.8 s and the basic listing 12.0 s on 692 conversations. Detailed mode read 7.4 GB and read each of 198 SDK logs three times (inventory, enrichment, storage). HTML building took about 1% and redaction 0.18%. Probes are in `temp-tool-output\261208-perf\`.

| Rank | Hotspot | CPU time |
| ---: | --- | ---: |
| 1 | Repeated failed-tool lookup in `sdkListingTurns` | 13.6 s |
| 2 | Recursive Local image discovery | 12.0 s |
| 3 | Full SDK event parsing | 10.2 s |
| 4 | Garbage collection | 7.9 s |
| 5 | Third JSONL parse for storage composition | 6.0 s |

Planned order: index failed tool IDs (S), then one shared parse for inventory, enrichment and storage (M), then a metadata cache keyed by path, size, mtime and parser version (M). Image discovery needs its own look. Keep redaction as is.

**Phase 1 done 261208:** image detection without decoding, one read per log per run, and a shared metadata record (title, prompt previews, workspace, models, dates, counts, log bytes) with source and confidence. `--find` also searches prompts and workspace. Detailed listing 44.9 s → 31.1 s (6.9 → 2.4 GiB read). Basic listing 12.5 s → 11.6 s. `pnpm run verify` 951 of 951. Next: phase 2, a cache that stores only numbers and IDs, read incrementally from the last byte position, with `--no-cache` and `--clear-cache`. Cleanup fields come after.

**Phase 2 built 261208:** a persistent cache in `CCE_CACHE_DIR/listing-cache/metadata.json` (~630 KB, 451 entries). It stores only numbers, IDs, timestamps, hashes and byte offsets. Prompt and title text is re-read from cached byte ranges, so no chat text is stored. It does store ~35 VS Code storage key names (such as `memento/...`) for the detailed storage stats. Entries are checked by size, mtime and a 4 KiB tail hash. Flags: `--no-cache`, `--clear-cache`.

| Real data, 210 chats | No cache | Cold | Warm |
| --- | ---: | ---: | ---: |
| Basic | 20.9 s | 12.9 s | 2.3 s |
| Detailed | 30.5 s | 30.3 s | 16.5 s |
| `--report-dir` | 30.7 s | 31.3 s | 16.6 s |

A warm real-data run had 710 hits, 0 misses and 0 writes. Its JSON matched `--no-cache` exactly, in order. A first review found the cold run slower than no cache, 11 warm misses (app logs bypassed the cache) and repeated journal parsing. A second pass fixed them. `pnpm run verify` 996 of 996.

**Limits and next ideas:**
- Detailed mode still reads whole logs for per-turn text, edits and usage, which takes ~13.7 s warm. Caching per-turn prompt offsets and usage numbers could cut it, but needs a larger format and its own equivalence checks.
- A log that grew since the last run is parsed again in full. Only active chats hit this.
- Folder sizes and the app `data.db` aren't cached.

## Status 261210

**Functionally complete. Nice-to-have items remain.**

The core goal is met: a user can find a chat, understand what it is and decide whether to keep, export or clean it up, without making a full export. What supports this:

| Goal | Built |
| --- | --- |
| Find a chat | One shared metadata record for Local, Agent Host, CLI, app and uncatalogued SDK sources. `--find` searches title, first and last prompts and workspace. Filters for client, kind, dates, size, workspace, archive state and hints. |
| Understand it | Title, prompt previews, workspace, models, created and updated dates, prompt counts and log bytes, each with a source and confidence. |
| Decide about cleanup | Cleanup hints: `one-shot-run`, `possible-orphaned-chat`, `workspace-missing`, `forked`, `duplicate-content`. Uncatalogued folders found (WI-094). |
| Stay fast | One read per log, and a numbers-only cache. A warm basic listing takes ~2-3 s instead of ~21 s. |

**Remaining nice-to-have items** (keep WI-095 open for these; build them only when a real need appears):

- [ ] Richer fields in the shared record: tool counts and tool failures, token usage, issue and pull request references, and file references.
- [ ] Detailed HTML panel that shows every field with its evidence locator and confidence (Done when 2 and 6).
- [ ] Caching for detailed mode: per-turn prompt offsets and usage numbers. Detailed mode still takes ~13.7 s warm.
- [ ] Workspace bytes for cleanup rows, where safely known (Done when 9).
- [ ] Focused fixtures for every source type: Local, Agent Host, CLI, app and direct file (Done when 13).
## References

- [Approved identity model](notes/WI-089/copilot-session-storage-research-261207.md#approved-identity-model-261208)
- [Discovery limits](notes/WI-089/copilot-session-storage-research-261207.md#can-the-exporter-list-all-app-sessions)
- [WI-090](WI-090-source-model-and-listing-terms.md)
- [WI-091](WI-091-copilot-app-session-discovery.md)
- [WI-094](WI-094-uncatalogued-sdk-folder-discovery.md)


## Cleanup fields 261209

The shared listing metadata now carries `sdkEventLogBytes`, `cleanupHints`, `recordedClient`, `recordedLastClient` and `stateLabel`. JSON and CSV expose them, and detailed HTML shows the evidence/confidence table. `--hint` filters `one-shot-run`, `possible-orphaned-chat`, `workspace-missing`, `forked` and `duplicate-content`; it can reveal matching hidden one-shot rows. `one-shot-run` applies only to uncatalogued folder-scan rows without a recorded VS Code client marker. Short folder-scan rows with such a marker stay visible and carry `possible-orphaned-chat` instead. `workspace-missing` uses an existence stat only. Exact hashes, not titles, drive duplicate hints. After the route/client fix, the current real-data selection has 140 one-shot hints, 2 possible-orphaned-chat hints, 2 workspace-missing hints, 0 forked hints and 0 duplicate-content hints. All 140 one-shot rows use route `sdk-folder-scan`; their normalized client is `null`. The recorded markers are CLI or missing. Catalogued rows carry no one-shot hint. Empty SDK folders remain summary-only. Focused discovery tests cover all bounded fields and identity failures.
