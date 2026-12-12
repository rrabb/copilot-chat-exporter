import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildCleanupReview, CLEANUP_LARGE_REVIEW_ONLY_BYTES, cleanupTerminalColor, collectCleanupExportInventory,
  formatCleanupByteSize, formatCleanupCsv,
  formatCleanupJson, formatCleanupReview,
  firstPromptPrefix, groupCleanupOneShotSources,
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

  test('cleanup rows report repository, worktree status and parsed-log exportability', () => {
    const candidate = row('worktree', { status: 'hidden', reason: 'uncatalogued-one-shot' }, {
      route: 'sdk-folder-scan',
      lastUsedByClient: 'copilot-cli',
      cleanupHints: [{
        code: 'workspace-missing', text: 'The recorded workspace path does not exist.',
        evidence: ['synthetic'], confidence: 'recorded',
      }],
    });
    const data = new Map([[candidate.occurrenceId, evidence(500)]]);
    data.get(candidate.occurrenceId)!.context = [
      { field: 'cwd', value: 'C:\\synthetic.worktrees\\feature', source: 'workspace.yaml' },
      { field: 'git_root', value: 'C:\\synthetic.worktrees\\feature', source: 'workspace.yaml' },
      { field: 'repository', value: 'owner/project', source: 'workspace.yaml' },
      { field: 'host_type', value: 'github', source: 'workspace.yaml' },
      { field: 'repository_host', value: 'github.com', source: 'session.start' },
      { field: 'branch', value: 'agents/feature', source: 'workspace.yaml' },
      { field: 'head_commit', value: 'abc123', source: 'session.start' },
    ];
    const review = buildCleanupReview(
      selectListingSessions([candidate], { showIgnored: true }, data), {}, data,
    );
    const item = review.candidates[0]!;
    assert.equal(item.workspaceStatus, 'gone · worktree');
    assert.equal(item.repository, 'owner/project');
    item.mainFolderHint = 'C:\\main';
    item.recent = true;
    assert.equal(review.repositories[0]?.repository, 'owner/project');
    assert.equal(review.repositories[0]?.chats, 1);
    assert.equal(item.exportable, true);
    assert.match(formatCleanupReview(review, 'workspace-missing', {
      layout: 'cards', unicode: false,
    }), /owner\/project · branch agents\/feature · github\.com/u);
    assert.match(formatCleanupReview(review), /BY REPO \(top 5\)/u);
    assert.match(formatCleanupReview(review, 'workspace-missing', {
      layout: 'cards', unicode: false,
    }), /Its worktree folder was deleted; the chat log is intact and exportable/u);
    const plainCards = formatCleanupReview(review, 'workspace-missing', {
      layout: 'cards', unicode: false, color: false,
    });
    const plainLines = plainCards.split('\n');
    const titleIndex = plainLines.findIndex((line) => line.includes('Chat worktree'));
    assert.equal(plainLines[titleIndex]!.search(/\d/u), 0);
    assert.equal(plainLines[titleIndex]!.search(/●/u), 11);
    assert.equal(plainLines.find((line) => line.includes('when'))!.search(/when/u), 2);
    assert.equal(plainLines.find((line) => line.includes('when'))!.search(/last/u), 11);
    const mainFolderIndex = plainLines.findIndex((line) => /^\s{2}main\s/u.test(line));
    assert.equal(plainLines[mainFolderIndex]!.search(/main/u), 2);
    assert.equal(plainLines[mainFolderIndex]!.search(/C:\\main/u), 11);
    assert.match(plainCards, /last opened in copilot CLI/u);
    assert.doesNotMatch(plainCards, /Producer\/client|client VS Code/u);
    assert.match(plainCards, /✗ C:\\synthetic\.worktrees\\feature\s+\(worktree deleted\)/u);
    assert.doesNotMatch(plainCards, /\u001b\[/u);
    const colorCards = formatCleanupReview(review, 'workspace-missing', {
      layout: 'cards', unicode: false, color: true,
    });
    assert.match(colorCards, /\u001b\[2m · \u001b\[(?:22|0)m/u);
    assert.match(colorCards, /\u001b\[2mmain\u001b\[(?:22|0)m /u);
    assert.equal(colorCards.replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, ''), plainCards);
    const json = JSON.parse(formatCleanupJson(review)).candidates[0];
    assert.equal(json.branch, 'agents/feature');
    assert.equal(json.headCommit, 'abc123');
    assert.equal(json.workspaceStatus, 'gone · worktree');
    assert.equal(json.exportable, true);
    assert.equal(json.lastOpenedIn, 'copilot CLI');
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
  assert.match(text, /Uncatalogued chats: worktree removed or possibly orphaned/u);
  for (const category of review.candidates[0]!.categories)
    assert.ok(text.includes(category === 'uncatalogued-sdk-folder' ? 'Uncatalogued SDK folders'
      : category === 'one-shot-run' ? 'one-shot runs'
        : category === 'possible-orphaned-chat' ? 'possible orphaned VS Code chats'
          : 'project folder gone'));
  assert.doesNotMatch(text, /UPDATED \| AGE/u);
  assert.equal((text.match(/Not proof a chat is safe to remove/gu) ?? []).length, 1);
  const oneShot = formatCleanupReview(review, 'one-shot-run');
  assert.match(oneShot, /Top recorded source groups \(cwd \+ first-prompt prefix\):/u);
  assert.match(oneShot, /Last-opened client and producer detail:/u);
  assert.ok(oneShot.indexOf('Recorded source groups and client evidence')
    > oneShot.indexOf('selector agent-host-copilotcli:/overlap'));
  assert.doesNotMatch(JSON.stringify(JSON.parse(formatCleanupJson(review))), /scriptSources/u);
});

test('possible-orphaned chats split into worktree removed and possibly orphaned rows', () => {
  const orphan = row('possibly-orphaned', { status: 'included' }, {
    route: 'sdk-folder-scan',
    activityTimestamp: Date.UTC(2026, 11, 2),
    cleanupHints: [{ code: 'possible-orphaned-chat', text: 'Possible orphan',
      evidence: ['client marker'], confidence: 'inferred' }],
    sdkFolder: {
      id: 'possibly-orphaned', cwd: 'C:\\synthetic\\existing', gitRoot: null,
      repository: null, hostType: null, repositoryHost: null, branch: null,
      headCommit: null, name: null, forkCount: null, createdAt: null, updatedAt: null,
      clientName: 'vscode-agent-host', lastClientName: null,
    },
  });
  const deleted = row('worktree-removed', { status: 'included' }, {
    route: 'sdk-folder-scan',
    activityTimestamp: Date.UTC(2026, 11, 1),
    cleanupHints: [{ code: 'possible-orphaned-chat', text: 'Possible orphan',
      evidence: ['client marker'], confidence: 'inferred' }],
    sdkFolder: {
      id: 'worktree-removed', cwd: 'C:\\synthetic-missing\\feature', gitRoot: null,
      repository: 'owner/repo', hostType: 'github', repositoryHost: 'github.com', branch: 'agents/feature',
      headCommit: 'abc123', name: null, forkCount: null, createdAt: null, updatedAt: null,
      clientName: 'vscode-agent-host', lastClientName: null,
    },
  });
  const evidenceByRow = new Map([
    [orphan.occurrenceId, evidence(400)],
    [deleted.occurrenceId, evidence(600)],
  ]);
  evidenceByRow.get(deleted.occurrenceId)!.context = [
    { field: 'cwd', value: 'C:\\synthetic-missing\\feature', source: 'workspace.yaml' },
    { field: 'repository', value: 'owner/repo', source: 'workspace.yaml' },
    { field: 'branch', value: 'agents/feature', source: 'workspace.yaml' },
  ];
  const review = buildCleanupReview(
    selectListingSessions([orphan, deleted], { showIgnored: true }, evidenceByRow),
    {}, evidenceByRow, [], Date.now(), { complete: true, sessionIds: new Set() },
  );
  const summary = formatCleanupReview(review);
  assert.match(summary, /└ worktree removed\s+1\s+600b/u);
  assert.match(summary, /└ possibly orphaned\s+1\s+400b/u);
  const cards = formatCleanupReview(review, 'possible-orphaned-chat', {
    layout: 'cards', unicode: true, color: false,
  });
  assert.match(cards, /WORKTREE REMOVED/u);
  assert.match(cards, /NOT orphaned · worktree removed · repo owner\/repo · branch agents\/feature/u);
  assert.match(cards, /folder\s+✗ C:\\synthetic-missing\\feature \(worktree deleted\)/u);
  assert.match(cards, /export\s+yes/u);
  assert.match(cards, /last opened in VS Code/u);
  assert.doesNotMatch(cards, /client VS Code \(recorded\)/u);
  assert.ok(cards.indexOf('2 NOT orphaned') < cards.indexOf('1          '), 'presentation groups rows without changing category row numbers');
  const cyan = formatCleanupReview(review, 'possible-orphaned-chat', {
    layout: 'cards', unicode: true, color: true,
  });
  assert.match(cyan, /\u001b\[36m.*NOT orphaned/u);
  const table = formatCleanupReview(review, 'possible-orphaned-chat', {
    layout: 'table', unicode: true, color: false,
  });
  assert.match(table, /WORKTREE REMOVED/u);
  assert.match(table, /POSSIBLY ORPHANED/u);
});

test('one-shot source groups normalize prompt whitespace, keep prefixes short and sum counts and bytes', () => {
  const first = row('source-one', { status: 'hidden', reason: 'uncatalogued-one-shot' }, {
    route: 'sdk-folder-scan',
    sdkFolder: {
      id: 'source-one', cwd: 'C:\\project', name: null, forkCount: null,
      gitRoot: null, repository: null, hostType: null, repositoryHost: null, branch: null, headCommit: null,
      createdAt: null, updatedAt: null, clientName: 'github/cli', lastClientName: null,
    },
    listingPrompts: {
      first: {
        value: 'You are an advisory   writing reviewer. Keep all of the private details after forty characters.',
        source: 'events', confidence: 'recorded',
      },
      last: null,
    },
  });

  test('cleanup cards fall back from last client to recorded client names', () => {
    const sdk = {
      id: 'clients', cwd: 'C:\\project', name: null, forkCount: null,
      gitRoot: 'C:\\project', repository: 'owner/project', hostType: 'github',
      repositoryHost: 'github.com', branch: 'main', headCommit: null,
      createdAt: null, updatedAt: null,
      clientName: 'github/cli', lastClientName: 'vscode-agent-host',
    };
    const withLast = row('with-last', { status: 'hidden', reason: 'confirmed-empty' }, { sdkFolder: sdk });
    const withCreator = row('with-creator', { status: 'hidden', reason: 'confirmed-empty' }, {
      sdkFolder: { ...sdk, lastClientName: null },
    });
    const evidenceMap = new Map([
      [withLast.occurrenceId, evidence(10)],
      [withCreator.occurrenceId, evidence(10)],
    ]);
    const review = buildCleanupReview(
      selectListingSessions([withLast, withCreator], { showIgnored: true }, evidenceMap),
      {}, evidenceMap,
    );
    assert.equal(review.candidates.find((candidate) => candidate.selector.includes('with-last'))?.lastOpenedIn,
      'VS Code');
    assert.equal(review.candidates.find((candidate) => candidate.selector.includes('with-creator'))?.lastOpenedIn,
      'copilot CLI');
  });

test('cleanup cards omit unknown-only repository rows and use folder status wording', () => {
  const candidates = [
    row('unknown-repo', { status: 'hidden', reason: 'confirmed-empty' }, {
      sdkFolder: {
        id: 'unknown-repo', cwd: 'C:\\gone', gitRoot: null, repository: null,
        hostType: null, repositoryHost: null, branch: null, headCommit: null,
        name: null, forkCount: null, createdAt: null, updatedAt: null,
        clientName: null, lastClientName: null,
      },
    }),
    row('exists-repo', { status: 'hidden', reason: 'confirmed-empty' }, {
      sdkFolder: {
        id: 'exists-repo', cwd: path.resolve('.'), gitRoot: path.resolve('.'), repository: null,
        hostType: null, repositoryHost: null, branch: null, headCommit: null,
        name: null, forkCount: null, createdAt: null, updatedAt: null,
        clientName: null, lastClientName: null,
      },
    }),
  ];
  const evidenceMap = new Map(candidates.map((candidate) => [candidate.occurrenceId, evidence(10)]));
  const review = buildCleanupReview(
    selectListingSessions(candidates, { showIgnored: true }, evidenceMap),
    {}, evidenceMap,
  );
  const cards = formatCleanupReview(review, 'confirmed-empty', {
    layout: 'cards', unicode: false, color: false,
  });
  assert.doesNotMatch(cards, /^\s+repo\s+\? · branch \? · \?/mu);
  assert.match(cards, /✗ C:\\gone\s+\(folder gone\)|✗ C:\\gone\s+\(\?\)/u);
  assert.match(cards, /✓ .* \(exists\)/u);
  const firstTitle = cards.split('\n').find((line) => line.startsWith('1 ')
    && line.includes('Chat unknown-repo'));
  assert.ok(firstTitle);
  assert.equal(firstTitle!.search(/Chat unknown-repo/u), 11);
});
  const second = row('source-two', { status: 'hidden', reason: 'uncatalogued-one-shot' }, {
    route: 'sdk-folder-scan',
    sdkFolder: {
      id: 'source-two', cwd: 'C:\\project', name: null, forkCount: null,
      gitRoot: null, repository: null, hostType: null, repositoryHost: null, branch: null, headCommit: null,
      createdAt: null, updatedAt: null, clientName: 'github/cli', lastClientName: null,
    },
    listingPrompts: {
      first: {
        value: 'You are an advisory writing reviewer. Keep all of the private details after forty characters.',
        source: 'events', confidence: 'recorded',
      },
      last: null,
    },
  });
  const third = row('source-other', { status: 'hidden', reason: 'uncatalogued-one-shot' }, {
    route: 'sdk-folder-scan',
    sdkFolder: {
      id: 'source-other', cwd: 'C:\\other', name: null, forkCount: null,
      gitRoot: null, repository: null, hostType: null, repositoryHost: null, branch: null, headCommit: null,
      createdAt: null, updatedAt: null, clientName: 'github/cli', lastClientName: null,
    },
    listingPrompts: {
      first: { value: 'Reply with the single word OK.', source: 'events', confidence: 'recorded' },
      last: null,
    },
  });
  const data = new Map([
    [first.occurrenceId, evidence(100)],
    [second.occurrenceId, evidence(150)],
    [third.occurrenceId, evidence(50)],
  ]);
  const review = buildCleanupReview(
    selectListingSessions([first, second, third], { showIgnored: true }, data), {}, data);
  const grouped = groupCleanupOneShotSources(review.candidates);
  assert.equal(grouped.groups[0]!.count, 2);
  assert.equal(grouped.groups[0]!.bytes, 250);
  assert.equal(grouped.groups[0]!.cwd, 'C:\\project');
  assert.equal(grouped.groups[0]!.firstPromptPrefix, 'You are an advisory writing reviewer. Ke…');
  assert.equal(Array.from(grouped.groups[0]!.firstPromptPrefix!).length, 41);
  assert.equal(firstPromptPrefix(' a\n\t b '), 'a b');
  const text = formatCleanupReview(review, 'one-shot-run');
  assert.match(text, /C:\\project \| "You are an advisory writing reviewer\. Ke…" · 2 · 250b/u);
  const table = formatCleanupReview(review, 'one-shot-run', { layout: 'table', unicode: false });
  assert.ok(table.indexOf('Recorded source groups and client evidence') > table.indexOf('selector '));
});

test('cleanup review keeps hidden candidates and unknown bytes, including exact threshold', () => {
  const fix = row('fix', { status: 'hidden', reason: 'fix' }, { title: '/fix investigate' });
  const tombstone = row('deleted', { status: 'hidden', reason: 'deleted-in-client' }, {
    cleanupHints: [{
      code: 'deleted-in-client', text: 'Deleted', evidence: ['chats_v2:entry-42:tombstoned'], confidence: 'recorded',
    }],
  });

  test('cleanup rows collapse title control characters and keep unknown and running facts', async (t) => {
    const root = path.resolve('temp-tool-output', '261211-wi103', `details-${process.pid}`);
    const session = path.join(root, 'session-state', 'fixture');
    await fs.mkdir(session, { recursive: true });
    await fs.writeFile(path.join(session, 'events.jsonl'), '{}\n');
    await fs.writeFile(path.join(session, 'inuse.1.lock'), 'active');
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const candidate = row('fixture', { status: 'hidden', reason: 'confirmed-empty' }, {
      title: 'Question 1:\nExplain\tthis',
      activityTimestamp: null,
      createdTimestamp: null,
      route: 'sdk-folder-scan',
    });
    if (candidate.backing.status !== 'verified')
      throw new Error('fixture');
    candidate.backing.source.path = path.join(session, 'events.jsonl');
    const data = new Map([[candidate.occurrenceId, evidence(3)]]);
    data.get(candidate.occurrenceId)!.responseCount = null;
    data.get(candidate.occurrenceId)!.toolCallCount = null;
    const review = buildCleanupReview(
      selectListingSessions([candidate], { showIgnored: true }, data), {}, data,
    );
    const item = review.candidates[0]!;
    assert.equal(item.title, 'Question 1: Explain this');
    assert.equal(item.updated, null);
    assert.equal(item.ageDays, null);
    assert.equal(item.running, true);
    const terminal = formatCleanupReview(review, 'confirmed-empty', {
      terminalWidth: 140, layout: 'table', unicode: false,
    });
    const tableLines = terminal.split('\n');
    const headerIndex = tableLines.findIndex((line) => line.includes('P/R/T/S'));
    const header = tableLines[headerIndex]!;
    const dataRow = tableLines.find((line, index) => index > headerIndex && /^\s*1\s+/u.test(line))!;
    assert.equal(header.indexOf('LAST') + 4, dataRow.indexOf('?') + 1);
    assert.equal(header.indexOf('AGE') + 3,
      dataRow.indexOf('?', dataRow.indexOf('?') + 1) + 1);
    assert.match(terminal, /Question 1: Explain this/u);
    assert.doesNotMatch(terminal, /Question 1:\nExplain/u);
    assert.match(terminal, /last-activity|LAST/u);
    assert.match(terminal, /2\/\?\/\?\/\?/u);
    assert.match(formatCleanupJson(review), /"ageDays": null/u);
  });

  test('cleanup export inventory only recognizes exports with the same Session ID', async (t) => {
    const root = path.resolve('temp-tool-output', '261211-wi103', `exports-${process.pid}`);
    const exports = path.join(root, '261211-1500', 'exports', 'cleanup-fixture');
    await fs.mkdir(exports, { recursive: true });
    await fs.writeFile(path.join(exports, 'chat.md'), '- **Session ID:** `fixture-id`\n');
    await fs.writeFile(path.join(root, 'notes.md'), '- **Session ID:** `outside-id`\n');
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const inventory = await collectCleanupExportInventory(root);
    assert.ok(inventory.sessionIds.has('fixture-id'));
    assert.ok(!inventory.sessionIds.has('outside-id'));
  });
  const boundary = row('boundary', { status: 'hidden', reason: 'new-chat-unknown' });
  const below = row('below', { status: 'hidden', reason: 'confirmed-empty' });
  const data = new Map([
    [fix.occurrenceId, evidence(null)],
    [tombstone.occurrenceId, evidence(42)],
    [boundary.occurrenceId, evidence(CLEANUP_LARGE_REVIEW_ONLY_BYTES)],
    [below.occurrenceId, evidence(CLEANUP_LARGE_REVIEW_ONLY_BYTES - 1)],
  ]);
  const selection = selectListingSessions([fix, tombstone, boundary, below], { showIgnored: true }, data);
  const review = buildCleanupReview(selection, {}, data, [], Date.UTC(2026, 11, 10));
  const rows = new Map(review.candidates.map((candidate) => [candidate.title, candidate]));
  assert.equal(rows.get('/fix investigate')!.bytes.value, null);
  assert.match(rows.get('/fix investigate')!.bytes.basis, /unmeasured/u);
  assert.match(JSON.stringify(rows.get('Chat deleted')), /chats_v2:entry-42:tombstoned/u);
  assert.ok(rows.get('Chat boundary')!.categories.includes('large-review-only'));
  assert.ok(!rows.get('Chat below')!.categories.includes('large-review-only'));
  assert.equal(review.largeReviewOnlyCandidates, 1);
  const machine = JSON.parse(formatCleanupJson(review));
  const machineBoundary = machine.candidates.find((candidate: { title: string }) => candidate.title === 'Chat boundary');
  assert.equal(machineBoundary.bytes.value, CLEANUP_LARGE_REVIEW_ONLY_BYTES);
  assert.match(machineBoundary.updated, /^2026-12-01T/u);
  assert.ok(machineBoundary.categories.includes('large-review-only'));
  assert.ok(!Object.hasOwn(machineBoundary, 'storageGroup'));
  assert.ok(!Object.hasOwn(machineBoundary, 'categoryStorageGroups'));
  assert.deepEqual(Object.keys(machine.summary.categoryTotals[0]), [
    'category', 'count', 'knownBytes', 'unknownBytes',
  ]);
  assert.match(formatCleanupReview(review, 'fix-title'), /\? \(unmeasured\)/u);
  assert.match(formatCleanupReview(review), /Large chats \(20mb or more\)/u);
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

test('default terminal review is a summary and category drill-in prints only category rows', () => {
  const one = row('one', { status: 'hidden', reason: 'confirmed-empty' });
  const two = row('two', { status: 'hidden', reason: 'fix' });
  const data = new Map([
    [one.occurrenceId, evidence(1536)],
    [two.occurrenceId, evidence(null)],
  ]);
  const selection = selectListingSessions([one, two], { showIgnored: true }, data);
  const review = buildCleanupReview(selection, {}, data);
  const summary = formatCleanupReview(review);
  assert.match(summary, /NAME\s+COUNT\s+SIZE\s+WHAT IT IS/u);
  assert.match(summary, /Cleanup total: 2 candidates · 1.5kb · 1 sizes unknown/u);
  assert.doesNotMatch(summary, /Chat one/u);
  assert.doesNotMatch(summary, /UPDATED \| AGE/u);
  const detail = formatCleanupReview(review, 'confirmed-empty');
  assert.match(detail, /Chat one/u);
  assert.doesNotMatch(detail, /Chat two/u);
  assert.match(detail, /1.5kb/u);
});

test('cleanup category switches from cards at 10 rows to a table at 11 rows', () => {
  const makeReview = (count: number) => {
    const rows = Array.from({ length: count }, (_, index) =>
      row(`threshold-${index}`, { status: 'hidden', reason: 'confirmed-empty' }));
    const data = new Map(rows.map((item) => [item.occurrenceId, evidence(10)]));
    return buildCleanupReview(selectListingSessions(rows, { showIgnored: true }, data), {}, data);
  };
  const ten = formatCleanupReview(makeReview(10), 'confirmed-empty', { unicode: false });
  assert.match(ten, /^\s*when\s+last /mu);
  assert.doesNotMatch(ten, /P\/R\/T\/S/u);
  const eleven = formatCleanupReview(makeReview(11), 'confirmed-empty', { unicode: false });
  assert.match(eleven, /P\/R\/T\/S/u);
  assert.doesNotMatch(eleven, /^\s*when\s+last /mu);
  assert.match(formatCleanupReview(makeReview(11), 'confirmed-empty', { layout: 'cards', unicode: false }),
    /^\s*when\s+last /mu);
  assert.match(formatCleanupReview(makeReview(10), 'confirmed-empty', { layout: 'table', unicode: false }),
    /P\/R\/T\/S/u);
});

test('cleanup cards cap titles and keep full reasons while tables keep selectors last', () => {
  const candidate = row('layout', { status: 'hidden', reason: 'confirmed-empty' }, {
    title: Array.from({ length: 160 }, (_, index) => `word${index}`).join(' '),
  });
  const data = new Map([[candidate.occurrenceId, evidence(100)]]);
  const review = buildCleanupReview(selectListingSessions([candidate], { showIgnored: true }, data), {}, data);
  const reasonEnd = 'This final reason sentence must remain visible in full.';
  review.candidates[0]!.evidence.push({
    code: 'confirmed-empty', confidence: 'recorded', text: reasonEnd, source: 'fixture',
  });
  const cards = formatCleanupReview(review, 'confirmed-empty', {
    layout: 'cards', terminalWidth: 100, color: false, unicode: false,
  });
  const cardLines = cards.split('\n');
  const titleStart = cardLines.findIndex((line) => line.includes('word0'));
  const whenIndex = cardLines.findIndex((line, index) => index > titleStart && /^\s*when\s+/u.test(line));
  assert.equal(whenIndex - titleStart, 3);
  assert.match(cardLines[whenIndex - 1]!, /…$/u);
  assert.ok(cards.replace(/\s+/gu, ' ').includes(reasonEnd));
  const table = formatCleanupReview(review, 'confirmed-empty', {
    layout: 'table', terminalWidth: 140, color: false, unicode: false,
  });
  const detailLine = table.split('\n').find((line) =>
    line.includes(`selector ${review.candidates[0]!.selector}`));
  assert.ok(detailLine);
  assert.ok(detailLine!.endsWith(`selector ${review.candidates[0]!.selector}`));
  assert.doesNotMatch(table, /\u001b\[/u);
  assert.doesNotMatch(cards, /\u001b\[/u);
});

test('cleanup cards align titles and pluralize counts, while empty next steps skip export', () => {
  const recent = row('recent-plural', { status: 'hidden', reason: 'confirmed-empty' }, {
    title: `Recent ${'long '.repeat(40)}`,
    promptCount: 1,
  });
  const regular = row('regular-plural', { status: 'hidden', reason: 'confirmed-empty' }, {
    title: `Regular ${'long '.repeat(40)}`,
    promptCount: 0,
  });
  const data = new Map([
    [recent.occurrenceId, evidence(10)],
    [regular.occurrenceId, evidence(10)],
  ]);
  data.get(recent.occurrenceId)!.turns = [{
    id: 'one', prompt: 'one', role: 'human', timestamp: null, selectedModel: null,
    models: [], auto: false, effort: null, responsePresent: true, canceled: false, error: false, files: [],
  }];
  data.get(recent.occurrenceId)!.responseCount = 1;
  data.get(recent.occurrenceId)!.toolCallCount = 1;
  const review = buildCleanupReview(
    selectListingSessions([recent, regular], { showIgnored: true }, data), {}, data,
  );
  review.candidates[0]!.recent = true;
  review.candidates[0]!.subagents = 1;
  review.candidates[1]!.recent = false;
  const cards = formatCleanupReview(review, 'confirmed-empty', {
    layout: 'cards', terminalWidth: 100, color: false, unicode: false,
  });
  const titleLines = cards.split('\n').filter((line) => line.includes('Recent ') || line.includes('Regular '));
  assert.ok(titleLines.length > 0);
  assert.match(cards, /1 prompt · 1 reply · 1 tool · 1 sub-agent/u);
  const continuation = cards.split('\n').filter((line) => /^\s+long /u.test(line));
  assert.ok(continuation.length >= 2);
  assert.equal(continuation[0]!.search(/\S/u), continuation.at(-1)!.search(/\S/u));
  assert.doesNotMatch(cards, /Export one:/u);
  assert.match(cards, /Write one-row script:/u);
});

test('cleanup next step skips recent and running rows and formats created locally', () => {
  const now = Date.UTC(2026, 11, 11, 15);
  const recent = row('recent', { status: 'hidden', reason: 'confirmed-empty' }, {
    activityTimestamp: now - 3_600_000,
    createdTimestamp: Date.UTC(2026, 11, 9, 16, 7),
  });
  const safe = row('safe', { status: 'hidden', reason: 'confirmed-empty' }, {
    activityTimestamp: now - 10 * 86_400_000,
    createdTimestamp: Date.UTC(2026, 10, 30, 8, 5),
  });
  const data = new Map([
    [recent.occurrenceId, evidence(10)],
    [safe.occurrenceId, evidence(10)],
  ]);
  const review = buildCleanupReview(
    selectListingSessions([recent, safe], { showIgnored: true }, data), {}, data, [], now,
  );
  review.candidates[0]!.running = false;
  review.candidates[1]!.running = false;
  const detail = formatCleanupReview(review, 'confirmed-empty');
  const created = new Date(review.candidates[0]!.created!);
  const two = (value: number) => String(value).padStart(2, '0');
  const localCreated = `${two(created.getFullYear() % 100)}${two(created.getMonth() + 1)}${two(created.getDate())}-${two(created.getHours())}${two(created.getMinutes())}`;
  assert.match(detail, new RegExp(`created ${localCreated}`, 'u'));
  assert.doesNotMatch(detail, /created \d{4}-\d{2}-\d{2}T/u);
  assert.match(detail, /--only 2/u);
  review.candidates.forEach((candidate) => {
    candidate.recent = true;
    candidate.running = false;
  });
  const guarded = formatCleanupReview(review, 'confirmed-empty');
  assert.match(guarded, /All rows are recent or running; review before writing a script\./u);
  assert.doesNotMatch(guarded, /Write one-row script/u);
});

test('cleanup summary groups verified files, index-only rows and review-only rows', () => {
  const file = row('file', { status: 'hidden', reason: 'confirmed-empty' });
  const index = row('index', { status: 'hidden', reason: 'fix' }, {
    backing: { status: 'unresolved', reason: 'index only' },
  });
  const large = row('large');
  const data = new Map([
    [file.occurrenceId, evidence(100)],
    [index.occurrenceId, evidence(null)],
    [large.occurrenceId, evidence(CLEANUP_LARGE_REVIEW_ONLY_BYTES)],
  ]);
  const review = buildCleanupReview(selectListingSessions([file, index, large], { showIgnored: true }, data), {}, data);
  const text = formatCleanupReview(review);
  assert.ok(text.indexOf('FILES ON DISK') < text.indexOf('Confirmed empty chats'));
  assert.ok(text.indexOf('INDEX ENTRIES ONLY') < text.indexOf('/fix chats'));
  assert.ok(text.indexOf('REVIEW ONLY') < text.indexOf('Large chats'));
  assert.equal(review.categoryStorageGroups.get('fix-title'), 'index-only');
  assert.equal(review.categoryStorageGroups.get('confirmed-empty'), 'files-on-disk');
  assert.equal(review.categoryStorageGroups.get('large-review-only'), 'files-on-disk');
});

test('cleanup summary indents only verified uncatalogued subsets', () => {
  const independent = row('missing-workspace', { status: 'hidden', reason: 'confirmed-empty' }, {
    cleanupHints: [{
      code: 'workspace-missing', text: 'Missing', evidence: ['recorded cwd'], confidence: 'recorded',
    }],
  });
  const data = new Map([[independent.occurrenceId, evidence(100)]]);
  const review = buildCleanupReview(
    selectListingSessions([independent], { showIgnored: true }, data), {}, data,
  );
  const line = formatCleanupReview(review).split('\n')
    .find((item) => item.includes('project folder gone'))!;
  assert.doesNotMatch(line, /└/u);
});

test('cleanup summary aligns columns and collapses zero categories', () => {
  const file = row('align', { status: 'hidden', reason: 'confirmed-empty' });
  const data = new Map([[file.occurrenceId, evidence(1234)]]);
  const review = buildCleanupReview(selectListingSessions([file], { showIgnored: true }, data), {}, data);
  const lines = formatCleanupReview(review, null, { terminalWidth: 120 }).split('\n');
  const header = lines.find((line) => line.startsWith(' NAME'))!;
  const dataRow = lines.find((line) => line.includes('Confirmed empty chats'))!;
  const countColumn = header.indexOf('COUNT');
  const sizeColumn = header.indexOf('WHAT IT IS') - 12;
  assert.equal(dataRow.slice(countColumn, countColumn + 5).trim(), '1');
  assert.equal(dataRow.slice(sizeColumn, sizeColumn + 10).trim(), '1.2kb');
  assert.ok(!lines.some((line) => line.includes('Uncatalogued SDK folders')));
  assert.match(lines.at(-1)!, /Nothing found:.*duplicates/u);
});

test('cleanup terminal ANSI follows TTY and NO_COLOR conventions', () => {
  const one = row('one', { status: 'hidden', reason: 'confirmed-empty' });
  const two = row('two', { status: 'hidden', reason: 'confirmed-empty' });
  const deleted = row('deleted', { status: 'hidden', reason: 'deleted-in-client' });
  const data = new Map([
    [one.occurrenceId, evidence(10)],
    [two.occurrenceId, evidence(20)],
    [deleted.occurrenceId, evidence(30)],
  ]);
  const review = buildCleanupReview(selectListingSessions([one, two, deleted], { showIgnored: true }, data), {}, data);
  assert.equal(cleanupTerminalColor(false, undefined), false);
  assert.equal(cleanupTerminalColor(true, '1'), false);
  assert.equal(cleanupTerminalColor(true, undefined), true);
  assert.doesNotMatch(formatCleanupReview(review, null, { color: false }), /\u001b\[/u);
  assert.doesNotMatch(formatCleanupReview(review, null, {
    color: cleanupTerminalColor(false, undefined),
  }), /\u001b\[/u);
  assert.match(formatCleanupReview(review, null, {
    color: cleanupTerminalColor(true, undefined),
  }), /\u001b\[2m/u);
  assert.match(formatCleanupReview(review, 'confirmed-empty', {
    color: cleanupTerminalColor(true, undefined),
  }), /\u001b\[[12]m/u);
});

test('large review-only rows stay outside the distinct cleanup total', () => {
  const cleanup = row('cleanup', { status: 'hidden', reason: 'confirmed-empty' });
  const largeOnly = row('large-only');
  const data = new Map([
    [cleanup.occurrenceId, evidence(CLEANUP_LARGE_REVIEW_ONLY_BYTES - 1)],
    [largeOnly.occurrenceId, evidence(CLEANUP_LARGE_REVIEW_ONLY_BYTES)],
  ]);
  const selection = selectListingSessions([cleanup, largeOnly], { showIgnored: true }, data);
  const review = buildCleanupReview(selection, {}, data);
  assert.equal(review.distinctCandidates, 1);
  assert.equal(review.knownBytes, CLEANUP_LARGE_REVIEW_ONLY_BYTES - 1);
  assert.equal(review.largeReviewOnlyCandidates, 1);
  assert.equal(review.largeReviewOnlyKnownBytes, CLEANUP_LARGE_REVIEW_ONLY_BYTES);
  assert.match(formatCleanupReview(review), /Large chats \(20mb or more\)/u);
});

test('cleanup terminal dates compact within one year and use YYMMDD across years', () => {
  const first = row('date-one', { status: 'hidden', reason: 'confirmed-empty' }, {
    activityTimestamp: new Date(2026, 0, 2).getTime(),
  });
  const second = row('date-two', { status: 'hidden', reason: 'confirmed-empty' }, {
    activityTimestamp: new Date(2026, 11, 9).getTime(),
  });
  const old = row('date-old', { status: 'hidden', reason: 'confirmed-empty' }, {
    activityTimestamp: new Date(2025, 4, 6).getTime(),
  });
  const data = new Map([
    [first.occurrenceId, evidence(10)],
    [second.occurrenceId, evidence(10)],
  ]);
  const sameYear = buildCleanupReview(
    selectListingSessions([first, second], { showIgnored: true }, data), {}, data,
  );
  const compact = formatCleanupReview(sameYear, 'confirmed-empty');
  assert.match(compact, /Dates use MMDD\. Year: 2026\./u);
  assert.match(compact, /0102 \\|/u);
  assert.match(compact, /1209 \\|/u);
  data.set(old.occurrenceId, evidence(10));
  const mixedYears = buildCleanupReview(
    selectListingSessions([first, old], { showIgnored: true }, data), {}, data,
  );
  const full = formatCleanupReview(mixedYears, 'confirmed-empty');
  assert.match(full, /Dates use YYMMDD/u);
  assert.match(full, /260102 \\|/u);
  assert.match(full, /250506 \\|/u);
});

test('cleanup terminal byte sizes use fixed 1024-based units', () => {
  assert.equal(formatCleanupByteSize(512), '512b');
  assert.equal(formatCleanupByteSize(2253), '2.2kb');
  assert.equal(formatCleanupByteSize(2.25 * 1024 ** 2), '2.25mb');
  assert.equal(formatCleanupByteSize(1.99 * 1024 ** 3), '1.99gb');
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
  const folder = path.join(home, 'session-state', '11111111-2222-4333-8444-555555555555');
  const lockFolder = path.join(home, 'session-state', '.session-operation-locks');
  const optimisticFolder = path.join(home, 'session-state', 'optimistic-chat-11111111-2222-4333-8444-555555555555');
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(lockFolder, { recursive: true });
  await fs.mkdir(optimisticFolder, { recursive: true });
  await fs.writeFile(path.join(folder, 'state.lock'), 'lock');
  await fs.writeFile(path.join(lockFolder, 'active.lock'), 'lock');
  await fs.writeFile(path.join(optimisticFolder, 'state.lock'), 'lock');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const discovered = await discoverUncataloguedSdkFolders('C:\\fixture', [], { copilotHome: home });
  assert.equal(discovered.noEventFolders.length, 1);
  assert.equal(discovered.noEventFolders[0]!.sessionId, '11111111-2222-4333-8444-555555555555');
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
