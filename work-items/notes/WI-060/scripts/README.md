# WI-060 prose benchmark

This folder explains how to test the way the prose checker groups files into AI calls.
It isn't a production command or an automated test.

## What it checks

The runner creates five synthetic Markdown files:

| Input | Purpose |
| --- | --- |
| 100-word reply | Test a short reply in a mixed batch |
| 500-word reply | Test a medium reply in a mixed batch |
| 1,000-word reply | Test a long reply in a mixed batch |
| 36 KB document | Test a larger solo file |
| 91 KB document | Test a larger solo file with more passages |

Each file has three planted words: one near the start, one near the middle and one near the end.
The scorer checks the checker output for all three words at their source lines.
Coverage shows whether the checker found all three planted words in each file.
It doesn't prove that the model reviewed every passage.

## Run without credits

Prepare the corpus and inspect the hybrid plan:

```powershell
node work-items\notes\WI-060\scripts\benchmark.mjs --mode hybrid
```

The command starts no AI process.
It writes the generated corpus, manifest and summary under a new folder in `temp-tool-output`.
Inspect these modes:

| Mode | Calls | Question |
| --- | ---: | --- |
| `strict` | 5 | What happens when every file runs alone? |
| `hybrid` | 3 | Do three short replies share one call, while larger files run alone? |
| `large` | 1 | What happens when all files share one call? |
| `all` | 9 | How do all three plans compare? |

## Run a paid trial

Add `--paid` only after reviewing the dry run:

```powershell
node work-items\notes\WI-060\scripts\benchmark.mjs --paid --mode hybrid --credit-cap 4
```

The runner passes the remaining cap to the checker for each call.
It stops before the next call when the estimate would exceed the cap.
A running call can still cross that cap and finish.

Keep the cap at or below 7 credits.
The runner rejects larger values.
Read the printed `Measured credits` total before another paid run.

## Find the output

Each run uses a new dated folder under `temp-tool-output`.
This keeps earlier evidence and avoids overwriting a changed corpus.
The command prints the new folder's summary path.

## When to rerun it

Rerun after changing the AI prompt, batch limits, passage format, model or Copilot CLI version.
Record the model, CLI version, canary score, credits and coverage result in [WI-060](../../WI-060-prose-check-pilot.md).

The script pins `claude-haiku-5.5`.
The saved 261127 results are a baseline for that one model and CLI version.
They aren't a stable quality guarantee for another model.

## Evidence policy

Keep `benchmark.mjs` and this guide in Git.
Keep generated corpus files, manifests, summaries and model output in ignored `temp-tool-output` folders.
Don't add real chat text, files from sister projects or private user data to this corpus.
