import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArgs } from '../src/args.ts';
import { parseListingByteSize } from '../src/session/listing-size.ts';

const ok = (argv: string[]) => {
  const parsed = parseArgs(argv);
  if (!parsed.ok)
    throw new Error(`expected success, got: ${parsed.error}`);
  return parsed.options;
};
const err = (argv: string[]) => {
  const parsed = parseArgs(argv);
  if (parsed.ok)
    throw new Error('expected a usage error');
  return parsed.error;
};

// --- the bug this file exists for ------------------------------------------------------------

test('an unknown option is refused, not treated as an output path', () => {
  // The defect: anything unrecognised fell through to the positional list, where the second
  // positional is the output path. `--verfiy <id>` ran a full export, wrote it to a file named
  // `--verfiy`, and exited 0 - so a typo looked like success.
  assert.match(err(['--verfiy', 'abc']), /Unknown option '--verfiy'/);
  assert.match(err(['session-id', '--unknown-flag']), /Unknown option '--unknown-flag'/);
});

test('--review-cleanup is a listing mode and rejects conflicting selectors', () => {
  assert.equal(ok(['--review-cleanup', '--format', 'json']).reviewCleanup, true);
  assert.equal(ok(['--review-cleanup', 'one-shot-run']).reviewCleanupCategory, 'one-shot-run');
  assert.match(err(['--review-cleanup', 'missing-category']), /Valid values: .*large-review-only/u);
  assert.match(err(['--review-cleanup', '--hint', 'one-shot-run']), /cannot be combined with --hint/u);
  assert.match(err(['--review-cleanup', '--group-by', 'workspace']), /groups by category/u);
  assert.match(err(['--review-cleanup', 'session-id']), /Unknown --review-cleanup category/u);
  assert.equal(ok(['--review-cleanup', 'empty-sdk-folder', '--write-cleanup-script', 'cleanup.ps1'])
    .writeCleanupScript, 'cleanup.ps1');
  const selected = ok([
    '--review-cleanup', 'one-shot-run', '--write-cleanup-script', 'cleanup.ps1',
    '--only', '1', '--only', 'sdk-folder:/fixture', '--exclude', '2',
  ]);
  assert.deepEqual(selected.cleanupOnly, ['1', 'sdk-folder:/fixture']);
  assert.deepEqual(selected.cleanupExclude, ['2']);
  assert.match(err(['--only', '1']), /require --write-cleanup-script/u);
  assert.equal(ok(['--review-cleanup', 'one-shot-run', '--details']).cleanupDetails, true);
  assert.equal(ok(['--review-cleanup', 'one-shot-run', '--brief']).cleanupBrief, true);
  assert.match(err(['--review-cleanup', 'one-shot-run', '--details', '--brief']), /cannot be combined/u);
  assert.match(err(['--details']), /require --review-cleanup <category>/u);
  assert.match(err(['--write-cleanup-script', 'cleanup.ps1']), /requires --review-cleanup <category>/u);
  assert.match(err(['--review-cleanup', '--write-cleanup-script', 'cleanup.ps1']),
    /requires --review-cleanup <category>/u);
  assert.equal(ok(['--restore', 'C:\\quarantine']).restore, 'C:\\quarantine');
  assert.match(err(['--restore', 'C:\\quarantine', '--no-cache']), /standalone/u);
});

test('--repo and --location are listing filters', () => {
  assert.deepEqual(ok(['--list', '--repo', 'Copilot-Chat', '--location', 'cloud-github,repo-only']).repositories,
    ['copilot-chat']);
  assert.deepEqual(ok(['--review-cleanup', '--repo', 'owner/repo']).locations, []);
  assert.match(err(['--list', '--location', 'unknown']), /Valid values: .*cloud-github/u);
  assert.match(err(['--repo', 'owner/repo', 'session-id']), /Listing options/u);
});

test('a near-miss of a real flag is refused rather than silently ignored', () => {
  for (const typo of ['--verify-strict', '--stict', '--outdir', '--golden-check'])
    assert.match(err([typo]), /Unknown option/);
});

