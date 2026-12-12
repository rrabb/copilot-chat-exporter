import type { ListingEvidence } from './listing-evidence-types.ts';
import type { ConversationGroup, SessionListingOptions } from './listing-model.ts';
import { groupOccurrences, sessionType, shortIds } from './listing-model.ts';
import { listingMetadataMap, type ListingMetadataMap } from './listing-metadata.ts';
import { listingSourceLabel } from './listing-source-metadata.ts';
import type { SessionOccurrence } from './sources.ts';
import { sessionSourceMetadata } from './session-source-metadata.ts';
import { formatListingByteSize, parseListingByteSize } from './listing-size.ts';

export const LISTING_CLIENT_FILTERS = [
  'vscode', 'vscode-local', 'vscode-agent-host', 'copilot-cli', 'copilot-app', 'external', 'unknown',
] as const;
export const LISTING_KIND_FILTERS = ['chat', 'agent-session', 'project', 'cli-session', 'sub-agent'] as const;

export interface ListingSelectionDate {
  timestamp: number | null;
  basis: string | null;
}
export interface ListingConversationSize {
  bytes: number | null;
  complete: boolean;
  backings: number;
  measuredBackings: number;
  mainBytes: number | null;
  subagentBytes: number | null;
  subagentScopes: number;
}
export interface ListingSelection {
  groups: ConversationGroup[];
  selectedGroups: ConversationGroup[];
  occurrences: SessionOccurrence[];
  ids: Map<string, string>;
  dates: Map<string, ListingSelectionDate>;
  updatedDates: Map<string, ListingSelectionDate>;
  createdDates: Map<string, ListingSelectionDate>;
  sizes: Map<string, ListingConversationSize>;
  turns: Map<string, number | null>;
  workspaces: Map<string, string | null>;
  metadata: ListingMetadataMap;
  exportability: Map<string, { exportable: boolean; reason: string }>;
  inventoryOccurrences: number;
  inventoryConversations: number;
  eligibleConversations: number;
  childConversations: number;
  matchingConversations: number;
  selectedConversations: number;
  limit: number | null;
  dateField: 'updated' | 'created';
  sort: 'updated' | 'created' | 'size' | 'turns';
  archiveUnknownExcluded: number;
  selectedSizeBytes: number;
  selectedUnknownSizes: number;
  selectedIncompleteSizes: number;
}

const emptyEvidence: ReadonlyMap<string, ListingEvidence> = new Map();
const lowerValues = (values: readonly string[] | undefined) => new Set((values ?? []).map((value) => value.toLowerCase()));

export function parseCalendarDay (value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match)
    return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const timestamp = new Date(year, month - 1, day).getTime();
  const date = new Date(timestamp);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? timestamp : null;
}

export function parsePastDuration (value: string): number | null {
  const match = /^([1-9]\d*)([hdw])$/iu.exec(value);
  if (!match)
    return null;
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount))
    return null;
  const unit = match[2]!.toLowerCase();
  const factor = unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 604_800_000;
  const duration = amount * factor;
  return Number.isSafeInteger(duration) ? duration : null;
}

