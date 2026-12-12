import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { discoverCopilotAppCatalog } from '../src/session/app-catalog.ts';
import { formatSessionListing } from '../src/session/console-listing.ts';
import { formatSessionListingHtml } from '../src/session/basic-listing.ts';
import { formatDetailedSessionListingHtml } from '../src/session/detailed-listing.ts';
import { groupOccurrences } from '../src/session/listing-model.ts';
import { sessionSourceMetadata } from '../src/session/session-source-metadata.ts';
import { selectSdkSession } from '../src/session/sdk-export.ts';
import { ListingMetadataCache } from '../src/session/listing-metadata-cache.ts';
import type { SessionOccurrence } from '../src/session/sources.ts';

const IDS = {
  chat: '10000000-0000-4000-8000-111111111111',
  agent: '10000000-0000-4000-8000-222222222222',
  project: '10000000-0000-4000-8000-333333333333',
  cli: '10000000-0000-4000-8000-444444444444',
  cloud: '10000000-0000-4000-8000-555555555555',
  archived: '10000000-0000-4000-8000-666666666666',
};

async function fixture (context: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cce-app-catalog-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDataRoot = path.join(root, 'Code');
  const home = path.join(root, 'copilot');
  await fs.mkdir(userDataRoot, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  const databasePath = path.join(home, 'data.db');
  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA user_version = 229;
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY NOT NULL,
      title,
      session_type TEXT NOT NULL,
      created_at TEXT,
      updated_at TEXT,
      archived_at TEXT,
      execution_location TEXT,
      is_cloud_worker INTEGER,
      forked_from_session_id TEXT
    );
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, main_repo_path TEXT);
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY, project_id TEXT, workspace_type TEXT, name TEXT, branch TEXT,
      source_path TEXT, session_id TEXT, archived_at TEXT
    );
    CREATE TABLE workspace_session_aliases (session_id TEXT, workspace_id TEXT);
    CREATE TABLE workspace_side_chats (workspace_id TEXT, session_id TEXT);
  `);
  const insert = database.prepare(`INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const created = '2026-12-01T10:00:00.000Z';
  insert.run(IDS.chat, 'App chat', 'general_chat', created, '2026-12-08T10:00:00.000Z', null, 'local', 0, null);
  insert.run(IDS.agent, 'Agent run', 'agent', created, '2026-12-08T11:00:00.000Z', null, 'local', 0, null);
  insert.run(IDS.project, 'Project session', 'project', created, '2026-12-08T12:00:00.000Z', null, 'local', 0, null);
  insert.run(IDS.cli, 'CLI in app', 'cli_session', created, '2026-12-08T13:00:00.000Z', null, 'local', 0, null);
  insert.run(IDS.cloud, 'Cloud chat', 'general_chat', created, '2026-12-08T14:00:00.000Z', null, 'cloud', 1, null);
  insert.run(IDS.archived, 'Archived chat', 'general_chat', created, '2026-12-08T15:00:00.000Z', '2026-12-08T16:00:00.000Z', 'local', 0, null);
  insert.run('10000000-0000-4000-8000-777777777777', 42, 'general_chat', created, '2026-12-08T17:00:00.000Z', null, 'local', 0, null);
  database.prepare('INSERT INTO projects VALUES (?, ?, ?)').run('p1', 'catalog-project', path.join(root, 'catalog-project'));
  database.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('w1', 'p1', 'worktree', 'Main', 'feature/app-catalog', null, IDS.project, null);
  database.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('w2', 'p1', 'worktree', 'Alias', 'feature/chat-alias', null, null, null);
  database.prepare('INSERT INTO workspace_session_aliases VALUES (?, ?)').run(IDS.chat, 'w2');
  database.close();
  for (const id of [IDS.chat, IDS.agent, IDS.project, IDS.cli, IDS.archived]) {
    const directory = path.join(home, 'session-state', id);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'events.jsonl'), [
      { id: 'start', type: 'session.start', timestamp: created, data: { sessionId: id, version: 1, producer: 'synthetic-test' } },
      { id: 'prompt', type: 'user.message', timestamp: created, data: { content: `${id} prompt` } },
    ].map((event) => JSON.stringify(event)).join('\n'));
  }
  await fs.writeFile(path.join(home, 'session-state', IDS.cli, 'workspace.yaml'), `id: ${IDS.cli}\nclient_name: github/cli\nlast_client_name: github/autopilot\n`);
  return { root, userDataRoot, home, databasePath };
}

