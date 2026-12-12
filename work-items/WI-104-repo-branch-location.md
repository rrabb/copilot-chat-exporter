# WI-104 Show repository, branch and folder status

## Spec

Every listing view keeps the chat source separate from the recorded project folder.

- Read SDK repository fields from `workspace.yaml`.
- Fall back to `session.start.data.context` for missing SDK fields.
- Show repository, host, branch, Git root and head commit in cleanup cards, table detail, `--info`, JSON and HTML details.
- Keep the recorded folder path when it is missing.
- Classify the folder as `exists`, `gone · worktree`, `gone` or `?`.
- Show `exportable: yes` only after the source log parses.
- Keep cleanup category membership unchanged.

`possible-orphaned-chat` keeps its category code, but the review presentation splits it into:

- `worktree removed`: the folder is gone and classified as a worktree, or the folder is gone and the repository is known.
- `possibly orphaned`: all other rows.

Presentation can reorder those groups. Row numbers keep the original category order so `--only` and `--exclude` stay stable.

## Implementation notes

`workspace.yaml` wins over `session.start` for each field. The fallback accepts the observed camel-case and snake-case context keys.

The worktree classifier uses conservative evidence:

1. A missing path is below a `*.worktrees` folder.
2. The final branch segment matches the recorded folder or Git root basename.

The classifier doesn't scan the disk for another clone. That search is deferred because it needs repository identity, trust and performance rules.

Local chat journals were checked in the real data scan. No journal used the repository, host, branch, Git root or commit fields. Copilot app rows continue to use their recorded project name, path and branch.

`workspace.yaml:client_name` records the last client that opened a chat. It does not prove which client created it. The implementation no longer writes that value to `createdByClient`. It supplies `lastUsedByClient` when `last_client_name` is absent. This change removes the previous origin inference. The legacy JSON field names stay for compatibility.

## Real-data evidence

Observed on `261211-2018` with chat prefix `bf8cf05a…`:

- Repository: `rrabb/copilot-chat-exporter`.
- Branch: `agents/small-fixes-261210`.
- Host: `github.com`.
- Folder: missing under a `*.worktrees` directory.
- Classification: `gone · worktree`.
- Source parse and `--info`: exportable.
- Actual export: 402,812 bytes and 10 turns.

The export used the exact `sdk-folder:/` selector and wrote only under `temp-tool-output`. User chat data remained read-only.

## Validation

- Synthetic `workspace.yaml` repository and branch fields.
- Synthetic `session.start` context fallback.
- Missing worktree classification.
- Cleanup and normal listing JSON fields.
- Possible-orphaned subgroup counts, sizes, labels and stable row numbers.
- Last-opened client labels in cleanup, `--info`, JSON evidence and HTML.
- Source-group evidence appears after rows in card and table modes.
- `--info` project, folder and exportability text.
- Both typechecks.
- Focused tests pass.
- Full `node scripts/test.mjs` passed on 261211 and 261212.

## Deferred

- Search for another local clone of a known repository.
