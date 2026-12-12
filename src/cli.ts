import { promises as fs } from 'node:fs';
import { checkExportOutputHash, keepFailedExportCopy, readExportCopy, saveExportCopy } from './session/source-snapshot.ts';
import type { ExportOutputHashCheck } from './session/source-snapshot.ts';
import { cleanSourceCache, discardCapture, finishCapture, keepCaptureDuringFailure, leaseCapture, legacySourceCacheSizes, listFailureLogs, listSourceCache, listStaleRegistrations, sourceCacheRoot, sourceCacheSize } from './session/source-cache.ts';
import { exportFailureFromReport, failureDetails, writeFailureLog } from './verify/export-failure.ts';
import type { ExportFailure } from './verify/export-failure.ts';
import path from 'node:path';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import type { Census } from './types.ts';
import { CLI_LISTING_HELP, parseArgs } from './args.ts';
import { installAgentFiles } from './install.ts';
import { loadSession, renderSession } from './index.ts';
import type { FenceRepairs } from './index.ts';
import { buildExportSummary, formatExportSummary } from './export-summary.ts';
import { getWorkspaceRoot, resolveOutputPath, workspacePath } from './host.ts';
import { looksLikeSessionArgument, SessionSelectionError } from './session/locate.ts';
import { questionWarningLines } from './session/questions.ts';
import { resolveUserDataRoot, UserDataRootError } from './session/roots.ts';
import { inventorySessions } from './session/inventory.ts';
import { formatSessionListing, formatSessionListingHtml } from './session/listing.ts';
import { collectListingEvidence } from './session/listing-evidence.ts';
import { buildChatInfo, formatChatInfo, formatChatInfoFull, formatChatInfoJson, selectChatInfoOccurrence } from './session/chat-info.ts';
import { formatDetailedSessionListingHtml } from './session/detailed-listing.ts';
import { compressDetailedListingHtml } from './session/compressed-listing.ts';
import { defaultListingHtmlPath, writeListingHtml, writeListingReportDirectory } from './session/listing-report.ts';
import { selectListingSessions } from './session/listing-selection.ts';
import { ListingMetadataCache } from './session/listing-metadata-cache.ts';
import { formatListingCsv, formatListingJson, listingScopeObject } from './session/listing-output.ts';
import { formatListingGroups, formatListingGroupsCsv, formatListingGroupsJson } from './session/listing-groups.ts';
import {
  buildCleanupReview, cleanupTerminalColor, collectCleanupExportInventory, formatCleanupCsv, formatCleanupGroupsCsv, formatCleanupGroupsJson,
  formatCleanupJson, formatCleanupReview, formatCleanupReviewHtml,
} from './session/cleanup-review.ts';
import { writeCleanupPowerShellScript, writeCleanupRestoreScript } from './session/cleanup-script.ts';
import { writeArchive } from './archive-writer.ts';
import type { CompanionArtifact } from './export-policy.ts';
import {
  GENERIC_TOOL_PAYLOAD_KINDS, HANDLED_RESPONSE_KINDS, HANDLED_TOOL_PAYLOAD_KINDS,
  IGNORED_RESPONSE_KINDS, KNOWN_UNSEEN_KINDS, VALIDATED_AGAINST,
} from './session/classify.ts';
import { buildJournalCrossCheck, buildRenderReport, buildVerificationReport } from './verify/layers.ts';
import { buildLossAccount } from './verify/loss-account.ts';
import { buildLocalVerifyJson } from './verify/json-report.ts';
import { companionLinkStatus, localImageLocators, readLinkedArchiveCompanions, readLinkedImageCompanions, verifyLocalImages } from './verify/images.ts';
import { buildParserCheck, formatParserCheck, loadMarkdownParser } from './verify/parser-check.ts';
import { printLossAccount } from './verify/loss-report.ts';
import { removeFrozenSource, runSdkCommand } from './sdk-cli.ts';
import { renderVerificationExplanation, reserveVerificationExplanationPath, writeVerificationExplanation } from './verify/explanation.ts';
import type { LocalVerificationJson } from './verify/json-report.ts';
import {
  GOLDEN_DIGEST_PATH,
  GOLDEN_EXPECTED_RENDER_PATH,
  GOLDEN_FIXTURE_PATH,
  GOLDEN_SYNTHETIC_NOTES,
  SNAPSHOT_DIR,
  buildDigest,
  createGoldenScratchRun,
  diffDigest,
  normalizeRender,
  snapshotPath,
} from './verify/golden.ts';
import { clip, errorLabel, thousands } from './text.ts';
import type { VerificationExplanationInput } from './verify/explanation.ts';
import { shouldWriteDiagnosticBundle, writeDiagnosticBundle } from './verify/diagnostic-bundle.ts';
import type { DiagnosticBundleInput } from './verify/diagnostic-bundle.ts';
import { localDiagnosticSchemaRecords, questionDiagnosticSchemaRecords } from './verify/diagnostic-source.ts';

// Command line front end. Turns a VS Code Copilot chat session into one human-readable Markdown
// archive, or checks an existing one. Full contract, layout, and visual-design rules live in
// docs/SPEC.md - read that first for *why*.
//
// This file is the only one under src/ that prints or exits. Everything it calls returns a value;
// the functions below turn those values into console output. `index.ts` holds the pipeline, so a
// program that wants the same result without the printing imports that instead.
//
// Default is discovery. Exports require an explicit source or --current.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(__dirname, '..');


async function openListingHtml (filePath: string): Promise<void> {
  const target = path.resolve(filePath);
  if (process.env.CCE_TEST_OPEN_LOG) {
    await fs.writeFile(process.env.CCE_TEST_OPEN_LOG, `${target}\n`, 'utf8');
    return;
  }
  if (process.env.NODE_TEST_CONTEXT)
    return;
  const command = process.platform === 'win32' ? 'explorer.exe'
    : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(command, [target], { detached: true, stdio: 'ignore', windowsHide: true });
  child.once('error', () => {});
  child.unref();
}

async function siblingCompanionText (output: string, markdown: string): Promise<string> {
  const companions = await readLinkedArchiveCompanions(markdown, output);
  return companions.filter((item) => item.mediaType.startsWith('text/'))
    .map((item) => Buffer.from(item.bytes).toString('utf8')).join('\n');
}

async function writeExplanationForCli (input: VerificationExplanationInput, quiet = false): Promise<boolean> {
  try {
    const reportPath = await writeVerificationExplanation(input);
    reportPath && !quiet && console.log(`Verification report: ${workspacePath(reportPath)}`);
    return true;
  } catch (error) {
    console.error(`Verification report could not be written: ${errorLabel(error)}`);
    return false;
  }
}

type DiagnosticWriteStatus = 'failed' | 'not-needed' | 'written';

function companionCheck (statuses: Awaited<ReturnType<typeof companionLinkStatus>>) {
  return {
    linked: statuses.reduce((total, status) => total + status.linked, 0),
    present: statuses.reduce((total, status) => total + status.present.length, 0),
    missing: statuses.reduce((total, status) => total + status.missing.length, 0),
    unlinked: statuses.reduce((total, status) => total + status.unlinked.length, 0),
  };
}


async function writeDiagnosticsForCli (
  input: DiagnosticBundleInput,
  quiet = false,
  explanation?: VerificationExplanationInput,
): Promise<DiagnosticWriteStatus> {
  if (!shouldWriteDiagnosticBundle(input))
    return 'not-needed';
  let reportPath: string | null = null;
  try {
    if (explanation && input.archivePath && (input.report || input.failure))
      reportPath = await reserveVerificationExplanationPath(input.archivePath);
    const result = await writeDiagnosticBundle({ ...input, explanationPath: reportPath });
    if (!result) {
      reportPath && await fs.rm(reportPath, { force: true });
      return 'not-needed';
    }
    let explanationWritten = false;
    if (reportPath && explanation) {
      explanationWritten = await writeExplanationForCli({
        ...explanation,
        reportPath,
        diagnostic: result,
        schemaRecords: input.schemaRecords,
        imageLocators: input.imageLocators,
      }, true);
    }
    if (reportPath && !explanationWritten)
      return 'failed';
    const print = quiet ? console.error : console.log;
    print(`Diagnostic task: ${workspacePath(result.taskPath)}`);
    print(`Diagnostic manifest: ${workspacePath(result.manifestPath)}`);
    result.evidenceDirectory && print(`Diagnostic evidence: ${workspacePath(result.evidenceDirectory)}`);
    print(`Diagnostic privacy scan: ${result.commonPatternsFound} common pattern(s) found. Review before sharing; a zero is not a clean bill of health.`);
    print(reportPath
      ? `Plain-English report: ${workspacePath(reportPath)}`
      : 'Plain-English report: not written for this run.');
    return 'written';
  } catch (error) {
    reportPath && await fs.rm(reportPath, { force: true }).catch(() => {});
    console.error(`Diagnostic bundle could not be written: ${errorLabel(error)}`);
    return 'failed';
  }
}

