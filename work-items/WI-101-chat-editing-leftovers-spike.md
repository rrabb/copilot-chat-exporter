# WI-101: Chat-editing leftovers spike

## At a glance

- **Goal:** decide whether Local `chatEditingSessions` folders can safely appear in cleanup review.
- **Answer:** classify them as report-only orphan candidates, not as proven empty or safe to delete.
- **Observed 261210:** 358 folders, 358 `state.json` files, 6,389 content files and 167,143,061 regular-file bytes.
- **Live-store drift:** WI-099 observed 357 folders and 167,142,583 bytes. The read-only scan found one more folder and 478 more bytes.
- **Classification:** 76 linked live chats, 12 linked empty chats, 265 recorded orphans and 5 unknown.
- **Main risk:** 73 orphan folders hold 4,379,911 bytes of restorable edit state. They aren't current chats, but the history isn't empty.
- **Recommendation:** add `orphaned-chat-editing-state` to `--review-cleanup`. Keep it report-only first.
- **Follow-on:** WI-100 may quarantine it later. It must require VS Code to be closed, recheck the evidence and support restore.
- **Effort:** M because correctness needs schema checks, race handling, reversible output and focused tests.

## Original goal

Determine whether the Local VS Code folders under `%APPDATA%\Code\User\workspaceStorage\<workspace-hash>\chatEditingSessions\<sessionId>\` can be classified as leftovers without risking chat edit history or undo data.

The spike is read-only. It doesn't change source data or product code.

## Done when

1. Verify the folder layout, state versions and field structure.
2. Map every folder to Local chat evidence in the same workspace-storage folder.
3. Count folders and regular-file bytes by class.
4. Explain the VS Code write, restore and delete lifecycle from source.
5. State the risk of removing a folder while VS Code is closed or open.
6. Recommend a cleanup category and an evidence rule.

## Findings and outcomes

### Scan method and layout

**Observed here:** a read-only Node probe scanned all immediate children under `%APPDATA%\Code\User\workspaceStorage`.

The exact layout is:

```text
%APPDATA%\Code\User\workspaceStorage\
  <workspace-hash>\
    chatEditingSessions\
      <sessionId>\
        state.json
        contents\
          <content-hash>
