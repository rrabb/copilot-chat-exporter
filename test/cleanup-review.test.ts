import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildCleanupReview, CLEANUP_LARGE_LOG_BYTES, formatCleanupCsv, formatCleanupJson, formatCleanupReview,
} from '../src/session/cleanup-review.ts';
import { collectListingEvidence } from '../src/session/listing-evidence.ts';
import type { ListingEvidence } from '../src/session/listing-evidence-types.ts';
import { selectListingSessions } from '../src/session/listing-selection.ts';
import { discoverUncataloguedSdkFolders } from '../src/session/sdk-folder-discovery.ts';
import type { SessionOccurrence } from '../src/session/sources.ts';
import { assertSafeListingReportDirectory, writeListingReportDirectory } from '../src/session/listing-report.ts';

function row (
  id: string,
  visibility: SessionOccurrence['visibility'] = { status: 'included' },
  extras: Partial<SessionOccurrence> = {},
): SessionOccurrence {
  const provenance = { userDataRoot: 'C:\\fixture', workspaceStoragePath: `C:\\fixture\\${id}` };
  const base: SessionOccurrence = {
    occurrenceId: `occurrence:${id}`,
    provider: 'agent-host',
    sessionId: `agent-host-copilotcli:/${id}`,
    title: `Chat ${id}`,
    titleSource: 'events',
    activityTimestamp: Date.UTC(2026, 11, 1),
    activitySource: 'events',
    createdTimestamp: Date.UTC(2026, 10, 1),
    promptCount: 2,
    provenance,
    backing: { status: 'verified', source: {
      kind: 'sdk-events', provider: 'agent-host', sessionId: id,
      path: `C:\\fixture\\${id}\\events.jsonl`, schemaVersion: 1, producer: 'fixture',
      scope: { kind: 'main' }, chatIdentity: `agent-host-copilotcli:/${id}`, provenance,
      identityEvidence: [], identityWarnings: [], scopeWarnings: [], sha256: `sha-${id}`,
    } },
    visibility, route: 'agent-host-catalog', diagnostics: [], storage: 'sdk-events',
    selector: `agent-host-copilotcli:/${id}`,
  };
  return { ...base, ...extras };
}
function evidence (bytes: number | null, composition = false): ListingEvidence {
  return {
    state: 'read', titles: [], dates: [], turns: [], models: [], files: [],
    bytes, byteScope: 'test', ...(composition ? {
      mainBytes: (bytes ?? 0) - 30, subagentBytes: 30, subagentScopes: 2,
    } : {}), editTurns: 0, errors: 0, canceled: 0, responsePresent: null, injectedPrompts: null,
    artifacts: [], artifactLocations: [], auditedBytes: null, artifactState: 'not-applicable',
    history: { state: 'not-applicable', turns: null, path: null },
    context: [], fork: null, flags: [], diagnostics: [],
  };
}

