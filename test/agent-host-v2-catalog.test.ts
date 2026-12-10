import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { formatSessionListing } from '../src/session/console-listing.ts';
import { snapshotSdkSelection } from '../src/session/sdk-capture.ts';
import { discardCapture } from '../src/session/source-cache.ts';
import { inventorySessions } from '../src/session/inventory.ts';
import { defaultChat } from '../src/session/provider-identity.ts';
import { selectListingSessions } from '../src/session/listing-selection.ts';

async function fixture (context: test.TestContext) {
  const base = path.join(process.env.CCE_CACHE_DIR!, `wi093-${randomUUID()}`);
  context.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'Code');
  const home = path.join(base, 'copilot');
  const workspace = path.join(root, 'User', 'workspaceStorage', 'hash');
  const catalogPath = path.join(root, 'User', 'globalStorage', 'agent-host.db');
  await fs.mkdir(workspace, { recursive: true });
  await fs.mkdir(path.dirname(catalogPath), { recursive: true });
  const index = new DatabaseSync(path.join(workspace, 'state.vscdb'));
  index.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
  index.close();
  return {
    root, home, workspace, catalogPath,
    async entries (keys: string[]) {
      const database = new DatabaseSync(path.join(workspace, 'state.vscdb'));
      const values = Object.fromEntries(keys.map((key) => [key, {}]));
      database.prepare('INSERT INTO ItemTable VALUES (?, ?)').run(
        'chat.ChatSessionStore.index', JSON.stringify({ version: 1, entries: values }),
      );
      database.close();
    },
    async events (id: string) {
      const file = path.join(home, 'session-state', id, 'events.jsonl');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, `${JSON.stringify({
        id: 'start', type: 'session.start', data: { sessionId: id, version: 1, producer: 'synthetic-test' },
      })}\n`);
    },
  };
}

function v2Schema (database: DatabaseSync) {
  database.exec(`
    CREATE TABLE session_chat_catalogs (session_uri TEXT PRIMARY KEY, authority_version INTEGER);
    CREATE TABLE session_chats (session_uri TEXT, chat_uri TEXT, provider_data TEXT);
    CREATE TABLE chats_v2 (
      chat_uri TEXT PRIMARY KEY, owner_session_uri TEXT, provider_data TEXT,
      metadata TEXT NOT NULL, parent_chat TEXT, tombstoned INTEGER
    );
  `);
}

function v2Row (
  database: DatabaseSync, owner: string, chat: string, sdkSessionId: string | null,
  options: { title?: string; parent?: string | null; tombstoned?: boolean; malformed?: boolean } = {},
) {
  database.prepare('INSERT INTO chats_v2 VALUES (?, ?, ?, ?, ?, ?)').run(
    chat, `copilotcli:/${owner}`, options.malformed ? '{bad' : sdkSessionId === null ? null : JSON.stringify({ sdkSessionId }),
    JSON.stringify({ data: options.title === undefined ? {} : { summary: options.title }, metadataVersion: 1 }),
    options.parent ?? null, options.tombstoned ? 1 : 0,
  );
}

test('V1-only Agent Host databases keep the legacy catalog path', async (context) => {
  const item = await fixture(context);
  const owner = 'legacy-owner';
  const key = `agent-host-copilotcli:/${owner}`;
  await item.entries([key]);
  await item.events('legacy-backing');
  const database = new DatabaseSync(item.catalogPath);
  database.exec('CREATE TABLE session_chats (session_uri TEXT, chat_uri TEXT, provider_data TEXT)');
  database.prepare('INSERT INTO session_chats VALUES (?, ?, ?)').run(
    `copilotcli:/${owner}`, defaultChat(`copilotcli:/${owner}`), JSON.stringify({ sdkSessionId: 'legacy-backing' }),
  );
  database.close();
  const result = await inventorySessions(item.root, { copilotHome: item.home });
  const row = result.occurrences.find((candidate) => candidate.sessionId === key)!;
  assert.equal(row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
    ? row.backing.source.sessionId : null, 'legacy-backing');
  assert.match(row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
    ? row.backing.source.identityEvidence[0]! : '', /session_chats\.provider_data/u);
});

test('V2 authority uses chats_v2, ignores stale session_chats and supplies a missing title', async (context) => {
  const item = await fixture(context);
  const owner = 'v2-owner';
  const session = `copilotcli:/${owner}`;
  const key = `agent-host-${session}`;
  const chat = defaultChat(session);
  await item.entries([key]);
  await item.events('v2-backing');
  const database = new DatabaseSync(item.catalogPath);
  v2Schema(database);
  database.prepare('INSERT INTO session_chat_catalogs VALUES (?, 2)').run(session);
  database.prepare('INSERT INTO session_chats VALUES (?, ?, ?)').run(session, chat, JSON.stringify({ sdkSessionId: 'stale-backing' }));
  v2Row(database, owner, chat, 'v2-backing', { title: 'V2 catalog title' });
  database.close();
  const result = await inventorySessions(item.root, { copilotHome: item.home });
  const row = result.occurrences.find((candidate) => candidate.sessionId === key)!;
  assert.equal(row.title, 'V2 catalog title');
  assert.equal(row.titleSource, 'catalog');
  assert.equal(row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
    ? row.backing.source.sessionId : null, 'v2-backing');
  assert.match(row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
    ? row.backing.source.identityEvidence[0]! : '', /chats_v2\.provider_data/u);
  if (row.backing.status !== 'verified' || row.backing.source.kind !== 'sdk-events')
    throw new Error('Expected a verified V2 SDK source.');
  const capture = await snapshotSdkSelection({ source: row.backing.source, occurrence: row });
  try {
    const saved = JSON.parse(await fs.readFile(path.join(capture.directory, 'source-snapshot.json'), 'utf8'));
    assert.ok(saved.identityRows.some((identity: { evidence: string }) => identity.evidence.includes(':chats_v2.provider_data:')));
  } finally {
    await discardCapture(capture.directory);
  }
});

