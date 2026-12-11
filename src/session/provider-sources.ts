import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chatDataKey, defaultChat, parseAgentHostIdentity, validStorageId } from './provider-identity.ts';
import type { AgentHostIdentity } from './provider-identity.ts';
import { childScopes, eventsInScope, isRecord, readSdkEvents } from './sdk-events.ts';
import type { SdkEventLog, ChildScopeProblem, SdkEvent } from './sdk-events.ts';
import type {
  InventoryDiagnostic, SdkEventSource, SessionClient, SessionOccurrence, SourceProvenance, VerifiedChildScope,
} from './sources.ts';
import { occurrenceId } from './occurrence.ts';
import { inspectSdkSelection } from './sdk-export.ts';
import { setSessionSourceFields } from './session-source-metadata.ts';
import type { ListingFileCache } from './listing-file-cache.ts';
import type { ListingMetadataCache } from './listing-metadata-cache.ts';
import { createListingFileCache, readListingFile } from './listing-file-cache.ts';
import { eventLineRanges, isCachedSdkSummary, readCachedPrompt, sdkPromptRange, type CachedSdkScope, type CachedSdkSummary } from './listing-cache-records.ts';

class ProviderScopeError extends Error {
  readonly category: InventoryDiagnostic['category'];

  constructor (message: string, category: InventoryDiagnostic['category'] = 'source-unavailable') {
    super(message);
    this.category = category;
  }
}

function missing (error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function metadata (file: string, key: string) {
  try {
    await fs.stat(file);
  } catch (error) {
    if (missing(error))
      return { exists: false, value: undefined };
    throw error;
  }
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = database.prepare('SELECT value FROM session_metadata WHERE key = ?').all(key);
    if (rows.length > 1)
      throw new Error('Duplicate persisted provider metadata.');
    const value = rows[0]?.value;
    if (value !== undefined && typeof value !== 'string')
      throw new Error('Unsupported provider metadata value.');
    return { exists: true, value };
  } finally {
    database.close();
  }
}

interface CatalogEntry {
  chat: string;
  value: string | null;
  locator: string;
  title: string | null;
  tombstoned: boolean;
  parentChat: string | null;
}
interface CatalogRead {
  authority: 'legacy' | 'v2';
  entries: CatalogEntry[];
  diagnostics: InventoryDiagnostic[];
}

function metadataTitle (value: unknown): string | null {
  if (!isRecord(value))
    return null;
  const data = isRecord(value.data) ? value.data : value;
  for (const candidate of [data.title, data.summary]) {
    if (typeof candidate === 'string' && candidate.trim())
      return candidate.trim();
  }
  return null;
}

async function catalog (root: string, session: string): Promise<CatalogRead> {
  const file = path.join(root, 'User', 'globalStorage', 'agent-host.db');
  try {
    await fs.stat(file);
  } catch (error) {
    if (missing(error))
      return { authority: 'legacy', entries: [], diagnostics: [] };
    throw error;
  }
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const table = (name: string) => database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(name) !== undefined;
    const column = (tableName: string, name: string) => database.prepare(`PRAGMA table_info(${tableName})`).all()
      .some((row) => row.name === name);
    let authority: CatalogRead['authority'] = 'legacy';
    if (table('session_chat_catalogs') && table('chats_v2') && column('session_chat_catalogs', 'authority_version')) {
      const header = database.prepare(
        'SELECT authority_version FROM session_chat_catalogs WHERE session_uri = ?',
      ).get(session);
      if (header?.authority_version === 2)
        authority = 'v2';
    }
    if (authority === 'v2') {
      const diagnostics: InventoryDiagnostic[] = [];
      const entries = database.prepare(`SELECT chat_uri, provider_data, metadata, parent_chat, tombstoned
        FROM chats_v2 WHERE owner_session_uri = ?`).all(session).map((row): CatalogEntry => {
        if (typeof row.chat_uri !== 'string'
          || (row.provider_data !== null && typeof row.provider_data !== 'string')
          || (row.metadata !== null && typeof row.metadata !== 'string')
          || (row.parent_chat !== null && typeof row.parent_chat !== 'string')
          || (row.tombstoned !== 0 && row.tombstoned !== 1))
          throw new Error('Unsupported Agent Host V2 chat catalog entry.');
        let title: string | null = null;
        if (row.metadata !== null) {
          try { title = metadataTitle(JSON.parse(row.metadata)); } catch { /* The index title remains usable. */ }
        }
        const tombstoned = row.tombstoned === 1;
        const locator = `${file}:chats_v2.provider_data:${row.chat_uri}`;
        if (!tombstoned && row.parent_chat === null) {
          const problem = catalogProviderProblem(row.provider_data);
          if (problem)
            diagnostics.push({
              path: locator,
              category: 'invalid-data',
              description: `Agent Host V2 live public chat ${row.chat_uri} ${problem}.`,
            });
        }
        return {
          chat: row.chat_uri,
          value: row.provider_data,
          locator,
          title,
          tombstoned,
          parentChat: row.parent_chat,
        };
      });
      return { authority, entries, diagnostics };
    }
    if (!table('session_chats'))
      return { authority, entries: [], diagnostics: [] };
    return {
      authority,
      entries: database.prepare('SELECT chat_uri, provider_data FROM session_chats WHERE session_uri = ?').all(session).map((row) => {
        if (typeof row.chat_uri !== 'string' || (row.provider_data !== null && typeof row.provider_data !== 'string'))
          throw new Error('Unsupported central chat catalog entry.');
        return {
          chat: row.chat_uri, value: row.provider_data,
          locator: `${file}:session_chats.provider_data:${row.chat_uri}`,
          title: null, tombstoned: false, parentChat: null,
        };
      }),
      diagnostics: [],
    };
  } finally {
    database.close();
  }
}

