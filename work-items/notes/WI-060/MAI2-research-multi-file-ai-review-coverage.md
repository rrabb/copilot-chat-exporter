# MAI2 research: multi-file AI review coverage

## At a glance

| Field | Value |
| --- | --- |
| Date | 261127 |
| Owner | [WI-060 Prose check pilot](../../WI-060-prose-check-pilot.md) |
| Request | Review the earlier checker session and research ways to fix multi-file AI review coverage |
| Code changed | None |
| Research date | 261127 |
| Outcome 261207 | WI-060 adopted a narrower hybrid: bounded mixed calls, per-file receipts, one solo retry and exit 2 for uncovered files |
| Historical recommendation | Use host-controlled review jobs with the current CLI first |
| SDK follow-up | Evaluate later if its schema and concurrency benefits justify a dependency |
| Confidence | High for the current defects. Medium for the proposed batching policy. |

This note records the research available before the final implementation.
Sections about the "current" or "uncommitted" repair describe that earlier state.
Use the WI-060 topic and committed checker source for current behavior.

The implemented hybrid fixed false success for uncovered files and preserved completed findings when a retry failed.
It did not prove semantic review of every passage.
The credit-cap limit with unavailable usage and the retry re-budgeting risk remain separate follow-ups.

The checker can ask a model to review every file, but the model can still stop early. The host has no proof unless it assigns and checks work itself.

The current coverage repair improves prompting. It is not a complete repair yet.

## Decision brief

### Recommended next direction

Fix the existing CLI path before adding the Copilot SDK.

1. Make a file or natural passage chunk the review unit.
2. Group only small units when one call has room.
3. Run each review job as its own model request.
4. Require a schema-valid result for every scheduled job.
5. Retry a missing result once.
6. Keep results from jobs that finished.
7. Return exit 2 when any scheduled job remains uncovered.
8. Never report a partly reviewed file as clear.

Start with sequential calls. Add bounded parallel calls after correctness tests pass.

**Why:** This gives the host control over coverage. It avoids a new runtime dependency. It also isolates a model failure to one job.

**Estimate:** 1-2 hours for a sequential fix. About 2-4 hours for bounded concurrency. A separate SDK spike could take about a day.

### Strongest case against changing the batch policy

The checker is advisory. A warning in the footer may be enough for a human trial.

That case is weaker than the current failure mode. The process returns 0, and the summary says the file is clear. A calling agent can treat that as a completed AI review.

The cheapest safer change is smaller than a full redesign:

- keep the current prompt,
- make partial coverage an operational error,
- keep completed findings when a rerun fails,
- stop more calls when the credit cap cannot be read.

That smaller patch fixes false success. It does not solve uneven review depth inside one large batch.

### Simpler option

Use one file per CLI call, with long files split by the existing budget.

This is easy to reason about and test. It repeats the writing rules for every file. Sequential calls also take longer.

The proposed host scheduler is a little broader. It lets several small files share one call and keeps large files alone.

## What the earlier session established

The earlier Copilot chat covered 23 user requests. It built and tested several checker improvements.

| Change from the earlier session | Result |
| --- | --- |
| Typed model catalog | 34 documented models with prices, context tiers, promotions and legacy multipliers |
| Flexible model selection | IDs, display names, short names and partial words resolve |
| Both style files | The AI receives the core and reference files |
| Token-aware batches | Batches use model context thresholds and runtime token calibration |
| Tool cost fix | An empty `--available-tools` value turns tools off |
| Lean prompt | Passage text is sent once in grouped file blocks |
| Coverage prompt | Files need a last passage ID and an exact quote |
| Missing-file retry | A skipped file in a multi-file call gets one single-file rerun |

### Observed multi-file results

These are single runs, not stable quality benchmarks.

| Run | AI findings per file | AI findings | Credits | Wall time | Status |
| --- | ---: | ---: | ---: | ---: | --- |
| Old prompt, 1 batch | 10 / 0 / 0 | 10 | 1.1250 | 32.5 s | Two files skipped |
| Old prompt, 1 batch per file | 11 / 8 / 7 | 26 | 2.0014 | 90.1 s | All files reviewed |
| New prompt, 1 batch with receipt | 17 / 4 / 6 | 27 | 2.1504 | 108.9 s | Receipt covered each file |

The old one-batch run looked cheap because it skipped work. The new prompt paid for the extra work.

The one-batch receipt run did not prove equal depth. The first file received 17 findings. The other files received 4 and 6.