function printVerificationReport (report: ReturnType<typeof buildVerificationReport>) {
  console.log('Verifier summary');
  console.log(`- Requests (journal): ${report.rawRequestCount}`);
  console.log(`- Turns (parsed): ${report.parsedTurnCount}`);
  console.log(`- Prompt mismatches: ${report.promptMismatches}`);
  console.log(`- Response mismatches: ${report.responseMismatches}`);
  console.log(`- Thought mismatches: ${report.thoughtMismatches}`);
  console.log(`- Tool-call mismatches: ${report.toolMismatches}`);
  console.log(`- Terminal-output mismatches: ${report.terminalMismatches}`);
  console.log(`- Tool-call order mismatches: ${report.orderMismatches}`);
  console.log(`- Thought order mismatches: ${report.thoughtOrderMismatches}`);
  console.log(`- Missing turns: ${report.missingTurns}`);
  console.log(`- Extra turns: ${report.extraTurns}`);
  if (report.crossTurnDuplicates.length) {
    console.log(`- Cross-turn toolCallId duplicates (same id under >1 turn): ${report.crossTurnDuplicates.length}`);
    for (const dup of report.crossTurnDuplicates.slice(0, 10)) {
      console.log(`  - ${dup.toolCallId}:`);
      for (const occ of dup.occurrences)
        console.log(`      turn ${occ.turn} - ${occ.toolId} (${occ.isComplete ? 'complete' : 'incomplete'}): ${occ.summary}`);
    }
  } else {
    console.log('- Cross-turn toolCallId duplicates: none');
  }
  if (report.compactChecks.length) {
    console.log('- Compact checks:');
    for (const check of report.compactChecks) {
      console.log(`  - ${check.requestId}: raw compact response=${check.hasCompactResponseRaw ? 'yes' : 'no'}, parsed compact response=${check.hasCompactResponseParsed ? 'yes' : 'no'}`);
    }
  }
  if (report.mismatches.length) {
    console.log('- Detailed mismatches:');
    for (const mismatch of report.mismatches)
      console.log(`  - [${mismatch.kind}] ${mismatch.requestId || 'n/a'} - ${mismatch.detail}`);
  } else {
    console.log('- Detailed mismatches: none');
  }
}

// Schema-drift report. Unlike the other layers this one does not compare the export to itself:
// it asks whether the journal contained anything this build has no handler for.
function printCensusReport (census: Census) {
  const total = [...census.seen.values()].reduce((sum, count) => sum + count, 0);
  console.log('Schema census (response items vs handled kinds)');
  console.log(`- Response items walked: ${thousands(total)} across ${census.seen.size} distinct kind(s)`);
  console.log(`- Validated against: ${VALIDATED_AGAINST}`);
  const rendered = [...census.seen.entries()]
    .filter(([kind]) => HANDLED_RESPONSE_KINDS.has(kind) || kind === '(implicit text)')
    .sort((left, right) => right[1] - left[1]);
  console.log(`- Handled kinds: ${rendered.map(([kind, count]) => `${kind}=${count}`).join(', ') || 'none'}`);
  const empty = [...census.dropped.entries()].filter(([kind]) => HANDLED_RESPONSE_KINDS.has(kind) || kind === '(no kind or value)');
  console.log(`- Handled but empty (streamed partials): ${empty.map(([kind, count]) => `${kind}=${count}`).join(', ') || 'none'}`);
  const ignored = [...census.dropped.entries()].filter(([kind]) => IGNORED_RESPONSE_KINDS.has(kind));
  console.log(`- Dropped by design: ${ignored.map(([kind, count]) => `${kind}=${count}`).join(', ') || 'none'}`);
  console.log(`- Known but never observed here (not suppressed - reported as unhandled if they appear): ${[...KNOWN_UNSEEN_KINDS].join(', ')}`);
  const payloadKinds = (predicate: (kind: string) => boolean) => [...census.toolData.entries()]
    .filter(([kind]) => predicate(kind))
    .sort((left, right) => right[1] - left[1])
    .map(([kind, count]) => `${kind}=${count}`)
    .join(', ') || 'none';
  console.log(`- toolSpecificData lifted into fields: ${payloadKinds((kind) => HANDLED_TOOL_PAYLOAD_KINDS.has(kind))}`);
  console.log(`- toolSpecificData rendered generically (reviewed): ${payloadKinds((kind) => GENERIC_TOOL_PAYLOAD_KINDS.has(kind))}`);
  if (census.unrecognizedToolData.length) {
    console.log(`- UNRECOGNIZED toolSpecificData kinds: ${census.unrecognizedToolData.length}`);
    for (const [kind, count] of census.unrecognizedToolData)
      console.log(`    ${kind}: ${thousands(count)} occurrence(s)`);
    console.log('    Content still renders, as a generic JSON dump. Lift it in classifyNode, or add the kind to GENERIC_TOOL_PAYLOAD_KINDS once that dump is confirmed acceptable.');
  } else {
    console.log('- Unrecognized toolSpecificData kinds: none');
  }
  if (census.unhandled.length) {
    console.log(`- UNREVIEWED response kinds (strict verification fails until reviewed): ${census.unhandled.length}`);
    for (const [kind, count] of census.unhandled)
      console.log(`    ${kind}: ${thousands(count)} occurrence(s)`);
    console.log('    Unknown response records are retained as raw JSON when their kind is available. Review the payload, then add a semantic branch, approve generic output in GENERIC_RESPONSE_KINDS, or add a deliberate ignore rule.');
  } else {
    console.log('- Unhandled kinds: none');
  }
  printQuestionWarnings(census);
}

/** Questions the exporter couldn't fully read. Strict verification fails on them, like unhandled kinds. */
function printQuestionWarnings (census: Census) {
  const warnings = census.questionWarnings ?? [];
  if (!warnings.length) {
    console.log('- Questions not fully read: none');
    return;
  }
  console.log(`- QUESTIONS NOT FULLY READ (strict verification fails until reviewed): ${warnings.length}`);
  for (const [key, count] of warnings)
    console.log(`    ${key}: ${thousands(count)} occurrence(s)`);
  for (const line of questionWarningLines(census.questionWarningDetails ?? []))
    console.log(`      ${line}`);
  console.log('    The boxes still render, with a warning and the recorded data. See docs/UPGRADING.md, "Questions to the user".');
}

function printJournalCrossCheck (report: ReturnType<typeof buildJournalCrossCheck>) {
  console.log('Raw-journal cross-check (independent tool-call re-derivation)');
  console.log(`- Distinct tool calls (journal walk): ${report.rawToolIds}`);
  console.log(`- Distinct tool calls (parsed turns): ${report.parsedToolIds}`);
  console.log(`- Thinking nodes in journal (incl. streamed partials): ${report.rawThinking}`);
  if (report.dropped.length)
    console.log(`- DROPPED by parser (in journal, absent from turns): ${report.dropped.length} e.g. ${report.dropped.slice(0, 3).join(', ')}`);
  if (report.invented.length)
    console.log(`- INVENTED by parser (in turns, absent from journal): ${report.invented.length} e.g. ${report.invented.slice(0, 3).join(', ')}`);
  if (!report.failed)
    console.log('- Tool-call identity: exact match');
}

function printRenderReport (report: ReturnType<typeof buildRenderReport>, target: string) {
  console.log(`Layer C - rendered file vs parsed turns (${target})`);
  for (const check of report.checks)
    console.log(`  - [${check.ok ? 'PASS' : 'FAIL'}] ${check.name} (${check.detail})`);
}

function printFenceRepairs (repairs: FenceRepairs) {
  repairs.html.length && console.log(`HTML escaped by the exporter: ${repairs.html.length} unclosed comment or raw-text tag(s) in chat text. Each is noted in the export as a representation change.`);
  if (!repairs.early.length && !repairs.turnEnd)
    return;
  const byKind = new Map<string, number>();
  for (const { kind } of repairs.early)
    byKind.set(kind, (byKind.get(kind) || 0) + 1);
  const kinds = [...byKind].map(([kind, count]) => `${kind}=${count}`).join(', ');
  console.log(`Code fences closed by the exporter: ${repairs.early.length} before the end of a turn${kinds ? ` (${kinds})` : ''}, ${repairs.turnEnd} at the end of a turn. Each is noted in the export as a representation change; early closes fail --strict.`);
}

function printDigestDiff (diffs: ReturnType<typeof diffDigest>) {
  for (const diff of diffs)
    console.log(`  - [${diff.path}] expected=${JSON.stringify(diff.expected)} actual=${JSON.stringify(diff.actual)}`);
}

