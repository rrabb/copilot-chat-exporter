import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { occurrenceId } from './occurrence.ts';
import type {
  CloudSessionMetadata, InventoryDiagnostic, SessionOccurrence, SourceProvenance,
} from './sources.ts';

const MODEL_KEY = 'agentSessions.model.cache';
const STATE_KEY = 'agentSessions.state.cache';
const INDEX_KEY = 'chat.ChatSessionStore.index';
const CLOUD_PROVIDERS = new Set([
  'copilot-cloud-agent', 'cloud-sandbox', 'cloud-sandbox-task', 'cloud-automation-run',
]);

function isRecord (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text (value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function timestamp (value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0
    && Number.isFinite(new Date(value).getTime()))
    return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function cloudProvider (value: unknown): boolean {
  const provider = text(value)?.toLowerCase();
  return provider !== undefined && (CLOUD_PROVIDERS.has(provider) || provider.startsWith('remote-'));
}

function decodeRows (value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value))
    return value.filter(isRecord);
  if (isRecord(value) && isRecord(value.entries))
    return Object.entries(value.entries).flatMap(([key, entry]) =>
      isRecord(entry) ? [{ ...entry, __key: key }] : []);
  return [];
}

function resourceId (resource: string | null | undefined): string | null {
  if (!resource)
    return null;
  const match = /:\/*([^/?#]+)(?:[/?#]|$)/u.exec(resource);
  try {
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function legacyEnvironment (resource: string | null): string | null {
  return /^remote-cloudsandbox__([^:-]+)-copilot:/iu.exec(resource ?? '')?.[1] ?? null;
}

function readItem (database: DatabaseSync, key: string): unknown {
  const row = database.prepare('SELECT value FROM ItemTable WHERE key = ?').get(key) as { value?: unknown } | undefined;
  if (row?.value === undefined)
    return undefined;
  const raw = typeof row.value === 'string' ? row.value
    : row.value instanceof Uint8Array ? new TextDecoder('utf-8', { fatal: true }).decode(row.value) : null;
  if (raw === null)
    throw new Error(`Storage value for ${key} is not text.`);
  return JSON.parse(raw);
}

interface Aggregate {
  providerType: string;
  taskId: string;
  title: string;
  repository: string | null;
  resource: string;
  legacyResource: string | null;
  cloudSessionId: string | null;
  environmentId: string | null;
  eventType: string | null;
  status: string | number | boolean | null;
  statusKnown: boolean | null;
  archived: boolean | null;
  createdAt: number | null;
  lastRequestStartedAt: number | null;
  lastRequestEndedAt: number | null;
  updatedAt: number | null;
  readAt: number | null;
  sources: Set<string>;
  modelStores: Set<string>;
  otherStores: Set<string>;
  modelProvenance: SourceProvenance[];
  indexKeys: Set<string>;
}

interface ModelRecord {
  aggregate: Aggregate;
  provenance: SourceProvenance;
  source: string;
}

function boolean (value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function rawStatus (value: unknown): string | number | boolean | null {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? value : null;
}

function ensureAggregate (values: Map<string, Aggregate>, provider: string, id: string, resource: string): Aggregate {
  const key = `${provider.toLowerCase()}\u0000${id}`;
  const existing = values.get(key);
  if (existing)
    return existing;
  const result: Aggregate = {
    providerType: provider, taskId: id, title: '', repository: null, resource,
    legacyResource: null, cloudSessionId: null, environmentId: null, eventType: null,
    status: null, statusKnown: null, archived: null,
    createdAt: null, lastRequestStartedAt: null, lastRequestEndedAt: null, updatedAt: null, readAt: null,
    sources: new Set(), modelStores: new Set(), otherStores: new Set(), modelProvenance: [], indexKeys: new Set(),
  };
  values.set(key, result);
  return result;
}

function mergeTiming (aggregate: Aggregate, value: unknown): void {
  if (!isRecord(value))
    return;
  aggregate.createdAt ??= timestamp(value.created);
  aggregate.lastRequestStartedAt ??= timestamp(value.lastRequestStarted);
  aggregate.lastRequestEndedAt ??= timestamp(value.lastRequestEnded);
}

function aggregateForIndex (
  aggregates: Map<string, Aggregate>,
  key: string,
  entry: Record<string, unknown>,
): Aggregate | null {
  const provider = key.toLowerCase().startsWith('copilot-cloud-agent:')
    ? 'copilot-cloud-agent'
    : key.toLowerCase().startsWith('cloud-sandbox:')
      ? 'cloud-sandbox'
      : key.toLowerCase().startsWith('cloud-sandbox-task:')
        ? 'cloud-sandbox-task'
        : key.toLowerCase().startsWith('cloud-automation-run:')
          ? 'cloud-automation-run'
          : key.toLowerCase().startsWith('remote-') ? key.slice(0, key.indexOf(':')) : null;
  const id = resourceId(key);
  if (!provider || !id)
    return null;
  const aggregate = ensureAggregate(aggregates, provider, id, key);
  aggregate.indexKeys.add(key);
  aggregate.title ||= text(entry.title) ?? '';
  mergeTiming(aggregate, entry.timing);
  aggregate.updatedAt ??= timestamp(entry.lastMessageDate);
  return aggregate;
}

function metadata (aggregate: Aggregate): CloudSessionMetadata {
  return {
    providerType: aggregate.providerType,
    taskId: aggregate.taskId,
    resource: aggregate.resource,
    legacyResource: aggregate.legacyResource,
    cloudSessionId: aggregate.cloudSessionId,
    environmentId: aggregate.environmentId,
    environment: aggregate.environmentId,
    repository: aggregate.repository,
    branch: null,
    model: null,
    pullRequest: null,
    status: aggregate.status,
    statusKnown: aggregate.statusKnown,
    eventType: aggregate.eventType,
    createdAt: aggregate.createdAt,
    lastRequestStartedAt: aggregate.lastRequestStartedAt,
    lastRequestEndedAt: aggregate.lastRequestEndedAt,
    updatedAt: aggregate.updatedAt,
    readAt: aggregate.readAt,
    archived: aggregate.archived,
    seenInWorkspaces: aggregate.modelStores.size || aggregate.otherStores.size,
    conversationAvailableLocally: false,
    sources: [...aggregate.sources].sort(),
  };
}

async function workspaceIdentity (storagePath: string): Promise<SourceProvenance['workspaceIdentity']> {
  try {
    const value: unknown = JSON.parse(await fs.readFile(path.join(storagePath, 'workspace.json'), 'utf8'));
    if (!isRecord(value))
      return undefined;
    const kind = typeof value.folder === 'string' ? 'folder' : 'workspace';
    const uri = kind === 'folder' ? value.folder : value.workspace;
    return typeof uri === 'string' && uri ? { kind, uri } : undefined;
  } catch {
    return undefined;
  }
}

export interface VscodeCloudDiscovery {
  occurrences: SessionOccurrence[];
  byIndexKey: Map<string, CloudSessionMetadata>;
  diagnostics: InventoryDiagnostic[];
}

/** Reads cloud list caches only. It never tries to fetch the conversation. */
export async function discoverVscodeCloudSessions (userDataRoot: string): Promise<VscodeCloudDiscovery> {
  const diagnostics: InventoryDiagnostic[] = [];
  const aggregates = new Map<string, Aggregate>();
  const models: ModelRecord[] = [];
  const storageRoot = path.join(userDataRoot, 'User', 'workspaceStorage');
  const globalStorage = path.join(userDataRoot, 'User', 'globalStorage');
  let stores: string[] = [];
  try {
    stores = (await fs.readdir(storageRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory()).map((entry) => path.join(storageRoot, entry.name)).sort();
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      diagnostics.push({ path: storageRoot, category: 'unreadable', description: String(error) });
  }
  stores.push(globalStorage);
  const allModels = new Map<string, ModelRecord[]>();
  for (const storagePath of stores) {
    const databasePath = path.join(storagePath, 'state.vscdb');
    let database: DatabaseSync | undefined;
    try {
      await fs.access(databasePath);
      database = new DatabaseSync(databasePath, { readOnly: true });
      const identity = await workspaceIdentity(storagePath);
      const provenance: SourceProvenance = {
        userDataRoot, workspaceStoragePath: storagePath,
        ...(storagePath === globalStorage ? { store: 'empty-window' as const } : {}),
        ...(identity ? { workspaceIdentity: identity } : {}),
      };
      const modelRows = decodeRows(readItem(database, MODEL_KEY));
      for (const record of modelRows) {
        const provider = text(record.providerType);
        const resource = text(record.resource);
        const id = resourceId(resource);
        if (!provider || !cloudProvider(provider) || !resource || !id)
          continue;
        const aggregate = ensureAggregate(aggregates, provider, id, resource);
        aggregate.title ||= text(record.label) ?? '';
        aggregate.repository ||= text(record.description);
        aggregate.legacyResource ||= text(record.legacyResource);
        aggregate.environmentId ||= legacyEnvironment(aggregate.legacyResource);
        aggregate.cloudSessionId ||= resourceId(aggregate.legacyResource);
        aggregate.status ??= rawStatus(record.status);
        aggregate.statusKnown ??= boolean(record.statusKnown);
        aggregate.archived ??= boolean(record.archived);
        mergeTiming(aggregate, record.timing);
        aggregate.sources.add(`${databasePath}:${MODEL_KEY}`);
        storagePath !== globalStorage && aggregate.modelStores.add(storagePath);
        aggregate.modelProvenance.push(provenance);
        const model = { aggregate, provenance, source: `${databasePath}:${MODEL_KEY}` };
        models.push(model);
        const key = `${provider.toLowerCase()}\u0000${id}`;
        allModels.set(key, [...(allModels.get(key) ?? []), model]);
      }
      const stateRows = decodeRows(readItem(database, STATE_KEY));
      for (const state of stateRows) {
        const resource = text(state.resource);
        const id = resourceId(resource);
        if (!resource || !id)
          continue;
        const matches = [...aggregates.values()].filter((item) => item.taskId === id || item.resource === resource);
        for (const aggregate of matches) {
          aggregate.readAt ??= timestamp(state.read);
          aggregate.sources.add(`${databasePath}:${STATE_KEY}`);
          storagePath !== globalStorage && aggregate.otherStores.add(storagePath);
        }
      }
      const index = readItem(database, INDEX_KEY);
      if (isRecord(index) && isRecord(index.entries)) {
        for (const [key, value] of Object.entries(index.entries)) {
          if (!isRecord(value))
            continue;
          const aggregate = aggregateForIndex(aggregates, key, value);
          if (!aggregate)
            continue;
          aggregate.sources.add(`${databasePath}:${INDEX_KEY}`);
          storagePath !== globalStorage && aggregate.otherStores.add(storagePath);
        }
      }
      if (storagePath === globalStorage) {
        const inventories = database.prepare(
          "SELECT key, value FROM ItemTable WHERE key LIKE 'sessions.cloudSandbox.inventory%'",
        ).all() as { key?: unknown; value?: unknown }[];
        for (const record of inventories) {
          if (typeof record.value !== 'string' && !(record.value instanceof Uint8Array))
            continue;
          const value: unknown = JSON.parse(typeof record.value === 'string' ? record.value
            : new TextDecoder().decode(record.value));
          if (!isRecord(value) || !Array.isArray(value.sessions))
            continue;
          for (const entry of value.sessions.filter(isRecord)) {
            const id = text(entry.taskId);
            if (!id)
              continue;
            const aggregate = ensureAggregate(aggregates, 'cloud-sandbox-task', id,
              `cloud-sandbox-task:/${id}`);
            aggregate.title ||= text(entry.name) ?? '';
            aggregate.repository ||= text(entry.repoName);
            aggregate.cloudSessionId ||= text(entry.sessionId);
            aggregate.environmentId ||= text(entry.environmentId);
            aggregate.eventType ||= text(entry.eventType);
            aggregate.archived ??= boolean(entry.isArchived);
            aggregate.updatedAt ??= timestamp(entry.updatedAt);
            aggregate.sources.add(`${databasePath}:${String(record.key)}`);
            storagePath !== globalStorage && aggregate.otherStores.add(storagePath);
          }
        }
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        diagnostics.push({
          path: databasePath, category: 'unreadable',
          description: error instanceof Error ? error.message : String(error),
          affectsCandidateDiscovery: true,
        });
    } finally {
      try { database?.close(); }
      catch (error) {
        diagnostics.push({
          path: databasePath, category: 'unreadable',
          description: `Closing database: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
  }

  const byIndexKey = new Map<string, CloudSessionMetadata>();
  for (const aggregate of aggregates.values())
    for (const key of aggregate.indexKeys)
      byIndexKey.set(key, metadata(aggregate));

  const occurrences = models.map(({ aggregate, provenance, source }) => {
    const cloud = metadata(aggregate);
    const remote = aggregate.providerType.toLowerCase().startsWith('remote-');
    const title = aggregate.title || `${remote ? 'Remote' : 'Cloud'} session`;
    const row: SessionOccurrence = {
      occurrenceId: occurrenceId(provenance, `cloud:${aggregate.providerType}:${aggregate.taskId}:${source}`),
      provider: 'external', sessionId: aggregate.taskId, title, titleSource: 'index',
      activityTimestamp: aggregate.updatedAt ?? aggregate.lastRequestEndedAt ?? aggregate.lastRequestStartedAt,
      activitySource: aggregate.updatedAt !== null ? 'index' : 'unknown',
      createdTimestamp: aggregate.createdAt, promptCount: null,
      provenance, backing: {
        status: 'unresolved',
        reason: remote
          ? 'The conversation runs on a remote host and is not stored in this local listing cache.'
          : 'The conversation is stored on GitHub and is not available in a local journal or transcript.',
      },
      visibility: { status: 'included' }, route: 'vscode-cloud-cache',
      storage: 'remote-only', client: 'external', itemKind: 'agent-session',
      execution: remote ? 'remote-host' : 'cloud', itemId: aggregate.taskId,
      archived: aggregate.archived ?? undefined, cloud, diagnostics: [],
    };
    return row;
  });

  for (const aggregate of aggregates.values()) {
    const key = `${aggregate.providerType.toLowerCase()}\u0000${aggregate.taskId}`;
    if (allModels.has(key))
      continue;
    const provenance: SourceProvenance = { userDataRoot, workspaceStoragePath: globalStorage };
    const cloud = metadata(aggregate);
    const remote = aggregate.providerType.toLowerCase().startsWith('remote-');
    occurrences.push({
      occurrenceId: occurrenceId(provenance, `cloud:${aggregate.providerType}:${aggregate.taskId}`),
      provider: 'external', sessionId: aggregate.taskId,
      title: aggregate.title || `${remote ? 'Remote' : 'Cloud'} session`, titleSource: 'index',
      activityTimestamp: aggregate.updatedAt ?? aggregate.lastRequestEndedAt ?? aggregate.lastRequestStartedAt,
      activitySource: aggregate.updatedAt !== null ? 'index' : 'unknown',
      createdTimestamp: aggregate.createdAt, promptCount: null, provenance,
      backing: {
        status: 'unresolved',
        reason: remote
          ? 'The conversation runs on a remote host and is not stored in this local listing cache.'
          : 'The conversation is stored on GitHub and is not available in a local journal or transcript.',
      },
      visibility: { status: 'included' }, route: 'vscode-cloud-cache',
      storage: 'remote-only', client: 'external', itemKind: 'agent-session',
      execution: remote ? 'remote-host' : 'cloud', itemId: aggregate.taskId,
      archived: aggregate.archived ?? undefined, cloud, diagnostics: [],
    });
  }
  return { occurrences, byIndexKey, diagnostics };
}
