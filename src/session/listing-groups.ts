import { redactText } from '../redaction.ts';
import type { SessionListingOptions } from './listing-model.ts';
import { dateCell, offsetLabel } from './listing-model.ts';
import type { ListingSelection } from './listing-selection.ts';
import { LISTING_JSON_FORMAT_VERSION, listingScopeObject } from './listing-output.ts';
import { formatListingByteSize } from './listing-size.ts';

export const LISTING_GROUP_CSV_COLUMNS = [
  'workspace', 'chatCount', 'totalSizeBytes', 'unknownSizeCount', 'incompleteSizeCount', 'lastActivity',
  'vscode-local', 'vscode-agent-host', 'copilot-cli', 'copilot-app', 'external', 'unknown',
] as const;

export interface ListingWorkspaceGroup {
  workspace: string;
  chatCount: number;
  totalSizeBytes: number;
  unknownSizeCount: number;
  incompleteSizeCount: number;
  lastActivity: string | null;
  clientCounts: {
    'vscode-local': number;
    'vscode-agent-host': number;
    'copilot-cli': number;
    'copilot-app': number;
    external: number;
    unknown: number;
  };
}

type ClientCount = keyof ListingWorkspaceGroup['clientCounts'];
type AccumulatedGroup = ListingWorkspaceGroup & { timestamp: number | null };

const NO_WORKSPACE = '(no workspace)';

function clientCount (group: ListingSelection['selectedGroups'][number]): ClientCount {
  switch (group.representative.provider) {
    case 'local': return 'vscode-local';
    case 'agent-host': return 'vscode-agent-host';
    case 'copilot-cli': return 'copilot-cli';
    case 'copilot-app': return 'copilot-app';
    case 'external': return 'external';
    default: return 'unknown';
  }
}

function activityTimestamp (selection: ListingSelection, group: ListingSelection['selectedGroups'][number]): number | null {
  return selection.updatedDates.get(group.key)?.timestamp ?? null;
}

function textOrder (left: string, right: string): number {
  return left.localeCompare(right, undefined, { sensitivity: 'base' }) || left.localeCompare(right);
}

export function listingWorkspaceGroups (
  selection: ListingSelection,
  groupBy: 'workspace' = 'workspace',
): ListingWorkspaceGroup[] {
  if (groupBy !== 'workspace')
    throw new Error(`Unsupported listing group: ${String(groupBy)}.`);
  const grouped = new Map<string, AccumulatedGroup>();
  for (const conversation of selection.selectedGroups) {
    const rawWorkspace = selection.workspaces.get(conversation.key) ?? '';
    const workspace = rawWorkspace ? redactText(rawWorkspace).text : NO_WORKSPACE;
    const timestamp = activityTimestamp(selection, conversation);
    const group = grouped.get(workspace) ?? {
      workspace,
      chatCount: 0,
      totalSizeBytes: 0,
      unknownSizeCount: 0,
      incompleteSizeCount: 0,
      lastActivity: timestamp === null ? null : new Date(timestamp).toISOString(),
      clientCounts: {
        'vscode-local': 0,
        'vscode-agent-host': 0,
        'copilot-cli': 0,
        'copilot-app': 0,
        external: 0,
        unknown: 0,
      },
      timestamp,
    };
    const size = selection.sizes.get(conversation.key)!;
    group.chatCount += 1;
    group.totalSizeBytes += size.bytes ?? 0;
    group.unknownSizeCount += size.bytes === null ? 1 : 0;
    group.incompleteSizeCount += size.bytes !== null && !size.complete ? 1 : 0;
    group.clientCounts[clientCount(conversation)] += 1;
    if (timestamp !== null && (group.timestamp === null || timestamp > group.timestamp)) {
      group.timestamp = timestamp;
      group.lastActivity = new Date(timestamp).toISOString();
    }
    grouped.set(workspace, group);
  }
  return [...grouped.values()].sort((left, right) => {
    if (left.workspace === NO_WORKSPACE || right.workspace === NO_WORKSPACE)
      return left.workspace === right.workspace ? 0 : left.workspace === NO_WORKSPACE ? 1 : -1;
    if (left.timestamp === null || right.timestamp === null)
      return left.timestamp === right.timestamp ? textOrder(left.workspace, right.workspace) : left.timestamp === null ? 1 : -1;
    return right.timestamp - left.timestamp || textOrder(left.workspace, right.workspace);
  }).map(({ timestamp: _timestamp, ...group }) => group);
}

