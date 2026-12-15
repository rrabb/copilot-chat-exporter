import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { spawnSync } from 'node:child_process';
import { formatSessionListing, formatSessionListingHtml } from '../src/session/listing.ts';
import { dateCell, groupOccurrences, offsetLabel, shortIds } from '../src/session/listing-model.ts';
import { listingScopeBanner, selectListingSessions } from '../src/session/listing-selection.ts';
import { LISTING_CSV_COLUMNS, LISTING_JSON_FORMAT_VERSION, LISTING_JSON_STABLE_FIELDS, formatListingCsv, formatListingJson, listingConversationOutputs } from '../src/session/listing-output.ts';
import type { SessionOccurrence } from '../src/session/sources.ts';
import type { ListingConversationOutput } from '../src/session/listing-output.ts';
import { detailedEvidence } from './detailed-listing-fixture.ts';
import { LISTING_GROUP_CSV_COLUMNS, formatListingGroups, formatListingGroupsJson, listingWorkspaceGroups } from '../src/session/listing-groups.ts';
import { listingMetadata } from '../src/session/listing-metadata.ts';

function localOccurrence (
  id: string,
  overrides: Partial<SessionOccurrence> = {},
): SessionOccurrence {
  const provenance = { userDataRoot: 'C:\\Code', workspaceStoragePath: `C:\\Code\\User\\workspaceStorage\\${id}` };
  return {
    occurrenceId: id,
    provider: 'local',
    sessionId: id,
    title: `Session ${id}`,
    titleSource: 'journal',
    activityTimestamp: Date.UTC(2026, 9, 8),
    activitySource: 'journal',
    createdTimestamp: Date.UTC(2026, 9, 1),
    promptCount: 4,
    provenance,
    localJournalPath: `${provenance.workspaceStoragePath}\\chatSessions\\${id}.jsonl`,
    backing: {
      status: 'verified',
      source: {
        kind: 'local-journal', sessionId: id, path: `${provenance.workspaceStoragePath}\\chatSessions\\${id}.jsonl`,
        schemaVersion: 3, sha256: id, provenance,
      },
    },
    visibility: { status: 'included' },
    diagnostics: [],
    ...overrides,
  };
}

test('Local listing selectors use an exact path when an SDK alias shares the full ID', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const local = localOccurrence(id);
  const sdk: SessionOccurrence = {
    ...local,
    occurrenceId: 'sdk',
    provider: 'agent-host',
    sessionId: `agent-host-copilotcli:/${id}`,
    localJournalPath: undefined,
    backing: {
      status: 'verified',
      source: {
        kind: 'sdk-events',
        provider: 'agent-host',
        sessionId: id,
        path: 'C:\\copilot\\session-state\\id\\events.jsonl',
        schemaVersion: 1,
        producer: 'test',
        scope: { kind: 'main' },
        chatIdentity: `agent-host-copilotcli:/${id}`,
        provenance: local.provenance,
        identityEvidence: [],
        identityWarnings: [],
        scopeWarnings: [],
        sha256: 'sdk',
      },
    },
  };
  const groups = groupOccurrences([local, sdk]);
  const ids = shortIds(groups);
  const localGroup = groups.find((group) => group.representative.provider === 'local')!;
  const sdkGroup = groups.find((group) => group.representative.provider === 'agent-host')!;
  assert.equal(ids.get(localGroup.key), local.localJournalPath);
  assert.equal(ids.get(sdkGroup.key), sdk.sessionId);
});

test('duplicate Local IDs show the exact path for each conversation group', () => {
  const id = '22222222-2222-4333-8444-555555555555';
  const first = localOccurrence(id, { occurrenceId: 'first' });
  const second = localOccurrence(id, {
    occurrenceId: 'second',
    localJournalPath: 'C:\\Code\\User\\workspaceStorage\\other\\chatSessions\\22222222-2222-4333-8444-555555555555.jsonl',
    backing: {
      status: 'verified',
      source: {
        kind: 'local-journal',
        sessionId: id,
        path: 'C:\\Code\\User\\workspaceStorage\\other\\chatSessions\\22222222-2222-4333-8444-555555555555.jsonl',
        schemaVersion: 3,
        sha256: 'different',
        provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\User\\workspaceStorage\\other' },
      },
    },
  });
  const groups = groupOccurrences([first, second]);
  const ids = shortIds(groups);
  assert.equal(ids.size, 2);
  assert.deepEqual(new Set(groups.map((group) => ids.get(group.key))), new Set([
    first.localJournalPath, second.localJournalPath,
  ]));
});

test('terminal sub-agent rows print an exact child selector instead of a parent prefix', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const parent = localOccurrence(id, {
    provider: 'agent-host',
    localJournalPath: undefined,
    sessionId: `agent-host-copilotcli:/${id}`,
    backing: { status: 'verified', source: {
      kind: 'sdk-events', provider: 'agent-host', sessionId: id, path: 'C:\\sdk\\events.jsonl',
      schemaVersion: 1, producer: 'test', scope: { kind: 'main' }, chatIdentity: `agent-host-copilotcli:/${id}`,
      provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\w' },
      identityEvidence: [], identityWarnings: [], scopeWarnings: [], sha256: 'sdk',
    } },
  });
  const child: SessionOccurrence = {
    ...parent,
    occurrenceId: 'child',
    title: 'Child row',
    sessionId: `${parent.sessionId}#subagent/call_one`,
    selector: parent.sessionId,
    parentOccurrenceId: parent.occurrenceId,
    backing: { status: 'verified', source: {
      kind: 'sdk-events', provider: 'agent-host', sessionId: id, path: 'C:\\sdk\\events.jsonl',
      schemaVersion: 1, producer: 'test', scope: {
        kind: 'subagent', agentId: 'child-agent', parentToolCallId: 'call_one', evidenceRecordIds: ['binding'],
      }, chatIdentity: parent.sessionId, provenance: parent.provenance,
      identityEvidence: [], identityWarnings: [], scopeWarnings: [], sha256: 'sdk',
    } },
  };
  const listing = formatSessionListing([parent, child], { subagents: true });

  assert.ok(listing.includes(child.sessionId));
  assert.match(listing, /\[\d+\] agent-host-copilotcli:\/11111111-2222-4333-8444-555555555555#subagent\/call_one/u);
});