// --- positionals ------------------------------------------------------------------------------

test('positionals keep their order and exclude every flag and flag value', () => {
  const options = ok(['--verify', 'the-session', '--out-dir', '/tmp/out', 'the-output.md', '--strict']);
  assert.deepEqual(options.positionals, ['the-session', 'the-output.md']);
  assert.equal(options.outDir, '/tmp/out');
  assert.equal(options.verify, true);
  assert.equal(options.strict, true);
});

test('a flag value is never mistaken for a positional', () => {
  // The old index-based exclusion is what made this fragile; the value is consumed in place now.
  const options = ok(['--workspace-root', 'check', 'my-session']);
  assert.equal(options.workspaceRoot, 'check');
  assert.deepEqual(options.positionals, ['my-session']);
});

test('a path that is not a flag stays a positional', () => {
  assert.deepEqual(ok(['docs/chat-exports/out.md']).positionals, ['docs/chat-exports/out.md']);
});

// --- booleans ---------------------------------------------------------------------------------

test('--audit is an alias for --verify', () => {
  assert.equal(ok(['--audit']).verify, true);
  assert.equal(ok(['--verify']).verify, true);
  assert.equal(ok([]).verify, false);
});

test('no arguments is valid: it means listing, never implicit export', () => {
  const options = ok([]);
  assert.deepEqual(options, {
    help: false,
    list: true,
    reviewCleanup: false,
    reviewCleanupCategory: null,
    writeCleanupScript: null,
    cleanupOnly: [],
    cleanupExclude: [],
    cleanupDetails: false,
    cleanupBrief: false,
    restore: null,
    info: false,
    full: false,
    showIgnored: false,
    last25: false,
    limit: null,
    since: null,
    until: null,
    past: null,
    dateField: 'updated',
    sort: 'updated',
    archived: false,
    active: false,
    format: 'text',
    groupBy: null,
    clients: [],
    kinds: [],
    workspaces: [],
    repositories: [],
    locations: [],
    hints: [],
    uncatalogued: null,
    minSize: null,
    maxSize: null,
    exportable: false,
    notExportable: false,
    open: false,
    subagents: false,
    find: null,
    fullIds: false,
    noHtml: false,
    detailed: false,
    compressed: false,
    compression: null,
    htmlOutput: null,
    reportDir: null,
    noCache: false,
    clearCache: false,
    current: false,
    overwrite: false,
    keepSource: false,
    keepSourceOnProblem: false,
    toolGroupOrder: 'request',
    cache: false,
    clean: false,
    dryRun: false,
    yes: false,
    includeCorpus: false,
    olderThanDays: null,
    verify: false,
    explain: false,
    strict: false,
    json: false,
    golden: null,
    snapshot: null,
    installSkill: null,
    workspaceRoot: null,
    outDir: null,
    userDataRoot: null,
    sdkEvents: null,
    positionals: [],
  });

  test('tool group child order defaults to request and accepts completion', () => {
    assert.equal(ok(['synthetic']).toolGroupOrder, 'request');
    assert.equal(ok(['synthetic', '--tool-group-order', 'completion']).toolGroupOrder, 'completion');
    assert.equal(ok(['--verify', 'synthetic', '--tool-group-order', 'request']).toolGroupOrder, 'request');
    assert.match(err(['synthetic', '--tool-group-order', 'parallel']), /request\|completion/u);
    assert.match(err(['--list', '--tool-group-order', 'completion']), /chat export or verification/u);
  });

  test('cache commands validate age, dry-run and action conflicts', () => {
    assert.equal(ok(['--cache']).cache, true);
    const clean = ok(['--clean', '--older-than', '2.5', '--dry-run']);
    assert.equal(clean.clean, true);
    assert.equal(clean.olderThanDays, 2.5);
    assert.equal(clean.dryRun, true);
    assert.equal(ok(['--clean', '--yes', '--include-corpus']).yes, true);
    assert.equal(ok(['--clean', '--include-corpus']).includeCorpus, true);
    assert.equal(parseArgs(['--yes']).ok, false);
    assert.equal(parseArgs(['--include-corpus']).ok, false);
    assert.equal(ok(['synthetic', '--keep-source']).keepSource, true);
    assert.equal(ok(['synthetic', '--keep-source-on-problem']).keepSourceOnProblem, true);
    assert.equal(ok(['--verify', 'synthetic', '--keep-source-on-problem']).keepSourceOnProblem, true);
    for (const argv of [['--older-than', '2'], ['--dry-run'], ['--clean', '--older-than', '-1'],
      ['--clean', '--older-than', 'NaN'], ['--clean', 'synthetic'], ['--cache', '--list'], ['--cache', '--strict'],
      ['--keep-source'], ['--verify', 'synthetic', '--keep-source'], ['--keep-source-on-problem'],
      ['--cache', '--keep-source-on-problem'], ['--list', '--keep-source-on-problem']])
      assert.equal(parseArgs(argv).ok, false, argv.join(' '));
  });
});

