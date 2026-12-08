import { redactText } from '../redaction.ts';
import type { ConversationGroup, SessionListingOptions } from './listing-model.ts';
import { listingConversationArchiveState, listingConversationExportability, listingScopeBanner } from './listing-selection.ts';
import type { ListingSelection } from './listing-selection.ts';
import { formatListingByteSize } from './listing-size.ts';
import { sessionSourceMetadata } from './session-source-metadata.ts';

export const LISTING_CSV_COLUMNS = [
  'selector', 'itemId', 'chatId', 'sdkSessionId', 'title', 'client', 'kind', 'storage', 'route',
  'execution', 'workspace', 'created', 'updated', 'dateBasis', 'sizeBytes', 'turns', 'exportable',
  'unavailableReason', 'archived',
] as const;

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
  workspace: string | null;
  created: string | null;
  updated: string | null;
  dateBasis: string | null;
  sizeBytes: number | null;
  turns: number | null;
  exportable: boolean;
  unavailableReason: string | null;
  archived: boolean | null;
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
  return options.fullIds ? group.representative.sessionId
    : selection.ids.get(group.key) ?? group.representative.sessionId;
}

export function listingConversationOutputs (
  selection: ListingSelection,
  options: SessionListingOptions = {},
): ListingConversationOutput[] {
  return selection.selectedGroups.map((group) => {
    const availability = listingConversationExportability(group);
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
      workspace: redactText(selection.workspaces.get(group.key) ?? '').text || null,
      created: iso(selection.createdDates.get(group.key)?.timestamp ?? null),
      updated: iso(selection.updatedDates.get(group.key)?.timestamp ?? null),
      dateBasis: selection.dates.get(group.key)?.basis ?? null,
      sizeBytes: selection.sizes.get(group.key)?.bytes ?? null,
      turns: selection.turns.get(group.key) ?? null,
      exportable: availability.exportable,
      unavailableReason: availability.exportable ? null : redactText(availability.reason).text,
      archived: listingConversationArchiveState(group),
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
      minSize: options.minSize ?? null,
      maxSize: options.maxSize ?? null,
      exportable: options.exportable ?? null,
      archived: options.archived === true ? 'archived' : options.archived === false ? 'active' : null,
      find: options.find ?? null,
      showIgnored: options.showIgnored ?? false,
      subagents: options.subagents ?? false,
    },
    counts: {
      inventoryOccurrences: selection.inventoryOccurrences,
      inventoryConversations: selection.inventoryConversations,
      eligibleConversations: selection.eligibleConversations,
      childConversations: selection.childConversations,
      matchingConversations: selection.matchingConversations,
      selectedConversations: selection.selectedConversations,
      archiveUnknownExcluded: selection.archiveUnknownExcluded,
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
    scope: listingScopeObject(selection, options),
    conversations: listingConversationOutputs(selection, options),
  }, null, 2)}\n`;
}

function csvCell (value: string | number | boolean | null): string {
  let text = value === null ? '' : String(value);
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