export function formatListingGroupsJson (
  selection: ListingSelection,
  options: SessionListingOptions = {},
): string {
  return `${JSON.stringify({
    formatVersion: LISTING_JSON_FORMAT_VERSION,
    scope: listingScopeObject(selection, options),
    groups: listingWorkspaceGroups(selection),
  }, null, 2)}\n`;
}

function csvCell (value: string | number | null): string {
  let text = value === null ? '' : String(value);
  if (/^[=+\-@]/u.test(text))
    text = `'${text}`;
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function formatListingGroupsCsv (selection: ListingSelection): string {
  const groups = listingWorkspaceGroups(selection);
  return [
    LISTING_GROUP_CSV_COLUMNS.join(','),
    ...groups.map((group) => LISTING_GROUP_CSV_COLUMNS.map((column) => csvCell(
      column in group ? group[column as keyof ListingWorkspaceGroup] as string | number | null
        : group.clientCounts[column as ClientCount],
    )).join(',')),
  ].join('\r\n') + '\r\n';
}

export function formatListingGroups (
  selection: ListingSelection,
  options: SessionListingOptions = {},
): string {
  const groups = listingWorkspaceGroups(selection);
  const sharedOffset = offsetLabel(options.now ?? Date.now());
  const rows = groups.map((group) => ({
    workspace: group.workspace,
    chats: group.chatCount.toLocaleString('en-US'),
    size: `${formatListingByteSize(group.totalSizeBytes)} (${group.unknownSizeCount} unknown)`,
    activity: group.lastActivity === null ? '?' : dateCell(Date.parse(group.lastActivity), options.referenceYear, sharedOffset),
    clients: [
      group.clientCounts['vscode-local'] ? `${group.clientCounts['vscode-local']} vscode-local` : '',
      group.clientCounts['vscode-agent-host'] ? `${group.clientCounts['vscode-agent-host']} vscode-agent-host` : '',
      group.clientCounts['copilot-cli'] ? `${group.clientCounts['copilot-cli']} copilot-cli` : '',
      group.clientCounts['copilot-app'] ? `${group.clientCounts['copilot-app']} copilot-app` : '',
      group.clientCounts.external ? `${group.clientCounts.external} external` : '',
      group.clientCounts.unknown ? `${group.clientCounts.unknown} unknown` : '',
    ].filter(Boolean).join(', '),
  }));
  const headings = { workspace: 'WORKSPACE', chats: 'CHATS', size: 'SIZE', activity: 'LAST ACTIVITY', clients: 'CLIENTS' };
  const widths = Object.fromEntries(Object.keys(headings).map((key) => {
    const name = key as keyof typeof headings;
    return [name, Math.max(headings[name].length, ...rows.map((row) => row[name].length))];
  })) as Record<keyof typeof headings, number>;
  const line = (row: typeof headings) => Object.keys(headings).map((key) => {
    const name = key as keyof typeof headings;
    return row[name].padEnd(widths[name]);
  }).join(' | ');
  return [
    listingScopeObject(selection, options).banner,
    `Grouped ${selection.selectedConversations} selected conversations by workspace into ${groups.length} groups.`,
    'The group summary replaces the chat rows. Run without --group-by to list individual chats.',
    '',
    line(headings),
    line({ workspace: '-'.repeat(widths.workspace), chats: '-'.repeat(widths.chats), size: '-'.repeat(widths.size), activity: '-'.repeat(widths.activity), clients: '-'.repeat(widths.clients) }),
    ...rows.map(line),
  ].join('\n');
}