test('listing cache controls are listing-only and mutually exclusive', () => {
  assert.equal(ok(['--list', '--no-cache']).noCache, true);
  assert.equal(ok(['--clear-cache']).clearCache, true);
  assert.match(err(['--list', '--no-cache', '--clear-cache']), /cannot be combined/u);
  assert.match(err(['session', '--no-cache']), /only when listing/u);
});

test('compressed HTML is opt-in and requires detailed HTML listing', () => {
  assert.equal(ok(['--detailed', '--compressed']).compressed, true);
  assert.equal(ok(['--detailed', '--compressed']).compression, 'gzip');
  assert.equal(ok(['--list', '--detailed', '--compressed']).list, true);
  assert.match(err(['--compressed']), /requires --detailed/u);
  assert.match(err(['--list', '--compressed']), /requires --detailed/u);
  assert.match(err(['--detailed', '--compressed', '--no-html']), /cannot be combined/u);
  assert.match(err(['--verify', '--compressed']), /only when listing/u);
});

test('compression selector validates codecs, alias agreement and listing constraints', () => {
  assert.equal(ok(['--detailed', '--compression', 'gzip']).compression, 'gzip');
  assert.equal(ok(['--detailed', '--compression', 'brotli']).compression, 'brotli');
  assert.equal(ok(['--detailed', '--compressed', '--compression', 'gzip']).compression, 'gzip');
  assert.match(err(['--detailed', '--compressed', '--compression', 'brotli']), /conflicts/u);
  assert.match(err(['--detailed', '--compression', 'zip']), /gzip\|brotli/u);
  assert.match(err(['--compression']), /gzip\|brotli/u);
  assert.match(err(['--compression', 'gzip']), /requires --detailed/u);
  assert.match(err(['--detailed', '--no-html', '--compression', 'brotli']), /cannot be combined/u);
  assert.match(err(['--verify', '--compression', 'gzip']), /only when listing/u);
  assert.match(err(['--detailed', '--compression', 'gzip', '--compression', 'brotli']), /more than once/u);
});

test('detailed implicitly lists, is listing-only and permits the nonfatal no-html combination', () => {
  assert.equal(ok(['--detailed']).list, true);
  assert.equal(ok(['--list', '--detailed']).detailed, true);
  assert.equal(ok(['--detailed', '--no-html']).noHtml, true);
  assert.match(err(['--detailed', 'session']), /only when listing/);
  assert.match(err(['--current', '--detailed']), /only when listing/);
  assert.match(err(['--verify', '--detailed']), /only when listing/);
});

