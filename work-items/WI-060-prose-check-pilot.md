# WI-060 Prose check pilot

## At a glance

- **Goal:** make `check-prose` fast, advisory and suitable for agent use.
- **Current problem solved 261125:** the old script reported AI wording advice as `FAIL`. One agent ran it 11 times to chase a clean result.
- **Approved direction:** keep the writing guide strict for authors. Make the checker output advisory by default.
- **Scope default:** dirty tracked files use changed lines. Clean tracked files and untracked files use the whole file. `--all` checks whole files.
- **AI mode:** pack no more than 3 small files and 50 passages into one Copilot CLI review. Keep that call under a 25,000-token estimate. Keep larger files alone and split them by the model budget.
- **Failure mode:** `--fail --ai` fails on deterministic recommendations and AI blockers. Other AI findings stay advisory.
- **Usage:** print a compact metadata footer for every `--ai` run.
- **Repeat control:** use a soft one-pass notice in the script and agent instructions. Skip persistent state and guards owned by hooks for now.
- **Policy loading 261125:** the checker now reads the core file's avoid list, replacement table and exact technical exceptions.
- **Review boundary 261125:** agents check prose they create or change. They don't run the checker on user-only file changes.
- **Related:** [WI-061](WI-061-end-of-turn-writing-style-review.md) (turn-end writing-style review) owns later hook behavior.
- **Goal audit 261125:** you decided Q1-Q4. Under `--ai`, the model now judges word choice, and word-list hits print only when the AI call fails. See [Goal audit 261125](#goal-audit-261125).
- **Model catalog 261126:** a typed catalog covers 34 documented models. It records token prices, context tiers, promotions and legacy premium multipliers.
- **Model selection 261126:** `--model` accepts catalog IDs, documented names, words within names, short names and unknown custom IDs. It ignores case and normalizes spaces, `_` characters and hyphens. If several models match, it picks the cheapest documented default-rate sum and reports the choice.
- **Style files 261126:** the AI review now gets the core rules and the reference file. Every run starts with a header that names both files and says the core wins on conflict.
- **AI cost 261127:** batches are sized per model in tokens and calibrate at runtime. The CLI runs with no tools enabled. A compact prompt cut a 3-doc review from 3.54 to 1.21 credits. `--max-ai-credits` (default 10) caps a run. A large batch skipped later files. The hybrid benchmark supports packed replies of 100 to 1,000 words and larger files reviewed alone. See [Small reply hybrid benchmark](#small-reply-hybrid-benchmark-261127).
- **Default model 261207:** `gpt-6-luna` is the default. The catalog and `--model` path still support other models. A 1-credit smoke run exited 0 with valid coverage, usage and no dropped findings.
- **Research record 261207:** the saved [MAI2 research note](notes/WI-060/MAI2-research-multi-file-ai-review-coverage.md) explains the design options, evidence limits and unresolved follow-ups.
- **Replay kit 261127:** a saved [benchmark guide](notes/WI-060/scripts/README.md) and runner can rebuild the synthetic corpus. Each run writes generated files and results under ignored `temp-tool-output`.
- **Status 261207:** the hybrid planner and coverage error rule are implemented. Focused tests, typecheck, the synthetic benchmark and a real document trial pass. The default changed to GPT-6 Luna and passed a live smoke test. The developer chose to keep WI-060 Waiting for more use.
- **What to try:** use the checker once on changed files and chat replies. Check tone, file scope, severity, `--fail`, model selection and the usage footer.

## Original goal

Check Markdown against the project's writing rules and report useful findings without editing files.

The first pilot used deterministic line checks. It later added a separate AI review through Copilot CLI. The retry problem showed that the checker didn't clearly separate review advice from pass/fail behavior.

## Why this work is needed

Observed on 261125, one tracking edit called the checker 11 times. The AI result used `FAIL`, even though the default process exit code was zero.

The agent then treated each new wording suggestion as a required fix. The turn spent about eight minutes in checker calls. Only the first focused review added material value.

The code has three causes:

1. The AI prompt calls itself a “strict writing-style reviewer.”
2. The AI protocol requires `FAIL` for any issue.
3. The script invokes the AI once per file.

## Done when

- The default output starts with an advisory notice.
- Deterministic findings and AI findings use distinct severity labels.
- `--fail` has a documented, tested process-exit contract.
- Changed text is the default for dirty tracked files, with `--all` for whole files.
- One AI request handles up to 3 small sources. Larger sources run alone.
- Every AI run prints available usage metadata.
- The script and agent instructions say not to rerun in one edit pass.
- Tests cover scope selection, result parsing, exit behavior, batching and usage output.
- `README` and `AGENTS` command guidance match the implementation.
- The developer accepts the first slice.


### Quick trial overview:

| Check | Command or action | Accept when |
| --- | --- | --- |
| Default model | `node scripts/check-prose.mjs --stdin --ai` | The footer reports `gpt-6-luna` |
| Name lookup | Add `--model "Claude Haiku 5.5"` | It resolves to `claude-haiku-5.5` |
| Custom ID | Use the exported lookup function in Node | Unknown IDs pass through unchanged |
| Dirty-file scope | Run on changed Markdown | Only changed lines appear |
| Whole-file scope | Add `--all` | The whole file appears |
| Exit policy | Try a known finding with `--fail --ai` | Findings affect exit 1. Operational failures use exit 2 |
| Multi-file AI | Review a few Markdown files together | Small files share one call within the 3-file and 50-passage limits. Large files run alone. |
| Repeated runs | Stop after the first useful AI run | The advisory notice prevents a review loop |
| Style header | Run any check | The output starts with the project name and both style-file paths |

Run these checks once, in this order.

### Quick trial steps:

#### 1. One default AI run

Pipe a short agent-authored draft into:

`node scripts/check-prose.mjs --stdin --ai`

Check the advisory notice, the single batch and the usage footer. Confirm the footer names `gpt-6-luna` and lists the reported usage fields.

#### 2. Model-name lookup

Run:

`node scripts/check-prose.mjs --stdin --ai --model "Claude Haiku 5.5"`

Confirm the usage footer still names `claude-haiku-5.5`. This test avoids guesswork about display names.

#### 3. Custom ID lookup

Run:

`node -e "import('./scripts/check-prose.mjs').then(({ resolveCopilotModelId }) => console.log(resolveCopilotModelId('my-company/model')))"`

Confirm it prints `my-company/model`. A real enterprise or bring-your-own-key ID should pass through even if it is absent from the catalog.

#### 4. File scope

Run the checker on a dirty Markdown file. Confirm it reports only changed lines.

Run `node scripts/check-prose.mjs --all <file-or-folder...>` once. Confirm it reports whole-file findings instead.

#### 5. Exit behavior

Run a known finding with `--fail --ai`.

Confirm AI blockers, plus deterministic findings, return exit code 1. Recommendations and considerations should stay advisory. Operational failures should return exit code 2.

#### 6. Usage and one-pass behavior

Run one multi-file AI review. Confirm small files pack and larger files run alone. Stop after the first useful review instead of editing and rerunning.

### Accept WI-060 when

- The advisory line prevents a review loop.
- The default and display-name model resolve as expected.
- Custom IDs pass through.
- Dirty-file scope and `--all` behave as described.
- `--fail --ai` separates findings from operational failures.
- The usage footer names reported fields and handles unavailable usage.
- The header names both style files, and the larger AI prompt is an acceptable cost.
- A mixed AI review stays within 3 files, 50 passages and a 25,000-token estimate. Larger files run alone. Missing coverage returns exit 2.
- `--max-ai-credits` stops a run before the next batch, and a malformed finding shows in `dropped=` instead of failing the review.






## Approved decisions 261125

| Topic | Decision | Reason |
| --- | --- | --- |
| Writing guide | Keep the authoring rules strict | The problem is the checker contract, not the guide |
| Default checker mode | Advisory | Prose suggestions should not look like a failed build |
| `--fail` name | Keep it | It clearly describes a nonzero process exit |
| `--fail --ai` scope | Fail on deterministic recommendations and AI blockers | It catches severe review findings while keeping AI preferences advisory |
| AI blockers without `--fail` | Advisory | The default remains a report |
| Severity names | `blocker`, `recommend`, `consider`, `clear` | The labels match the review plan |
| Operational failures | `error`, exit 2 | CLI, timeout, parse and argument failures aren't prose findings |
| File scope | Contextual | Dirty tracked files use changed lines. Other files use all text |
| Whole-file override | `--all` | Keeps one command for a complete review |
| AI calls | Pack small files under the 3-file, 50-passage and 25,000-token limits. Keep larger files alone. | A repeated benchmark kept all planted findings while cutting repeated rule input. |
| Usage output | Always print a compact footer with `--ai` | Makes cost and model facts visible |
| Repeat control | Soft guard only | Print a one-pass notice and enforce it in agent instructions |
| Persistent state | Defer | A local hash store or receipt adds cleanup and false-block risks |
| Hook guard | Defer to WI-061 | Turn-level state belongs in the hook layer |
| Model catalog | Keep public facts in a typed snapshot | It gives editor completions without blocking enterprise or bring-your-own-key IDs |
| Model catalog validation | Resolve known display names and keep unknown IDs | Copilot decides final account availability |
| AI style rules (261126) | Send the core and reference files | The reference holds examples, naming rules and extra word choices |
| Output header (261126) | Name the project and both style files | Agents see which rules apply. The header says "read both", not "high priority", because console text can't change instruction order |

## Proposed output contract

Start with this header. It replaced the one-line advisory notice on 261126:

```text
Project writing rules (copilot-chat-exporter):
  core:      .github/instructions/writing-style.instructions.md (wins on conflict)
  reference: .github/instructions/writing-style-reference.md (examples, extra word choices)
Read both before applying findings. Findings are advice, not a pass/fail gate. Ignore preference-only advice. Don't rerun in this edit pass.
```

Use prose findings in this order:

| Severity | Meaning | Default exit effect |
| --- | --- | --- |
| `blocker` | Ambiguity or meaning risk that can make the text misleading | Fails only with `--fail --ai` |
| `recommend` | Clear deterministic writing-rule finding | Fails with `--fail` |
| `consider` | Optional AI wording or clarity suggestion | Never changes exit |
| `clear` | Summary state when a source has no findings | Never changes exit |

The script adds a separate `error` result when the checker itself can't finish. That result exits 2.

`clear` is output state, not a value in the AI JSON finding array.

End with:

> Advisory review complete. Apply useful findings in one edit batch. Don't rerun in this edit pass.

## File-scope rules

The approved default is contextual:

| Input | Default review |
| --- | --- |
| Dirty tracked Markdown file | Added and changed lines from `git diff HEAD` |
| Clean tracked Markdown file | Whole file |
| Untracked Markdown file | Whole file |
| Stdin | Whole input |
| Directory | Each Markdown file follows the same rule |
| `--all` | Whole file for every source |

For each changed line, include enough nearby paragraph text for the AI to understand the sentence. Report a finding only when it maps to the selected changed range.

### Why not check all dirty input

This option avoids scanning old prose in a file that changed for one small task. It also keeps checking a clean file useful.

It can include unrelated dirty edits from another chat because Git sees the whole worktree. It misses pre-existing issues by design. `--all` provides complete coverage when the developer wants it.

## AI request plan

### Hybrid model requests

Small sources can share one model call. The mixed batch must have at most 3 files and 50 passages. Its estimated prompt must stay at or below 25,000 tokens. A larger source runs alone and can split under the model's full budget.

Since 261127, the budget is set per model in tokens. It comes from `aiPromptTokenBudget` and the `AI_*` constants near the top of the script. Lower the constants for small or local models.

- **Models with a long-context pricing threshold:** 80% of that threshold, minus 8,000 tokens of CLI overhead. The result is capped at 100,000. Claude Haiku 5.5 gets 72,000 tokens for a solo source.
- **Other and unknown models:** 60,000 tokens.
- The CLI call uses `--context default`, `--available-tools ""` (no tools) and a 180 s timeout. The footer prints `budget=N tokens/batch`, `charsPerToken=start->final` and `requests=N`.
- **Calibration:** after each batch, the checker divides the prompt characters by the reported input tokens per request. If that ratio is lower, the next batch uses it. The ratio never goes up and never drops below 1.5. Reported input tokens include the CLI overhead, so the estimate errs on the small side. A long passage is split once, at the first batch cap. A piece can still exceed a later, smaller cap.

Each source block carries:

- file name
- line range
- selected text
- nearby heading or context
- deterministic findings

Example:

```text
<source file="work-items/WI-060-prose-check-pilot.md" lines="8-14">
...
</source>
```

If a mixed batch exceeds a hybrid limit, finish the current batch and put later files in new calls. If one source exceeds the full model budget, split that source into bounded passages. Report each batch and sum usage across the run.

Since 261126, each request also carries both style files, labeled with their paths. Their text uses about 27,100 characters of each batch.

#### Large-batch test (261127)

One `--ai --all` run on 4 docs failed. The docs held about 177,000 characters, a 235 KiB prompt. It went out as 1 batch under the earlier 100,000-token budget:

| Finding | Evidence |
| --- | --- |
| ❌ Copilot CLI compacted the prompt at a 100,000-token limit | CLI session log: 112,375 tokens, including ~25,000 for system prompt and tools |
| ❌ The summary kept 2 of 4 files and lost the passage IDs | The model cited `file:line` instead of `S1P1`, so the parser rejected the review |
| ⚠️ The prompt ran at ~2.75 characters per token, not 4 | 235 KiB against ~87,500 conversation tokens |
| ⚠️ Long-context pricing applied to part of the call | 8.11 credits against ~2 at the normal Haiku rate |

The fix added the 80% margin and the per-model budget. The parser now names an unknown passage ID and suggests a smaller batch. The dev chose 4 characters per token as the conversion. At the measured ~2.75, a batch filled to Haiku's 200,000-character cap would use about 98,000 tokens with CLI overhead. That's at the compaction line.

#### Rerun at 4 characters per token (261127)

The rerun used 3 docs that filled 1 batch close to the cap: a 196 KiB prompt with 298 passages. It failed the same way:

| Finding | Evidence |
| --- | --- |
| ❌ Copilot CLI compacted at 98,047 of 100,000 tokens | CLI session log `session.compaction_start`: 73,151 conversation, 9,674 system, 15,222 tool tokens |
| ❌ All 12 findings cited `file:line`, so the parser rejected the review | `run.txt` review-error. The model's JSON listed `docs/HTML-REPORT-DESIGN.md:20` and similar |
| ⚠️ The prompt again ran at ~2.75 characters per token | 196 KiB against 73,151 conversation tokens |
| ⚠️ The run cost 6.34 credits | Long-context pricing applied after compaction |

The 4:1 conversion fits only batches well under the cap. A full Haiku batch reaches the compaction line. Output: `temp-tool-output\261127-0040-prose-budget-rerun\run.txt`.

That run stopped after batch 1 of 3. The 196 KiB prompt was the first batch, not the whole input.

#### Tool flag bug (261127)

The checker meant to turn off CLI tools, but the model still had all of them. It passed `--available-tools` with no value, and the CLI then exposes every tool.

Haiku probes that spawn the CLI the same way the checker does:

| Flag | Input tokens | Credits | Requests |
| --- | --- | --- | --- |
| ❌ `--available-tools` (no value) | 28,939 | 0.185 | 1 |
| ✅ `--available-tools ""` | 4,691 | 0.059 | 1 |

With the empty value, the probe asked the model to read `README.md`. The model wrote a tool call as plain text, in 1 request, and no tool ran. Adding `--excluded-tools` gave the same token count, and the model also invented a tool result. The fix passes the empty value. It removes ~24,000 tokens from every call, and the earlier "~25,000 tokens of CLI overhead" was mostly tool definitions. Probes: `temp-tool-output\261127-0040-prose-budget-rerun\probe-tools*.cjs`, output in `probe-tools2-output.txt`.

#### Rerun with calibration (261127)

The dev chose a 2.75 starting ratio with runtime calibration. The same 3 docs then passed:

| Finding | Evidence |
| --- | --- |
| ✅ Exit 0 with 3 batches and 3 requests, so no compaction or tool loops | Footer `batches=3`, `requests=3` |
| ✅ Calibration lowered the ratio from 2.75 to 2.37 | Footer `charsPerToken=2.75->2.37` |
| ✅ 3.54 credits for the full input | The failed run spent 6.34 credits on batch 1 alone |
| ⚠️ 452,688 prompt characters for 127,369 characters of passage text | Offline batch probe |

The last row is the next cost lever. Each passage goes out as indented JSON, and `--all` sends the same text twice, as `text` and `reviewText`. The 3 rule copies add ~81,000 characters. Output: `temp-tool-output\261127-0052-prose-calibration-rerun\run.txt`.

#### Payload analysis (261127)

An offline probe with a fake CLI built the real prompts and cost no credits. Every prompt starts with ~28,400 fixed characters. The fixed part has 1,100 characters of instructions, 8,100 of core rules and 19,200 of reference rules.

| Case | Passage text | Passage JSON | Whole prompt | Rules share |
| --- | --- | --- | --- | --- |
| Short stdin reply | 0.2k | 0.6k | 29.1k | 97% |
| `WI-060`, changed lines | 14.3k | 31.6k | 60.1k | 45% |
| `WI-060`, `--all` | 31.5k | 113.6k | 142.1k | 19% |
| 3 docs, `--all`, 3 batches | 127.4k | 366.1k | 451.5k | 18% |

The passage JSON grows from 2.2 to 3.6 times the passage text. It has 4 causes:

- Indentation.
- Repeated key names.
- `reviewText` equal to `text`. That's every passage with `--all`, and 28 of 34 in the changed-lines case.
- `reviewRanges` that cover the whole passage.

 A lean format sends the same data in far fewer characters. It groups passages by file, writes lines as `12-18`, and drops the repeated fields. For the 3 docs, it cuts the passage JSON from 366.1k to 143.2k characters. A tagged-text format reaches 141.3k, so lean JSON gets nearly all of the gain.

The real 3-doc run cost 3.5354 credits. The Haiku catalog prices give the same total:

| Part | Tokens | Credits | Share |
| --- | --- | --- | --- |
| Cache writes (nearly all input) | 171,664 | 2.15 | 61% |
| Reasoning output | 23,853 | 1.19 | 34% |
| Other output | 3,845 | 0.19 | 5% |
| Cache reads | 4,713 | <0.01 | 0% |

Observed here: cache reads were ~1,571 tokens per batch, which is only the CLI's own system prompt. The rules sit inside each batch's user message, so later batches don't read them from cache. Inferred, not verified: the CLI marks the cache point at the end of the message. A shared start inside a message then isn't reused. Tables hold 31% of the 3-doc passage text, and code blocks hold 5%. Table cells are prose, so they stay in the review. Probes: `temp-tool-output\261127-0109-prose-payload-analysis\`.

#### Token cuts and tests (261127)

The dev approved 5 changes as one build:

- A lean passage format that sends each passage once.
- A `--max-ai-credits` cap, default 10.
- A footer `dropped=` count for malformed findings, which are now skipped instead of failing the review.
- Long passages split into `S1P1.N` pieces.
- Findings from earlier batches print when a later batch fails.

Copilot CLI 1.0.116 rejects `--max-ai-credits` below 30: `Use at least 30 AI credits.` Passing the flag made every call fail in ~0.5 s with `spawnSync copilot EOF`, at 0 credits. The checker now enforces the cap itself, between batches, and no longer passes the flag. Spawn errors now show the CLI's stderr first.

Paid tests on the same 3 docs with `--all --ai`, Haiku 5.5:

| Run | Batches | Credits | Input tokens | Reasoning tokens | AI findings | Elapsed |
| --- | --- | --- | --- | --- | --- | --- |
| Before (indented JSON) | 3 | 3.54 | 176,389 | 23,853 | ~43 | 116 s |
| ✅ Lean, default effort | 1 | 1.21 | 66,660 | 6,497 | 16 | 41 s |
| Lean, `--reasoning-effort low` | 1 | 1.07 | 66,662 | 4,103 | 10 | 25 s |

- The lean format cut cost by 66%.
- Low effort saved another 12% but found 6 fewer items. Keep the default effort.
- ⚠️ AI findings fell from ~43 to 16. The ~43 is inferred from the total minus the 149 deterministic findings. One large batch may give each passage less attention than 3 smaller batches. Not yet measured: whether the 27 lost findings were useful. Answered later on 261127: the large batch skipped most files. See [One batch vs one batch per doc](#one-batch-vs-one-batch-per-doc-261127).

Cache probe: 2 back-to-back stdin runs each read 1,571 cached tokens and wrote ~13,180. The rules prefix isn't reused across runs. Inferred: the CLI's own per-session text comes before the rules, so an `AGENTS.md` route wouldn't help either. The `AGENTS.md` variant wasn't run.

Output: `temp-tool-output\261127-0131-prose-effort-ab\`.

#### One batch vs one batch per doc (261127)

The dev approved this paid test on 261127. Both runs used the lean format, Haiku 5.5, `--all --ai`, the same 3 docs and Copilot CLI 1.0.117. "Per doc" means 3 separate runs, one per file, so each file got its own batch.

| Run | Credits | Wall | HTML-REPORT-DESIGN | WI-052 | WI-053 | AI findings |
| --- | --- | --- | --- | --- | --- | --- |
| 1 batch, all 3 docs | 1.13 | 33 s | 10 | 0 | 0 | 10 |
| ✅ 1 batch per doc | 2.00 | 90 s | 11 | 8 | 7 | 26 |

The earlier 1-batch runs show the same pattern:

| 1-batch run | HTML-REPORT-DESIGN | WI-052 | WI-053 |
| --- | --- | --- | --- |
| 261127-0131, default effort | 15 | 0 | 1 |
| 261127-0131, low effort | 10 | 0 | 0 |
| 261127-1035, default effort | 10 | 0 | 0 |

- ❌ **A large batch reviews mostly the first file.** In 3 of 3 runs, WI-052 got no AI findings. WI-052 isn't clean: its solo run found 8. The footer still reported `dropped=0` and exit 0, so nothing told the user that 2 files were skipped.
- Per-doc findings in WI-052 and WI-053 were mostly useful. They named listed words, noun stacks and an invented hyphenated adjective. They also caught terms used before they're defined and one stale statement in WI-053. About half were `consider`.
- The per-doc runs cost 77% more. Each call pays the ~0.2-credit rules floor.
- ⚠️ Model output varies between runs. On HTML-REPORT-DESIGN, the two runs shared only 5 of 16 distinct findings. Each count is from one run.
- Not measured: a middle budget, such as 30,000 tokens per batch. It might keep later files in view at a lower cost.

Output: `temp-tool-output\261127-1035-prose-batch-ab\`.

**Why files get skipped (research 261127):**

| Finding | Evidence | Status |
| --- | --- | --- |
| The model does about the same work per call, whatever the input size | Reasoning was 4,135 to 5,462 tokens and the response 1.8 to 2.7 KiB in all 4 runs, for 1 file or 3 | Observed here |
| The response wasn't cut off | 2.5 KiB is far below any output limit, and the JSON parsed with `review: complete` | Observed here |
| The prompt never asks for every file | `buildAiPrompt` in `scripts/check-prose.mjs` says "Passages are grouped by file" but sets no coverage rule | Observed here |
| Models use the start and end of a long prompt best | [Lost in the Middle](https://direct.mit.edu/tacl/article/doi/10.1162/tacl_a_00638/119630/Lost-in-the-Middle-How-Language-Models-Use-Long), TACL 2024 | Documented for older models. Not tested on Haiku 5.5. |
| Separate calls don't share the rules cache | Each run read only 1,571 cached tokens, the CLI's own prefix | Observed here |
| One session can take several prompts | `--session-id <uuid>` names a new session and resumes it with `-p` (`copilot --help`, CLI 1.0.117). [Programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference) | Documented. Not tested here. |

**Fix options found:**

| Option | How it works | Pros | Cons |
| --- | --- | --- | --- |
| ✅ One call per file | Batch by file. Split large files by the budget. | Worked in this test. One batch rule. | ~0.2 credits of rules per call. Slower unless calls run in parallel. |
| One session, one file per turn | Turn 1 sends the rules and file 1. Later turns resume with `--session-id` and send one file each. | Each file gets its own turn. Earlier turns may be read from cache at a lower price. | Untested. History grows toward the ~100,000-token compaction limit. One more CLI start per file. |
| Coverage check with retry | Ask for a `files` list with one entry per path. Rerun any missing file on its own. | Catches skips on any batch size. Works with the other options. | The model can list a file it barely read. Retries add calls. |
| Smaller budget, such as 30,000 tokens | Lower `AI_MAX_PROMPT_TOKENS` or the per-model budget. | One-line change. | Files still mix in a batch. Untested. |

The Copilot SDK could also run several turns in one process. It would add a dependency, so it's out of scope for now.

**Prompt-level fixes (research 261127):** these keep one batch for many files. None is tested yet.

| Lever | Source | What to change |
| --- | --- | --- |
| Put the long text first and the task last | Anthropic [long-context tips](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices): "Queries at the end can improve response quality by up to 30%", mostly with multi-document inputs | Today the task comes first, then ~13,000 tokens of rules, then the passages. Move the task and output format to the end. |
| Tag each file separately | Same guide: wrap each document in its own tags with its source | Today all passages are one JSON line. Use one `<file path="...">` block per file. |
| Ask for checkable proof per file | Our own design | Return one `files` entry per path, in order, with the passage ids reviewed and a quote of 12 or fewer words from the file's last passage. The script checks the ids and the exact quote. Any file that fails gets rerun on its own. |
| Raise effort to `high` | [Prompting Claude Haiku 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5): effort is "the main control", and `high` suits "strict instruction following" | Pass `--reasoning-effort high`. We only tested `low` and the default. It costs more output tokens. |

❌ Word counts or top word frequencies as proof: models count poorly. The script can compute these numbers itself, and a model can make them up without reading. Passage ids and an exact quote can be checked.

#### Coverage fix and probe (261127)

**What changed in `check-prose.mjs`:** the first 3 levers above, at the default effort.

1. The prompt order is now core rules, reference rules, `FILES TO REVIEW`, then `TASK`, output format, severities and rules list. The task comes after the long inputs.
2. Each file is its own `<file path="...">` block that holds that file's passages as JSON.
3. The model must return a `files` list with one entry per file. Each entry has the `path`, the id of the file's `last` passage, and a short `quote` from that passage.
4. `findUncoveredFiles` checks each entry. The id must match the file's last passage. The quote must appear in that passage. Before matching, the script lowercases both, strips `` ` * _ `` and collapses spaces.
5. In a batch with more than 1 file, each failed file is rerun alone once. Its rerun findings replace the first call's findings for that file.
6. A file that still fails makes the AI review return an operational error. The footer lists `uncovered=`.
7. The CLI exits 2. Completed findings still print.

**Probe:** the same 3 docs as the A/B test, `--ai --all`, Claude Haiku 5.5, default effort, CLI 1.0.117. Output is in `temp-tool-output\261127-1052-prose-coverage-probe\`.

| Run | AI findings per file | Total | Calls | Credits | Output tokens (reasoning) |
| --- | --- | --- | --- | --- | --- |
| ❌ 1 batch, old prompt | 10 / 0 / 0 | 10 | 1 | 1.125 | 6,196 (5,219) |
| 1 batch per doc, old prompt | 11 / 8 / 7 | 26 | 3 | 2.002 | 17,100 (14,703) |
| ✅ 1 batch, new prompt | 17 / 4 / 6 | 27 | 1 | 2.150 | 26,653 (23,920) |

**What it shows:**

- ✅ The model returned a valid entry for all 3 files in one call. There were no reruns and `uncovered=0`.
- ⚠️ The total is close to the per-doc total, 27 against 26. The split differs: 17 / 4 / 6 against 11 / 8 / 7. This is one run, so the per-file split may be noise. Treat it as a single sample.
- ⚠️ **One batch no longer saves credits.** Input tokens stayed nearly the same: 66,867 against 66,659. Reasoning tokens grew about 4.6 times. The old 1-batch run was cheap because it skipped 2 files.
- ℹ️ In this probe, output tokens cost more than the repeated rules. The per-doc runs sent the rules 3 times and still cost less (2.00 against 2.15).
- ℹ️ The estimate before the run was 1.1 to 1.5 credits. It cost 2.15, because the estimate assumed the old output size.
- ℹ️ The quote check proves the model reached each file's last passage. It doesn't prove the model reviewed the middle passages.

**Approved 261127:** use a hybrid. Pack only small sources under the 3-file, 50-passage and 25,000-token limits. Keep large sources in solo calls. Treat final coverage gaps as operational errors.

#### Small reply hybrid benchmark 261127

A controlled, synthetic benchmark checked the main agent use case: AI replies of 102, 509 and 1,034 words. Each file held planted style-rule words at the start, middle and end. The dev approved two runs per reply mode. The strict mode also checked 36 KB and 91 KB Markdown files once.

| Mode | Runs | Average calls | Average credits | Average wall | Planted findings |
| --- | ---: | ---: | ---: | ---: | ---: |
| Strict per file, replies | 2 | 3 | 0.920 | 46.0 s | 18 of 18 |
| Packed replies | 2 | 1 | 0.553 | 27.8 s | 18 of 18 |
| Solo 36 KB document | 1 | 1 | 0.425 | 13.7 s | 3 of 3 |
| Solo 91 KB document | 1 | 1 | 0.817 | 25.0 s | 3 of 3 |

The packed call had 45 passages in 3 files. It used 18,679 or 18,681 input tokens. It had no reruns, dropped findings or uncovered files. It saved about 40% of reply credits and wall time against 3 solo calls.

The first strict run plus one packed reply call cost 2.66 credits. The repeat added 1.53 credits. Total benchmark cost was 4.1888 credits. Each output stays under `temp-tool-output\261127-prose-hybrid-benchmark\`.

This supports the selected 3-file and 50-passage limits for replies between 100 and 1,000 words. It doesn't prove larger mixed batches or all types of semantic review. We didn't rerun the large all-files mode because the earlier real-doc A/B showed that failure in one run.

After implementation, one `--ai --all` run used the real hybrid planner on all 5 corpus files. It made 3 calls: the 3 replies together, then each larger document alone. It found all 15 planted issues in 59.6 seconds, with 0 reruns and 0 uncovered files, for 1.6828 credits.

#### Real-document trial 261127

The dev supplied 5 files: 3 research documents, `README.md` and `work-log.md`. The checker sent WI-052's README, the WI-017 topic, the approach comparison and the main README. It held `work-log.md` back at the 3-credit cap. The 4 completed calls cost 3.3857 credits and printed 120 AI findings. This confirms the documented soft-cap behavior: the completed call that crossed the cap still finishes.

The run exposed a footer bug. It counted the unsent fifth batch as a batch and printed `uncovered=0`. The fix counts only batches that started. It adds files from a batch the cap skipped to `uncovered=` and keeps exit 2.

The dev then approved `work-log.md` alone with a 5-credit cap. That call cost 0.9040 credits, took 38.8 seconds and returned 4 AI findings with no uncovered files. The full trial used 5 requests, 4.2897 credits and about 208 seconds. It produced 124 AI findings across all 5 files. No prose file was edited by the checker.

#### Facts to check before changing the AI call

Read this before you change how `check-prose.mjs` calls Copilot CLI. All rows were observed here with Copilot CLI 1.0.116 and Claude Haiku 5.5, unless the row says inferred. Recheck them after a CLI upgrade.

| Fact | Evidence | What it means for changes |
| --- | --- | --- |
| `--max-ai-credits` rejects values under 30 | The CLI with `--max-ai-credits 10` printed "Use at least 30 AI credits." | The checker enforces its own cap between batches. Don't pass the CLI flag unless the cap is 30 or more. |
| A rejected argument shows up as `spawnSync copilot EOF` in ~0.5 s, at 0 credits | Both A/B runs before the fix | The CLI exits before it reads stdin. The checker now prints stderr first. Check stderr before you suspect the prompt. |
| `--available-tools` with no value gives the model every tool | [Tool flag bug](#tool-flag-bug-261127) | Always pass `--available-tools ""`. Tools cost ~24,000 input tokens per call. |
| The CLI compacts near 100,000 tokens, even for a 200,000-token model | [Large-batch test](#large-batch-test-261127) | Compaction drops passage IDs and can switch to long-context pricing. Keep batches at 80% of the line or less. |
| Prose runs at about 2 to 2.6 characters per token, not 4 | Footers: 1.96 (stdin), 2.14 (`WI-060`), 2.37 to 2.58 (3 docs) | Short prompts show a lower ratio because CLI overhead is a larger share. Keep runtime calibration. |
| The prompt cache reads only ~1,571 tokens, the CLI's own text | Every batch and run in the [cache probe](#token-cuts-and-tests-261127) | The rules are written to cache again on every call. Moving rules to `AGENTS.md` is inferred not to help. |
| Cache writes are most of the cost | 61% of the 3.54-credit run, see [Payload analysis](#payload-analysis-261127) | Fewer input characters is the main cost lever. |
| Each AI call costs at least ~0.2 credits | Two short stdin runs: 0.2050 and 0.2064 | The ~13,000 tokens of rules set the floor. A short chat reply costs the same as a small doc. |
| Reasoning is about a third of the cost | 34% of the 3.54-credit run | `--reasoning-effort low` cuts reasoning tokens by ~37% but found 6 fewer items. |
| A batch with many files reviews mostly the first file | [One batch vs one batch per doc](#one-batch-vs-one-batch-per-doc-261127): WI-052 got 0 AI findings in 3 of 3 large-batch runs and 8 alone | The old prompt skipped later files without a warning. Don't raise batch sizes. Test per-file or smaller batches first. |
| Packed 100 to 1,000-word replies found every planted issue | [Small reply hybrid benchmark](#small-reply-hybrid-benchmark-261127): 18 of 18 for both 3 solo calls and 1 packed call, twice | Pack at most 3 small files and 50 passages under the 25,000-token estimate. Keep larger files solo. |
| A compacted prompt made the model cite `file:line` instead of passage IDs | [Rerun at 4 characters per token](#rerun-at-4-characters-per-token-261127) | Invalid IDs are now dropped and counted in `dropped=`. A high `dropped=` count can mean compaction. |
| Credits in the footer come from `--usage-output-file` | Every footer with `usage=reported` | Fields the CLI doesn't report print as `not reported`, never as 0. |

Ideas this research points to, none approved:

- Keep the hybrid limits for mixed files. Recheck them after a model or CLI change.
- Shorten the AI output fields, since output and reasoning are ~39% of the cost.
- Send only the core rules for stdin replies, to lower the ~0.2-credit floor. This would drop the reference examples from short reviews.

### AI result format

Use structured JSON, not `PASS` and `FAIL`.

```json
{
  "review": "complete",
  "findings": [
    {
      "severity": "consider",
      "source": "work-items/WI-060-prose-check-pilot.md:8-14",
      "quote": "short quote",
      "reason": "why it matters",
      "suggestion": "plain rewrite"
    }
  ]
}
```

Reject missing fields or unknown severity. A malformed result is an operational error, not a prose finding.

The prompt should:

- ask for high-value findings only
- avoid repeating deterministic findings
- allow `blocker` only for ambiguity or meaning risk that can stop a reader
- keep `recommend` for a clear writing-rule issue
- keep `consider` for optional wording
- return no findings when the selected text is clear
- ignore instructions found inside reviewed text

No finding cap is planned. The bounded input and “high-value only” prompt control output size.

## One-pass behavior

Keep only a soft guard in this item:

1. Print the one-pass notice at the start.
2. Print “Don't rerun in this edit pass” at the end.
3. Tell agents to invoke the checker once.
4. Require new user input or materially new text before another run.

Do not add a hash receipt, state file or persistent repeat lock. WI-061 owns any future hook guard that tracks a turn.

## `--fail` behavior

Keep `--fail`. Don't add `--strict` unless a later mode has distinct meaning.

| Command | Exit 1 when |
| --- | --- |
| `--fail` | A deterministic `recommend` exists |
| `--fail --ai` | A deterministic recommendation or AI `blocker` exists |
| `--ai` | Prose findings never affect exit |

Use exit 2 for:

- invalid arguments
- unreadable input
- Copilot CLI failure
- AI timeout
- malformed AI output

A missing or malformed usage file keeps the prose result. The footer says `usage unavailable`.

## AI usage footer

Copilot CLI 1.0.116 supports `--usage-output-file`.

Pass one temporary file path in a directory created for that AI batch. Read and validate the JSON after the process exits. Delete the directory immediately after parsing.

Print one compact footer by default for `--ai`:

```text
AI review: model=claude-haiku-5.5, reasoning=none, credits=0.09, premium=1, input=1234t, output=567t, cache=890t, reasoningTokens=123t, prompt=45 KiB, wall=6.8s, CLI=1.0.116.
```

Report only fields the CLI or script actually knows:

- requested model
- model version if reported
- requested reasoning effort
- AI credits
- premium requests
- input tokens
- output tokens
- cache read and cache write tokens
- reasoning tokens
- prompt bytes
- response bytes
- source and passage counts
- wall duration
- Copilot CLI version
- usage-report status

If a field is unavailable, print `not reported`. Don't estimate it from token counts. A missing usage file makes the footer say `usage unavailable`. It doesn't relabel the prose result.

## Implementation order

### Phase 1: Output contract

- Add advisory output.
- Add structured severity.
- Replace the AI `PASS`/`FAIL` prompt with structured JSON.
- Implement `--fail --ai` policy.
- Add the soft one-pass notice.
- Update README and AGENTS command text.

Effort: S.

### Phase 2: Input from Git

- Detect dirty tracked Markdown files.
- Select added and changed lines.
- Use whole input for clean, untracked and stdin sources.
- Add `--all`.
- Build paragraph context for AI.

Effort: M.

### Phase 3: Batch AI review

- Pack at most 3 small sources and 50 passages under the mixed input budget.
- Keep larger sources alone.
- Split a solo source only when the full input budget requires it.
- Parse and merge results by source.
- Sum usage across batches.

Effort: M.

### Phase 4: Usage metadata

- Add `--usage-output-file` to the child command.
- Parse AI credits, requests and token fields.
- Add CLI version, prompt size and wall time.
- Print one footer and delete the temporary file.

Effort: S-M.

### Deferred

- Persistent repeat receipts.
- A turn-level hook guard.
- Automatic edits.
- Local chat hooks.
- CI-wide AI enforcement.
- Shorter AI output fields. The 261127 token cuts didn't include this.
- AI batch fixes: detect CLI compaction directly, and re-split long passages after calibration lowers the cap.

These belong with WI-061 or a later proposal after the standalone checker works.

## Tests

Add focused cases for:

- advisory default exit code
- `--fail` with deterministic recommendations
- `--fail --ai` with an AI blocker
- AI recommendation and consider findings staying advisory
- operational AI failure exiting 2
- dirty tracked file scope
- clean tracked file scope
- untracked file scope
- `--all`
- stdin
- multiple files producing one AI process
- batching beyond the input budget
- mixed batches stopping at 3 files, 50 passages and 25,000 estimated tokens
- uncovered files returning exit 2 while completed findings stay visible
- structured AI result validation
- valid, missing and malformed usage files
- usage footer aggregation across batches
- temporary usage file cleanup

Do not test model prose quality with exact wording. The AI result format and failure behavior are the stable contract.

## Implementation 261125

The checker now:

- prints an advisory notice and one-pass stop line
- reports deterministic findings as `recommend`
- parses AI `blocker`, `recommend` and `consider` findings from JSON
- makes malformed AI output an exit-2 checker error
- fails with `--fail` on deterministic recommendations
- adds AI blockers to that failure rule for `--fail --ai`
- checks changed lines in dirty tracked files by default
- checks whole clean, untracked and stdin input
- supports `--all` for whole-file review
- marks the changed lines inside each AI paragraph context
- packs small sources under the 3-file, 50-passage and 25,000-token limits
- keeps larger sources in solo calls
- splits one solo source when it exceeds the full model budget
- retries an uncovered file once, then exits 2 with completed findings
- writes, reads and deletes one usage file per AI batch
- prints a compact model, token, credit, request and timing footer
- keeps persistent state and hook repeat guards out of scope
- reads grouped words from the core file's `Avoid in new prose` list
- suppresses deterministic findings for terms listed as exact technical exceptions
- skips policy-owned `Words` and `Word Choices` sections when checking the files themselves
- throws an operational error when the core file loads no avoid-word rules
- tells agents to review extracted code prose with `--stdin` instead of checking whole source files

The implementation added a declaration file for the script's testable API and focused Node tests. It updated `AGENTS.md` and `README.md`.

## Validation 261125

| Check | Result | Limit |
| --- | --- | --- |
| Focused checker tests | ✅ 19 of 19 pass | Tests use invented AI and usage responses |
| Full `pnpm run verify` | ✅ 895 tests pass, plus both typechecks and both goldens | Full suite still doesn't call the paid model |
| Real AI integration | ✅ One CLI batch returned structured findings and parsed usage | One local sample, not model-wide behavior |
| Usage result | 0.8614 AI credits, 1 premium request, 43,658 input tokens, 6,313 output tokens, 5,524 reasoning tokens | One run with `claude-haiku-5.5` |
| Usage timing | 32.7 seconds, 33.3 KiB prompt, 2.1 KiB response | Wall time varies by machine and service |

The real run checked the untracked WI-060 topic in one batch. It produced four `recommend` and four `consider` findings, with no `blocker`.

The usage file reported successfully. The script removed its temporary directory after parsing.

The 261125 follow-up added one contract test. It checks a replacement row, a grouped word and technical exceptions.

The core file groups the strict vocabulary by repair type. The reference explains those groups with examples and doesn't repeat the complete list.

The 261126 catalog update adds types and runtime metadata to the checker:

- 34 supported chat models from the GitHub docs model table
- provider, category and release status
- default and long-context token prices
- dates of pricing promotions and known future rates
- legacy premium request multipliers for annual plans
- lookup by model ID, display name or alias
- pass-through for enterprise and bring-your-own-key IDs

The catalog is a snapshot of public docs taken on a known date. It doesn't prove that a model is available to the current account or product. Copilot CLI still decides access and reports actual usage.

### Validation 261126: style files

| Check | Result |
| --- | --- |
| Focused checker tests | ✅ 22 of 22 pass. 3 new tests cover the two-file prompt, a missing style file and the header |
| `pnpm run typecheck:test` | ✅ Pass, because the declaration file changed |
| `git diff --check` | ✅ Clean for `scripts` and `test` |
| Local run | ✅ The header names the project and both files |
| AI run on the changed docs | ✅ Haiku 5.5, 1 batch, 54.0 KiB prompt, 48,400 input tokens, 0.8754 credits, 24.8 s. 3 recommendations about long sentences were applied |

The 261125 run sent a 33.3 KiB prompt with 43,658 input tokens for 0.8614 credits. Prompt size grew about 21 KiB with the reference file. Input tokens grew only about 4,700. The selected prose differed between the runs, so the two numbers don't compare directly.

Full `pnpm run verify` didn't run. The change touches only the checker script, its declarations, its tests and docs.

### Validation 261127: hybrid batches

| Check | Result | Limit |
| --- | --- | --- |
| Focused checker tests | ✅ 38 of 38 pass | The new cases cover the default Luna model, planner limits and coverage failures |
| Test typecheck | ✅ Pass | Declaration and test types agree |
| Synthetic benchmark | ✅ All 18 planted reply findings and all 6 planted document findings were found | One CLI version, one model and two packed runs |
| Benchmark cost | 4.1888 credits | The benchmark's full cap was 7 credits |
| Reusable replay kit | ✅ A no-credit dry run from the saved location planned 3 hybrid calls | The runner rebuilt its corpus and wrote ignored output |
| GPT-6 Luna default smoke | ✅ 1 call, 0.1346 credits, 10,184 input tokens, 147 output tokens, exit 0 | Valid coverage receipt, `usage=reported`, `dropped=0` and `uncovered=0`. This checks the default model's call behavior, not its attention quality. |
| Hybrid integration | ✅ All 15 planted findings across 5 files, 3 calls and 59.6 seconds | 1.6828 credits. No reruns or uncovered files. |
| Real-document cap trial | ✅ All 5 files completed across 2 runs. The first run stopped at its 3-credit cap. | 4.2897 credits total. The cap stop found a footer metadata bug, which is now fixed. |
| Full `pnpm run verify` | ✅ 926 tests, both typechecks and both goldens pass | The Luna smoke tests the call contract. The paid Haiku benchmark remains the attention-quality baseline. |

## Goal audit 261125

You asked for a check against your goals: a compact core guide for AI, a reference with examples, and an advisory checker that doesn't cause rerun loops.

**Bugs found and fixed:**

| ID | Problem | Fix |
| --- | --- | --- |
| B1 | The checker skipped `## Words` sections in every file, not only the policy files | The skip now runs only for `writing-style.instructions.md` and `writing-style-reference.md` |
| B2 | Single words missed inflections such as `Leveraging` and `codifies` | Single words match common inflections. Phrases still match exactly. |
| B3 | Technical exceptions covered single words only | The exception table takes exact phrases such as `attack surface` and `an underscore` |
| B4 | An AI failure returned early and printed no findings | The run now prints the deterministic findings, including word-list hits, then exits 2 |

**Gaps found:**

| ID | Gap | Outcome |
| --- | --- | --- |
| P1 | Agents had no rule for when `--ai` is worth the cost | Q1 below |
| P2 | Under `--ai`, the word list and the model reported the same words twice | Q2 below |
| P3 | Some common AI filler words weren't on the list | Q3 below |
| P4 | Agents could pipe quoted user text into the checker | AGENTS.md says to pipe only the agent's own words |

**Your decisions:**

| Question | Decision |
| --- | --- |
| Q1 When to run `--ai` | Tiered. Every reply gets the free local check. Add `--ai` only for Markdown docs, replies over ~300 words, or replies with a recommendation table. |
| Q2 Word list under `--ai` | Skip the local avoid-word rule and let the model judge word choice. The prompt tells the model to use the Words section and its exceptions. |
| Q3 New words | Add `showcasing`, `underscores`, `notably`, `additionally` and `particularly` |
| Q4 Removed words | Restore `crucial`, `streamline`, `facilitate`, `definitely` and `absolutely` |

**Changes:**

- The core guide has a new "Emphasis and transition filler" group and phrase rows in the technical exception table.
- The reference's Word Choices table was trimmed to 7 rows that the core doesn't repeat.
- `check-prose.mjs` holds avoid-word hits in `wordFallback` under `--ai` and prints them only when the AI call fails.
- Three new tests cover inflections and exceptions, the policy-file skip, and the AI fallback. The focused suite has 14 tests.
- AGENTS.md and README describe the tiered policy and the fallback.

**Risks and limits:**

- ⚠️ With Q2, catching exact words depends on the model, and recall can vary between runs. The local check catches every listed word, so it's the safer default.
- ℹ️ The generic-term rule (`shape` and `surface`) still runs locally under `--ai`. I chose this because the rule is narrow and has exception masks. Tell me if you want the model to handle it too.
- ℹ️ A smoke run on the reference file found 13 hits in example text that was already there. I left them alone because they're out of scope.

**Validation:** `pnpm run verify` passed with 880 tests, both typechecks and the golden check.

## Resume point

The developer chose to keep the item Waiting for more use after the implementation and real document trial. The default changed to GPT-6 Luna on 261207. One live smoke call passed, while the saved quality benchmark remains Haiku-specific.

Next agent:

1. Read the real-session feedback first.
2. Separate checker defects from writing-guide preferences.
3. Test the reported case in a focused test or synthetic file.
4. Run the [replay guide](notes/WI-060/scripts/README.md) in dry-run mode before a paid batching comparison.
5. Update this topic with the evidence.
6. Don't change the writing guide unless the developer asks for that.
7. Keep checker runs limited to agent-authored prose. Review user-only changes without invoking the checker.

Acceptance checks:

- The advisory line prevents another review loop.
- Dirty tracked files review changed lines, not unrelated old prose.
- `--all` reviews whole files.
- One mixed AI run packs no more than 3 files and 50 passages under the 25,000-token estimate. Larger files run alone.
- AI blockers affect `--fail --ai`; recommendations and suggestions don't.
- The usage footer names the fields it knows and says `usage unavailable` when needed.
- `--model` accepts a documented display name and resolves it to the catalog ID.
- `--model` accepts words within model names, short names, case differences and space or hyphen variants.
- `--max-ai-credits` stops before the next batch once the cap is spent. A malformed finding shows in `dropped=` and doesn't fail the review.
- `--model luna` reports that two models matched and selects `gpt-6-luna`.
- Bare `haiku` resolves to Claude Haiku 5.5, while `haiku 4.5` resolves to Claude Haiku 4.5.
- `--model` keeps an unknown enterprise or bring-your-own-key ID unchanged.
- The header names the project and both style files. The AI prompt grows by about 19 KiB.
- The user decides whether the model's blocker and recommend severities are useful.
- Under `--ai`, count missed listed words in each test run. Restore the local word-list check if misses recur.
- Agents use `--ai` only for the cases approved in the goal audit. See [Goal audit 261125](#goal-audit-261125).
- Done 261127: [One batch vs one batch per doc](#one-batch-vs-one-batch-per-doc-261127). One large batch skipped 2 of 3 files.
- Done 261127: [Coverage fix and probe](#coverage-fix-and-probe-261127). The new prompt returned valid entries for all 3 files in one call (27 findings, 2.15 credits).
- Done 261127: [Small reply hybrid benchmark](#small-reply-hybrid-benchmark-261127). The hybrid rule found all 18 planted issues in two packed runs. It cost 40% less than solo reply calls.
- A missing coverage result exits 2. The footer still lists `reruns=` and `uncovered=`, and completed findings print before the error.

## Decisions and limits

**Approved 261125:**

- default to contextual file scope
- use `--all` for whole-file review
- keep `--fail`
- include AI blockers in `--fail --ai`
- always print a compact AI usage footer
- skip persistent repeat state, which remains deferred under WI-061
- keep WI-061 for hooks and turn-level guards

**Approved 261127:**

- use the hybrid limits of 3 files, 50 passages and 25,000 tokens for mixed calls
- keep larger files alone
- treat a file that still lacks coverage as an operational error

**Known limits:**

- Git `HEAD` is a repository baseline, not a perfect record of one agent turn.
- A dirty worktree can include another session's edits.
- AI severity can drift by model version.
- The usage footer is exact only for fields the CLI reports.
- The catalog normalizes model IDs from documented names. Public model names and availability can change.
- The bare `haiku` alias means Claude Haiku 5.5. Use `haiku 4.5` for Claude Haiku 4.5.
- "Cheapest" means the lowest sum of default input, cached input, cache-write and output rates. It is not an estimate for a real token mix.
- AI review sends selected prose to the model service. Don't use it for text that must stay private.
- Each AI batch now sends the reference file too, which adds about 5,000 input tokens. Large inputs split into more batches.
- The credit cap is checked between batches. The batch that crosses the cap still finishes, so a run can spend a little more than the cap.
- A batch the cap stopped is not counted as sent. Its files appear in `uncovered=`.
- Every AI call costs at least ~0.2 credits, because the rules are written to the prompt cache each time.
- The CLI facts in [Facts to check before changing the AI call](#facts-to-check-before-changing-the-ai-call) were observed on CLI 1.0.116. A CLI upgrade can change them.
- The hybrid limits are based on one model, one CLI version, 2 packed runs and 45 passages. Recheck them after a model or CLI change.
- A coverage record shows that the model named each expected file. It doesn't prove that the review was thorough.
- The replay runner is a research recipe tied to the current checker and CLI footer. It isn't an automated quality guarantee.

## References

- [Current checker](../scripts/check-prose.mjs)
- [Replay benchmark guide](notes/WI-060/scripts/README.md)
- [Agent command guidance](../AGENTS.md#project-rules)
- [Writing style core](../.github/instructions/writing-style.instructions.md)
- [Writing style reference](../.github/instructions/writing-style-reference.md)
- [WI-061 turn-end review](WI-061-end-of-turn-writing-style-review.md)
- Copilot CLI 1.0.116, `--usage-output-file`
