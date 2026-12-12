import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { inventorySessions } from '../src/session/inventory.ts';
import { discoverVscodeCloudSessions } from '../src/session/cloud-sessions.ts';
import { buildChatInfo, selectChatInfoOccurrence } from '../src/session/chat-info.ts';
import { formatSessionListing } from '../src/session/console-listing.ts';
import { formatSessionListingHtml } from '../src/session/basic-listing.ts';
import { formatListingJson } from '../src/session/listing-output.ts';
import { listingMetadataMap } from '../src/session/listing-metadata.ts';
import { groupOccurrences } from '../src/session/listing-model.ts';
import { selectListingSessions } from '../src/session/listing-selection.ts';
import type { SessionOccurrence, SdkFolderMetadata } from '../src/session/sources.ts';

const TASK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ENVIRONMENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CLOUD_SESSION = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function writeState (file: string, values: Record<string, unknown>): void {
  const database = new DatabaseSync(file);
  try {
    database.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)');
    const insert = database.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(values))
      insert.run(key, JSON.stringify(value));
  } finally {
    database.close();
  }
}

test('cloud caches produce one row with local-only fields and a copyable task selector', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cce-cloud-location-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = path.join(root, 'User', 'workspaceStorage', 'first');
  const second = path.join(root, 'User', 'workspaceStorage', 'second');
  const global = path.join(root, 'User', 'globalStorage');
  await Promise.all([first, second, global].map((folder) => fs.mkdir(folder, { recursive: true })));
  await fs.writeFile(path.join(first, 'workspace.json'), JSON.stringify({ folder: pathToUri(path.join(root, 'repo')) }));
  const model = {
    providerType: 'cloud-sandbox-task',
    resource: `cloud-sandbox-task:/${TASK}`,
    legacyResource: `remote-cloudsandbox__${ENVIRONMENT}-copilot:/${CLOUD_SESSION}`,
    label: 'Synthetic cloud task',
    description: 'owner/repository',
    status: 1,
    statusKnown: true,
    archived: false,
    timing: {
      created: 1_700_000_000_000,
      lastRequestStarted: 1_700_000_001_000,
      lastRequestEnded: 1_700_000_002_000,
    },
  };
  writeState(path.join(first, 'state.vscdb'), {
    'agentSessions.model.cache': [model],
    'agentSessions.state.cache': [{ resource: model.resource, read: 1_700_000_003_000 }],
    'chat.ChatSessionStore.index': {
      version: 1,
      entries: { [model.resource]: { title: model.label, timing: model.timing } },
    },
  });
  writeState(path.join(second, 'state.vscdb'), { 'agentSessions.model.cache': [model] });
  writeState(path.join(global, 'state.vscdb'), {
    'sessions.cloudSandbox.inventory.synthetic': {
      version: 1,
      sessions: [{
        taskId: TASK, name: model.label, repoName: model.description,
        eventType: 'synthetic_event', isArchived: false, hasRepository: true,
        environmentId: ENVIRONMENT, sessionId: CLOUD_SESSION,
        updatedAt: '2026-12-12T18:00:00.000Z',
      }],
    },
  });
  const cloudDiscovery = await discoverVscodeCloudSessions(root);
  const inventory = await inventorySessions(root, { copilotHome: path.join(root, 'copilot') });
  const cloudRows = inventory.occurrences.filter((row) => row.cloud);
  assert.equal(cloudRows.length, 3,
    `two model references and one index reference are kept before grouping: ${cloudRows.map((row) => row.route).join(',')}; discovered ${cloudDiscovery.occurrences.length}; ${cloudDiscovery.diagnostics.map((item) => item.description).join(',')}`);
  const groups = groupOccurrences(cloudRows);
  assert.equal(groups.length, 1);
  const selected = selectListingSessions(inventory.occurrences, { locations: ['cloud-github'] });
  assert.equal(selected.selectedGroups.length, 1);
  const row = groups[0]!.representative;
  assert.equal(row.cloud?.seenInWorkspaces, 2);
  assert.equal(row.cloud?.repository, 'owner/repository');
  assert.equal(row.cloud?.environmentId, ENVIRONMENT);
  assert.equal(row.cloud?.status, 1);
  assert.equal(row.cloud?.eventType, 'synthetic_event');
  assert.equal(selected.metadata.get(selected.selectedGroups[0]!.key)?.location.value, 'cloud-github');

  const terminal = formatSessionListing(inventory.occurrences, { locations: ['cloud-github'] });
  assert.match(terminal, /seen in 2 workspaces/u);
  assert.match(terminal, /conversation on GitHub · not stored locally/u);
  const json = JSON.parse(formatListingJson(selected));
  assert.equal(json.conversations[0].location, 'cloud-github');
  assert.equal(json.conversations[0].cloud.status, 1);
  assert.match(formatSessionListingHtml(inventory.occurrences, { locations: ['cloud-github'] }), /meaning unknown/u);

  const chosen = selectChatInfoOccurrence(inventory, TASK.slice(0, 8));
  const info = await buildChatInfo(inventory, chosen, root);
  assert.equal(info.location, 'cloud-github');
  assert.equal(info.exportSupport, 'no');
  assert.match(info.exportReason ?? '', /not stored locally/u);
  assert.match(info.exportCommand, /Chat Sessions/u);
});

