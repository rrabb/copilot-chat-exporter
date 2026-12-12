import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { formatSessionListing } from '../src/session/console-listing.ts';
import { formatDetailedSessionListingHtml } from '../src/session/detailed-listing.ts';
import { collectListingEvidence } from '../src/session/listing-evidence.ts';
import { formatListingCsv, formatListingJson } from '../src/session/listing-output.ts';
import { selectListingSessions } from '../src/session/listing-selection.ts';
import { applyCleanupHints, discoverUncataloguedSdkFolders } from '../src/session/sdk-folder-discovery.ts';
import type { SessionOccurrence } from '../src/session/sources.ts';
import { setSessionSourceFields } from '../src/session/session-source-metadata.ts';
import { inspectSdkSelection } from '../src/session/sdk-export.ts';
import { buildChatInfo, formatChatInfo } from '../src/session/chat-info.ts';

const ROOT = path.resolve('temp-tool-output', '261209-wi094');
const start = (id: string) => ({
  type: 'session.start', timestamp: '2026-12-09T20:00:00.000Z',
  data: { sessionId: id, version: 1, producer: 'fixture' },
});
async function folder (home: string, id: string, prompts: number, yaml = '', extra: unknown[] = []): Promise<string> {
  const directory = path.join(home, 'session-state', id);
  await fs.mkdir(directory, { recursive: true });
  const events = [start(id), ...Array.from({ length: prompts }, (_, index) => ({
    type: 'user.message', timestamp: `2026-12-09T20:00:${String(index + 1).padStart(2, '0')}.000Z`,
    data: { content: `Prompt ${index + 1}`, source: 'user' },
  })), ...extra];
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
  await fs.mkdir(path.join(home, 'session-state', '88888888-8888-4888-8888-888888888888'));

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
  assert.equal(row.createdByClient, null);
  assert.equal(row.lastUsedByClient, 'vscode');
  assert.deepEqual(new Set(row.cleanupHints?.map((hint) => hint.code)),
    new Set(['possible-orphaned-chat', 'workspace-missing', 'forked']));
  assert.equal(selectListingSessions(discovered.occurrences, {
    uncatalogued: 'include', clients: ['vscode-agent-host'],
  }).selectedConversations, 1);
  assert.ok(discovered.diagnostics.some((item) => item.category === 'ambiguous'
    && item.description.includes('different client_name and last_client_name')));
  assert.ok(discovered.diagnostics.some((item) => item.path === eventPath
    && item.description.includes('does not match')));
});

test('uncatalogued SDK folders expose background sub-agents in every listing view', async (t) => {
  const { root, home } = await fixtureRoot('background-subagents');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const id = '88888888-8888-4888-8888-888888888888';
  const agents = [
    { agentId: 'background-one', callId: 'call-one', mode: 'background', task: 'Inspect source A' },
    { agentId: 'background-two', callId: 'call-two', mode: 'background', task: 'Inspect source B' },
    { agentId: 'background-three', callId: 'call-three', mode: 'background', task: 'Inspect source C' },
  ];
  const events: unknown[] = agents.flatMap((agent) => [
    {
      id: `${agent.callId}-start`, type: 'tool.execution_start', timestamp: '2026-12-09T20:00:01.000Z',
      data: {
        toolCallId: agent.callId, toolName: 'task',
        arguments: { prompt: agent.task, mode: agent.mode, description: agent.task },
      },
    },
    {
      id: `${agent.callId}-configured`, type: 'subagent.configured', timestamp: '2026-12-09T20:00:02.000Z',
      agentId: agent.agentId, data: { toolCallId: agent.callId },
    },
    {
      id: `${agent.callId}-bound`, type: 'subagent.started', timestamp: '2026-12-09T20:00:03.000Z',
      agentId: agent.agentId, data: { toolCallId: agent.callId, agentDisplayName: agent.task },
    },
    {
      id: `${agent.callId}-complete`, type: 'subagent.completed', timestamp: '2026-12-09T20:00:04.000Z',
      agentId: agent.agentId, data: { toolCallId: agent.callId },
    },
  ]);
  events.push({
    id: 'background-one-prompt', type: 'user.message', timestamp: '2026-12-09T20:00:03.500Z',
    agentId: 'background-one', data: { content: 'Inspect source A', source: 'agent' },
  });
  await folder(home, id, 1, `id: ${id}\nname: Background fixture\nclient_name: vscode-agent-host\ncwd: C:\\synthetic.worktrees\\background\ngit_root: C:\\synthetic.worktrees\\background\nrepository: owner/background\nhost_type: github\nbranch: agents/background\n`, events);

  const discovered = await discoverUncataloguedSdkFolders('C:\\fixture', [], { copilotHome: home });
  discovered.occurrences.forEach(setSessionSourceFields);
  const children = discovered.occurrences.filter((row) => row.backing.status === 'verified'
    && row.backing.source.kind === 'sdk-events' && row.backing.source.scope.kind === 'subagent');
  assert.equal(children.length, 3);
  assert.deepEqual(children.map((child) => child.promptCount), [1, 1, 1]);
  assert.ok(children.every((child) => child.sessionId.startsWith(`sdk-folder:/${id}#subagent/`)));
  assert.ok(children.every((child) => child.parentId === id));

  const compact = formatSessionListing(discovered.occurrences, { terminalWidth: 200 });
  assert.match(compact, /3 sub-agent chats not shown/u);
  assert.match(compact, /\(\+3 sub\)/u);
  const selection = selectListingSessions(discovered.occurrences, { subagents: true });
  const json = JSON.parse(formatListingJson(selection, { subagents: true }));
  assert.equal(json.scope.counts.childConversations, 3);
  assert.equal(json.conversations.filter((item: { selector: string }) => item.selector.includes('#subagent/')).length, 3);
  const html = formatDetailedSessionListingHtml(discovered.occurrences, new Map(), { subagents: false });
  assert.match(html, /Recorded child conversations included in this export.*3 subagents/u);
  assert.match(html, /🌳 Family \/ relationships/u);
  assert.doesNotMatch(html, /Family \/ relationships.*none recorded/us);

  const parent = discovered.occurrences.find((row) => row.sessionId === id)!;
  const inventory = { userDataRoot: 'C:\\fixture', occurrences: discovered.occurrences, diagnostics: discovered.diagnostics };
  const info = await buildChatInfo(inventory, parent);
  assert.equal(info.subagentCount, 3);
  assert.equal(info.subagents.length, 3);
  assert.equal(info.repository, 'owner/background');
  assert.equal(info.branch, 'agents/background');
  assert.equal(info.workspaceStatus, 'gone-worktree');
  assert.equal(info.exportSupport, 'yes');
  assert.match(formatChatInfo(info), /owner\/background · branch agents\/background · github/u);
  assert.match(formatChatInfo(info), /Exportable yes/u);
  const evidence = await collectListingEvidence(discovered.occurrences, { detail: 'core' });
  const compositionSelection = selectListingSessions(discovered.occurrences, {}, evidence);
  assert.equal(compositionSelection.sizes.get(compositionSelection.selectedGroups[0]!.key)!.subagentScopes, 3);
});

