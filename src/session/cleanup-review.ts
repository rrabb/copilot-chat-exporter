import { createHash } from 'node:crypto';
import path from 'node:path';
import { redactText } from '../redaction.ts';
import type { ListingEvidence } from './listing-evidence-types.ts';
import type { ConversationGroup, SessionListingOptions } from './listing-model.ts';
import type { ListingSelection } from './listing-selection.ts';
import { listingConversationOutputs } from './listing-output.ts';
import { listingSourceLabel } from './listing-source-metadata.ts';
import type { SdkNoEventFolder } from './sdk-folder-discovery.ts';
import type { ListingCleanupHint, SessionOccurrence } from './sources.ts';
import { DIM, UNDIM } from './console-listing.ts';

export const CLEANUP_LARGE_REVIEW_ONLY_BYTES = 20 * 1024 * 1024;
export type CleanupCategory =
  | 'uncatalogued-sdk-folder'
  | 'one-shot-run'
  | 'possible-orphaned-chat'
  | 'workspace-missing'
  | 'duplicate-content'
  | 'confirmed-empty'
  | 'fix-title'
  | 'new-chat-unknown'
  | 'deleted-in-client'
  | 'ambiguous'
  | 'superseded-placeholder'
  | 'empty-sdk-folder'
  | 'large-review-only';
export interface CleanupEvidence {
  code: string;
  confidence: 'recorded' | 'inferred';
  text: string;
  source: string;
}
export interface CleanupCandidate {
  candidateId: string;
  categories: CleanupCategory[];
  title: string;
  selector: string;
  source: string;
  route: string;
  updated: string | null;
  ageDays: number | null;
  prompts: number | null;
  bytes: {
    value: number | null;
    basis: 'source-file' | 'source-group' | 'empty-folder-files' | 'unmeasured';
    complete: boolean;
  };
  byteComposition: {
    mainBytes: number | null;
    subagentBytes: number | null;
    subagentScopes: number;
    workspaceBytes: number | null;
    workspaceFiles: number | null;
  };
  evidence: CleanupEvidence[];
  confidence: 'recorded' | 'inferred';
  state: string | null;
  notes: string[];
  changedDuringReview: boolean;
  scriptSources: CleanupScriptSource[];
  producer: CleanupProducer;
  oneShotSource: CleanupOneShotSource;
}
export interface CleanupOneShotSource {
  cwd: string | null;
  firstPromptPrefix: string | null;
}
export interface CleanupOneShotSourceGroup {
  cwd: string | null;
  firstPromptPrefix: string | null;
  count: number;
  bytes: number;
  unknownBytes: number;
}
export interface CleanupScriptSource {
  path: string;
  root: string;
  kind: 'sdk-folder' | 'direct-file';
}
export interface CleanupProducer {
  label: string;
  confidence: 'recorded' | 'inferred' | 'unknown';
  evidence: string;
}
export interface CleanupCategoryTotal {
  category: CleanupCategory;
  count: number;
  knownBytes: number;
  unknownBytes: number;
}
export interface CleanupReview {
  generatedAt: string;
  largeReviewOnlyBytes: number;
  candidates: CleanupCandidate[];
  categories: CleanupCategoryTotal[];
  distinctCandidates: number;
  knownBytes: number;
  unknownByteCandidates: number;
  changedDuringReview: number;
  largeReviewOnlyCandidates: number;
  largeReviewOnlyKnownBytes: number;
  largeReviewOnlyUnknownBytes: number;
  categoryStorageGroups: ReadonlyMap<CleanupCategory, 'files-on-disk' | 'index-only'>;
}