The earlier topic records these limits in [One batch vs one batch per doc](../../WI-060-prose-check-pilot.md#one-batch-vs-one-batch-per-doc-261127) and [Coverage fix and probe](../../WI-060-prose-check-pilot.md#coverage-fix-and-probe-261127).

## Defects in the earlier uncommitted repair

These findings come from the source and local synthetic probes at the research date. No paid model call was made for these probes.

### 1. Uncovered files still look successful

[`findUncoveredFiles`](../../../scripts/check-prose.mjs#L969) returns a path when the coverage entry is missing or invalid. [`reviewWithModel`](../../../scripts/check-prose.mjs#L1156) saves that path in `metadata.uncovered`.

Nothing turns that state into an operational error. The main summary can still count the source as clear.

**Observed probe:**

```text
Advisory review complete. 0 blocker, 0 recommend, 0 consider, 1 clear.
AI review ... reruns=0 | uncovered=clear.md ...
exit=0
```

The source calculation at [`check-prose.mjs:1335`](../../../scripts/check-prose.mjs#L1335) checks findings, not coverage. [`exitCodeForFindings`](../../../scripts/check-prose.mjs#L1252) has no coverage state.

**Effect:** A human can miss one footer field, and an agent can treat exit 0 as complete review.

**Repair:** Keep `coverage: full | partial | failed` in the result. Never count a partial or failed source as clear. Exit 2 for partial or failed AI coverage.

### 2. A rerun failure discards valid findings from the current batch

The batch loop collects `rerunFindings` but does not add them to the shared result until after all reruns finish.

See [`reviewWithModel`](../../../scripts/check-prose.mjs#L1156), especially [`return failure(rerun.error)`](../../../scripts/check-prose.mjs#L1174) and the later [`findings.push`](../../../scripts/check-prose.mjs#L1183).

**Observed probe:** The first multi-file call returned one valid finding. A synthetic rerun then failed. The final result contained zero findings and the rerun error.

**Effect:** The checker loses paid work from files that already completed.

**Repair:** Merge completed results per job as soon as each job finishes. Replace findings only after a successful retry. Keep earlier findings when a retry fails.

### 3. The credit cap is not enforceable without usage data

The cap check uses [`usage.credits ?? 0`](../../../scripts/check-prose.mjs#L1108).

If the usage file is missing, `usage.credits` stays null. Every later check sees zero spent credits.

**Observed probe:** A 0.01-credit cap ran 4 synthetic model calls after every usage report was missing.

**Effect:** The advertised cap can become unlimited during an otherwise successful run.

**Repair choices:**

| Choice | Result |
| --- | --- |
| Recommended | Stop before another AI call when usage is unavailable and the cap must still be checked |
| More permissive | Finish the current job, mark usage unknown, then stop the rest of the run |
| Unsafe | Keep calling and show `usage=unavailable` |

The first call can still overspend a cap because the CLI reports usage afterward. That limit is already documented.

### 4. The receipt proves only an output claim

The current receipt checks one last passage ID and one quote from that passage.

The script comment says the check shows that the model reached the end. It does not show that the middle passages were judged.

The model receives every ID and quote in the prompt. It can copy the receipt even if review quality is weak.

**Repair:** Treat the receipt as an output integrity check, not as a coverage guarantee.

For stronger coverage, the host must assign each review job and check a result for that exact job.

### 5. A rerun is not re-budgeted after calibration

The batch builder applies the current character-per-token estimate before a call. A real usage report can lower that estimate.

The retry builds a new prompt directly at [`check-prose.mjs:1172`](../../../scripts/check-prose.mjs#L1172). It does not run that prompt through the batch builder again.

This creates a risk. A dense first call can lower the safe size for a retry, but the retry still uses the old batch size.

**Evidence limit:** Inferred from source. Not reproduced with a paid call.

**Repair:** Re-run the job planner for retries, or split retries before the model call.

### 6. A structured self-report can still be false

Word counts, top words, checksums and copied quotes come from visible prompt data. The model can repeat them without judging every passage.

They can detect early stop or output truncation. They cannot prove semantic review.

A per-passage receipt is still useful. It catches missing IDs and gives the host an exact set to compare.

It remains a self-report. It should not be named full coverage.

## What official Copilot implementations provide

### Copilot CLI programmatic mode

**Documented 261127** in the [Copilot CLI programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference):

| Capability | Use for this checker |
| --- | --- |
| `-p` and piped stdin | One non-interactive model run |
| `-s` | Return only the agent response |
| `--output-format json` | Return JSONL events |
| `--session-id` | Start or resume one session |
| `--fleet` | Let Copilot choose parallel subagents for parts of a task |
| `--max-ai-credits` | Set a session cap, minimum 30 credits |
| Exit status | Program failure or an empty final response, not model completeness |

The CLI does not provide a generic response schema through its shell flags.

Its JSON mode is an event stream. The checker would still need to select the final assistant result and parse that result.

`--fleet` is the wrong reliability boundary for this checker. The model chooses how to split the task. The host cannot show that every file received a job.

One resumed session is also a weak fit. History grows with each file, and compaction can replace earlier turns.

### Copilot SDK

The [Copilot SDK quickstart](https://docs.github.com/en/copilot/get-started/sdk-quickstart) shows a long-lived client and independent session calls.

The [Node SDK README](https://github.com/github/copilot-sdk/blob/main/nodejs/README.md) adds useful controls:

| SDK feature | Benefit | Limit |
| --- | --- | --- |
| `responseSchema` | Accept raw JSON Schema or a Zod schema | Preview feature with provider restrictions |
| Typed `sendAndWait` overload | Parse and validate the final value | Throws when output is invalid |
| `availableTools: []` | Run with no tools in empty mode | This is a new execution mode to test |
| Multiple sessions | Host can create one review job per session | Parallel rate limits are not measured |
| `session.compaction_start` | Detect context compaction | Event use needs new tests |
| One client process | Avoid one CLI startup for every job | Requires a new SDK dependency |
| Infinite-session controls | Tune compaction thresholds | Not a coverage guarantee |

The SDK also persists sessions. A session has a workspace under Copilot session state. This matters for private prose.

The package adds direct runtime code beyond the current zero-dependency setup. Its current source package lists `koffi`, `lossless-json`, `vscode-jsonrpc` and `zod`.

**Recommendation:** Do a separate spike. Do not make the first defect fix depend on the SDK.

### VS Code Copilot Chat review

VS Code's [`githubReviewAgent.ts`](https://github.com/microsoft/vscode-copilot-chat/blob/5863f5a7088958050792b5dccbe8b46c6e13eccc/src/extension/review/node/githubReviewAgent.ts) does not batch a generic model prompt in the extension.

It sends:

- base content for every file,
- head content for every file,
- language metadata,
- custom instructions.

The payload goes to the purpose-built `RequestType.CodeReviewAgent` service in [`fetchComments`](https://github.com/microsoft/vscode-copilot-chat/blob/5863f5a7088958050792b5dccbe8b46c6e13eccc/src/extension/review/node/githubReviewAgent.ts#L541).

The service returns streamed review references. The extension matches each comment to a file and handles excluded files.

This is a useful product design, but it is not a reusable local batching algorithm. The remote Code Review service owns the review plan and model mix.

### GitHub Copilot code review

The official [Copilot code review docs](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/code-review?plain=1) call the service a purpose-built mix of models, prompts and system behavior.

Model switching is not supported. Higher review effort can use several high-reasoning models. The product also gathers full project context through agent workflows.

That supports one lesson: large-review quality comes from a dedicated review pipeline. It is not guaranteed by making one prompt larger.

### Other established patterns

LangChain's [Send map-reduce guide](https://docs.langchain.com/oss/python/langgraph/graph-api-send-command) assigns one worker invocation per item and runs workers in parallel. A reducer then joins their results.

Its [text splitter guide](https://docs.langchain.com/oss/python/integrations/splitters) says Markdown should split on natural structure before length. It keeps headings, paragraphs and sentences together when possible.

For this checker, the reducer should be deterministic code:

- append findings from each job,
- deduplicate only exact source identities,
- track missing jobs,
- keep job failures,
- total usage.

The model should not reduce or grade its own review jobs.

## Prompt lessons from Anthropic

Anthropic's [prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices) support the current prompt order:

- put long documents first,
- put the task last,
- tag each document,
- ask for grounded quotes.

Its [Claude Haiku 5.5 guide](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5) adds a warning that matters here:

- low effort can stop early in long agent prompts,
- medium effort reduces that behavior,
- high effort suits strict instruction following,
- extra effort costs more output tokens.

This supports clear instructions and a coverage result. It does not replace host scheduling.

The safest prompt still cannot prove that every middle passage was read. A higher effort probe is useful. It is not a hard guarantee.

## Options and tradeoffs

### A. Host-controlled chunk jobs with the current CLI

**Recommendation.**

| Side | Effects |
| --- | --- |
| ✅ Pros | Host owns coverage. Failures stay isolated. No new package. Findings can stream in as jobs finish. |
| ❌ Cons | More process starts. Repeated rules can cost more. Async concurrency needs refactoring. |
| ⚠️ Risks | The host can schedule every job, but only the model can judge review quality. Rate limits still apply. |

Best unit:

1. Keep a whole file together when it fits the job budget.
2. Split by heading and paragraph before splitting a line.
3. Pack small whole files only when their combined response cost stays bounded.
4. Give each job a stable list of passage IDs.
5. Require the exact ID set in the response.

First implementation:

- run jobs sequentially,
- preserve partial results,
- exit 2 on missing coverage.

Later implementation:

- run 2 or 3 jobs at once,
- keep one shared credit counter,
- stop starting jobs when the cap is reached.

### B. One file per CLI call

| Side | Effects |
| --- | --- |
| ✅ Pros | Small code change. A failed call cannot hide another file. Existing per-file A/B result is available. |
| ❌ Cons | The rules repeat for every file. Many short files waste input tokens. Sequential calls are slow. |
| ⚠️ Risks | Findings can still vary between runs. A response can still be incomplete inside one file. |

Use this as the first correctness slice if a broader scheduler seems too large.

### C. Keep multi-file batches with stronger receipts

| Side | Effects |
| --- | --- |
| ✅ Pros | One CLI start for a normal batch. Rules are sent once. The current prompt work stays useful. |
| ❌ Cons | A receipt is a model self-report. Long responses can hit output limits. Later files still compete for attention. |
| ⚠️ Risks | Exact passage IDs catch missing output, not missing thought. A bad batch loses more work. |

This is the current direction. It can remain an experimental fast mode if the checker labels coverage as `reported`, not `complete`.

### D. One session with one file per turn

| Side | Effects |
| --- | --- |
| ✅ Pros | Rules can stay in the session system message. Later turns may reuse cached input. |
| ❌ Cons | History grows. The model keeps earlier files in context. Compaction may replace them. |
| ⚠️ Risks | The strategy may save repeated rules for small input, then lose quality as the session approaches its context limit. |

This needs a paid A/B test. It is not the preferred correctness boundary.

### E. Copilot SDK with schema-checked output

| Side | Effects |
| --- | --- |
| ✅ Pros | Native schema checks. Typed result parsing. One runtime. Multiple independent sessions. Compaction events. |
| ❌ Cons | New runtime dependencies. Async refactor. Preview structured output. Session storage remains. |
| ⚠️ Risks | Remote routes and HydraFusion can reject response formats. Enterprise and BYOK providers may differ. |

Run this as a spike:

1. Start one SDK client.
2. Create 2 or 3 review sessions.
3. Send the same structured schema to each session.
4. Compare cost, wall time and cache use with CLI processes.
5. Test an invalid response and a compacted session.

Only adopt it if the benefits cover the package and behavior cost.

### F. CLI `--fleet`

**Not recommended for the default checker.**

`--fleet` lets Copilot choose parallel subagents. That moves the scheduling decision back into the model.

It does not give the host a known file-to-job map. It also adds child events, usage and failure cases.

It may be useful for a separate interactive review command. It is not a good fit for a deterministic checker.

## Failure and output policy

The checker needs separate words for review quality and review completion.

| State | Meaning | Exit |
| --- | --- | --- |
| Complete with no findings | Every scheduled job returned a valid result, with no findings | 0 |
| Complete with findings | Every job completed. Findings follow the existing `--fail` policy | 0 or 1 |
| Partial | Some jobs completed, but one or more jobs remain unverified | 2 |
| Failed | The checker, CLI, parser or usage accounting failed | 2 |

Suggested footer:

```text
coverage=complete | jobs=3 | completed=3 | partial=0 | failed=0
```

Partial example:

```text
coverage=partial | jobs=3 | completed=2 | partial=1 | failed=0 | uncovered=docs/two.md
```

The human output should say **AI review incomplete** when coverage is partial. It should not print an all-clear summary for that source.

## Proposed tests before any behavior change

Add focused tests that fail against the current repair:

1. Missing `files` output produces `coverage=partial` and exit 2.
2. A rerun failure keeps valid findings from the first call.
3. Missing usage stops later jobs when a finite credit cap is active.
4. A retry is split again after the token estimate falls.
5. One file split across jobs is complete only after all jobs report.
6. One failed job does not cancel unrelated completed jobs.
7. A partial result never increments the `clear` count.
8. Bounded concurrency starts no more than the configured job count.

Do not test model prose quality by exact wording. Test result structure, job coverage, failure behavior and output state.

## A/B plan for a later approval

Freeze input hashes for the same 3 documents. Run each mode 3 times to see the result spread.

| Measure | Why |
| --- | --- |
| Jobs expected, complete, partial and failed | Main correctness test |
| Findings per file | Find files with weak attention |
| Useful reviewed findings | Manual quality sample |
| Input and output tokens | Explain credit use |
| Reasoning tokens | Explain the cost of instruction following |
| Cache read and write tokens | Test whether a shared session prefix helps |
| Credits and premium requests | Show the real bill |
| Wall time with concurrency 1, 2 and 3 | Measure the speed gain |
| Compaction events | Detect context loss |

Modes to compare:

1. Current multi-file prompt.
2. One file per call, sequential.
3. Host scheduler with small-file packing.
4. Host scheduler with concurrency 2.
5. One resumed SDK or CLI session.
6. SDK schema-checked sessions.

Do not run all modes by default. Ask before paid runs and give the expected credit range.

## Privacy and persistence

Copilot CLI creates saved sessions. Official docs place session data under the Copilot session store.

The SDK also persists session state by default.

This checker already sends selected prose to the model service. It should also say that prompt-mode sessions may be saved by the local Copilot client.

This work item does not authorize deleting existing session data. A privacy experiment with an isolated `COPILOT_HOME` must be approved separately.

## Recommendation for the next approval

Choose the smallest change that fixes false success:

| Phase | Scope | Approval needed |
| --- | --- | --- |
| 1 | Host result state, strict partial coverage, preserved findings and finite-cap handling | Yes |
| 2 | File or chunk job scheduler, first sequential, then parallel | Yes |
| 3 | A/B test on frozen documents | Yes, paid |
| 4 | SDK spike with schema validation and multiple sessions | Yes, new dependency |

Skip `--fleet` for the checker unless the user wants an interactive, model-planned review mode.

## Evidence limits

- The original multi-file A/B and prompt receipt runs each ran once.
- The current local graph was indexed before the uncommitted repair. Coverage reported no recorded issue, but source freshness was `metadata_changed`.
- I read the changed source and tests directly.
- The session export passed assistant and prompt checks, but strict export verification found one partial tool input.
- The credit-cap and rerun-loss findings came from local synthetic model runners.
- I did not run a new paid AI model call for this note.
- SDK concurrency, remote route restrictions and provider behavior need a real spike before adoption.
- CLI and SDK behavior can change. Recheck it against the installed versions before implementation.

## Local references

- [WI-060 Prose check pilot](../../WI-060-prose-check-pilot.md)
- [Current checker](../../../scripts/check-prose.mjs)
- [Checker declarations](../../../scripts/check-prose.d.mts)
- [Checker tests](../../../test/check-prose.test.ts)
- [A/B output](../../../temp-tool-output/261127-1035-prose-batch-ab/)
- [Receipt probe output](../../../temp-tool-output/261127-1052-prose-coverage-probe/output.txt)
- [Reviewed SDK session export](../../../temp-tool-output/261127-1200-check-prose-session-review/session.verify-failed.md)
- `pnpm test test\check-prose.test.ts`, run 261127, 32 of 32 passed
- `copilot --version`, installed CLI 1.0.117, run 261127
- `copilot help parallel-work`, `copilot help limits`, and `copilot help sessions`, run 261127

## External references

- [GitHub Copilot CLI programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)
- [Build your first Copilot-powered app](https://docs.github.com/en/copilot/get-started/sdk-quickstart)
- [Copilot SDK Node.js README](https://github.com/github/copilot-sdk/blob/main/nodejs/README.md)
- [VS Code Copilot Chat review agent](https://github.com/microsoft/vscode-copilot-chat/blob/5863f5a7088958050792b5dccbe8b46c6e13eccc/src/extension/review/node/githubReviewAgent.ts)
- [GitHub Copilot code review](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/code-review?plain=1)
- [Anthropic prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)
- [Prompting Claude Haiku 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5)
- [LangGraph Send and map-reduce](https://docs.langchain.com/oss/python/langgraph/graph-api-send-command)
- [LangChain text splitters](https://docs.langchain.com/oss/python/integrations/splitters)

All external pages were read on 261127. Model and CLI behavior must be rechecked after an upgrade.
