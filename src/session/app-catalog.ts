import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { workspaceClientMetadata } from './provider-sources.ts';
import { eventLineRanges, isCachedSdkSummary, readCachedPrompt, sdkPromptRange, type CachedSdkSummary } from './listing-cache-records.ts';
import { createListingFileCache, readListingFile } from './listing-file-cache.ts';
import { eventsInScope, readSdkEvents } from './sdk-events.ts';
import type { ProviderResolverOptions } from './provider-sources.ts';
import { occurrenceId } from './occurrence.ts';
import type {
  AppCatalogMetadata, AppCatalogWorkspace, InventoryDiagnostic, SessionClient, SessionExecution,
  SessionItemKind, SessionOccurrence, SourceProvenance,
} from './sources.ts';

const APP_SCHEMA_VERSION = 229;
const APP_SDK_CACHE_VERSION = 102;
const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  sessions: ['id', 'title', 'session_type', 'created_at', 'updated_at', 'archived_at',
    'execution_location', 'is_cloud_worker', 'forked_from_session_id'],
  projects: ['id', 'name', 'main_repo_path'],
  workspaces: ['id', 'project_id', 'workspace_type', 'name', 'branch', 'source_path', 'session_id', 'archived_at'],
  workspace_session_aliases: ['session_id', 'workspace_id'],
  workspace_side_chats: ['workspace_id', 'session_id'],
};