test('cleanup review merges overlapping evidence and keeps machine rows distinct', () => {
  const candidate = row('overlap', { status: 'hidden', reason: 'uncatalogued-one-shot' }, {
    title: '=2+2',
    route: 'sdk-folder-scan',
    cleanupHints: [
      { code: 'one-shot-run', text: 'One shot', evidence: ['2 prompts'], confidence: 'inferred' },
      { code: 'possible-orphaned-chat', text: 'Possible orphan', evidence: ['workspace marker'], confidence: 'inferred' },
      { code: 'workspace-missing', text: 'Workspace missing', evidence: ['C:\\missing'], confidence: 'recorded' },
    ],
    sdkEventLogBytes: 500,
  });
  const data = new Map([[candidate.occurrenceId, evidence(500)]]);
  const selection = selectListingSessions([candidate], { showIgnored: true, uncatalogued: 'include' }, data);
  const review = buildCleanupReview(selection, {}, data, [], Date.UTC(2026, 11, 10));
  assert.equal(review.distinctCandidates, 1);
  assert.deepEqual(new Set(review.candidates[0]!.categories),
    new Set(['one-shot-run', 'possible-orphaned-chat', 'workspace-missing', 'uncatalogued-sdk-folder']));
  assert.equal(JSON.parse(formatCleanupJson(review)).candidates.length, 1);
  const csv = formatCleanupCsv(review);
  assert.equal(csv.trim().split('\r\n').length, 2);
  assert.match(csv, /'=2\+2/u);
  const text = formatCleanupReview(review);
  for (const category of review.candidates[0]!.categories)
    assert.match(text, new RegExp(`${category}: 1 candidate`, 'u'));
});

test('cleanup review keeps hidden candidates and unknown bytes, including exact threshold', () => {
  const fix = row('fix', { status: 'hidden', reason: 'fix' }, { title: '/fix investigate' });
  const tombstone = row('deleted', { status: 'hidden', reason: 'deleted-in-client' }, {
    cleanupHints: [{
      code: 'deleted-in-client', text: 'Deleted', evidence: ['chats_v2:entry-42:tombstoned'], confidence: 'recorded',
    }],
  });
  const boundary = row('boundary', { status: 'hidden', reason: 'new-chat-unknown' });
  const below = row('below', { status: 'hidden', reason: 'confirmed-empty' });
  const data = new Map([
    [fix.occurrenceId, evidence(null)],
    [tombstone.occurrenceId, evidence(42)],
    [boundary.occurrenceId, evidence(CLEANUP_LARGE_LOG_BYTES)],
    [below.occurrenceId, evidence(CLEANUP_LARGE_LOG_BYTES - 1)],
  ]);
  const selection = selectListingSessions([fix, tombstone, boundary, below], { showIgnored: true }, data);
  const review = buildCleanupReview(selection, {}, data, [], Date.UTC(2026, 11, 10));
  const rows = new Map(review.candidates.map((candidate) => [candidate.title, candidate]));
  assert.equal(rows.get('/fix investigate')!.bytes.value, null);
  assert.match(rows.get('/fix investigate')!.bytes.basis, /unmeasured/u);
  assert.match(JSON.stringify(rows.get('Chat deleted')), /chats_v2:entry-42:tombstoned/u);
  assert.ok(rows.get('Chat boundary')!.categories.includes('large-log'));
  assert.ok(!rows.get('Chat below')!.categories.includes('large-log'));
  assert.match(formatCleanupReview(review), /Unknown is not zero/u);
});

test('cleanup totals deduplicate physical paths and parent bytes show composition', () => {
  const first = row('duplicate-source');
  const second = { ...first, occurrenceId: 'duplicate-reference' };
  first.visibility = { status: 'hidden', reason: 'confirmed-empty' };
  second.visibility = first.visibility;
  const data = new Map([
    [first.occurrenceId, evidence(100, true)],
    [second.occurrenceId, evidence(100, true)],
  ]);
  const selection = selectListingSessions([first, second], { showIgnored: true }, data);
  const review = buildCleanupReview(selection, {}, data);
  assert.equal(review.distinctCandidates, 1);
  assert.equal(review.knownBytes, 100);
  assert.equal(review.candidates[0]!.byteComposition.mainBytes, 70);
  assert.equal(review.candidates[0]!.byteComposition.subagentBytes, 30);
  assert.equal(selection.selectedGroups[0]!.promptCount, 2);
  assert.equal(selection.sizes.get(selection.selectedGroups[0]!.key)!.bytes, 100);
});

test('a changed or unreadable source invalidates candidate bytes', () => {
  const changed = row('changed', { status: 'hidden', reason: 'confirmed-empty' });
  const unreadable = row('unreadable', { status: 'hidden', reason: 'fix' });
  const changedEvidence = evidence(99);
  changedEvidence.state = 'changed';
  const missingEvidence = evidence(null);
  missingEvidence.diagnostics.push({ path: 'C:\\missing', description: 'read failed' });
  const data = new Map([
    [changed.occurrenceId, changedEvidence],
    [unreadable.occurrenceId, missingEvidence],
  ]);
  const selection = selectListingSessions([changed, unreadable], { showIgnored: true }, data);
  const review = buildCleanupReview(selection, {}, data);
  assert.equal(review.changedDuringReview, 1);
  assert.ok(review.candidates.every((candidate) => candidate.bytes.value === null));
  assert.ok(review.candidates.find((candidate) => candidate.changedDuringReview)?.notes
    .some((note) => note.includes('changed during review')));
});

test('SDK main evidence uses the complete log and keeps child bytes separate', async (t) => {
  const root = path.resolve('temp-tool-output', '261210-wi099-tests', `parent-${process.pid}`);
  const id = 'parent-id';
  const file = path.join(root, 'events.jsonl');
  await fs.mkdir(root, { recursive: true });
  const events = [
    { type: 'session.start', data: { sessionId: id, version: 1, producer: 'fixture' } },
    { type: 'user.message', data: { content: 'Main', source: 'user' } },
    { type: 'tool.execution_start', data: { toolName: 'task', toolCallId: 'call' } },
    { type: 'subagent.started', agentId: 'child', data: { toolCallId: 'call' } },
    { type: 'user.message', agentId: 'child', data: { content: 'Delegated', source: 'user' } },
  ];
  const bytes = Buffer.from(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`, 'utf8');
  await fs.writeFile(file, bytes);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const candidate = row(id);
  if (candidate.backing.status !== 'verified')
    throw new Error('fixture');
  candidate.backing.source.path = file;
  candidate.backing.source.sha256 = createHash('sha256').update(bytes).digest('hex');
  const data = await collectListingEvidence([candidate], { detail: 'core' });
  const result = data.get(candidate.occurrenceId)!;
  assert.equal(result.bytes, bytes.length);
  assert.ok((result.subagentBytes ?? 0) > 0);
  assert.equal(result.mainBytes! + result.subagentBytes!, bytes.length);
  const selection = selectListingSessions([candidate], {}, data);
  assert.equal(selection.sizes.get(selection.selectedGroups[0]!.key)!.bytes, bytes.length);
});

test('empty SDK folders become measured candidates and symlinks are not followed', async (t) => {
  const root = path.resolve('temp-tool-output', '261210-wi099-tests', `folders-${process.pid}`);
  const home = path.join(root, 'copilot');
  const folder = path.join(home, 'session-state', 'empty-one');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'state.lock'), 'lock');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const discovered = await discoverUncataloguedSdkFolders('C:\\fixture', [], { copilotHome: home });
  assert.equal(discovered.noEventFolders.length, 1);
  assert.equal(discovered.noEventFolders[0]!.bytes, 4);
  assert.equal(discovered.noEventFolders[0]!.files, 1);
  const selection = selectListingSessions([], {});
  const review = buildCleanupReview(selection, {}, new Map(), discovered.noEventFolders);
  assert.equal(review.candidates[0]!.categories[0], 'empty-sdk-folder');
  assert.equal(review.candidates[0]!.bytes.basis, 'empty-folder-files');

  const target = path.join(root, 'target.txt');
  await fs.writeFile(target, 'do not read');
  try {
    await fs.symlink(target, path.join(folder, 'linked.txt'));
  } catch {
    t.diagnostic('Symlink creation is unavailable on this host; symlink measurement was not exercised.');
    return;
  }
  const withLink = await discoverUncataloguedSdkFolders('C:\\fixture', [], { copilotHome: home });
  assert.equal(withLink.noEventFolders[0]!.bytes, null);
  assert.equal(withLink.noEventFolders[0]!.skippedSymlinks, 1);
  assert.ok(withLink.diagnostics.some((item) => item.description.includes('not followed')));
});

test('cleanup report directory reuses the guarded listing bundle', async (t) => {
  const root = path.resolve('temp-tool-output', '261210-wi099-tests', `report-${process.pid}`);
  const native = path.join(root, 'User', 'workspaceStorage', 'safe-id');
  const output = path.join(root, 'report');
  await fs.mkdir(native, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await assert.rejects(assertSafeListingReportDirectory(path.join(native, 'report')), /outside native session stores/u);
  const result = await writeListingReportDirectory(output, {
    terminal: 'cleanup', regularHtml: '<html>regular</html>', detailedHtml: '<html>detailed</html>',
    manifest: '{"cleanupReview":true}', conversationsJson: '{"candidates":[]}',
    conversationsCsv: 'candidateId\r\n', groupsJson: '{"memberships":[]}', groupsCsv: 'category,candidateId\r\n',
  }, false, [path.join(root, 'User')]);
  assert.equal(result.files.length, 8);
  assert.equal(JSON.parse(await fs.readFile(path.join(output, 'manifest.json'), 'utf8')).cleanupReview, true);
});