test('Copilot app catalog discovers reviewed item kinds, archive and local availability', async (context) => {
  const { userDataRoot, home } = await fixture(context);
  const result = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home });
  assert.equal(result.occurrences.length, 6);
  assert.equal(result.diagnostics.filter((item) => /Catalog session/.test(item.description)).length, 1);
  const byId = new Map(result.occurrences.map((row) => [row.sessionId, row]));
  assert.deepEqual(['chat', 'agent-session', 'project', 'cli-session', 'chat', 'chat'],
    Object.values(IDS).map((id) => byId.get(id)?.itemKind));
  assert.equal(byId.get(IDS.cli)?.client, 'copilot-cli');
  assert.equal(byId.get(IDS.cli)?.createdByClient, 'copilot-cli');
  assert.equal(byId.get(IDS.cli)?.lastUsedByClient, 'copilot-app');
  assert.equal(byId.get(IDS.chat)?.client, 'copilot-app');
  assert.equal(byId.get(IDS.archived)?.archived, true);
  assert.equal(byId.get(IDS.project)?.appCatalog?.workspaces[0]?.branch, 'feature/app-catalog');
  assert.equal(byId.get(IDS.chat)?.appCatalog?.workspaces[0]?.branch, 'feature/chat-alias');
  assert.equal(byId.get(IDS.chat)?.backing.status, 'verified');
  const cloud = byId.get(IDS.cloud)!;
  assert.equal(cloud.backing.status, 'unresolved');
  assert.match(cloud.backing.status === 'unresolved' ? cloud.backing.reason : '', /cloud execution/iu);
  assert.equal(sessionSourceMetadata(cloud).storage.value, 'remote-only');
  assert.ok(selectSdkSession(result.occurrences, `copilot-app:/${IDS.chat}`));
  assert.ok(selectSdkSession(result.occurrences, IDS.chat.slice(0, 8)));
});

test('an app catalog occurrence merges with an existing SDK route using checked backing identity', async (context) => {
  const { userDataRoot, home } = await fixture(context);
  const first = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home });
  const app = first.occurrences.find((row) => row.sessionId === IDS.cli)!;
  assert.equal(app.backing.status, 'verified');
  const existing: SessionOccurrence = {
    ...app,
    occurrenceId: 'cli-route', provider: 'copilot-cli', sessionId: `copilotcli:/${IDS.cli}`,
    route: 'vscode-index', selector: `copilotcli:/${IDS.cli}`, title: 'Existing CLI row', titleSource: 'index',
    appCatalog: undefined, client: 'copilot-cli', itemId: IDS.cli,
    provenance: { ...app.provenance, indexKey: `copilotcli:/${IDS.cli}` }, diagnostics: [],
  };
  const second = await discoverCopilotAppCatalog(userDataRoot, [existing], { copilotHome: home });
  const catalog = second.occurrences.find((row) => row.sessionId === IDS.cli)!;
  assert.equal(catalog.selector, `copilotcli:/${IDS.cli}`);
  assert.equal(groupOccurrences([existing, catalog]).length, 1);
  assert.equal(sessionSourceMetadata(catalog).selector.value, `copilotcli:/${IDS.cli}`);
});