// --- main ---
const parsed = parseArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  process.exit(1);
}
const {
  help: helpMode,
  list: listMode, reviewCleanup: reviewCleanupMode, reviewCleanupCategory, writeCleanupScript: writeCleanupScriptPath,
  cleanupOnly, cleanupExclude, cleanupDetails, cleanupBrief,
  restore: restoreFolder,
  info: infoMode, full: fullMode, current: currentMode, verify: verifyMode, strict: strictMode, json: jsonMode,
  explain: explainMode,
  showIgnored: showIgnoredMode, last25: last25Mode, limit, since, until, past, dateField, clients, kinds,
  fullIds: fullIdsMode, subagents: subagentsMode, find: findText, noHtml: noHtmlMode, detailed: detailedMode,
  compression: compressionMode, workspaces, repositories, locations, hints, uncatalogued, minSize, maxSize, noCache: noCacheMode, clearCache: clearCacheMode,
  exportable: exportableMode, notExportable: notExportableMode, open: openMode,
  sort, archived: archivedMode, active: activeMode, format: listingFormat, groupBy,
  golden: goldenAction, snapshot: snapshotAction,
  installSkill: installSkillTarget,
  workspaceRoot: workspaceRootArg, outDir: outDirArg, positionals: positionalArgs, htmlOutput: htmlOutputArg, reportDir: reportDirArg,
  userDataRoot: userDataRootArg, sdkEvents: sdkEventsArg,
  overwrite: overwriteMode,
  keepSource, keepSourceOnProblem, toolGroupOrder, cache: cacheMode, clean: cleanMode, dryRun, olderThanDays, yes, includeCorpus,
} = parsed.options;

if (helpMode) {
  console.log(CLI_LISTING_HELP);
  process.exit(0);
}

if (cacheMode) {
  try {
    let result = cleanMode ? await cleanSourceCache({ dryRun: true, olderThanDays: olderThanDays ?? undefined, includeCorpus }) : null;
    const entries = result?.entries ?? await listSourceCache();
    console.log(`Private source cache: ${sourceCacheRoot()}`);
    console.log('Created (UTC) | Age (days) | Kind | Bytes | Files | Status | Capture');
    for (const entry of entries) {
      console.log(`${entry.createdAt} | ${Math.max(0, (Date.now() - Date.parse(entry.createdAt)) / 86_400_000).toFixed(2)} | ${entry.kind} | ${entry.bytes} | ${entry.files} | ${entry.active ? 'in use' : entry.kept ? 'kept' : 'abandoned'} | ${entry.directory}`);
      result && console.log(`  ${result.selected.some((target) => target.directory === entry.directory) ? 'Eligible' : 'Skipped'}`);
      for (const output of entry.outputs)
        console.log(`  Export: ${output}`);
    }
    console.log(`Total: ${entries.length} captures, ${entries.reduce((sum, entry) => sum + entry.bytes, 0)} bytes.`);
    const stale = result?.stale ?? await listStaleRegistrations();
    for (const item of stale) {
      console.log(`Stale registration (capture folder missing) | ${item.modifiedAt} | ${item.directory}`);
      result && console.log(`  ${result.selectedStale.some((target) => target.file === item.file) ? 'Eligible' : 'Skipped'}`);
    }
    stale.length && !result && console.log(`${stale.length} stale registrations hold no chat data. Remove them with --cache --clean.`);
    for (const log of result?.failureLogs ?? await listFailureLogs()) {
      console.log(`Failure log | ${log.modifiedAt} | ${Math.max(0, (Date.now() - Date.parse(log.modifiedAt)) / 86_400_000).toFixed(2)} days | ${log.bytes} bytes | ${log.file}`);
      result && console.log(`  ${result.selectedFailureLogs.some((target) => target.file === log.file) ? 'Eligible' : 'Skipped'}`);
    }
    for (const legacy of await legacySourceCacheSizes())
      console.log(`Legacy cache (report only): ${legacy.directory} | ${legacy.bytes} bytes | ${legacy.files} files`);
    if (result && !dryRun && (result.selected.length || result.selectedFailureLogs.length || result.selectedStale.length)) {
      let approved = yes;
      if (!approved && process.stdin.isTTY && process.stdout.isTTY) {
        const prompt = createInterface({ input: process.stdin, output: process.stdout });
        try {
          approved = /^(?:y|yes)$/iu.test((await prompt.question('Delete the eligible captures, their receipts, stale registrations and cached failure logs? [y/N] ')).trim());
        } finally {
          prompt.close();
        }
      }
      if (approved)
        result = await cleanSourceCache({ yes: true, includeCorpus, olderThanDays: olderThanDays ?? undefined, targets: result.selected, failureLogTargets: result.selectedFailureLogs, staleTargets: result.selectedStale });
      else
        console.log('Nothing deleted. Noninteractive deletion requires --yes; interactive confirmation defaults to No.');
    }
    if (!result || result.dryRun) {
      const size = await sourceCacheSize();
      console.log(`Cache directory: ${size.bytes} bytes including receipts and registrations; external corpus snapshots: ${size.externalSnapshotBytes} bytes.`);
    }
    if (result)
      console.log(`${result.dryRun ? 'Would remove' : 'Removed'} ${result.selected.length} captures and their receipts; ${result.selectedStale.length} stale registrations; ${result.selectedFailureLogs.length} cached failure logs; ${result.dryRun
        ? result.selected.reduce((sum, entry) => sum + entry.bytes, 0) + result.selectedFailureLogs.reduce((sum, log) => sum + log.bytes, 0) : result.freedBytes} bytes ${result.dryRun ? 'eligible' : 'freed'}.`);
    process.exit(0);
  } catch (error) {
    console.error(errorLabel(error));
    process.exit(1);
  }
}

if (installSkillTarget) {
  try {
    const installed = await installAgentFiles(installSkillTarget);
    for (const file of installed)
      console.log(`${file.replaced ? 'Replaced' : 'Created'}: ${file.destination}`);
    process.exit(0);
  } catch (error) {
    console.error(errorLabel(error));
    process.exit(1);
  }
}

if (restoreFolder) {
  try {
    const restored = await writeCleanupRestoreScript(restoreFolder);
    console.log(`Restore script: ${restored}`);
    process.exit(0);
  } catch (error) {
    console.error(errorLabel(error));
    process.exit(1);
  }
}

async function chooseRoot (roots: readonly string[]) {
  console.log('Select a VS Code user-data root:');
  roots.forEach((root, index) => console.log(`  ${index + 1}. ${root}`));
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await terminal.question('Root number (blank cancels): ')).trim();
    if (!answer)
      return null;
    if (!/^[1-9]\d*$/u.test(answer) || Number(answer) > roots.length)
      throw new Error('Invalid root selection. Retry or pass --user-data-root <path>.');
    return roots[Number(answer) - 1];
  } finally {
    terminal.close();
  }
}

const goldenMode = goldenAction != null;

const directSelector = sdkEventsArg ? `--sdk-events ${path.resolve(sdkEventsArg)}` : null;
const firstArgument = goldenMode ? GOLDEN_FIXTURE_PATH : directSelector ?? positionalArgs[0];
const firstIsSource = directSelector !== null || looksLikeSessionArgument(firstArgument);
const sourceArgument = firstIsSource && !currentMode ? firstArgument : undefined;
const outputArgument = goldenMode ? undefined : directSelector !== null ? positionalArgs[0]
  : firstIsSource ? positionalArgs[1] : firstArgument;