function pathToUri (folder: string): string {
  const normalized = path.resolve(folder).replaceAll('\\', '/');
  return `file:///${normalized.replace(/^([A-Za-z]):/u, '$1:')}`;
}

function sdkFolder (cwd: string, repository: string, gitRoot: string): SdkFolderMetadata {
  return {
    id: null, cwd, gitRoot, repository, hostType: 'github', repositoryHost: 'github.com',
    branch: 'main', headCommit: null, name: null, forkCount: null, createdAt: null,
    updatedAt: null, clientName: 'vscode-agent-host', lastClientName: null,
  };
}

function occurrence (id: string, cwd: string, repository: string, gitRoot: string): SessionOccurrence {
  const folder = sdkFolder(cwd, repository, gitRoot);
  const provenance = {
    userDataRoot: path.dirname(cwd), workspaceStoragePath: path.join(path.dirname(cwd), 'workspaceStorage', id),
    workspaceIdentity: { kind: 'folder' as const, uri: pathToUri(cwd) },
  };
  return {
    occurrenceId: `row:${id}`, provider: 'agent-host', sessionId: `agent-host-copilotcli:/${id}`,
    title: id, titleSource: 'fallback', activityTimestamp: 1_700_000_000_000,
    activitySource: 'filesystem', createdTimestamp: null, promptCount: 0, sdkFolder: folder,
    provenance, backing: {
      status: 'verified', source: {
        kind: 'sdk-events', provider: 'agent-host', sessionId: id, path: path.join(cwd, 'events.jsonl'),
        schemaVersion: 1, producer: null, scope: { kind: 'main' }, chatIdentity: id,
        provenance, identityEvidence: [], identityWarnings: [], scopeWarnings: [], sha256: id,
      },
    },
    visibility: { status: 'included' }, diagnostics: [], route: 'sdk-folder-scan',
  };
}

test('location and repo filters use known metadata and a same-repo main folder hint', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cce-location-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const main = path.join(root, 'main');
  await fs.mkdir(main, { recursive: true });
  const gone = path.join(root, 'gone.worktrees', 'old');
  const existing = occurrence('11111111-1111-4111-8111-111111111111', main, 'owner/repository', main);
  const missing = occurrence('22222222-2222-4222-8222-222222222222', gone, 'owner/repository', gone);
  missing.title = `${'A very long first prompt describes the task in detail. '.repeat(10)}`;
  const groups = groupOccurrences([existing, missing]);
  const metadata = listingMetadataMap(groups, new Map());
  const missingMetadata = metadata.get(groups.find((group) => group.representative === missing)!.key)!;
  const existingMetadata = metadata.get(groups.find((group) => group.representative === existing)!.key)!;
  assert.equal(existingMetadata.location.value, 'local-repo');
  assert.equal(missingMetadata.location.value, 'worktree');
  assert.equal(missingMetadata.mainFolderHint.value, main);
  assert.equal(selectListingSessions([existing, missing], { repositories: ['REPOSITORY'] }).selectedGroups.length, 2);
  assert.equal(selectListingSessions([existing, missing], { locations: ['local-repo'] }).selectedGroups.length, 1);
  assert.equal(selectListingSessions([existing, missing], { locations: ['worktree'] }).selectedGroups.length, 1);
  const listing = formatSessionListing([existing, missing]);
  const hintLine = listing.split('\n').find((line) => line.startsWith('Main folder hint'));
  assert.ok(hintLine);
  assert.match(hintLine!, /^Main folder hint · .{1,60}… · /u);
  assert.ok(hintLine!.endsWith(main));
  assert.doesNotMatch(hintLine!, /A very long first prompt.*A very long first prompt/u);
});
