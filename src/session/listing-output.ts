import { redactText } from '../redaction.ts';
import type { ConversationGroup, SessionListingOptions } from './listing-model.ts';
import { listingConversationArchiveState, listingConversationExportability, listingScopeBanner } from './listing-selection.ts';
import type { ListingSelection } from './listing-selection.ts';
import { formatListingByteSize } from './listing-size.ts';
import { sessionSourceMetadata } from './session-source-metadata.ts';
import { listingFolderStatusText } from './listing-location.ts';
import type { ListingCleanupHint } from './sources.ts';
import type { CloudSessionMetadata, SessionListLocation } from './sources.ts';

export const LISTING_CSV_COLUMNS = [
  'selector', 'itemId', 'chatId', 'sdkSessionId', 'title', 'client', 'kind', 'storage', 'route',
  'execution', 'location', 'workspace', 'workspaceStatus', 'mainFolderHint', 'repository', 'seenInWorkspaces', 'hostType', 'repositoryHost', 'branch',
  'gitRoot', 'headCommit', 'created', 'updated', 'dateBasis', 'sizeBytes', 'turns', 'exportable',
  'unavailableReason', 'archived', 'sdkEventLogBytes', 'cleanupHints', 'recordedClient',
  'recordedLastClient', 'stateLabel', 'mainBytes', 'subagentBytes', 'subagentScopes',
] as const;

/**
 * Version of the `--list --format json` document. Adding a field keeps the version.
 * Renaming or removing a stable field, or changing its type or meaning, raises it.
 * Before changing either constant, read SPEC "JSON listing format version" and add a CHANGELOG line.
 * A frozen copy in test/listing.test.ts fails on purpose when the contract changes.
 */
export const LISTING_JSON_FORMAT_VERSION = 1;

/** Conversation fields other tools rely on, such as vsc-chat-tool's inventory join. */
export const LISTING_JSON_STABLE_FIELDS = [
  'selector', 'itemId', 'chatId', 'sdkSessionId', 'title', 'client', 'kind', 'storage', 'location',
  'workspace', 'workspaceStatus', 'repository', 'branch', 'created', 'updated', 'sizeBytes', 'turns',
  'exportable', 'unavailableReason', 'archived', 'cleanupHints',
] as const satisfies readonly (typeof LISTING_CSV_COLUMNS)[number][];

export interface ListingConversationOutput {
  selector: string;
  itemId: string | null;
  chatId: string | null;
  sdkSessionId: string | null;
  title: string;
  client: string | null;
  kind: string | null;
  storage: string | null;
  route: string | null;
  execution: string | null;
  location: SessionListLocation | null;
  workspace: string | null;
  workspaceStatus: string | null;
  mainFolderHint: string | null;
  repository: string | null;
  seenInWorkspaces: number | null;
  hostType: string | null;
  repositoryHost: string | null;
  branch: string | null;
  gitRoot: string | null;
  headCommit: string | null;
  created: string | null;
  updated: string | null;
  dateBasis: string | null;
  sizeBytes: number | null;
  turns: number | null;
  exportable: boolean;
  unavailableReason: string | null;
  archived: boolean | null;
  sdkEventLogBytes: number | null;
  cleanupHints: ListingCleanupHint[];
  recordedClient: string | null;
  recordedLastClient: string | null;
  stateLabel: string | null;
  mainBytes: number | null;
  subagentBytes: number | null;
  subagentScopes: number;
  cloud: CloudSessionMetadata | null;
}

function iso (timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString();
}

function normalized (
  group: ConversationGroup,
  field: 'selector' | 'itemId' | 'chatId' | 'sdkSessionId' | 'client' | 'kind' | 'storage' | 'route' | 'execution',
): string | null {
  const rows = [group.representative, ...group.occurrences.filter((row) => row !== group.representative)];
  for (const row of rows) {
    const sourceField = field === 'kind' ? 'itemKind' : field;
    const value = sessionSourceMetadata(row)[sourceField].value;
    if (value !== null)
      return value;
  }
  return null;
}

function selectorFor (group: ConversationGroup, selection: ListingSelection, options: SessionListingOptions): string {
  const appOnly = group.representative.route === 'app-catalog'
    && !group.occurrences.some((row) => row.selector);
  if (appOnly)
    return '-';
  if (group.representative.route === 'sdk-folder-scan')
    return group.representative.selector ?? group.representative.sessionId;
  return options.fullIds ? group.representative.sessionId
    : selection.ids.get(group.key) ?? group.representative.sessionId;
}