if (!listMode && !infoMode && !goldenMode && !directSelector && !restoreFolder
  && ((!currentMode && !firstIsSource) || (currentMode && firstIsSource))) {
  console.error('Export/verify/snapshot requires an explicit session UUID, unique short UUID prefix, .jsonl path, --sdk-events <path>, or --current [outputPath].');
  process.exit(1);
}
let selectedRoot: string | undefined;
let fileVerificationReceipt: Awaited<ReturnType<typeof readExportCopy>> | null = null;
let fileOutputHash: ExportOutputHashCheck | undefined;
try {
  if (verifyMode && outputArgument)
    fileVerificationReceipt = await readExportCopy(path.resolve(outputArgument), sourceArgument ?? '--current');
  if (fileVerificationReceipt && outputArgument)
    fileOutputHash = await checkExportOutputHash(outputArgument, fileVerificationReceipt);
  if (!fileVerificationReceipt && !directSelector && (listMode || infoMode || currentMode || userDataRootArg !== null || (firstIsSource && !firstArgument?.endsWith('.jsonl')))) {
    selectedRoot = await resolveUserDataRoot({
      userDataRoot: userDataRootArg ?? undefined,
      environmentUserDataRoot: process.env.CCE_USER_DATA_ROOT,
      choose: process.stdin.isTTY && process.stdout.isTTY ? chooseRoot : undefined,
    });
  }
  if (listMode) {
    if (selectedRoot === undefined)
      throw new Error('Listing requires a resolved user-data root.');
    if (clearCacheMode)
      await ListingMetadataCache.clear();
    const listingCache = await ListingMetadataCache.open({ enabled: !noCacheMode });
    listingCache.diagnostics.forEach((item) => console.error(`Listing metadata cache: ${item.message}`));
    const cacheDiagnosticCount = listingCache.diagnostics.length;
    const inventoryStarted = performance.now();
    const inventory = await inventorySessions(selectedRoot, {
      retainListingParses: noCacheMode || detailedMode || reportDirArg !== null, listingCache,
    });
    const inventoryMs = performance.now() - inventoryStarted;
    const generatedAt = new Date();
    const listingOptions = {
      showIgnored: reviewCleanupMode || showIgnoredMode,
      last25: reviewCleanupMode ? false : last25Mode,
      ...(limit === null || reviewCleanupMode ? {} : { limit }),
      ...(since === null ? {} : { since }),
      ...(until === null ? {} : { until }),
      ...(past === null ? {} : { past }),
      ...(minSize === null ? {} : { minSize }),
      ...(maxSize === null ? {} : { maxSize }),
      ...(exportableMode ? { exportable: true } : notExportableMode ? { exportable: false } : {}),
      dateField,
      sort,
      ...(groupBy === null ? {} : { groupBy }),
      ...(archivedMode ? { archived: true } : activeMode ? { archived: false } : {}),
      clients,
      kinds,
      workspaces,
      repositories,
      locations,
      hints,
      ...(reviewCleanupMode ? { uncatalogued: 'include' as const } : uncatalogued === null ? {} : { uncatalogued }),
      sdkFolderDiscovery: inventory.sdkFolderDiscovery,
      fullIds: fullIdsMode,
      subagents: subagentsMode,
      ...(findText === null ? {} : { find: findText }),
      color: cleanupTerminalColor(process.stdout.isTTY, process.env.NO_COLOR),
      now: generatedAt.getTime(),
      terminalWidth: process.stdout.columns,
      referenceYear: generatedAt.getFullYear(),
      diagnostics: inventory.diagnostics,
      reviewCleanup: reviewCleanupMode,
    };
    const selectionEvidenceStarted = performance.now();
    const selectionEvidence = await collectListingEvidence(inventory.occurrences, {
      fileCache: inventory.fileCache, detail: 'core', listingCache,
    });
    const selectionEvidenceMs = performance.now() - selectionEvidenceStarted;
    const selectionStarted = performance.now();
    const selection = selectListingSessions(inventory.occurrences, listingOptions, selectionEvidence);
    const selectionMs = performance.now() - selectionStarted;
    const needsHtml = reportDirArg !== null || !noHtmlMode;
    const htmlListingOptions = needsHtml
      ? { ...listingOptions, uncatalogued: listingOptions.uncatalogued ?? 'include' as const }
      : listingOptions;
    const htmlSelection = needsHtml
      ? selectListingSessions(inventory.occurrences, htmlListingOptions, selectionEvidence)
      : selection;
    const evidenceStarted = performance.now();
    const detailedOccurrenceIds = new Set([...selection.occurrences.map((row) => row.occurrenceId),
      ...htmlSelection.occurrences.map((row) => row.occurrenceId)]);
    const detailedOccurrences = inventory.occurrences.filter((row) => detailedOccurrenceIds.has(row.occurrenceId));
    const evidence = detailedMode || reviewCleanupMode || reportDirArg !== null
      ? await collectListingEvidence(detailedOccurrences, { fileCache: inventory.fileCache, detail: 'detailed', listingCache })
      : undefined;
    const evidenceMs = selectionEvidenceMs + performance.now() - evidenceStarted;
    await listingCache.flush();
    listingCache.diagnostics.slice(cacheDiagnosticCount)
      .forEach((item) => console.error(`Listing metadata cache: ${item.message}`));
    const cacheStats = listingCache.snapshot();
    const renderEvidence = evidence ?? selectionEvidence;
    const detailedRenderEvidence = evidence
      ? new Map([...selectionEvidence, ...evidence])
      : selectionEvidence;
    const renderStarted = performance.now();
    const cleanupExports = reviewCleanupMode ? await collectCleanupExportInventory() : undefined;
    const cleanupReview = reviewCleanupMode
      ? buildCleanupReview(selection, {
        ...listingOptions,
        ...(limit === null && !last25Mode ? {} : { limit: limit ?? 25 }),
      },
        renderEvidence, inventory.sdkFolderDetails?.noEventFolders ?? [], generatedAt.getTime(), cleanupExports)
      : null;
    if (cleanupReview && reviewCleanupCategory && writeCleanupScriptPath) {
      const written = await writeCleanupPowerShellScript(
        cleanupReview,
        reviewCleanupCategory,
        writeCleanupScriptPath,
        fileURLToPath(import.meta.url),
        { only: cleanupOnly, exclude: cleanupExclude },
      );
      console.log(`Cleanup script: ${written.path}`);
      console.log(`${written.actions.length} action(s). The script is a dry run unless you pass -Apply.`);
      process.exit(0);
    }
    const terminal = cleanupReview
      ? formatCleanupReview(cleanupReview, reviewCleanupCategory, {
        color: listingOptions.color,
        terminalWidth: listingOptions.terminalWidth,
        layout: cleanupDetails ? 'cards' : cleanupBrief ? 'table' : 'auto',
        unicode: process.stdout.isTTY === true,
      })
      : groupBy === 'workspace'
        ? formatListingGroups(selection, listingOptions)
        : formatSessionListing(inventory.occurrences, listingOptions, renderEvidence, selection);
    const regularHtml = reportDirArg === null ? null
      : cleanupReview ? formatCleanupReviewHtml(cleanupReview)
        : formatSessionListingHtml(inventory.occurrences, htmlListingOptions, generatedAt.toISOString(), renderEvidence, htmlSelection);
    const detailedHtml = reportDirArg === null ? null
      : cleanupReview ? formatCleanupReviewHtml(cleanupReview)
        : formatDetailedSessionListingHtml(inventory.occurrences, detailedRenderEvidence, htmlListingOptions, generatedAt.toISOString(), htmlSelection);
    let htmlPath: string | null = null;
    let openPath: string | null = null;
    if (reportDirArg === null && !noHtmlMode) {
      const destination = htmlOutputArg === null
        ? defaultListingHtmlPath(process.cwd(), generatedAt, detailedMode)
        : path.resolve(htmlOutputArg);
      const html = detailedMode
        ? cleanupReview ? formatCleanupReviewHtml(cleanupReview)
          : formatDetailedSessionListingHtml(inventory.occurrences, detailedRenderEvidence, htmlListingOptions, generatedAt.toISOString(), htmlSelection)
        : cleanupReview ? formatCleanupReviewHtml(cleanupReview)
          : formatSessionListingHtml(inventory.occurrences, htmlListingOptions, generatedAt.toISOString(), renderEvidence, htmlSelection);
      const output = compressionMode ? compressDetailedListingHtml(html, compressionMode) : html;
      htmlPath = await writeListingHtml(destination, output, overwriteMode);
      openPath = htmlPath;
      if (compressionMode === 'brotli') {
        const brotliBytes = Buffer.byteLength(output);
        const gzipBytes = Buffer.byteLength(compressDetailedListingHtml(html, 'gzip'));
        brotliBytes > gzipBytes && console.warn(`Brotli output (${brotliBytes.toLocaleString('en-US')} bytes) is larger than gzip would be (${gzipBytes.toLocaleString('en-US')} bytes); consider --compression gzip.`);
      }
    }
    const renderMs = performance.now() - renderStarted;
    const conversationsJson = cleanupReview ? formatCleanupJson(cleanupReview) : formatListingJson(selection, listingOptions);
    const conversationsCsv = cleanupReview ? formatCleanupCsv(cleanupReview) : formatListingCsv(selection, listingOptions);
    const groupsJson = cleanupReview ? formatCleanupGroupsJson(cleanupReview)
      : groupBy === null ? undefined : formatListingGroupsJson(selection, listingOptions);
    const groupsCsv = cleanupReview ? formatCleanupGroupsCsv(cleanupReview)
      : groupBy === null ? undefined : formatListingGroupsCsv(selection);
    if (reportDirArg !== null) {
      const writeStarted = performance.now();
      const basis = Object.fromEntries(selection.selectedGroups.map((group) => [group.key,
        selection.dates.get(group.key)?.basis ?? 'unknown']));
      const selectionSizes = Object.fromEntries(selection.selectedGroups.map((group) => [group.key, selection.sizes.get(group.key)]));
      const scope = listingScopeObject(selection, listingOptions);
      const manifest = `${JSON.stringify({
        schemaVersion: 2,
        generatedAt: generatedAt.toISOString(),
        userDataRoot: inventory.userDataRoot,
        flags: {
          limit, since, until, past, dateField, sort, format: listingFormat, groupBy,
          archived: archivedMode, active: activeMode, clients, kinds, workspaces, repositories, locations, hints, uncatalogued, minSize, maxSize,
          exportable: exportableMode, notExportable: notExportableMode, open: openMode, find: findText,
          last25: last25Mode, showIgnored: showIgnoredMode, subagents: subagentsMode, fullIds: fullIdsMode,
          noCache: noCacheMode, clearCache: clearCacheMode,
          reviewCleanup: reviewCleanupMode,
          reviewCleanupCategory,
          cleanupDetails,
          cleanupBrief,
        },
        scope,
        scopeBanner: scope.banner,
        counts: scope.counts,
        totals: scope.totals,
        selectionBasis: basis,
        selectionSizes,
        timingsMs: { inventory: inventoryMs, selection: selectionMs, evidence: evidenceMs, render: renderMs },
        listingCache: cacheStats,
        ...(cleanupReview ? { cleanupReview: {
          distinctCandidates: cleanupReview.distinctCandidates,
          knownBytes: cleanupReview.knownBytes,
          unknownByteCandidates: cleanupReview.unknownByteCandidates,
          changedDuringReview: cleanupReview.changedDuringReview,
          categories: cleanupReview.categories,
          largeReviewOnlyBytes: cleanupReview.largeReviewOnlyBytes,
          largeReviewOnlyCandidates: cleanupReview.largeReviewOnlyCandidates,
          largeReviewOnlyKnownBytes: cleanupReview.largeReviewOnlyKnownBytes,
          largeReviewOnlyUnknownBytes: cleanupReview.largeReviewOnlyUnknownBytes,
        } } : {}),
      }, null, 2)}\n`;
      const result = await writeListingReportDirectory(reportDirArg, {
        terminal: `VS Code user-data root: ${inventory.userDataRoot}\n\n${terminal}\n`,
        regularHtml: regularHtml!, detailedHtml: detailedHtml!, manifest, conversationsJson, conversationsCsv,
        groupsJson, groupsCsv,
      }, overwriteMode, [inventory.userDataRoot]);
      const totalWriteMs = performance.now() - writeStarted;
      openPath = path.join(result.directory, 'regular.html');
      const log = listingFormat === 'text' ? console.log : console.error;
      log(`Listing report directory: ${result.directory}`);
      result.files.forEach((file) => log(`  ${file}`));
      log(`Report timings: inventory ${inventoryMs.toFixed(0)} ms, selection ${selectionMs.toFixed(0)} ms, evidence ${evidenceMs.toFixed(0)} ms, render ${renderMs.toFixed(0)} ms, write ${totalWriteMs.toFixed(0)} ms.`);
    }
    openMode && openPath && await openListingHtml(openPath);
    console.error(`Listing metadata cache: ${cacheStats.enabled ? `${cacheStats.hits} hits, ${cacheStats.misses} misses, ${cacheStats.incremental} incremental, ${cacheStats.writes} writes` : 'disabled (--no-cache)'}.`);
    const machine = listingFormat !== 'text';
    const log = machine ? console.error : console.log;
    log(`VS Code user-data root: ${inventory.userDataRoot}\n`);
    if (listingFormat === 'json')
      console.log((cleanupReview ? conversationsJson : groupsJson ?? conversationsJson).trimEnd());
    else if (listingFormat === 'csv')
      console.log((cleanupReview ? conversationsCsv : groupsCsv ?? conversationsCsv).trimEnd());
    else
      console.log(terminal);
    detailedMode && noHtmlMode && console.warn('Invalid flag combination: --detailed requests an HTML report but --no-html suppresses it. Only the compact console listing was produced.');
    htmlPath && log(`HTML report: ${htmlPath}`);
    process.stdout.isTTY && !machine && console.log(`\n${'-'.repeat(60)}\n`);
    process.exit(0);
  }
  if (infoMode) {
    if (selectedRoot === undefined)
      throw new Error('Chat info requires a resolved user-data root.');
    const inventory = await inventorySessions(selectedRoot);
    const selector = positionalArgs[0];
    const selected = selectChatInfoOccurrence(inventory, currentMode ? undefined : selector);
    const info = await buildChatInfo(inventory, selected, selectedRoot);
    if (jsonMode)
      console.log(formatChatInfoJson(info));
    else
      console.log(fullMode
        ? formatChatInfoFull(info, {
          terminalWidth: process.stdout.columns,
          now: Date.now(),
          referenceYear: new Date().getFullYear(),
          color: process.stdout.isTTY && process.env.NO_COLOR === undefined,
          homeDir: homedir(),
        })
        : formatChatInfo(info, {
          terminalWidth: process.stdout.columns,
          now: Date.now(),
          referenceYear: new Date().getFullYear(),
          color: process.stdout.isTTY && process.env.NO_COLOR === undefined,
          homeDir: homedir(),
        }));
    process.exit(0);
  }
} catch (error) {
  console.error(errorLabel(error));
  process.exit(1);
}
// The golden fixture's "workspace" is the package itself, so its committed render stays
// byte-identical no matter where the package lives or which directory it is run from.
if (!goldenMode && !infoMode && !currentMode && !snapshotAction && sourceArgument !== undefined
  && (directSelector !== null || !sourceArgument.endsWith('.jsonl'))
  && (selectedRoot !== undefined || fileVerificationReceipt?.sdk || directSelector !== null)) {
  // SDK-backed chats are not Local journals; the inventory decides which route applies.
  const sdkExit = await runSdkCommand({
    root: selectedRoot ?? '', selector: sourceArgument, outputArgument, outDir: outDirArg ?? null,
    overwrite: overwriteMode, verify: verifyMode, strict: strictMode, json: jsonMode,
    explain: explainMode, keepSource, keepSourceOnProblem, toolGroupOrder,
    ...(sdkEventsArg ? { sdkEvents: path.resolve(sdkEventsArg) } : {}),
  });
  sdkExit !== null && process.exit(sdkExit);
}
let loaded: Awaited<ReturnType<typeof loadSession>>;
let releaseSavedCopy: (() => Promise<void>) | undefined;
try {
  const savedCopy = fileVerificationReceipt;
  if (savedCopy?.captureDirectory)
    releaseSavedCopy = await leaseCapture(savedCopy.captureDirectory);
  loaded = await loadSession({
    source: sourceArgument,
    current: currentMode,
    userDataRoot: selectedRoot,
    workspaceRoot: workspaceRootArg ?? (goldenMode ? PKG : null),
    outDir: outDirArg,
    snapshotCopy: savedCopy?.copy,
  });
  loaded.copiedSource.kept = !verifyMode && !goldenMode && !snapshotAction && keepSource;
} catch (error) {
  console.error(errorLabel(error));
  if (!(error instanceof SessionSelectionError || error instanceof UserDataRootError)) {
    await writeDiagnosticsForCli({
      generatedAt: new Date().toISOString(),
      provider: 'local',
      sessionId: sourceArgument ?? '--current',
      command: process.argv.slice(2),
      report: null,
      exception: error,
      exceptionStage: 'load',
      archivePath: outputArgument ? path.resolve(getWorkspaceRoot(), outputArgument) : null,
      diagnosticsDirectory: path.join(sourceCacheRoot(), 'diagnostics'),
      outputHash: fileOutputHash,
    }, jsonMode);
  }
  process.exit(1);
}
const { location, raw, session } = loaded;
// A saved-file check leases an already kept capture, so it is never removed here.
const localRetain = keepSource || keepSourceOnProblem || Boolean(fileVerificationReceipt?.captureDirectory);
const localKept = localRetain ? loaded.copiedSource.captureDirectory ?? null : null;
let localProblem = false;
const keepLocalOnProblem = async () => {
  if (!localRetain) {
    localProblem = true;
    return;
  }
  loaded.copiedSource.captureDirectory && await finishCapture(loaded.copiedSource.captureDirectory, true);
};

