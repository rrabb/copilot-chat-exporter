// Command-line parsing, kept separate from `cli.ts` for one reason: everything in `cli.ts` runs
// at import time, so it cannot be imported by a test without running the whole tool. This is the
// only file that answers "what did the user ask for", and it is pure, so a test can ask it.
//
// It returns a result rather than printing or exiting, per the rule that only `cli.ts` does that.

import type { ToolGroupOrder } from './types.ts';
import { parseListingByteSize } from './session/listing-size.ts';
import { LISTING_LOCATIONS } from './session/listing-location.ts';

export interface CliOptions {
  help: boolean;
  list: boolean;
  reviewCleanup: boolean;
  reviewCleanupCategory: typeof REVIEW_CLEANUP_CATEGORIES[number] | null;
  writeCleanupScript: string | null;
  cleanupOnly: string[];
  cleanupExclude: string[];
  cleanupDetails: boolean;
  cleanupBrief: boolean;
  restore: string | null;
  info: boolean;
  full: boolean;
  showIgnored: boolean;
  last25: boolean;
  limit: number | null;
  since: string | null;
  until: string | null;
  past: string | null;
  dateField: 'updated' | 'created';
  sort: 'updated' | 'created' | 'size' | 'turns';
  archived: boolean;
  active: boolean;
  format: 'text' | 'json' | 'csv';
  groupBy: 'workspace' | null;
  clients: string[];
  kinds: string[];
  workspaces: string[];
  repositories: string[];
  locations: typeof LISTING_LOCATIONS[number][];
  hints: string[];
  uncatalogued: 'include' | 'only' | null;
  minSize: string | null;
  maxSize: string | null;
  exportable: boolean;
  notExportable: boolean;
  open: boolean;
  fullIds: boolean;
  subagents: boolean;
  find: string | null;
  noHtml: boolean;
  detailed: boolean;
  compressed: boolean;
  compression: 'gzip' | 'brotli' | null;
  htmlOutput: string | null;
  reportDir: string | null;
  noCache: boolean;
  clearCache: boolean;
  current: boolean;
  overwrite: boolean;
  keepSource: boolean;
  /** Keep the frozen source only when a warning, failure or exception occurs. */
  keepSourceOnProblem: boolean;
  toolGroupOrder: ToolGroupOrder;
  cache: boolean;
  clean: boolean;
  dryRun: boolean;
  yes: boolean;
  includeCorpus: boolean;
  olderThanDays: number | null;
  verify: boolean;
  explain: boolean;
  strict: boolean;
  /** With --verify: print one machine-readable JSON object instead of the text report. */
  json: boolean;
  golden: 'check' | 'update' | null;
  snapshot: 'check' | 'update' | null;
  installSkill: string | null;
  workspaceRoot: string | null;
  outDir: string | null;
  userDataRoot: string | null;
  sdkEvents: string | null;
  /** Everything that was not a flag: a session id or path, then an output path. */
  positionals: string[];
}

export type ParsedArgs =
  | { ok: true; options: CliOptions }
  | { ok: false; error: string };

const BOOLEAN_FLAGS = new Set([
  '--help', '--list', '--info', '--full', '--current', '--overwrite', '--verify', '--audit', '--explain', '--strict', '--json',
  '--show-ignored', '--last25', '--uncatalogued', '--full-ids', '--subagents', '--no-html', '--detailed', '--compressed',
  '--exportable', '--not-exportable', '--archived', '--active', '--open', '--no-cache', '--clear-cache',
  '--keep-source', '--keep-source-on-problem', '--cache', '--clean', '--dry-run', '--yes', '--include-corpus',
  '--details', '--brief',
]);