test('uncatalogued SDK folders count sync and nested sub-agents from the rendered family', async (t) => {
  const { root, home } = await fixtureRoot('nested-subagents');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const id = '99999999-9999-4999-8999-999999999999';
  const events = [
    {
      id: 'outer-call', type: 'tool.execution_start',
      data: { toolCallId: 'outer-call', toolName: 'task', arguments: { prompt: 'Run outer task', mode: 'sync' } },
    },
    {
      id: 'outer-start', type: 'subagent.started', agentId: 'outer-agent',
      data: { toolCallId: 'outer-call', agentDisplayName: 'Outer agent' },
    },
    {
      id: 'inner-call', type: 'tool.execution_start', agentId: 'outer-agent',
      data: { toolCallId: 'inner-call', toolName: 'task', arguments: { prompt: 'Run inner task' } },
    },
    {
      id: 'inner-start', type: 'subagent.started', agentId: 'inner-agent',
      data: { toolCallId: 'inner-call', agentDisplayName: 'Inner agent' },
    },
  ];
  await folder(home, id, 1, `id: ${id}\nname: Nested fixture\nclient_name: vscode-agent-host\n`, events);

  const discovered = await discoverUncataloguedSdkFolders('C:\\fixture', [], { copilotHome: home });
  discovered.occurrences.forEach(setSessionSourceFields);
  const children = discovered.occurrences.filter((row) => row.backing.status === 'verified'
    && row.backing.source.kind === 'sdk-events' && row.backing.source.scope.kind === 'subagent');
  assert.equal(children.length, 2);
  const outer = children.find((child) => child.backing.status === 'verified'
    && child.backing.source.kind === 'sdk-events' && child.backing.source.scope.kind === 'subagent'
    && child.backing.source.scope.agentId === 'outer-agent')!;
  const inner = children.find((child) => child.backing.status === 'verified'
    && child.backing.source.kind === 'sdk-events' && child.backing.source.scope.kind === 'subagent'
    && child.backing.source.scope.agentId === 'inner-agent')!;
  assert.equal(outer.parentId, id);
  assert.equal(inner.parentId, outer.sessionId);
  assert.deepEqual(children.map((child) => child.promptCount), [1, 1]);

  const parent = discovered.occurrences.find((row) => row.sessionId === id)!;
  const inventory = { userDataRoot: 'C:\\fixture', occurrences: discovered.occurrences, diagnostics: discovered.diagnostics };
  const info = await buildChatInfo(inventory, parent);
  assert.equal(info.subagentCount, 2);
  const nestedHtml = formatDetailedSessionListingHtml(discovered.occurrences, new Map(), { subagents: false });
  assert.match(nestedHtml, /Recorded child conversations included in this export.*2 subagents/u);
  const childInfo = await buildChatInfo(inventory, outer);
  assert.equal(childInfo.subagentCount, 1);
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