```

Each of the 358 session folders had one `state.json` and one `contents` directory. The probe counted 6,389 regular files under `contents`.

The current scan totals differ from the WI-099 baseline:

| Scan | Folders | `state.json` | Content files | Regular-file bytes |
| --- | ---: | ---: | ---: | ---: |
| WI-099 baseline | 357 | 357 | 6,389 | 167,142,583 |
| WI-101 scan | 358 | 358 | 6,389 | 167,143,061 |

**Evidence limit:** VS Code was open, so these stores aren't a frozen corpus. The counts describe the scan point only.

### `state.json` schema census

No sampled or scanned state file was malformed.

| Version | Count | Observed top-level fields |
| --- | ---: | --- |
| 1 | 2 | `version`, `sessionId`, `initialFileContents`, `recentSnapshot`, `linearHistory`, `linearHistoryIndex` |
| 2, modern | 348 | `version`, `initialFileContents`, `recentSnapshot`, `timeline` |
| 2, legacy fields | 7 | Version 1 fields, but `version` is `2` |
| 2, legacy plus pending snapshot | 1 | Version 1 fields, plus `pendingSnapshot` |

VS Code's current storage source accepts versions 1 and 2 and writes version 2.

The version 2 `timeline` in 348 files contains:

- `operations`
- `fileBaselines`
- `checkpoints`
- `epochCounter`
- `currentEpoch`

Every `recentSnapshot` has `entries`. The two version 1 files also have `workingSet`.

Across 724 recent-snapshot entries, the field set was:

| Field | Meaning from VS Code source |
| --- | --- |
| `resource` | Serialized file URI |
| `languageId` | Language identifier used to restore an editor model |
| `originalHash` | Hash file for the original content |
| `currentHash` | Hash file for the current content |
| `state` | Modified, accepted or rejected state |
| `snapshotUri` | URI for the snapshot editor |
| `telemetryInfo` | Request and edit metadata |
| `isDeleted` | Optional deleted-file marker, seen on 8 entries |

`initialFileContents` is an array of URI and content-hash pairs. The `contents` files hold the referenced text under hash names.

The report doesn't include URIs, hashes, prompts, file paths or file bodies. Those values are private user data.

### Mapping to Local chats

The probe used the same storage rules as this repo's Local inventory:

1. Use only the exact workspace-storage folder that owns the editing folder.
2. Check `chatSessions\<sessionId>.jsonl`.
3. If a journal exists, replay it with the exporter parser.
4. If it has final requests, pending requests or pending edits, call it live. If it has none, call it empty.
5. If the journal is absent, read `state.vscdb` in read-only mode.
6. If the `chat.ChatSessionStore.index` entry is also absent, call the folder orphaned.
7. If the index has the ID but the journal is absent, call it unknown.
8. Treat a read, parse or database error as unknown.

| Class | Folders | Bytes | Restorable-state folders | Restorable-state bytes |
| --- | ---: | ---: | ---: | ---: |
| Chat exists and live | 76 | 134,380,898 | 71 | 134,379,368 |
| Chat exists but empty | 12 | 3,672 | 0 | 0 |
| Chat missing, orphan | 265 | 4,438,489 | 73 | 4,379,911 |
| Unknown, index-only chat | 5 | 28,320,002 | 4 | 28,319,696 |
| **Total** | **358** | **167,143,061** | **148** | **167,078,975** |

The 192 other orphan folders passed VS Code's "nothing restorable" test: no initial content, no recent entries, no timeline operations or file baselines and no request checkpoint.

### VS Code lifecycle

**Inferred from source at commit `d3d177edbd8fdd9887bcf2bbf8355c988cdf8082`:**

- [`chatEditingSessionStorage.ts`](https://github.com/microsoft/vscode/blob/d3d177edbd8fdd9887bcf2bbf8355c988cdf8082/src/vs/workbench/contrib/chat/browser/chatEditing/chatEditingSessionStorage.ts) builds the path from the workspace ID and chat-session storage key.
- `storeState` writes content by hash, then writes `state.json`.
- If state is empty, `storeState` calls `clearState` instead of leaving a folder.
- `clearState` deletes the session folder recursively.
- [`chatEditingSession.ts`](https://github.com/microsoft/vscode/blob/d3d177edbd8fdd9887bcf2bbf8355c988cdf8082/src/vs/workbench/contrib/chat/browser/chatEditing/chatEditingSession.ts) calls `restoreState` when an editing session starts.
- A restore loads hashes from `contents`, rebuilds entries and restores modified files from the recent snapshot.
- The timeline keeps the data used for checkpoints, undo and redo.
- `stop()` writes state. It clears the folder only when its caller passes `true`.
- [`chatEditingServiceImpl.ts`](https://github.com/microsoft/vscode/blob/d3d177edbd8fdd9887bcf2bbf8355c988cdf8082/src/vs/workbench/contrib/chat/browser/chatEditing/chatEditingServiceImpl.ts) writes global editing sessions before VS Code saves state.
- That service also listens for chat disposal and calls `stop()` without `true`.

[`chatServiceImpl.ts`](https://github.com/microsoft/vscode/blob/d3d177edbd8fdd9887bcf2bbf8355c988cdf8082/src/vs/workbench/contrib/chat/common/chatService/chatServiceImpl.ts) shows the clear path:

1. Delete the Local journal from `ChatSessionStore`.
2. Mark an open model deleted.
3. Fire `onDidDisposeSession` with reason `cleared`.

The editing service doesn't inspect that reason. It saves the editing state without clearing it.

No in-tree production caller of `stop(true)` was found in the current source search. The source does not scan `chatEditingSessions` for orphan folders during normal startup.

[Commit `52a9a2e5`](https://github.com/microsoft/vscode/commit/52a9a2e5fbb169879b43a716c5b39e789c370ae0), dated 261113, added the empty-state check. Its message explains that older code wrote a folder for every editing session and nothing removed no-edit folders. That explains how empty state remains today when no later `storeState` call reaches it.

[Commit `3f93f7b3`](https://github.com/microsoft/vscode/commit/3f93f7b3fb61097b0acd412329e816d215c64758) moved session storage to its own file and added the versioned persistence tests.

### Can VS Code still use an orphan?

Not by itself.

VS Code restores editing state after it has a `chatSessionResource`. Current source doesn't enumerate orphan editing folders and attach them to another chat.

The data is still usable if an exact session resource with the same ID appears later in that same workspace. Then VS Code can restore the recent snapshot and timeline. Modified entries may be written back to disk during that restore.

This means "no current chat mapping" is recorded evidence. It doesn't prove the edit history is worthless.

### Removal risk

| Timing | What can break | Risk |
| --- | --- | --- |
| VS Code closed | No code currently reads the folder. Workspace files stay unchanged. The user loses saved diffs, checkpoints, undo and redo for that ID. | Medium for recorded orphans with restorable state. Low for proved-empty state, if the mapping recheck stays exact |
| VS Code open | A chat can exist in memory before its journal or index update reaches disk. VS Code can also be writing or restoring the folder. Removing it can race a save or restore | High. Do not quarantine or delete |

The 73 restorable orphan folders hold 4,379,911 bytes. A cleanup tool should treat those as history loss, even though their chats are currently missing.

## Recommendation

**Add `orphaned-chat-editing-state` as a report-only cleanup category.**

Do this for review value, not because every candidate is safe to delete. A user can see that VS Code left a chat-editing store without a matching Local journal or index entry.

For each row, report:

- workspace-storage evidence locator
- editing folder bytes
- state version
- restorable or no-restorable-state
- matching journal result
- matching index result
- evidence confidence
- scan time
- any read diagnostic

**Don't add automatic deletion.** A later WI-100 step can move a candidate into dated quarantine only after the checks below.

### Evidence rule for `recorded` confidence

Mark an editing folder `orphaned-chat-editing-state` with `recorded` confidence only when all checks pass:

1. The parent layout is exactly `workspaceStorage\<workspace-hash>\chatEditingSessions\<uuid>\`.
2. `state.json` parses as a supported object with version 1 or 2.
3. The scanner can enumerate `contents` without a read error.
4. The exact `chatSessions\<uuid>.jsonl` path is absent.
5. `state.vscdb` is readable in the same workspace-storage folder.
6. Its version 1 chat index parses, and the exact ID isn't present.
7. A second immediate rescan returns the same result and the folder metadata hasn't changed.
8. No VS Code process is running before WI-100 moves the folder.

Everything else is `unknown`.

The five index-only folders or journal read errors must not become orphans. Cross-workspace matches must not count.

### Why not drop

Dropping loses a measured 4.44 MB category that explains 265 stale folder records. Report-only output is low risk.

The strongest case to drop is the private format and 73 folders with restorable state. That concern blocks deletion, but not a strict, reversible review category.

### Effort

| Phase | Effort | Scope |
| --- | --- | --- |
| Report-only category in `--review-cleanup` | S | Scanner, schema census, counts, bytes and diagnostics |
| WI-100 quarantine integration | M | Closed-app gate, recheck, manifest, move, restore and tests |
| Full recommendation, end to end | M | Both phases with source-version fixtures |

## Decisions and tradeoffs

| Option | Pros | Cons | Decision |
| --- | --- | --- | --- |
| Drop the category | Avoids private-state cleanup work | Hides 265 measured orphan records and 4.44 MB of state | Reject |
| Delete matched orphans | Frees bytes directly | Loses restorable history and is unsafe while open | Reject |
| Report, then quarantine | Shows evidence, keeps recovery and fits WI-100 | Needs process and race checks | Recommend |

## Evidence and limits

- Scratch scanner: `temp-tool-output\261210-wi101\scan.mts`
- Scratch output: `temp-tool-output\261210-wi101\scan.json`
- Repo inventory source: `src\session\inventory.ts` and `src\session\journal-files.ts`
- Local parse source: `src\session\journal.ts`
- The scan read live source stores. It changed no files.
- Counts may drift while VS Code is open.
- The five index-only cases weren't treated as orphans.
- The repo parser proves Local journal liveness. VS Code's private editing format remains versioned and can change.
- Microsoft source labels above are **inferred from source**, not a documented storage API.

## Decision 261210

Closed as researched, not built. Real leftovers are 265 folders and 4.4 MB; 134 MB belongs to live chats and removing it would lose their edit history. A medium-effort category isn't worth 4.4 MB. Revisit if leftovers pass ~100 MB (Inbox).