// Value is the usage line shown when the flag is wrong, so the message lives next to the flag.
const VALUE_FLAGS: Record<string, string> = {
  '--workspace-root': '--workspace-root <path>',
  '--out-dir': '--out-dir <path>',
  '--user-data-root': '--user-data-root <path>',
  '--sdk-events': '--sdk-events <events.jsonl>',
  '--html-output': '--html-output <path>',
  '--report-dir': '--report-dir <folder>',
  '--write-cleanup-script': '--write-cleanup-script <file.ps1>',
  '--restore': '--restore <quarantine-folder>',
  '--limit': '--limit <positive count>',
  '--since': '--since YYYY-MM-DD',
  '--until': '--until YYYY-MM-DD',
  '--past': '--past <n><h|d|w>',
  '--date-field': '--date-field updated|created',
  '--sort': '--sort updated|created|size|turns',
  '--format': '--format text|json|csv',
  '--group-by': '--group-by workspace',
  '--client': '--client <value[,value]>',
  '--kind': '--kind <value[,value]>',
  '--workspace': '--workspace <text[,text]>',
  '--repo': '--repo <text>',
  '--location': '--location <value[,value]>',
  '--hint': '--hint <code[,code]>',
  '--min-size': '--min-size <size>',
  '--max-size': '--max-size <size>',
  '--find': '--find <text>',
  '--compression': '--compression gzip|brotli',
  '--golden': '--golden check|update',
  '--snapshot': '--snapshot check|update [sessionId]',
  '--install-skill': '--install-skill <targetRoot>',
  '--older-than': '--older-than <nonnegative days>',
  '--tool-group-order': '--tool-group-order request|completion',
};

const ACTION_FLAGS = ['--golden', '--snapshot'] as const;
const ACTIONS = new Set(['check', 'update']);
export const REVIEW_CLEANUP_CATEGORIES = [
  'uncatalogued-sdk-folder',
  'one-shot-run',
  'possible-orphaned-chat',
  'workspace-missing',
  'duplicate-content',
  'confirmed-empty',
  'fix-title',
  'new-chat-unknown',
  'deleted-in-client',
  'ambiguous',
  'superseded-placeholder',
  'empty-sdk-folder',
  'large-review-only',
] as const;