function backingId (value: string) {
  let backing: unknown;
  try {
    backing = JSON.parse(value);
  } catch {
    throw new Error('Persisted provider backing is not JSON.');
  }
  if (!isRecord(backing) || typeof backing.sdkSessionId !== 'string' || !validStorageId(backing.sdkSessionId))
    throw new Error('Unsupported persisted SDK backing identity.');
  return backing.sdkSessionId;
}

function catalogProviderProblem (value: unknown): string | null {
  if (value === null)
    return 'has no provider_data mapping';
  if (typeof value !== 'string')
    return 'has malformed provider_data';
  try {
    backingId(value);
    return null;
  } catch {
    return 'has malformed provider_data';
  }
}

export async function readAgentHostV2CatalogDiagnostics (root: string): Promise<InventoryDiagnostic[]> {
  const file = path.join(root, 'User', 'globalStorage', 'agent-host.db');
  try {
    await fs.stat(file);
  } catch (error) {
    if (missing(error))
      return [];
    throw error;
  }
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = new Set(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      .map((row) => row.name).filter((name): name is string => typeof name === 'string'));
    if (!tables.has('session_chat_catalogs') || !tables.has('chats_v2')
      || !database.prepare('PRAGMA table_info(session_chat_catalogs)').all().some((row) => row.name === 'authority_version'))
      return [];
    const rows = database.prepare(`SELECT chat_uri, provider_data FROM chats_v2 chats
      JOIN session_chat_catalogs catalogs ON catalogs.session_uri = chats.owner_session_uri
      WHERE catalogs.authority_version = 2 AND chats.tombstoned = 0 AND chats.parent_chat IS NULL`).all();
    return rows.flatMap((row) => {
      const problem = catalogProviderProblem(row.provider_data);
      if (!problem)
        return [];
      const chat = typeof row.chat_uri === 'string' ? row.chat_uri : '(unsupported chat_uri)';
      return [{
        path: `${file}:chats_v2.provider_data:${chat}`,
        category: 'invalid-data' as const,
        description: `Agent Host V2 live public chat ${chat} ${problem}.`,
      }];
    });
  } finally {
    database.close();
  }
}

interface Backing { id: string; evidence: string[]; warnings: string[] }

export interface WorkspaceClientMetadata {
  idMatched: boolean;
  createdByClient: SessionClient | null;
  lastUsedByClient: SessionClient | null;
  diagnostics: InventoryDiagnostic[];
}

function normalizedClient (value: string | undefined): SessionClient | null {
  if (value === 'github/cli')
    return 'copilot-cli';
  if (value === 'vscode-agent-host' || value === 'vscode')
    return 'vscode';
  if (value === 'github/autopilot')
    return 'copilot-app';
  return null;
}

