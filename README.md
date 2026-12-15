# copilot-chat-exporter

Export a VS Code Copilot chat session to a single, human-readable Markdown archive: prompts, agent
reasoning, tool calls, terminal output, code blocks, edited files, token cost, and timing.

The exporter reads VS Code's native chat journal (`chatSessions/<sessionId>.jsonl`) as the definitive
conversation source. The current GUI title comes from the workspace chat index in `state.vscdb`,
because a manual rename is not always written back to the journal. Other details are enriched
best-effort from the sibling `chat-session-resources`, `transcripts`, `debug-logs`, and `memory-tool`
stores. It only ever reads local files. See [docs/CHAT-SESSION-TITLES.md](docs/CHAT-SESSION-TITLES.md)
for the title fields, storage locations, precedence, and VS Code source references.

When a sibling transcript retains an `apply_patch` request, the Markdown links each touched file,shows submitted `+added` and `-deleted` operation counts, and includes the recorded patch in a collapsible `~~~diff` block. The journal remains authoritative for turn order and tool identity. Repeated edits count repeatedly, so these values are not a reconstruction of the final Git diff.
When patch arguments are unavailable, the export keeps the journal-derived file path and labels the change details unavailable instead of reporting the current file's total line count.

## Project goal

Capture every Copilot chat session on a machine, whatever its type or location, and export each one to a rich review artifact (Markdown first, HTML later) that keeps as much of what the Copilot chat shows as the stored data allows: prompts, readable reasoning, tool calls with inputs and outputs, file changes, models, credits, tokens, timing and code blocks. The purpose is review and playback (why and how something was done, including the human's and the model's reasoning) and confidence before a chat is deleted.

There are two stages. The listing reports (`--list`, basic and detailed HTML) identify every session and where its data lives. The export turns one session into the review artifact. The listing is complete for the stores the tool reads; export supports Local chats and Agent Host/Copilot CLI conversations, with Local fidelity work in progress. See [docs/SPEC.md](docs/SPEC.md) for scope, the source capability matrix and non-goals.

Principles: evidence before inference, unknown is never shown as zero, every omission is reported with a reason instead of hidden, and the tool only reads local files and never writes native VS Code or Copilot storage.

## Install

Zero runtime dependencies - Node built-ins only. Run these commands from the exporter repository root:

```sh
pnpm install
pnpm run build
```

Requires Node >= 22.18 (the dev pin is Node 24.18, in `.node-version`). Use the pnpm version pinned in `package.json` (currently 12.16.1). The install guard rejects other package managers without downloading a helper. Use `pnpm install --frozen-lockfile` in CI to check the committed lockfile without changing it.

TypeScript type stripping is on by default in Node 22.18 and later, so `src/cli.ts` runs
directly with no build step. Run `pnpm install` to install dependencies, and `pnpm run build` to emit the bundled `dist/` files used by the
package `bin` and import map. A git dependency runs the package's `prepare` hook and builds
`dist/` automatically because generated files are not committed.

The build has no runtime dependencies. `esbuild` is a development dependency used to bundle the
CLI and API; Node built-ins remain external. `pnpm pack --dry-run` is the quick check that the
bundle, license, README, docs and CI templates are the files that would ship.

## Build output

### Verification reports

Agent Host and Copilot CLI tool groups use recorded request order by default. Pass `--tool-group-order completion` to show ordinary children in recorded completion order, matching the GUI for parallel calls. The group stays at its request position. Questions, sub-agents, prose and reasoning never move. Use the same flag when verifying that saved archive.

```sh
node src/cli.ts <sdk-session-selector> export.md --tool-group-order completion
node src/cli.ts --verify <sdk-session-selector> export.md --tool-group-order completion
```

`--tool-group-order request` selects the default behavior. A saved SDK export receipt records the selected mode and reuses it for later file verification. Local tool batches are unchanged.

`node src/cli.ts --verify --strict --json <session-selector> [export.md]` writes a machine-readable report. Local journals accept exact `.jsonl` paths. SDK chats use an exact qualified key from `--list`, including `copilot-app:/<itemId>`. Strict verification requires the pinned `markdown-it` dev dependency; it fails if the parser is unavailable. Exporting without verification still has no runtime dependencies.

`--verify <session> <export.md>` writes `<export>.verification.md` beside the checked archive. `--verify <session>` prints the same plain-English explanation without creating a sidecar because no saved archive was checked. A normal export also writes the sidecar when verification creates a diagnostic bundle. Use `--explain` to request the sidecar on a clean run.

Verification warnings and failures also write a private diagnostic pair. The task Markdown and versioned JSON manifest use collision-safe `<archive>.diagnostics-<timestamp>` names. The CLI prints `Plain-English report: <path>`, and the AI task's first line links that exact report. The report path is reserved before the bundle is written so collision suffixes stay exact. In-memory checks without an archive write under the configured cache's `diagnostics` directory. Normal clean verification creates no diagnostic bundle. A verifier exception says that no plain-English report exists. A normal nonzero recorded tool result doesn't create a bundle unless verification also reports a warning or failure.

Diagnostic schema samples keep event or payload type, field names, paths, value types and counts. They keep one to three structural samples per distinct signature. Free text, IDs, paths, tokens and binary bodies are redacted. A warning or failure that needs exact recorded text keeps selected Layer D evidence. It includes the failed source and best rendered match. Large exact evidence moves to a restricted sibling evidence folder. The manifest links it by hash. The task file names likely parser, renderer and verifier modules for repair triage. It also shows the exception stage and stack frames, failed parser checks with excerpts, missing image locators, broken companion links and a replay command. An optional `<archive>.diagnostics-<timestamp>.raw-records.jsonl` keeps the exact recorded records behind each finding, with very long strings clipped and hashed. ⚠️ That file is unredacted, so review it before sharing.

The exporter never uploads diagnostic files or passes them to a remote service. The console reports the matched-pattern count as a best-effort privacy signal. Zero matches isn't a clean bill of health. With `--verify --json`, standard output remains one JSON report. Diagnostic file paths go to standard error.

Run `node scripts/verify-corpus.mjs --user-data-root "<Code user-data root>" --concurrency 6` to verify every source selected by the inventory. `--out` is optional. The default is `reports/corpus/corpus-<generatedAt in local time with UTC offset>.json`, with colons and periods replaced by hyphens. For example, `corpus-2026-10-20T23-32-34-259-04-00.json`. The full timestamp avoids overwriting an earlier run on the same date. Reports keep `generatedAt` in UTC for comparison. Reports are local-only and gitignored. They record per-source exit reasons, text categories, parser checks, image hashes, Local export sizes, and size/mtime before and after each run. Changed live originals are listed, but their frozen copies remain in totals. Only `--live` excludes changing sources. The 64-KiB Base64 heuristic remains a separate review trigger for other payloads.

Local prompt attachments and tool-result images now use the same companion helper as SDK image assets. Recorded bytes are saved unchanged, deduplicated by SHA-256, and linked at their prompt or tool position. Links show byte size and a short hash. No image is read from its recorded disk path or fetched from a URL. Unknown MIME types use `.bin` with a representation-change note. Images bypass text redaction and can contain private information. `--inline-images` is deferred.

