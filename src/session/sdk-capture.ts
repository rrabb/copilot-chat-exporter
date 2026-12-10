import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SdkSelection } from './sdk-export.ts';
import { readChatIndex } from './inventory.ts';
import { readSdkEvents, childScopes } from './sdk-events.ts';
import { copilotHomeOf } from './sdk-usage.ts';
import { createSourceCacheDirectory, discardCapture } from './source-cache.ts';
import { snapshotFile, sourceStamp } from './source-snapshot.ts';
import type { SourceCopy } from './source-snapshot.ts';
import { createProviderSourceResolver, workspaceClientMetadata } from './provider-sources.ts';
import type { SdkEventSource, SessionOccurrence } from './sources.ts';

const USAGE_COLUMNS = ['id', 'session_id', 'created_at', 'agent_id', 'model', 'input_tokens', 'cache_read_tokens',
  'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'total_nano_aiu', 'duration_ms'];

/** A read transaction selects all agents of one backing, not the unrelated ledger or other tables. */
async function snapshotUsage (source: string, destination: string, sessionId: string): Promise<SourceCopy | undefined> {
  let before;
  try {
    before = await sourceStamp(source);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
  const copiedAt = new Date().toISOString();
  const input = new DatabaseSync(source, { readOnly: true });
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const output = new DatabaseSync(destination);
  let missingTable = false;
  try {
    input.exec('BEGIN');
    missingTable = input.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='assistant_usage_events'").get() === undefined;
    const query = missingTable ? undefined
      : input.prepare(`SELECT ${USAGE_COLUMNS.join(', ')} FROM assistant_usage_events WHERE session_id = ? ORDER BY id`);
    query?.setReadBigInts(true);
    const rows = query?.all(sessionId) ?? [];
    output.exec(`CREATE TABLE assistant_usage_events (${USAGE_COLUMNS.map((name) =>
      `${name} ${['session_id', 'created_at', 'agent_id', 'model'].includes(name) ? 'TEXT' : 'INTEGER'}`).join(', ')})`);
    output.exec('BEGIN');
    const insert = output.prepare(`INSERT INTO assistant_usage_events VALUES (${USAGE_COLUMNS.map(() => '?').join(', ')})`);
    for (const row of rows)
      insert.run(...USAGE_COLUMNS.map((key) => row[key]!));
    output.exec('COMMIT');
    input.exec('COMMIT');
  } finally {
    input.close();
    output.close();
  }
  const after = await sourceStamp(source);
  const bytes = await fs.readFile(destination);
  return { source, destination, before, after, copiedAt, size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), method: 'sqlite-rows',
    ...(missingTable ? { notices: ['The SDK usage table is absent; using recorded event usage.'] } : {}),
    changedDuringCopy: before.size !== after.size || before.mtimeMs !== after.mtimeMs, skippedTrailingRecord: false };
}

async function selectedMetadata (selection: SdkSelection) {
  const rows: Array<{ evidence: string; key: string; value: string | null }> = [];
  for (const evidence of selection.source.identityEvidence) {
    const metadata = evidence.indexOf(':session_metadata.');
    const legacyCatalog = evidence.indexOf(':session_chats.provider_data:');
    const v2Catalog = evidence.indexOf(':chats_v2.provider_data:');
    const app = evidence.indexOf(':sessions.id=');
    if (metadata < 0 && legacyCatalog < 0 && v2Catalog < 0 && app < 0)
      continue;
    const marker = app >= 0 ? app : metadata >= 0 ? metadata : legacyCatalog >= 0 ? legacyCatalog : v2Catalog;
    const file = evidence.slice(0, marker);
    const database = new DatabaseSync(file, { readOnly: true });
    try {
      const key = app >= 0 ? evidence.slice(app + ':sessions.id='.length)
        : metadata >= 0 ? evidence.slice(metadata + ':session_metadata.'.length)
          : legacyCatalog >= 0 ? evidence.slice(legacyCatalog + ':session_chats.provider_data:'.length)
            : evidence.slice(v2Catalog + ':chats_v2.provider_data:'.length);
      const values = app >= 0
        ? database.prepare('SELECT id AS value FROM sessions WHERE id = ?').all(key)
        : metadata >= 0
          ? database.prepare('SELECT value FROM session_metadata WHERE key = ?').all(key)
          : legacyCatalog >= 0
            ? database.prepare('SELECT provider_data AS value FROM session_chats WHERE chat_uri = ?').all(key)
            : database.prepare('SELECT provider_data AS value FROM chats_v2 WHERE chat_uri = ?').all(key);
      if (values.length !== 1 || (values[0]!.value !== null && typeof values[0]!.value !== 'string'))
        throw new Error(app >= 0
          ? 'Selected Copilot app mapping changed during capture. Retry with a fresh selector.'
          : 'Selected provider identity changed during capture. Retry with a fresh selector.');
      const value = values[0]!.value;
      if (app >= 0) {
        if (value !== selection.source.sessionId)
          throw new Error('Selected Copilot app mapping changed during capture. Retry with a fresh selector.');
      } else if (typeof value === 'string') {
        const parsed: unknown = JSON.parse(value);
        if (typeof parsed !== 'object' || parsed === null || !('sdkSessionId' in parsed)
          || parsed.sdkSessionId !== selection.source.sessionId)
          throw new Error('Selected provider mapping changed during capture. Retry with a fresh selector.');
      }
      rows.push({ evidence, key, value: typeof value === 'string' ? value : null });
    } finally {
      database.close();
    }
  }
  return rows;
}

export interface SdkCapture {
  directory: string;
  selection: SdkSelection;
  copy: SourceCopy;
  files: SourceCopy[];
}

/** Metadata discovery precedes this capture. Validate event identity only on the fixed copy. */
export async function snapshotSdkSelection (selection: SdkSelection): Promise<SdkCapture> {
  if (selection.source.scope.kind !== 'main')
    throw new Error('Single-chat capture requires an exact main-chat identity.');
  const directory = await createSourceCacheDirectory('cce-sources-');
  try {
    const destination = path.join(directory, 'copilot', 'session-state', selection.source.sessionId, 'events.jsonl');
    const copy = await snapshotFile(selection.source.path, destination);
    copy.captureDirectory = directory;
    const log = await readSdkEvents(destination, selection.source.sessionId);
    let resolvedSource: SdkEventSource;
    if (selection.source.provider === 'direct-path' && selection.occurrence.route === 'sdk-folder-scan') {
      resolvedSource = selection.source;
    } else if (selection.source.provider === 'copilot-app') {
      const home = copilotHomeOf(selection.source.path);
      await workspaceClientMetadata(home, selection.source.sessionId, true);
      const identityRows = await selectedMetadata(selection);
      if (!identityRows.some((row) => row.evidence.includes(':sessions.id=')))
        throw new Error('Selected Copilot app identity was not rechecked during capture.');
      resolvedSource = selection.source;
    } else {
      const resolved = await createProviderSourceResolver({
        copilotHome: copilotHomeOf(selection.source.path), identityOnly: true,
      }).resolve(selection.occurrence.sessionId, selection.source.provenance);
      if (resolved.source.sessionId !== selection.source.sessionId || resolved.source.chatIdentity !== selection.source.chatIdentity)
        throw new Error('Selected provider mapping changed during capture. Retry with a fresh selector.');
      resolvedSource = resolved.source;
    }
    const metadata = await selectedMetadata({ ...selection, source: resolvedSource });
    const usage = await snapshotUsage(path.join(copilotHomeOf(selection.source.path), 'session-store.db'),
      path.join(directory, 'copilot', 'session-store.db'), selection.source.sessionId);
    copy.notices = usage?.notices;
    const source = { ...resolvedSource, path: destination, sha256: log.sha256, producer: log.producer,
      scopeWarnings: childScopes(log.events).problems.map((problem) =>
        `${problem.reason} Affected child remains unresolved; main scope is independently verified.`) };
    const capturedSelection = { occurrence: { ...selection.occurrence, backing: { status: 'verified' as const, source } }, source };
    const result = { directory, selection: capturedSelection, copy, files: [copy, ...(usage ? [usage] : [])] };
    const index = selection.occurrence.route === 'sdk-folder-scan' ? undefined
      : readChatIndex(selection.occurrence.provenance.workspaceStoragePath).entries.get(selection.occurrence.sessionId);
    await fs.writeFile(path.join(directory, 'source-snapshot.json'), `${JSON.stringify({
      ...result, selectedIndex: index, identityRows: metadata, usage: usage ? 'selected rows' : 'source database absent',
    }, null, 2)}\n`);
    return result;
  } catch (error) {
    await discardCapture(directory);
    throw error;
  }
}


/** Freeze a caller-selected SDK event file without assigning an app, CLI, Agent Host or project identity. */
export async function snapshotDirectSdkEvents (file: string): Promise<SdkCapture> {
  const sourcePath = path.resolve(file);
  const directory = await createSourceCacheDirectory('cce-sources-');
  try {
    const destination = path.join(directory, 'copilot', 'session-state', 'direct', 'events.jsonl');
    const copy = await snapshotFile(sourcePath, destination);
    copy.captureDirectory = directory;
    const log = await readSdkEvents(destination, null);
    const provenance = {
      userDataRoot: '', workspaceStoragePath: path.dirname(sourcePath),
    };
    const source: SdkEventSource = {
      kind: 'sdk-events', provider: 'direct-path', sessionId: log.sessionId, path: destination,
      schemaVersion: 1, producer: log.producer, scope: { kind: 'main' },
      chatIdentity: `direct-path:${sourcePath}`, provenance,
      identityEvidence: [`${sourcePath}:frozen session.start ID and version`], identityWarnings: [],
      scopeWarnings: childScopes(log.events).problems.map((problem) =>
        `${problem.reason} Affected child remains unresolved; main scope is independently verified.`),
      sha256: log.sha256, validation: 'full',
    };
    const occurrence: SessionOccurrence = {
      occurrenceId: `direct-path:${sourcePath}`, provider: 'unknown', sessionId: log.sessionId,
      title: 'Direct SDK event file', titleSource: 'fallback', activityTimestamp: null, activitySource: 'unknown',
      provenance, backing: { status: 'verified', source }, visibility: { status: 'included' }, diagnostics: [],
      route: 'direct-path', storage: 'sdk-events', client: 'unknown', itemKind: null, execution: 'unknown',
      itemId: null, chatId: null, sdkSessionId: log.sessionId,
    };
    const selection = { occurrence, source };
    const result = { directory, selection, copy, files: [copy] };
    await fs.writeFile(path.join(directory, 'source-snapshot.json'), `${JSON.stringify({
      ...result, identityRows: [], route: 'direct-path', claims: 'none',
    }, null, 2)}\n`);
    return result;
  } catch (error) {
    await discardCapture(directory);
    throw error;
  }
}
