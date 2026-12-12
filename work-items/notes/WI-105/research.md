# WI-105 research: cloud, remote and synced Copilot sessions (261211)

Sources: microsoft/vscode main (`ecdea5e3`), microsoft/vscode-copilot-chat 0.44.0 (`5863f5a`), `@vscode/copilot-api` 0.5.2, github/copilot-cli changelog 1.0.125, docs.github.com, and read-only local counts. The research subagent read these. The coordinator checked only the local counts and the summary.

## Summary

| Kind | Conversation lives | IDs | Links to | Local trace | Third-party fetch |
| --- | --- | --- | --- | --- | --- |
| VS Code Local | workspaceStorage `chatSessions` | session id | workspace folder | full | files |
| Agent Host / CLI / SDK / Copilot app | `~/.copilot/session-state/<uuid>` | uuid | `cwd`, `git_root`, `repository`, `branch` | full | files |
| Cloud agent (`copilot-cloud-agent`) | GitHub only | PR number (URI path), session id, job id | repo + PR | list entry only (`agentSessions.model.cache`) | public preview REST (metadata); logs only via undocumented CAPI |
| Cloud sandbox (`cloud-sandbox-task`) | GitHub | task id | repo (inferred) | list entry only | Task API (inferred) |
| Synced CLI/app session | local + view-only copy on github.com | same uuid (inferred) | repo or "no repository" | local folder is the source | n/a |
| Remote agent host (`remote-{authority}-…`) | remote machine | uuid on that host | host workspace | list entry only | via that host only |
| github.com Copilot Chat, mobile | GitHub | not found | not found | none | not found |

## Key facts

- VS Code session types (`chatSessionsService.ts` `SessionType`): `local`, `copilotcli`, `copilot-cloud-agent`, `cloud-automation-run`, `cloud-sandbox`, `agent-host-copilotcli`, `agent-host-claude`, `agent-host-codex`, `openai-codex`, `copilot-growth`. Remote agent hosts use `remote-{sanitizedAuthority}-{provider}`. The cloud sandbox scheme is `cloud-sandbox-task`.
- VS Code stores the session list per workspace in `state.vscdb` key `agentSessions.model.cache` (`agentSessionsModel.ts:1294-1332`): providerType, resource, label, timing, metadata, archived. It holds no conversation content.
- Cloud agent logs are fetched on demand from CAPI `GET https://api.githubcopilot.com/agents/sessions/{id}/logs` (undocumented). The public REST API [agent-tasks](https://docs.github.com/en/rest/agent-tasks/agent-tasks) (preview, `X-GitHub-Api-Version: 2026-03-10`) returns task metadata (state, repo, PR/branch artifacts, session prompts, model), not the full log. Auth: fine-grained PAT with "Agent tasks" read permission.
- `client_name` allow-list: `vscode`, `vscode-agent-host`, `github/cli`, `github/autopilot` (`microsoft/vscode:src/vs/platform/agentHost/AGENTS.md`). It records the last client, not the creator.
- CLI and Copilot app sessions sync to github.com as view-only copies by default (docs `session-data`; `remoteExport`, `--sync-session`). `/remote on` makes them steerable (`remoteSteerable`).

## This machine (read-only counts)

- `session-state`: 164 folders, 158 with `workspace.yaml`. `client_name`: vscode-agent-host 97, github/autopilot 39, github/cli 16, vscode 2, absent 4. `repository`/`host_type: github` on 82. `cwd` present on all 158.
- `agentSessions.model.cache` across 41 workspaces: agent-host-copilotcli 480, local 79, **cloud-sandbox-task 9**, copilotcli 3. No `copilot-cloud-agent` or `remote-*`.

## Proposed location taxonomy

| Location | Rule | Reliability |
| --- | --- | --- |
| local-folder | `cwd` exists, no `git_root` | verified fields |
| local-repo | `cwd` and `git_root` exist | verified |
| worktree | `cwd` under `*.worktrees`, or git worktree `.git` file | inferred |
| repo-only | `repository` set, `cwd` missing on disk | inferred |
| no-workspace | no `cwd`, no `repository` | 0 cases here |
| cloud-github | providerType `copilot-cloud-agent`, `cloud-sandbox-task`, `cloud-automation-run` | list entry only |
| remote-host | providerType `remote-*` or `vscode-remote:` URI | partial |

Synced-to-github.com is a flag, not a location. It's not reliably detectable locally.

## Not detectable locally

Cloud conversation bodies, github.com chat, mobile sessions, remote-host bodies, original creator, and whether a session was synced.

## Risks

CAPI and `cmc_internal` endpoints are undocumented. The public REST API is a preview. Worktree detection and the cloud-sandbox-to-Task API mapping are inferred.
