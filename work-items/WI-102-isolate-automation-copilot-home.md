# WI-102: Isolate automation Copilot home

## At a glance

- **Goal:** keep project automation from adding folders to the user's Copilot session store.
- **Mechanism:** set `COPILOT_HOME` before each Copilot CLI process starts.
- **Default home:** one temporary folder under `temp-tool-output/copilot-automation/`.
- **Cleanup:** remove the whole temporary home when the run ends.
- **Debug:** `--keep-sessions` keeps session folders and removes the copied auth config.
- **Override:** `CCE_AUTOMATION_COPILOT_HOME` selects an exact shared home. Since 261214 (WI-107) it must sit inside `temp-tool-output` or the system temp folder, and never be the real `~\.copilot`.
- **Stale sweep:** since 261214 (WI-107), each run deletes `home-*` folders older than 24 hours, except ones marked by `--keep-sessions`.
- **Auth:** copy only the managed `config.json`, which records the active login used with the system credential store.
- **Cloud history:** AI runs add `--sync-session=off`.
- **Fallback:** token environment variables or the project-specific home override support machines without keychain auth.
- **Next step:** review and accept the count-isolation check and auth evidence.

## Original goal

Project scripts must not add one-shot SDK sessions to `%USERPROFILE%\.copilot\session-state`.

## Done when

| # | Outcome |
| --- | --- |
| 1 | The prose checker gives every Copilot CLI process an isolated `COPILOT_HOME` |
| 2 | The WI-060 benchmark uses the same shared helper |
| 3 | The temporary home is removed after success and failure |
| 4 | `--keep-sessions` keeps it for debugging |
| 5 | `CCE_AUTOMATION_COPILOT_HOME` selects a caller-owned exact home |
| 6 | Unit tests use stubbed spawn calls and assert the child environment |
| 7 | One minimal real AI check leaves the user's folder count unchanged |
| 8 | README explains the isolation and override |

## Callers found

| Caller | Route to Copilot | Change |
| --- | --- | --- |
| `scripts/check-prose.mjs` | Calls `copilot --version` and one or more prompt-mode `copilot` processes | Wraps the whole review in one isolated home |
| `work-items/notes/WI-060/scripts/benchmark.mjs` | Starts `check-prose.mjs` once per paid invocation | Wraps each checker child and passes the same debug flag |

The checkout has no `CopilotClient`, `@github/copilot-sdk`, `copilot -p`, or `apply-writing-style` script. WI-061 only plans `scripts/apply-writing-style.mjs`. The two historical `%TEMP%\apply-writing-style-child` sessions came from a caller that isn't present in this checkout.

## Mechanism and auth

GitHub's configuration-directory docs state that `COPILOT_HOME` changes the CLI configuration directory. The same directory holds `session-state/`, `session-store.db`, logs and managed state. The session-data docs place complete local records under `~/.copilot/session-state/`.

GitHub's login reference says the CLI stores its authentication token in the system credential store. If that store is unavailable, it uses a plain-text file under the active Copilot home. Copilot CLI 1.0.122 reports the same behavior in `copilot login --help`.

The one real probe for this task found that an empty isolated home could not authenticate. The count stayed unchanged, but Copilot exited before the model call.

That leads to this choice:

- Use a fresh temporary home by default.
- Copy only the active `config.json` into the temporary home. This file identifies the logged-in account for the credential store.
- Keep token environment variables in the child environment.
- Let callers set `CCE_AUTOMATION_COPILOT_HOME` when they need an exact shared configuration or plain-text auth file.
- Do not copy `settings.json`, instructions, providers, session data or other user files from the real home.

The real invocation below proves isolation, not a successful auth round trip. This task's one-call cap prevents a second model invocation. The copied config path is unit-tested with a stub.

Machines using the plain-text fallback should provide a token environment variable or use a dedicated override. The helper copies `config.json`, where the CLI can keep fallback auth state, but removes that copy with the temporary home.

## Helper design

`scripts/lib/copilot-automation-home.mjs` creates the home and child environment.

Default homes are unique folders below the repository's ignored `temp-tool-output`. The helper copies only the active `config.json` before the child starts. `cleanup()` removes the whole folder after the review. A thrown CLI error still reaches the cleanup path.

An override is treated as caller-owned. The helper records existing session folder names, then removes only names created during that run. It never removes the override home or older session folders.