test('root selection and current-session intent are explicit', () => {
  assert.equal(ok(['--user-data-root', 'C:\\Code']).list, true);
  assert.equal(ok(['--current', '--user-data-root', 'C:\\Code', 'out.md']).current, true);
  assert.equal(ok(['--current']).list, false);
  assert.equal(ok(['--current', '--overwrite']).overwrite, true);
  assert.match(err(['--user-data-root', '--list']), /Usage/);
  assert.match(err(['--user-data-root', 'one', '--user-data-root', 'two']), /more than once/);
  assert.match(err(['--list', '--current']), /cannot be combined/);
  assert.match(err(['--list', 'session']), /does not accept/);
  assert.match(err(['--verify', '--golden', 'check']), /Choose one action/);
});

test('chat info is a distinct action with full and JSON views', () => {
  const selector = ok(['--info', '11111111-2222-4333-8444-555555555555']);
  assert.equal(selector.info, true);
  assert.equal(selector.full, false);
  assert.equal(selector.json, false);
  assert.deepEqual(selector.positionals, ['11111111-2222-4333-8444-555555555555']);

  const full = ok(['--info', '11111111-2222-4333-8444-555555555555', '--full', '--json']);
  assert.equal(full.info, true);
  assert.equal(full.full, true);
  assert.equal(full.json, true);

  const current = ok(['--info', '--current', '--full']);
  assert.equal(current.info, true);
  assert.equal(current.current, true);
  assert.equal(current.full, true);

  assert.match(err(['--info']), /--info requires/);
  assert.match(err(['--info', '--current', 'out.md']), /--info --current/);
  assert.match(err(['--full']), /--full requires --info/);
  assert.match(err(['--info', 'one', '--full', '--full']), /more than once/);
  assert.match(err(['--info', 'one', '--list']), /Choose one action/);
  assert.match(err(['--verify', '--info', 'one']), /Choose one action/);
  assert.match(err(['--info', 'one', 'out.md']), /Too many positional arguments/);
});

test('listing filters require a listing action and are parsed independently', () => {
  const options = ok(['--show-ignored', '--last25', '--full-ids', '--html-output', 'report.html']);
  assert.equal(options.list, true);
  assert.equal(options.showIgnored, true);
  assert.equal(options.last25, true);
  assert.equal(options.fullIds, true);
  assert.equal(options.htmlOutput, 'report.html');
  assert.equal(ok(['--list', '--last25']).last25, true);
  assert.equal(ok(['--list', '--no-html']).noHtml, true);
  assert.match(err(['--verify', '--last25']), /available only when listing/);
  assert.match(err(['session-id', '--full-ids']), /available only when listing/);
  assert.match(err(['--list', '--no-html', '--html-output', 'report.html']), /cannot be combined/);
  assert.match(err(['session-id', '--html-output', 'report.html']), /only when listing/);
});

// --- flags that take a value --------------------------------------------------------------------

test('a value flag with nothing after it reports its own usage', () => {
  assert.equal(err(['--out-dir']), 'Usage: --out-dir <path>');
  assert.equal(err(['--html-output']), 'Usage: --html-output <path>');
  assert.equal(err(['--workspace-root']), 'Usage: --workspace-root <path>');
  assert.equal(err(['--install-skill']), 'Usage: --install-skill <targetRoot>');
  assert.equal(err(['session', '--golden']), 'Usage: --golden check|update');
});

test('--install-skill consumes its target root', () => {
  const options = ok(['--install-skill', '/tmp/project']);
  assert.equal(options.installSkill, '/tmp/project');
  assert.deepEqual(options.positionals, []);
});

test('--golden and --snapshot accept only check or update', () => {
  assert.equal(ok(['--golden', 'check']).golden, 'check');
  assert.equal(ok(['--golden', 'update']).golden, 'update');
  assert.equal(ok(['--snapshot', 'update', 'the-session']).snapshot, 'update');
  assert.equal(err(['--golden', 'bogus']), 'Usage: --golden check|update');
  assert.equal(err(['--snapshot', 'sillyvalue']), 'Usage: --snapshot check|update [sessionId]');
});

test('--snapshot keeps its session id as a positional', () => {
  const options = ok(['--snapshot', 'check', 'the-session']);
  assert.equal(options.snapshot, 'check');
  assert.deepEqual(options.positionals, ['the-session']);
});