if (verifyMode) {
  try {
  const report = buildVerificationReport(session, session.rawRequests || []);
  !jsonMode && printVerificationReport(report);
  !jsonMode && printCensusReport(session.census);
  const crossCheck = buildJournalCrossCheck(session, raw);
  !jsonMode && printJournalCrossCheck(crossCheck);
  let renderReport: ReturnType<typeof buildRenderReport> | null = null;
  let renderSkipReason: 'no-output-path' | 'unreadable-output' | null = null;
  let renderedMarkdown: string | null = null;
  if (outputArgument) {
    const renderPath = path.resolve(getWorkspaceRoot(), outputArgument);
    try {
      const markdown = await fs.readFile(renderPath, 'utf8');
      renderedMarkdown = markdown;
      renderReport = buildRenderReport(session, markdown);
      !jsonMode && printRenderReport(renderReport, workspacePath(renderPath));
    } catch (error) {
      renderSkipReason = 'unreadable-output';
      !jsonMode && console.log(`Layer C - skipped: could not read output file ${outputArgument} (${errorLabel(error)}). Run the export first, then verify against it.`);
    }
  } else {
    renderSkipReason = 'no-output-path';
    !jsonMode && console.log('Layer C - skipped: no output file given. Pass one to enable render checks: --verify <sessionId> <outputFile>');
  }
  const overflow = { assetsDirectory: 'assets', companions: [] as CompanionArtifact[] };
  const fenceRepairs: FenceRepairs = { early: [], turnEnd: 0, html: [] };
  const built = renderSession(loaded, { outputPath: '', gitStatus: '', generatedAt: new Date().toISOString(), overflow, fenceRepairs, toolGroupOrder });
  !jsonMode && printFenceRepairs(fenceRepairs);
  const lossAccount = buildLossAccount(session.rawRequests || [], `${renderedMarkdown ?? built}\n${renderedMarkdown === null
    ? overflow.companions.map((item) => Buffer.from(item.bytes).toString('utf8')).join('\n')
    : await siblingCompanionText(path.resolve(getWorkspaceRoot(), outputArgument!), renderedMarkdown)}`, { captureFailedText: true });
  !jsonMode && printLossAccount(lossAccount, renderedMarkdown === null ? 'the Markdown this build would write' : 'the given file');
  const parserCheck = buildParserCheck(renderedMarkdown ?? built, await loadMarkdownParser(), { turns: session.turns.length, strict: strictMode });
  const imageAccount = verifyLocalImages(session.rawRequests ?? [], raw, renderedMarkdown ?? built,
    renderedMarkdown === null ? overflow.companions : await readLinkedImageCompanions(renderedMarkdown, path.resolve(getWorkspaceRoot(), outputArgument!)));
  const companionLinks = renderedMarkdown === null
    ? undefined
    : await companionLinkStatus(renderedMarkdown, path.resolve(getWorkspaceRoot(), outputArgument!));
  !jsonMode && console.log(`Images: ${imageAccount.unique} unique, ${imageAccount.found} found, ${imageAccount.missing} missing; ${imageAccount.unresolved} unresolved, ${imageAccount.referenceOnly} reference-only, ${imageAccount.excludedNotSubmitted} excluded-not-submitted.`);
  if (!jsonMode && companionLinks) {
    const missing = companionLinks.flatMap((status) => status.missing);
    console.log(`Companion links: ${companionLinks.reduce((sum, status) => sum + status.linked, 0)} linked, ${missing.length} missing.`);
    for (const target of missing)
      console.log(`- Missing: ${target}`);
  }
  !jsonMode && console.log(formatParserCheck(parserCheck, renderedMarkdown === null ? 'in-memory build' : 'the given file').join('\n'));
  const json = buildLocalVerifyJson({
    strict: strictMode, report, census: session.census, crossCheck, render: renderReport, renderSkipReason,
    fenceRepairs, loss: lossAccount, lossTarget: renderedMarkdown === null ? 'in-memory' : 'file', parser: parserCheck,
    images: imageAccount, companionLinks,
  });
  if (jsonMode)
    process.stdout.write(`${JSON.stringify(json)}\n`);
  process.exitCode = json.exitCode;
  const verificationFailure = exportFailureFromReport(json, lossAccount.unaccounted);
  let failureLog: string | null = null;
  if (verificationFailure && loaded.copiedSource.captureDirectory) {
    await keepLocalOnProblem();
    const diagnostics = path.join(sourceCacheRoot(), 'failures');
    await fs.mkdir(diagnostics, { recursive: true });
    failureLog = await writeFailureLog(path.join(diagnostics, 'verification.md'), location.sessionId,
      verificationFailure, localKept, new Date().toISOString(), loaded.copiedSource.sha256, loaded.versions);
    console.error(localKept ? `Export verification failed; private source copy kept at: ${localKept}` : 'Export verification failed.');
    console.error(failureDetails(verificationFailure));
    console.error(`Failure log: ${failureLog}`);
  }
  const explanation = {
    report: json,
    failure: verificationFailure,
    generatedAt: new Date().toISOString(),
    archivePath: outputArgument ? path.resolve(getWorkspaceRoot(), outputArgument) : null,
    failureLog,
    sourceWarnings: session.errors,
    sourceHash: loaded.copiedSource.sha256,
    summary: outputArgument
      ? buildExportSummary({
        sessionId: location.sessionId,
        session,
        resourceCount: loaded.resources.resources.length,
        outputPath: path.resolve(getWorkspaceRoot(), outputArgument),
        outputSize: Buffer.byteLength(renderedMarkdown ?? built, 'utf8'),
        verificationFailed: verificationFailure !== null,
      })
      : null,
    companionCount: outputArgument && renderedMarkdown
      ? (await readLinkedArchiveCompanions(renderedMarkdown, path.resolve(getWorkspaceRoot(), outputArgument))).length
      : overflow.companions.length,
    assetsPath: outputArgument && renderedMarkdown
      ? await (async () => {
        const companions = await readLinkedArchiveCompanions(renderedMarkdown, path.resolve(getWorkspaceRoot(), outputArgument));
        return companions.length
          ? path.join(path.dirname(path.resolve(getWorkspaceRoot(), outputArgument)), companions[0]!.relativePath.split('/')[0]!)
          : null;
      })()
      : null,
    capturePath: verificationFailure ? localKept : null,
  };
  const diagnosticStatus = await writeDiagnosticsForCli({
    generatedAt: new Date().toISOString(),
    provider: 'local',
    sessionId: location.sessionId,
    command: process.argv.slice(2),
    report: json,
    failure: verificationFailure,
    archivePath: outputArgument ? path.resolve(getWorkspaceRoot(), outputArgument) : null,
    diagnosticsDirectory: path.join(sourceCacheRoot(), 'diagnostics'),
    assetsPath: explanation.assetsPath,
    failureLog,
    sourceHash: loaded.copiedSource.sha256,
    capturePath: localKept,
    sourceWarnings: session.errors,
    versions: loaded.versions,
    schemaRecords: [
      ...localDiagnosticSchemaRecords(session.rawRequests ?? [], session.census),
      ...questionDiagnosticSchemaRecords(session, 'local'),
    ],
    lossItems: lossAccount.unaccounted,
    sequenceEvidence: lossAccount.sequenceEvidence,
    outputHash: fileOutputHash,
    imageLocators: localImageLocators(session.rawRequests ?? []),
    verificationDetails: { layerB: report, layerA: crossCheck, layerC: renderReport },
  }, jsonMode, explanation);
  if (diagnosticStatus === 'failed' && !process.exitCode)
    process.exitCode = 1;
  const diagnosticsWritten = diagnosticStatus === 'written';
  diagnosticsWritten && await keepLocalOnProblem();
  if (outputArgument && diagnosticStatus === 'not-needed') {
    if (!await writeExplanationForCli(explanation, jsonMode) && !process.exitCode)
      process.exitCode = 1;
  } else if (!outputArgument && !jsonMode) {
    console.log('');
    console.log(renderVerificationExplanation(explanation));
  }
  await releaseSavedCopy?.();
  if (localProblem && !outputArgument && loaded.copiedSource.captureDirectory)
    await removeFrozenSource(loaded.copiedSource.captureDirectory);
  else if (!json.exitCode && !outputArgument && loaded.copiedSource.captureDirectory && !diagnosticsWritten)
    await discardCapture(loaded.copiedSource.captureDirectory);
  process.exit();
  } catch (error) {
    console.error(`Verification could not finish: ${errorLabel(error)}`);
    const diagnosticStatus = await writeDiagnosticsForCli({
      generatedAt: new Date().toISOString(),
      provider: 'local',
      sessionId: location.sessionId,
      command: process.argv.slice(2),
      report: null,
      exception: error,
      exceptionStage: 'verify',
      archivePath: outputArgument ? path.resolve(getWorkspaceRoot(), outputArgument) : null,
      diagnosticsDirectory: path.join(sourceCacheRoot(), 'diagnostics'),
      sourceHash: loaded.copiedSource.sha256,
      capturePath: localKept,
      sourceWarnings: session.errors,
      versions: loaded.versions,
      schemaRecords: [
        ...localDiagnosticSchemaRecords(session.rawRequests ?? [], session.census),
        ...questionDiagnosticSchemaRecords(session, 'local'),
      ],
      outputHash: fileOutputHash,
    }, jsonMode);
    diagnosticStatus === 'written' && await keepLocalOnProblem();
    if (localProblem && !outputArgument && loaded.copiedSource.captureDirectory)
      await removeFrozenSource(loaded.copiedSource.captureDirectory);
    process.exit(1);
  }
}