function describeError (error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function missing (error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function text (value: unknown, field: string, required = false): string | null {
  if (value === null || value === undefined)
    return null;
  if (typeof value !== 'string')
    throw new Error(`${field} is not text.`);
  if (required && !value.trim())
    throw new Error(`${field} is empty.`);
  return value;
}

function timestamp (value: string | null, field: string, diagnostics: InventoryDiagnostic[], databasePath: string): number | null {
  if (value === null)
    return null;
  const parsed = Date.parse(value);
  if (Number.isFinite(parsed))
    return parsed;
  diagnostics.push({ path: databasePath, category: 'invalid-data', description: `Catalog ${field} has an invalid timestamp.` });
  return null;
}

function itemKind (sessionType: string): SessionItemKind | null {
  if (sessionType === 'general_chat')
    return 'chat';
  if (sessionType === 'agent')
    return 'agent-session';
  if (sessionType === 'project')
    return 'project';
  if (sessionType === 'cli_session')
    return 'cli-session';
  return null;
}

function execution (location: string | null, cloudWorker: unknown): SessionExecution {
  if (cloudWorker === 1 || cloudWorker === true || location === 'cloud')
    return 'cloud';
  if (location === 'local')
    return 'local';
  if (location === 'remote-host' || location === 'remote_host')
    return 'remote-host';
  return 'unknown';
}

function client (sessionType: string): SessionClient {
  return sessionType === 'cli_session' ? 'copilot-cli' : 'copilot-app';
}

function sourceKey (source: SessionOccurrence['backing']): string | null {
  if (source.status !== 'verified' || source.source.kind !== 'sdk-events' || source.source.scope.kind !== 'main')
    return null;
  return JSON.stringify([source.source.provider, source.source.path, source.source.chatIdentity]);
}

function schemaDiagnostic (databasePath: string, description: string): InventoryDiagnostic {
  return { path: databasePath, category: 'unsupported', description, affectsCandidateDiscovery: true };
}

function validateSchema (database: DatabaseSync, databasePath: string): InventoryDiagnostic[] {
  const version = database.prepare('PRAGMA user_version').get() as { user_version?: unknown } | undefined;
  if (version?.user_version !== APP_SCHEMA_VERSION)
    return [schemaDiagnostic(databasePath, `Unsupported Copilot app schema version ${String(version?.user_version ?? 'unknown')}; expected ${APP_SCHEMA_VERSION}.`)];
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    const columns = database.prepare(`PRAGMA table_info(${table})`).all() as { name?: unknown }[];
    if (!columns.length)
      return [schemaDiagnostic(databasePath, `Copilot app database is missing required table ${table}.`)];
    const names = new Set(columns.flatMap((column) => typeof column.name === 'string' ? [column.name] : []));
    const missingColumns = required.filter((column) => !names.has(column));
    if (missingColumns.length)
      return [schemaDiagnostic(databasePath, `Unsupported Copilot app table ${table}; missing columns: ${missingColumns.join(', ')}.`)];
  }
  return [];
}

interface CatalogRow {
  id: string;
  title: string;
  sessionType: string;
  kind: SessionItemKind | null;
  client: SessionClient;
  createdAt: string | null;
  updatedAt: string | null;
  archivedAt: string | null;
  execution: SessionExecution;
  parentId: string | null;
  workspaces: AppCatalogWorkspace[];
}

function readCatalog (databasePath: string): { rows: CatalogRow[]; diagnostics: InventoryDiagnostic[] } {
  const diagnostics: InventoryDiagnostic[] = [];
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    database.exec('PRAGMA busy_timeout = 1000');
    const schemaProblems = validateSchema(database, databasePath);
    if (schemaProblems.length)
      return { rows: [], diagnostics: schemaProblems };
    const records = database.prepare(`
      SELECT
        s.id, s.title, s.session_type, s.created_at, s.updated_at, s.archived_at,
        s.execution_location, s.is_cloud_worker, s.forked_from_session_id,
        w.id AS workspace_id, w.project_id, w.name AS workspace_name,
        w.branch AS workspace_branch, w.source_path, w.archived_at AS workspace_archived_at,
        p.name AS project_name, p.main_repo_path
      FROM sessions AS s
      LEFT JOIN workspaces AS w ON w.session_id = s.id
        OR EXISTS (SELECT 1 FROM workspace_session_aliases AS a WHERE a.session_id = s.id AND a.workspace_id = w.id)
        OR EXISTS (SELECT 1 FROM workspace_side_chats AS c WHERE c.session_id = s.id AND c.workspace_id = w.id)
      LEFT JOIN projects AS p ON p.id = w.project_id
      ORDER BY s.updated_at DESC, s.id, w.id
    `).all() as Record<string, unknown>[];
    const grouped = new Map<string, CatalogRow>();
    for (const record of records) {
      let id: string;
      try {
        id = text(record.id, 'id', true)!;
        const sessionType = text(record.session_type, 'session_type', true)!;
        const title = text(record.title, 'title') ?? '';
        const createdAt = text(record.created_at, 'created_at');
        const updatedAt = text(record.updated_at, 'updated_at');
        const archivedAt = text(record.archived_at, 'archived_at');
        const parentId = text(record.forked_from_session_id, 'forked_from_session_id');
        const workspace: AppCatalogWorkspace = {
          id: text(record.workspace_id, 'workspace_id'),
          projectId: text(record.project_id, 'project_id'),
          projectName: text(record.project_name, 'project_name'),
          workspaceName: text(record.workspace_name, 'workspace_name'),
          path: text(record.main_repo_path, 'main_repo_path') ?? text(record.source_path, 'source_path'),
          branch: text(record.workspace_branch, 'workspace_branch'),
        };
        const existing = grouped.get(id);
        if (existing) {
          if (workspace.id !== null && !existing.workspaces.some((item) => item.id === workspace.id))
            existing.workspaces.push(workspace);
          continue;
        }
        const kind = itemKind(sessionType);
        if (kind === null) {
          diagnostics.push({
            path: databasePath, category: 'unsupported', description: `Catalog session ${id} has unsupported session_type ${sessionType}.`,
          });
        }
        grouped.set(id, {
          id, title, sessionType, kind, client: client(sessionType), createdAt, updatedAt, archivedAt,
          execution: execution(text(record.execution_location, 'execution_location'), record.is_cloud_worker),
          parentId, workspaces: workspace.id === null ? [] : [workspace],
        });
      } catch (error) {
        const identity = typeof record.id === 'string' ? record.id : '(unknown id)';
        diagnostics.push({ path: databasePath, category: 'invalid-data', description: `Catalog session ${identity}: ${describeError(error)}` });
      }
    }
    return { rows: [...grouped.values()], diagnostics };
  } finally {
    database.close();
  }
}

export interface AppCatalogDiscovery {
  occurrences: SessionOccurrence[];
  diagnostics: InventoryDiagnostic[];
}