export function parseArgs (argv: string[]): ParsedArgs {
  const booleans = new Set<string>();
  const values = new Map<string, string>();
  const positionals: string[] = [];
  let uncatalogued: 'include' | 'only' | null = null;
  let reviewCleanupCategory: typeof REVIEW_CLEANUP_CATEGORIES[number] | null = null;
  const cleanupOnly: string[] = [];
  const cleanupExclude: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--only' || arg === '--exclude') {
      const selector = argv[i + 1];
      if (!selector || selector.startsWith('--'))
        return { ok: false, error: `Usage: ${arg} <selector|row#>` };
      (arg === '--only' ? cleanupOnly : cleanupExclude).push(selector);
      i += 1;
      continue;
    }
    if (arg === '--review-cleanup') {
      if (booleans.has(arg))
        return { ok: false, error: `Option '${arg}' was supplied more than once.` };
      booleans.add(arg);
      const category = argv[i + 1]?.toLowerCase();
      if (category && !category.startsWith('--')) {
        if (!REVIEW_CLEANUP_CATEGORIES.includes(category as typeof REVIEW_CLEANUP_CATEGORIES[number]))
          return {
            ok: false,
            error: `Unknown --review-cleanup category '${category}'. Valid values: ${REVIEW_CLEANUP_CATEGORIES.join(', ')}.`,
          };
        reviewCleanupCategory = category as typeof REVIEW_CLEANUP_CATEGORIES[number];
        i += 1;
      }
      continue;
    }
    if (arg === '--uncatalogued') {
      if (uncatalogued !== null)
        return { ok: false, error: `Option '${arg}' was supplied more than once.` };
      uncatalogued = 'include';
      const mode = argv[i + 1]?.toLowerCase();
      if (mode === 'only' || mode === 'include') {
        uncatalogued = mode;
        i += 1;
      }
      booleans.add(arg);
      continue;
    }
    if (BOOLEAN_FLAGS.has(arg)) {
      booleans.add(arg);
      continue;
    }
    if (Object.hasOwn(VALUE_FLAGS, arg)) {
      const value = argv[i + 1];
      if (!value || value.startsWith('--'))
        return { ok: false, error: `Usage: ${VALUE_FLAGS[arg]}` };
      if (values.has(arg) && !['--workspace', '--hint'].includes(arg))
        return { ok: false, error: `Option '${arg}' was supplied more than once.` };
      values.set(arg, values.has(arg) ? `${values.get(arg)},${value}` : value);
      i += 1;
      continue;
    }
    // Anything unrecognised used to fall through to the positional list, where the second
    // positional is the output path. So `--verfiy <id>` quietly ran a full export, wrote it to a
    // file named `--verfiy`, and exited 0. A typo has to be an error, not a filename.
    if (arg.startsWith('--'))
      return { ok: false, error: `Unknown option '${arg}'. Run --help to see usage.` };
    positionals.push(arg);
  }

  for (const flag of ACTION_FLAGS) {
    const action = values.get(flag);
    if (action != null && !ACTIONS.has(action))
      return { ok: false, error: `Usage: ${VALUE_FLAGS[flag]}` };
  }

  const calendarDate = (value: string) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
    if (!match)
      return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  };
  const csvValues = (flag: string) => (values.get(flag) ?? '').split(',').map((value) => value.trim().toLowerCase());

  const modes = [
    booleans.has('--list'), booleans.has('--info'), values.has('--golden'), values.has('--snapshot'), values.has('--install-skill'),
    booleans.has('--verify') || booleans.has('--audit') || values.has('--sdk-events'),
    booleans.has('--cache') || booleans.has('--clean'), values.has('--restore'),
  ].filter(Boolean).length;
  const limitText = values.get('--limit');
  const limit = limitText === undefined ? null : Number(limitText);
  if (limitText !== undefined && (!/^[1-9]\d*$/u.test(limitText) || !Number.isSafeInteger(limit)))
    return { ok: false, error: 'Usage: --limit <positive count>' };
  const since = values.get('--since');
  const until = values.get('--until');
  if (since !== undefined && !calendarDate(since))
    return { ok: false, error: `Invalid --since date '${since}'. Use YYYY-MM-DD.` };
  if (until !== undefined && !calendarDate(until))
    return { ok: false, error: `Invalid --until date '${until}'. Use YYYY-MM-DD.` };
  if (since !== undefined && until !== undefined && since > until)
    return { ok: false, error: '--since cannot be after --until.' };
  const past = values.get('--past');
  const pastMatch = past === undefined ? null : /^([1-9]\d*)([hdw])$/iu.exec(past);
  const pastUnits = pastMatch?.[2]?.toLowerCase() === 'h' ? 3_600_000
    : pastMatch?.[2]?.toLowerCase() === 'd' ? 86_400_000 : 604_800_000;
  if (past !== undefined && (pastMatch === null || !Number.isSafeInteger(Number(pastMatch[1]) * pastUnits)))
    return { ok: false, error: 'Usage: --past <n><h|d|w>' };
  if (past !== undefined && since !== undefined)
    return { ok: false, error: '--past cannot be combined with --since.' };
  if (booleans.has('--last25') && limitText !== undefined)
    return { ok: false, error: '--last25 cannot be combined with --limit.' };
  const dateField = values.get('--date-field') ?? 'updated';
  if (dateField !== 'updated' && dateField !== 'created')
    return { ok: false, error: 'Usage: --date-field updated|created' };
  const sort = (values.get('--sort') ?? 'updated').toLowerCase();
  if (sort !== 'updated' && sort !== 'created' && sort !== 'size' && sort !== 'turns')
    return { ok: false, error: 'Usage: --sort updated|created|size|turns' };
  const format = (values.get('--format') ?? 'text').toLowerCase();
  if (format !== 'text' && format !== 'json' && format !== 'csv')
    return { ok: false, error: 'Usage: --format text|json|csv' };
  const groupBy = values.get('--group-by')?.toLowerCase();
  if (groupBy !== undefined && groupBy !== 'workspace')
    return { ok: false, error: 'Unknown --group-by value. Valid values: workspace.' };
  if (booleans.has('--archived') && booleans.has('--active'))
    return { ok: false, error: '--archived cannot be combined with --active.' };
  const clients = csvValues('--client');
  const kinds = csvValues('--kind');
  const workspaces = csvValues('--workspace');
  const repositories = csvValues('--repo');
  const locations = csvValues('--location') as CliOptions['locations'];
  const hints = csvValues('--hint');
  if (values.has('--workspace') && workspaces.some((value) => !value))
    return { ok: false, error: 'Usage: --workspace <text[,text]>' };
  if (values.has('--repo') && repositories.some((value) => !value))
    return { ok: false, error: 'Usage: --repo <text>' };
  if (values.has('--location') && locations.some((value) => !LISTING_LOCATIONS.includes(value)))
    return { ok: false, error: `Unknown --location value. Valid values: ${LISTING_LOCATIONS.join(', ')}.` };
  if (values.has('--hint') && hints.some((value) => !value))
    return { ok: false, error: 'Usage: --hint <code[,code]>' };
  const validHints = new Set(['deleted-in-client', 'one-shot-run', 'possible-orphaned-chat', 'workspace-missing', 'forked', 'duplicate-content']);
  if (values.has('--hint') && hints.some((value) => !validHints.has(value)))
    return { ok: false, error: `Unknown --hint value. Valid values: ${[...validHints].join(', ')}.` };

  const minSize = values.get('--min-size');
  const maxSize = values.get('--max-size');
  const minBytes = minSize === undefined ? null : parseListingByteSize(minSize);
  const maxBytes = maxSize === undefined ? null : parseListingByteSize(maxSize);
  if (minSize !== undefined && minBytes === null)
    return { ok: false, error: 'Invalid --min-size. Use bytes or KB, MB, GB, KiB, MiB or GiB.' };
  if (maxSize !== undefined && maxBytes === null)
    return { ok: false, error: 'Invalid --max-size. Use bytes or KB, MB, GB, KiB, MiB or GiB.' };
  if (minBytes !== null && maxBytes !== null && minBytes > maxBytes)
    return { ok: false, error: '--min-size cannot be greater than --max-size.' };
  if (booleans.has('--exportable') && booleans.has('--not-exportable'))
    return { ok: false, error: '--exportable cannot be combined with --not-exportable.' };
  const validClients = new Set(['vscode', 'vscode-local', 'vscode-agent-host', 'copilot-cli', 'copilot-app', 'external', 'unknown']);
  const validKinds = new Set(['chat', 'agent-session', 'project', 'cli-session', 'sub-agent']);
  if (values.has('--client') && clients.some((value) => !value || !validClients.has(value)))
    return { ok: false, error: `Unknown --client value. Valid values: ${[...validClients].join(', ')}.` };
  if (values.has('--kind') && kinds.some((value) => !value || !validKinds.has(value)))
    return { ok: false, error: `Unknown --kind value. Valid values: ${[...validKinds].join(', ')}.` };
  const olderThan = values.get('--older-than');
  if (olderThan !== undefined && (!/^\d+(?:\.\d+)?$/u.test(olderThan) || !Number.isFinite(Number(olderThan))))
    return { ok: false, error: 'Usage: --older-than <nonnegative days>' };
  if ((booleans.has('--dry-run') || booleans.has('--yes') || booleans.has('--include-corpus') || olderThan !== undefined) && !booleans.has('--clean'))
    return { ok: false, error: '--dry-run, --yes, --include-corpus and --older-than require --clean.' };
  if ((booleans.has('--cache') || booleans.has('--clean')) && (positionals.length || booleans.has('--current') || booleans.has('--keep-source') || booleans.has('--keep-source-on-problem')))
    return { ok: false, error: 'Cache commands do not accept a session, output or --keep-source.' };
  const listRequested = booleans.has('--list')
    || (modes === 0 && positionals.length === 0 && !booleans.has('--current'));
  if (booleans.has('--keep-source')
    && (listRequested || (values.has('--sdk-events') ? booleans.has('--verify') || booleans.has('--audit') : modes > 0)))
    return { ok: false, error: '--keep-source is available only when exporting a chat.' };
  const verifyMode = booleans.has('--verify') || booleans.has('--audit');
  if (booleans.has('--keep-source-on-problem')
    && (listRequested || modes - Number(verifyMode) - Number(values.has('--sdk-events') && !verifyMode) > 0))
    return { ok: false, error: '--keep-source-on-problem is available only when exporting or verifying a chat.' };
  if ((booleans.has('--cache') || booleans.has('--clean'))
    && ([...booleans].some((flag) => !['--cache', '--clean', '--dry-run', '--yes', '--include-corpus'].includes(flag))
      || [...values.keys()].some((flag) => flag !== '--older-than')))
    return { ok: false, error: 'Cache commands accept only --cache, --clean, --older-than, --dry-run, --yes and --include-corpus.' };
  if (booleans.has('--no-cache') && booleans.has('--clear-cache'))
    return { ok: false, error: '--no-cache cannot be combined with --clear-cache.' };
  if (booleans.has('--full') && !booleans.has('--info'))
    return { ok: false, error: '--full requires --info.' };
  if (argv.filter((arg) => arg === '--full').length > 1)
    return { ok: false, error: 'Option --full was supplied more than once.' };
  if (booleans.has('--info') && !booleans.has('--current') && positionals.length === 0)
    return { ok: false, error: '--info requires a session selector or --current.' };
  if (booleans.has('--info') && booleans.has('--current') && positionals.length > 0)
    return { ok: false, error: '--info --current accepts no session positional.' };
  if (values.has('--restore') && (positionals.length > 0 || [...values.keys()].some((flag) =>
    flag !== '--restore') || [...booleans].length > 0))
    return { ok: false, error: '--restore <quarantine-folder> is a standalone command.' };
  if ((booleans.has('--show-ignored') || booleans.has('--last25') || booleans.has('--full-ids')
    || booleans.has('--review-cleanup')
    || booleans.has('--subagents') || values.has('--find') || values.has('--limit') || values.has('--since') || values.has('--until')
    || values.has('--past') || values.has('--date-field') || values.has('--sort') || values.has('--format') || values.has('--group-by')
    || booleans.has('--archived') || booleans.has('--active') || values.has('--client') || values.has('--kind') || values.has('--workspace') || values.has('--repo') || values.has('--location') || values.has('--hint') || booleans.has('--uncatalogued')
    || values.has('--min-size') || values.has('--max-size') || booleans.has('--exportable') || booleans.has('--not-exportable')
    || booleans.has('--open') || booleans.has('--no-cache') || booleans.has('--clear-cache') || values.has('--report-dir') || booleans.has('--no-html') || booleans.has('--detailed') || booleans.has('--compressed') || values.has('--compression') || values.has('--html-output')) && !listRequested)
    return { ok: false, error: 'Listing options are available only when listing sessions.' };
  if (booleans.has('--review-cleanup') && values.has('--hint'))
    return { ok: false, error: '--review-cleanup cannot be combined with --hint. Review all categories together.' };
  if (booleans.has('--review-cleanup') && values.has('--group-by'))
    return { ok: false, error: '--review-cleanup groups by category and cannot be combined with --group-by.' };
  if (booleans.has('--review-cleanup') && (booleans.has('--compressed') || values.has('--compression')))
    return { ok: false, error: '--review-cleanup does not support compressed HTML.' };
  if (values.has('--write-cleanup-script') && (!booleans.has('--review-cleanup') || reviewCleanupCategory === null))
    return { ok: false, error: '--write-cleanup-script requires --review-cleanup <category>.' };
  if (values.has('--write-cleanup-script') && values.has('--report-dir'))
    return { ok: false, error: '--write-cleanup-script cannot be combined with --report-dir.' };
  if ((cleanupOnly.length || cleanupExclude.length) && !values.has('--write-cleanup-script'))
    return { ok: false, error: '--only and --exclude require --write-cleanup-script.' };
  if (booleans.has('--details') && booleans.has('--brief'))
    return { ok: false, error: '--details cannot be combined with --brief.' };
  if ((booleans.has('--details') || booleans.has('--brief')) && (!booleans.has('--review-cleanup')
    || reviewCleanupCategory === null))
    return { ok: false, error: '--details and --brief require --review-cleanup <category>.' };
  const compression = values.get('--compression');
  if (compression !== undefined && compression !== 'gzip' && compression !== 'brotli')
    return { ok: false, error: 'Usage: --compression gzip|brotli' };
  if (booleans.has('--compressed') && compression === 'brotli')
    return { ok: false, error: '--compressed selects gzip and conflicts with --compression brotli.' };
  if ((booleans.has('--compressed') || compression) && !booleans.has('--detailed'))
    return { ok: false, error: '--compressed / --compression requires --detailed.' };
  if ((booleans.has('--compressed') || compression) && booleans.has('--no-html'))
    return { ok: false, error: '--compressed / --compression cannot be combined with --no-html.' };
  if (booleans.has('--no-html') && values.has('--html-output'))
    return { ok: false, error: '--no-html cannot be combined with --html-output.' };
  if (booleans.has('--open') && booleans.has('--no-html') && !values.has('--report-dir'))
    return { ok: false, error: '--open requires an HTML report and cannot be combined with --no-html without --report-dir.' };
  if (values.has('--report-dir') && (booleans.has('--no-html') || values.has('--html-output') || booleans.has('--detailed')
    || booleans.has('--compressed') || values.has('--compression')))
    return { ok: false, error: '--report-dir writes all listing outputs and cannot be combined with --html-output, --no-html, --detailed or compression.' };
  if (booleans.has('--explain') && (listRequested || booleans.has('--cache') || booleans.has('--clean')
    || values.has('--golden') || values.has('--snapshot') || values.has('--install-skill')))
    return { ok: false, error: '--explain is available only for chat export or verification.' };
  if (booleans.has('--json') && !(booleans.has('--verify') || booleans.has('--audit') || booleans.has('--info')))
    return { ok: false, error: '--json is available only with --verify or --info.' };
  const groupOrder = values.get('--tool-group-order');
  if (groupOrder !== undefined && groupOrder !== 'request' && groupOrder !== 'completion')
    return { ok: false, error: 'Usage: --tool-group-order request|completion' };
  if (groupOrder !== undefined && (listRequested || values.has('--golden') || values.has('--snapshot') || values.has('--install-skill')))
    return { ok: false, error: '--tool-group-order is available only for chat export or verification.' };
  if (modes > 1)
    return { ok: false, error: 'Choose one action: --list, --info, --verify, --snapshot, --golden or --install-skill.' };
  if (booleans.has('--current') && (booleans.has('--list') || values.has('--golden') || values.has('--install-skill')))
    return { ok: false, error: '--current cannot be combined with --list, --golden or --install-skill.' };
  if (booleans.has('--list') && positionals.length)
    return { ok: false, error: '--list does not accept a session or output positional argument.' };
  if (values.has('--sdk-events') && (booleans.has('--current') || values.has('--golden') || values.has('--snapshot') || booleans.has('--info') || booleans.has('--list') || positionals.length > 1))
    return { ok: false, error: '--sdk-events cannot be combined with --list, --info, --current, --golden or --snapshot and accepts only one optional output path.' };
  if (booleans.has('--info') && positionals.length > 1)
    return { ok: false, error: 'Too many positional arguments.' };
  if (positionals.length > (booleans.has('--current') ? 1 : 2) && !booleans.has('--info'))
    return { ok: false, error: 'Too many positional arguments.' };
  return {
    ok: true,
    options: {
      help: booleans.has('--help'),
      list: listRequested,
      reviewCleanup: booleans.has('--review-cleanup'),
      reviewCleanupCategory,
      writeCleanupScript: values.get('--write-cleanup-script') ?? null,
      cleanupOnly,
      cleanupExclude,
      cleanupDetails: booleans.has('--details'),
      cleanupBrief: booleans.has('--brief'),
      restore: values.get('--restore') ?? null,
      info: booleans.has('--info'),
      full: booleans.has('--full'),
      showIgnored: booleans.has('--show-ignored'),
      last25: booleans.has('--last25'),
      limit,
      since: since ?? null,
      until: until ?? null,
      past: past?.toLowerCase() ?? null,
      dateField: dateField as CliOptions['dateField'],
      sort: sort as CliOptions['sort'],
      archived: booleans.has('--archived'),
      active: booleans.has('--active'),
      format: format as CliOptions['format'],
      groupBy: (groupBy ?? null) as CliOptions['groupBy'],
      clients: values.has('--client') ? clients : [],
      kinds: values.has('--kind') ? kinds : [],
      workspaces: values.has('--workspace') ? workspaces : [],
      repositories: values.has('--repo') ? repositories : [],
      locations: values.has('--location') ? locations : [],
      hints: values.has('--hint') ? hints : [],
      uncatalogued,
      minSize: minSize ?? null,
      maxSize: maxSize ?? null,
      exportable: booleans.has('--exportable'),
      notExportable: booleans.has('--not-exportable'),
      open: booleans.has('--open'),
      fullIds: booleans.has('--full-ids'),
      subagents: booleans.has('--subagents'),
      find: values.get('--find') ?? null,
      noHtml: booleans.has('--no-html'),
      detailed: booleans.has('--detailed'),
      compressed: booleans.has('--compressed'),
      compression: compression ?? (booleans.has('--compressed') ? 'gzip' : null),
      htmlOutput: values.get('--html-output') ?? null,
      reportDir: values.get('--report-dir') ?? null,
      noCache: booleans.has('--no-cache'),
      clearCache: booleans.has('--clear-cache'),
      current: booleans.has('--current'),
      overwrite: booleans.has('--overwrite'),
      keepSource: booleans.has('--keep-source'),
      keepSourceOnProblem: booleans.has('--keep-source-on-problem'),
      toolGroupOrder: (groupOrder ?? 'request') as ToolGroupOrder,
      cache: booleans.has('--cache') || booleans.has('--clean'),
      clean: booleans.has('--clean'),
      dryRun: booleans.has('--dry-run'),
      yes: booleans.has('--yes'),
      includeCorpus: booleans.has('--include-corpus'),
      olderThanDays: olderThan === undefined ? null : Number(olderThan),
      verify: booleans.has('--verify') || booleans.has('--audit'),
      explain: booleans.has('--explain'),
      strict: booleans.has('--strict'),
      json: booleans.has('--json'),
      golden: (values.get('--golden') ?? null) as CliOptions['golden'],
      snapshot: (values.get('--snapshot') ?? null) as CliOptions['snapshot'],
      installSkill: values.get('--install-skill') ?? null,
      workspaceRoot: values.get('--workspace-root') ?? null,
      outDir: values.get('--out-dir') ?? null,
      userDataRoot: values.get('--user-data-root') ?? null,
      sdkEvents: values.get('--sdk-events') ?? null,
      positionals,
    },
  };
}