test('listing filters ignored entries, groups exact duplicate journals, and summarizes counts', () => {
  const first = localOccurrence('duplicate', {
    occurrenceId: 'duplicate-a',
    title: 'Safe title\nInjected console row',
  });
  const duplicate = localOccurrence('duplicate', {
    occurrenceId: 'duplicate-b',
    provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\User\\workspaceStorage\\other' },
    backing: {
      status: 'verified',
      source: {
        kind: 'local-journal', sessionId: 'duplicate', path: 'C:\\Code\\other.jsonl',
        schemaVersion: 3, sha256: 'duplicate',
        provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\User\\workspaceStorage\\other' },
      },
    },
  });
  const fix = localOccurrence('fix', {
    title: '/fix improve the test',
    visibility: { status: 'hidden', reason: 'fix' },
  });
  const ambiguous = localOccurrence('ambiguous', {
    provider: 'agent-host',
    backing: { status: 'unresolved', reason: 'ambiguous identity' },
    visibility: { status: 'hidden', reason: 'ambiguous' },
    diagnostics: [{ path: 'private-storage-path', category: 'ambiguous', description: 'ambiguous identity' }],
  });
  const ambiguousChild = localOccurrence('parent#subagent/task', {
    provider: 'agent-host',
    backing: { status: 'unresolved', reason: 'ambiguous child scope' },
    visibility: { status: 'hidden', reason: 'ambiguous' },
  });
  const unavailable = localOccurrence('unavailable', {
    provider: 'copilot-cli',
    backing: { status: 'unresolved', reason: 'events are missing' },
  });
  const occurrences = [first, duplicate, fix, ambiguous, ambiguousChild, unavailable];
  const listing = formatSessionListing(occurrences, { terminalWidth: 150 });

  assert.match(listing, /Showing 2 of 2 eligible conversations/);
  assert.match(listing, /6 source occurrences across 5 conversations; 1 duplicate occurrence merged/);
  assert.match(listing, /seen in 2 workspaces/u);
  assert.match(listing, /1 chat with a title starting with \/fix/);
  assert.match(listing, /1 entry with unresolved identity or scope/);
  assert.match(listing, /1 ambiguous child scope/);
  assert.match(listing, /\d{6}-\d{2}:\d{2}(?:[+-][\d:]+h?)?\s+\|\s+\d{6}-\d{2}:\d{2}(?:[+-][\d:]+h?)?\s+\|\s+4/);
  assert.match(listing, /Safe title Injected console row/);
  assert.doesNotMatch(listing, /Injected console row\s+\n/);
  assert.doesNotMatch(listing, /private-storage-path/);
  assert.match(listing, /events are missing|unresolved/);
  assert.match(listing, /CREATED/);
  assert.match(listing, /Times are local \(UTC[+-]\d+(?:h|:\d{2})\)\. A different offset is appended/);
  assert.match(listing, /Copilot CLI session/);
  assert.doesNotMatch(listing, /cli-agt/);
  assert.match(listing, /❓/);

  const all = formatSessionListing(occurrences, { showIgnored: true, subagents: true });
  assert.match(all, /Showing 5 of 5 total conversations \(2 eligible before ignored filters\)/);
  assert.match(all, /⚠️/);
  assert.match(all, /1 ambiguous child scope/);
});