function createdBasis (row: SessionOccurrence): string {
  if (row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events')
    return 'events';
  if (row.backing.status === 'verified' && row.backing.source.kind === 'local-journal')
    return 'journal';
  if (row.route === 'app-catalog')
    return 'catalog';
  return row.activitySource;
}

function basisPriority (basis: string): number {
  if (basis === 'events' || basis === 'journal')
    return 3;
  if (basis === 'catalog')
    return 2;
  if (basis === 'index')
    return 1;
  return 0;
}

export function listingSelectionDate (
  group: ConversationGroup,
  field: 'updated' | 'created' = 'updated',
): ListingSelectionDate {
  const values = group.occurrences.flatMap((row) => {
    const timestamp = field === 'updated' ? row.activityTimestamp : row.createdTimestamp ?? null;
    const basis = field === 'updated' ? row.activitySource : createdBasis(row);
    return timestamp === null || !Number.isFinite(new Date(timestamp).getTime()) ? [] : [{ timestamp, basis }];
  });
  if (!values.length)
    return { timestamp: null, basis: null };
  const priority = Math.max(...values.map((item) => basisPriority(item.basis)));
  const preferred = values.filter((item) => basisPriority(item.basis) === priority);
  const timestamp = field === 'created'
    ? Math.min(...preferred.map((item) => item.timestamp))
    : Math.max(...preferred.map((item) => item.timestamp));
  const basis = preferred.find((item) => item.timestamp === timestamp)?.basis ?? preferred[0]!.basis;
  return { timestamp, basis };
}

function clientTokens (row: SessionOccurrence): string[] {
  const values = new Set<string>();
  if (row.client)
    values.add(row.client.toLowerCase());
  if (row.provider === 'local')
    values.add('vscode-local');
  if (row.provider === 'agent-host')
    values.add('vscode-agent-host');
  if (row.provider === 'copilot-cli')
    values.add('copilot-cli');
  if (row.provider === 'copilot-app')
    values.add('copilot-app');
  if (row.provider === 'external')
    values.add('external');
  if (row.provider === 'unknown')
    values.add('unknown');
  if (row.client === 'vscode')
    values.add('vscode');
  if (row.createdByClient)
    values.add(row.createdByClient.toLowerCase());
  if (row.lastUsedByClient)
    values.add(row.lastUsedByClient.toLowerCase());
  for (const marker of [row.sdkFolder?.clientName, row.sdkFolder?.lastClientName]) {
    if (marker === 'vscode-agent-host')
      values.add('vscode-agent-host');
    else if (marker === 'github/cli')
      values.add('copilot-cli');
    else if (marker === 'github/autopilot')
      values.add('copilot-app');
  }
  return [...values];
}

function matchesClient (group: ConversationGroup, clients: ReadonlySet<string>): boolean {
  return clients.size === 0 || group.occurrences.some((row) => clientTokens(row).some((value) => clients.has(value)));
}

function matchesHints (group: ConversationGroup, hints: ReadonlySet<string>): boolean {
  return hints.size === 0 || group.occurrences.some((row) =>
    row.cleanupHints?.some((hint) => hints.has(hint.code)));
}

function matchesKind (group: ConversationGroup, kinds: ReadonlySet<string>): boolean {
  return kinds.size === 0 || group.occurrences.some((row) => {
    const kind = row.itemKind ?? (sessionType(row) === 'sub-agent' ? 'sub-agent'
      : row.provider === 'copilot-cli' ? 'cli-session' : 'chat');
    return kinds.has(kind);
  });
}


function workspaceSearchValues (
  group: ConversationGroup,
  metadata: ReturnType<typeof listingMetadataMap>,
): string[] {
  const rich = metadata.get(group.key);
  return [...new Set([
    rich?.workspace.value ?? '', rich?.repository.value ?? '', rich?.branch.value ?? '',
    rich?.gitRoot.value ?? '', rich?.repositoryHost.value ?? '', rich?.hostType.value ?? '',
    ...group.occurrences.flatMap((row) => [
      row.provenance.workspaceIdentity?.uri ?? '',
      ...(row.appCatalog?.workspaces.flatMap((workspace) => [
        workspace.workspaceName ?? '', workspace.projectName ?? '', workspace.path ?? '', workspace.branch ?? '',
      ]) ?? []),
    ]),
  ].filter(Boolean).flatMap((value) => {
    try { return [value.toLocaleLowerCase(), decodeURI(value).toLocaleLowerCase()]; }
    catch { return [value.toLocaleLowerCase()]; }
  }))];
}

function matchesWorkspace (group: ConversationGroup, queries: ReadonlySet<string>,
  metadata: ReturnType<typeof listingMetadataMap>): boolean {
  if (!queries.size)
    return true;
  const values = workspaceSearchValues(group, metadata);
  return values.length > 0 && [...queries].some((query) => values.some((value) => value.includes(query)));
}

export function listingConversationExportability (
  group: ConversationGroup,
  evidence?: ReadonlyMap<string, ListingEvidence>,
): { exportable: boolean; reason: string } {
  if (group.occurrences.some((row) => row.execution === 'cloud'
    || row.cloud?.providerType === 'copilot-app'))
    return { exportable: false, reason: 'The conversation runs in cloud storage on GitHub and has no local exportable backing. Open it from the VS Code Chat Sessions view.' };
  const exact = group.occurrences.some((row) => sessionSourceMetadata(row).selector.value !== null);
  const checkedEvidence = evidence && group.occurrences.some((row) => evidence.has(row.occurrenceId));
  if (exact && !checkedEvidence)
    return { exportable: true, reason: 'A unique, verified export selector is available.' };
  if (exact && checkedEvidence) {
    const parsed = group.occurrences.find((row) => row.backing.status === 'verified'
      && evidence.get(row.occurrenceId)?.state === 'read');
    if (parsed)
      return { exportable: true, reason: 'The verified source log parsed successfully.' };
    const changed = group.occurrences.some((row) => evidence.get(row.occurrenceId)?.state === 'changed');
    if (changed)
      return { exportable: false, reason: 'The source log changed during review. Refresh before export.' };
    const diagnostics = [...new Set(group.occurrences.flatMap((row) =>
      evidence.get(row.occurrenceId)?.diagnostics.map((item) => item.description) ?? []))];
    return { exportable: false, reason: diagnostics[0]
      ? `The source log did not parse: ${diagnostics[0]}` : 'The source log was not parsed.' };
  }
  if (group.occurrences.some((row) => row.execution === 'remote-host'))
    return { exportable: false, reason: 'The conversation runs on a remote host and is not stored locally.' };
  if (group.occurrences.some((row) => row.route === 'app-catalog'))
    return { exportable: false, reason: 'This Copilot app catalog item has no verified local SDK event log.' };
  const reasons = [...new Set(group.occurrences.flatMap((row) => row.backing.status === 'verified'
    ? [] : [row.backing.reason]))];
  return { exportable: false, reason: reasons.join(' ') || 'No unique, verified export selector is available.' };
}


export function listingConversationArchiveState (group: ConversationGroup): boolean | null {
  let known: boolean | null = null;
  for (const row of group.occurrences) {
    const value = row.appCatalog?.archived ?? row.archived;
    if (value === true)
      return true;
    if (value === false)
      known = false;
  }
  return known;
}

function compareValue (left: number | null, right: number | null): number {
  if (left === null)
    return right === null ? 0 : 1;
  if (right === null)
    return -1;
  return right - left;
}

function textOrder (left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function groupSelector (group: ConversationGroup, ids: ReadonlyMap<string, string>): string {
  const selector = ids.get(group.key);
  return selector && selector !== '-' ? selector : group.representative.sessionId;
}

function conversationSize (
  group: ConversationGroup,
  evidence: ReadonlyMap<string, ListingEvidence>,
): ListingConversationSize {
  const values = new Map<string, number | null>();
  const compositions = new Map<string, { main: number; subagents: number; scopes: number }>();
  for (const row of group.occurrences) {
    if (row.backing.status !== 'verified')
      continue;
    const source = row.backing.source;
    const key = source.kind === 'sdk-events'
      ? `${source.path}:${source.scope.kind === 'main' ? 'main' : source.scope.agentId}` : source.path;
    const bytes = evidence.get(row.occurrenceId)?.bytes ?? null;
    if (!values.has(key) || values.get(key) === null)
      values.set(key, bytes);
    const data = evidence.get(row.occurrenceId);
    if (data?.mainBytes !== null && data?.mainBytes !== undefined
      && data.subagentBytes !== null && data.subagentBytes !== undefined)
      compositions.set(key, { main: data.mainBytes, subagents: data.subagentBytes, scopes: data.subagentScopes ?? 0 });
  }
  const measured = [...values.values()].filter((value): value is number => value !== null && Number.isSafeInteger(value));
  return {
    bytes: measured.length ? measured.reduce((sum, value) => sum + value, 0) : null,
    complete: values.size > 0 && measured.length === values.size,
    backings: values.size,
    measuredBackings: measured.length,
    mainBytes: compositions.size
      ? [...compositions.values()].reduce((sum, value) => sum + value.main, 0) : null,
    subagentBytes: compositions.size
      ? [...compositions.values()].reduce((sum, value) => sum + value.subagents, 0) : null,
    subagentScopes: [...compositions.values()].reduce((sum, value) => sum + value.scopes, 0),
  };
}

function groupSearchText (
  group: ConversationGroup,
  ids: ReadonlyMap<string, string>,
  metadata: ReturnType<typeof listingMetadataMap>,
): string {
  const rich = metadata.get(group.key);
  return [
    ...group.occurrences.flatMap((row) => [row.sessionId, row.title, listingSourceLabel(row), ...clientTokens(row), row.itemKind ?? '']),
    ids.get(group.key) ?? '', rich?.firstPrompt.value ?? '', rich?.lastPrompt.value ?? '', rich?.workspace.value ?? '',
  ].join(' ').toLocaleLowerCase();
}

export function selectListingSessions (
  occurrences: readonly SessionOccurrence[],
  options: SessionListingOptions = {},
  evidence: ReadonlyMap<string, ListingEvidence> = emptyEvidence,
): ListingSelection {
  const groups = groupOccurrences(occurrences);
  const ids = shortIds(groups);
  const metadata = listingMetadataMap(groups, evidence);
  const dateField = options.dateField ?? 'updated';
  const updatedDates = new Map(groups.map((group) => [group.key, listingSelectionDate(group, 'updated')]));
  const createdDates = new Map(groups.map((group) => [group.key, listingSelectionDate(group, 'created')]));
  const dates = dateField === 'updated' ? updatedDates : createdDates;
  const sort = options.sort ?? 'updated';
  const scanGroup = (group: ConversationGroup) => group.occurrences.some((row) => row.route === 'sdk-folder-scan');
  const oneShotGroup = (group: ConversationGroup) => group.visibility.status === 'hidden'
    && group.visibility.reason === 'uncatalogued-one-shot';
  const hintValues = lowerValues(options.hints);
  const requestedHintGroup = (group: ConversationGroup) => group.occurrences.some((row) =>
    row.cleanupHints?.some((hint) => hintValues.has(hint.code)));
  const visibilityPool = options.uncatalogued === 'only'
    ? groups.filter(scanGroup)
    : options.showIgnored
      ? groups
      : groups.filter((group) => group.visibility.status === 'included'
        || (options.uncatalogued === 'include' && oneShotGroup(group))
        || (hintValues.size > 0 && requestedHintGroup(group)));
  const childConversations = visibilityPool.filter((group) => sessionType(group.representative) === 'sub-agent').length;
  const pool = options.subagents ? visibilityPool : visibilityPool.filter((group) => sessionType(group.representative) !== 'sub-agent');
  const needle = options.find?.trim().toLocaleLowerCase() ?? '';
  const clients = lowerValues(options.clients);
  const kinds = lowerValues(options.kinds);
  const workspaceQueries = lowerValues(options.workspaces);
  const repositoryQueries = lowerValues(options.repositories);
  const requestedLocations = new Set(options.locations ?? []);
  const hints = lowerValues(options.hints);
  const minSize = options.minSize === undefined ? null : parseListingByteSize(options.minSize);
  const maxSize = options.maxSize === undefined ? null : parseListingByteSize(options.maxSize);
  const sizes = new Map(groups.map((group) => [group.key, conversationSize(group, evidence)]));
  const turns = new Map(groups.map((group) => [group.key, metadata.get(group.key)!.turns.value]));
  const workspaces = new Map(groups.map((group) => [group.key, metadata.get(group.key)!.workspace.value]));
  const exportability = new Map(groups.map((group) => [group.key, listingConversationExportability(group, evidence)]));
  if (minSize === null && options.minSize !== undefined)
    throw new Error(`Invalid --min-size: ${options.minSize}.`);
  if (maxSize === null && options.maxSize !== undefined)
    throw new Error(`Invalid --max-size: ${options.maxSize}.`);
  if (minSize !== null && maxSize !== null && minSize > maxSize)
    throw new Error('--min-size cannot be greater than --max-size.');
  const since = options.since === undefined ? null : parseCalendarDay(options.since);
  const until = options.until === undefined ? null : parseCalendarDay(options.until);
  const past = options.past === undefined ? null : parsePastDuration(options.past);
  const now = options.now ?? Date.now();
  if (since === null && options.since !== undefined)
    throw new Error(`Invalid --since date: ${options.since}. Use YYYY-MM-DD.`);
  if (until === null && options.until !== undefined)
    throw new Error(`Invalid --until date: ${options.until}. Use YYYY-MM-DD.`);
  if (past === null && options.past !== undefined)
    throw new Error(`Invalid --past duration: ${options.past}. Use a positive number followed by h, d or w.`);
  const untilExclusive = until === null ? null : (() => {
    const date = new Date(until);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
  })();
  const bounded = since !== null || until !== null || past !== null;
  const candidates = pool.filter((group) => {
    if (needle && !groupSearchText(group, ids, metadata).includes(needle))
      return false;
    if (!matchesClient(group, clients) || !matchesKind(group, kinds)
      || !matchesWorkspace(group, workspaceQueries, metadata) || !matchesHints(group, hints))
      return false;
    const rich = metadata.get(group.key)!;
    if (repositoryQueries.size && (!rich.repository.value
      || ![...repositoryQueries].some((query) => rich.repository.value!.toLowerCase().includes(query)))) {
      return false;
    }
    if (requestedLocations.size && (!rich.location.value || !requestedLocations.has(rich.location.value)))
      return false;
    const exportable = exportability.get(group.key)!.exportable;
    if (options.exportable === true && !exportable)
      return false;
    if (options.exportable === false && exportable)
      return false;
    const size = sizes.get(group.key)!.bytes;
    if ((minSize !== null || maxSize !== null) && size === null)
      return false;
    if ((minSize !== null && size! < minSize) || (maxSize !== null && size! > maxSize))
      return false;
    const timestamp = dates.get(group.key)!.timestamp;
    if (!bounded)
      return true;
    if (timestamp === null)
      return false;
    return (since === null || timestamp >= since)
      && (untilExclusive === null || timestamp < untilExclusive)
      && (past === null || timestamp >= now - past);
  });
  const archiveUnknownExcluded = options.archived === undefined ? 0 : candidates.filter((group) =>
    listingConversationArchiveState(group) === null).length;
  const matching = candidates.filter((group) => options.archived === undefined
    || listingConversationArchiveState(group) === options.archived).sort((left, right) => {
    const primary = sort === 'updated'
      ? compareValue(updatedDates.get(left.key)!.timestamp, updatedDates.get(right.key)!.timestamp)
      : sort === 'created'
        ? compareValue(createdDates.get(left.key)!.timestamp, createdDates.get(right.key)!.timestamp)
        : sort === 'size'
          ? compareValue(sizes.get(left.key)!.bytes, sizes.get(right.key)!.bytes)
          : compareValue(turns.get(left.key)!, turns.get(right.key)!);
    return primary
      || compareValue(updatedDates.get(left.key)!.timestamp, updatedDates.get(right.key)!.timestamp)
      || textOrder(groupSelector(left, ids), groupSelector(right, ids))
      || textOrder(left.representative.sessionId, right.representative.sessionId);
  });
  const limit = options.limit ?? (options.last25 ? 25 : null);
  const selectedGroups = limit === null ? matching : matching.slice(0, limit);
  const selectedSizes = selectedGroups.map((group) => sizes.get(group.key)!);
  return {
    groups, selectedGroups, occurrences: selectedGroups.flatMap((group) => group.occurrences),
    ids, dates, updatedDates, createdDates, sizes, turns,
    workspaces, metadata, exportability,
    inventoryOccurrences: occurrences.length,
    inventoryConversations: groups.length,
    eligibleConversations: pool.length,
    childConversations,
    matchingConversations: matching.length,
    selectedConversations: selectedGroups.length,
    limit,
    dateField,
    sort,
    archiveUnknownExcluded,
    selectedSizeBytes: selectedSizes.reduce((sum, value) => sum + (value.bytes ?? 0), 0),
    selectedUnknownSizes: selectedSizes.filter((value) => value.bytes === null).length,
    selectedIncompleteSizes: selectedSizes.filter((value) => value.bytes !== null && !value.complete).length,
  };
}

function scopeTimestamp (timestamp: number): string {
  const date = new Date(timestamp);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function listingScopeBanner (selection: ListingSelection, options: SessionListingOptions = {}): string {
  const known = selection.selectedGroups.flatMap((group) => {
    const timestamp = selection.dates.get(group.key)?.timestamp;
    return timestamp == null ? [] : [timestamp];
  });
  const size = `${formatListingByteSize(selection.selectedSizeBytes)} (${selection.selectedUnknownSizes} unknown)`
    + (selection.selectedIncompleteSizes ? `, ${selection.selectedIncompleteSizes} partial` : '');
  const limited = selection.limit !== null && selection.selectedConversations < selection.matchingConversations;
  const newest = selection.sort === 'size' ? 'largest'
    : selection.sort === 'turns' ? 'highest-turn' : 'newest';
  const count = limited
    ? `${selection.selectedConversations} ${newest} of ${selection.matchingConversations} conversations`
    : `all ${selection.selectedConversations} conversations`;
  const range = known.length ? `${scopeTimestamp(Math.min(...known))} to ${scopeTimestamp(Math.max(...known))}` : 'date range unknown';
  const details = [
    `sort: ${selection.sort}`,
    `date filter: ${selection.dateField}`,
    options.clients?.length ? `client: ${options.clients.join(',')}` : '',
    options.kinds?.length ? `kind: ${options.kinds.join(',')}` : '',
    options.workspaces?.length ? `workspace: ${options.workspaces.join(',')}` : '',
    options.repositories?.length ? `repo: ${options.repositories.join(',')}` : '',
    options.locations?.length ? `location: ${options.locations.join(',')}` : '',
    options.hints?.length ? `hint: ${options.hints.join(',')}` : '',
    options.uncatalogued ? `uncatalogued: ${options.uncatalogued}` : '',
    options.minSize ? `min size ${options.minSize}` : '',
    options.maxSize ? `max size ${options.maxSize}` : '',
    options.exportable === true ? 'exportable' : '',
    options.exportable === false ? 'not exportable' : '',
    options.find ? `find: ${options.find}` : '',
    options.archived === true ? 'archived' : '',
    options.archived === false ? 'active' : '',
    selection.archiveUnknownExcluded ? `${selection.archiveUnknownExcluded} unknown archive state excluded` : '',
    options.since ? `since ${options.since}` : '',
    options.until ? `until ${options.until}` : '',
    options.past ? `past ${options.past}` : '',
    selection.limit !== null ? `limit ${selection.limit}` : '',
  ].filter(Boolean);
  return `${count} · ${size} · ${range}${details.length ? ` · ${details.join(' · ')}` : ''}`;
}