export function copilotHomePath (options: ProviderResolverOptions = {}): string {
  const configured = options.copilotHome ?? (process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'));
  if (!configured.trim())
    throw new Error('copilotHome requires a nonempty directory path.');
  return path.resolve(configured);
}

export async function discoverCopilotAppCatalog (
  userDataRoot: string,
  existing: readonly SessionOccurrence[],
  options: ProviderResolverOptions = {},
): Promise<AppCatalogDiscovery> {
  const home = copilotHomePath(options);
  const databasePath = path.join(home, 'data.db');
  try {
    await fs.access(databasePath);
  } catch (error) {
    return { occurrences: [], diagnostics: missing(error) ? [] : [{
      path: databasePath, category: 'unreadable', description: describeError(error), affectsCandidateDiscovery: true,
    }] };
  }
  let catalog: ReturnType<typeof readCatalog>;
  try {
    catalog = readCatalog(databasePath);
  } catch (error) {
    return { occurrences: [], diagnostics: [{
      path: databasePath, category: 'unreadable', description: describeError(error), affectsCandidateDiscovery: true,
    }] };
  }
  const occurrences: SessionOccurrence[] = [];
  const diagnostics = [...catalog.diagnostics];
  for (const record of catalog.rows) {
    const diagnosticStart = diagnostics.length;
    const workspace = record.workspaces.find((item) => item.path) ?? null;
    const provenance: SourceProvenance = {
      userDataRoot, workspaceStoragePath: home,
      ...(workspace?.path ? { workspaceIdentity: { kind: 'folder' as const, uri: pathToFileURL(path.resolve(workspace.path)).href } } : {}),
    };
    const appCatalog: AppCatalogMetadata = {
      databasePath, sessionType: record.sessionType, archived: record.archivedAt !== null,
      archivedAt: record.archivedAt, createdAt: record.createdAt, updatedAt: record.updatedAt,
      workspaces: record.workspaces, parentId: record.parentId,
    };
    const matching = existing.filter((row) => row.backing.status === 'verified'
      && row.backing.source.kind === 'sdk-events'
      && row.backing.source.scope.kind === 'main'
      && row.backing.source.sessionId === record.id);
    const matchingSources = new Map<string, SessionOccurrence>();
    for (const match of matching) {
      const key = sourceKey(match.backing);
      key && !matchingSources.has(key) && matchingSources.set(key, match);
    }
    let backing: SessionOccurrence['backing'];
    let createdByClient = record.client;
    let lastUsedByClient: SessionClient | null = null;
    let selector: string | null = null;
    let promptCount: number | null = null;
    let listingPrompts: SessionOccurrence['listingPrompts'];
    if (matchingSources.size === 1) {
      const match = matchingSources.values().next().value!;
      backing = match.backing;
      createdByClient = match.createdByClient ?? record.client;
      lastUsedByClient = match.lastUsedByClient ?? null;
      const selectors = [...new Set(matching.map((row) => row.selector).filter((value): value is string => Boolean(value)))];
      selector = selectors.length === 1 ? selectors[0]! : null;
      promptCount = match.promptCount ?? null;
      listingPrompts = match.listingPrompts;
    } else if (matchingSources.size > 1) {
      backing = { status: 'unresolved', reason: 'Several existing SDK routes use this catalog ID; app ownership cannot be assigned to one chat identity.' };
      diagnostics.push({ path: databasePath, category: 'ambiguous', description: backing.reason, hidesSessionId: record.id });
    } else {
        try {
          const file = path.join(home, 'session-state', record.id, 'events.jsonl');
          if (options.identityOnly) {
            await fs.stat(file);
            const clients = await workspaceClientMetadata(home, record.id, true);
            createdByClient = clients.createdByClient ?? record.client;
            lastUsedByClient = clients.lastUsedByClient;
            diagnostics.push(...clients.diagnostics);
            backing = { status: 'verified', source: {
              kind: 'sdk-events', provider: 'copilot-app', sessionId: record.id, path: file,
              schemaVersion: 1, producer: null, scope: { kind: 'main' }, chatIdentity: `app:${record.id}`,
              provenance, identityEvidence: [
                `${databasePath}:sessions.id=${record.id}`,
                ...(clients.idMatched ? [`${path.join(home, 'session-state', record.id, 'workspace.yaml')}:id matches the catalog ID.`] : []),
              ], identityWarnings: [], scopeWarnings: [], sha256: '', validation: 'identity-only',
            } };
            selector = `copilot-app:/${record.id}`;
          } else {
          const listingCache = options.listingCache?.isEnabled() ? options.listingCache : null;
          const lookup = listingCache ? await listingCache.lookup(file, APP_SDK_CACHE_VERSION) : null;
          let cached = lookup?.mode === 'hit' && isCachedSdkSummary(lookup.data) ? lookup.data : null;
          let sha256 = '';
          let producer: string | null = null;
          if (cached) {
            try {
              const main = cached.scopes.find((scope) => scope.id === '');
              if (!main)
                throw new Error('Cached Copilot app SDK summary has no main scope.');
              const first = await readCachedPrompt(listingCache!, file, main.firstPrompt);
              const last = await readCachedPrompt(listingCache!, file, main.lastPrompt);
              promptCount = main.promptCount;
              listingPrompts = {
                first: first ? { value: first, source: `${file}:events.user.message`, confidence: 'recorded' } : null,
                last: last ? { value: last, source: `${file}:events.user.message`, confidence: 'recorded' } : null,
              };
              sha256 = cached.sha256;
              producer = cached.producer;
            } catch {
              listingCache?.delete(file, APP_SDK_CACHE_VERSION);
              cached = null;
            }
          }
          if (!cached) {
            lookup?.mode === 'incremental' && listingCache?.markIncrementalFallback(APP_SDK_CACHE_VERSION);
            const fileCache = options.fileCache ?? createListingFileCache();
            const before = await fs.stat(file);
            const read = await readSdkEvents(file, record.id, fileCache, options.retainListingParses !== false);
            const after = await fs.stat(file);
            if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
              throw new Error('App SDK events changed while their identity was checked.');
            const scoped = eventsInScope(read.events, { kind: 'main' });
            const prompts = scoped.filter((event) => event.type === 'user.message');
            const unknownPromptSource = prompts.some((event) => event.data.source !== undefined && typeof event.data.source !== 'string');
            const userPrompts = prompts.filter((event) => event.data.source === undefined || event.data.source === ''
              || (typeof event.data.source === 'string' && event.data.source.toLowerCase() === 'user'));
            const unknownPromptContent = userPrompts.some((event) => typeof event.data.content !== 'string');
            promptCount = unknownPromptSource || unknownPromptContent ? null
              : userPrompts.filter((event) => typeof event.data.content === 'string' && event.data.content.trim().length > 0).length;
            const promptEvents = userPrompts.filter((event) => typeof event.data.content === 'string' && event.data.content.trim());
            const promptValues = promptEvents.map((event) => String(event.data.content).trim());
            listingPrompts = {
              first: promptValues[0] ? { value: promptValues[0], source: `${file}:events.user.message`, confidence: 'recorded' } : null,
              last: promptValues.at(-1) ? { value: promptValues.at(-1)!, source: `${file}:events.user.message`, confidence: 'recorded' } : null,
            };
            sha256 = read.sha256;
            producer = read.producer;
            if (listingCache) {
              const ranges = eventLineRanges((await readListingFile(fileCache, file)).bytes);
              const assistant = scoped.filter((event) => event.type === 'assistant.message');
              const timestamps = scoped.flatMap((event) => {
                const timestamp = event.timestamp === undefined ? NaN : Date.parse(event.timestamp);
                return Number.isFinite(timestamp) ? [timestamp] : [];
              });
              const created = read.events[0]?.timestamp === undefined ? NaN : Date.parse(read.events[0].timestamp);
              const summary: CachedSdkSummary = {
                version: 1, sha256, producer, childParents: [], childProblems: [], scopes: [{
                  id: '', agentId: null, parentToolCallId: null, evidenceRecordIds: [],
                  activityTimestamp: timestamps.length ? Math.max(...timestamps) : null,
                  createdTimestamp: Number.isFinite(created) ? created : null,
                  promptCount, confirmedEmpty: promptCount === 0 && scoped.every((event) =>
                    ['session.start', 'session.model_change', 'session.permissions_changed', 'session.auto_mode_resolved'].includes(event.type)),
                  firstPrompt: promptEvents[0] && promptValues[0] ? sdkPromptRange(promptEvents[0], promptValues[0], ranges, 'sdk-user') : null,
                  lastPrompt: promptEvents.at(-1) && promptValues.at(-1) ? sdkPromptRange(promptEvents.at(-1)!, promptValues.at(-1)!, ranges, 'sdk-user') : null,
                  models: [...new Set(assistant.flatMap((event) => typeof event.data.model === 'string'
                    && !/(?:^|\/)auto$/iu.test(event.data.model) ? [event.data.model] : []))],
                  bytes: scoped.reduce((sum, event) => sum + Buffer.byteLength(event.recordedLine, 'utf8'), 0),
                  errors: scoped.filter((event) => event.type === 'session.error').length,
                  canceled: scoped.filter((event) => event.type === 'abort' || event.type === 'session.abort').length,
                  injectedPrompts: prompts.filter((event) => typeof event.data.source === 'string' && event.data.source !== ''
                    && event.data.source.toLowerCase() !== 'user').length,
                  responsePresent: assistant.some((event) => typeof event.data.content === 'string' && event.data.content.trim()) ? true
                    : assistant.some((event) => typeof event.data.content !== 'string') ? null : false,
                }],
              };
              await listingCache.put(file, APP_SDK_CACHE_VERSION, summary, after);
            }
          }
          const clients = await workspaceClientMetadata(home, record.id, true);
          createdByClient = clients.createdByClient ?? record.client;
          lastUsedByClient = clients.lastUsedByClient;
          diagnostics.push(...clients.diagnostics);
          backing = { status: 'verified', source: {
            kind: 'sdk-events', provider: 'copilot-app', sessionId: record.id, path: file,
            schemaVersion: 1, producer, scope: { kind: 'main' }, chatIdentity: `app:${record.id}`,
            provenance, identityEvidence: [
              `${databasePath}:sessions.id=${record.id}`,
              ...(clients.idMatched ? [`${path.join(home, 'session-state', record.id, 'workspace.yaml')}:id matches the catalog ID.`] : []),
              `${file}:session.start ID and version match the catalog ID.`,
            ], identityWarnings: [], scopeWarnings: [], sha256, validation: 'full',
          } };
          selector = `copilot-app:/${record.id}`;
        }

      } catch (error) {
        const unavailable = missing(error) || /(?:ENOENT|no such file|not found)/iu.test(describeError(error));
        const reason = record.execution === 'cloud'
          ? 'Catalog records cloud execution. No matching local SDK events are available.'
          : record.execution === 'remote-host'
            ? 'Catalog records remote-host execution. No matching local SDK events are available.'
            : unavailable
              ? 'Matching local SDK events were not found.'
              : `Local SDK events were not verified: ${describeError(error)}`;
        backing = { status: 'unresolved', reason };
        diagnostics.push({ path: path.join(home, 'session-state', record.id, 'events.jsonl'),
          category: unavailable ? 'source-unavailable' : 'invalid-data', description: reason,
          ...(unavailable ? {} : { affectsCandidateDiscovery: true }), hidesSessionId: record.id });
      }
    }
    const row: SessionOccurrence = {
      occurrenceId: occurrenceId(provenance, `copilot-app:${record.id}`),
      provider: 'copilot-app', sessionId: record.id, title: record.title, titleSource: 'catalog',
      activityTimestamp: timestamp(record.updatedAt, 'updated_at', diagnostics, databasePath), activitySource: record.updatedAt ? 'catalog' : 'unknown',
      createdTimestamp: timestamp(record.createdAt, 'created_at', diagnostics, databasePath), promptCount, listingPrompts,
      provenance, backing, visibility: { status: 'included' }, route: 'app-catalog',
      storage: backing.status === 'verified' ? 'sdk-events' : record.execution === 'cloud' ? 'remote-only' : 'sdk-events',
      client: record.client, itemKind: record.kind, execution: record.execution, itemId: record.id,
      sdkSessionId: backing.status === 'verified' && backing.source.kind === 'sdk-events' ? backing.source.sessionId : null,
      parentId: record.parentId, selector, createdByClient, lastUsedByClient,
      archived: record.archivedAt !== null, appCatalog, diagnostics: diagnostics.slice(diagnosticStart),
    };
    if (record.kind === null)
      row.diagnostics.push({ path: databasePath, category: 'unsupported', description: `Unsupported catalog session_type ${record.sessionType}.` });
    occurrences.push(row);
  }
  return { occurrences, diagnostics };
}