export async function workspaceClientMetadata (
  home: string, id: string, strict: boolean,
): Promise<WorkspaceClientMetadata> {
  const scopeRoot = path.join(home, 'session-state');
  const directory = path.join(scopeRoot, id);
  const file = path.join(home, 'session-state', id, 'workspace.yaml');
  const diagnostics: InventoryDiagnostic[] = [];
  const problem = (message: string): WorkspaceClientMetadata => ({
    idMatched: false, createdByClient: null, lastUsedByClient: null,
    diagnostics: [{ path: file, category: 'invalid-data', description: message }],
  });
  let raw: string;
  try {
    for (const candidate of [scopeRoot, directory, file]) {
      const stat = await fs.lstat(candidate);
      if (stat.isSymbolicLink()) {
        if (strict)
          throw new Error(`${candidate} is a symbolic link; workspace metadata was not followed.`);
        return problem(`${candidate} is a symbolic link; workspace metadata was not followed.`);
      }
    }
    raw = new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(file));
  } catch (error) {
    if (missing(error) || !strict)
      return {
        idMatched: false, createdByClient: null, lastUsedByClient: null,
        diagnostics: missing(error) ? diagnostics : [{
          path: file, category: 'unreadable', description: `Cannot read optional workspace metadata: ${error instanceof Error ? error.message : String(error)}`,
        }],
      };
    throw error;
  }
  const values = new Map<string, string[]>();
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^(id|client_name|last_client_name)\s*:\s*(.*?)\s*$/u.exec(line);
    if (!match)
      continue;
    const scalar = match[2].trim().replace(/^(['"])(.*)\1$/u, '$2');
    values.set(match[1], [...(values.get(match[1]) ?? []), scalar]);
  }
  const identities = values.get('id') ?? [];
  if (identities.length !== 1) {
    const message = identities.length > 1
      ? 'workspace.yaml has duplicate session identities.'
      : 'workspace.yaml has no session identity; client metadata was not used.';
    if (strict && identities.length > 1)
      throw new Error(message);
    return strict
      ? { idMatched: false, createdByClient: null, lastUsedByClient: null, diagnostics }
      : problem(message);
  }
  if (identities[0] !== id) {
    if (strict)
      throw new Error('workspace.yaml identity does not match the SDK folder.');
    return problem('workspace.yaml identity does not match the SDK folder.');
  }
  const one = (field: string) => {
    const entries = values.get(field) ?? [];
    return entries.length === 1 ? entries[0] : undefined;
  };
  return {
    idMatched: true,
    createdByClient: normalizedClient(one('client_name')),
    lastUsedByClient: normalizedClient(one('last_client_name')),
    diagnostics,
  };
}

async function resolveBacking (root: string, identity: AgentHostIdentity, entries: CatalogEntry[]): Promise<Backing> {
  const exact = entries.filter((entry) => entry.chat === identity.chat);
  if (exact.length > 1)
    throw new Error('Duplicate exact chat catalog entries.');
  if (exact.length) {
    if (!exact[0].value)
      throw new Error('Exact central chat entry has no persisted provider backing.');
    return {
      id: backingId(exact[0].value), warnings: [],
      evidence: [exact[0].locator],
    };
  }
  const chatFile = path.join(root, 'agentSessionData', chatDataKey(identity.chat), 'session.db');
  const chat = await metadata(chatFile, 'agentHost.chatProviderData');
  if (chat.value) {
    return { id: backingId(chat.value), warnings: [], evidence: [`${chatFile}:session_metadata.agentHost.chatProviderData`] };
  }
  if (identity.chat !== defaultChat(identity.session))
    throw new Error('No persisted backing for this exact peer chat; no identity guess.');
  const file = path.join(root, 'agentSessionData', identity.id, 'session.db');
  const main = await metadata(file, 'defaultChatProviderData');
  if (main.value)
    return { id: backingId(main.value), warnings: [], evidence: [`${file}:session_metadata.defaultChatProviderData`] };
  if (!main.exists)
    throw new Error('No persisted default backing or local session database; fallback refused.');
  return {
    id: identity.id, evidence: [`${file}:existing session database; provider-ID fallback`],
    warnings: ['Default Agent Host chat has no persisted SDK mapping. Provider session ID fallback used the existing local session database. SDK header validation depends on the inventory pass.'],
  };
}

export interface ProviderResolverOptions {
  copilotHome?: string;
  /** Internal selector discovery only. Event identity must be validated on the captured log before export. */
  identityOnly?: boolean;
  /** Shared raw-file reads for one inventory/evidence run. */
  fileCache?: ListingFileCache;
  /** Basic listings keep only compact inventory summaries after parsing. */
  retainListingParses?: boolean;
  /** Persistent numbers-only listing summaries. */
  listingCache?: ListingMetadataCache;
}
export interface ResolvedProviderSource {
  source: SdkEventSource;
  children: SdkEventSource[];
  activityTimestamp: number | null;
  createdTimestamp: number | null;
  promptCount: number | null;
  confirmedEmpty: boolean;
  childParents: Map<string, string | null>;
  childActivity: Map<string, number | null>;
  childCreated: Map<string, number | null>;
  childPromptCounts: Map<string, number | null>;
  listingPrompts: Map<string, { first: string | null; last: string | null }>;
  childProblems: ChildScopeProblem[];
  createdByClient: SessionClient | null;
  lastUsedByClient: SessionClient | null;
  workspaceDiagnostics: InventoryDiagnostic[];
}

type ResolvedSdkFamily = Pick<ResolvedProviderSource,
  'source' | 'children' | 'childParents' | 'childActivity' | 'childCreated'
  | 'childPromptCounts' | 'listingPrompts' | 'childProblems'>;

export function appendSdkFamilyOccurrences (
  occurrences: SessionOccurrence[],
  row: SessionOccurrence,
  resolved: ResolvedSdkFamily,
): void {
  if (resolved.source.scope.kind !== 'main')
    return;
  const family = new Map<string, SessionOccurrence>();
  for (const source of resolved.children) {
    if (source.scope.kind !== 'subagent')
      continue;
    const scope = source.scope;
    let child = occurrences.find((candidate) => candidate.provenance.workspaceStoragePath === row.provenance.workspaceStoragePath
      && candidate.backing.status === 'verified' && candidate.backing.source.kind === 'sdk-events'
      && candidate.backing.source.sessionId === source.sessionId && candidate.backing.source.chatIdentity === source.chatIdentity
      && candidate.backing.source.scope.kind === 'subagent' && candidate.backing.source.scope.agentId === scope.agentId);
    if (!child) {
      const parentSelector = row.selector ?? row.sessionId;
      const key = `${parentSelector}#subagent/${encodeURIComponent(scope.parentToolCallId)}`;
      child = {
        occurrenceId: occurrenceId(row.provenance, key),
        provider: row.provider, sessionId: key, selector: key,
        title: `Subagent ${scope.agentId}`, titleSource: 'fallback',
        activityTimestamp: resolved.childActivity.get(scope.agentId) ?? null,
        activitySource: resolved.childActivity.get(scope.agentId) == null ? 'unknown' : 'events',
        createdTimestamp: resolved.childCreated.get(scope.agentId) ?? null,
        promptCount: resolved.childPromptCounts.get(scope.agentId) ?? null,
        listingPrompts: (() => {
          const prompts = resolved.listingPrompts.get(scope.agentId);
          return prompts ? {
            first: prompts.first ? { value: prompts.first, source: `${source.path}:events.user.message`, confidence: 'recorded' as const } : null,
            last: prompts.last ? { value: prompts.last, source: `${source.path}:events.user.message`, confidence: 'recorded' as const } : null,
          } : undefined;
        })(),
        provenance: { ...row.provenance, indexKey: undefined },
        backing: { status: 'verified', source },
        route: 'derived-event-child',
        visibility: { status: 'included' },
        diagnostics: resolved.childPromptCounts.get(scope.agentId) === null ? [{
          path: source.path, category: 'invalid-data',
          description: 'Subagent prompt count is unknown because a recorded user message is malformed.',
        }] : [],
      };
      occurrences.push(child);
    }
    family.set(scope.agentId, child);
  }
  for (const [agent, child] of family) {
    const parent = resolved.childParents.get(agent);
    const seen = new Set<string>([agent]);
    let ancestor = parent;
    while (typeof ancestor === 'string' && !seen.has(ancestor)) {
      seen.add(ancestor);
      ancestor = resolved.childParents.get(ancestor);
    }
    const cycle = typeof ancestor === 'string' && seen.has(ancestor);
    if (parent !== undefined && !cycle) {
      const parentRow = parent === null ? row : family.get(parent);
      if (parentRow) {
        child.parentOccurrenceId = parentRow.occurrenceId;
        child.parentId = parentRow.sessionId;
      }
    } else {
      child.parentId = null;
      child.diagnostics.push({
        path: resolved.source.path, category: 'source-unavailable',
        description: cycle ? 'Child scope is verified, but persisted parent relationships form a cycle; parent link omitted.'
          : 'Child scope is verified, but its immediate parent relationship has no unique persisted tool.execution_start evidence.',
      });
    }
  }
  for (const problem of resolved.childProblems) {
    if (!problem.toolCallId)
      continue;
    const parentSelector = row.selector ?? row.sessionId;
    const key = `${parentSelector}#subagent/${encodeURIComponent(problem.toolCallId)}`;
    const existing = occurrences.find((candidate) => candidate.sessionId === key
      && candidate.provenance.workspaceStoragePath === row.provenance.workspaceStoragePath);
    if (existing)
      continue;
    occurrences.push({
      occurrenceId: occurrenceId(row.provenance, key),
      provider: row.provider, sessionId: key, title: 'Ambiguous subagent', titleSource: 'fallback',
      activityTimestamp: null, activitySource: 'unknown',
      createdTimestamp: null, promptCount: null,
      provenance: { ...row.provenance, indexKey: undefined },
      backing: { status: 'unresolved', reason: problem.reason },
      visibility: { status: 'hidden', reason: 'ambiguous' },
      diagnostics: [{ path: resolved.source.path, category: 'ambiguous', description: problem.reason }],
    });
  }
}

/** Cache only scope/integrity metadata, not private conversation bodies across backing reads. */
export function createProviderSourceResolver (options: ProviderResolverOptions = {}) {
  const homeArgument = options.copilotHome ?? (process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'));
  if (!homeArgument.trim())
    throw new Error('copilotHome requires a nonempty directory path.');
  const home = path.resolve(homeArgument);
  const listingCacheVersion = 103;
  const logs = new Map<string, Promise<{
    sha256: string; producer: string | null; scopes: VerifiedChildScope[];
    activity: Map<string, number | null>;
    created: Map<string, number | null>;
    promptCounts: Map<string, number | null>;
    listingPrompts: Map<string, { first: string | null; last: string | null }>;
    confirmedEmpty: Map<string, boolean>;
    childParents: Map<string, string | null>;
    childProblems: ChildScopeProblem[];
    size: number;
    mtimeMs: number;
  }>>();
  async function log (id: string) {
    if (options.identityOnly)
      return {
        sha256: '', producer: null, scopes: [] as VerifiedChildScope[],
        activity: new Map<string, number | null>(), created: new Map<string, number | null>(),
        promptCounts: new Map<string, number | null>(), listingPrompts: new Map(), confirmedEmpty: new Map<string, boolean>(),
        childParents: new Map<string, string | null>(), childProblems: [] as ChildScopeProblem[],
        size: 0, mtimeMs: 0,
      };
    let result = logs.get(id);
    if (!result) {
      result = (async () => {
        const file = path.join(home, 'session-state', id, 'events.jsonl');
        const fingerprint = await fs.stat(file);
        const lookup = options.listingCache?.isEnabled() ? await options.listingCache.lookup(file, listingCacheVersion) : null;
        if (lookup?.mode === 'hit' && isCachedSdkSummary(lookup.data)) {
          try {
            const cached = lookup.data;
            const scopes = cached.scopes.flatMap((scope): VerifiedChildScope[] => scope.agentId === null
              ? [] : [{ kind: 'subagent', agentId: scope.agentId, parentToolCallId: scope.parentToolCallId!,
                evidenceRecordIds: scope.evidenceRecordIds }]);
            const listingPrompts = new Map<string, { first: string | null; last: string | null }>();
            for (const scope of cached.scopes) {
              const [first, last] = await Promise.all([
                readCachedPrompt(options.listingCache!, file, scope.firstPrompt),
                readCachedPrompt(options.listingCache!, file, scope.lastPrompt),
              ]);
              listingPrompts.set(scope.id, { first, last });
            }
            return {
              sha256: cached.sha256, producer: cached.producer, scopes,
              activity: new Map(cached.scopes.map((scope) => [scope.id, scope.activityTimestamp])),
              created: new Map(cached.scopes.map((scope) => [scope.id, scope.createdTimestamp])),
              promptCounts: new Map(cached.scopes.map((scope) => [scope.id, scope.promptCount])),
              listingPrompts,
              confirmedEmpty: new Map(cached.scopes.map((scope) => [scope.id, scope.confirmedEmpty])),
              childParents: new Map(cached.childParents), childProblems: cached.childProblems.map((problem) => ({
                ...(problem.toolCallId ? { toolCallId: problem.toolCallId } : {}),
                reason: problem.code === 'missing-tool-id'
                  ? 'Subagent start lacks a persisted tool-call identity.'
                  : 'Subagent tool-call/agent mapping is ambiguous or incomplete.',
              })),
              size: fingerprint.size, mtimeMs: fingerprint.mtimeMs,
            };
          } catch {
            options.listingCache!.delete(file, listingCacheVersion);
          }
        }
        lookup?.mode === 'incremental' && options.listingCache?.markIncrementalFallback(listingCacheVersion);
        const sharedFileCache = options.fileCache ?? createListingFileCache();
        const read: SdkEventLog = await readSdkEvents(file, id, sharedFileCache, options.retainListingParses !== false);
        const after = await fs.stat(file);
        if (fingerprint.size !== after.size || fingerprint.mtimeMs !== after.mtimeMs)
          throw new Error('SDK backing changed during scope verification; retry.');
        const bytes = (await readListingFile(sharedFileCache, file)).bytes;
        const ranges = options.listingCache?.isEnabled() ? eventLineRanges(bytes) : null;
        const { scopes, problems } = childScopes(read.events);
        const activity = new Map<string, number | null>();
        const created = new Map<string, number | null>();
        const promptCounts = new Map<string, number | null>();
        const listingPrompts = new Map<string, { first: string | null; last: string | null }>();
        const confirmedEmpty = new Map<string, boolean>();
        const cachedScopes: CachedSdkScope[] = [];
        const mainStart = read.events[0];
        const mainCreated = mainStart?.timestamp === undefined ? null : Date.parse(mainStart.timestamp);
        created.set('', Number.isFinite(mainCreated) ? mainCreated : null);
        for (const scope of [{ kind: 'main' } as const, ...scopes]) {
          const scopeId = scope.kind === 'main' ? '' : scope.agentId;
          const scoped = eventsInScope(read.events, scope);
          let latest: number | null = null;
          for (const event of scoped) {
            const time = event.timestamp === undefined ? NaN : Date.parse(event.timestamp);
            if (Number.isFinite(time) && (latest === null || time > latest))
              latest = time;
          }
          activity.set(scopeId, latest);
          const userMessages = scoped.filter((event) => event.type === 'user.message');
          const userPromptEvents = userMessages.filter((event) => event.data.source === undefined || event.data.source === ''
            || (typeof event.data.source === 'string' && event.data.source.toLowerCase() === 'user'));
          const hasUnknownSource = userMessages.some((event) =>
            event.data.source !== undefined && typeof event.data.source !== 'string');
          const hasUnknownContent = userPromptEvents.some((event) => typeof event.data.content !== 'string');
          const recordedPrompts = userPromptEvents.filter((event) => typeof event.data.content === 'string'
            && event.data.content.trim().length > 0).length;
          const count = hasUnknownSource || hasUnknownContent ? null
            : recordedPrompts + (scope.kind === 'subagent' ? 1 : 0);
          const promptEvents = (scope.kind === 'subagent' ? userMessages : userPromptEvents)
            .filter((event) => typeof event.data.content === 'string' && event.data.content.trim());
          const promptValues = promptEvents.map((event) => String(event.data.content).trim());
          let taskEvent: SdkEvent | undefined;
          let task: string | null = null;
          if (scope.kind === 'subagent') {
            const calls = read.events.filter((event) => event.type === 'tool.execution_start'
              && event.data.toolCallId === scope.parentToolCallId);
            if (calls.length === 1 && isRecord(calls[0].data.arguments)) {
              taskEvent = calls[0];
              const args = calls[0].data.arguments;
              task = typeof args.prompt === 'string' && args.prompt.trim() ? args.prompt.trim()
                : typeof args.task === 'string' && args.task.trim() ? args.task.trim()
                  : typeof args.description === 'string' && args.description.trim() ? args.description.trim() : null;
            }
            if (task && promptValues[0]?.trim() !== task)
              promptValues.unshift(task);
          }
          promptCounts.set(scopeId, count);
          listingPrompts.set(scopeId, { first: promptValues[0] ?? null, last: promptValues.at(-1) ?? null });
          if (scope.kind === 'subagent') {
            const starts = read.events.filter((event) => event.type === 'subagent.started'
              && event.agentId === scope.agentId);
            const startTime = starts[0]?.timestamp === undefined ? NaN : Date.parse(starts[0].timestamp);
            created.set(scopeId, Number.isFinite(startTime) ? startTime : null);
          }
          const setupEvents = new Set([
            'session.start', 'session.model_change', 'session.permissions_changed',
            'session.auto_mode_resolved',
          ]);
          const empty = scope.kind === 'main' && promptCounts.get(scopeId) === 0
            && scoped.every((event) => setupEvents.has(event.type));
          confirmedEmpty.set(scopeId, empty);
          if (options.listingCache?.isEnabled()) {
            const firstEvent = task && promptValues[0] === task ? taskEvent : promptEvents[0];
            const firstKind = firstEvent === taskEvent ? 'sdk-task' : 'sdk-user';
            const lastEvent = promptEvents.at(-1);
            const assistant = scoped.filter((event) => event.type === 'assistant.message');
            cachedScopes.push({
              id: scopeId, agentId: scope.kind === 'main' ? null : scope.agentId,
              parentToolCallId: scope.kind === 'main' ? null : scope.parentToolCallId,
              evidenceRecordIds: scope.kind === 'main' ? [] : scope.evidenceRecordIds,
              activityTimestamp: latest, createdTimestamp: created.get(scopeId) ?? null,
              promptCount: count, confirmedEmpty: empty,
              firstPrompt: ranges && firstEvent && promptValues[0] ? sdkPromptRange(firstEvent, promptValues[0], ranges, firstKind) : null,
              lastPrompt: ranges && lastEvent && promptValues.at(-1) ? sdkPromptRange(lastEvent, promptValues.at(-1)!, ranges, 'sdk-user') : null,
              models: [...new Set(assistant.flatMap((event) => typeof event.data.model === 'string'
                && !/(?:^|\/)auto$/iu.test(event.data.model) ? [event.data.model] : []))],
              bytes: scoped.reduce((sum, event) => sum + Buffer.byteLength(event.recordedLine, 'utf8'), 0),
              errors: scoped.filter((event) => event.type === 'session.error').length,
              canceled: scoped.filter((event) => event.type === 'abort' || event.type === 'session.abort').length,
              injectedPrompts: scoped.filter((event) => event.type === 'user.message' && typeof event.data.source === 'string'
                && event.data.source !== '' && event.data.source.toLowerCase() !== 'user').length,
              responsePresent: assistant.some((event) => typeof event.data.content === 'string' && event.data.content.trim()) ? true
                : assistant.some((event) => typeof event.data.content !== 'string') ? null : false,
            });
          }
        }
        const childParents = new Map<string, string | null>();
        for (const scope of scopes) {
          const calls = read.events.filter((event) => event.type === 'tool.execution_start'
            && event.data.toolCallId === scope.parentToolCallId);
          if (calls.length === 1) {
            const call = calls[0];
            if (call.agentId === undefined && !call.data.parentToolCallId)
              childParents.set(scope.agentId, null);
            else if (call.agentId !== undefined && scopes.some((candidate) => candidate.agentId === call.agentId))
              childParents.set(scope.agentId, call.agentId);
          }
        }
        if (options.listingCache?.isEnabled()) {
          const cached: CachedSdkSummary = {
            version: 1, sha256: read.sha256, producer: read.producer, scopes: cachedScopes,
            childParents: [...childParents], childProblems: problems.map((problem) => ({
              ...(problem.toolCallId ? { toolCallId: problem.toolCallId } : {}),
              code: problem.reason === 'Subagent start lacks a persisted tool-call identity.'
                ? 'missing-tool-id' as const : 'ambiguous-scope' as const,
            })),
          };
          await options.listingCache.put(file, listingCacheVersion, cached, after);
        }
        return {
          sha256: read.sha256, producer: read.producer, scopes, activity, created, promptCounts, listingPrompts,
          confirmedEmpty, childParents, childProblems: problems, size: after.size, mtimeMs: after.mtimeMs,
        };
      })();
      logs.set(id, result);
    }
    const summary = await result;
    const current = await fs.stat(path.join(home, 'session-state', id, 'events.jsonl'));
    if (summary.size !== current.size || summary.mtimeMs !== current.mtimeMs)
      throw new Error('SDK backing changed since cached scope verification; retry with a fresh resolver.');
    return summary;
  }
  const catalogs = new Map<string, Promise<CatalogRead>>();
  function catalogFor (root: string, session: string): Promise<CatalogRead> {
    const key = `${root.toLowerCase()}\0${session}`;
    let read = catalogs.get(key);
    if (!read) {
      read = catalog(root, session);
      catalogs.set(key, read);
    }
    return read;
  }
  async function inspectCatalog (key: string, provenance: SourceProvenance): Promise<{
    read: CatalogRead; exact: CatalogEntry | undefined;
  } | null> {
    if (!key.startsWith('agent-host-copilotcli:'))
      return null;
    const identity = parseAgentHostIdentity(key);
    const read = await catalogFor(provenance.userDataRoot, identity.session);
    return { read, exact: read.entries.find((entry) => entry.chat === identity.chat) };
  }
  async function resolve (key: string, provenance: SourceProvenance): Promise<ResolvedProviderSource> {
    if (options.identityOnly && key.includes('#subagent/'))
      throw new Error('Child selectors require event-scope verification, not metadata-only discovery.');
    let backing: Backing;
    let clients: WorkspaceClientMetadata;
    let chat: string;
    let provider: 'agent-host' | 'copilot-cli';
    let tool: string | undefined;
    if (key.startsWith('copilotcli:/')) {
      const id = key.slice('copilotcli:/'.length);
      if (!validStorageId(id) || id.startsWith('untitled-'))
        throw new Error('Untitled or unsupported Copilot CLI identity has no verified session folder.');
      provider = 'copilot-cli';
      chat = key;
      backing = { id, evidence: ['Exact Copilot CLI index key and SDK folder/header identity.'], warnings: [] };
      clients = await workspaceClientMetadata(home, id, true);
      if (clients.idMatched)
        backing.evidence.push(`${path.join(home, 'session-state', id, 'workspace.yaml')}:id matches exact SDK folder.`);
    } else {
      provider = 'agent-host';
      const identity = parseAgentHostIdentity(key);
      const entries = (await catalogFor(provenance.userDataRoot, identity.session)).entries;
      tool = identity.toolCallId;
      const peersWithBacking = entries.filter((entry) => {
        if (entry.value === null)
          return false;
        try { backingId(entry.value); return true; }
        catch { return false; }
      }).map((entry) => entry.chat);
      const candidates = tool === undefined ? [identity.chat]
        : [...new Set([identity.chat, ...peersWithBacking])];
      const matches: { backing: Backing; chat: string }[] = [];
      const failures: string[] = [];
      let ambiguousChild = false;
      for (const candidate of candidates) {
        try {
          const parsed = new URL(candidate);
          const peer = parseAgentHostIdentity(`agent-host-copilotcli:/${identity.id}#${parsed.hostname}`);
          if (peer.chat !== candidate)
            throw new Error('Unsupported persisted peer catalog URI.');
          const resolved = await resolveBacking(provenance.userDataRoot, peer, entries);
          const summary = await log(resolved.id);
          if (tool !== undefined && summary.childProblems.some((problem) => problem.toolCallId === tool))
            ambiguousChild = true;
          if (tool === undefined || summary.scopes.some((scope) => scope.parentToolCallId === tool))
            matches.push({ backing: resolved, chat: candidate });
        } catch (error) {
          failures.push(error instanceof Error ? error.message : 'Provider resolution failed.');
        }
      }
      if (failures.length || matches.length !== 1)
        throw new ProviderScopeError(
          `Exact provider scope cannot be uniquely verified (${matches.length} matches, ${failures.length} unavailable candidates). ${failures.join(' ')}`,
          matches.length > 1 || ambiguousChild ? 'ambiguous' : 'source-unavailable',
        );
      backing = matches[0].backing;
      chat = matches[0].chat;
      clients = options.identityOnly
        ? { idMatched: false, createdByClient: null, lastUsedByClient: null, diagnostics: [] }
        : await workspaceClientMetadata(home, backing.id, false);
    }
    const summary = await log(backing.id);
    const scope = tool === undefined ? { kind: 'main' } as const
      : summary.scopes.find((candidate) => candidate.parentToolCallId === tool);
    if (!scope)
      throw new ProviderScopeError('Subagent has no unique persisted agentId mapping.', 'ambiguous');
    const source: SdkEventSource = {
      kind: 'sdk-events', provider, sessionId: backing.id,
      path: path.join(home, 'session-state', backing.id, 'events.jsonl'),
      schemaVersion: 1, producer: summary.producer, scope, chatIdentity: chat, provenance,
      identityEvidence: backing.evidence, identityWarnings: backing.warnings, sha256: summary.sha256,
      scopeWarnings: summary.childProblems.map((problem) => `${problem.reason} Affected child remains unresolved; main scope is independently verified.`),
      validation: options.identityOnly ? 'identity-only' : 'full',
    };
    return {
      source, activityTimestamp: summary.activity.get(scope.kind === 'main' ? '' : scope.agentId) ?? null,
      createdTimestamp: summary.created.get(scope.kind === 'main' ? '' : scope.agentId) ?? null,
      promptCount: summary.promptCounts.get(scope.kind === 'main' ? '' : scope.agentId) ?? null,
      confirmedEmpty: summary.confirmedEmpty.get(scope.kind === 'main' ? '' : scope.agentId) ?? false,
      children: scope.kind === 'main' ? summary.scopes.map((child) => ({ ...source, scope: child })) : [],
      childParents: summary.childParents,
      childActivity: summary.activity,
      childCreated: summary.created,
      childPromptCounts: summary.promptCounts,
      listingPrompts: summary.listingPrompts,
      childProblems: summary.childProblems,
      createdByClient: clients.createdByClient,
      lastUsedByClient: clients.lastUsedByClient,
      workspaceDiagnostics: clients.diagnostics,
    };
  }
  async function readFolderCompact (id: string) {
    if (options.identityOnly)
      return log(id);
    const file = path.join(home, 'session-state', id, 'events.jsonl');
    const lookup = options.listingCache?.isEnabled()
      ? await options.listingCache.lookup(file, listingCacheVersion) : null;
    const cached = lookup?.mode === 'hit' && isCachedSdkSummary(lookup.data) ? lookup.data : null;
    if (!cached)
      return log(id);
    const current = await fs.stat(file);
    if (lookup!.stat.size !== current.size || lookup!.stat.mtimeMs !== current.mtimeMs)
      throw new Error('SDK backing changed during compact scope lookup; retry.');
    return {
      sha256: cached.sha256, producer: cached.producer,
      scopes: cached.scopes.flatMap((scope): VerifiedChildScope[] => scope.agentId === null
        ? [] : [{ kind: 'subagent', agentId: scope.agentId, parentToolCallId: scope.parentToolCallId!,
          evidenceRecordIds: scope.evidenceRecordIds }]),
      activity: new Map(cached.scopes.map((scope) => [scope.id, scope.activityTimestamp])),
      created: new Map(cached.scopes.map((scope) => [scope.id, scope.createdTimestamp])),
      promptCounts: new Map(cached.scopes.map((scope) => [scope.id, scope.promptCount])),
      listingPrompts: new Map<string, { first: string | null; last: string | null }>(),
      confirmedEmpty: new Map(cached.scopes.map((scope) => [scope.id, scope.confirmedEmpty])),
      childParents: new Map(cached.childParents), childProblems: cached.childProblems.map((problem) => ({
        ...(problem.toolCallId ? { toolCallId: problem.toolCallId } : {}),
        reason: problem.code === 'missing-tool-id'
          ? 'Subagent start lacks a persisted tool-call identity.'
          : 'Subagent tool-call/agent mapping is ambiguous or incomplete.',
      })),
      size: current.size, mtimeMs: current.mtimeMs,
    };
  }
  return { resolve, inspectCatalog, readFolder: log, readFolderCompact };
}

/** A child exports with the indexed main chat that owns its exact backing and chat URI. */
function setSdkExportSelectors (occurrences: readonly SessionOccurrence[]): void {
  const ownerKey = (source: SdkEventSource) => JSON.stringify([source.provider, source.path, source.chatIdentity]);
  const checkedKeys = new Map<string, string | null>();
  const ownerSelectors = new Map<string, Map<string, string>>();
  for (const row of occurrences) {
    if (row.backing.status !== 'verified' || row.backing.source.kind !== 'sdk-events')
      continue;
    const source = row.backing.source;
    row.selector = null;
    if (source.scope.kind !== 'main' || source.validation === 'identity-only' || !row.provenance.indexKey)
      continue;
    const key = row.sessionId.toLowerCase();
    if (!checkedKeys.has(key)) {
      const { qualified, sdk, unresolvedSdk } = inspectSdkSelection(occurrences, [], row.sessionId);
      checkedKeys.set(key, qualified && sdk && !Array.isArray(sdk) && !unresolvedSdk.length ? ownerKey(sdk.source) : null);
    }
    const owner = ownerKey(source);
    if (checkedKeys.get(key) !== owner)
      continue;
    row.selector = row.sessionId;
    const selectors = ownerSelectors.get(owner) ?? new Map<string, string>();
    selectors.set(key, row.selector);
    ownerSelectors.set(owner, selectors);
  }
  for (const row of occurrences) {
    if (row.backing.status !== 'verified' || row.backing.source.kind !== 'sdk-events' || row.backing.source.scope.kind !== 'subagent')
      continue;
    const selectors = ownerSelectors.get(ownerKey(row.backing.source));
    if (selectors?.size === 1)
      row.selector = selectors.values().next().value ?? null;
  }
}

export async function resolveProviderOccurrences (occurrences: SessionOccurrence[], options: ProviderResolverOptions = {}) {
  const resolver = createProviderSourceResolver(options);
  const families: { row: SessionOccurrence; resolved: ResolvedProviderSource }[] = [];
  for (const row of occurrences) {
    if (row.provider !== 'agent-host' && row.provider !== 'copilot-cli')
      continue;
    row.createdByClient = null;
    row.lastUsedByClient = null;
    try {
      const catalog = await resolver.inspectCatalog(row.sessionId, row.provenance);
      if (catalog) {
        for (const diagnostic of catalog.read.diagnostics) {
          if (!row.diagnostics.some((item) => item.path === diagnostic.path && item.description === diagnostic.description))
            row.diagnostics.push(diagnostic);
        }
        if (!row.title && catalog.exact?.title) {
          row.title = catalog.exact.title;
          row.titleSource = 'catalog';
        }
        if (catalog.exact?.tombstoned) {
          const hints = (row.cleanupHints ?? []).filter((hint) => hint.code !== 'deleted-in-client');
          hints.push({
            code: 'deleted-in-client',
            text: 'Deleted in VS Code (tombstoned in the Agent Host V2 catalog).',
            evidence: [catalog.exact.locator], confidence: 'recorded',
          });
          row.cleanupHints = hints;
          row.visibility = { status: 'hidden', reason: 'deleted-in-client' };
        }
      }
      const resolved = await resolver.resolve(row.sessionId, row.provenance);
      families.push({ row, resolved });
      row.backing = { status: 'verified', source: resolved.source };
      row.createdByClient = resolved.createdByClient;
      row.lastUsedByClient = resolved.lastUsedByClient;
      row.diagnostics.push(...resolved.workspaceDiagnostics);
      row.createdTimestamp = resolved.createdTimestamp;
      row.promptCount = resolved.promptCount;
      const prompts = resolved.listingPrompts.get(resolved.source.scope.kind === 'main' ? '' : resolved.source.scope.agentId);
      row.listingPrompts = prompts ? {
        first: prompts.first ? { value: prompts.first, source: `${resolved.source.path}:events.user.message`, confidence: 'recorded' } : null,
        last: prompts.last ? { value: prompts.last, source: `${resolved.source.path}:events.user.message`, confidence: 'recorded' } : null,
      } : undefined;
      if (resolved.confirmedEmpty && (row.visibility.status !== 'hidden' || row.visibility.reason !== 'deleted-in-client'))
        row.visibility = { status: 'hidden', reason: 'confirmed-empty' };
      if (resolved.promptCount === null)
        row.diagnostics.push({
          path: resolved.source.path, category: 'invalid-data',
          description: 'Prompt count is unknown because a recorded user message is malformed.',
        });
      for (const warning of resolved.source.scopeWarnings)
        row.diagnostics.push({ path: resolved.source.path, category: 'ambiguous', description: warning });
      if (resolved.activityTimestamp !== null) {
        row.activityTimestamp = resolved.activityTimestamp;
        row.activitySource = 'events';
      }
    } catch (error) {
      const description = error instanceof Error ? error.message : 'Provider backing resolution failed.';
      row.backing = { status: 'unresolved', reason: description };
      row.diagnostics.push({
        path: row.provenance.workspaceStoragePath,
        category: error instanceof ProviderScopeError ? error.category : 'source-unavailable', description,
      });
      if (error instanceof ProviderScopeError && error.category === 'ambiguous')
        row.visibility = { status: 'hidden', reason: 'ambiguous' };
    }
  }
  for (const { row, resolved } of families) {
    appendSdkFamilyOccurrences(occurrences, row, resolved);
  }
  setSdkExportSelectors(occurrences);
  for (const row of occurrences) {
    if (row.provider !== 'agent-host' && row.provider !== 'copilot-cli')
      continue;
    row.sourceMetadata = undefined;
    setSessionSourceFields(row);
  }
}