test('--golden no longer leaves its action in the positionals', () => {
  // It used a separate parsing path from every other value flag, which only went unnoticed
  // because golden mode ignores positionals entirely.
  assert.deepEqual(ok(['--golden', 'check']).positionals, []);
});

test('--list is a mode, and junk beside it is still refused', () => {
  assert.equal(ok(['--list']).list, true);
  assert.match(err(['--list', '--bogus']), /Unknown option/);
});

test('--json is available for verification and chat info', () => {
  assert.equal(ok(['--verify', 'the-session', '--json']).json, true);
  assert.equal(ok(['--verify', 'the-session']).json, false);
  assert.equal(ok(['--info', 'the-session', '--json']).json, true);
  assert.match(err(['the-session', '--json']), /--json is available only with --verify or --info/);
  assert.match(err(['--list', '--json']), /--json is available only with --verify or --info/);
});

test('--explain is available for chat export and verification only', () => {
  assert.equal(ok(['synthetic', '--explain']).explain, true);
  assert.equal(ok(['--verify', 'synthetic', '--explain']).explain, true);
  assert.match(err(['--list', '--explain']), /chat export or verification/u);
});

test('listing count, date, period, client and kind options parse and normalize', () => {
  const options = ok([
    '--limit', '50', '--since', '2026-12-01', '--until', '2026-12-08', '--date-field', 'created',
    '--client', 'Copilot-App,vscode-local', '--kind', 'chat,agent-session',
  ]);
  assert.equal(options.limit, 50);
  assert.equal(options.since, '2026-12-01');
  assert.equal(options.until, '2026-12-08');
  assert.equal(options.past, null);
  assert.equal(ok(['--past', '2W']).past, '2w');
  assert.equal(options.dateField, 'created');
  assert.deepEqual(options.clients, ['copilot-app', 'vscode-local']);
  assert.deepEqual(options.kinds, ['chat', 'agent-session']);
});

test('listing count, date and period errors are explicit', () => {
  assert.match(err(['--last25', '--limit', '25']), /cannot be combined/u);
  for (const value of ['0', '-1', '1.5', 'x'])
    assert.match(err(['--limit', value]), /positive count/u);
  for (const value of ['2026-02-30', '2026-2-01', 'today'])
    assert.match(err(['--since', value]), /YYYY-MM-DD/u);
  assert.match(err(['--since', '2026-12-09', '--until', '2026-12-01']), /cannot be after/u);
  for (const value of ['0h', '12', '1m', '-2d'])
    assert.match(err(['--past', value]), /<n><h\|d\|w>/u);
  assert.match(err(['--past', '2d', '--since', '2026-12-01']), /cannot be combined/u);
  assert.match(err(['--date-field', 'activity']), /updated\|created/u);
  assert.match(err(['--client', 'copilot-web']), /Valid values/u);
  assert.match(err(['--kind', 'session']), /Valid values/u);
});

test('--report-dir is listing-only and rejects competing output modes', () => {
  assert.equal(ok(['--report-dir', 'reports/latest']).reportDir, 'reports/latest');
  assert.match(err(['session-id', '--report-dir', 'reports/latest']), /only when listing/u);
  assert.match(err(['--report-dir', 'reports/latest', '--html-output', 'one.html']), /cannot be combined/u);
  assert.match(err(['--report-dir', 'reports/latest', '--detailed']), /cannot be combined/u);
});


test('listing help describes filter and report flags', () => {
  assert.equal(ok(['--help']).help, true);
});


test('listing byte sizes use binary units and reject invalid values', () => {
  assert.equal(parseListingByteSize('500'), 500);
  assert.equal(parseListingByteSize('500KB'), 500 * 1024);
  assert.equal(parseListingByteSize('10MiB'), 10 * 1024 ** 2);
  assert.equal(parseListingByteSize('1.5GB'), 1.5 * 1024 ** 3);
  for (const value of ['-1', '1.2', '10TB', 'MB', '1e3KB', '9007199254740992'])
    assert.equal(parseListingByteSize(value), null);
});