test('tombstoned V2 chats are hidden by default and keep a recorded cleanup hint', async (context) => {
  const item = await fixture(context);
  const owner = 'deleted-owner';
  const session = `copilotcli:/${owner}`;
  const key = `agent-host-${session}`;
  await item.entries([key]);
  await item.events('deleted-backing');
  const database = new DatabaseSync(item.catalogPath);
  v2Schema(database);
  database.prepare('INSERT INTO session_chat_catalogs VALUES (?, 2)').run(session);
  v2Row(database, owner, defaultChat(session), 'deleted-backing', { tombstoned: true });
  database.close();
  const result = await inventorySessions(item.root, { copilotHome: item.home });
  const row = result.occurrences.find((candidate) => candidate.sessionId === key)!;
  assert.deepEqual(row.visibility, { status: 'hidden', reason: 'deleted-in-client' });
  assert.equal(row.cleanupHints?.[0]?.code, 'deleted-in-client');
  assert.equal(row.cleanupHints?.[0]?.confidence, 'recorded');
  assert.equal(selectListingSessions(result.occurrences).selectedGroups.length, 0);
  assert.equal(selectListingSessions(result.occurrences, { showIgnored: true }).selectedGroups.length, 1);
  assert.equal(selectListingSessions(result.occurrences, { hints: ['deleted-in-client'] }).selectedGroups.length, 1);
  assert.match(formatSessionListing(result.occurrences), /1 chat deleted in VS Code is hidden. Add --show-ignored to show it\./u);
});

test('V2 diagnostics cover missing and malformed public provider data but skip private children', async (context) => {
  const item = await fixture(context);
  const owner = 'diagnostic-owner';
  const session = `copilotcli:/${owner}`;
  const key = `agent-host-${session}`;
  await item.entries([key]);
  await item.events('valid-backing');
  const database = new DatabaseSync(item.catalogPath);
  v2Schema(database);
  database.prepare('INSERT INTO session_chat_catalogs VALUES (?, 2)').run(session);
  const valid = defaultChat(session);
  v2Row(database, owner, valid, 'valid-backing');
  v2Row(database, owner, `ahp-chat://missing/${Buffer.from(session).toString('base64url')}`, null);
  v2Row(database, owner, `ahp-chat://malformed/${Buffer.from(session).toString('base64url')}`, null, { malformed: true });
  v2Row(database, owner, `ahp-chat://private/${Buffer.from(session).toString('base64url')}`, null, { parent: valid });
  database.close();
  const result = await inventorySessions(item.root, { copilotHome: item.home });
  const row = result.occurrences.find((candidate) => candidate.sessionId === key)!;
  assert.ok(row.diagnostics.some((diagnostic) => /has no provider_data mapping/u.test(diagnostic.description)));
  assert.ok(row.diagnostics.some((diagnostic) => /has malformed provider_data/u.test(diagnostic.description)));
  assert.ok(!row.diagnostics.some((diagnostic) => /private/u.test(diagnostic.description)));
  assert.equal(result.diagnostics.filter((diagnostic) => diagnostic.description.startsWith('Agent Host V2')).length, 2);
});

test('one database can keep V1 authority for one session and V2 authority for another', async (context) => {
  const item = await fixture(context);
  const legacyOwner = 'mixed-legacy';
  const v2Owner = 'mixed-v2';
  const legacySession = `copilotcli:/${legacyOwner}`;
  const v2Session = `copilotcli:/${v2Owner}`;
  const legacyKey = `agent-host-${legacySession}`;
  const v2Key = `agent-host-${v2Session}`;
  await item.entries([legacyKey, v2Key]);
  await item.events('legacy-mixed');
  await item.events('v2-mixed');
  const database = new DatabaseSync(item.catalogPath);
  v2Schema(database);
  database.prepare('INSERT INTO session_chat_catalogs VALUES (?, 1), (?, 2)').run(legacySession, v2Session);
  database.prepare('INSERT INTO session_chats VALUES (?, ?, ?), (?, ?, ?)').run(
    legacySession, defaultChat(legacySession), JSON.stringify({ sdkSessionId: 'legacy-mixed' }),
    v2Session, defaultChat(v2Session), JSON.stringify({ sdkSessionId: 'stale-mixed' }),
  );
  v2Row(database, legacyOwner, `ahp-chat://ignored/${Buffer.from(legacySession).toString('base64url')}`, 'wrong-authority');
  v2Row(database, v2Owner, defaultChat(v2Session), 'v2-mixed');
  database.close();
  const result = await inventorySessions(item.root, { copilotHome: item.home });
  const rows = new Map(result.occurrences.map((row) => [row.sessionId, row]));
  const backing = (key: string) => {
    const row = rows.get(key)!;
    return row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
      ? row.backing.source.sessionId : null;
  };
  assert.equal(backing(legacyKey), 'legacy-mixed');
  assert.equal(backing(v2Key), 'v2-mixed');
});
