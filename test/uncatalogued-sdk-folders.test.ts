import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { formatSessionListing } from '../src/session/console-listing.ts';
import { formatDetailedSessionListingHtml } from '../src/session/detailed-listing.ts';
import { formatListingCsv, formatListingJson } from '../src/session/listing-output.ts';
import { selectListingSessions } from '../src/session/listing-selection.ts';
import { applyCleanupHints, discoverUncataloguedSdkFolders } from '../src/session/sdk-folder-discovery.ts';
import type { SessionOccurrence } from '../src/session/sources.ts';
import { setSessionSourceFields } from '../src/session/session-source-metadata.ts';
import { inspectSdkSelection } from '../src/session/sdk-export.ts';

const ROOT = path.resolve('temp-tool-output', '261209-wi094');
const start = (id: string) => ({
  type: 'session.start', timestamp: '2026-12-09T20:00:00.000Z',
  data: { sessionId: id, version: 1, producer: 'fixture' },
});
async function folder (home: string, id: string, prompts: number, yaml = ''): Promise<string> {
  const directory = path.join(home, 'session-state', id);
  await fs.mkdir(directory, { recursive: true });
  const events = [start(id), ...Array.from({ length: prompts }, (_, index) => ({
    type: 'user.message', timestamp: `2026-12-09T20:00:${String(index + 1).padStart(2, '0')}.000Z`,
    data: { content: `Prompt ${index + 1}`, source: 'user' },
  }))];
  await fs.writeFile(path.join(directory, 'events.jsonl'), `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
  if (yaml)
    await fs.writeFile(path.join(directory, 'workspace.yaml'), yaml);
  return directory;
}
async function fixtureRoot (name: string) {
  await fs.mkdir(ROOT, { recursive: true });
  const root = await fs.mkdtemp(path.join(ROOT, `${name}-`));
  return { root, home: path.join(root, 'copilot-home') };
}
function catalogRow (id: string): SessionOccurrence {
  const provenance = { userDataRoot: 'C:\\fixture', workspaceStoragePath: 'C:\\fixture\\workspace' };
  return {
    occurrenceId: `catalog:${id}`, provider: 'copilot-cli', sessionId: `copilotcli:/${id}`, title: 'Catalog row',
    titleSource: 'events', activityTimestamp: Date.UTC(2026, 11, 9), activitySource: 'events', promptCount: 1,
    provenance, backing: { status: 'verified', source: {
      kind: 'sdk-events', provider: 'copilot-cli', sessionId: id, path: `C:\\fixture\\${id}\\events.jsonl`,
      schemaVersion: 1, producer: 'fixture', scope: { kind: 'main' }, chatIdentity: `copilotcli:/${id}`,
      provenance, identityEvidence: [], identityWarnings: [], scopeWarnings: [], sha256: `sha-${id}`,
      validation: 'full',
    } }, visibility: { status: 'included' }, route: 'vscode-index', diagnostics: [],
  };
}

test('folder scan skips catalog matches, shows 3+ prompts, and hides one-shot rows by default', async (t) => {
  const { root, home } = await fixtureRoot('visibility');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const catalogued = '11111111-1111-4111-8111-111111111111';
  const real = '22222222-2222-4222-8222-222222222222';
  const oneShot = '33333333-3333-4333-8333-333333333333';
  const vscodeOneShot = '77777777-7777-4777-8777-777777777777';
  await folder(home, catalogued, 1);
  await folder(home, real, 3, `id: ${real}\nname: Real chat\nclient_name: vscode-agent-host\n`);
  await folder(home, oneShot, 1, `id: ${oneShot}\nname: Automated probe with ${'x'.repeat(140)}\nlast_client_name: github/cli\n`);
  await folder(home, vscodeOneShot, 1, `id: ${vscodeOneShot}\nname: Old VS Code chat\nclient_name: vscode-agent-host\n`);
  await fs.mkdir(path.join(home, 'session-state', 'empty'));

  const discovered = await discoverUncataloguedSdkFolders('C:\\fixture', [catalogRow(catalogued)], { copilotHome: home });
  discovered.occurrences.forEach(setSessionSourceFields);
  assert.equal(discovered.occurrences.length, 3);
  assert.equal(discovered.summary.emptyFolders, 1);
  assert.equal(discovered.summary.uncataloguedOneShotRuns, 1);
  assert.equal(discovered.summary.uncataloguedVisibleRuns, 2);
  assert.ok(!discovered.occurrences.some((row) => row.sessionId === catalogued));
  const defaultSelection = selectListingSessions(discovered.occurrences);
  assert.deepEqual(defaultSelection.selectedGroups.map((group) => group.representative.sessionId), [real, vscodeOneShot]);
  const vscodeRow = discovered.occurrences.find((row) => row.sessionId === vscodeOneShot)!;
  assert.equal(vscodeRow.visibility.status, 'included');
  assert.ok(vscodeRow.cleanupHints?.some((hint) => hint.code === 'possible-orphaned-chat'));
  assert.ok(!vscodeRow.cleanupHints?.some((hint) => hint.code === 'one-shot-run'));
  const included = selectListingSessions(discovered.occurrences, { uncatalogued: 'include' });
  assert.equal(included.selectedGroups.length, 3);
  const only = selectListingSessions(discovered.occurrences, { uncatalogued: 'only' });
  assert.equal(only.selectedGroups.length, 3);
  const hinted = selectListingSessions(discovered.occurrences, { hints: ['one-shot-run'] });
  assert.deepEqual(hinted.selectedGroups.map((group) => group.representative.sessionId), [oneShot]);
  const output = formatSessionListing(discovered.occurrences, { sdkFolderDiscovery: discovered.summary });
  assert.match(output, /1 uncatalogued one-shot SDK runs hidden \(/u);
  assert.match(output, /1 SDK folders without events\.jsonl were counted but not listed/u);
  const json = JSON.parse(formatListingJson(included, { uncatalogued: 'include' }));
  assert.equal(typeof json.conversations[0].sdkEventLogBytes, 'number');
  assert.ok(!Object.hasOwn(json.conversations[0], 'folderBytes'));
  assert.match(formatListingCsv(included, { uncatalogued: 'include' }), /sdkEventLogBytes/u);
  const detailed = formatDetailedSessionListingHtml(discovered.occurrences, new Map(), { uncatalogued: 'only' });
  assert.match(detailed, /sdkEventLogBytes/u);
  assert.doesNotMatch(detailed, /folderBytes/u);
  const exact = `sdk-folder:/${real}`;
  assert.equal(inspectSdkSelection(discovered.occurrences, [], exact).sdk !== null, true);
});

test('folder scan rejects malformed identity and keeps client and cleanup evidence', async (t) => {
  const { root, home } = await fixtureRoot('identity');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const malformed = '44444444-4444-4444-8444-444444444444';
  const valid = '55555555-5555-4555-8555-555555555555';
  await folder(home, malformed, 1);
  const eventPath = path.join(home, 'session-state', malformed, 'events.jsonl');
  const wrong = [start('different-id')];
  await fs.writeFile(eventPath, `${wrong.map((event) => JSON.stringify(event)).join('\n')}\n`);
  const missingCwd = path.join(root, 'missing-workspace');
  await folder(home, valid, 1, `id: ${valid}\nname: Conflicting client markers\ncwd: ${missingCwd}\nclient_name: github/cli\nlast_client_name: vscode-agent-host\nfork_count: 2\n`);

  const discovered = await discoverUncataloguedSdkFolders('C:\\fixture', [], { copilotHome: home });
  discovered.occurrences.forEach(setSessionSourceFields);
  assert.equal(discovered.occurrences.length, 1);
  const row = discovered.occurrences[0]!;
  assert.equal(row.createdByClient, 'copilot-cli');
  assert.equal(row.lastUsedByClient, 'vscode');
  assert.deepEqual(new Set(row.cleanupHints?.map((hint) => hint.code)),
    new Set(['possible-orphaned-chat', 'workspace-missing', 'forked']));
  assert.equal(selectListingSessions(discovered.occurrences, {
    uncatalogued: 'include', clients: ['vscode-agent-host'],
  }).selectedConversations, 1);
  assert.ok(discovered.diagnostics.some((item) => item.category === 'ambiguous'
    && item.description.includes('different created-client')));
  assert.ok(discovered.diagnostics.some((item) => item.path === eventPath
    && item.description.includes('does not match')));
});

test('cleanup hints keep catalogued chats neutral and require exact duplicate hashes', () => {
  const base = catalogRow('66666666-6666-4666-8666-666666666666');
  const first = base;
  const second: SessionOccurrence = {
    ...base,
    occurrenceId: 'second',
    backing: { status: 'verified', source: {
      ...base.backing.status === 'verified' ? base.backing.source : (() => { throw new Error('fixture'); })(),
      path: 'C:\\other\\events.jsonl',
    } },
  };
  applyCleanupHints([first, second]);
  assert.ok(!first.cleanupHints?.some((hint) => hint.code === 'one-shot-run'));
  assert.ok(!second.cleanupHints?.some((hint) => hint.code === 'one-shot-run'));
  assert.ok(first.cleanupHints?.some((hint) => hint.code === 'duplicate-content'));
  assert.ok(second.cleanupHints?.some((hint) => hint.code === 'duplicate-content'));
});
