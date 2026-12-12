import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

function lastOpenedIn (group: ConversationGroup): string | null {
  for (const row of group.occurrences) {
    if (row.lastUsedByClient)
      return producerLabel(row.lastUsedByClient);
    if (row.sdkFolder?.lastClientName)
      return producerLabel(row.sdkFolder.lastClientName);
  }
  for (const row of group.occurrences) {
    if (row.sdkFolder?.clientName)
      return producerLabel(row.sdkFolder.clientName);
  }
  return null;
}

function possibleOrphanSubgroups (candidates: readonly CleanupCandidate[]) {
  const members = candidates.filter((candidate) => candidate.categories.includes('possible-orphaned-chat'));
  const groups = [
    { label: 'worktree removed', candidates: members.filter(isWorktreeRemoved) },
    { label: 'possibly orphaned', candidates: members.filter((candidate) => !isWorktreeRemoved(candidate)) },
  ];
  return groups.map((group) => ({
    ...group,
    count: group.candidates.length,
    knownBytes: group.candidates.reduce((sum, candidate) => sum + (candidate.bytes.value ?? 0), 0),
    unknownBytes: group.candidates.filter((candidate) => candidate.bytes.value === null).length,
  }));
}
export interface CleanupCandidate {
  candidateId: string;
  categories: CleanupCategory[];
  title: string;
  selector: string;
  source: string;
  route: string;
  created: string | null;
  updated: string | null;
  ageDays: number | null;
  prompts: number | null;
  responses: number | null;
  toolCalls: number | null;
  subagents: number | null;
  filesEdited: number | null;
  models: string[];
  workspace: string | null;
  workspaceExists: boolean | null;
  workspaceStatus: string | null;
  mainFolderHint: string | null;
  location: string | null;
  lastOpenedIn: string | null;
  repository: string | null;
  hostType: string | null;
  repositoryHost: string | null;
  branch: string | null;
  gitRoot: string | null;
  headCommit: string | null;
  exportable: boolean;
  exportableReason: string | null;
  exported: boolean | null;
  running: boolean | null;
  recent: boolean | null;
  bytes: {
    value: number | null;
    basis: 'source-file' | 'source-group' | 'empty-folder-files' | 'unmeasured';
    complete: boolean;
  };
  byteComposition: {
    mainBytes: number | null;
    subagentBytes: number | null;
    subagentScopes: number | null;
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
export interface CleanupRepoTotal {
  repository: string;
  chats: number;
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
  repositories: CleanupRepoTotal[];
}
export interface CleanupExportInventory {
  sessionIds: ReadonlySet<string>;
  complete: boolean;
}

function clean (value: string): string {
  return redactText(value).text.replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim();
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
        recorded.push(`last opened in ${producerLabel(value)}`);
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
function evidenceForGroup (
  group: ConversationGroup,
  evidence: ReadonlyMap<string, ListingEvidence>,
): ListingEvidence | null {
  return group.occurrences.map((row) => evidence.get(row.occurrenceId))
    .find((item) => item?.state === 'read')
    ?? evidence.get(group.representative.occurrenceId) ?? null;
}
function workspacePath (value: string | null): string | null {
  if (!value)
    return null;
  try {
    return /^file:/iu.test(value) ? fileURLToPath(value) : value;
  } catch {
    return value;
  }
}
function workspaceExists (workspace: string | null): boolean | null {
  if (!workspace)
    return null;
  try {
    lstatSync(workspace);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? false : null;
  }
}
function sourceHasLock (sources: readonly CleanupScriptSource[]): boolean | null {
  if (!sources.length)
    return null;
  const walk = (target: string): boolean => {
    const stat = lstatSync(target);
    if (/^inuse\..*\.lock$/iu.test(path.basename(target)))
      return true;
    if (!stat.isDirectory())
      return false;
    return readdirSync(target, { withFileTypes: true }).some((entry) =>
      !entry.isSymbolicLink() && walk(path.join(target, entry.name)));
  };
  try {
    return sources.some((source) => walk(source.path));
  } catch {
    return null;
  }
}
function candidateSessionIds (group: ConversationGroup): string[] {
  const values = group.occurrences.flatMap((row) => {
    const result = [row.sessionId, row.selector ?? '', row.itemId ?? '', row.chatId ?? '', row.sdkSessionId ?? ''];
    if (row.backing.status === 'verified') {
      result.push(row.backing.source.sessionId);
      if (row.backing.source.kind === 'sdk-events')
        result.push(row.backing.source.chatIdentity);
    }
    return result;
  }).filter(Boolean);
  const ids = values.flatMap((value) => {
    const exact = clean(value).toLowerCase();
    const uuids = exact.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu) ?? [];
    return [exact, ...uuids];
  });
  return [...new Set(ids)];
}
function hasExistingExport (group: ConversationGroup, inventory: CleanupExportInventory | undefined): boolean | null {
  if (!inventory || !inventory.complete)
    return null;
  const ids = candidateSessionIds(group);
  return ids.some((id) => inventory.sessionIds.has(id));
}

export async function collectCleanupExportInventory (
  quarantineRoot = path.join(homedir(), '.copilot', 'cce-quarantine'),
): Promise<CleanupExportInventory> {
  const sessionIds = new Set<string>();
  let complete = true;
  const walk = async (directory: string, insideExports: boolean): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return;
      complete = false;
      return;
    }
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      const isExports = insideExports || entry.isDirectory() && entry.name.toLowerCase() === 'exports';
      if (entry.isDirectory()) {
        if (!entry.isSymbolicLink())
          await walk(target, isExports);
        continue;
      }
      if (!insideExports || !entry.isFile() || path.extname(entry.name).toLowerCase() !== '.md')
        continue;
      try {
        const text = await fs.readFile(target, 'utf8');
        for (const match of text.matchAll(/^- \*\*Session ID:\*\* `([^`]+)`/gmu))
          sessionIds.add(match[1]!.trim().toLowerCase());
      } catch {
        complete = false;
      }
    }
  };
  await walk(quarantineRoot, false);
  return { sessionIds, complete };
}
function chatCandidate (
  group: ConversationGroup,
  selection: ListingSelection,
  normal: ReturnType<typeof listingConversationOutputs>[number],
  evidence: ReadonlyMap<string, ListingEvidence>,
  now: number,
  exportInventory?: CleanupExportInventory,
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
  const data = evidenceForGroup(group, evidence);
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
  const scriptTargets = scriptSources(group);
  const workspace = workspacePath(normal.workspace === null ? null : clean(normal.workspace));
  const availability = selection.exportability.get(group.key) ?? {
    exportable: normal.exportable,
    reason: normal.unavailableReason ?? 'A unique, verified export selector is available.',
  };
  const created = selection.createdDates.get(group.key)?.timestamp ?? null;
  return {
    candidateId: candidateId(group.key),
    categories: [...categories],
    title: clean(normal.title),
    selector: clean(normal.selector),
    source: listingSourceLabel(group.representative),
    route: group.representative.route ?? 'unknown',
    created: iso(created),
    updated: iso(updated),
    ageDays: updated === null ? null : Math.max(0, Math.floor((now - updated) / 86_400_000)),
    prompts: group.promptCount,
    responses: data?.responseCount ?? null,
    toolCalls: data?.toolCallCount ?? null,
    subagents: composition?.subagentScopes ?? null,
    filesEdited: data?.filesEditedCount ?? null,
    models: data?.models.map(clean) ?? [],
    workspace,
    workspaceExists: workspaceExists(workspace),
    workspaceStatus: normal.workspaceStatus,
    mainFolderHint: normal.mainFolderHint,
    location: normal.location,
    lastOpenedIn: lastOpenedIn(group),
    repository: normal.repository,
    hostType: normal.hostType,
    repositoryHost: normal.repositoryHost,
    branch: normal.branch,
    gitRoot: normal.gitRoot,
    headCommit: normal.headCommit,
    exportable: availability.exportable,
    exportableReason: availability.exportable ? null : availability.reason,
    exported: hasExistingExport(group, exportInventory),
    running: sourceHasLock(scriptTargets),
    recent: updated === null ? null : now - updated <= 7 * 86_400_000 && now >= updated,
    bytes: {
      value: measurement.bytes,
      basis: measurement.bytes === null ? 'unmeasured' : measurement.values.size === 1 ? 'source-file' : 'source-group',
      complete: measurement.complete,
    },
    byteComposition: {
      mainBytes: composition?.mainBytes ?? null,
      subagentBytes: composition?.subagentBytes ?? null,
      subagentScopes: composition?.subagentScopes ?? null,
      workspaceBytes: folder?.sdkFolderBytes ?? null,
      workspaceFiles: folder?.sdkFolderFileCount ?? null,
    },
    evidence: categoryEvidence,
    confidence: categoryEvidence.some((item) => item.confidence === 'inferred') ? 'inferred' : 'recorded',
    state: group.visibility.status === 'hidden' ? group.visibility.reason : null,
    notes,
    changedDuringReview: measurement.changed,
    scriptSources: scriptTargets,
    producer: oneShotProducer(group),
    oneShotSource: oneShotSource(group),
  };
}
function emptyFolderCandidate (
  folder: SdkNoEventFolder,
  now: number,
  exportInventory?: CleanupExportInventory,
): CleanupCandidate {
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
    created: null,
    updated: iso(folder.updatedTimestamp),
    ageDays: Math.max(0, Math.floor((now - folder.updatedTimestamp) / 86_400_000)),
    prompts: null,
    responses: null,
    toolCalls: null,
    subagents: null,
    filesEdited: null,
    models: [],
    workspace: null,
    workspaceExists: null,
    workspaceStatus: null,
    mainFolderHint: null,
    location: null,
    lastOpenedIn: null,
    repository: null,
    hostType: null,
    repositoryHost: null,
    branch: null,
    gitRoot: null,
    headCommit: null,
    exportable: false,
    exportableReason: 'No events.jsonl is present.',
    exported: exportInventory?.complete
      ? exportInventory.sessionIds.has(folder.sessionId.toLowerCase()) : null,
    running: sourceHasLock([{ path: folder.path, root: path.dirname(folder.path), kind: 'sdk-folder' }]),
    recent: now >= folder.updatedTimestamp && now - folder.updatedTimestamp <= 7 * 86_400_000,
    bytes: {
      value: folder.bytes,
      basis: folder.bytes === null ? 'unmeasured' : 'empty-folder-files',
      complete: folder.bytes !== null,
    },
    byteComposition: {
      mainBytes: null,
      subagentBytes: null,
      subagentScopes: null,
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
  exportInventory?: CleanupExportInventory,
): CleanupReview {
  const normalRows = listingConversationOutputs(selection, { ...options, fullIds: true });
  const chatCandidates = selection.selectedGroups.flatMap((group, index) => {
    const candidate = chatCandidate(group, selection, normalRows[index]!, evidence, now, exportInventory);
    return candidate ? [{ candidate, group }] : [];
  });
  const folderCandidates = noEventFolders.map((folder) => ({
    candidate: emptyFolderCandidate(folder, now, exportInventory),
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
  const repositoryGroups = new Map<string, CleanupRepoTotal>();
  for (const { candidate } of cleanupRows) {
    if (!candidate.repository)
      continue;
    const key = candidate.repository.toLowerCase();
    const total = repositoryGroups.get(key) ?? {
      repository: candidate.repository, chats: 0, knownBytes: 0, unknownBytes: 0,
    };
    total.chats += 1;
    if (candidate.bytes.value === null)
      total.unknownBytes += 1;
    else
      total.knownBytes += candidate.bytes.value;
    repositoryGroups.set(key, total);
  }
  const repositories = [...repositoryGroups.values()].sort((left, right) =>
    right.chats - left.chats || right.knownBytes - left.knownBytes
      || left.repository.localeCompare(right.repository)).slice(0, 5);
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
    repositories,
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
  'possible-orphaned-chat': 'Uncatalogued chats: worktree removed or possibly orphaned',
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
    return '?';
  const date = new Date(isoValue);
  const two = (value: number) => String(value).padStart(2, '0');
  const year = date.getFullYear() % 100;
  const monthDay = `${two(date.getMonth() + 1)}${two(date.getDate())}`;
  return compactYear !== null && date.getFullYear() === compactYear ? monthDay : `${two(year)}${monthDay}`;
}
function shortLocalDateTime (isoValue: string | null): string {
  if (!isoValue)
    return '?';
  const date = new Date(isoValue);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(date.getFullYear() % 100)}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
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
  layout?: 'auto' | 'cards' | 'table';
  unicode?: boolean;
}
function colored (value: string, color: boolean, code = DIM): string {
  return color ? `${code}${value}${UNDIM}` : value;
}
function styled (value: string, color: boolean, code: string): string {
  return color ? `${code}${value}\u001b[0m` : value;
}
function clipped (value: string, width: number): string {
  const text = singleLine(value);
  const characters = Array.from(text);
  if (characters.length <= width)
    return text;
  return `${characters.slice(0, Math.max(0, width - 1)).join('')}…`;
}
function singleLine (value: unknown): string {
  return value === null || value === undefined ? '?' : String(value)
    .replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim();
}
const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]/gu;
const visibleText = (value: string) => value.replace(ANSI_PATTERN, '');
const visibleLength = (value: string) => Array.from(visibleText(value)).length;
const padVisibleEnd = (value: string, width: number) =>
  `${value}${' '.repeat(Math.max(0, width - visibleLength(value)))}`;
function fact (value: unknown): string {
  return value === null || value === undefined ? '?' : String(value);
}
function counted (value: number | null, singular: string, plural = `${singular}s`): string {
  return value === null ? `? ${plural}` : `${value} ${value === 1 ? singular : plural}`;
}
function yesNoUnknown (value: boolean | null): string {
  return value === null ? '?' : value ? 'yes' : 'no';
}
function wrapDetail (label: string, value: string, width: number): string[] {
  const prefix = `  ${label}: `;
  const words = singleLine(value).split(' ');
  const lines: string[] = [];
  let line = prefix;
  let length = prefix.length;
  for (const word of words) {
    const chunks = Array.from(word);
    if (chunks.length > Math.max(20, width - prefix.length)) {
      if (length > prefix.length)
        lines.push(line.trimEnd());
      line = ' '.repeat(prefix.length);
      while (chunks.length > width - prefix.length) {
        lines.push(line + chunks.splice(0, width - prefix.length).join(''));
        line = ' '.repeat(prefix.length);
      }
      line += chunks.join('');
      length = line.length;
      continue;
    }
    if (length > prefix.length && length + 1 + Array.from(word).length > width) {
      lines.push(line.trimEnd());
      line = ' '.repeat(prefix.length) + word;
      length = line.length;
      continue;
    }
    line += `${length > prefix.length ? ' ' : ''}${word}`;
    length = line.length;
  }
  lines.push(line.trimEnd());
  return lines;
}
function wrappedLines (value: string, width: number): string[] {
  const normalized = singleLine(value);
  if (!normalized)
    return [''];
  const words = normalized.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    let chunks = Array.from(word);
    if (!current && chunks.length > width) {
      while (chunks.length > width)
        lines.push(chunks.splice(0, width).join(''));
    }
    const rest = chunks.join('');
    if (!rest)
      continue;
    if (current && Array.from(`${current} ${rest}`).length > width) {
      lines.push(current);
      current = rest;
    } else {
      current = current ? `${current} ${rest}` : rest;
    }
  }
  if (current || !lines.length)
    lines.push(current);
  return lines;
}
const CARD_INDENT = '  ';
const CARD_LABEL_WIDTH = 8;
const CARD_VALUE_COLUMN = CARD_INDENT.length + CARD_LABEL_WIDTH + 1;
function wrappedValue (label: string, value: string, width: number, color: boolean, dim = false): string[] {
  const prefix = `${CARD_INDENT}${label.padEnd(CARD_LABEL_WIDTH)} `;
  const available = Math.max(20, width - prefix.length);
  const lines = wrappedLines(visibleText(value), available);
  return lines.map((line, index) => {
    const shownLabel = index === 0 ? styled(prefix, color, DIM) : ' '.repeat(prefix.length);
    const shownValue = dim ? styled(line, color, DIM) : styleDotSegments(line, color);
    return `${shownLabel}${shownValue}`;
  });
}
const DOT_LABELS = [
  'last opened in', 'last', 'created', 'main', 'sub-agents', 'workspace', 'branch', 'repo',
] as const;
function styleDotSegments (value: string, color: boolean): string {
  if (!color || !value.includes(' · '))
    return value;
  return value.split(' · ').map((segment, index) => {
    const match = DOT_LABELS.map((label) => [label, segment.startsWith(`${label} `)] as const)
      .find((item) => item[1]);
    let shown: string;
    if (match) {
      const label = match[0];
      shown = `${styled(label, color, DIM)}${segment.slice(label.length)}`;
    } else if (segment.startsWith('exported')) {
      shown = styled(segment, color, '\u001b[32m');
    } else {
      shown = index % 2 === 1 ? styled(segment, color, DIM) : segment;
    }
    return shown;
  }).join(styled(' · ', color, DIM));
}
function styleCallout (value: string, color: boolean): string {
  if (!color)
    return value;
  return value.split(' · ').map((segment) => styled(segment, color, '\u001b[36m'))
    .join(styled(' · ', color, DIM));
}
function categoryReason (candidate: CleanupCandidate, category: CleanupCategory): string {
  const producer = candidate.producer.label
    .split('; ')
    .filter((part) => part.startsWith('producer '))
    .join('; ') || 'producer unknown';
  if ((category === 'possible-orphaned-chat' || category === 'workspace-missing')
    && isWorktreeRemoved(candidate) && candidate.exportable) {
    return 'Its worktree folder was deleted; the chat log is intact and exportable. '
      + `${producer} (${candidate.producer.confidence}).`;
  }
  const evidence = candidate.evidence.filter((item) =>
    item.code === category || candidate.categories.includes(item.code as CleanupCategory))
    .map((item) => item.text).join(' ');
  return `${evidence || '?'} ${producer} (${candidate.producer.confidence}).`;
}

export function isWorktreeRemoved (candidate: CleanupCandidate): boolean {
  return candidate.workspaceExists === false
    && (candidate.workspaceStatus === 'gone · worktree' || candidate.repository !== null);
}
function workspaceMark (exists: boolean | null, unicode: boolean): string {
  if (exists === null)
    return '?';
  return unicode ? exists ? '✓' : '✗' : exists ? 'ok' : 'gone';
}
function titleLines (value: string, width: number): string[] {
  const lines = wrappedLines(value, Math.max(10, width));
  if (lines.length <= 3)
    return lines;
  const third = Array.from(lines[2]!);
  while (third.length && Array.from(`${third.join('')} …`).length > width)
    third.pop();
  return [lines[0]!, lines[1]!, `${third.join('')}…`];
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
    const meaning = total.category === 'possible-orphaned-chat'
      ? CATEGORY_GROUP_MEANINGS[total.category]
      : clipped(CATEGORY_GROUP_MEANINGS[total.category], meaningWidth);
    const line = ` ${summaryLabel(total.category).padEnd(labelWidth)}  ${String(total.count).padStart(countWidth)}  ${cleanSize(total.knownBytes, total.unknownBytes).padStart(sizeWidth)}  ${meaning}`;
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
    present.forEach((total) => {
      lines.push(tableRow(total, stripe++));
      if (total.category === 'possible-orphaned-chat') {
        for (const group of possibleOrphanSubgroups(review.candidates)) {
          lines.push(colored(
            `   └ ${group.label.padEnd(labelWidth - 5)}  ${String(group.count).padStart(countWidth)}  ${cleanSize(group.knownBytes, group.unknownBytes).padStart(sizeWidth)}`,
            options.color === true,
          ));
        }
      }
    });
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
  if (review.repositories.length) {
    lines.push(heading('BY REPO (top 5)'),
      ` ${'REPOSITORY'.padEnd(54)}  ${'CHATS'.padStart(5)}  KNOWN SIZE`);
    for (const repository of review.repositories)
      lines.push(` ${clipped(repository.repository, 54).padEnd(54)}  ${String(repository.chats).padStart(5)}  ${cleanSize(repository.knownBytes, repository.unknownBytes)}`);
    lines.push('');
  }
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
  const width = Math.max(100, Math.min(140, options.terminalWidth ?? 140));
  const color = options.color === true;
  const unicode = options.unicode === true;
  const layout = options.layout === undefined || options.layout === 'auto'
    ? shown.length <= 10 ? 'cards' : 'table'
    : options.layout;
  const lines = [
    colored('Cleanup review · read only · nothing was changed', color, '\u001b[1m'),
    warning,
    colored(`Category: ${category} · ${CATEGORY_LABELS[category].replace(/^└ /u, '')}`, color, '\u001b[1m'),
    year === null ? 'Dates use YYMMDD.' : `Dates use MMDD. Year: ${year}.`,
    `${candidateCount(total.count)} · size: ${cleanSize(total.knownBytes, total.unknownBytes)} · ${total.unknownBytes} sizes unknown`,
    '',
  ];
  let oneShotEvidence: string[] = [];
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
      oneShotEvidence = [
        'Recorded source groups and client evidence',
        'Top recorded source groups (cwd + first-prompt prefix):',
        ...formatOneShotSourceGroups(groupCleanupOneShotSources(shown)),
        'Last-opened client and producer detail:',
        ...[...counts.values()].sort((left, right) => right.count - left.count || left.label.localeCompare(right.label))
          .map((item) => `  ${item.label} (${item.confidence}) · ${item.count}`),
      ];
    }
  }
  const groups = category === 'possible-orphaned-chat'
    ? possibleOrphanSubgroups(shown).filter((group) => group.candidates.length)
    : [{ label: '', candidates: shown }];
  const originalNumbers = new Map(shown.map((candidate, index) => [candidate, index + 1]));
  for (const group of groups) {
    if (group.label)
      lines.push(colored(group.label.toLocaleUpperCase(), color, '\u001b[1m'), '');
    lines.push(...(layout === 'cards'
      ? formatCleanupCards(group.candidates, category, width, color, unicode, originalNumbers)
      : formatCleanupTable(group.candidates, width, color, unicode, year, originalNumbers)));
    if (group !== groups.at(-1))
      lines.push('');
  }
  if (oneShotEvidence.length)
    lines.push('', ...oneShotEvidence);
  if (shown.length) {
    const scriptIndex = shown.findIndex((candidate) => candidate.recent !== true && candidate.running !== true);
    const first = shown[scriptIndex >= 0 ? scriptIndex : 0]!;
    lines.push('', 'Next step');
    if (first.prompts !== null && first.prompts > 0
      && !first.categories.includes('empty-sdk-folder') && !first.categories.includes('confirmed-empty'))
      lines.push(`  Export one: node src\\cli.ts ${first.selector} temp-tool-output\\chat-export.md`);
    if (scriptIndex < 0) {
      lines.push('  All rows are recent or running; review before writing a script.');
    } else {
      lines.push(
        `  Write one-row script: node src\\cli.ts --review-cleanup ${category} --write-cleanup-script temp-tool-output\\cleanup.ps1 --only ${scriptIndex + 1}`,
        '  Dry run: powershell -File temp-tool-output\\cleanup.ps1',
      );
    }
  }
  lines.push('', layout === 'table'
    ? 'Full reasons and titles: add --details (card view) or open the HTML report.'
    : 'Unknown values show ?. Category codes are listed by --help.');
  return lines.join('\n');
}
function formatCleanupCards (
  shown: readonly CleanupCandidate[],
  category: CleanupCategory,
  width: number,
  color: boolean,
  unicode: boolean,
  originalNumbers = new Map(shown.map((candidate, index) => [candidate, index + 1])),
): string[] {
  const lines: string[] = [];
  shown.forEach((candidate, index) => {
    const number = `${String(originalNumbers.get(candidate) ?? index + 1)} `;
    const worktreeRemoved = category === 'possible-orphaned-chat' && isWorktreeRemoved(candidate);
    const worktreeCallout = worktreeRemoved
      ? `NOT orphaned · worktree removed · repo ${candidate.repository ?? '?'} · branch ${candidate.branch ?? '?'}`
      : null;
    if (worktreeCallout)
      lines.push(`${styled(number, color, '\u001b[1m')}${styleCallout(worktreeCallout, color)}`);
    const markerWidth = '● RECENT  '.length;
    const marker = candidate.recent ? '● RECENT  ' : ' '.repeat(markerWidth);
    const firstTitlePrefix = worktreeCallout
      ? `${' '.repeat(CARD_VALUE_COLUMN)}${candidate.recent ? marker : ''}`
      : `${padVisibleEnd(styled(number, color, '\u001b[1m'), CARD_VALUE_COLUMN)}${candidate.recent ? marker : ''}`;
    const titleWidth = Math.max(20, width - CARD_VALUE_COLUMN - (candidate.recent ? markerWidth : 0));
    const title = titleLines(candidate.title, titleWidth);
    title.forEach((line, lineIndex) => {
      const prefix = lineIndex === 0 ? firstTitlePrefix
        : ' '.repeat(CARD_VALUE_COLUMN);
      const markerPrefix = lineIndex === 0 && candidate.recent
        ? styled(marker, color, '\u001b[33m') : '';
      const titlePrefix = lineIndex === 0 && candidate.recent
        ? prefix.slice(0, -markerWidth) : prefix;
      lines.push(`${titlePrefix}${markerPrefix}${styled(line, color, '\u001b[1m')}`);
    });
    const composition = candidate.byteComposition;
    lines.push(...wrappedValue('when',
      `last ${shortDate(candidate.updated, null)} (${candidate.ageDays === null ? '?' : `${candidate.ageDays}d`}) · created ${shortLocalDateTime(candidate.created)}`,
      width, color));
    lines.push(...wrappedValue('size',
      `${candidate.bytes.value === null ? '?' : formatCleanupByteSize(candidate.bytes.value)} (${candidate.bytes.basis}) · main ${composition.mainBytes === null ? '?' : formatCleanupByteSize(composition.mainBytes)} · sub-agents ${composition.subagentBytes === null ? '?' : formatCleanupByteSize(composition.subagentBytes)} · workspace ${composition.workspaceBytes === null ? '?' : formatCleanupByteSize(composition.workspaceBytes)}`,
      width, color));
    lines.push(...wrappedValue('work',
      `${counted(candidate.prompts, 'prompt')} · ${counted(candidate.responses, 'reply', 'replies')} · ${counted(candidate.toolCalls, 'tool')} · ${counted(candidate.subagents, 'sub-agent')} · ${counted(candidate.filesEdited, 'file edited', 'files edited')} · ${candidate.models.join(', ') || '?'}`,
      width, color));
    const repository = candidate.repository ?? null;
    const branch = candidate.branch ?? null;
    const host = candidate.repositoryHost ?? candidate.hostType ?? null;
    if (repository || branch || host)
      lines.push(...wrappedValue('repo',
        `${repository ?? '?'} · branch ${branch ?? '?'} · ${host ?? '?'}`,
        width, color));
    const mark = workspaceMark(candidate.workspaceExists, unicode);
    const displayedMark = mark === 'ok' ? '✓' : mark === 'gone' ? '✗' : mark;
    const workspace = candidate.workspace ?? '?';
    const folderState = candidate.workspaceStatus === 'gone · worktree' ? 'worktree deleted'
      : candidate.workspaceStatus === 'gone' ? 'folder gone'
        : candidate.workspaceStatus === 'exists' ? 'exists'
          : '?';
    const workspaceText = `${displayedMark} ${workspace} (${folderState})`;
    const workspaceLines = wrappedValue('folder', workspaceText, width, color);
    if (color && candidate.workspaceExists !== null) {
      const markColor = worktreeRemoved ? '\u001b[36m'
        : candidate.workspaceExists ? '\u001b[32m' : '\u001b[31m';
      workspaceLines[0] = workspaceLines[0]!.replace(displayedMark, styled(displayedMark, true,
        markColor));
    }
    lines.push(...workspaceLines);
    if (candidate.mainFolderHint)
      lines.push(...wrappedValue('main', candidate.mainFolderHint, width, color));
    const exported = candidate.exported === true ? 'exported'
      : candidate.exported === null ? 'exported ?' : 'not exported';
    const running = candidate.running === true ? 'running' : candidate.running === null ? 'running ?' : 'not running';
    const recent = candidate.recent === true ? 'recent' : candidate.recent === null ? 'recent ?' : 'not recent';
    lines.push(...wrappedValue('state',
      `${exported} · ${running} · ${recent} · last opened in ${candidate.lastOpenedIn ?? '?'}`,
      width, color, false));
    lines.push(...wrappedValue('export',
      candidate.exportable ? 'yes' : `no (${candidate.exportableReason ?? '?'})`,
      width, color));
    lines.push(...wrappedValue('why', categoryReason(candidate, category), width, color, true));
    lines.push(...wrappedValue('selector', candidate.selector, width, color, true));
    if (candidate.notes.length)
      lines.push(...wrappedValue('note', candidate.notes.join(' '), width, color));
    if (index + 1 < shown.length)
      lines.push('');
  });
  return lines;
}
function formatCleanupTable (
  shown: readonly CleanupCandidate[],
  width: number,
  color: boolean,
  unicode: boolean,
  year: number | null,
  originalNumbers = new Map(shown.map((candidate, index) => [candidate, index + 1])),
): string[] {
  const plainRows = shown.map((candidate, index) => [
    String(originalNumbers.get(candidate) ?? index + 1),
    shortDate(candidate.updated, year),
    candidate.ageDays === null ? '?' : `${candidate.ageDays}d`,
    [candidate.prompts, candidate.responses, candidate.toolCalls, candidate.subagents].map(fact).join('/'),
    candidate.bytes.value === null ? '?' : formatCleanupByteSize(candidate.bytes.value),
    `${workspaceMark(candidate.workspaceExists, unicode)} ${candidate.workspace ? path.basename(candidate.workspace) : '?'}`,
    singleLine(candidate.title),
    [
      candidate.recent === true ? 'RECENT' : '',
      candidate.exported === true ? 'EXPORTED' : '',
      candidate.running === true ? 'RUNNING' : '',
    ].filter(Boolean).join(' ') || '-',
  ]);
  const headings = ['#', 'LAST', 'AGE', 'P/R/T/S', 'SIZE', 'WS', 'TITLE', 'FLAGS'];
  const widths = headings.map((heading, column) => Math.max(Array.from(heading).length,
    ...plainRows.map((row) => Array.from(row[column]!).length)));
  const fixed = widths.reduce((sum, value, index) => sum + (index === 6 ? 0 : value), 0) + 2 * (headings.length - 1);
  widths[6] = Math.max(16, Math.min(widths[6]!, width - fixed));
  const main = (cells: readonly string[]) => cells.map((cell, index) => {
    const clippedCell = index === 6 ? clipped(cell, widths[index]!) : cell;
    const padding = ' '.repeat(Math.max(0, widths[index]! - visibleLength(clippedCell)));
    return index <= 2 ? `${padding}${clippedCell}` : `${clippedCell}${padding}`;
  }).join('  ');
  const lines = [
    styled(main(headings), color, '\u001b[1m'),
    headings.map((_, index) => '─'.repeat(widths[index]!)).join('  '),
  ];
  shown.forEach((candidate, index) => {
    const row = plainRows[index]!;
    const cells = [...row];
    const mark = workspaceMark(candidate.workspaceExists, unicode);
    if (color && candidate.workspaceExists !== null)
      cells[5] = padVisibleEnd(
        `${styled(mark, true, candidate.workspaceExists ? '\u001b[32m' : '\u001b[31m')} ${candidate.workspace ? path.basename(candidate.workspace) : '?'}`,
        widths[5]!,
      );
    if (color && candidate.recent)
      cells[7] = styled(cells[7]!, true, '\u001b[33m');
    lines.push(main(cells));
    const details = [
      candidate.byteComposition.mainBytes === null ? '' : `main ${formatCleanupByteSize(candidate.byteComposition.mainBytes)}`,
      candidate.byteComposition.subagentBytes === null ? '' : `sub ${formatCleanupByteSize(candidate.byteComposition.subagentBytes)}`,
      candidate.byteComposition.workspaceBytes === null ? '' : `workspace ${formatCleanupByteSize(candidate.byteComposition.workspaceBytes)}`,
      candidate.created === null ? '' : `created ${shortLocalDateTime(candidate.created)}`,
      candidate.filesEdited === null ? '' : counted(candidate.filesEdited, 'file edited', 'files edited'),
      candidate.models.length ? candidate.models.join(', ') : '',
      `repo ${candidate.repository ?? '?'}@${candidate.branch ?? '?'}`,
      isWorktreeRemoved(candidate)
        ? `folder worktree deleted · ${candidate.workspace ?? '?'}`
        : `folder ${candidate.workspace ?? '?'} (${candidate.workspaceStatus ?? '?'})`,
      candidate.mainFolderHint ? `main ${candidate.mainFolderHint}` : '',
      candidate.exportable ? 'export yes' : `export no (${candidate.exportableReason ?? '?'})`,
      candidate.exported === true ? 'exported' : candidate.exported === false ? 'not exported' : '',
      candidate.running === true ? 'running' : candidate.running === false ? 'not running' : '',
    ].filter(Boolean);
    const detail = [...details, `selector ${candidate.selector}`].join(' · ');
    lines.push(styled(`    ${detail}`, color, DIM));
  });
  return lines;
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
      repositories: review.repositories,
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
      'Age counts from last activity and is not a cleanup signal.',
      'Exported means a Markdown file below %USERPROFILE%\\.copilot\\cce-quarantine\\...\\exports\\ records the same Session ID.',
      'Running means a matching source contains an inuse.*.lock file.',
      'Unknown values are null in JSON.',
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
  'candidateId', 'categories', 'title', 'selector', 'source', 'route', 'created', 'updated', 'ageDays',
  'prompts', 'responses', 'toolCalls', 'subagents', 'filesEdited', 'models',
  'workspace', 'workspaceExists', 'workspaceStatus', 'mainFolderHint', 'location', 'lastOpenedIn', 'repository', 'hostType', 'repositoryHost',
  'branch', 'gitRoot', 'headCommit', 'exportable', 'exportableReason', 'exported', 'running', 'recent',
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
    const members = review.candidates.filter((candidate) => candidate.categories.includes(total.category));
    const scriptIndex = members.findIndex((candidate) => candidate.recent !== true && candidate.running !== true);
    const nextStep = scriptIndex < 0
      ? '<strong>All rows are recent or running. Review before writing a script.</strong>'
      : `export one with <code>node src\\cli.ts &lt;selector&gt; temp-tool-output\\chat-export.md</code>, then write a script with <code>--only ${scriptIndex + 1}</code> and run that script without <code>-Apply</code>.`;
    const rows = members.map((candidate) => `
<tr><td><code>${html(candidate.candidateId)}</code></td><td>${html(candidate.created ?? '?')}</td>
<td>${html(candidate.updated ?? '?')}</td><td>${html(candidate.ageDays ?? '?')}</td>
<td>${html(candidate.prompts ?? '?')}</td><td>${html(candidate.responses ?? '?')}</td>
<td>${html(candidate.toolCalls ?? '?')}</td><td>${html(candidate.subagents ?? '?')}</td>
<td>${html(candidate.filesEdited ?? '?')}</td><td>${html(candidate.models.join(', ') || '?')}</td>
<td>${html(candidate.bytes.value ?? '?')}</td><td>${html(candidate.bytes.basis)}</td>
<td>${total.category === 'possible-orphaned-chat'
      ? html(isWorktreeRemoved(candidate) ? 'worktree removed' : 'possibly orphaned') : ''}</td>
<td>${html(candidate.title)}</td><td><code>${html(candidate.selector)}</code></td>
<td>${html(candidate.workspace ?? '?')}<br>Status: ${html(candidate.workspaceStatus ?? '?')}<br>Main folder: ${html(candidate.mainFolderHint ?? '?')}<br>Location: ${html(candidate.location ?? '?')}<br>Repository: ${html(candidate.repository ?? '?')}<br>Host: ${html(candidate.repositoryHost ?? candidate.hostType ?? '?')}<br>Branch: ${html(candidate.branch ?? '?')}<br>Git root: ${html(candidate.gitRoot ?? '?')}<br>Head commit: ${html(candidate.headCommit ?? '?')}</td>
<td>Exportable: ${html(yesNoUnknown(candidate.exportable))}${candidate.exportableReason ? `<br>${html(candidate.exportableReason)}` : ''}<br>Previously exported: ${html(yesNoUnknown(candidate.exported))}<br>Running: ${html(yesNoUnknown(candidate.running))}<br>Recent: ${html(yesNoUnknown(candidate.recent))}</td>
<td>${html(candidate.state ?? 'visible')}</td><td>${html(candidate.evidence
      .filter((item) => item.code === total.category).map((item) => item.text).join(' ') || '?')}
<br>Last-opened client / producer: ${html(candidate.producer.label)} (${html(candidate.producer.confidence)}).
<br>Main ${html(candidate.byteComposition.mainBytes ?? '?')}; sub-agents ${html(candidate.byteComposition.subagentBytes ?? '?')} across ${html(candidate.byteComposition.subagentScopes ?? '?')} scope(s); workspace storage ${html(candidate.byteComposition.workspaceBytes ?? '?')} in ${html(candidate.byteComposition.workspaceFiles ?? '?')} file(s).</td></tr>`).join('');
    return `<section><h2>${html(categoryLabel(total.category))}</h2><p>${total.count} candidate(s), ${html(total.knownBytes)} known bytes, ${total.unknownBytes} unknown-byte candidate(s).</p>
<p><strong>Category totals overlap. Use the distinct total above.</strong></p>
<table><thead><tr><th>Candidate</th><th>Created</th><th>Last activity</th><th>Age days</th><th>Prompts</th><th>Responses</th><th>Tool calls</th><th>Sub-agents</th><th>Files edited</th><th>Model</th><th>Bytes</th><th>Byte basis</th><th>Subgroup</th><th>Title</th><th>Selector</th><th>Workspace</th><th>Status</th><th>State</th><th>Reason and evidence</th></tr></thead><tbody>${rows}</tbody></table>
<p><strong>Next step:</strong> ${nextStep}</p></section>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Copilot cleanup review</title><style>body{font:16px system-ui;margin:2rem}table{border-collapse:collapse;width:100%;font-size:.85rem}th,td{border:1px solid #ccc;padding:.4rem;text-align:left;vertical-align:top}th{background:#eef3f8}.metric{font-size:1.2rem}</style></head>
<body><h1>Cleanup review</h1><p class="metric">${review.distinctCandidates} distinct cleanup candidates, ${html(review.knownBytes)} known source bytes, ${review.unknownByteCandidates} unknown-byte candidates.</p>
<p class="metric">Large review-only total: ${review.largeReviewOnlyCandidates} candidates, ${html(review.largeReviewOnlyKnownBytes)} known bytes, ${review.largeReviewOnlyUnknownBytes} unknown-byte candidates. It is excluded from the distinct cleanup total.</p>
${review.repositories.length ? `<h2>By repo (top 5)</h2><table><thead><tr><th>Repository</th><th>Chats</th><th>Known size</th></tr></thead><tbody>${review.repositories.map((repo) => `<tr><td>${html(repo.repository)}</td><td>${repo.chats}</td><td>${html(cleanSize(repo.knownBytes, repo.unknownBytes))}</td></tr>`).join('')}</tbody></table>` : ''}
<p><strong>Read only.</strong> A category is not evidence that a source is safe to remove. Bytes aren't reclaimable disk space. Unknown bytes aren't zero. Age counts from last activity and is context only.</p>
<p><strong>Already exported</strong> means a Markdown export under <code>%USERPROFILE%\\.copilot\\cce-quarantine\\...\\exports\\</code> records the same Session ID. <strong>Running</strong> means a matching source contains <code>inuse.*.lock</code>. Unknown values show <code>?</code>.</p>${categories}</body></html>`;
}
