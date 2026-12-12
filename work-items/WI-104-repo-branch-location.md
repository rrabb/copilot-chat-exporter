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

## Implementation notes

`workspace.yaml` wins over `session.start` for each field. The fallback accepts the observed camel-case and snake-case context keys.

The worktree classifier uses conservative evidence:

1. A missing path is below a `*.worktrees` folder.
2. The final branch segment matches the recorded folder or Git root basename.

The classifier doesn't scan the disk for another clone. That search is deferred because it needs repository identity, trust and performance rules.

Local chat journals were checked in the real data scan. No journal used the repository, host, branch, Git root or commit fields. Copilot app rows continue to use their recorded project name, path and branch.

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
- `--info` project, folder and exportability text.
- Both typechecks.
- Focused tests pass.
- Full `node scripts/test.mjs` passed on 261211.

## Deferred

- Search for another local clone of a known repository.