test('console listing hides sub-agents with a count, filters with find and dims only with color', () => {
  const parent = localOccurrence('agent-host-copilotcli:/parent', {
    title: 'Parent chat', provider: 'agent-host',
    backing: { status: 'unresolved', reason: 'missing SDK backing' },
  });
  const child = localOccurrence('agent-host-copilotcli:/parent#subagent/child', {
    title: 'Child chat', provider: 'agent-host',
    backing: { status: 'unresolved', reason: 'missing SDK backing' },
  });
  const other = localOccurrence('99999999-9999-4999-8999-999999999999', { title: 'Other topic' });
  const options = { showIgnored: true };

  const listing = formatSessionListing([parent, child, other], options);
  assert.match(listing, /1 sub-agent chat not shown\. Sub-agent conversations are included in the parent chat export\. Pass --subagents to list them\./);
  assert.match(listing, /Parent chat \(\+1 sub\)/);
  assert.doesNotMatch(listing, /Child chat/);
  assert.doesNotMatch(listing, /\u001b\[2m/);
  assert.match(formatSessionListing([parent, child, other], { ...options, subagents: true }), /Child chat/);

  const found = formatSessionListing([parent, child, other], { ...options, find: 'OTHER' });
  assert.match(found, /Other topic/);
  assert.doesNotMatch(found, /Parent chat/);

  assert.match(formatSessionListing([parent, child, other], { ...options, color: true }), /\u001b\[2m/);
});

test('terminal and basic HTML reuse prompt and workspace metadata for discovery', () => {
  const session = localOccurrence('11111111-2222-4333-8444-555555555555', {
    title: 'Unhelpful title',
    provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\hash',
      workspaceIdentity: { kind: 'folder', uri: 'file:///C:/private/searchable-project' } },
  });
  const evidence = new Map([[session.occurrenceId, detailedEvidence({ turns: [{
    id: 'prompt', prompt: 'Find the hidden adapter behavior', role: 'human', timestamp: 1700000000000,
    selectedModel: null, models: [], auto: false, effort: null, responsePresent: false,
    canceled: false, error: false, files: [],
  }] })]]);

  const rich = listingMetadata(groupOccurrences([session])[0]!, evidence);
  assert.deepEqual(rich.branch, { value: null, source: null, confidence: 'unknown' });
  assert.equal(rich.firstPrompt.confidence, 'recorded');
  assert.match(rich.firstPrompt.source!, /chatSessions/);
  assert.equal(rich.eventLogBytes.value, 500);
  const terminal = formatSessionListing([session], { find: 'searchable-project' }, evidence);
  assert.match(terminal, /Unhelpful title/);
  assert.match(formatSessionListing([session], { find: 'hidden adapter' }, evidence), /Unhelpful title/);
  const html = formatSessionListingHtml([session], {}, '2026-10-08T20:00:00.000Z', evidence);
  assert.match(html, /<strong>First:<\/strong> Find the hidden adapter behavior/);
  assert.match(html, /placeholder="Title, first prompt, workspace, ID, type, status"/);
});

test('console listing explains external provider references', () => {
  const external = localOccurrence('external', {
    provider: 'external',
    backing: { status: 'unsupported', reason: 'external provider' },
  });
  const listing = formatSessionListing([external]);

  assert.match(listing, /External/);
  assert.match(listing, /Types: VS Code chat, VS Code Agent Host chat, Copilot CLI session, Copilot app \+ item kind, Sub-agent/);
  assert.match(listing, /❌/);
});

test('console dates use local time and include the timestamp UTC offset', () => {
  const timestamp = Date.UTC(2026, 10, 4, 1, 2);
  const date = new Date(timestamp);
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const offsetHours = String(Math.floor(Math.abs(offsetMinutes) / 60));
  const offsetRemainder = String(Math.abs(offsetMinutes) % 60).padStart(2, '0');
  const offset = offsetRemainder === '00' ? `${offsetHours}h` : `${offsetHours}:${offsetRemainder}`;
  const localDate = [
    String(date.getFullYear() % 100).padStart(2, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('');
  const localTime = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

  assert.equal(dateCell(timestamp), `${localDate}-${localTime}${sign}${offset}`);
  assert.equal(dateCell(timestamp, date.getFullYear()), `${localDate.slice(2)}-${localTime}${sign}${offset}`);
  assert.equal(dateCell(null), '?');
  assert.throws(() => dateCell(Number.MAX_VALUE), /outside the supported date range/u);
});

test('console dates keep other years and use the supplied local reference year', () => {
  for (const year of [2025, 2026, 2027]) {
    const timestamp = new Date(year, 10, 2, 16, 48).getTime();
    const expectedDate = year === 2026 ? '1102' : `${String(year).slice(2)}1102`;
    assert.ok(dateCell(timestamp, 2026).startsWith(`${expectedDate}-16:48`));
    assert.ok(dateCell(timestamp).startsWith(`${String(year).slice(2)}1102-16:48`));
  }
});

test('console dates handle daylight saving, fractional offsets and local year boundaries', () => {
  const cases = [
    { zone: 'UTC', timestamp: '2026-11-02T16:48:00Z', expected: '1102-16:48+0h' },
    { zone: 'America/New_York', timestamp: '2026-07-02T20:48:00Z', expected: '0702-16:48-4h' },
    { zone: 'America/New_York', timestamp: '2026-11-02T21:48:00Z', expected: '1102-16:48-5h' },
    { zone: 'America/New_York', timestamp: '2026-01-01T00:30:00Z', expected: '251231-19:30-5h' },
    { zone: 'Asia/Kolkata', timestamp: '2026-11-02T16:48:00Z', expected: '1102-22:18+5:30' },
    { zone: 'Asia/Kathmandu', timestamp: '2026-11-02T16:48:00Z', expected: '1102-22:33+5:45' },
    { zone: 'America/St_Johns', timestamp: '2026-11-02T16:48:00Z', expected: '1102-13:18-3:30' },
  ];
  const moduleUrl = new URL('../src/session/listing-model.ts', import.meta.url).href;
  for (const { zone, timestamp, expected } of cases) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { dateCell } from ${JSON.stringify(moduleUrl)}; console.log(dateCell(Date.parse(${JSON.stringify(timestamp)}), 2026));`,
    ], { env: { ...process.env, TZ: zone }, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected, `${zone}, ${timestamp}`);
  }
});

test('compact console dates reclaim column space without clipping dates or short titles', () => {
  const timestamp = new Date(2026, 10, 2, 16, 48).getTime();
  const title = 'A readable thirty-letter title';
  const listing = formatSessionListing([localOccurrence('compact', {
    title, createdTimestamp: timestamp, activityTimestamp: timestamp,
  })], { referenceYear: 2026, terminalWidth: 140 });
  const lines = listing.split('\n');
  const header = lines.findIndex((line) => line.startsWith('CREATED'));
  assert.ok(header >= 0);
  const rows = lines.slice(header, header + 3);
  assert.equal(rows.length, 3);
  for (const row of rows)
    assert.equal(Array.from(row).length, 140);
  const cells = rows[2]!.split(' | ');
  assert.equal(cells[0]!.trim(), dateCell(timestamp, 2026, offsetLabel(timestamp)));
  assert.equal(cells[1]!.trim(), dateCell(timestamp, 2026, offsetLabel(timestamp)));
  assert.equal(cells[5]!.trim(), title);
  assert.match(listing, /Year 2026 is omitted/);
  assert.doesNotMatch(formatSessionListing([]), /Year \d+ is omitted/);
});

test('--show-ignored restores New Chat rows hidden for unknown creation and prompts', () => {
  const placeholder = localOccurrence('placeholder', {
    title: 'New Chat',
    createdTimestamp: null,
    promptCount: null,
    visibility: { status: 'hidden', reason: 'new-chat-unknown' },
  });
  const listing = formatSessionListing([placeholder], { showIgnored: true });

  assert.match(listing, /New Chat/);
  assert.match(listing, /⏭/);
  assert.match(listing, /\?\s+\|\s+\d{6}-\d{2}:\d{2}/);
  assert.match(listing, /Showing 1 of 1 total conversations/);
});

test('--last25 limits the newest conversations after grouping and filtering', () => {
  const sessions = Array.from({ length: 30 }, (_, index) => localOccurrence(`session-${index}`, {
    activityTimestamp: Date.UTC(2026, 9, index + 1),
  }));
  const listing = formatSessionListing(sessions, { last25: true });

  assert.match(listing, /Showing 25 of 30 eligible conversations \(newest 25\)/);
  assert.match(listing, /session-29/);
  assert.doesNotMatch(listing, /session-0\s/);
});

test('--full-ids prints complete IDs while compact output shows a unique UUID prefix', () => {
  const id = 'abcdef12-0000-4000-8000-000000000001';
  const session = localOccurrence(id);
  const compact = formatSessionListing([session]);
  const full = formatSessionListing([session], { fullIds: true });

  assert.match(compact, /abcdef12\s+\|/);
  assert.doesNotMatch(compact, new RegExp(id));
  assert.ok(full.includes(id));
});

test('compact UUID prefixes lengthen with hex characters only when IDs collide', () => {
  const sessions = [
    localOccurrence('abcdef12-0000-4000-8000-000000000001'),
    localOccurrence('abcdef12-1000-4000-8000-000000000002'),
  ];
  const output = formatSessionListing(sessions);

  assert.match(output, /abcdef120\s+\|/);
  assert.match(output, /abcdef121\s+\|/);
  assert.match(output, /ID\/PREFIX/);
});

test('HTML uses local compact datetimes, bold prompts and complete linked workspace details', () => {
  const date = new Date(2026, 9, 8, 17, 58);
  const id = 'abcdef12-0000-4000-8000-000000000001';
  const session = localOccurrence(id);
  session.provenance.workspaceIdentity = { kind: 'folder', uri: 'file:///C:/Projects/My%20Project' };
  const html = formatSessionListingHtml([{ ...session, createdTimestamp: date.getTime() }], {}, date.toISOString());
  assert.match(html, /class="datetime" data-timestamp="\d+">261008_17:58<\/td>/);
  assert.match(html, /<strong>1<\/strong><span>conversations after merging duplicates<\/span>/);
  assert.match(html, /class="numeric"><strong>4<\/strong>/);
  assert.match(html, /font-family:"Arial Narrow",Arial,sans-serif;font-size:\.8rem/);
  assert.match(html, /Full session ID<\/dt><dd><code>abcdef12-0000-4000-8000-000000000001/);
  assert.match(html, /Workspace name \(URI basename\)<\/dt><dd>My Project/);
  assert.match(html, /Project \/ folder name<\/dt><dd>My Project/);
  assert.ok(html.includes(`href="${pathToFileURL(session.provenance.workspaceStoragePath).href}"`));
  assert.match(html, /href="file:\/\/\/C:\/Projects\/My%20Project"/);
  assert.match(html, /Journal JSONL/);
  assert.match(html, /Workspace ID \(storage hash\)/);
  assert.match(html, /Dates use the report generator's local time/);
});

test('HTML omits ignored sessions unless --show-ignored selects them', () => {
  const included = localOccurrence('visible');
  const ignored = localOccurrence('hidden', { title: 'Ignored unique title', visibility: { status: 'hidden', reason: 'fix' } });
  const html = formatSessionListingHtml([included, ignored], { last25: true });
  const main = html.split('<table id="sessions">')[1].split('</table>')[0];
  const bottom = html.split('<details class="guide" id="ignored-sessions">')[1];
  assert.doesNotMatch(main, /Ignored unique title/);
  assert.match(bottom, /Excluded conversations aren't embedded/u);
  assert.doesNotMatch(bottom, /Ignored unique title|Full session ID/u);
  assert.match(html, /href="#ignored-sessions"/);
  const all = formatSessionListingHtml([included, ignored], { showIgnored: true });
  assert.match(all.split('<table id="sessions">')[1].split('</table>')[0], /Ignored unique title/);
});

test('HTML controller is valid JavaScript and source text cannot terminate its script', () => {
  const html = formatSessionListingHtml([localOccurrence('test', { title: '</script><script>alert(1)</script>' })]);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)];
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new Script(scripts[0][1]));
  assert.doesNotMatch(scripts[0][1], /alert\(1\)/);
  assert.match(html, /&lt;\/script&gt;&lt;script&gt;alert\(1\)/);
});

test('basic HTML separates readable type labels from stable filter tokens and shows redacted source metadata', () => {
  const local = localOccurrence('local-source');
  const unknown = localOccurrence('catalog-item', {
    provider: 'unknown',
    sessionId: 'catalog-item',
    localJournalPath: undefined,
    backing: { status: 'unresolved', reason: 'catalog item has no backing' },
    storage: null,
    client: 'unknown',
    route: 'direct-path',
    itemKind: 'project',
    execution: 'cloud',
    itemId: 'private-item-secret',
    createdByClient: 'copilot-app',
  });
  const html = formatSessionListingHtml([local, unknown]);

  assert.match(html, /data-type="local"[\s\S]+class="type-badge">VS Code chat/);
  assert.match(html, /data-search="[^"]*\blocal\b[^"]*vs code chat[^"]*"/u);
  assert.match(html, /<option value="local">VS Code chat<\/option>/);
  const sourceCards = [...html.matchAll(/<h4>Source model<\/h4>([\s\S]*?)<\/dl><\/section>/gu)];
  assert.equal(sourceCards.length, 2);
  assert.deepEqual(sourceCards.map((card) => (card[1]!.match(/<dt>/gu) ?? []).length).sort(), [5, 6]);
  for (const card of sourceCards)
    assert.match(card[1]!, /Storage[\s\S]+Client[\s\S]+Route[\s\S]+Item kind[\s\S]+Execution/u);
  assert.match(html, /Catalog client<\/dt><dd><code>copilot-app<\/code>/);
  assert.doesNotMatch(html, /Last opened in client<\/dt>/u);
  assert.doesNotMatch(html, /Item ID<\/dt>|Exact selector<\/dt>|private-item-secret/u);
});

test('source panels span all table columns, provide grouped cards and unique accessible toggles', () => {
  const html = formatSessionListingHtml([
    localOccurrence('visible'),
    localOccurrence('ignored', { visibility: { status: 'hidden', reason: 'fix' } }),
  ], { showIgnored: true });
  const ids = [...html.matchAll(/<tr class="source-detail-row" id="([^"]+)"><td colspan="7">/gu)].map((match) => match[1]);
  assert.equal(ids.length, 2);
  assert.equal(new Set(ids).size, 2);
  for (const id of ids)
    assert.ok(html.includes(`aria-controls="${id}" hidden>Why / source</button>`));
  assert.match(html, /<h4>Conversation identity<\/h4>/);
  assert.match(html, /<h4>Workspace \/ project<\/h4>/);
  assert.match(html, /<h4>Files \/ locations<\/h4>/);
  assert.match(html, /<details class="row-details"><summary>Why \/ source:/);
  assert.match(html, /source-detail-row \.row-details\{max-width:none/);
});

test('listing exposes chat type, explains status and marks duplicate Local IDs as path-required', () => {
  const id = 'abcdef12-0000-4000-8000-000000000001';
  const first = localOccurrence(id, {
    occurrenceId: 'first-copy',
    provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\workspace-one' },
  });

  test('offline HTML links to an escaped collapsible storage/status guide and provides filters and charts', () => {
    const session = localOccurrence('abcdef12-0000-4000-8000-000000000001', {
      title: '<img src=x onerror=alert(1)>',
    });
    const html = formatSessionListingHtml([session], {}, '2026-10-08T20:00:00.000Z');

    assert.match(html, /href="#storage-guide"/);
    assert.match(html, /<details class="guide" id="storage-guide">/);
    assert.match(html, /workspaceStorage\/&lt;workspace-hash&gt;\//);
    assert.match(html, /state\.vscdb/);
    assert.match(html, /chatSessions\/&lt;session-id&gt;\.jsonl/);
    assert.match(html, /Unknown is not zero/);
    assert.match(html, /path required/);
    assert.match(html, /ambiguous · 🟠 ❓/);
    assert.match(html, /id="search"/);
    assert.match(html, /data-sort="created"/);
    assert.match(html, /class="bar"/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/);
    assert.doesNotMatch(html, /https?:\/\//);
  });
  const second = localOccurrence(id, {
    occurrenceId: 'second-copy',
    provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\workspace-two' },
  });
  const agent = localOccurrence('agent-host-copilotcli:/agent', {
    provider: 'agent-host',
    backing: { status: 'unresolved', reason: 'missing SDK backing' },
  });
  const subagent = localOccurrence('parent#subagent/child', {
    provider: 'agent-host',
    backing: {
      status: 'verified',
      source: {
        kind: 'sdk-events', provider: 'agent-host', sessionId: 'sdk-child',
        path: 'C:\\Code\\events.jsonl', schemaVersion: 1, producer: null,
        scope: { kind: 'subagent', agentId: 'child', parentToolCallId: 'tool-call', evidenceRecordIds: ['event-1'] },
        chatIdentity: 'agent-host-copilotcli:/agent', provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\workspace' },
        identityEvidence: [], identityWarnings: [], scopeWarnings: [], sha256: 'digest',
      },
    },
  });
  const listing = formatSessionListing([first, second, agent, subagent], { subagents: true });

  assert.match(listing, /VS Code chat\s+\|\s+abcdef12\s+\|\s+Session/);
  assert.match(listing, /VS Code Agent Host chat\s+\|/);
  assert.match(listing, /Sub-agent\s+\|/);
  assert.match(listing, /📁/);
  assert.match(listing, /✅ verified/);
  assert.match(listing, /❓ unresolved/);
  assert.match(listing, /⚠ \+N = N ambiguous child scopes/);
});

test('console titles are capped at 90 characters on wide terminals', () => {
  const title = 'x'.repeat(120);
  const listing = formatSessionListing([localOccurrence('wide-title', { title })], {
    terminalWidth: 300,
  });
  const row = listing.split('\n').find((line) => line.includes('x'.repeat(10)))!;
  const titleCell = row.split(' | ')[5]!;
  assert.equal(Array.from(titleCell).length, 90);
  assert.match(titleCell, /…\s*$/u);
});


test('date filters use inclusive local calendar days and exclude unknown dates', () => {
  const start = localOccurrence('start', { activityTimestamp: new Date(2026, 11, 1, 0, 0, 0).getTime() });
  const end = localOccurrence('end', { activityTimestamp: new Date(2026, 11, 8, 23, 59, 59, 999).getTime() });
  const late = localOccurrence('late', { activityTimestamp: new Date(2026, 11, 9, 0, 0, 0).getTime() });
  const unknown = localOccurrence('unknown', { activityTimestamp: null, activitySource: 'unknown' });
  const selection = selectListingSessions([start, end, late, unknown], {
    since: '2026-12-01', until: '2026-12-08', dateField: 'updated', now: Date.UTC(2026, 11, 8),
  });
  assert.deepEqual(selection.selectedGroups.map((group) => group.representative.sessionId), ['end', 'start']);
  assert.equal(selection.matchingConversations, 2);
});

test('past is rolling from now and created uses its own date field', () => {
  const now = new Date(2026, 11, 8, 12).getTime();
  const recent = localOccurrence('recent', {
    createdTimestamp: now - 11 * 3_600_000,
    activityTimestamp: now - 2 * 3_600_000,
  });
  const oldCreated = localOccurrence('old-created', {
    createdTimestamp: now - 30 * 3_600_000,
    activityTimestamp: now - 30 * 60_000,
  });
  const updated = selectListingSessions([recent, oldCreated], { past: '12h', now });
  assert.deepEqual(updated.selectedGroups.map((group) => group.representative.sessionId), ['old-created', 'recent']);
  const created = selectListingSessions([recent, oldCreated], { past: '12h', dateField: 'created', now });
  assert.deepEqual(created.selectedGroups.map((group) => group.representative.sessionId), ['recent']);
});

test('limit applies after client and kind filters and grouping duplicates', () => {
  const first = localOccurrence('same', { occurrenceId: 'one', client: 'vscode', itemKind: 'chat', activityTimestamp: 30 });
  const duplicate = { ...first, occurrenceId: 'two', provenance: { ...first.provenance, workspaceStoragePath: 'C:\\Other' } };
  const second = localOccurrence('newer', { client: 'copilot-app', itemKind: 'project', activityTimestamp: 40 });
  const third = localOccurrence('older', { client: 'vscode', itemKind: 'chat', activityTimestamp: 20 });
  const selected = selectListingSessions([first, duplicate, second, third], {
    clients: ['vscode'], kinds: ['chat'], limit: 1,
  });
  assert.deepEqual(selected.selectedGroups.map((group) => group.representative.sessionId), ['same']);
  assert.equal(selected.inventoryOccurrences, 4);
  assert.equal(selected.matchingConversations, 2);
  assert.equal(selected.selectedConversations, 1);
});

test('selector uniqueness uses the complete inventory outside the selected subset', () => {
  const newer = localOccurrence('abcdef12-0000-4000-8000-000000000001', { activityTimestamp: 20 });
  const excluded = localOccurrence('abcdef12-1000-4000-8000-000000000002', { activityTimestamp: 10 });
  const selection = selectListingSessions([newer, excluded], { limit: 1 });
  assert.equal(selection.selectedGroups.length, 1);
  assert.equal(selection.ids.get(selection.selectedGroups[0]!.key), 'abcdef120');
});

test('client and kind aliases are case-insensitive and scope banner names the selection', () => {
  const local = localOccurrence('local', { client: 'vscode', itemKind: 'chat', activityTimestamp: new Date(2026, 11, 8, 16, 40).getTime() });
  const host = localOccurrence('host:/id', {
    provider: 'agent-host', client: 'vscode', itemKind: 'agent-session',
    activityTimestamp: new Date(2026, 11, 1, 9, 15).getTime(),
  });
  const selected = selectListingSessions([host, local], { clients: ['VSCODE-AGENT-HOST'], kinds: ['AGENT-SESSION'], limit: 50 });
  const banner = listingScopeBanner(selected, { clients: ['vscode-agent-host'], kinds: ['agent-session'], limit: 50 });
  assert.equal(selected.selectedGroups.length, 1);
  assert.match(banner, /all 1 conversations · 0 B \(1 unknown\) · 1201-09:15 to 1201-09:15/u);
  assert.match(banner, /client: vscode-agent-host/u);
  assert.match(banner, /kind: agent-session/u);
});

test('HTML embeds only selected conversations', () => {
  const selected = localOccurrence('selected', { title: 'Selected title', activityTimestamp: 20 });
  const excluded = localOccurrence('excluded', { title: 'Excluded title', activityTimestamp: 10 });
  const html = formatSessionListingHtml([selected, excluded], { limit: 1 });
  assert.match(html, /Selected title/u);
  assert.doesNotMatch(html, /Excluded title/u);
});


test('workspace matching uses normalized workspace, project and branch values and excludes unknown rows', () => {
  const workspace = localOccurrence('workspace', {
    provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\User\\workspaceStorage\\workspace',
      workspaceIdentity: { kind: 'folder', uri: 'file:///C:/Projects/Copilot-Chat-Exporter' } },
  });
  const project = localOccurrence('project', { title: 'Project row', provider: 'copilot-app', route: 'app-catalog',
    backing: { status: 'unresolved', reason: 'catalog item has no backing' },
    appCatalog: { databasePath: 'C:\\data.db', sessionType: 'chat', archived: false, archivedAt: null,
      createdAt: null, updatedAt: null, parentId: null,
      workspaces: [{ id: 'w', projectId: 'p', projectName: 'Exporter-Core', workspaceName: 'Exporter workspace',
        path: 'C:\\Projects\\Exporter', branch: 'agents/feature-work' }] },
  });
  const unknown = localOccurrence('unknown-workspace', {
    title: 'Unknown row', provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\User\\workspaceStorage\\unknown' },
  });
  const evidence = new Map([
    [workspace.occurrenceId, detailedEvidence({ context: [
      { field: 'git_root', value: 'C:\\src\\Exporter-Repository', source: 'workspace.yaml' },
      { field: 'branch', value: 'agents/WORKSPACE-branch', source: 'workspace.yaml' },
    ] })],
  ]);
  for (const query of ['copilot-chat-exporter', 'exporter-repository', 'workspace-branch']) {
    const selection = selectListingSessions([workspace, project, unknown], { workspaces: [query.toUpperCase()] }, evidence);
    assert.deepEqual(selection.selectedGroups.map((group) => group.representative.sessionId), ['workspace']);
  }
  const projectSelection = selectListingSessions([workspace, project, unknown], { workspaces: ['exporter-core', 'feature-work'] }, evidence);
  assert.deepEqual(projectSelection.selectedGroups.map((group) => group.representative.sessionId), ['project']);
});

test('size filters sum unique conversation backings and unknown sizes never match', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const first = localOccurrence(id, { occurrenceId: 'first' });
  const second = localOccurrence(id, {
    occurrenceId: 'second',
    localJournalPath: 'C:\\Other\\same.jsonl',
    provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Other' },
    backing: { status: 'verified', source: {
      kind: 'local-journal', sessionId: id, path: 'C:\\Other\\same.jsonl', schemaVersion: 3, sha256: id,
      provenance: { userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Other' },
    } },
  });
  const unknown = localOccurrence('unknown-size');
  const evidence = new Map([
    [first.occurrenceId, detailedEvidence({ bytes: 1024 })],
    [second.occurrenceId, detailedEvidence({ bytes: 1536 })],
  ]);
  const selection = selectListingSessions([first, second, unknown], { minSize: '2.5KB' }, evidence);
  assert.equal(selection.selectedGroups.length, 1);
  assert.equal(selection.sizes.get(selection.selectedGroups[0]!.key)?.bytes, 2560);
  assert.equal(selection.sizes.get(selection.selectedGroups[0]!.key)?.complete, true);
  assert.equal(selectListingSessions([first, second, unknown], { maxSize: '1KB' }, evidence).selectedGroups.length, 0);
});

test('exportability split follows exact selectors and scope banner names every added filter', () => {
  const ready = localOccurrence('ready', { title: 'Ready chat', activityTimestamp: 20 });
  const appOnly = localOccurrence('app-only', {
    title: 'App-only chat', provider: 'copilot-app', route: 'app-catalog', execution: 'cloud', activityTimestamp: 10,
    backing: { status: 'unresolved', reason: 'catalog item has no backing' },
  });
  const exportable = selectListingSessions([ready, appOnly], { exportable: true });
  const notExportable = selectListingSessions([ready, appOnly], { exportable: false });
  assert.deepEqual(exportable.selectedGroups.map((group) => group.representative.sessionId), ['ready']);
  assert.deepEqual(notExportable.selectedGroups.map((group) => group.representative.sessionId), ['app-only']);
  const banner = listingScopeBanner(notExportable, {
    workspaces: ['alpha'], minSize: '500KB', maxSize: '10MB', exportable: false,
  });
  assert.match(banner, /workspace: alpha/u);
  assert.match(banner, /min size 500KB/u);
  assert.match(banner, /max size 10MB/u);
  assert.match(banner, /not exportable/u);
  assert.match(formatSessionListing([ready, appOnly], { exportable: false }), /cloud storage.*local exportable backing/iu);
});


test('sort fields are descending, put unknown values last and apply the limit after sorting', () => {
  const a = localOccurrence('a', { promptCount: 2, createdTimestamp: 10, activityTimestamp: 30 });
  const b = localOccurrence('b', { promptCount: 4, createdTimestamp: 40, activityTimestamp: 20 });
  const c = localOccurrence('c', { promptCount: 4, createdTimestamp: null, activityTimestamp: null });
  const unknown = localOccurrence('unknown', { promptCount: null, createdTimestamp: 50, activityTimestamp: 50 });
  const evidence = new Map([
    [a.occurrenceId, detailedEvidence({ bytes: 200 })],
    [b.occurrenceId, detailedEvidence({ bytes: 200 })],
    [c.occurrenceId, detailedEvidence({ bytes: 500 })],
  ]);
  const ids = (sort: 'updated' | 'created' | 'size' | 'turns', limit?: number) =>
    selectListingSessions([unknown, b, a, c], { sort, limit, dateField: 'updated' }, sort === 'size' ? evidence : new Map())
      .selectedGroups.map((group) => group.representative.sessionId);

  assert.deepEqual(ids('updated'), ['unknown', 'a', 'b', 'c']);
  assert.deepEqual(ids('created'), ['unknown', 'b', 'a', 'c']);
  assert.deepEqual(ids('size'), ['c', 'a', 'b', 'unknown']);
  assert.deepEqual(ids('turns'), ['b', 'c', 'a', 'unknown']);
  assert.deepEqual(ids('size', 2), ['c', 'a']);
});

test('archive filters match known states and count unknown rows excluded', () => {
  const archived = localOccurrence('archived', { archived: true, appCatalog: {
    databasePath: 'C:\\data.db', sessionType: 'general_chat', archived: true,
    archivedAt: '2026-12-08T12:00:00Z', createdAt: null, updatedAt: null, workspaces: [], parentId: null,
  } });
  const active = localOccurrence('active', { archived: false });
  const unknown = localOccurrence('unknown');

  const archivedSelection = selectListingSessions([unknown, active, archived], { archived: true });
  assert.deepEqual(archivedSelection.selectedGroups.map((group) => group.representative.sessionId), ['archived']);
  assert.equal(archivedSelection.archiveUnknownExcluded, 1);
  assert.match(listingScopeBanner(archivedSelection, { archived: true }), /1 unknown archive state excluded/u);
  assert.deepEqual(selectListingSessions([unknown, active, archived], { archived: false })
    .selectedGroups.map((group) => group.representative.sessionId), ['active']);
});

test('JSON listing has stable keys, redacts titles and reports scope totals', () => {
  const known = localOccurrence('known', {
    title: 'api_key=secret, next', itemId: 'item-1', client: 'vscode', itemKind: 'chat',
    route: 'vscode-index', execution: 'local', storage: 'vscode-journal',
  });
  const unknown = localOccurrence('unknown-size');
  const evidence = new Map([[known.occurrenceId, detailedEvidence({ bytes: 1536, context: [
    { field: 'cwd', value: 'C:\\sample.worktrees\\feature', source: 'workspace.yaml' },
    { field: 'git_root', value: 'C:\\sample.worktrees\\feature', source: 'workspace.yaml' },
    { field: 'repository', value: 'owner/exporter', source: 'workspace.yaml' },
    { field: 'host_type', value: 'github', source: 'workspace.yaml' },
    { field: 'repository_host', value: 'github.com', source: 'workspace.yaml' },
    { field: 'branch', value: 'agents/feature', source: 'workspace.yaml' },
    { field: 'head_commit', value: 'abc123', source: 'session.start' },
  ] })]]);
  const selection = selectListingSessions([known, unknown], {}, evidence);
  const parsed = JSON.parse(formatListingJson(selection));

  assert.deepEqual(Object.keys(parsed), ['formatVersion', 'scope', 'conversations']);
  assert.equal(parsed.formatVersion, LISTING_JSON_FORMAT_VERSION);
  // Contract: other tools join on these fields. Removing or renaming one needs a new formatVersion.
  for (const field of LISTING_JSON_STABLE_FIELDS)
    assert.ok(field in parsed.conversations[0], `stable JSON field ${field} is missing`);
  // Tripwire: a frozen copy of the contract. If this fails, read SPEC "JSON listing format version"
  // before you edit it. Renaming or removing a field here means raising LISTING_JSON_FORMAT_VERSION too.
  assert.deepEqual({ version: LISTING_JSON_FORMAT_VERSION, fields: [...LISTING_JSON_STABLE_FIELDS] }, {
    version: 1,
    fields: [
      'selector', 'itemId', 'chatId', 'sdkSessionId', 'title', 'client', 'kind', 'storage', 'location',
      'workspace', 'workspaceStatus', 'repository', 'branch', 'created', 'updated', 'sizeBytes', 'turns',
      'exportable', 'unavailableReason', 'archived', 'cleanupHints',
    ],
  }, 'The JSON listing contract changed. Follow SPEC "JSON listing format version", then update this frozen copy.');
  assert.deepEqual(Object.keys(parsed.conversations[0]), [...LISTING_CSV_COLUMNS, 'cloud']);
  assert.match(parsed.conversations.find((row: ListingConversationOutput) => row.title.includes('api_key')).title,
    /api_key=\[REDACTED\]/u);
  assert.equal(parsed.scope.totals.sizeBytes, 1536);
  assert.equal(parsed.scope.totals.unknownSizes, 1);
  const machineKnown = parsed.conversations.find((row: ListingConversationOutput) => row.title.includes('api_key'));
  assert.equal(machineKnown.repository, 'owner/exporter');
  assert.equal(machineKnown.branch, 'agents/feature');
  assert.equal(machineKnown.repositoryHost, 'github.com');
  assert.equal(machineKnown.headCommit, 'abc123');
  assert.equal(machineKnown.workspaceStatus, 'gone · worktree');
  assert.equal(machineKnown.exportable, true);
  assert.match(parsed.scope.banner, /1.5 KiB \(1 unknown\)/u);
  assert.doesNotMatch(formatListingJson(selection), /\\u001b\[/u);
});

test('CSV listing uses RFC 4180 quoting and guards spreadsheet formulas', () => {
  const session = localOccurrence('csv', { title: '=SUM(1,2),"quoted"\nnext line' });
  const selection = selectListingSessions([session]);
  const csv = formatListingCsv(selection);
  const rows = parseCsv(csv);

  assert.equal(rows[0]!.length, LISTING_CSV_COLUMNS.length);
  assert.deepEqual(rows[0], [...LISTING_CSV_COLUMNS]);
  assert.equal(rows.length, 2);
  assert.equal(rows[1]![LISTING_CSV_COLUMNS.indexOf('title')], `'=SUM(1,2),"quoted"\nnext line`);
  for (const value of ['@cmd', '+1', '-1']) {
    const guarded = formatListingCsv(selectListingSessions([localOccurrence(value, { title: value })]));
    const parsed = parseCsv(guarded);
    assert.equal(parsed[1]![LISTING_CSV_COLUMNS.indexOf('title')], `'${value}`);
  }
  assert.deepEqual(listingConversationOutputs(selection)[0]!.title, '=SUM(1,2),"quoted"\nnext line');
});

function parseCsv (text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\r' && text[index + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      index += 1;
    } else {
      cell += character;
    }
  }
  return rows;
}


test('workspace groups count unknown sizes, sort by activity and put no-workspace last', () => {
  const alpha = localOccurrence('alpha', { activityTimestamp: 40 });
  const alphaSecond = localOccurrence('alpha-second', { activityTimestamp: 30, provider: 'agent-host' });
  const beta = localOccurrence('beta', { activityTimestamp: 50, provider: 'copilot-cli' });
  const unknown = localOccurrence('unknown-workspace', { activityTimestamp: 60, provider: 'copilot-app' });
  const workspaceEvidence = (workspace: string) => detailedEvidence({ bytes: 500, context: [
    { field: 'cwd', value: workspace, source: 'workspace.yaml' },
  ] });
  const evidence = new Map([
    [alpha.occurrenceId, workspaceEvidence('C:\\Projects\\alpha')],
    [alphaSecond.occurrenceId, workspaceEvidence('C:\\Projects\\alpha')],
    [beta.occurrenceId, workspaceEvidence('C:\\Projects\\beta')],
    [unknown.occurrenceId, detailedEvidence({ bytes: null })],
  ]);
  evidence.set(alphaSecond.occurrenceId, detailedEvidence({ bytes: 0, context: [
    { field: 'cwd', value: 'C:\\Projects\\alpha', source: 'workspace.yaml' },
  ] }));
  const selection = selectListingSessions([alpha, alphaSecond, beta, unknown], {}, evidence);
  const groups = listingWorkspaceGroups(selection);

  assert.deepEqual(groups.map((group) => group.workspace), ['C:\\Projects\\beta', 'C:\\Projects\\alpha', '(no workspace)']);
  assert.equal(groups[1]!.chatCount, 2);
  assert.equal(groups[1]!.totalSizeBytes, 500);
  assert.equal(groups[1]!.clientCounts['vscode-local'], 1);
  assert.equal(groups[1]!.clientCounts['vscode-agent-host'], 1);
  assert.equal(groups[2]!.unknownSizeCount, 1);
  assert.equal(groups[2]!.lastActivity, new Date(60).toISOString());
  assert.match(formatListingGroups(selection), /group summary replaces the chat rows/u);
});

test('workspace group JSON has stable group fields and grouped scope', () => {
  const row = localOccurrence('json-group');
  const selection = selectListingSessions([row], { groupBy: 'workspace', limit: 1 });
  const parsed = JSON.parse(formatListingGroupsJson(selection, { groupBy: 'workspace', limit: 1 }));

  assert.deepEqual(Object.keys(parsed), ['formatVersion', 'scope', 'groups']);
  assert.equal(parsed.scope.filters.groupBy, 'workspace');
  assert.deepEqual(Object.keys(parsed.groups[0]), [
    'workspace', 'chatCount', 'totalSizeBytes', 'unknownSizeCount', 'incompleteSizeCount',
    'lastActivity', 'clientCounts',
  ]);
  assert.deepEqual(Object.keys(parsed.groups[0].clientCounts), LISTING_GROUP_CSV_COLUMNS.slice(6));
  assert.equal(parsed.groups[0].workspace, '(no workspace)');
  assert.equal(parsed.groups[0].chatCount, 1);
  assert.equal(parsed.groups[0].clientCounts['vscode-local'], 1);
});


test('basic HTML workspace filter escapes labels and combines with existing filters', () => {
  const malicious = 'file:///C:/A&B/<unsafe> workspace';
  const known = localOccurrence('known-workspace', { provenance: {
    userDataRoot: 'C:\\Code', workspaceStoragePath: 'C:\\Code\\known',
    workspaceIdentity: { kind: 'folder', uri: malicious },
  } });
  const unknown = localOccurrence('missing-workspace');
  const html = formatSessionListingHtml([known, unknown]);

  assert.match(html, /id="workspace-filter"/u);
  assert.match(html, /A&amp;B\/&lt;unsafe&gt; workspace \(1\)/u);
  assert.doesNotMatch(html, /<unsafe> workspace/u);
  assert.match(html, /\(no workspace\) \(1\)/u);
  assert.match(html, /row\.dataset\.workspace===workspace\.value/u);
  assert.match(html, /&&\(!status\.value\|\|row\.dataset\.status===status\.value\)&&\(!workspace/u);
});