Layer D verifies image bytes independently of the export decoder. Each unique image in a final Local request, or a kept SDK image event, must match a linked companion by SHA-256. Missing or corrupted companions fail verification. Reports separate unresolved images, reference-only images and excluded draft attachment records. See [the image policy](docs/SPEC.md#recorded-image-policy).

Library callers using `renderSession` must supply its `overflow` companion sink to save image artifacts. Without that destination, the Markdown reports unresolved images rather than inventing file links.

`pnpm run build` writes two bundles and TypeScript declarations into `dist/`:

| File | Built from | Purpose |
|---|---|---|
| `dist/cli.js` | `src/cli.ts` | the command-line entry. Carries a `#!/usr/bin/env node` shebang so it can run as an executable |
| `dist/index.js` | `src/index.ts` | the library entry. Exports `loadSession`, `renderSession`, `sessionToJson`, and the other public functions |
| `dist/*.d.ts` | `src/**/*.ts` | declarations for TypeScript library consumers |

Both bundles are ESM, target Node 22.18, and are built with `packages: 'external'`, so nothing is
inlined - they rely only on Node built-ins. Source maps are omitted because the original
TypeScript sources are already included.

**Why two files.** They serve two consumers, declared separately in `package.json`:
`"bin": { "copilot-chat-export": "./dist/cli.js" }` is the terminal command, and
`"exports": { ".": "./dist/index.js" }` is the `import` target. Keeping them apart means importing
the library does not pull in CLI argument parsing, and the CLI can carry a shebang the library
should not have.

**Entry points.** `dist/cli.js` (command `copilot-chat-export`) for the terminal;
`dist/index.js` for `import ... from 'copilot-chat-exporter'`.

**Running from `dist/`.** After `pnpm run build`:

```
node dist/cli.js <sessionId> out.md      # direct
node dist/cli.js                         # list sessions; never implicitly export
node dist/cli.js --current               # explicit current Local session
copilot-chat-export <sessionId> out.md   # via the bin name, once installed or linked
```

The `bin` and `exports` names resolve after installation from a folder, tarball or git. Use `pnpm add --global .` to register the current package's command globally. Registry publication is disabled by `private: true`. During
development you do not need `dist/` at all: the scripts run the TypeScript sources directly (for
example `node src/cli.ts`) via Node type stripping. Build only when you are testing the shipped
artifact.

Install the Copilot skill and companion prompt into a repository with:

```
copilot-chat-export --install-skill <targetRoot>
```

The command creates or replaces `.github/skills/export-chat/SKILL.md` and
`.github/prompts/export-chat.prompt.md` under that explicit root.

## Usage

### Incremental discovery and export-policy APIs

The library now exposes `resolveUserDataRoot`, `discoverUserDataRoots` and `inventorySessions`. Root resolution accepts an explicit `userDataRoot`, auto-selects a single discovered root, and throws `UserDataRootError` with candidates when selection is ambiguous. An optional injected `choose` callback supports a host-owned chooser; the library itself never prompts.

`inventorySessions(userDataRoot, { copilotHome? })` returns workspace journal and index occurrences, VS Code cloud and remote cache entries, Copilot app catalog occurrences and diagnostics. It supplies both listing views. It retains index-only, provider, app and unknown entries even without an exportable backing. Unreadable is not empty. It verifies Agent Host, Copilot CLI and app-local SDK backings and expands exact child scopes from the existing provider routes. The console groups verified identities and list-only cloud task IDs, reports prompt counts and evidence-based creation/activity dates, and keeps each displayed record on one line. It also scans immediate SDK session-state folders that no supported catalog owns. Valid uncatalogued rows use route `sdk-folder-scan`; 0-2-prompt rows stay hidden in the terminal by default, while regular and detailed HTML put them in a collapsed likely-automated section. It hides `/fix`, confirmed-empty, ambiguous and Agent Host V2 chats tombstoned in VS Code by default. `--show-ignored` restores them. `--limit`, absolute date filters, `--past`, `--client`, `--kind`, `--workspace`, `--repo`, `--location`, size filters and exportability filters run through one shared selection policy before any renderer adds rows. Main prompt counts exclude delegated prompts; a subagent row counts one verified delegation plus any separately recorded child-scope human `user.message` records. Cloud discovery is limited to metadata stored in the selected VS Code root and Copilot app catalog. The legacy `listSessions` API returns journal-only entries from one resolved root; use `inventorySessions` for the expanded inventory.

SDK files and the Copilot app's `data.db` are read from explicit library `copilotHome`, otherwise `COPILOT_HOME`, otherwise `~/.copilot`. The app catalog reader is strict, read-only and schema-pinned. An app-only row with checked local events gets `copilot-app:/<itemId>`. A row merged with an existing Agent Host or CLI route keeps that existing selector. No provider is started and no storage is repaired. Agent Host reads `chats_v2` only when that session's catalog header records V2 authority. Other sessions keep the legacy `session_chats` path. The two row sets aren't merged. Catalog mappings take precedence over compatibility metadata. SDK IDs must match a single version 1 `session.start` header. Default-chat provider-ID fallback is allowed only when its local session database exists and the header matches, with a console warning and retained `identityWarnings` for the future Markdown renderer. This fallback is never used for peer chats or corrupt recorded mappings. `🟠 ❓` marks ambiguous scopes: an independently verified main chat stays available while affected children remain unresolved. Nested parent links require unique persisted tool-start evidence.

`createProviderSourceResolver({ copilotHome })` resolves an exact provider index key into `SdkEventSource` plus child scopes and evidence. Its per-inventory cache retains only scope/integrity metadata and rejects size/mtime changes; use a fresh resolver for a later inventory. `readSdkEvents(path, sdkSessionId)` retains complete event fields plus original `recordedLine` JSON text, including values JavaScript numbers cannot represent exactly. `eventsInScope(events, scope)` selects the verified main/child scope without moving or clipping records. These APIs verify backing identity, not semantic fidelity or complete Markdown support; later loaders must revalidate identity and SHA-256.

`planToolText` and `planMetadataText` implement the approved presentation thresholds without writing files or changing the existing renderer. Tool text up to 10 recorded lines stays inline, longer text collapses, and text over 300 lines AND over 15 KiB provides a 10-line preview and complete companion text. Unknown response payloads use OR: over 300 lines OR over 15 KiB moves them to a complete companion, with a preview capped at 2 KiB. A terminating newline does not add an extra line. Extra metadata always collapses. `PlannedArchive` separates pending companion bytes and diagnostics from Markdown; callers must not treat a planned link as a persisted file.

These additive contracts support the staged implementation. Both export commands write companions for tool text over 300 lines AND 15 KiB, and for unknown response payloads over either threshold. `--high-fidelity`, `--no-redact` and the fidelity flags are not yet wired into the CLI. Exports use the staged writer for safe publication. See [work-log.md](work-log.md) for current phase and validation.

`writeArchive({ outputPath, generatedAt, overwrite, plan })` persists a planned archive. Its pure `plan(assetsDirectory)` callback may run again after a folder-name collision; construct companion paths and relative Markdown links using that assigned name. It creates a timestamped sibling folder only when companions exist, saves/verifies their bytes, then stages/verifies/publishes Markdown. Ordinary publication refuses an existing file; explicit overwrite replaces it only after staging succeeds. Previous companions are never deleted. On failure it cleans only files created by that attempt and reports cleanup failures. Filesystems without hard-link support fail ordinary publication explicitly; there is no unsafe overwrite fallback. This is not a power-loss-proof multi-file transaction.

`redactContent(text, policy, location)` shares the legacy best-effort credential rules and returns replacement category/count/location diagnostics without matched values. Apply it before preview planning so inline text and complete companions use identical redaction. It does not sanitize image content. The writer preserves supplied bytes; it does not infer redaction from `archive.policy` or independently rewrite content. Consistent policy must be applied by the archive planner; the complete fidelity renderer and `--no-redact` CLI are still pending.

### Running it

New to the tool? Start with the [listing guide](docs/LISTING-GUIDE.md). It has a quick start, common tasks, and the known limitations.

#### Detailed identification report

The [HTML report design guide](docs/HTML-REPORT-DESIGN.md) documents the page/card outline, abbreviations, ID rules, typography, semantic colors, progressive disclosure and design rationale for both report levels.

Use `--detailed` alone or with `--list` to generate the detailed HTML report instead of basic HTML. Console output stays compact and uses the same selected conversations. The default filename is `copilot-chat-sessions-detailed-listing-<timestamp>.html` in the invoking directory; `--html-output`, `--overwrite`, ignored-session rules and root selection behave as before. `--detailed --no-html` produces only the console listing and prints an explicit conflicting-flags warning. Detailed mode is listing-only, not an export format.

Listing filters apply in this order: merge duplicates, apply visibility and child policy, search, filter by client, kind, workspace, size, exportability, archive state and date, then sort and limit. Optional workspace grouping runs after the limit, so the summary contains exactly the conversations the listing would show. Every sort is descending. `--sort updated` and `--sort created` choose that date directly. `--date-field` controls only `--since`, `--until` and `--past`. For size and turn ties, updated date and then selector or ID decide the order. Unknown values sort last. Bounded date ranges don't match unknown dates. Selector prefixes are checked against the complete inventory.

| Flag | Behavior |
| --- | --- |
| `--review-cleanup [category]` | Summarize cleanup candidates, or print rows for one category code. The mode is read-only and includes hidden and uncatalogued rows. |
| `--limit N` | Keep the first `N` conversations after the selected sort. |
| `--last25` | Compatibility alias for `--limit 25`. It conflicts with `--limit`. |
| `--since YYYY-MM-DD` | Include the chosen date on or after this local calendar day. |
| `--until YYYY-MM-DD` | Include the chosen date through this local calendar day. |
| `--past <n><h|d|w>` | Include a rolling period from the current time. It conflicts with `--since`. |
| `--date-field updated|created` | Choose `updated` (default) or `created` for date filters only. |
| `--sort updated|created|size|turns` | Sort matching conversations descending before `--limit`. Default: `updated`. |
| `--client <value[,value]>` | Match normalized client values, including `copilot-app`, `copilot-cli`, `vscode-local` and `vscode-agent-host`. |
| `--kind <value[,value]>` | Match `chat`, `agent-session`, `project`, `cli-session` or `sub-agent`. |
| `--workspace <text[,text]>` | Match a workspace folder, repository, project or branch. Repeat the flag or pass comma-separated text. Queries combine with OR. |
| `--repo <text>` | Match part of the recorded `owner/name` repository, case-insensitively. This also filters `--review-cleanup`. |
| `--location <value[,value]>` | Match `local-folder`, `local-repo`, `worktree`, `repo-only`, `no-workspace`, `cloud-github` or `remote-host`. |
| `--hint <code[,code]>` | Match cleanup hints. Valid codes: `deleted-in-client`, `one-shot-run`, `possible-orphaned-chat`, `workspace-missing`, `forked`, `duplicate-content`. Repeat the flag or use commas. An explicit hint filter can reveal matching hidden rows, including deleted Agent Host chats and one-shot SDK runs. |
| `--uncatalogued [only]` | Include SDK folders absent from supported catalogs. Bare `--uncatalogued` includes hidden 0-2-prompt rows in terminal output. Rows with a recorded VS Code client marker stay visible without this flag. `--uncatalogued only` limits the listing to folder-scan rows. |
| `--min-size <size>` | Keep conversations at or above the selected storage byte count. |
| `--max-size <size>` | Keep conversations at or below the selected storage byte count. |
| `--exportable` | Keep conversations with a non-null exact export selector. |
| `--not-exportable` | Keep conversations without an exact selector and show the reason. It conflicts with `--exportable`. |
| `--archived` / `--active` | Keep only known archived or active rows. The flags conflict, and unknown rows match neither. |
| `--format text|json|csv` | Choose terminal output. Machine formats keep stdout clean and send diagnostics to stderr. |
| `--group-by workspace` | Replace terminal chat rows with one summary per normalized workspace. Grouping runs after `--limit`. |
| `--open` | Open the regular HTML output after writing it. With `--report-dir`, this opens `regular.html`. |
| `--report-dir <folder>` | Write `terminal.txt`, both HTML reports, `conversations.json`, `conversations.csv` and `manifest.json` from one inventory and selection. With `--group-by workspace`, also write `groups.json` and `groups.csv`. |
| `--no-cache` | Don't read or write the listing metadata cache. |
| `--clear-cache` | Delete the listing metadata cache, then continue the listing. |

Byte sizes accept plain nonnegative bytes and `KB`, `MB`, `GB`, `KiB`, `MiB` or `GiB`. `KB` through `GB` use 1024-based units. For each conversation, the filter sums distinct readable verified source files. An SDK parent uses its complete `events.jsonl` length, while a separately listed sub-agent uses only that child's scoped records. Main and sub-agent byte fields explain the parent composition. If only some backings were measured, the filter uses the known subtotal and marks that size partial in selection metadata. A conversation with no measured backing bytes never matches.


`--format json` writes `{ scope, conversations }`. With `--group-by workspace`, it writes `{ scope, groups }` instead. Each conversation reports location, repository, folder status, a same-repository main folder hint, workspace-reference count and cloud metadata when present. Dates are ISO timestamps. Unknown values are `null`. `cloud` keeps raw status, event type, environment, timing, archive state and "seen in N workspaces" evidence. `sdkEventLogBytes` is the measured `events.jsonl` size, not recursive folder usage. For an SDK parent, `sizeBytes` is the whole log size. `subagentBytes` names child record text and `mainBytes` is the remaining log share. `scope` contains the banner, filters, counts and storage totals. CSV uses the exported column list in `LISTING_CSV_COLUMNS`, RFC 4180 quoting, a header row and UTF-8. Cells that start with `=`, `+`, `-` or `@` gain a leading apostrophe for spreadsheet safety. Each workspace group has `workspace`, `chatCount`, `totalSizeBytes`, `unknownSizeCount`, `incompleteSizeCount`, `lastActivity` and `clientCounts`. Client count keys use normalized values such as `vscode-local`, `vscode-agent-host`, `copilot-cli` and `copilot-app`. The `(no workspace)` group is last. Both formats redact workspace, title and reason text with the existing best-effort credential rules.

With no category, terminal text shows an aligned summary grouped into files on disk, index entries only and review-only large chats. It also shows the top five repositories with chat count and known source size. Zero-count categories collapse into `Nothing found:`. `--review-cleanup <category>` prints only that category's aligned rows. Terminal dates use `MMDD` when the shown rows share one year, with the year named in the header. Otherwise they use `YYMMDD`. Terminal sizes use lowercase 1024-based units. Unknown sizes show `?`. Headers are bold and every other row is dim on a TTY. Piped output and `NO_COLOR` contain no ANSI codes.

JSON and CSV always keep every candidate and raw values, including integer bytes and ISO dates. `--report-dir` also keeps every candidate in JSON, CSV, HTML and category membership files. A category argument affects only terminal text. Category totals overlap. The distinct cleanup total removes repeated candidates and repeated physical source paths. The `large-review-only` category appears as "Large chats (20mb or more)". It has its own review-only row because size alone isn't a cleanup signal. `bytes.value` stays `null` when a safe measurement is unavailable, and `bytes.basis` names `source-file`, `source-group`, `empty-folder-files` or `unmeasured`. The command never reports reclaimable bytes.

The console and both HTML reports start with the same scope banner. Terminal grouping replaces the per-chat table and leaves a note that explains how to return to row output. Both HTML reports also add a workspace dropdown sorted by conversation count. The dropdown combines with search and existing filters using AND logic and updates the visible count. The banner includes selected and matching counts, selected storage bytes, unknown-size count, date range, sort and active filters. JSON repeats this data under `scope`. CSV keeps one header row and conversation columns only, so spreadsheet consumers can parse it directly. By default, uncatalogued 0-2-prompt rows without a recorded VS Code client marker are embedded only in a collapsed HTML section and remain excluded from the terminal. Other excluded conversations aren't embedded in HTML. `--open` refuses `--no-html` without a report directory and never runs for a failed write. `--report-dir` refuses output inside native session stores and can't be combined with `--detailed`, `--html-output`, `--no-html` or compression.

Choose an optional encoding for a smaller, directly openable detailed HTML file. Conventional HTML remains the default. Both compressed encodings require `--detailed`, reject `--no-html`, and preserve naming, root selection and overwrite protection.

| Flags | Encoding and requirements |
| --- | --- |
| `--detailed` | Conventional HTML, including detailed evidence without JavaScript |
| `--detailed --compressed` | Gzip alias, requiring JavaScript and native browser gzip decoding |
| `--detailed --compression gzip` | Explicit gzip, same as `--compressed` |
| `--detailed --compression brotli` | Brotli quality 8, requiring JavaScript and WebAssembly |

Example: `node src/cli.ts --list --detailed --compression brotli --html-output temp-tool-output/detailed-brotli.html`. `--compressed --compression brotli` is an error because the alias selects gzip. Repeating the same selection with `--compressed --compression gzip` is allowed. Neither encoding needs a CDN, fetches or runtime npm dependency. Brotli embeds a pinned decoder and license notices, and permits WASM compilation through CSP `wasm-unsafe-eval` (not general JavaScript `unsafe-eval`). Its fixed decoder overhead makes it a poor choice for some small reports; there is no automatic codec selection.

The compressed report shows the header, count cards, overview graphs, Chats per project and the complete expandable Session TOC before loading detailed evidence. It retains your latest filters and applies links once ready. Detailed evidence, report search and browser Find over cards require JavaScript, the selected decoder and completed loading. Without JS, the overview/TOC remain readable; unsupported browsers, blocked WASM or corrupt payloads show a message to regenerate without `--compressed` or `--compression`. Compression reduces file bytes, not DOM size, and can increase startup memory. It is not encryption, authentication or guaranteed credential sanitization. Use conventional HTML for no-JS archives.

Compressed files tolerate CRLF conversion, trailing-whitespace trimming, Windows-1252 re-saving and whitespace wrapping of payload/WASM base64. The shell is ASCII-encoded without losing Unicode text or CSS glyphs, and executable loader/decoder code is minified onto one ASCII-only line. Each report uses a content-derived script nonce while retaining CSP hashes; format-only edits can therefore change a script hash without blocking execution. The nonce is SHA-256 over a version prefix, codec, complete conventional HTML and executable loader, with NUL-separated fields. It is predictable, not a security secret or tamper authentication, and is intended only for self-contained offline report re-save resilience. Identical input and codec produce byte-identical compressed HTML with the same toolchain. Changing timestamps or evidence changes the output.

Altered payload bytes must still pass codec integrity checks. Before insertion, decoded evidence is parsed in an inert template and checked for script elements, `on*` attributes and `javascript:` attribute values, including entity/control-character obfuscation and nested templates. Literal script text in escaped prompts remains readable. This targeted guard is not a general-purpose untrusted-HTML sanitizer, and arbitrary HTML/editor rewrites are not guaranteed safe.

When Brotli's complete output is larger than gzip would be, the CLI warns with both byte counts and recommends `--compression gzip`; it still writes the requested Brotli file. Library calls remain silent.

Maintainers: the exact `brotli-dec-wasm@2.3.2` development dependency generates the browser assets in [brotli-decoder.ts](src/generated/brotli-decoder.ts). `pnpm run build` regenerates them; `pnpm run generate:brotli` runs only that step. `pnpm run verify` first runs read-only `verify:generated`, checking the installed decoder version, pinned WASM SHA-256 and reproducibility of the generated decoder/loaders, WASM and notices. Stale or modified assets fail without being rewritten. Commit the generator, pinned lockfile, notices and generated assets together. Generated CLI/library bundles and reports require no decoder installation. Keep [upstream notices](docs/BROTLI-NOTICES.txt) and the generated package license with any decoder update.

The repository's compressed-report browser tests enforce actual CSP, including negative controls, without disabling web security. They locate Chrome/Edge on Windows or Chromium/Chrome on Linux; set `CCE_TEST_BROWSER` to an explicit Chromium-family executable to select another installation. Without a detected browser the suite reports a visible skip; an invalid explicit path fails. Firefox is not covered by this CDP test harness.

The detailed report includes ordered prompt previews/full text, per-turn local dates, selected versus recorded answering models, Auto/effort, historical edit evidence and editing-history state, title/date provenance, artifacts, source grids, verified parent/child/peer navigation, recorded SDK forks and separately labelled best-effort copy/fork hints. It also provides full-text/project/file/model search, conjunctive quick chips, date/numeric known/unknown ranges, grouped/occurrence views, model-switch navigation, two-chat summary comparison, charts and collapsible explanatory sections. Native disclosures and all main cards remain readable without JavaScript; interactive filtering, copying and comparison require it.

Why/source now consolidates health/audit notes, workspace references, a compact recorded-evidence chain, conditional per-reference lineage, storage summary and a collapsed unified evidence table. Technical identity is a nested disclosure preserving each field/value/reference association instead of claiming all references are identical. Reference labels describe persisted index entries, derivation through a parent, observed cwd matches and additional workspace references; they do not assign primary/copy ownership. Artifact rows retain purpose, sharing within the inventoried report, full-path copy/link controls and qualified potential removal impact. No cleanup is performed. Sizes emphasize the bold abbreviated value and keep exact comma-separated bytes regular and small in Arial Narrow.

Detailed enrichment inspects each unique storage artifact once per report. Workspace databases use read-only transactions for page counts, logical UTF-8/blob value totals and largest keys; no stored prompt-history bodies are exposed. JSONL composition groups actual byte lengths by recorded type/mutation, while related directories group regular-file lengths by immediate child without following links. Composition is omitted if a file/WAL changes during analysis. These are separate physical, logical, directory and conversation-scope measures, not additive totals or reclaimable-space estimates. The report remains a live best-effort filesystem observation, not an atomic backup. See [the storage guide](docs/CHAT-SESSION-LOCATIONS.md) for the evidence routes and limitations.

Cards start collapsed, with type-colored borders/titles, a title/tag line and two compact metadata lines. Open a card to see title provenance immediately, then prompts and other disclosures. The top-linked collapsible session TOC includes ignored/limited entries; following a link reveals its target. Comprehensive mode opens cards and their inner sections. Duplicate title values share one row with all source labels, and `--show-ignored` does not repeat full cards in the bottom ignored index.

Child headings prefer a real recorded workspace-reference title, then the uniquely bound delegation description/name or child display name. Only when these are unavailable is `Subagent (parent title)` used as a labelled fallback. The heading and inherited parent workspace are presentation aids, not new identity evidence. Short complete prompts are not repeated in a full-text disclosure; clipped or derived previews retain one. Local recorded credits and input/output tokens appear in header and per-turn chips, and in a credits/tokens disclosure after the titles when available. Partial values use `~`; credits and detailed token totals round up to whole units, while the token chip shows `⬆️` prompt and `⬇️` completion counts as `k`/`M` rounded to the nearest unit (for example `⬆️~15.4M ⬇️~730k`). When usage is unavailable, the expanded card shows one `Usage unavailable` chip in place of the disclosure; header and turns omit unavailable usage chips. Missing answering-model evidence is stated only inside the expanded card. Unknown values show `?` (minor detail), `??` (headline value such as turns or a date) or `???` (the source could not be read or verified at all) with the reason in a tooltip. Sections with nothing or one line to show (audit flags, family, a single-entry model timeline, the export selector) are `icon label: value` lines instead of disclosures. Prompts that differ only by whitespace are not repeated. The updated date is omitted when it equals created. Chips say `MD` for Markdown. Compare, Link and 🔝 TOC are small Arial Narrow controls at the top right of the expanded card. The `N w/s refs · 1 conv` chip is bold magenta; `⑂?` marks tentative fork/copy hints. All font sizes are `rem` on a 125% root (change `html{font-size}` in the stylesheet to rescale the whole report); `rem` follows the browser's default font size, unlike `px`. Model labels share one Arial Narrow chip, titles are smaller Arial Narrow, and created/updated icons retain descriptive tooltips. Dates keep non-prompt provenance visible inside an open card, with request/prompt timestamps collapsed separately. Byte counts use commas plus binary-scaled MB.

Detailed turn counts include every recorded child delegated task and follow-up; compact console counts retain their existing human-prompt policy. SDK detailed created/updated dates use the first/last valid recorded event in the exact scope, not filesystem dates or just the last user/assistant message. Headers, TOC, initial newest-25 selection, filters, sorting and occurrence rows share these rich metrics. The compact inventory count remains available in the expanded comparison summary. A child header labels its exact scope ID as `agentID`; the provider/native key and backing SDK session ID remain in source details.

Long prompt previews use exactly the first 50 and last 20 whitespace-delimited words above 70 words, separated by `. . . . .`; full redacted text is retained. Turn dates omit the year only when creation and turn timestamps share a known generator-local year. Model labels are shortened for display but raw IDs remain in tooltips, filters and the model inventory; aliases are not silently merged. A selected model alone is not counted as proof of an answering model.

These are identification aids, not a near-lossless export or complete audit of every private storage field. Unknown remains different from zero. Edit counts describe submitted tool changes or labelled marker estimates, not current filesystem diffs or Keep/Undo decisions. Missing/malformed edit arguments are marked partial. Changed backings are not enriched. SDK sizes describe exact scoped event-record bytes, excluding separators and unrelated scopes; Local journal and optional artifact bytes are separate. Never sum these figures as unique disk usage.

The report contains private prompts and local paths. Prompt/title text uses the existing best-effort credential redactor, but this is not complete sanitization. Keep generated reports private.

Local artifact counts use the same five session-keyed locations as the sister tool: journal, editing-session directory, transcript, debug-log directory and resource directory. Each location has present/missing/unreadable state and a stat-based byte/file count. Individual resource files are listed separately. The audited Local payload includes the journal once and is not additional to journal bytes or a globally deduplicated disk total.

#### Listing and export commands

List known sessions, then export one by id or exact journal path. No arguments means listing, even when `VSCODE_TARGET_SESSION_LOG` is set. Use `--current` to request a verified current Local session explicitly; missing/conflicting identity never falls back to newest. An output path alone is no longer an export selector. During development, run the TypeScript source directly with
`node src/cli.ts`; after `pnpm run build` the same arguments work against `dist/cli.js`.

```
node src/cli.ts --list
node src/cli.ts --list --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --list --limit 25 --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --list --since 2026-12-01 --limit 50 --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --list --past 2d --client copilot-app --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --list --workspace copilot-chat-exporter --min-size 20MB --limit 20
node src/cli.ts --list --sort size --limit 10
node src/cli.ts --list --archived --format csv --limit 20 > temp-tool-output/archived.csv
node src/cli.ts --list --client copilot-app --format json > temp-tool-output/copilot-app.json
node src/cli.ts --list --not-exportable --past 7d --open
$env:CCE_USER_DATA_ROOT = "$env:APPDATA\Code"
node src/cli.ts --list --workspace copilot-chat-exporter --past 7d
node src/cli.ts --list --full-ids --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --list --limit 50 --report-dir temp-tool-output/latest50 --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --detailed --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --list --detailed --html-output temp-tool-output/detailed-listing.html --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --list --html-output docs/temp/chat-list.html --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --current docs/temp/current.md --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts <sessionId-or-unique-prefix> docs/temp/name.md
```

Inspect one chat before exporting it:

```
node src/cli.ts --info <sessionId-or-unique-prefix> --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --info <sessionId-or-unique-prefix> --full --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --info --current --full --user-data-root "C:\Users\you\AppData\Roaming\Code"
node src/cli.ts --info <sessionId-or-unique-prefix> --json --user-data-root "C:\Users\you\AppData\Roaming\Code"
```

`--info` uses the same verified selector rules as export and listing. It refuses ambiguous matches. The terminal default shows identity, activity, cost, changes and storage. It keeps canceled turns, unique edited files, sub-agent selectors and this chat's records visible.

`--full` puts turns, cost by model, changed files and sub-agents first. Sources come last. Turns show model, effort, recorded usage, unique file counts, and wrapped prompt and response previews. Storage separates this chat's data, VS Code's per-chat data and files shared by the workspace.

Text uses local dates such as `1126-14:44`, with the UTC offset named once. Unknown values stay `?`. Piped output has no ANSI codes. Interactive output can add color unless `NO_COLOR` is set.

`--json` prints a redacted record with `schemaVersion: 0`. Its format can change. `source` describes the selected reference, and `sources` includes the other references grouped with it. For example, `source.sdkSessionId.value` identifies the backing log. Use `source.selector.value` to export the selected conversation when that value is known.

Agent credits remain recorded AI credits. Local `request.copilotCredits` values stay labelled as an unverified Local unit. Never convert them to AI credits or mix the two. The `~` mark and recorded/total coverage show a partial counter. Storage totals count each path once inside its group and mark partial sums. The record count measures this chat's journal or events records, not whole-disk storage.

Listing writes a self-contained offline HTML report in the invoking directory by default and prints its path. Use `--no-html` to suppress it or `--html-output <path>` to choose a destination. Existing reports are preserved unless `--overwrite` is explicit; no browser opens automatically. The report includes searchable, sortable and filterable rows, inventory charts, copyable selectors, row-level source explanations, and a linked collapsible guide to storage paths, unknown values, statuses, ambiguities and coverage limits. Its table remains readable without JavaScript.

For development and review in this repository, put generated reports, runtime captures, test output and validation logs in the Git-ignored `temp-tool-output/` directory. Pass `--html-output temp-tool-output/<report-name>.html` for listing reports and use timestamped log names to preserve earlier runs. This is a development convention, not a change to the CLI default. Automated test fixture sandboxes still use their existing temporary locations and cleanup.

HTML dates use the generator's local time in `YYMMDD_HH:MM` format, with smaller Arial Narrow styling for dates and selectors and bold prompt counts. Each “Why / source” section includes full IDs, workspace storage hash, recorded folder/workspace URI, URI-basename labels, provenance, diagnostics and local path/JSONL links. Missing metadata stays unknown; multi-root project folders are not inferred. Links do not guarantee that a file still exists, and browsers may restrict opening them. Reports embed only the selected conversations. Ignored or filtered-out sessions aren't retained in a separate body or table. Use `--show-ignored` or loosen the filters to select them.

Console dates use local time with compact offsets. A line above the table names the current offset, for example `Times are local (UTC-5h)`. A cell shows a different offset as `0722-11:26-4h` or `1102-22:18+5:30`. The current year's `YY` is omitted and named in the legend. Successful terminal listing runs end with a dashed separator. Redirected output has no separator. JSON output is unchanged.

The console table is built for copying a selector:

| Feature | What it does |
| --- | --- |
| `ID/PREFIX` | A copy-ready selector. Local chats show a unique ID prefix. Verified agent chats show a unique prefix of their native UUID. Rows that can't be exported show `-`. |
| `see [n]` | A selector longer than 36 characters, such as a qualified SDK key, prints in a numbered note under the table. |
| Sub-agents | Hidden by default. A line above the table counts them, and the parent title gets `(+N sub)`. The count line says that parent exports include sub-agent conversations. Pass `--subagents` to list child rows. |
| `--find <text>` | Shows only rows whose title, ID, selector, client, workspace, or first or last prompt contains the text (case-insensitive). |
| Dimming | In a color terminal, unresolved rows and `unknown` cells are dimmed. `NO_COLOR` or redirected output turns this off. |
| Types | `VS Code chat`, `VS Code Agent Host chat`, `Copilot CLI session`, `Sub-agent`, `External` or `Unknown`. |
| Status | `✅` verified, `❓` unresolved, `❌` unsupported, `⚠ +N` ambiguous child scopes (the parent still works), `📁` exact Local path required, and `⏭` ignored. |
| Unknown values | `?` in a date or prompt count means unknown, not zero. |
| `TURNS` | The count of user prompts. It also counts delegated child prompts and one delegation per child. It isn't a pair of request and reply. |
| Export hint | The last lines show the export command with your `--user-data-root`. |

“Why / source” opens a full-width panel directly below its session, with separate conversation identity, workspace/project, and files/locations cards. Panels remain attached to their session while sorting and hide with their session while filtering. Each has a close control that returns keyboard focus to its toggle. Without JavaScript, native disclosure controls below each row keep all details accessible.

The listing summary says how many grouped conversations are shown out of the eligible total; ignored entries and duplicate source occurrences are counted separately. Unknown creation dates remain `unknown` rather than using filesystem modification times.

For example, `VS Code Agent Host chat` can use `sdk-events` storage. So can `Copilot CLI session`. Open **Why / source** in either HTML report or run `--info <selector> --full` to see the difference. Each reference shows the storage format, client, discovery route, item kind and execution location. The detailed report distinguishes the catalog, chat and backing IDs from the exact export selector. The client associated with a listing needn't be the client that created or last used the chat. Missing evidence stays unknown. The listing reads supported Copilot app `data.db` rows. It labels chats, agent sessions, projects and app-visible CLI sessions, including archived and locally unavailable rows. An app-only row with checked local events is exportable as `copilot-app:/<itemId>`. A cloud row has a task selector for `--info`, but it is never exportable. A metadata-only app row still shows `-` with an availability reason. A catalog row merges with an existing Agent Host or CLI occurrence when one checked SDK backing identity matches.

For a sub-agent, use **Exact selector** in the detailed source table when available. It exports the owning conversation with the child included. The parent ID describes the immediate relationship, which can point to another sub-agent. It isn't an export command.

The `ID/PREFIX` column shows the shortest unique hexadecimal UUID prefix of at least eight characters, without an ellipsis. Exportable app-only rows also print the qualified `copilot-app:/<itemId>` selector below the table. Cloud task rows print an eight-character task prefix for `--info`; direct export explains the local-data limit. Other metadata-only rows show `-`. The listing uses an exact Local path when that UUID also names an SDK chat. SDK cards use qualified chat keys instead of bare backing IDs. `--full-ids` displays complete IDs and expands the ID column as needed. Local ID and prefix lookup searches workspace journals and `globalStorage\emptyWindowChatSessions` under the selected user-data root. A selector must identify one Local, SDK, cloud or metadata row. If a Local or SDK selector matches both, the CLI reports usable exact selectors. If a folder cannot be read, the CLI blocks selection by bare ID or prefix. A failed journal-file check blocks only selectors matching that file's UUID or prefix. A busy or locked chat index says VS Code may be writing. Retry the selection. Optional missing stores and missing title metadata don't block a verified precise source. A qualified SDK key must still have a verified mapping. If one Local ID occurs in multiple journal files, the CLI lists each location and requires an exact `.jsonl` path. A missing ID points to `--list`, `--user-data-root` and exact-path selection. Selection failures create no archive, capture or diagnostic bundle. Saved-file verification uses its valid kept capture without repeating live selection.

`verified` means the corresponding journal/event backing was found and its identity checked; it does not necessarily mean that Markdown export is implemented for that provider. `unresolved` means the listing has an index/reference but no verified conversation backing. Cloud rows are expected to be unresolved because their conversation isn't local. `ambiguous` / `🟠 ❓` means the inventory could not safely identify one backing or child scope. Unknown creation dates or prompt counts mean no trustworthy source value was available, not zero. To reduce placeholders, `New Chat` rows with both creation date and prompt count unknown are hidden by default and restored by `--show-ignored`.

Multiple discovered roots prompt for a numbered selection only in an interactive terminal. Non-interactive use fails with candidate paths and suggests `--user-data-root` or `CCE_USER_DATA_ROOT`; it never picks the first root. `CCE_USER_DATA_ROOT` supplies the default root only when the flag is absent. An invalid or missing environment path fails without falling back. The flag wins. Explicit journal paths validate Local format/identity without scanning unrelated roots. Current Agent Host/SDK main-conversation export is available by chat ID, backing ID or prefix (see "Exporting an Agent Host or Copilot CLI chat"); the detailed listing marks each exportable agent chat and shows its copy-ready export command. Listing distinguishes verified backing identity from unresolved sources and does not export guessed conversations.
> ```
> node ./dist/cli.js --list   
> node ./src/cli.ts eeeeeeee-1111-4111-8111-111111111111 docs/temp/Migration-vite-svelte5.md
> ```




Every Markdown export re-reads the file it just wrote and self-checks it. A clean export ends with the session
summary and `Layer C self-check: all 9 render checks pass`:

```
Exported session eeeeeeee-1111-4111-8111-111111111111:
Title: Migration-vite-svelte5
Custom Title: Project source file scanning request
First Prompt: Can u scan this entire project and all source files and update your model?
Last Prompt: on line 118 add check for other types of json geometry
Session from 260407 18:01 to 260414 16:49
Turns: 29; tool calls: 477; reasoning thoughts: 27; resources: 0.
Output: docs/temp/Migration-vite-svelte5.md (382,354 bytes)
Layer C self-check: all 9 render checks pass.
```

### Failed Run:
```
node ./src/cli.ts eeeeeeee-1111-4111-8111-111111111111 docs/temp/Migration-vite-svelte5.md
Exported session eeeeeeee-1111-4111-8111-111111111111:
Title: Migration-vite-svelte5
Custom Title: Project source file scanning request
First Prompt: Can u scan this entire project and all source files and update your model?
Last Prompt: on line 118 add check for other types of json geometry
Session from 260407 18:01 to 260414 16:49
Turns: 29; tool calls: 477; reasoning thoughts: 27; resources: 0.
Output: docs/temp/Migration-vite-svelte5.md (382,605 bytes)
Schema drift: 1 unhandled node kind(s) - mcpServersStarting=29. Run --verify for the full census.
Layer C self-check: 2 of 9 render checks FAILED.
  - [FAIL] tool badges == tool nodes (badges=472, nodes=477)
  - [FAIL] <details> balanced (scaffold-only) (endDepth=1, minDepth=0)
```

If a journal node kind is unrecognised, or a render check fails, the run reports it rather than
passing silently - for example `Schema drift: 1 unhandled node kind(s)` or `Layer C self-check:
2 of 9 render checks FAILED`, with each failed check named. `--strict` turns any of those into a
non-zero exit code, and `--verify` prints the full schema census.

`--verify` also prints **Layer D**, an independent check that recorded content (prompts, answers, reasoning, tool input and output, errors) is present in the Markdown. It reports per category how many pieces are present, partial or absent. Partial or absent text fails even without `--strict`. Order and repeated occurrences are checked for Local prompts/prose and SDK prompt/reasoning/prose/tool-intent/Fusion phase/handoff, failed-phase reason/error, instruction-content and retry-reason streams grouped by agent scope. SDK text companions contribute at their live links. This checks text coverage, not every metadata value or text companion checksum. Other text is presence-only. See [SPEC section 9](docs/SPEC.md) for its limits.

The plain-English report follows the terminal run. Its first sections state the verdict, strict mode, checked counts, warnings, next step and files written in this run. It explains the source census, changed-field variants, each recorded-content category, order, repeats, images, companion files, parser checks, repairs, SDK unreadable-reasoning scope, intentional omissions, failed checks and evidence links. It keeps telemetry image locators separate from missing image bytes. Unknown counts say `not recorded`. It uses the same structured results as the console report. Existing sidecars use collision suffixes instead of being replaced. See [Verification output guide](docs/VERIFICATION.md) for explanations of every warning and failure term.

### Historical verification limitations

- Earlier verification of saved SDK files regenerated the export instead of reading the supplied file. A passing result did not prove the saved file or its companions were intact. Re-verify with the corrected file check.
- Layer D before October 20, 2026 did not cover images. Those results describe text coverage, not image preservation. Current image verification checks recorded bytes against linked companions independently by SHA-256.

### Exporting an Agent Host, Copilot CLI, or Copilot app chat

```
pnpm run export <chat id | backing id | prefix of 8+ characters> [outputPath] [--user-data-root <path>]
node src/cli.ts copilot-app:/<itemId> [outputPath] --user-data-root <path>
node src/cli.ts --sdk-events <path-to-events.jsonl> [outputPath]
```

Bare IDs and prefixes are checked across Local, Agent Host, CLI and Copilot app candidates. `copilot-app:/<itemId>` selects one checked app catalog row. `--sdk-events` freezes an explicit event file, accepts its recorded session ID, and makes no app, CLI, Agent Host, project or archive claim. Use `--keep-source` when you need saved-file verification.

The selector is matched against the verified agent chats of the selected root. The command exports prompts, readable reasoning, assistant messages, tool calls with arguments, outputs, errors and diffs, compaction summaries and model changes. Encrypted reasoning is counted but cannot be read. Seven reviewed Fusion families add ordered notes for selection, completed/failed phases, model roles/effort, changes, completion and handoff content. Unknown variants are diagnosed. The exporter doesn't infer execution from model switches or reconstruct missing history.

Instruction updates keep complete recorded text and metadata; mode notices and retries remain distinct notes. Retries keep the reviewed model catalog as readable configuration, not charges or producer identity. **Rule ID** and **Selected rule ID** remain separate. Early notes render before real prompts without inventing requests; notes-only SDK archives have zero questions. Library callers must also inspect each scope's optional `prePromptNotes`. See [the note/prefix policy](docs/SPEC.md#recorded-instruction-notice-and-retry-notes) and [consumer migration](docs/UPGRADING.md#sdk-prefix-model-migration).

Sub-agent conversations are nested at their recorded delegation point, collapsed and labelled. Identifiable children whose parent calls are absent appear under **Recorded child conversations - parent call missing**, without an invented parent turn. Ambiguous mappings still omit the child with a warning.

System prompts, skill files and images use linked files in a sibling `_assets_<timestamp>` folder. Tool and SDK note text over 300 lines AND over 15 KiB shows its first 10 lines and links the full text. Library callers without a text companion sink keep the full text inline. Persisted-resource clipping is a separate known limit. Permission prompts, hooks and model request copies are counted under "Left out of this export".

Usage uses one per-call source: a nonempty CLI database ledger, otherwise persisted `session.usage_record` receipts, otherwise legacy model-call events. Partial ledgers still win. The Cost section reports source availability, coverage, unknown metrics and the separate last running total. Credits are recorded nano-AIU divided by 1,000,000,000, never estimated from tokens. Running-total differences can supply turn costs, labelled with any covered turn range. Detached children keep their own usage without assigning it to an invented parent turn. The exporter never changes native session data. See [the agent policy and usage rules](docs/SPEC.md#agent-chat-export-policy-approved-october-14).

Six websocket fallback fields are kept as typed receipt telemetry. This doesn't print every per-call field in Markdown or change source priority. Configured model prices and phase summaries never add billed calls. Malformed and unknown fields diagnose while valid siblings remain readable. Support is bounded to reviewed records, not all producer/catalog variants. See [receipt compatibility and archive limits](docs/SPEC.md#receipt-telemetry-compatibility).

### Package shortcuts

These are this package's own `package.json` scripts. Run them with pnpm from the repo root. Don't add `--` before CLI flags: pnpm passes it on and the CLI rejects it as an unknown option.

Normal tests also check the portable synthetic SDK/Fusion goldens. Run `pnpm test test\sdk-golden.test.ts` for their exact Markdown/companion checks. `pnpm run golden` remains the Local fixture check. SDK expected updates are opt-in and require review after semantic checks pass. See the [SDK fixture guide](test/fixtures/sdk-golden/README.md) for check/update commands, evidence limits and retained generations.

| Script | Runs | Purpose |
|---|---|---|
| `pnpm run export <sessionId> [out]` | `node src/cli.ts` | export an explicit session; no arguments lists; `--current [out]` requests current Local |
| `pnpm run list` | `node src/cli.ts --list` | list known sessions (id, date, title) |
| `pnpm run golden` / `golden:update` | `--golden check` / `update` | the small in-repo recorded check |
| `pnpm run snapshot update\|check <id>` | `node src/cli.ts --snapshot` | record or compare one of your own sessions |
| `pnpm run baseline` / `baseline:update` | `node test/baseline.ts` | the machine-local ~30 MB recorded check |
| `pnpm run test` | `node scripts/test.mjs` | unit tests in an isolated cache, with a real-cache write guard |
| `pnpm run typecheck` / `typecheck:test` | `tsc` over src / tests | type check, no emit |
| `pnpm run verify` | typecheck + typecheck:test + test + golden | everything a fresh clone can run |
| `pnpm run verify:local` | `verify` then `baseline` | the above plus the machine-local baseline |
| `pnpm run build` | `node scripts/build.mjs` | bundle `dist/`; also runs on `prepare` |
| `pnpm run demo:failure` | `node scripts/failure-demo.mjs` | generate synthetic failed-export review artifacts |
| `pnpm run demo:diagnostics` | `node scripts/diagnostics-demo.mjs` | run injected-fault scenarios and record each diagnostic bundle |
| (no pnpm script yet) | `node scripts/check-prose.mjs [--ai [--model NAME]] [--fail] [--all] <file-or-folder...>` or `--stdin` | Advisory writing review that never edits files. `--stdin` checks chat replies and prose extracted from code. Dirty tracked files use changed lines by default. `--all` checks whole files. Every run starts with a header that names both writing-style files. The core file wins on conflict, and the reference adds examples. `--ai` sends both files and the selected prose to the model, then prints usage metadata. Automation runs use an isolated `COPILOT_HOME` under `temp-tool-output` and remove it afterward, so they don't write to the user's session store. The temporary home copies only the managed `config.json` needed for Copilot account lookup. Use `--keep-sessions` to keep that home for debugging. The kept home gets a `KEPT-FOR-DEBUGGING.txt` marker, so you delete it by hand. Before each run, the checker deletes temporary homes older than 24 hours that an interrupted run left behind, unless they carry that marker. Set `CCE_AUTOMATION_COPILOT_HOME` to choose an exact caller-owned home. It must be inside this project's `temp-tool-output` or the system temp folder. The checker refuses your real `~\.copilot`, because checker chats would then appear in your chat history. The default model is `gpt-6-luna`. `--model` accepts a catalog ID, a documented model name or a word in a model name. It also accepts case, hyphen and space variants. Unknown custom IDs pass through unchanged. When several names match, the checker picks the cheapest model. It uses the lowest sum of the documented default token rates. It prints the match count and the chosen model. Short names such as `haiku`, `haiku 5.5` and `claude haiku` resolve to the catalog entry. The model catalog records public token pricing and legacy premium multipliers. Account access and actual usage still come from Copilot CLI. With `--ai`, the model judges word choice in context. The checker prints word-list matches only when the AI review fails. The AI batch size is set per model in tokens by the `AI_*` constants in the script. Lower them for small or local models. The batch size starts at 2.75 characters per token and shrinks when a batch reports more tokens than expected. Small files share a call only when the mixed batch stays within 3 limits: file count, passage count and token count. It can hold at most 3 files, 50 passages and 25,000 estimated tokens. Larger files run alone and still split when the model's full token budget requires it. The AI call turns off Copilot CLI tools and session sync. The prompt sends each passage once, in a compact format, and splits passages too long for one batch. `--max-ai-credits N` (default 10) checks the spend before each new call. Copilot CLI's own `--max-ai-credits` flag rejects values below 30 credits, so the checker enforces its cap locally. The call that crosses the cap can still finish. The checker reports an unsent file in `uncovered=` and exits 2. A malformed finding from the model gets dropped. The checker counts it in the footer's `dropped=` field. A file skipped from a mixed call gets one solo retry. A final gap is an operational error with exit 2, not a clear result. Findings from completed calls still print. `--fail --ai` fails on deterministic recommendations and AI blockers. |

`pnpm run demo:failure` runs five synthetic Local and SDK verification failures using only the
committed fixtures. It writes the failed Markdown, warning header, console output, failure log,
non-deleting cleanup preview and a summary under
`temp-tool-output/failure-demo-<local timestamp>/`. It is for manual review and is not part of
`pnpm run verify`.

`pnpm run demo:diagnostics` shows what a diagnostic bundle gives you for each kind of fault. It runs 11 scenarios on synthetic chats through the real CLI:

- clean
- schema drift, as a warning and under `--strict`
- deleted paragraph
- unclosed fence
- deleted text or image companion
- unrecorded image
- truncated source line
- selector typo
- Local content loss

Each scenario states its expected exit code and bundle. A known gap expects today's behavior and is labelled with its gap number. The script exits 1 when any scenario differs, so a fixed gap shows up as a mismatch. Output goes to `temp-tool-output/diagnostics-demo-<local timestamp>/`, with one folder per scenario and a `scenario-summary.json`. It isn't part of `pnpm run verify`.

<a name="cli-sandbox"></a>**Run the CLI on a copied chat.** Both demos use [`scripts/lib/cli-sandbox.mjs`](scripts/lib/cli-sandbox.mjs). Reuse it for a new demo or probe rather than building a sandbox by hand. To set one up manually:

1. Point `HOME`, `USERPROFILE`, `APPDATA`, `XDG_CONFIG_HOME`, `COPILOT_HOME` and `CCE_CACHE_DIR` at folders inside the sandbox. Then nothing reads or writes your real chats or cache.
2. Put an agent chat's `events.jsonl` under `<COPILOT_HOME>/session-state/<id>/`.
3. Create `<user-data>/User/workspaceStorage/<any>/state.vscdb` with a `chat.ChatSessionStore.index` entry for the chat.
4. Pass `--user-data-root <user-data>` on every command. Without it, the CLI may search other VS Code roots on the machine.
5. Export with `--keep-source` if you'll run a saved-file `--verify` later. Without it, `--verify` exits 1 with "source copy was not kept".

The index key decides what else is required:

| Index key | Also needs |
| --- | --- |
| `copilotcli:/<id>` | Nothing else |
| `agent-host-copilotcli:/<id>` | `<user-data>/agentSessionData/<id>/session.db` |

⚠️ A missing or wrong index entry fails with "No Local chat session matching", even for an agent chat.

For commits in this repository, enable [the commit-message hook](.githooks/commit-msg) with `git config core.hooksPath .githooks`. It removes Copilot co-author trailers, keeps other authors and body text, and requires Node.js on `PATH`. The hook is tested through a real commit in a temporary repository.

The corpus runner snapshots its inputs before inventory or verification. Journals, SDK events and relevant metadata are copied into an isolated temporary tree. SQLite inputs, including workspace/global state, Agent Host metadata and SDK usage, use SQLite's backup API so WAL data is included. Each copy records its byte size and SHA-256. Report version 7 pairs run-local labels such as `S023` with a stable `sourceId`: the first 12 SHA-256 characters of the original absolute source path, normalized for separators and Windows case. Labels can change between runs. The identifier stays the same when the source grows or its capture moves, but changes if the original path moves. Original sources that change through run end are listed but their frozen results remain in totals. `--live` keeps the old behavior, which excludes changing sources. Use `--snapshot-dir <new-folder>` to keep the frozen inputs for later comparisons. These are per-file snapshots, not an atomic snapshot across all sessions or databases.

Single-chat exports capture the selected source before parsing. One incomplete final JSONL record is skipped with an archive notice; malformed earlier records still fail. The header reports a source that changed during capture, with the local copy time and UTC offset. Only the trimmed event log is kept. Its manifest records the untrimmed byte size and SHA-256 when trimming was needed, without a second `.recorded` file. These are per-file captures, not an atomic snapshot across the event log and usage transaction.

SDK selection reads live indexes and identity mappings without waiting for event logs to stop growing. The private capture contains that chat's event log, selected identity/index metadata and a small SQLite usage database. Usage extraction selects that backing session's rows, including child agents, in a read-only transaction. Unrelated sessions, tables and full state/catalog databases aren't copied. Event identity is checked on the fixed copy before export. A missing usage database keeps the existing event-usage fallback.

Local captures keep the journal, selected index metadata instead of the whole workspace database, supplementary resources, transcript and model catalog. They also keep the session/repo/user Markdown memories rendered in the archive, not unrelated memory subdirectories. Export provenance keeps original locations while replay reads captured bytes.

### Private source and listing caches

Set `CCE_CACHE_DIR` to override the shared root for captures, receipts, snapshot registrations and listing metadata. Never point it into native session storage. Cached native payloads are private and never become Markdown companions.

Listing metadata uses the single JSON file `listing-cache/metadata.json` under this root. It is not encrypted because it stores numbers, IDs, enums, timestamps, byte ranges and hashes, not prompt, response or title text. JSON keeps the small private cache easy to replace atomically and inspect during development. Prompt previews are rebuilt from validated byte ranges in the source file. `--no-cache` bypasses the listing cache without reading or writing it. `--clear-cache` removes the listing cache directory before continuing. A report manifest records cache hits, misses, incremental reads, writes and location. Corrupt or unknown cache records are discarded with a diagnostic.

| Platform | Default root |
|---|---|
| Windows | `%LOCALAPPDATA%\copilot-chat-exporter\cache` |
| macOS | `~/Library/Caches/copilot-chat-exporter/cache` |
| Linux | `$XDG_CACHE_HOME/copilot-chat-exporter/cache`, or `~/.cache/copilot-chat-exporter/cache` |

These defaults avoid the temporary directory. Manual removal or OS cache policies can still remove kept copies. `--cache` also reports old temporary cache and receipt folders without migrating or deleting them.

| Action | Source copy |
|---|---|
| Normal export | Checks persisted staged Markdown and linked companions before publication, then deletes the capture after a clean result |
| Normal export with verification warnings | Writes a private diagnostics pair, then deletes the capture and prints the freed size. `--keep-source-on-problem` keeps it |
| Export with `--keep-source` | Keeps the capture and adds a header notice |
| Export or `--verify <source>` with `--keep-source-on-problem` | Keeps the capture only after a warning, failure or exception, for later replay |
| Export verification fails or throws | Keeps a warning-marked `.verify-failed.md`, companions, diagnostic log, diagnostic bundle and a receipt; exits nonzero. Deletes the capture unless `--keep-source` or `--keep-source-on-problem` is set |
| `--verify <source>` | Checks a temporary capture and discards it. Warnings and failures write a diagnostic bundle. `--keep-source-on-problem` keeps the capture on a problem |
| `--verify <source> <export.md>` | Requires the exact kept capture and selector, never substitutes live data, and writes a sibling plain-English report |
| Normal export with diagnostics | Writes the archive, diagnostic bundle and sibling plain-English verification report |
| Clean normal export with `--explain` | Writes the normal archive plus a sibling plain-English verification report |
| Re-export to the same output | Removes the old capture and its receipt before installing the new receipt |

**Why problem runs delete the capture by default:** a frozen copy of a large chat can be 50 MiB or more, and you may not know it exists. The failed archive, failure log and diagnostic bundle stay, so you can still read what went wrong. Add `--keep-source-on-problem` when you want to replay the exact source later. If deletion fails, the console says so, and `--cache --clean` lists the leftover as abandoned.

Without `--keep-source`, a small receipt records that the source wasn't kept. Later file verification explains this and suggests re-exporting with `--keep-source`. A missing kept capture is a separate error. Kept captures have no automatic age expiry or size cap. Manual/OS removal can still make them unavailable.

```sh
node src/cli.ts <source> export.md --keep-source
node src/cli.ts --cache
node src/cli.ts --clean --older-than 7 --dry-run
node src/cli.ts --clean --older-than 7
node src/cli.ts --clean --older-than 7 --yes
node src/cli.ts --clean --include-corpus --yes
```

`--cache` reports sizes, creation times, affected exports and in-use status. It also reports abandoned captures and stale registrations. An abandoned capture wasn't kept, and the process that made it is gone. A crash or forced kill can cause this. A stale registration is a leftover record whose capture folder no longer exists. It holds no chat data. `--clean` offers both for deletion with the same preview and confirmation. It also lists failure logs directly under the cache's `failures` directory. `--clean` doesn't delete diagnostic tasks or manifests. It lists targets before doing anything. Deletion requires `--yes` or an interactive answer of `yes`/`y`; the prompt defaults to No. Without a terminal, the command lists and deletes nothing unless `--yes` is supplied. `--dry-run` always lists without deleting, even with `--yes`. Retained corpus snapshots are skipped unless `--include-corpus` is passed. `--older-than N` uses capture creation age and cached-log modification age in days. Cleanup rechecks the listed ownership identity and active readers before deleting a capture and its linked receipts. Cached logs are also rechecked against their preview identity. Symlinks/junctions, unknown directories and in-use captures are protected. Legacy snapshots without a registration aren't cleanup targets. Single-chat commands never remove a borrowed corpus snapshot. Failure logs beside exports and diagnostic bundles aren't cleanup targets.

Failed export verification exits nonzero with or without `--strict`, `--keep-source` or `--keep-source-on-problem`. It publishes `<name>.verify-failed.md` instead of the normal name, without replacing an earlier successful archive, even with `--overwrite`. The warning at the top lists failure reasons, category counts, up to five missing/partial text locations, and either the kept capture path or a note that the frozen source was removed. Additional locations are counted as "and N more". Artifact metadata and the log name the actual failed Markdown, including collision suffixes. Companions remain beside it with working relative links. Existing failures aren't replaced: collisions use `.verify-failed-1.md`, then increasing suffixes. A later successful export writes the normal name and reports older failed archives without deleting them. An incomplete trailing active-chat record alone isn't a failure.

Each failed export writes a private `failed-<sessionid>-YYMMDD_HHMMSS.log` beside the failed Markdown. The log and companion-folder timestamps both use local time. The log starts with a privacy warning followed by JSON, so the whole file isn't a JSON document. It contains check results, counts, errors, runtime/command details, source hash, capture location, exporter version and recorded VS Code/Copilot versions. Missing recorded versions say `unknown` or `not recorded`, never the current installation's version. The console reports a short failure summary, the first few missing locations and log path, not the full JSON report. Standalone `--verify` leaves supplied Markdown unchanged and writes failure logs under the configured cache's `failures` directory. Logs may contain session content through error messages or arguments. Credential redaction is best effort; review logs before sharing. If the failure log can't be written, the console reports the error, and the failed archive and receipt are still written (WI-043). A diagnostic bundle's evidence file is limited to 4 MiB. Past that limit, the longest texts keep their first 2,000 and last 500 characters plus their byte count and SHA-256, and the manifest records how many were shortened.

The diagnostic pair is separate from that redacted failure log. Its Markdown task supports local agentic triage. Its JSON manifest links the frozen capture plus selected schema and content evidence. Schema samples are structurally redacted. Content samples stay exact only for failed fidelity checks. Large evidence gets a restricted sibling folder with hashes. The pair is collision-safe and isn't uploaded.

Post-export verification reads the saved staging file and its linked companions from disk. Both Local and SDK reports identify that target as `file`; in-memory checks remain labelled `in-memory`.

Export provenance shows the package version beside the Git build identity. `pnpm run build` embeds `git describe --always --dirty` in both bundles; building requires Git metadata. Failure logs record both as `exporterVersion` and `exporterCommit`. Source-mode exports say `source (not built)` instead of claiming a build commit. **Export generated** uses local time with a UTC offset.

Tests, golden checks and baselines run under isolated cache roots and remove them afterward. The runner fails if the real default cache or legacy receipt/capture stores change. For selected tests, use `node scripts/test.mjs test/source-snapshot.test.ts test/cli.test.ts`, not bare `node --test`.

Local `--golden check` and `--golden update` write each synthetic archive into a unique `temp-tool-output/YYMMDD-HHmmss-local-golden-<suffix>/` folder. Successful operations remove their own archive, companions and run folder. A mismatch or error keeps that run and prints its absolute path. Older reports, `test/baseline/`, SDK golden candidates and ordinary exports aren't cleaned up.

Layer D verification fails on partial as well as absent text, even without `--strict`. Schema drift and early fence repairs remain additional strict checks. There are no approved partial-cause exceptions. A future exception needs a named cause and evidence for that individual piece, not an exemption for a whole category.

Flags without a dedicated script go through `export`:

```
pnpm run export --verify <sessionId> [renderedFile]
pnpm run export --verify --strict <sessionId>
pnpm run export --workspace-root <path> <sessionId>
pnpm run export --out-dir <path> <sessionId>
```

An existing archive destination is refused unless `--overwrite` is supplied. With no path, the file is named
`YYMMDD_slug_<idPrefix>.md` - dated by the session's first turn, not by the export - so
re-exporting a growing conversation targets the same archive; pass `--overwrite` to refresh it deliberately.

Chat export still writes Markdown. The listing-only `--format json|csv` options serialize the selected inventory, while `sessionToJson` below returns the full parsed chat model.

The output directory is the first of: `--out-dir`, `chatExport.outDir` in the workspace's
`package.json`, `outDir` in `.chatexportrc.json`, an existing `docs/chat-exports/`, then
`.copilot-chat-history/`. Add that last one to `.gitignore` if you do not want exports committed.

### From another program

```js
import { loadSession, renderSession, sessionToJson } from 'copilot-chat-exporter';

const loaded = await loadSession({ source: sessionId });
try {
  const markdown = renderSession(loaded, { outputPath, gitStatus, generatedAt });
  const data = sessionToJson(loaded);
} finally {
  await loaded.dispose();
}
```

Library callers release their temporary capture with `loaded.dispose()` after rendering/checking. Process exit also cleans unfinished temporary captures. Borrowed `snapshotCopy` inputs aren't deleted by `dispose()`.

`loadSession()` and `resolveSession()` no longer select an implicit current/newest session. Pass `source`, or explicitly pass `{ current: true, userDataRoot }`. UUID-based library calls and `listSessions({ userDataRoot })` resolve one root without prompting; ambiguity is an error. An exact Local journal path can be read independently of discovered installations.

Nothing under `src/` prints or exits except `cli.ts`, so every step above is callable in-process.
`outputPath`, `gitStatus` and `generatedAt` are passed in rather than read, which is what makes
two renders of the same parse byte-identical.

`sessionToJson` returns the parsed model as plain data: every turn, node, tool call and per-turn
scalar, plus the schema census, with the raw journal excluded. Nothing in this package calls it,
and it is deliberately not a CLI flag - it is untruncated, so a long session runs to tens of MB
because every tool output is embedded whole. Reach for it only if you are writing a program that
needs the contents.

## Concepts

Start here if you are going to change the code. VS Code's chat storage is undocumented, and the
vocabulary below is used throughout the source, the spec, and `docs/UPGRADING.md`.

### Design principles

Six rules shape this codebase. Each was learned here, not imported from a style guide.

**1. The input is not ours, and it will change.** VS Code owns the chat format, ships changes
without notice, and publishes no schema. Everything else follows from that: parse into our own
model at the boundary, keep an alarm for shapes we do not recognise, and record which version we
were last known to work against.

**2. Never change behaviour without a mechanical way to notice.** Save a copy of the output
*before* refactoring, so every later step is pass or fail instead of an argument about a
difference. That is what makes restructuring 2,400 lines safe to attempt at all.

**3. Silence is the failure mode that matters.** A crash is cheap - somebody sees it. Quietly
dropping content is expensive, because nobody finds out. Hence the kind census, the warning
printed inside the exported document itself, and a `--strict` exit code. That machinery
immediately found a recorded file deletion that every previous export had dropped in silence.

**4. Optimize for the next human, not for tidiness.** Files are sized to be read. A module that
exports one or two things costs a reader another file to open without giving them another idea
to understand, so it does not get its own file. There is no `utils.ts` - a bucket defined by size
has nothing in common, and becomes the drawer everything imports and nobody owns. Split when a
file actually hurts, and write down why.

The listing renderer is split by responsibility because detailed transcript identification would otherwise mix storage enrichment, terminal formatting and browser interaction. The console, basic HTML and detailed HTML share inventory grouping and selector rules, while retaining existing `listing.ts` imports. Detailed evidence, file-change parsing, relationships, styles and browser controls have separate modules and tests.

**5. Evidence over recall.** Never add a kind, an API, or a version number because it sounds
right. Fourteen names once sat on the suppression list purely from general knowledge of VS Code,
silently disarming the alarm built to catch them; the version marker shipped a wrong number for
the same reason. Verify against a real journal, then write it down.

**6. The tool is a guest in someone else's repository.** Zero runtime dependencies, nothing
hardcoded to the repo it grew up in, no writes to a project's root directory, and one folder that
can be copied out whole and still work.

### Where the data lives

Newcomer guide: [docs/CHAT-SESSION-LOCATIONS.md](docs/CHAT-SESSION-LOCATIONS.md).

VS Code keeps per-folder state under `workspaceStorage/<hash>/`, where `<hash>` identifies the
workspace, not the session:

```
workspaceStorage/<hash>/
  workspace.json                     names the folder this storage belongs to
  state.vscdb                        chat index; current GUI title keyed by session id
  chatSessions/<id>.jsonl            THE JOURNAL - definitive, this is what we parse
  GitHub.copilot-chat/
    chat-session-resources/<id>/     large tool-output bodies, keyed by toolCallId
    debug-logs/<id>/models.json      model id -> friendly name
    memory-tool/memories/<base64 id>/  memory and plan files
    transcripts/<id>.jsonl           A DIFFERENT SCHEMA - not the journal, see below
```

> **Trap:** `transcripts/<id>.jsonl` sits next to the journal and looks interchangeable. It is
> not. Passing it yields zero turns and silently overwrites a good export. Everything here parses
> `chatSessions/`.

Only `chatSessions/` is required. When `state.vscdb` or its chat index is unavailable, the title
falls back to the journal's latest root `customTitle`. The other four stores are best-effort
enrichment: VS Code rotates and empties `chat-session-resources/`, so nothing may depend on it
being present.

### Two terms you will see everywhere

**The parsed model.** VS Code's journal has its own shapes, which VS Code can change at any time.
So `session/` reads the journal once and converts it into shapes *this project* defines - a
`Session` holding `Turn`s holding `Node`s. Everything after that point works on those, never on
the raw journal. The benefit is simple: when VS Code changes, the change stops at the parser
instead of spreading into everything that draws the page.

**A recorded check.** Before changing anything, the export is run once and its output saved. Any
later change is compared against that saved copy, byte for byte. There are two: `golden` (a small
made-up session, kept in the repo) and `baseline` (a large real session, about 30 MB, kept only on
this machine).

> These only tell you the output *changed*. They cannot tell you the new output is *right*. So
> when you change something on purpose they are meant to fail, and the only safe move is to read
> the reported difference and confirm it is what you intended. Saving a new copy without reading
> the difference is how a bug becomes the expected result forever.

### Glossary

The distinction that causes the most confusion is which side of the pipeline a term belongs to.
A **turn** is an input concept; a **section** is an output concept. They are unrelated.

Side: `input` = VS Code's format, `parsed` = our own model, `output` = the Markdown document,
`verify` = the checking machinery.

| Term | Side | Meaning |
|---|---|---|
| journal | input | `chatSessions/<id>.jsonl`. The definitive record of a conversation |
| delta record | input | One line of the journal. `kind 0` = full snapshot, `1` = set value at a path, `2` = append at a path |
| request | input | One user prompt plus everything the assistant did in reply |
| response item | input | One entry in `request.response[]` |
| **kind** | input | The field that says what a response item is. **The part most likely to change between VS Code versions** |
| toolSpecificData | input | Per-tool payload hanging off a tool call: terminal output, todo list, subagent detail |
| resource | input | A large tool output stored out-of-band under `chat-session-resources/` |
| **turn** | parsed | A parsed request: prompt, ordered body nodes, cost, model, timing |
| **node** | parsed | One element of a turn's body. Five kinds: `text`, `think`, `ref`, `edit`, `tool` |
| tool call | parsed | A `toolInvocationSerialized`, deduplicated by `toolCallId` - the journal re-emits one per status change |
| **section** | output | One of the top-level `##` regions of the produced Markdown document |
| census | verify | Tally of kinds seen against kinds handled - the schema-drift alarm |
| recorded check | verify | A saved copy of a known-good export, compared byte for byte to catch unintended change |

### The pipeline

```mermaid
flowchart LR
  A["journal<br/>.jsonl"] --> B["replay mutations<br/>kind 0/1/2/3"]
  B --> C["requests[]"]
  C --> D["flatten<br/>nested arrays +<br/>numeric splice keys"]
  D --> E["classify<br/>per response item"]
  E --> F["turns + nodes<br/>(the parsed model)"]
  F --> G["Markdown"]
  F --> H["JSON<br/>(API only)"]
  F --> I["verify<br/>A / B / C + census"]
```

Flattening is not optional. A `response[]` contains nested arrays and numeric-keyed splice
objects such as `{"0": ...}`; skipping that step makes most tool calls disappear - an early
version reported 72 tool calls where the session had over 400.

### Which module owns what

Mapped at module level, so it survives ordinary refactoring. `docs/UPGRADING.md` has the
function-level detail you need while actually patching.

| Concern | Module |
|---|---|
| Storage discovery, workspace root, output path, git | `src/host.ts` |
| Finding, listing and resolving a session | `src/session/locate.ts` |
| Inventory grouping, selectors and shared listing counters | [src/session/listing-model.ts](src/session/listing-model.ts) |
| Compact console inventory | [src/session/console-listing.ts](src/session/console-listing.ts) |
| Basic offline HTML inventory | [src/session/basic-listing.ts](src/session/basic-listing.ts) |
| Report date formatting and detailed turn-preview rules | [src/session/listing-preview.ts](src/session/listing-preview.ts) |
| Listing renderer compatibility entry | [src/session/listing.ts](src/session/listing.ts) |
| Detailed read-only evidence and contracts | [src/session/listing-evidence.ts](src/session/listing-evidence.ts), [listing-evidence-types.ts](src/session/listing-evidence-types.ts) |
| Historical tool changes and marker estimates | [src/session/listing-edits.ts](src/session/listing-edits.ts) |
| Recorded and best-effort relationships | [src/session/listing-relationships.ts](src/session/listing-relationships.ts) |
| Detailed offline HTML, styles and controller | [src/session/detailed-listing.ts](src/session/detailed-listing.ts), [detailed-listing-styles.ts](src/session/detailed-listing-styles.ts), [detailed-listing-controller.ts](src/session/detailed-listing-controller.ts) |
| Journal reading, delta replay, and the kind census | `src/session/journal.ts` |
| **Response item → node. Kinds live here** | `src/session/classify.ts` |
| Resources, memory files, versions, model names | `src/session/enrich.ts` |
| The parsed model itself | `src/types.ts` |
| Markdown output, one tool call up to the whole page | `src/markdown.ts` |
| The three checks | `src/verify/layers.ts` |
| The recorded checks and what a comparison ignores | `src/verify/golden.ts` |
| Load-then-render pipeline, and the parsed model as data | `src/index.ts` |
| Command-line flags and their usage messages | `src/args.ts` |
| Orchestration, and printing every report | `src/cli.ts` |

Everything above computes; only `src/cli.ts` prints. That is the line to hold when adding
anything: a function that reaches for `console.log` belongs in `cli.ts`, and one that does not
belongs in a module where a test can call it.

### When VS Code or Copilot changes

**You edit `classifyNode`.** Everything after it reads the parsed model and is unaffected. The
full procedure - diagnosing, deciding which of the three kind lists a new name belongs in, and
re-saving the recorded exports without destroying them - is in
[docs/UPGRADING.md](docs/UPGRADING.md).

## Layout

| Path | What |
|---|---|
| `src/cli.ts` | the entry point: arguments, orchestration, and printing every report |
| `src/args.ts` | what the user asked for: pure, so a test can ask it without running the tool |
| `src/index.ts` | the importable API: load a session, render it, or take the parsed model as data |
| `src/types.ts` | the parsed model: `Session`, `Turn`, `Node`. Start here |
| `src/text.ts` | colours, indents, and every value-to-string helper |
| `src/host.ts` | everything machine-specific: VS Code storage paths, workspace root, output location, git |
| `src/session/` | reading the journal: `locate`, `journal`, `classify`, `enrich` |
| `src/markdown.ts` | turning parsed turns into the Markdown document |
| `src/verify/layers.ts` | the three checks: journal vs parse, parse vs journal, parse vs rendered file |
| `src/verify/golden.ts` | the recorded checks: saved digest, saved copy, and what a comparison ignores |
| `docs/SPEC.md` | the contract: data sources, document layout, visual design, verification |
| `docs/CHAT-SESSION-LOCATIONS.md` | newcomer guide to where chat sessions live, why copies exist and what the statuses mean |
| `docs/CHAT-SESSION-SCHEMA.md` | visual guide to the observed journal tree, official source evidence, and schema-change workflow |
| `docs/UPGRADING.md` | **what to do when VS Code or Copilot changes the format** |
| `docs/BUILD-PROMPT.md` | rebuild or port the exporter from the spec |
| `docs/MIGRATION-PLAN.md` | target shape, portability rules, and the traps found extracting this |
| `skill/SKILL.md` | Copilot skill; copy into a host repo's `.github/skills/export-chat/` |
| `test/text.test.ts` | unit tests for `src/text.ts` |
| `test/host.test.ts` | unit tests for `src/host.ts` |
| `test/locate.test.ts` | unit tests for `src/session/locate.ts` |
| `test/classify.test.ts` | one test per handled journal kind |
| `test/enrich.test.ts` | unit tests for the optional stores beside the journal |
| `test/markdown.test.ts` | unit tests for the renderer |
| `test/verify.test.ts` | unit tests for the three checks and the recorded ones |
| `test/args.test.ts` | unit tests for command-line parsing |
| `test/index.test.ts` | unit tests for the pipeline, the document, and `sessionToJson` |
| `test/fixtures/golden/` | the saved small session, its digest, and its expected output |
| `ci/gitlab-ci.yml` | opt-in CI job for a GitLab host; inert until a pipeline includes it |
| `ci/github-workflow.yml` | opt-in GitHub CI template; copy to `.github/workflows/` to enable it |
| `test/snapshots/` | digests of your own sessions, from `--snapshot update` (gitignored) |
| `test/baseline/` | generated exports (gitignored) |
| `test/baseline.ts` | replays one frozen real session and compares it to the saved copy |

## Verification

One command runs everything a fresh clone can run:

```
pnpm run verify         # typecheck (src + tests), unit tests, golden
pnpm run verify:local   # the above plus the machine-local baseline
```

Or individually, cheapest first:

```
pnpm run typecheck   # catches a missing binding in seconds
pnpm run test        # unit tests
pnpm run golden      # small made-up session, kept in the repo
pnpm run baseline    # large real session, this machine only
```

The type check must report zero. It is the first gate because it catches a missing binding in
seconds, which neither byte comparison can: both pass an explicit path, so a broken argument
branch short-circuits before it runs.

The last two compare against a saved copy, so they prove "nothing changed", never "this is
correct". They lock in current behavior, bugs included, and they only exercise the paths their
two sessions happen to take - a bug on any other path passes them both.

`--snapshot` is the answer to that last part. It records the *shape* of any session you have -
how many turns, how many thoughts per turn, which tool calls ran and in what order, which files
were touched, and the kind census - with prompts and answers stored as hashes rather than text.
A few KB even for a long conversation. So you can point the same before-and-after comparison at a
conversation containing something neither committed session has:

```
pnpm run snapshot update <sessionId>   # record it
# ...change the code...
pnpm run snapshot check <sessionId>    # see what moved
```

A failure names the field and the turn, so a newly handled node kind shows up as
`census.unhandled` emptying and the specific turns that gained content. Snapshots live in
`test/snapshots/` and are gitignored: they name a session that only exists in your VS Code
storage.

Two things to know. Snapshot conversations you have finished, not ones you are still in - VS Code
keeps appending to a live session's journal, so a later check would report drift from the new
turns rather than from your code. And a snapshot never announces a schema change by itself; the
census does that. [docs/UPGRADING.md](docs/UPGRADING.md) has the full loop.

Neither committed check would notice VS Code renaming a journal node kind, because both compare
the export against itself. `--verify` therefore also prints a **schema census**: every
response-item kind seen, which ones this build handles, and which produced no output. An unknown
kind means content is being dropped in silence; it is reported in the census, surfaced as a
warning inside the exported document, and fails the run under `--strict`.

The golden pair is small and kept in the repo, so it is the one CI can run. The baseline is a
~30 MB verbatim copy of a real workspace-storage session and is gitignored; the capture command
that recreates it is documented at the top of `test/baseline.ts`.

The golden fixture is hand-authored, but its *shapes* were transcribed from real journal nodes,
and its coverage is checked rather than assumed: every response kind and tool payload kind that a
real 72-turn session produces also appears in the fixture. Compare the two census blocks after any
change to that claim.

`ci/` holds two ready-to-enable jobs, one per host. Neither is active where you found it.

```yaml
# GitLab, while this package is a workspace member of another repo - add to its .gitlab-ci.yml:
include:
  - local: /tools/copilot-chat-exporter/ci/gitlab-ci.yml
```

```sh
# GitHub, once this package is its own repository:
cp ci/github-workflow.yml .github/workflows/verify.yml
```

Both run `pnpm run verify`, never `verify:local`, because no runner has the machine-local fixture.
The GitHub one runs a ubuntu/windows matrix: the recorded checks compare bytes and have only ever
been produced on Windows, so that matrix is what turns "machine-independent" from a claim into a
result.

Output is machine-independent: number formatting and sort order are pinned to `en-US`, and paths
resolve against the session's own workspace, so both checks pass from any working directory.

## Portability notes

The workspace root used for file links, line counts, and `git status` is read from the session's own
`workspaceStorage/<hash>/workspace.json`, so the tool is correct at any install depth and when
exporting a session that belongs to a different workspace than the one you are standing in. Override
with `--workspace-root <path>`.