test('future app cloud rows keep catalog cloud, repository and remote fields', async (context) => {
  const { userDataRoot, home, databasePath } = await fixture(context);
  const database = new DatabaseSync(databasePath);
  database.exec(`
    ALTER TABLE sessions ADD COLUMN model TEXT;
    ALTER TABLE sessions ADD COLUMN remote_session_mode TEXT;
    ALTER TABLE sessions ADD COLUMN remote_availability TEXT;
    ALTER TABLE sessions ADD COLUMN remote_create_state TEXT;
    ALTER TABLE sessions ADD COLUMN provider_id TEXT;
    ALTER TABLE sessions ADD COLUMN remote_connect_target TEXT;
    ALTER TABLE sessions ADD COLUMN total_nano_aiu REAL;
    ALTER TABLE sessions ADD COLUMN total_input_tokens INTEGER;
    ALTER TABLE sessions ADD COLUMN total_output_tokens INTEGER;
    ALTER TABLE projects ADD COLUMN github_owner TEXT;
    ALTER TABLE projects ADD COLUMN github_repo TEXT;
    ALTER TABLE workspaces ADD COLUMN source_pr_repo_full_name TEXT;
    ALTER TABLE workspaces ADD COLUMN source_pr_number INTEGER;
    ALTER TABLE workspaces ADD COLUMN source_pr_html_url TEXT;
    ALTER TABLE workspaces ADD COLUMN created_pr_repo_full_name TEXT;
    ALTER TABLE workspaces ADD COLUMN created_pr_number INTEGER;
    ALTER TABLE workspaces ADD COLUMN created_pr_html_url TEXT;
  `);
  database.prepare(`
    UPDATE sessions SET model = 'synthetic-model', remote_session_mode = 'export',
      remote_availability = 'ready', remote_create_state = 'completed',
      provider_id = 'synthetic-environment', remote_connect_target = 'synthetic-sandbox',
      total_nano_aiu = 123, total_input_tokens = 456, total_output_tokens = 789
    WHERE id = ?
  `).run(IDS.cloud);
  database.prepare('UPDATE projects SET github_owner = ?, github_repo = ?')
    .run('owner', 'repository');
  database.prepare('UPDATE workspaces SET project_id = ? WHERE session_id IS NULL')
    .run('p1');
  database.prepare('INSERT INTO workspace_session_aliases VALUES (?, ?)').run(IDS.cloud, 'w2');
  database.prepare('UPDATE workspaces SET source_pr_repo_full_name = ?, source_pr_number = ?, source_pr_html_url = ? WHERE id = ?')
    .run('owner/repository', 42, 'https://example.invalid/owner/repository/pull/42', 'w2');
  database.close();
  const result = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home });
  const cloud = result.occurrences.find((row) => row.sessionId === IDS.cloud)!;
  assert.equal(cloud.cloud?.repository, 'owner/repository');
  assert.equal(cloud.cloud?.environment, 'synthetic-sandbox');
  assert.equal(cloud.cloud?.status, 'completed');
  assert.equal(cloud.cloud?.branch, 'feature/chat-alias');
  assert.equal(cloud.cloud?.model, 'synthetic-model');
  assert.equal(cloud.cloud?.pullRequest?.number, 42);
  assert.equal(cloud.appCatalog?.model, 'synthetic-model');
  assert.equal(cloud.appCatalog?.totalInputTokens, 456);
  assert.match(formatSessionListing([cloud]), /cloud-github/u);
});

test('unknown app schema reports a diagnostic without guessed rows', async (context) => {
  const { userDataRoot, home, databasePath } = await fixture(context);
  const database = new DatabaseSync(databasePath);
  database.exec('PRAGMA user_version = 999');
  database.close();
  const result = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home });
  assert.deepEqual(result.occurrences, []);
  assert.match(result.diagnostics[0]?.description ?? '', /Unsupported Copilot app schema version 999/u);
});

