import type { SessionOccurrence } from './sources.ts';
import type { SessionListingOptions } from './listing-model.ts';
import type { ConversationGroup } from './listing-model.ts';
import { cleanCell, dateCell, diagnosticCounts, fit, ignoredCounts, localWorkspaceCounts, offsetLabel, parentKey, sessionType } from './listing-model.ts';
import { listingSourceLabel } from './listing-source-metadata.ts';
import type { ListingEvidence } from './listing-evidence-types.ts';
import { listingConversationExportability, listingScopeBanner, selectListingSessions } from './listing-selection.ts';
import type { ListingSelection } from './listing-selection.ts';
import { formatListingByteSize } from './listing-size.ts';

export const DIM = '\u001b[2m';
export const UNDIM = '\u001b[22m';
// Longer selectors (exact paths, qualified SDK keys) move to a numbered note under the table.
const ID_CAP = 36;
const TITLE_CAP = 90;

function shortHintTitle (value: string): string {
  const cleaned = cleanCell(value);
  const characters = Array.from(cleaned);
  return characters.length <= 60 ? cleaned : `${characters.slice(0, 59).join('')}…`;
}

function consoleType (session: SessionOccurrence): string {
  return listingSourceLabel(session);
}

export function formatSessionListing (
  occurrences: readonly SessionOccurrence[],
  options: SessionListingOptions = {},
  evidence: ReadonlyMap<string, ListingEvidence> = new Map(),
  selectionOverride?: ListingSelection,
): string {
  const selection = selectionOverride ?? selectListingSessions(occurrences, options, evidence);
  const groups = selection.groups;
  const ignored = ignoredCounts(groups);
  const eligible = groups.filter((group) => group.visibility.status === 'included');
  const ids = selection.ids;
  const isChild = (group: ConversationGroup) => sessionType(group.representative) === 'sub-agent';
  const selectorOf = (group: ConversationGroup) => {
    const appOnly = group.representative.route === 'app-catalog' && !group.representative.cloud
      && !group.occurrences.some((row) => row.selector);
    if (appOnly)
      return '-';
    if (isChild(group))
      return group.representative.selector
        ? group.representative.sessionId : '-';
    if (group.representative.route === 'sdk-folder-scan')
      return group.representative.selector ?? group.representative.sessionId;
    return options.fullIds ? group.representative.sessionId : ids.get(group.key) ?? group.representative.sessionId;
  };
  const hiddenChildren = options.subagents ? [] : groups.filter((group) => isChild(group)
    && (options.showIgnored || group.visibility.status === 'included'));
  const shown = selection.selectedGroups;
  const childCounts = new Map<string, number>();
  const selectorOwners = new Map(groups.flatMap((group) => group.occurrences.flatMap((row) =>
    [row.sessionId, row.selector].filter((value): value is string => typeof value === 'string' && value.length > 0)
      .map((value) => [value, group.representative.sessionId] as const))));
  for (const child of hiddenChildren) {
    const rootSelector = parentKey(child.representative.sessionId);
    const parentId = selectorOwners.get(rootSelector) ?? rootSelector;
    childCounts.set(parentId, (childCounts.get(parentId) ?? 0) + 1);
  }
  const idAmbiguity = localWorkspaceCounts(groups);
  const sharedOffset = offsetLabel(options.now ?? Date.now());
  const deletedCount = ignored.get('deleted-in-client') ?? 0;
  const terminalWidth = Math.max(90, options.terminalWidth ?? 110);
  const notes: string[] = [];
  const rows = shown.map((group) => {
    let selector = selectorOf(group);
    if (!options.fullIds && Array.from(selector).length > ID_CAP) {
      notes.push(selector);
      selector = `see [${notes.length}]`;
    }
    return {
      group, selector,
      type: consoleType(group.representative),
      turns: group.promptCount === null ? '?' : String(group.promptCount),
      created: dateCell(group.createdTimestamp, options.referenceYear, sharedOffset),
      updated: dateCell(group.activityTimestamp, options.referenceYear, sharedOffset),
      location: selection.metadata.get(group.key)?.location.value ?? 'no-workspace',
    };
  });
  const headings = ['CREATED', 'UPDATED', 'TURNS', 'TYPE', 'ID/PREFIX', 'TITLE', 'LOCATION', 'STATUS'] as const;
  const idWidth = Math.max(10, ...rows.map((row) => Array.from(cleanCell(row.selector)).length));
  const createdWidth = Math.max(headings[0].length, ...rows.map((row) => row.created.length));
  const updatedWidth = Math.max(headings[1].length, ...rows.map((row) => row.updated.length));
  const turnsWidth = Math.max(headings[2].length, ...rows.map((row) => row.turns.length));
  const typeWidth = Math.max(headings[3].length, ...rows.map((row) => row.type.length));
  const statusWidth = 8;
  const titleWidth = Math.min(TITLE_CAP, Math.max(24, terminalWidth
    - (createdWidth + updatedWidth + turnsWidth + typeWidth + idWidth + statusWidth + 12 + 7 * 3)));
  const widths = [createdWidth, updatedWidth, turnsWidth, typeWidth, idWidth, titleWidth, 12, statusWidth];
  const duplicateCount = occurrences.length - groups.length;
  const dim = (text: string) => options.color ? `${DIM}${text}${UNDIM}` : text;
  const renderLine = (cells: readonly string[], dimRow = false) => {
    const line = cells.map((cell, index) => {
      const fitted = fit(cell, widths[index]!);
      return cell === '?' && !dimRow ? dim(fitted) : fitted;
    }).join(' | ');
    return dimRow ? dim(line) : line;
  };
  const scope = options.find ? ` matching "${options.find}"` : '';
  const limited = selection.limit === null ? '' : ` (${selection.limit === 25 && options.last25 ? 'newest 25' : `limit ${selection.limit}`})`;
  const lines = [
    listingScopeBanner(selection, options),
    options.showIgnored
      ? `Showing ${shown.length} of ${selection.matchingConversations} total conversations${scope} (${eligible.length} eligible before ignored filters)${limited}.`
      : `Showing ${shown.length} of ${selection.matchingConversations} eligible conversations${scope}${limited}.`,
    `${occurrences.length} source occurrences across ${groups.length} conversations; ${duplicateCount} duplicate ${duplicateCount === 1 ? 'occurrence' : 'occurrences'} merged.`,
    ...(hiddenChildren.length
      ? [`${hiddenChildren.length} sub-agent ${hiddenChildren.length === 1 ? 'chat' : 'chats'} not shown. Sub-agent conversations are included in the parent chat export. Pass --subagents to list them.`]
      : []),
    ...(!options.uncatalogued && !options.showIgnored && !options.hints?.length && options.sdkFolderDiscovery?.uncataloguedOneShotRuns
      ? [`${options.sdkFolderDiscovery.uncataloguedOneShotRuns} uncatalogued one-shot SDK runs hidden (${formatListingByteSize(options.sdkFolderDiscovery.uncataloguedOneShotBytes)}): not in any VS Code, Agent Host, CLI or app chat list; likely automated runs (prose checks, tool probes). Add --uncatalogued to show them.`]
      : []),
    ...(deletedCount > 0 && !options.showIgnored && !options.hints?.includes('deleted-in-client')
      ? [`${deletedCount} ${deletedCount === 1 ? 'chat' : 'chats'} deleted in VS Code ${deletedCount === 1 ? 'is' : 'are'} hidden. Add --show-ignored to show ${deletedCount === 1 ? 'it' : 'them'}.`]
      : []),
    ...(options.sdkFolderDiscovery?.emptyFolders
      ? [`${options.sdkFolderDiscovery.emptyFolders} SDK folders without events.jsonl were counted but not listed.`]
      : []),
    `Times are local (${sharedOffset}). A different offset is appended, for example 0722-11:26-4h.`,
    'TURNS = user prompts. With child chats: add delegated prompts and one delegation per child.',
    '',
    renderLine(headings),
    renderLine(widths.map((width) => '-'.repeat(width))),
  ];
  for (const { group, created, updated, selector, type, turns, location } of rows) {
    const session = group.representative;
    const suggestedSelector = ids.get(group.key) ?? session.sessionId;
    const selectorStatus = session.provider === 'local'
      && ((idAmbiguity.get(session.sessionId) ?? 0) > 1 || suggestedSelector.endsWith('.jsonl'))
      ? '📁'
      : group.childWarnings > 0
        ? `⚠️ +${group.childWarnings}`
        : group.visibility.status === 'hidden'
          ? group.visibility.reason === 'ambiguous' ? '⚠️' : '⏭'
          : session.backing.status === 'verified'
            ? '✅'
            : session.backing.status === 'unsupported' ? '❌' : '❓';
    const children = childCounts.get(session.sessionId) ?? 0;
    const cleanupCodes = [...new Set(group.occurrences.flatMap((row) => row.cleanupHints?.map((hint) => hint.code) ?? []))];
    const cleanupMarker = cleanupCodes.length ? ` [cleanup: ${cleanupCodes.join(',')}]` : '';
    const rich = selection.metadata.get(group.key)!;
    const seen = rich.seenInWorkspaces.value ?? 0;
    const title = `${session.cloud ? `☁ ${session.title || '(untitled)'} · conversation on GitHub · not stored locally`
      : session.title || '(untitled)'}${session.archived ? ' [archived]' : ''}${cleanupMarker}${children ? ` (+${children} sub)` : ''}${seen > 1 ? ` · seen in ${seen} workspaces` : ''}`;
    lines.push(renderLine([
      created,
      updated,
      turns,
      type,
      selector,
      title,
      location,
      selectorStatus,
    ], session.backing.status !== 'verified' || group.visibility.status === 'hidden'));
  }
  notes.forEach((note, index) => lines.push(`[${index + 1}] ${note}`));
  for (const group of shown.filter((item) => item.representative.execution === 'cloud')) {
    const rich = selection.metadata.get(group.key)!;
    lines.push(`☁ cloud · conversation on GitHub · not stored locally · seen in ${rich.seenInWorkspaces.value ?? 1} workspaces · ${cleanCell(group.representative.title)}`);
  }
  for (const group of shown.filter((item) => item.representative.execution !== 'cloud')) {
    const rich = selection.metadata.get(group.key)!;
    if ((rich.seenInWorkspaces.value ?? 0) > 1)
      lines.push(`Merged references · seen in ${rich.seenInWorkspaces.value} workspaces · ${cleanCell(group.representative.title)}`);
  }
  for (const group of shown) {
    const mainFolder = selection.metadata.get(group.key)?.mainFolderHint.value;
    if (mainFolder)
      lines.push(`Main folder hint · ${shortHintTitle(group.representative.title || '(untitled)')} · ${mainFolder}`);
  }
  const appSelectors = new Map<string, string>();
  for (const group of shown) {
    const app = group.occurrences.find((row) => row.route === 'app-catalog' && row.selector?.startsWith('copilot-app:/'));
    if (app?.selector)
      appSelectors.set(ids.get(group.key) ?? app.sessionId, app.selector);
  }
  for (const [prefix, selector] of appSelectors)
    lines.push(`App exact selector (${prefix}): ${selector}`);
  if (options.exportable === false) {
    for (const group of shown)
      lines.push(`Not exportable: ${cleanCell(group.representative.title || group.representative.sessionId)} - ${listingConversationExportability(group).reason}`);
  }
  if (shown.length === 0)
    lines.push('(no conversations to show)');
  const ambiguousChildren = groups.filter((group) =>
    group.visibility.status === 'hidden' && group.visibility.reason === 'ambiguous'
    && group.representative.sessionId.includes('#subagent/')).length;
  const ignoredSummary = [...ignored.entries()].flatMap(([reason, count]) => {
    if (reason === 'deleted-in-client')
      return [];
    if (reason === 'uncatalogued-one-shot' && (options.uncatalogued || options.showIgnored || options.hints?.length))
      return [];
    if (reason === 'fix')
      return [`${count} ${count === 1 ? 'chat with a title' : 'chats with titles'} starting with /fix`];
    if (reason === 'ambiguous') {
      const otherCount = count - ambiguousChildren;
      return [
        ...(otherCount > 0 ? [`${otherCount} ${otherCount === 1 ? 'entry' : 'entries'} with unresolved identity or scope`] : []),
        ...(ambiguousChildren > 0 ? [`${ambiguousChildren} ambiguous child scope${ambiguousChildren === 1 ? '' : 's'}`] : []),
      ];
    }
    return [`${count} ${reason}`];
  }).join(', ');
  ignoredSummary && lines.push(`Ignored by default: ${ignoredSummary}.`);
  ambiguousChildren > 0 && lines.push('⚠️ Verified parent conversations remain listed; ambiguous child scopes are hidden.');
  const diagnostics = diagnosticCounts(occurrences, options.diagnostics);
  const warningParts = [
    diagnostics.issues > 0 ? `${diagnostics.issues} distinct source issue(s)` : '',
    diagnostics.identityWarnings > 0 ? `${diagnostics.identityWarnings} identity warning(s)` : '',
    diagnostics.scopeWarnings > 0 ? `${diagnostics.scopeWarnings} child-scope warning(s)` : '',
  ].filter(Boolean);
  warningParts.length > 0 && lines.push(`Warnings: ${warningParts.join(', ')}. Detailed storage paths are omitted.`);
  lines.push('Types: VS Code chat, VS Code Agent Host chat, Copilot CLI session, Copilot app + item kind, Sub-agent. Filters and selectors keep their existing internal tokens.');
  lines.push('Status: ✅ verified, ❓ unresolved, ❌ unsupported, ⚠ +N = N ambiguous child scopes (parent still works), 📁 exact Local path, ⏭ ignored.');
  lines.push('A ? in a date or prompt count means unknown, not zero.');
  options.referenceYear !== undefined && lines.push(`Year ${options.referenceYear} is omitted from matching dates; other years use YYMMDD.`);
  lines.push('New Chat rows with unknown creation and prompt count are hidden by default; use --show-ignored to include them.');
  lines.push('ID/PREFIX is copy-ready except for -. ❓ means no verified source. Copilot app exact selectors appear below the table and in HTML. 📁 means an exact .jsonl path is required.');
  const root = occurrences[0]?.provenance.userDataRoot;
  const rootArgument = root ? ` --user-data-root "${root}"` : ' --user-data-root <path>';
  lines.push('', `Export: copilot-chat-export <ID/PREFIX> [outputPath]${rootArgument}`);
  lines.push(`Export the current Local chat: copilot-chat-export --current [outputPath]${rootArgument}`);
  return lines.join('\n');
}
