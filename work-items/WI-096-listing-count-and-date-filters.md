# WI-096: Listing count and date filters

## At a glance

- Goal: request the newest N conversations or a date range without a temporary script.
- Requested 261208 while reviewing the WI-090 listing labels.
- Keep terminal, regular HTML and detailed HTML on the same selected conversation set.
- Status: ✅ Done. Accepted 261208 and merged into `main`. See [Implementation 261208](#implementation-261208).
- Existing detailed HTML date controls filter an already generated report.

## Original goal

List the past 50 chats and save both HTML views and terminal output. Support other counts and date ranges through normal CLI options.

## Current understanding

Observed in source on 261208:

- The CLI accepts `--last25`, not an arbitrary count or date range.
- The terminal applies that limit after grouping, visibility, text search and the child-row policy.
- Detailed HTML has Created/Updated date controls using generator-local calendar days.
- Unknown dates don't match those HTML date ranges.
- The detailed renderer can sort by enriched activity dates. The terminal and regular renderer use inventory dates.
- Basic HTML doesn't apply every terminal filter. A shared selection step needs to address that difference.

The requested sample uses one inventory capture and the newest 50 eligible main conversation groups by inventory update time. Children aren't separate rows. The sample includes all references for each selected group. Its temporary script checks that shortening the inventory doesn't change the chosen prefixes.

The [regular report](../temp-tool-output/261208-140334-latest-50/regular.html), [detailed report](../temp-tool-output/261208-140334-latest-50/detailed.html) and [terminal capture](../temp-tool-output/261208-140334-latest-50/terminal.txt) contain real chat metadata. Keep them local. Both browser views showed 50 conversations. One selected source reference had no available backing evidence. The [manifest](../temp-tool-output/261208-140334-latest-50/manifest.json) records membership, selection times and diagnostics. These reports don't include app-only chats.

## Proposed interface

These are recommendations, not implemented flags.

| Option | Proposed meaning |
| --- | --- |
| `--limit 50` | Show the newest 50 matching conversations. |
| `--since YYYY-MM-DD` | Include activity on or after this local calendar day. |
| `--until YYYY-MM-DD` | Include activity through this local calendar day. |
| `--date-field updated` | Choose `updated` or `created`. Default to `updated`. |
| `--past 7d` | Optional relative-time convenience. Agree on rolling hours versus calendar days before building. |

Keep `--last25` as a compatibility alias for `--limit 25`. Reject conflicting values and invalid dates rather than guessing. ISO calendar dates match the existing HTML date controls. Reports can keep the project's normal display format.

Prefer count and absolute-date options first. Don't overload “past N” to mean both a count and a duration.

## Done when

1. The developer approves flag names and date semantics.
2. One selection policy supplies terminal, regular HTML and detailed HTML.
3. Group duplicates, apply visibility and child policy, apply search and date filters, sort, then limit.
4. Choose one documented timestamp basis for initial selection. Keep the report's selected set stable after enrichment.
5. Unknown timestamps sort last and don't match a bounded date range.
6. Resolve selector uniqueness against the complete inventory, not only the selected subset.
7. Each output names the selected root, sort field, date bounds, count limit and matching conversation count.
8. Explain whether excluded rows remain embedded in HTML. A bounded output must not silently include older chat bodies.
9. Keep default discovery scope and read-only source access unchanged.
10. Tests cover filter combinations, boundary days, invalid dates, unknown dates, duplicate groups and selector collisions outside the subset.
11. Update CLI help, README and SPEC with approved behavior.

## Decisions needed before implementation

- Confirm count and date flags.
- Confirm inclusive local calendar days for date-only input.
- Decide whether relative periods are needed in the first version.
- Decide whether the default selection date comes from inventory metadata or enriched conversation evidence.
- Decide how the CLI limit combines with child rows and browser “show all” controls.

## Deferred usability suggestions

- Add an opt-in command to produce regular HTML, detailed HTML and a terminal capture from one inventory. Don't change the default report.
- Show a scope banner so “50 newest” can't be mistaken for a complete inventory.
- Add recent-period buttons to detailed HTML after CLI date rules are agreed.
- Coordinate richer search and metadata with [WI-095](WI-095-rich-session-metadata-for-listing.md) rather than adding a second parser.

## Evidence

- CLI flags: [args](../src/args.ts).
- Current console policy: [console listing](../src/session/console-listing.ts).
- HTML date filters and enrichment sort: [detailed listing](../src/session/detailed-listing.ts).
- Requested local run: [latest 50 reports](../temp-tool-output/261208-140334-latest-50/).

## Implementation 261208

Built with one shared selection step for all three outputs: merge duplicates, visibility and child policy, search, client, kind and date filters, sort, then limit. The date comes from recorded event or journal activity first, then the app catalog, then the index, and each row records its basis. Excluded chats aren't embedded in HTML. Flags: `--limit`, `--since`, `--until`, `--past 12h|7d|2w`, `--date-field`, `--client`, `--kind`, `--report-dir`. Every output has a scope banner with the MMDD-HH:MM range.

Real data: `--limit 50` 50 of 210 in 11.2 s; `--client copilot-app` 14 of 14; `--past 2d` 8 of 8; `--report-dir` 21.5 s. `pnpm run verify` 963 of 963.

Deferred ideas: filters for archive, execution, backing status and workspace; shell completion. Skip month or year units for `--past`.

**Extras added 261208:** `--workspace`, `--min-size`/`--max-size` (1024-based units, unknown size never matches), `--exportable`/`--not-exportable`, `--open` and `CCE_USER_DATA_ROOT` (the flag wins). Real data: `--min-size 20MB` 38 chats, `--not-exportable` 31, `--workspace copilot-chat-exporter --past 7d` 6. `pnpm run verify` 972 of 972.

**More extras 261208:** `--sort updated|created|size|turns`, `--archived`/`--active` (unknown state matches neither; 196 rows on real data have no recorded state), `--format text|json|csv` (CSV formula guard, data on stdout only), and size totals in the banner with an unknown count. `pnpm run verify` 978 of 978.

**Workspace extras 261208:** `--group-by workspace` replaces terminal rows with one summary per workspace (count, size, unknown sizes, last activity, client counts). It runs after `--limit` and also works with JSON, CSV and `--report-dir` (`groups.json`, `groups.csv`). Both HTML reports gain a workspace dropdown that combines with existing filters. Real data: `--past 7d` grouped 13 chats into 9 workspaces in 20.7 s. `pnpm run verify` 984 of 984. Open question: the detailed report now has both Workspace and Project dropdowns, which overlap.

**Fix 261210:** The overlap was semantic, not visual. The controls don't overlap at 1440, 800 or 375 CSS pixels. Workspace value filters one normalized value per conversation. Referenced project filters every recorded workspace or folder reference. On 261210 real data, 176 of 217 values matched, 29 conversations had multiple project references, 9 differed in path form, and 3 had only a workspace value. The report now labels and explains both filters. Merging them would lose the useful multi-project filter.

**User guide 261208:** [LISTING-GUIDE.md](../docs/LISTING-GUIDE.md) gives new users a quick start, common tasks, a flag summary and known limitations. The README links to it. `--find` searches only the first and last prompts, and the README row now says so.