// Renders in memory rather than writing an export: the digest is the artifact, and nothing in it
// depends on where the file would have gone.
if (snapshotAction) {
  const preview = renderSession(loaded, { outputPath: '', gitStatus: '', generatedAt: new Date().toISOString(), toolGroupOrder });
  const fresh = buildDigest(session, buildRenderReport(session, preview).counts);
  const target = snapshotPath(location.sessionId);
  const shape = `${fresh.turns} turn(s), ${fresh.toolCalls.total} tool call(s), ${fresh.thoughts} thought(s), ${Object.keys(fresh.census.seen).length} kind(s)`;

  if (snapshotAction === 'update') {
    await fs.mkdir(SNAPSHOT_DIR, { recursive: true });
    await fs.writeFile(target, `${JSON.stringify(fresh, null, 2)}\n`, 'utf8');
    console.log(`Snapshot saved for ${location.sessionId}: ${workspacePath(target)}`);
    console.log(`Recorded: ${shape}.`);
    process.exit(0);
  }

  let saved;
  try {
    saved = JSON.parse(await fs.readFile(target, 'utf8'));
  } catch (error) {
    console.error(`Snapshot check: nothing saved for ${location.sessionId} (${errorLabel(error)}). Take one first: --snapshot update ${location.sessionId}`);
    process.exit(2);
  }
  const diffs = diffDigest(saved, fresh);
  if (diffs.length) {
    console.log(`Snapshot check: FAILED, ${diffs.length} field(s) drifted for ${location.sessionId}.`);
    printDigestDiff(diffs);
    console.log(`  If the change was intended, re-record with: --snapshot update ${location.sessionId}`);
    process.exit(2);
  }
  console.log(`Snapshot check: matches exactly for ${location.sessionId} (${shape}).`);
  process.exit(0);
}