test('app rows expose exact export selectors in terminal and HTML listings', async (context) => {
  const { userDataRoot, home } = await fixture(context);
  const result = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home });
  const chat = result.occurrences.find((row) => row.sessionId === IDS.chat)!;
  const source = sessionSourceMetadata(chat);
  assert.equal(source.selector.value, `copilot-app:/${IDS.chat}`);
  const terminal = formatSessionListing(result.occurrences, { now: Date.parse('2026-12-08T18:00:00Z') });
  assert.match(terminal, /Copilot app chat/u);
  assert.match(terminal, /Archived chat \[arch/u);
  assert.match(terminal, /100000000000400080001\s+\| App chat/u);
  assert.match(terminal, new RegExp(`copilot-app:/${IDS.chat}`, 'u'));
  const basic = formatSessionListingHtml(result.occurrences, {}, '2026-12-08T18:00:00.000Z');
  assert.match(basic, /Copilot app chat/u);
  assert.match(basic, /Archived chat \[archived\]/u);
  assert.match(basic, /Copilot app catalog entry/u);
  const detailed = formatDetailedSessionListingHtml(result.occurrences, new Map(), {}, '2026-12-08T18:00:00.000Z');
  assert.match(detailed, /Copilot app chat/u);
  assert.match(detailed, new RegExp(`copilot-app:/${IDS.chat}`, 'u'));
  assert.match(detailed, /feature\/app-catalog/u);
});


test('direct Copilot app backings reuse persistent listing summaries', async (context) => {
  const { root, userDataRoot, home } = await fixture(context);
  const cacheRoot = path.join(root, 'cache');
  const cold = await ListingMetadataCache.open({ root: cacheRoot });
  const first = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home, listingCache: cold });
  await cold.flush();
  assert.equal(cold.snapshot().writes, 1);

  const warm = await ListingMetadataCache.open({ root: cacheRoot });
  const second = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home, listingCache: warm });
  await warm.flush();
  assert.ok(warm.snapshot().hits >= 5);
  assert.equal(warm.snapshot().misses, 0);
  assert.equal(warm.snapshot().writes, 0);
  assert.deepEqual(second.occurrences.map((row) => ({
    id: row.sessionId, promptCount: row.promptCount, listingPrompts: row.listingPrompts, backing: row.backing,
  })), first.occurrences.map((row) => ({
    id: row.sessionId, promptCount: row.promptCount, listingPrompts: row.listingPrompts, backing: row.backing,
  })));
});

test('direct Copilot app backings expose recorded sub-agent scopes', async (context) => {
  const { userDataRoot, home } = await fixture(context);
  const file = path.join(home, 'session-state', IDS.chat, 'events.jsonl');
  await fs.appendFile(file, `\n${[
    {
      id: 'delegate', type: 'tool.execution_start',
      data: { toolCallId: 'delegate-call', toolName: 'task', arguments: { prompt: 'Delegate work', mode: 'background' } },
    },
    {
      id: 'binding', type: 'subagent.started', agentId: 'app-child',
      data: { toolCallId: 'delegate-call', agentDisplayName: 'App child' },
    },
  ].map((event) => JSON.stringify(event)).join('\n')}`);
  const result = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home });
  const children = result.occurrences.filter((row) => row.backing.status === 'verified'
    && row.backing.source.kind === 'sdk-events' && row.backing.source.scope.kind === 'subagent');
  assert.equal(children.length, 1);
  assert.equal(children[0]?.promptCount, 1);
  assert.equal(children[0]?.sessionId, `copilot-app:/${IDS.chat}#subagent/delegate-call`);
});


test('Copilot app export identity refuses workspace metadata for another session', async (context) => {
  const { userDataRoot, home } = await fixture(context);
  await fs.writeFile(path.join(home, 'session-state', IDS.chat, 'workspace.yaml'), 'id: another-session\n');
  const result = await discoverCopilotAppCatalog(userDataRoot, [], { copilotHome: home });
  const chat = result.occurrences.find((row) => row.sessionId === IDS.chat)!;
  assert.equal(chat.backing.status, 'unresolved');
  assert.equal(sessionSourceMetadata(chat).selector.value, null);
  assert.match(chat.backing.status === 'unresolved' ? chat.backing.reason : '', /workspace\.yaml identity/u);
});