`--keep-sessions` keeps session folders. It still removes the copied auth config from an owned temporary home. `scripts/check-prose.mjs` and the WI-060 benchmark pass this flag through. The checker also adds `--sync-session=off` to keep prompt-mode automation from syncing the temporary history.

## Real-data evidence

WI-100 counted 139 one-shot SDK folders. It linked 130 of them to this project:

| First prompt | Count |
| --- | ---: |
| Advisory writing reviewer | 58 |
| Core writing rules | 45 |
| Strict writing-style reviewer | 19 |
| `read the f...` | 4 |
| `Reply with the single word OK...` | 2 |
| Copy editor | 2 |

The first three groups account for 122 folders. All six groups account for 130 of 139, or about 93.5%.

The real minimal end-to-end check is recorded after implementation:

| Check | Before | After |
| --- | ---: | ---: |
| Folders in `%USERPROFILE%\.copilot\session-state` | 164 | 164 |

The checker exited 2 with `No authentication information found` before any model response. The session count still proves that the failed automated attempt did not add a real-home folder. A successful auth round trip remains unverified because the task caps real model calls at one.

## Implementation and verification

| Area | Outcome |
| --- | --- |
| Helper | `scripts/lib/copilot-automation-home.mjs` creates, reuses and cleans automation homes |
| Prose checker | Every version and model spawn receives the isolated child environment |
| Benchmark | Every paid checker child uses the helper and can pass `--keep-sessions` |
| Types | `check-prose.d.mts` records `keepSessions`, injected environment and home root |
| Tests | 41 focused tests pass. Stubbed spawns verify `COPILOT_HOME`, CCE override, auth copy, cleanup and debug retention |
| Types | `pnpm run typecheck` and `pnpm run typecheck:test` pass |
| Diff | `git diff --check` passes |

Validation commands:

- `node scripts/test.mjs test/check-prose.test.ts`
- `pnpm run typecheck`
- `pnpm run typecheck:test`
- One minimal `node scripts/check-prose.mjs --stdin --ai`

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Temporary or persistent default | Temporary repository-owned folder with copied managed config | The fresh-home probe lost account lookup, while the active config is small and caller-owned cleanup is direct |
| Direct or inherited `COPILOT_HOME` | Set from `CCE_AUTOMATION_COPILOT_HOME` only | A generic shell override may belong to another project |
| Session sync | Disable per run | The automation shouldn't leave account-synced prose after local cleanup |
| Override cleanup | Remove only new session names | The caller owns the selected home and older sessions stay untouched |

## Follow-up 261214: safe override and stale sweep (WI-107)

A vsc-chat-tool review found 3 checker chats that looked like leaks. All 3 were created before commit 98c8a45, so the isolation works. One gap remained, and WI-107 closes it.

| Gap | Fix |
| --- | --- |
| The override accepted any folder, including the real `~\.copilot`. With `--keep-sessions`, checker chats landed in the user's history. Shared-home cleanup can't remove their `session-store.db` rows. | `unsafeOverrideReason` refuses the real home, a folder that contains it, and any folder outside `temp-tool-output` or `os.tmpdir()`. The checker prints the reason and exits 2. |
| An interrupted run leaves its `home-*` folder behind, with a copied `config.json`. | `sweepStaleHomes` deletes `home-*` folders older than 24 hours before each new run. `--keep-sessions` writes a `KEPT-FOR-DEBUGGING.txt` marker, and the sweep skips marked folders. |

**Rejected:** removing the override entirely (it loses a debug option), and moving homes to the system temp folder (the copied `config.json` would sit outside the project).

**Limits:** the check doesn't follow symbolic links. A run longer than 24 hours could have its home swept by a parallel run. Tests: `test/copilot-automation-home.test.ts`.

## References

- [`scripts/lib/copilot-automation-home.mjs`](../scripts/lib/copilot-automation-home.mjs)
- [`scripts/check-prose.mjs`](../scripts/check-prose.mjs)
- [`benchmark.mjs`](notes/WI-060/scripts/benchmark.mjs)
- [GitHub Copilot CLI configuration directory](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference)
- [GitHub Copilot CLI command reference: authentication](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference#copilot-login-options)
- [GitHub Copilot session data](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/session-data)