let goldenRun: Awaited<ReturnType<typeof createGoldenScratchRun>> | undefined;
let goldenFiles: string[] = [];
try {
goldenRun = goldenMode ? await createGoldenScratchRun() : undefined;
let outputPath = goldenRun?.outputPath ?? resolveOutputPath(outputArgument, session, location, loaded.host.outDir);
let rendered = '';
const exportFenceRepairs: FenceRepairs = { early: [], turnEnd: 0, html: [] };

let outputSize: number;
let companionCount = 0;
let assetsPath: string | null = null;
let exportFailure: ExportFailure | null = null;
let exportVerification: LocalVerificationJson | null = null;
let exportLossItems: ReturnType<typeof buildLossAccount>['unaccounted'] = [];
let exportSequenceEvidence: ReturnType<typeof buildLossAccount>['sequenceEvidence'];
let exportVerificationDetails: unknown = null;
let diagnosticsWritten = false;
const exportGeneratedAt = new Date().toISOString();
try {
  const written = await writeArchive({
    outputPath, generatedAt: exportGeneratedAt, overwrite: goldenMode || overwriteMode,
    ...(!goldenMode ? { verification: {
      capture: localKept, sessionId: location.sessionId, sourceHash: loaded.copiedSource.sha256,
      versions: loaded.versions,
      keep: async () => {
        if (!localRetain) {
          localProblem = true;
          return;
        }
        await keepCaptureDuringFailure(loaded.copiedSource.captureDirectory!);
      },
      check: async (stagePath: string): Promise<ExportFailure | null> => {
        const savedMarkdown = await fs.readFile(stagePath, 'utf8');
        const savedText = `${savedMarkdown}\n${await siblingCompanionText(outputPath, savedMarkdown)}`;
        const account = buildLossAccount(session.rawRequests ?? [], savedText, { captureFailedText: true });
        const crossCheck = buildJournalCrossCheck(session, raw);
        const report = buildVerificationReport(session, session.rawRequests ?? []);
        const render = buildRenderReport(session, savedMarkdown);
        const images = verifyLocalImages(session.rawRequests ?? [], raw, savedMarkdown,
          await readLinkedImageCompanions(savedMarkdown, outputPath));
        const parser = buildParserCheck(savedMarkdown, await loadMarkdownParser(), { turns: session.turns.length, strict: strictMode });
        printLossAccount(account, 'the staged file and its linked companions');
        console.log(formatParserCheck(parser, 'the staged file').join('\n'));
        console.log(`Images: ${images.unique} unique, ${images.found} found, ${images.missing} missing; ${images.unresolved} unresolved.`);
        const result = buildLocalVerifyJson({
          strict: strictMode, report, census: session.census, crossCheck,
          render, renderSkipReason: null,
          fenceRepairs: exportFenceRepairs, loss: account, lossTarget: 'file', parser, images,
        });
        exportLossItems = account.unaccounted;
        exportSequenceEvidence = account.sequenceEvidence;
        exportVerificationDetails = { layerB: report, layerA: crossCheck, layerC: render, parser };
        exportVerification = result;
        return exportFailureFromReport(result, account.unaccounted);
      },
    } } : {}),
    plan: (assetsDirectory, artifactPath) => {
      const overflow = { assetsDirectory, companions: [] as CompanionArtifact[] };
      exportFenceRepairs.early = [];
      exportFenceRepairs.turnEnd = 0;
      exportFenceRepairs.html = [];
      rendered = renderSession(loaded, {
        outputPath: artifactPath,
        gitStatus: loaded.host.gitStatus(),
        generatedAt: new Date().toISOString(),
        toolGroupOrder,
        overflow,
        fenceRepairs: exportFenceRepairs,
      });
      return {
        markdown: rendered, companions: overflow.companions, diagnostics: [],
        policy: { highFidelity: false, redact: true },
      };
    },
  });
  outputSize = written.markdownBytes;
  companionCount = written.companionPaths.length;
  assetsPath = written.assetsPath;
  outputPath = written.outputPath;
  goldenFiles = [written.outputPath, ...written.companionPaths];
  exportFailure = written.verificationFailure;
  if (exportFailure) {
    console.error(failureDetails(exportFailure));
    console.error(written.failureLog ? `Failure log: ${written.failureLog}` : `Failure log could not be written: ${written.failureLogError}`);
    console.error(localKept ? `Export verification failed; private source copy kept at: ${localKept}` : 'Export verification failed.');
    process.exitCode = 2;
  }
  written.olderFailedArchive && console.log(`An older .verify-failed.md archive exists: ${written.olderFailedArchive}. It was not deleted.`);
  const explanation = (exportVerification || written.verificationFailure) ? {
    report: exportVerification,
    failure: written.verificationFailure,
    generatedAt: exportGeneratedAt,
    archivePath: written.outputPath,
    assetsPath: written.assetsPath,
    failureLog: written.failureLog,
    sourceWarnings: session.errors,
    sourceHash: loaded.copiedSource.sha256,
    summary: buildExportSummary({
      sessionId: location.sessionId,
      session,
      resourceCount: loaded.resources.resources.length,
      outputPath: written.outputPath,
      outputSize: written.markdownBytes,
      verificationFailed: written.verificationFailure !== null,
    }),
    companionCount: written.companionPaths.length,
    companionCheck: companionCheck(await companionLinkStatus(rendered, written.outputPath)),
    capturePath: written.verificationFailure ? localKept : null,
    olderFailedArchive: written.olderFailedArchive,
  } : null;
  if (explainMode && explanation && shouldWriteDiagnosticBundle({
    report: exportVerification,
    failure: written.verificationFailure,
    sourceWarnings: session.errors,
  }) === false) {
    if (!await writeExplanationForCli(explanation) && !process.exitCode)
      process.exitCode = 1;
  }
  if (!goldenMode) {
    const diagnosticStatus = await writeDiagnosticsForCli({
      generatedAt: exportGeneratedAt,
      provider: 'local',
      sessionId: location.sessionId,
      command: process.argv.slice(2),
      report: exportVerification,
      failure: written.verificationFailure,
      archivePath: written.outputPath,
      diagnosticsDirectory: path.join(sourceCacheRoot(), 'diagnostics'),
      assetsPath: written.assetsPath,
      failureLog: written.failureLog,
      sourceHash: loaded.copiedSource.sha256,
      capturePath: localKept,
      sourceWarnings: session.errors,
      versions: loaded.versions,
      schemaRecords: [
        ...localDiagnosticSchemaRecords(session.rawRequests ?? [], session.census),
        ...questionDiagnosticSchemaRecords(session, 'local'),
      ],
      lossItems: exportLossItems,
      sequenceEvidence: exportSequenceEvidence,
      imageLocators: localImageLocators(session.rawRequests ?? []),
      verificationDetails: exportVerificationDetails,
    }, jsonMode, explanation ?? undefined);
    if (diagnosticStatus === 'failed' && !process.exitCode)
      process.exitCode = 1;
    diagnosticsWritten = diagnosticStatus === 'written';
    diagnosticsWritten && await keepLocalOnProblem();
  }
} catch (error) {
  if (goldenMode)
    throw error;
  console.error(error instanceof Error ? error.message : String(error));
  const diagnosticStatus = await writeDiagnosticsForCli({
    generatedAt: exportGeneratedAt,
    provider: 'local',
    sessionId: location.sessionId,
    command: process.argv.slice(2),
    report: exportVerification,
    exception: error,
    exceptionStage: 'export',
    archivePath: outputPath,
    diagnosticsDirectory: path.join(sourceCacheRoot(), 'diagnostics'),
    assetsPath,
    sourceHash: loaded.copiedSource.sha256,
    capturePath: localKept,
    sourceWarnings: session.errors,
    versions: loaded.versions,
    schemaRecords: [
      ...localDiagnosticSchemaRecords(session.rawRequests ?? [], session.census),
      ...questionDiagnosticSchemaRecords(session, 'local'),
    ],
    lossItems: exportLossItems,
    sequenceEvidence: exportSequenceEvidence,
    verificationDetails: exportVerificationDetails,
  }, jsonMode, exportVerification ? {
    report: exportVerification,
    generatedAt: exportGeneratedAt,
    archivePath: outputPath,
    assetsPath,
    sourceWarnings: session.errors,
    sourceHash: loaded.copiedSource.sha256,
    capturePath: localKept,
  } : undefined);
  diagnosticStatus === 'written' && await keepLocalOnProblem();
  if (localProblem && loaded.copiedSource.captureDirectory)
    await removeFrozenSource(loaded.copiedSource.captureDirectory);
  process.exit(1);
}
for (const line of formatExportSummary({
  sessionId: location.sessionId,
  session,
  resourceCount: loaded.resources.resources.length,
  outputPath: workspacePath(outputPath),
  outputSize,
  verificationFailed: exportFailure !== null,
}))
  console.log(line);
assetsPath && console.log(`Companion files: ${companionCount} in ${workspacePath(assetsPath)} (full text of tool output over 300 lines and 15 KiB)`);
if (session.census.unhandled.length) {
  console.log(`Schema drift: ${session.census.unhandled.length} unreviewed response kind(s) - ${session.census.unhandled.map(([kind, count]) => `${kind}=${count}`).join(', ')}. Unknown payloads are shown as collapsed JSON when available. Run --verify for the full census.`);
  if (strictMode)
    process.exitCode = 2;
}
const questionWarnings = session.census.questionWarnings ?? [];
if (questionWarnings.length) {
  console.log(`Questions not fully read: ${questionWarnings.map(([key, count]) => `${key}=${count}`).join(', ')}. Their boxes show a warning and the recorded data. Run --verify for details.`);
  for (const line of questionWarningLines(session.census.questionWarningDetails ?? [], 5))
    console.log(`  ${line}`);
  if (strictMode)
    process.exitCode = 2;
}
if (strictMode && exportFenceRepairs.early.length)
  process.exitCode = 2;

// Driftless Layer C: check the just-rendered content against the same parse snapshot, so
// no tool calls can accrue between render and check (verifying a stale file on disk drifts
// by exactly the calls made since it was written).
const selfCheck = buildRenderReport(session, rendered);
const selfFailed = selfCheck.checks.filter((check) => !check.ok);
if (selfFailed.length) {
  console.log(`Layer C self-check: ${selfFailed.length} of ${selfCheck.checks.length} render checks FAILED.`);
  for (const check of selfFailed)
    console.log(`  - [FAIL] ${check.name} (${check.detail})`);
  process.exitCode = 2;
} else {
  console.log(`Layer C self-check: all ${selfCheck.checks.length} render checks pass.`);
}

if (!goldenMode) {
  if (exportFailure && !localRetain) {
    await saveExportCopy(outputPath, { selector: sourceArgument ?? '--current', status: 'not-kept', verificationFailure: JSON.stringify(exportFailure) });
    loaded.copiedSource.captureDirectory && await removeFrozenSource(loaded.copiedSource.captureDirectory);
  } else if (exportFailure) {
    await keepFailedExportCopy(outputPath, {
      selector: sourceArgument ?? '--current', source: location.sessionPath,
      copy: loaded.copiedSource, captureDirectory: loaded.copiedSource.captureDirectory,
    }, JSON.stringify(exportFailure));
  } else {
    const keepCopy = keepSource || (diagnosticsWritten && localRetain);
    await saveExportCopy(outputPath, keepCopy
      ? { selector: sourceArgument ?? '--current', status: 'kept', source: location.sessionPath,
        copy: loaded.copiedSource, captureDirectory: loaded.copiedSource.captureDirectory }
      : { selector: sourceArgument ?? '--current', status: 'not-kept' });
    if (!keepCopy && loaded.copiedSource.captureDirectory)
      await (localProblem ? removeFrozenSource : discardCapture)(loaded.copiedSource.captureDirectory);
  }
}

if (goldenMode) {
  const fresh = buildDigest(session, selfCheck.counts, GOLDEN_SYNTHETIC_NOTES);
  const freshRender = normalizeRender(rendered);
  if (goldenAction === 'update') {
    await fs.writeFile(GOLDEN_DIGEST_PATH, `${JSON.stringify(fresh, null, 2)}\n`, 'utf8');
    await fs.writeFile(GOLDEN_EXPECTED_RENDER_PATH, freshRender, 'utf8');
    console.log(`Golden digest updated: ${workspacePath(GOLDEN_DIGEST_PATH)}`);
    console.log(`Golden render updated: ${workspacePath(GOLDEN_EXPECTED_RENDER_PATH)}`);
  } else {
    let committed;
    try {
      committed = JSON.parse(await fs.readFile(GOLDEN_DIGEST_PATH, 'utf8'));
    } catch (error) {
      console.log(`Golden check: no committed digest found (${errorLabel(error)}). Run --golden update first.`);
      process.exitCode = 2;
      committed = null;
    }
    if (committed) {
      const diffs = diffDigest(committed, fresh);
      if (diffs.length) {
        console.log(`Golden check: FAILED, ${diffs.length} field(s) drifted from the committed baseline.`);
        printDigestDiff(diffs);
        process.exitCode = 2;
      } else {
        console.log('Golden check: digest matches the committed baseline exactly.');
      }
    }
    let expectedRender = null;
    try {
      expectedRender = normalizeRender(await fs.readFile(GOLDEN_EXPECTED_RENDER_PATH, 'utf8'));
    } catch (error) {
      console.log(`Golden check: no committed render found (${errorLabel(error)}). Run --golden update first.`);
      process.exitCode = 2;
    }
    if (expectedRender != null) {
      const expectedLines = expectedRender.split('\n');
      const freshLines = freshRender.split('\n');
      const drift = [];
      for (let i = 0; i < Math.max(expectedLines.length, freshLines.length) && drift.length < 10; i += 1)
        if (expectedLines[i] !== freshLines[i])
          drift.push({ line: i + 1, expected: expectedLines[i], actual: freshLines[i] });
      if (drift.length) {
        console.log(`Golden check: RENDER FAILED. Expected ${thousands(expectedLines.length)} lines, got ${thousands(freshLines.length)}.`);
        for (const entry of drift) {
          console.log(`  line ${entry.line}:`);
          console.log(`    expected: ${clip(entry.expected ?? '<missing>', 150)}`);
          console.log(`    actual:   ${clip(entry.actual ?? '<missing>', 150)}`);
        }
        process.exitCode = 2;
      } else {
        console.log(`Golden check: render matches the committed baseline exactly (${thousands(expectedLines.length)} normalized lines).`);
      }
    }
  }
}
} catch (error) {
  if (!goldenMode)
    throw error;
  console.error(errorLabel(error));
  process.exitCode = 1;
} finally {
  if (goldenRun) {
    if (!process.exitCode) {
      try {
        await goldenRun.cleanup(goldenFiles);
      } catch (error) {
        console.error(`Local golden scratch cleanup failed: ${errorLabel(error)}`);
        process.exitCode = 1;
      }
    }
    process.exitCode && console.error(`Golden scratch run kept at: ${goldenRun.directory}`);
  }
}