export function listingConversationOutputs (
  selection: ListingSelection,
  options: SessionListingOptions = {},
): ListingConversationOutput[] {
  const metadata = selection.metadata;
  return selection.selectedGroups.map((group) => {
    const availability = selection.exportability.get(group.key) ?? listingConversationExportability(group);
    const rich = metadata.get(group.key)!;
    const cloud = group.occurrences.find((row) => row.cloud)?.cloud ?? null;
    return {
      selector: selectorFor(group, selection, options),
      itemId: normalized(group, 'itemId'),
      chatId: normalized(group, 'chatId'),
      sdkSessionId: normalized(group, 'sdkSessionId'),
      title: redactText(group.representative.title || '(untitled)').text,
      client: normalized(group, 'client'),
      kind: normalized(group, 'kind'),
      storage: normalized(group, 'storage'),
      route: normalized(group, 'route'),
      execution: normalized(group, 'execution'),
      location: rich.location.value,
      workspace: redactText(selection.workspaces.get(group.key) ?? '').text || null,
      workspaceStatus: listingFolderStatusText(rich.folderStatus.value) === '?' ? null
        : listingFolderStatusText(rich.folderStatus.value),
      mainFolderHint: rich.mainFolderHint.value ? redactText(rich.mainFolderHint.value).text : null,
      repository: rich.repository.value ? redactText(rich.repository.value).text : null,
      seenInWorkspaces: rich.seenInWorkspaces.value,
      hostType: rich.hostType.value,
      repositoryHost: rich.repositoryHost.value,
      branch: rich.branch.value ? redactText(rich.branch.value).text : null,
      gitRoot: rich.gitRoot.value ? redactText(rich.gitRoot.value).text : null,
      headCommit: rich.headCommit.value,
      created: iso(selection.createdDates.get(group.key)?.timestamp ?? null),
      updated: iso(selection.updatedDates.get(group.key)?.timestamp ?? null),
      dateBasis: selection.dates.get(group.key)?.basis ?? null,
      sizeBytes: selection.sizes.get(group.key)?.bytes ?? null,
      turns: selection.turns.get(group.key) ?? null,
      exportable: availability.exportable,
      unavailableReason: availability.exportable ? null : redactText(availability.reason).text,
      archived: listingConversationArchiveState(group),
      sdkEventLogBytes: rich.sdkEventLogBytes.value,
      cleanupHints: rich.cleanupHints.value ?? [],
      recordedClient: rich.recordedClient.value,
      recordedLastClient: rich.recordedLastClient.value,
      stateLabel: rich.stateLabel.value,
      mainBytes: selection.sizes.get(group.key)?.mainBytes ?? null,
      subagentBytes: selection.sizes.get(group.key)?.subagentBytes ?? null,
      subagentScopes: selection.sizes.get(group.key)?.subagentScopes ?? 0,
      cloud: cloud ? {
        ...cloud,
        repository: cloud.repository ? redactText(cloud.repository).text : null,
        sources: cloud.sources.map((source) => redactText(source).text),
      } : null,
    };
  });
}

export function listingScopeObject (selection: ListingSelection, options: SessionListingOptions = {}) {
  return {
    banner: listingScopeBanner(selection, options),
    filters: {
      sort: selection.sort,
      groupBy: options.groupBy ?? null,
      dateField: selection.dateField,
      limit: selection.limit,
      since: options.since ?? null,
      until: options.until ?? null,
      past: options.past ?? null,
      clients: options.clients ?? [],
      kinds: options.kinds ?? [],
      workspaces: options.workspaces ?? [],
      repositories: options.repositories ?? [],
      locations: options.locations ?? [],
      hints: options.hints ?? [],
      uncatalogued: options.uncatalogued ?? null,
      minSize: options.minSize ?? null,
      maxSize: options.maxSize ?? null,
      exportable: options.exportable ?? null,
      archived: options.archived === true ? 'archived' : options.archived === false ? 'active' : null,
      find: options.find ?? null,
      showIgnored: options.showIgnored ?? false,
      subagents: options.subagents ?? false,
      reviewCleanup: options.reviewCleanup ?? false,
    },
    counts: {
      inventoryOccurrences: selection.inventoryOccurrences,
      inventoryConversations: selection.inventoryConversations,
      eligibleConversations: selection.eligibleConversations,
      childConversations: selection.childConversations,
      matchingConversations: selection.matchingConversations,
      selectedConversations: selection.selectedConversations,
      archiveUnknownExcluded: selection.archiveUnknownExcluded,
      cleanupHintCounts: Object.fromEntries([...new Set(selection.selectedGroups.flatMap((group) => group.occurrences.flatMap((row) => row.cleanupHints?.map((hint) => hint.code) ?? [])))]
        .map((code) => [code, selection.selectedGroups.filter((group) => group.occurrences.some((row) => row.cleanupHints?.some((hint) => hint.code === code))).length])),
      sdkFolderDiscovery: options.sdkFolderDiscovery ?? null,
    },
    totals: {
      sizeBytes: selection.selectedSizeBytes,
      size: formatListingByteSize(selection.selectedSizeBytes),
      unknownSizes: selection.selectedUnknownSizes,
      incompleteSizes: selection.selectedIncompleteSizes,
    },
  };
}

export function formatListingJson (
  selection: ListingSelection,
  options: SessionListingOptions = {},
): string {
  return `${JSON.stringify({
    formatVersion: LISTING_JSON_FORMAT_VERSION,
    scope: listingScopeObject(selection, options),
    conversations: listingConversationOutputs(selection, options),
  }, null, 2)}\n`;
}

function csvCell (value: unknown): string {
  let text = value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@]/u.test(text))
    text = `'${text}`;
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function formatListingCsv (
  selection: ListingSelection,
  options: SessionListingOptions = {},
): string {
  const rows = listingConversationOutputs(selection, options);
  return [
    LISTING_CSV_COLUMNS.join(','),
    ...rows.map((row) => LISTING_CSV_COLUMNS.map((column) => csvCell(row[column])).join(',')),
  ].join('\r\n') + '\r\n';
}