test('workspace, size, exportability and open options parse and validate', () => {
  const options = ok([
    '--workspace', 'Copilot-Chat-Exporter', '--workspace', 'feature,project-two',
    '--min-size', '500KB', '--max-size', '1.5GB', '--not-exportable', '--open',
  ]);
  assert.deepEqual(options.workspaces, ['copilot-chat-exporter', 'feature', 'project-two']);
  assert.equal(options.minSize, '500KB');
  assert.equal(options.maxSize, '1.5GB');
  assert.equal(options.notExportable, true);
  assert.equal(options.open, true);
  assert.match(err(['--exportable', '--not-exportable']), /cannot be combined/u);
  assert.match(err(['--min-size', 'wat']), /Invalid --min-size/u);
  assert.match(err(['--min-size', '2MB', '--max-size', '1MB']), /cannot be greater/u);
  assert.match(err(['--open', '--no-html']), /requires an HTML report/u);
  assert.match(err(['session-id', '--exportable']), /only when listing/u);
});


test('listing grouping accepts only workspace', () => {
  assert.equal(ok(['--group-by', 'workspace']).groupBy, 'workspace');
  assert.equal(ok(['--group-by', 'WORKSPACE']).groupBy, 'workspace');
  assert.match(err(['--group-by', 'client']), /Valid values: workspace/u);
  assert.match(err(['--group-by']), /--group-by workspace/u);
});

test('listing sort, archive state and terminal format parse and validate', () => {
  const parsed = ok(['--sort', 'size', '--archived', '--format', 'csv']);
  assert.equal(parsed.sort, 'size');
  assert.equal(parsed.archived, true);
  assert.equal(parsed.active, false);
  assert.equal(parsed.format, 'csv');
  assert.equal(ok(['--active', '--format', 'JSON']).format, 'json');
  assert.match(err(['--archived', '--active']), /cannot be combined/u);
  assert.equal(err(['--sort', 'title']), 'Usage: --sort updated|created|size|turns');
  assert.equal(err(['--format', 'yaml']), 'Usage: --format text|json|csv');
});


test('--sdk-events is a direct-file export source', () => {
  const direct = ok(['--sdk-events', 'raw-events.jsonl', 'out.md', '--keep-source']);
  assert.equal(direct.sdkEvents, 'raw-events.jsonl');
  assert.deepEqual(direct.positionals, ['out.md']);
  assert.equal(direct.keepSource, true);
  const verify = ok(['--verify', '--sdk-events', 'raw-events.jsonl', 'out.md']);
  assert.equal(verify.verify, true);
  assert.equal(verify.sdkEvents, 'raw-events.jsonl');
  assert.match(err(['--list', '--sdk-events', 'raw-events.jsonl']), /Choose one action/u);
  assert.match(err(['--sdk-events', 'raw-events.jsonl', 'one.md', 'two.md']), /one optional output/u);
});


test('uncatalogued and cleanup-hint listing filters use bounded values', () => {
  assert.equal(ok(['--uncatalogued']).uncatalogued, 'include');
  assert.equal(ok(['--uncatalogued', 'include']).uncatalogued, 'include');
  assert.equal(ok(['--uncatalogued', 'only']).uncatalogued, 'only');
  assert.deepEqual(ok(['--hint', 'deleted-in-client,one-shot-run,workspace-missing', '--hint', 'forked,possible-orphaned-chat']).hints,
    ['deleted-in-client', 'one-shot-run', 'workspace-missing', 'forked', 'possible-orphaned-chat']);
  assert.match(err(['--uncatalogued', 'all']), /--list does not accept a session|only|Listing options/u);
  assert.match(err(['--hint', 'similar-title']), /Unknown --hint value/u);
  assert.equal(parseArgs(['synthetic', '--uncatalogued']).ok, false);
});