export const CLI_LISTING_HELP = `Usage: copilot-chat-export <options>

Listing:
  --list                         List sessions (the default with no action)
  --review-cleanup [category]    Summarize cleanup candidates, or list one category
  Review codes: ${REVIEW_CLEANUP_CATEGORIES.join(', ')}
  --write-cleanup-script <file>  Write a PowerShell dry-run script for one category
  --only / --exclude <row|selector> Keep or remove matching category rows (repeatable)
  --details / --brief             Force cleanup card or table rows
  --restore <quarantine-folder>  Write restore.ps1 from a cleanup manifest
  --limit N                      Keep the newest N matching conversations
  --last25                       Alias for --limit 25
  --since YYYY-MM-DD             Include from this local calendar day
  --until YYYY-MM-DD             Include through this local calendar day
  --past <n><h|d|w>              Include a rolling period from now
  --date-field updated|created   Choose the date used by --since/--until/--past (default: updated)
  --sort updated|created|size|turns Sort before --limit (default: updated, descending)
  --archived / --active          Filter by known archive state; unknown rows match neither
  --format text|json|csv         Choose terminal output (default: text)
  --group-by workspace           Summarize selected conversations by workspace
  --client <value[,value]>       Filter by normalized client
  --kind <value[,value]>         Filter by normalized item kind
  --workspace <text[,text]>      Match workspace, project or branch (repeatable)
  --repo <text>                  Match repository owner/name (partial, case-insensitive)
  --location <value[,value]>     Filter by local, cloud or remote location
  --hint <code[,code]>           Match cleanup hints (repeatable)
  --uncatalogued [only]          Include hidden one-shot SDK folders; only limits to folder rows
  --min-size <size>              Match conversation storage at or above this size
  --max-size <size>              Match conversation storage at or below this size
  --exportable / --not-exportable Filter by a verified exact export selector
  --find <text>                  Search titles, prompts, IDs, selectors and workspaces
  --subagents                    Include child conversations as separate rows
  --show-ignored                 Include ignored conversations
  --full-ids                     Show complete IDs
  --no-html                      Print only the terminal listing
  --open                         Open the written HTML in the default browser
  --detailed                     Write the detailed HTML report
  --report-dir <folder>          Write text, HTML, JSON, CSV and manifest files
  --no-cache                     Don't read or write the listing metadata cache
  --clear-cache                  Clear the listing metadata cache, then list

Other output options: --html-output <path>, --overwrite, --user-data-root <path>, --sdk-events <events.jsonl>.
CCE_USER_DATA_ROOT supplies --user-data-root when the flag is absent.
Run --info <selector>, --verify <selector>, or a session selector for non-listing commands.`;