function clean (value: string): string {
  return redactText(value).text;
}
function iso (value: number | null): string | null {
  return value === null || !Number.isFinite(value) ? null : new Date(value).toISOString();
}
function candidateId (value: string): string {
  return `cleanup:${createHash('sha256').update(value).digest('hex').slice(0, 20)}`;
}
export function firstPromptPrefix (value: string | null | undefined, limit = 40): string | null {
  if (!value)
    return null;
  const normalized = clean(value).replace(/\s+/gu, ' ').trim();
  if (!normalized)
    return null;
  const characters = Array.from(normalized);
  return characters.length > limit ? `${characters.slice(0, limit).join('')}…` : normalized;
}
function oneShotSource (group: ConversationGroup): CleanupOneShotSource {
  return {
    cwd: group.occurrences.find((item) => item.sdkFolder?.cwd)?.sdkFolder?.cwd ?? null,
    firstPromptPrefix: firstPromptPrefix(group.occurrences
      .find((item) => item.listingPrompts?.first?.value)?.listingPrompts?.first?.value),
  };
}
export function groupCleanupOneShotSources (
  candidates: readonly CleanupCandidate[],
  limit = 8,
): { groups: CleanupOneShotSourceGroup[]; omitted: number } {
  const grouped = new Map<string, CleanupOneShotSourceGroup>();
  for (const candidate of candidates.filter((item) => item.categories.includes('one-shot-run'))) {
    const source = candidate.oneShotSource;
    const key = `${source.cwd?.toLowerCase() ?? ''}\u0000${source.firstPromptPrefix ?? ''}`;
    const group = grouped.get(key) ?? {
      cwd: source.cwd,
      firstPromptPrefix: source.firstPromptPrefix,
      count: 0,
      bytes: 0,
      unknownBytes: 0,
    };
    group.count += 1;
    if (candidate.bytes.value === null)
      group.unknownBytes += 1;
    else
      group.bytes += candidate.bytes.value;
    grouped.set(key, group);
  }
  const sorted = [...grouped.values()].sort((left, right) =>
    right.count - left.count || right.bytes - left.bytes
    || (left.cwd ?? '').localeCompare(right.cwd ?? '')
    || (left.firstPromptPrefix ?? '').localeCompare(right.firstPromptPrefix ?? ''));
  return { groups: sorted.slice(0, limit), omitted: Math.max(0, sorted.length - limit) };
}
function producerLabel (value: string): string {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'github/cli' || normalized === 'copilot-cli')
    return 'copilot CLI';
  if (normalized === 'github/autopilot')
    return 'Copilot app';
  if (normalized === 'vscode-agent-host' || normalized === 'vscode')
    return 'VS Code';
  return value.trim();
}
function oneShotProducer (group: ConversationGroup): CleanupProducer {
  const recorded: string[] = [];
  for (const row of group.occurrences) {
    if (row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events' && row.backing.source.producer)
      recorded.push(`producer ${producerLabel(row.backing.source.producer)}`);
    for (const value of [row.sdkFolder?.clientName, row.sdkFolder?.lastClientName]) {
      if (value)
        recorded.push(`client ${producerLabel(value)}`);
    }
  }
  const distinct = [...new Set(recorded)];
  if (distinct.length)
    return { label: distinct.join('; '), confidence: 'recorded', evidence: 'workspace.yaml or events.jsonl' };
  for (const row of group.occurrences) {
    const cwd = row.sdkFolder?.cwd?.toLowerCase().replaceAll('/', '\\') ?? '';
    if (cwd.includes('\\temp-tool-output\\') || cwd.includes('\\.copilot\\repos\\')) {
      return {
        label: "this project's test sandbox",
        confidence: 'inferred',
        evidence: 'workspace.yaml:cwd is below temp-tool-output or .copilot\\repos',
      };
    }
  }
  return { label: 'unknown', confidence: 'unknown', evidence: 'No producer/client evidence was recorded.' };
}
function scriptSources (group: ConversationGroup): CleanupScriptSource[] {
  const values = new Map<string, CleanupScriptSource>();
  for (const row of group.occurrences) {
    if (row.backing.status !== 'verified')
      continue;
    const source = row.backing.source;
    if (source.kind === 'sdk-events') {
      const target = path.dirname(source.path);
      values.set(target.toLowerCase(), { path: target, root: path.dirname(target), kind: 'sdk-folder' });
    } else {
      values.set(source.path.toLowerCase(), {
        path: source.path, root: path.dirname(source.path), kind: 'direct-file',
      });
    }
  }
  return [...values.values()];
}
const HIDDEN_CATEGORIES: Record<Exclude<SessionOccurrence['visibility'], { status: 'included' }>['reason'], CleanupCategory> = {
  'confirmed-empty': 'confirmed-empty',
  fix: 'fix-title',
  'new-chat-unknown': 'new-chat-unknown',
  'deleted-in-client': 'deleted-in-client',
  ambiguous: 'ambiguous',
  'uncatalogued-one-shot': 'one-shot-run',
  'superseded-placeholder': 'superseded-placeholder',
};
const CATEGORY_MEANINGS: Record<CleanupCategory, string> = {
  'uncatalogued-sdk-folder': "Verified SDK folder isn't claimed by a supported catalog.",
  'one-shot-run': 'Uncatalogued run has 0-2 prompts and no VS Code client marker.',
  'possible-orphaned-chat': 'Uncatalogued folder records a VS Code client marker.',
  'workspace-missing': "The recorded absolute workspace path doesn't exist.",
  'duplicate-content': 'A different source log has the same exact hash.',
  'confirmed-empty': 'The parser found no prompts, pending requests or pending edits.',
  'fix-title': 'The hidden title starts with /fix.',
  'new-chat-unknown': 'New Chat has unknown creation and prompt count.',
  'deleted-in-client': 'The client catalog records a deleted chat.',
  ambiguous: 'Identity or child scope evidence is ambiguous.',
  'superseded-placeholder': 'The inventory marks this row as superseded.',
  'empty-sdk-folder': 'The SDK folder has no events.jsonl.',
  'large-review-only': "The source is at least 20.00mb. Size alone isn't a cleanup signal.",
};
const CLEANUP_CATEGORY_ORDER = Object.keys(CATEGORY_MEANINGS) as CleanupCategory[];

function evidenceFor (hint: ListingCleanupHint): CleanupEvidence {
  return {
    code: hint.code,
    confidence: hint.confidence,
    text: clean(hint.text),
    source: hint.evidence.map(clean).join(' | '),
  };
}
function hiddenEvidence (group: ConversationGroup): CleanupEvidence[] {
  if (group.visibility.status !== 'hidden')
    return [];
  const reason = group.visibility.reason;
  const descriptions: Record<typeof reason, string> = {
    'confirmed-empty': 'No recorded prompts, pending requests or pending edits were found.',
    fix: 'The title starts with /fix.',
    'new-chat-unknown': 'The title is New Chat and both creation and prompt count are unknown.',
    'deleted-in-client': 'The client catalog records this chat as deleted.',
    ambiguous: 'Identity or child-scope evidence is ambiguous.',
    'uncatalogued-one-shot': 'The uncatalogued SDK chat has 0-2 recorded prompts and no VS Code client marker.',
    'superseded-placeholder': 'The inventory marks this row as a superseded placeholder.',
  };
  return [{
    code: HIDDEN_CATEGORIES[reason],
    confidence: reason === 'uncatalogued-one-shot' ? 'inferred' : 'recorded',
    text: descriptions[reason],
    source: `visibility.reason=${reason}`,
  }];
}
function pathValues (group: ConversationGroup, evidence: ReadonlyMap<string, ListingEvidence>) {
  const values = new Map<string, { bytes: number; row: SessionOccurrence }>();
  let incomplete = false;
  let changed = false;
  for (const row of group.occurrences) {
    const backing = row.backing.status === 'verified' ? row.backing.source : null;
    if (!backing)
      continue;
    const data = evidence.get(row.occurrenceId);
    changed ||= data?.state === 'changed';
    const bytes = data?.state === 'changed' ? null : data?.bytes
      ?? (row.route === 'sdk-folder-scan' ? row.sdkEventLogBytes ?? null : null);
    const key = backing.path.toLowerCase();
    if (bytes === null) {
      incomplete = true;
    } else {
      values.set(key, { bytes, row });
    }
  }
  return {
    values,
    changed,
    complete: values.size > 0 && !incomplete,
    bytes: values.size > 0 && !incomplete
      ? [...values.values()].reduce((sum, value) => sum + value.bytes, 0) : null,
  };
}
function chatCandidate (
  group: ConversationGroup,
  selection: ListingSelection,
  normal: ReturnType<typeof listingConversationOutputs>[number],
  options: SessionListingOptions,
  evidence: ReadonlyMap<string, ListingEvidence>,
  now: number,
): CleanupCandidate | null {
  const hints = [...new Map(group.occurrences.flatMap((row) => row.cleanupHints ?? [])
    .map((hint) => [`${hint.code}:${hint.evidence.join('|')}`, hint] as const)).values()];
  const categories = new Set<CleanupCategory>();
  if (group.occurrences.some((row) => row.route === 'sdk-folder-scan'))
    categories.add('uncatalogued-sdk-folder');
  for (const hint of hints) {
    if (hint.code === 'one-shot-run' || hint.code === 'possible-orphaned-chat'
      || hint.code === 'workspace-missing' || hint.code === 'duplicate-content')
      categories.add(hint.code);
  }
  if (group.visibility.status === 'hidden' && HIDDEN_CATEGORIES[group.visibility.reason])
    categories.add(HIDDEN_CATEGORIES[group.visibility.reason]);
  const measurement = pathValues(group, evidence);
  if (measurement.bytes !== null && measurement.bytes >= CLEANUP_LARGE_REVIEW_ONLY_BYTES)
    categories.add('large-review-only');
  if (!categories.size)
    return null;
  const sourceEvidence = group.occurrences.flatMap((row) => {
    const data = evidence.get(row.occurrenceId);
    return data?.state === 'read' ? [data] : [];
  });
  const composition = sourceEvidence.find((data) => data.mainBytes !== undefined)
    ?? sourceEvidence[0];
  const folder = group.occurrences.find((row) => row.route === 'sdk-folder-scan');
  const updated = selection.updatedDates.get(group.key)?.timestamp ?? null;
  const categoryEvidence = [...hiddenEvidence(group), ...hints.map(evidenceFor)];
  if (categories.has('uncatalogued-sdk-folder'))
    categoryEvidence.push({
      code: 'uncatalogued-sdk-folder', confidence: 'recorded',
      text: 'No supported client catalog claims this verified SDK folder.',
      source: 'route=sdk-folder-scan',
    });
  if (categories.has('large-review-only'))
    categoryEvidence.push({
      code: 'large-review-only', confidence: 'recorded',
      text: `The measured source is at least ${CLEANUP_LARGE_REVIEW_ONLY_BYTES.toLocaleString('en-US')} bytes.`,
      source: '20 MiB cleanup review threshold',
    });
  const notes = [
    !measurement.complete ? 'At least one source byte measurement is unknown. Unknown is not zero.' : '',
    measurement.changed ? 'The source changed during review. Byte measurements are unapproved.' : '',
  ].filter(Boolean);
  return {
    candidateId: candidateId(group.key),
    categories: [...categories],
    title: normal.title,
    selector: normal.selector,
    source: listingSourceLabel(group.representative),
    route: group.representative.route ?? 'unknown',
    updated: iso(updated),
    ageDays: updated === null ? null : Math.max(0, Math.floor((now - updated) / 86_400_000)),
    prompts: group.promptCount,
    bytes: {
      value: measurement.bytes,
      basis: measurement.bytes === null ? 'unmeasured' : measurement.values.size === 1 ? 'source-file' : 'source-group',
      complete: measurement.complete,
    },
    byteComposition: {
      mainBytes: composition?.mainBytes ?? null,
      subagentBytes: composition?.subagentBytes ?? null,
      subagentScopes: composition?.subagentScopes ?? 0,
      workspaceBytes: folder?.sdkFolderBytes ?? null,
      workspaceFiles: folder?.sdkFolderFileCount ?? null,
    },
    evidence: categoryEvidence,
    confidence: categoryEvidence.some((item) => item.confidence === 'inferred') ? 'inferred' : 'recorded',
    state: group.visibility.status === 'hidden' ? group.visibility.reason : null,
    notes,
    changedDuringReview: measurement.changed,
    scriptSources: scriptSources(group),
    producer: oneShotProducer(group),
    oneShotSource: oneShotSource(group),
  };
}
function emptyFolderCandidate (folder: SdkNoEventFolder, now: number): CleanupCandidate {
  const notes = [
    'This folder has no events.jsonl. It is not necessarily file-empty.',
    ...(folder.skippedSymlinks ? [`${folder.skippedSymlinks} symlink(s) were not followed.`] : []),
    ...(folder.changed ? ['The folder changed during review. Byte measurements are unknown.'] : []),
  ];
  return {
    candidateId: candidateId(`sdk-no-events:${folder.path}`),
    categories: ['empty-sdk-folder'],
    title: `SDK folder ${folder.sessionId}`,
    selector: `sdk-folder:/${folder.sessionId}`,
    source: 'SDK folder without events.jsonl',
    route: 'sdk-folder-scan',
    updated: iso(folder.updatedTimestamp),
    ageDays: Math.max(0, Math.floor((now - folder.updatedTimestamp) / 86_400_000)),
    prompts: null,
    bytes: {
      value: folder.bytes,
      basis: folder.bytes === null ? 'unmeasured' : 'empty-folder-files',
      complete: folder.bytes !== null,
    },
    byteComposition: {
      mainBytes: null,
      subagentBytes: null,
      subagentScopes: 0,
      workspaceBytes: folder.bytes,
      workspaceFiles: folder.files,
    },
    evidence: [{
      code: 'empty-sdk-folder',
      confidence: 'recorded',
      text: `No events.jsonl is present. The folder holds ${folder.files} regular file(s).`,
      source: 'immediate SDK session-state folder scan',
    }],
    confidence: 'recorded',
    state: 'no-events-jsonl',
    notes,
    changedDuringReview: folder.changed,
    scriptSources: [{ path: folder.path, root: path.dirname(folder.path), kind: 'sdk-folder' }],
    producer: { label: 'unknown', confidence: 'unknown', evidence: 'No event log was available.' },
    oneShotSource: { cwd: null, firstPromptPrefix: null },
  };
}
export function buildCleanupReview (
  selection: ListingSelection,
  options: SessionListingOptions,
  evidence: ReadonlyMap<string, ListingEvidence>,
  noEventFolders: readonly SdkNoEventFolder[] = [],
  now = Date.now(),
): CleanupReview {
  const normalRows = listingConversationOutputs(selection, options);
  const chatCandidates = selection.selectedGroups.flatMap((group, index) => {
    const candidate = chatCandidate(group, selection, normalRows[index]!, options, evidence, now);
    return candidate ? [{ candidate, group }] : [];
  });
  const folderCandidates = noEventFolders.map((folder) => ({
    candidate: emptyFolderCandidate(folder, now),
    group: null,
  }));
  const all = [...chatCandidates, ...folderCandidates];
  const compareNumbers = (left: number | null, right: number | null) =>
    left === null ? right === null ? 0 : 1 : right === null ? -1 : right - left;
  all.sort((left, right) => {
    const primary = options.sort === 'size'
      ? compareNumbers(left.candidate.bytes.value, right.candidate.bytes.value)
      : options.sort === 'turns'
        ? compareNumbers(left.candidate.prompts, right.candidate.prompts)
        : options.sort === 'created'
          ? compareNumbers(
            selection.createdDates.get(left.group?.key ?? '')?.timestamp ?? null,
            selection.createdDates.get(right.group?.key ?? '')?.timestamp ?? null)
          : compareNumbers(
            left.candidate.updated === null ? null : Date.parse(left.candidate.updated),
            right.candidate.updated === null ? null : Date.parse(right.candidate.updated));
    return primary || left.candidate.candidateId.localeCompare(right.candidate.candidateId);
  });
  const limit = options.limit;
  const limitedRows = limit === undefined ? all : all.slice(0, limit);
  const limited = limitedRows.map((item) => item.candidate);
  const categories = CLEANUP_CATEGORY_ORDER.map((category) => {
    const members = limited.filter((candidate) => candidate.categories.includes(category));
    return {
      category,
      count: members.length,
      knownBytes: members.reduce((sum, candidate) => sum + (candidate.bytes.value ?? 0), 0),
      unknownBytes: members.filter((candidate) => candidate.bytes.value === null).length,
    };
  });
  const categoryStorageGroups = new Map<CleanupCategory, 'files-on-disk' | 'index-only'>(
    CLEANUP_CATEGORY_ORDER.map((category) => {
      const rows = limitedRows.filter(({ candidate }) => candidate.categories.includes(category));
      const indexOnly = rows.length > 0 && rows.every(({ group }) =>
        group === null ? false : !group.occurrences.some((row) => row.backing.status === 'verified'));
      return [category, indexOnly ? 'index-only' as const : 'files-on-disk' as const];
    }),
  );
  const cleanupRows = limitedRows.filter(({ candidate }) =>
    candidate.categories.some((category) => category !== 'large-review-only'));
  const cleanupPaths = new Map<string, number>();
  for (const { candidate, group } of cleanupRows) {
    if (candidate.bytes.value === null)
      continue;
    if (candidate.bytes.basis === 'empty-folder-files') {
      cleanupPaths.set(`folder:${candidate.candidateId}`, candidate.bytes.value);
      continue;
    }
    if (!group) {
      cleanupPaths.set(`candidate:${candidate.candidateId}`, candidate.bytes.value);
      continue;
    }
    for (const [sourcePath, value] of pathValues(group, evidence).values)
      cleanupPaths.set(sourcePath, value.bytes);
  }
  const largeReviewOnly = limited.filter((candidate) => candidate.categories.includes('large-review-only'));
  return {
    generatedAt: new Date(now).toISOString(),
    largeReviewOnlyBytes: CLEANUP_LARGE_REVIEW_ONLY_BYTES,
    candidates: limited,
    categories,
    distinctCandidates: cleanupRows.length,
    knownBytes: [...cleanupPaths.values()].reduce((sum, bytes) => sum + bytes, 0),
    unknownByteCandidates: cleanupRows.filter(({ candidate }) => candidate.bytes.value === null).length,
    changedDuringReview: cleanupRows.filter(({ candidate }) => candidate.changedDuringReview).length,
    largeReviewOnlyCandidates: largeReviewOnly.length,
    largeReviewOnlyKnownBytes: largeReviewOnly.reduce((sum, candidate) => sum + (candidate.bytes.value ?? 0), 0),
    largeReviewOnlyUnknownBytes: largeReviewOnly.filter((candidate) => candidate.bytes.value === null).length,
    categoryStorageGroups,
  };
}
export function formatCleanupByteSize (bytes: number): string {
  if (bytes < 1024)
    return `${bytes}b`;
  if (bytes < 1024 ** 2)
    return `${(bytes / 1024).toFixed(1)}kb`;
  if (bytes < 1024 ** 3)
    return `${(bytes / 1024 ** 2).toFixed(2)}mb`;
  return `${(bytes / 1024 ** 3).toFixed(2)}gb`;
}
const CATEGORY_LABELS: Record<CleanupCategory, string> = {
  'uncatalogued-sdk-folder': 'Uncatalogued SDK folders',
  'one-shot-run': '└ one-shot runs (0-2 prompts)',
  'possible-orphaned-chat': '└ possible orphaned VS Code chats',
  'workspace-missing': '└ project folder gone',
  'duplicate-content': 'Duplicate content',
  'confirmed-empty': 'Confirmed empty chats',
  'fix-title': '/fix chats',
  'new-chat-unknown': '"New Chat" with no date or prompts',
  'deleted-in-client': 'Deleted in VS Code, log still on disk',
  ambiguous: 'Ambiguous records',
  'superseded-placeholder': 'Superseded placeholders',
  'empty-sdk-folder': 'Empty SDK folders',
  'large-review-only': 'Large chats (20mb or more)',
};
const CATEGORY_GROUP_MEANINGS: Record<CleanupCategory, string> = {
  'uncatalogued-sdk-folder': 'No app or VS Code catalog lists it',
  'one-shot-run': 'Mostly scripted or CLI runs',
  'possible-orphaned-chat': 'VS Code made it, then lost track',
  'workspace-missing': 'Its workspace path no longer exists',
  'duplicate-content': 'Another file has the same exact hash',
  'confirmed-empty': 'No prompts at all',
  'fix-title': 'Inline /fix chats, already hidden',
  'new-chat-unknown': 'Old VS Code index leftovers',
  'deleted-in-client': 'You deleted it; the log stayed',
  ambiguous: 'Identity or scope needs review',
  'superseded-placeholder': 'The index row was replaced',
  'empty-sdk-folder': 'No chat log inside',
  'large-review-only': 'Likely your most valuable chats',
};
function categoryLabel (category: CleanupCategory): string {
  return category === 'large-review-only' ? 'large (review only)' : category;
}
function candidateCount (count: number): string {
  return `${count} candidate${count === 1 ? '' : 's'}`;
}
function shortDate (isoValue: string | null, compactYear: number | null): string {
  if (!isoValue)
    return 'unknown';
  const date = new Date(isoValue);
  const two = (value: number) => String(value).padStart(2, '0');
  const year = date.getFullYear() % 100;
  const monthDay = `${two(date.getMonth() + 1)}${two(date.getDate())}`;
  return compactYear !== null && date.getFullYear() === compactYear ? monthDay : `${two(year)}${monthDay}`;
}
function cleanupDateYear (candidates: readonly CleanupCandidate[]): number | null {
  const years = new Set(candidates.flatMap((candidate) =>
    candidate.updated ? [new Date(candidate.updated).getFullYear()] : []));
  return years.size === 1 ? [...years][0]! : null;
}
export function formatCleanupReview (
  review: CleanupReview,
  category: CleanupCategory | null = null,
  options: CleanupFormatOptions = {},
): string {
  const warning = 'Not proof a chat is safe to remove. Totals overlap; see the bottom line.';
  if (!category) {
    return formatCleanupSummary(review, warning, options);
  }
  return formatCleanupCategoryRows(review, category, warning, options);
}
export function cleanupTerminalColor (isTty: boolean | undefined, noColor: string | undefined): boolean {
  return Boolean(isTty) && noColor === undefined;
}
interface CleanupFormatOptions {
  color?: boolean;
  terminalWidth?: number;
}
function colored (value: string, color: boolean, code = DIM): string {
  return color ? `${code}${value}${UNDIM}` : value;
}
function clipped (value: string, width: number): string {
  const characters = Array.from(value);
  if (characters.length <= width)
    return value;
  return `${characters.slice(0, Math.max(0, width - 1)).join('')}…`;
}
function cleanSize (knownBytes: number, unknownBytes: number): string {
  if (unknownBytes > 0 && knownBytes === 0)
    return '?';
  if (unknownBytes > 0)
    return `${formatCleanupByteSize(knownBytes)} + ?`;
  return formatCleanupByteSize(knownBytes);
}
function formatCleanupSummary (review: CleanupReview, warning: string, options: CleanupFormatOptions = {}): string {
  const width = Math.max(90, Math.min(120, options.terminalWidth ?? 120));
  const countWidth = 5;
  const sizeWidth = 10;
  const labelWidth = 50;
  const meaningWidth = Math.max(20, width - labelWidth - countWidth - sizeWidth - 8);
  const bold = '\u001b[1m';
  const strictUncataloguedSubset = (category: CleanupCategory) => {
    if (!['one-shot-run', 'possible-orphaned-chat', 'workspace-missing'].includes(category))
      return true;
    const parentIds = new Set(review.candidates.filter((candidate) =>
      candidate.categories.includes('uncatalogued-sdk-folder')).map((candidate) => candidate.candidateId));
    return review.candidates.filter((candidate) => candidate.categories.includes(category))
      .every((candidate) => parentIds.has(candidate.candidateId));
  };
  const summaryLabel = (category: CleanupCategory) => strictUncataloguedSubset(category)
    ? CATEGORY_LABELS[category] : CATEGORY_LABELS[category].replace(/^└ /u, '');
  const tableRow = (total: CleanupCategoryTotal, stripe: number) => {
    const line = ` ${summaryLabel(total.category).padEnd(labelWidth)}  ${String(total.count).padStart(countWidth)}  ${cleanSize(total.knownBytes, total.unknownBytes).padStart(sizeWidth)}  ${clipped(CATEGORY_GROUP_MEANINGS[total.category], meaningWidth)}`;
    return stripe % 2 ? colored(line, options.color === true) : line;
  };
  const heading = (label: string) => colored(` ${label}`, options.color === true, bold);
  const columns = ` ${'NAME'.padEnd(labelWidth)}  ${'COUNT'.padStart(countWidth)}  ${'SIZE'.padStart(sizeWidth)}  WHAT IT IS`;
  const rule = ` ${'─'.repeat(labelWidth)}  ${'─'.repeat(countWidth)}  ${'─'.repeat(sizeWidth)}  ${'─'.repeat(meaningWidth)}`;
  const lines = [
    colored('Cleanup review · read only · nothing was changed', options.color === true, bold),
    warning,
    '',
  ];
  const zeros = review.categories.filter((item) => item.count === 0).map((item) => item.category);
  let stripe = 0;
  const renderGroup = (title: string, categorySet: readonly CleanupCategory[]) => {
    const present = categorySet.flatMap((category) => {
      const total = review.categories.find((item) => item.category === category);
      if (!total || total.count === 0) {
        return [];
      }
      return [total];
    });
    if (!present.length)
      return;
    lines.push(heading(title), colored(columns, options.color === true, bold), rule);
    present.forEach((total) => lines.push(tableRow(total, stripe++)));
    lines.push('');
  };
  renderGroup('FILES ON DISK (deleting frees space)', ([
    'uncatalogued-sdk-folder', 'one-shot-run', 'possible-orphaned-chat', 'workspace-missing',
    'deleted-in-client', 'duplicate-content', 'empty-sdk-folder', 'confirmed-empty',
    'ambiguous', 'superseded-placeholder',
  ] satisfies CleanupCategory[]).filter((category) => review.categories.find((item) =>
    item.category === category && review.categoryStorageGroups.get(item.category) === 'files-on-disk')));
  renderGroup('INDEX ENTRIES ONLY (no file of their own)', ([
    'new-chat-unknown', 'fix-title', 'ambiguous', 'superseded-placeholder',
  ] satisfies CleanupCategory[]).filter((category) => review.categories.find((item) =>
    item.category === category && review.categoryStorageGroups.get(item.category) === 'index-only')));
  renderGroup('REVIEW ONLY (big ≠ junk)', ['large-review-only']);
  const ZERO_LABELS: Partial<Record<CleanupCategory, string>> = {
    'duplicate-content': 'duplicates',
    ambiguous: 'ambiguous',
    'superseded-placeholder': 'superseded',
    'empty-sdk-folder': 'empty SDK folders',
    'large-review-only': 'large chats',
  };
  const zeroLabels = [...new Set(zeros)].map((category) =>
    ZERO_LABELS[category] ?? CATEGORY_LABELS[category].replace(/^└ /u, '').toLocaleLowerCase());
  lines.push(`Cleanup total: ${candidateCount(review.distinctCandidates)} · ${formatCleanupByteSize(review.knownBytes)} · ${review.unknownByteCandidates} sizes unknown`);
  if (zeroLabels.length)
    lines.push(`Nothing found: ${zeroLabels.join(', ')}. Details: --review-cleanup <code>`);
  else
    lines.push('Details: --review-cleanup <code>');
  return lines.join('\n');
}
function formatCleanupCategoryRows (review: CleanupReview, category: CleanupCategory, warning: string,
  options: CleanupFormatOptions = {}): string {
  const shown = review.candidates.filter((candidate) => candidate.categories.includes(category));
  const year = cleanupDateYear(shown);
  const total = review.categories.find((item) => item.category === category)!;
  const width = Math.max(90, Math.min(120, options.terminalWidth ?? 120));
  const widths = width >= 115 ? [6, 5, 7, 22, 20, 20, 22] : [6, 5, 7, 20, 18, 18, 16];
  const headings = ['DATE', 'AGE', 'PROMPTS', 'SIZE / BASIS', 'TITLE', 'SELECTOR', 'EVIDENCE'];
  const rowLine = (cells: readonly string[], stripe: number) => {
    const line = cells.map((cell, index) =>
      (index === 0 || index === 3 ? clipped(cell, widths[index]!)
        : index >= 1 && index <= 2 ? clipped(cell, widths[index]!).padStart(widths[index]!)
          : clipped(cell, widths[index]!).padEnd(widths[index]!))).join('   ');
    return stripe % 2 ? colored(line, options.color === true) : line;
  };
  const lines = [
    colored('Cleanup review · read only · nothing was changed', options.color === true, '\u001b[1m'),
    warning,
    colored(`Category: ${category} · ${CATEGORY_LABELS[category].replace(/^└ /u, '')}`, options.color === true, '\u001b[1m'),
    year === null ? 'Dates use YYMMDD.' : `Dates use MMDD. Year: ${year}.`,
    `${candidateCount(total.count)} · size: ${cleanSize(total.knownBytes, total.unknownBytes)} · ${total.unknownBytes} sizes unknown`,
    '',
    colored(rowLine(headings, 0), options.color === true, '\u001b[1m'),
    widths.map((item) => '─'.repeat(item)).join('   '),
  ];
  if (category === 'one-shot-run') {
    const counts = new Map<string, { label: string; confidence: CleanupProducer['confidence']; count: number }>();
    for (const candidate of shown) {
      const key = `${candidate.producer.confidence}:${candidate.producer.label}`;
      const value = counts.get(key) ?? {
        label: candidate.producer.label, confidence: candidate.producer.confidence, count: 0,
      };
      value.count += 1;
      counts.set(key, value);
    }
    if (counts.size) {
      lines.splice(5, 0,
        'Top recorded source groups (cwd + first-prompt prefix):',
        ...formatOneShotSourceGroups(groupCleanupOneShotSources(shown)),
        'Producer/client detail (secondary):',
        ...[...counts.values()].sort((left, right) => right.count - left.count || left.label.localeCompare(right.label))
          .map((item) => `  ${item.label} (${item.confidence}) · ${item.count}`),
        '');
    }
  }
  shown.forEach((candidate, index) => {
    const composition = candidate.byteComposition;
    const evidence = candidate.evidence.filter((item) =>
      item.code === category || candidate.categories.includes(item.code as CleanupCategory))
      .map((item) => item.text).join(' ');
    lines.push(rowLine([
      shortDate(candidate.updated, year),
      candidate.ageDays === null ? '?' : `${candidate.ageDays}d`,
      candidate.prompts ?? '?',
      `${candidate.bytes.value === null ? '?' : formatCleanupByteSize(candidate.bytes.value)} · ${candidate.bytes.basis}`,
      candidate.title,
      candidate.selector,
      `${evidence} Producer/client: ${candidate.producer.label} (${candidate.producer.confidence}).`,
    ].map(String), index));
    if (composition.mainBytes !== null || composition.workspaceBytes !== null)
      lines.push(colored(`  composition: main=${composition.mainBytes === null ? '?' : formatCleanupByteSize(composition.mainBytes)}, subagents=${composition.subagentBytes === null ? '?' : formatCleanupByteSize(composition.subagentBytes)}, workspace=${composition.workspaceBytes === null ? '?' : formatCleanupByteSize(composition.workspaceBytes)}`, options.color === true && index % 2 === 1));
    candidate.notes.filter((note) => note.includes('changed during') || note.includes('unknown'))
      .forEach((note) => lines.push(colored(`  note: ${note}`, options.color === true && index % 2 === 1)));
  });
  lines.push('', 'Details: --review-cleanup <code>. Category codes are listed by --help.');
  return lines.join('\n');
}
function formatOneShotSourceGroups (
  result: ReturnType<typeof groupCleanupOneShotSources>,
): string[] {
  const lines = result.groups.map((group) =>
    `  ${group.cwd ?? '<no recorded cwd>'} | "${group.firstPromptPrefix ?? '<no recorded prompt>'}" · ${group.count} · ${formatCleanupByteSize(group.bytes)}${group.unknownBytes ? ` + ${group.unknownBytes}?` : ''}`);
  if (result.omitted)
    lines.push(`  ... ${result.omitted} smaller source group${result.omitted === 1 ? '' : 's'} omitted`);
  return lines;
}
export function formatCleanupJson (review: CleanupReview): string {
  return `${JSON.stringify({
    mode: 'cleanup-review',
    generatedAt: review.generatedAt,
    summary: {
      distinctCandidates: review.distinctCandidates,
      knownBytes: review.knownBytes,
      unknownByteCandidates: review.unknownByteCandidates,
      changedDuringReview: review.changedDuringReview,
      largeReviewOnlyBytes: review.largeReviewOnlyBytes,
      largeReviewOnlyCandidates: review.largeReviewOnlyCandidates,
      largeReviewOnlyKnownBytes: review.largeReviewOnlyKnownBytes,
      largeReviewOnlyUnknownBytes: review.largeReviewOnlyUnknownBytes,
      categoryTotals: review.categories,
      reclaimableBytes: null,
    },
    candidates: review.candidates.map(({ scriptSources: _scriptSources, producer, ...candidate }) => ({
      ...candidate,
      producer,
    })),
    privacy: [
      'Bytes are measured source bytes, not reclaimable disk space.',
      'Category totals overlap. Add only distinct physical sources from the summary.',
      'Age is informational and is not a cleanup signal.',
    ],
  }, null, 2)}\n`;
}
function csvCell (value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@]/u.test(text))
    text = `'${text}`;
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
export const CLEANUP_CSV_COLUMNS = [
  'candidateId', 'categories', 'title', 'selector', 'source', 'route', 'updated', 'ageDays', 'prompts',
  'bytes', 'byteBasis', 'bytesComplete', 'mainBytes', 'subagentBytes', 'subagentScopes',
  'workspaceBytes', 'workspaceFiles', 'evidence', 'confidence', 'state', 'notes', 'changedDuringReview',
] as const;
export function formatCleanupCsv (review: CleanupReview): string {
  const rows = review.candidates.map((candidate) => ({
    ...candidate,
    categories: candidate.categories.join('|'),
    bytes: candidate.bytes.value,
    byteBasis: candidate.bytes.basis,
    bytesComplete: candidate.bytes.complete,
    mainBytes: candidate.byteComposition.mainBytes,
    subagentBytes: candidate.byteComposition.subagentBytes,
    subagentScopes: candidate.byteComposition.subagentScopes,
    workspaceBytes: candidate.byteComposition.workspaceBytes,
    workspaceFiles: candidate.byteComposition.workspaceFiles,
    evidence: candidate.evidence.map((item) => item.code).join('|'),
    notes: candidate.notes.join('|'),
  }));
  return [
    CLEANUP_CSV_COLUMNS.join(','),
    ...rows.map((row) => CLEANUP_CSV_COLUMNS.map((column) => csvCell(row[column])).join(',')),
  ].join('\r\n') + '\r\n';
}
export function formatCleanupGroupsJson (review: CleanupReview): string {
  return `${JSON.stringify({
    categories: review.categories,
    memberships: review.categories.flatMap((total) => review.candidates
      .filter((candidate) => candidate.categories.includes(total.category))
      .map((candidate) => ({ category: total.category, candidateId: candidate.candidateId }))),
  }, null, 2)}\n`;
}
export function formatCleanupGroupsCsv (review: CleanupReview): string {
  const rows = review.categories.flatMap((total) => review.candidates
    .filter((candidate) => candidate.categories.includes(total.category))
    .map((candidate) => [total.category, candidate.candidateId, candidate.bytes.value, candidate.bytes.basis]));
  return ['category,candidateId,bytes,byteBasis', ...rows.map((row) => row.map(csvCell).join(','))].join('\r\n') + '\r\n';
}
function html (value: unknown): string {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
export function formatCleanupReviewHtml (review: CleanupReview): string {
  const categories = review.categories.map((total) => {
    const rows = review.candidates.filter((candidate) => candidate.categories.includes(total.category)).map((candidate) => `
<tr><td><code>${html(candidate.candidateId)}</code></td><td>${html(candidate.updated ?? 'unknown')}</td>
<td>${html(candidate.ageDays ?? 'unknown')}</td><td>${html(candidate.prompts ?? 'unknown')}</td>
<td>${html(candidate.bytes.value ?? 'unknown')}</td><td>${html(candidate.bytes.basis)}</td>
<td>${html(candidate.title)}</td><td><code>${html(candidate.selector)}</code></td><td>${html(candidate.state ?? 'visible')}</td>
<td>${html(candidate.evidence.map((item) => item.text).join(' '))}<br>Main ${html(candidate.byteComposition.mainBytes ?? 'unknown')}; sub-agents ${html(candidate.byteComposition.subagentBytes ?? 'unknown')} across ${candidate.byteComposition.subagentScopes} scope(s); workspace ${html(candidate.byteComposition.workspaceBytes ?? 'unknown')} in ${html(candidate.byteComposition.workspaceFiles ?? 'unknown')} file(s).</td></tr>`).join('');
    return `<section><h2>${html(categoryLabel(total.category))}</h2><p>${total.count} candidate(s), ${html(total.knownBytes)} known bytes, ${total.unknownBytes} unknown-byte candidate(s).</p>
<p><strong>Category totals overlap. Use the distinct total above.</strong></p>
<table><thead><tr><th>Candidate</th><th>Updated</th><th>Age days</th><th>Prompts</th><th>Bytes</th><th>Byte basis</th><th>Title</th><th>Selector</th><th>State</th><th>Evidence</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Copilot cleanup review</title><style>body{font:16px system-ui;margin:2rem}table{border-collapse:collapse;width:100%;font-size:.85rem}th,td{border:1px solid #ccc;padding:.4rem;text-align:left;vertical-align:top}th{background:#eef3f8}.metric{font-size:1.2rem}</style></head>
<body><h1>Cleanup review</h1><p class="metric">${review.distinctCandidates} distinct cleanup candidates, ${html(review.knownBytes)} known source bytes, ${review.unknownByteCandidates} unknown-byte candidates.</p>
<p class="metric">Large review-only total: ${review.largeReviewOnlyCandidates} candidates, ${html(review.largeReviewOnlyKnownBytes)} known bytes, ${review.largeReviewOnlyUnknownBytes} unknown-byte candidates. It is excluded from the distinct cleanup total.</p>
<p><strong>Read only.</strong> A category is not evidence that a source is safe to remove. Bytes aren't reclaimable disk space. Unknown bytes aren't zero. Age is context only.</p>${categories}</body></html>`;
}
