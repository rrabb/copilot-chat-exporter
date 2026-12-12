import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultSessionTitle, parseListingChatSession } from './journal.ts';
import type { ListingMetadataCache } from './listing-metadata-cache.ts';
import { isCachedLocalSummary, journalTextRanges, readCachedPrompt, type CachedLocalSummary } from './listing-cache-records.ts';
import { previewListingPrompt } from './listing-preview.ts';
import { redactText } from '../redaction.ts';
import { validateLocalJournalRecords } from './journal-validation.ts';
import { resolveUserDataRoot } from './roots.ts';
import { readAgentHostV2CatalogDiagnostics, resolveProviderOccurrences } from './provider-sources.ts';
import type { ProviderResolverOptions } from './provider-sources.ts';
import { createListingFileCache, readListingFile, type ListingFileCache } from './listing-file-cache.ts';
import { occurrenceId } from './occurrence.ts';
import { listJournalFiles } from './journal-files.ts';
import { setSessionSourceFields } from './session-source-metadata.ts';
import { discoverCopilotAppCatalog } from './app-catalog.ts';
import { discoverVscodeCloudSessions } from './cloud-sessions.ts';
import { applyCleanupHints, discoverUncataloguedSdkFolders } from './sdk-folder-discovery.ts';
import type { SdkFolderDiscovery, SdkFolderDiscoverySummary } from './sdk-folder-discovery.ts';
import type {
  InventoryDiagnostic, SessionOccurrence, SessionProvider,
} from './sources.ts';

const INDEX_KEY = 'chat.ChatSessionStore.index';
const LOCAL_CACHE_VERSION = 101;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function describeError (error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function missingPath (error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function validTimestamp (value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    && !Number.isNaN(new Date(value).getTime()) ? value : null;
}

function providerOf (key: string): SessionProvider {
  if (UUID.test(key))
    return 'local';
  if (key.startsWith('agent-host-copilotcli:/'))
    return 'agent-host';
  if (key.startsWith('copilotcli:/'))
    return 'copilot-cli';
  return key.includes(':/') ? 'external' : 'unknown';
}

function sqliteBusyOrLocked (error: unknown): boolean {
  const message = describeError(error);
  if (/\b(?:database is )?(?:busy|locked)\b/iu.test(message) || /SQLITE_(?:BUSY|LOCKED)/u.test(message))
    return true;
  if (!isRecord(error))
    return false;
  const code = typeof error.code === 'string' ? error.code : '';
  return code.includes('SQLITE_BUSY') || code.includes('SQLITE_LOCKED')
    || error.errcode === 5 || error.errcode === 6;
}

interface ChatIndex {
  entries: Map<string, Record<string, unknown>>;
  diagnostics: InventoryDiagnostic[];
}

/** Reads metadata without creating or modifying the native database. */
export function readChatIndex (workspaceStoragePath: string): ChatIndex {
  const databasePath = path.join(workspaceStoragePath, 'state.vscdb');
  const entries = new Map<string, Record<string, unknown>>();
  const diagnostics: InventoryDiagnostic[] = [];
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    const row = database.prepare('SELECT value FROM ItemTable WHERE key = ?').get(INDEX_KEY);
    if (row !== undefined) {
      const value = row.value;
      const text = typeof value === 'string' ? value
        : value instanceof Uint8Array ? new TextDecoder('utf-8', { fatal: true }).decode(value)
          : null;
      if (text === null)
        throw new Error('Chat index value is neither text nor a UTF-8 blob.');
      const index: unknown = JSON.parse(text);
      if (!isRecord(index) || index.version !== 1 || !isRecord(index.entries))
        throw new Error('Chat index does not use the verified version 1 entries map.');
      for (const [key, entry] of Object.entries(index.entries)) {
        if (!isRecord(entry)) {
          diagnostics.push({
            path: databasePath, category: 'invalid-data',
            description: `Index entry ${key} is not an object; retained as an unresolved occurrence.`,
          });
        }
        entries.set(key, isRecord(entry) ? entry : {});
      }
    }
  } catch (error) {
    diagnostics.push({
      path: databasePath,
      category: 'unreadable',
      description: `${describeError(error)}${sqliteBusyOrLocked(error) ? ' VS Code may be writing. Retry the selection.' : ''}`,
      affectsCandidateDiscovery: true,
    });
  } finally {
    try {
      database?.close();
    } catch (error) {
      diagnostics.push({ path: databasePath, category: 'unreadable', description: `Closing index: ${describeError(error)}` });
    }
  }
  return { entries, diagnostics };
}

export interface SessionInventory {
  userDataRoot: string;
  occurrences: SessionOccurrence[];
  diagnostics: InventoryDiagnostic[];
  /** Raw file bytes shared by listing stages in this run. */
  fileCache?: ListingFileCache;
  sdkFolderDiscovery?: SdkFolderDiscoverySummary;
  sdkFolderDetails?: SdkFolderDiscovery;
}

/** Index-only and unknown/provider rows remain visible even without a readable backing. */
export async function inventorySessions (userDataRoot: string, options: ProviderResolverOptions = {}): Promise<SessionInventory> {
  const root = await resolveUserDataRoot({ userDataRoot });
  const fileCache = options.fileCache ?? createListingFileCache();
  options = { ...options, fileCache };
  const storageRoot = path.join(root, 'User', 'workspaceStorage');
  const globalStorageRoot = path.join(root, 'User', 'globalStorage');
  const occurrences: SessionOccurrence[] = [];
  const diagnostics: InventoryDiagnostic[] = [];
  interface ChatStore { storagePath: string; journalDirectory: string; emptyWindow: boolean }
  const stores: ChatStore[] = [];
  try {
    const workspaces = await fs.readdir(storageRoot, { withFileTypes: true });
    for (const workspace of workspaces.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      const storagePath = path.join(storageRoot, workspace.name);
      stores.push({ storagePath, journalDirectory: path.join(storagePath, 'chatSessions'), emptyWindow: false });
    }
  } catch (error) {
    diagnostics.push({
      path: storageRoot, category: missingPath(error) ? 'source-unavailable' : 'unreadable',
      description: describeError(error),
      ...(missingPath(error) ? {} : { affectsCandidateDiscovery: true }),
    });
  }
  // Windows with no folder open keep their chats in global storage: journals in
  // emptyWindowChatSessions and the same chat index key in the global state database.
  const emptyWindowJournals = path.join(globalStorageRoot, 'emptyWindowChatSessions');
  const globalStoreChecks = await Promise.all([emptyWindowJournals, path.join(globalStorageRoot, 'state.vscdb')]
    .map(async (candidate) => {
      try {
        await fs.stat(candidate);
        return true;
      } catch (error) {
        if (!missingPath(error)) {
          diagnostics.push({
            path: candidate,
            category: 'unreadable',
            description: describeError(error),
            affectsCandidateDiscovery: true,
          });
        }
        return !missingPath(error);
      }
    }));
  globalStoreChecks.some(Boolean)
    && stores.push({ storagePath: globalStorageRoot, journalDirectory: emptyWindowJournals, emptyWindow: true });
  for (const store of stores) {
    const { storagePath: workspaceStoragePath, journalDirectory, emptyWindow } = store;
    const workspaceMetadataPath = path.join(workspaceStoragePath, 'workspace.json');
    let workspaceIdentity: SessionOccurrence['provenance']['workspaceIdentity'];
    const workspaceDiagnostics: InventoryDiagnostic[] = [];
    try {
      if (!emptyWindow) {
        const metadata: unknown = JSON.parse(await fs.readFile(workspaceMetadataPath, 'utf8'));
        if (!isRecord(metadata))
          throw new Error('Workspace metadata is not an object.');
        const kind = typeof metadata.folder === 'string' ? 'folder' : 'workspace';
        const uri = kind === 'folder' ? metadata.folder : metadata.workspace;
        if (typeof uri !== 'string' || !uri)
          throw new Error('Workspace metadata has no supported folder/workspace URI.');
        decodeURIComponent(new URL(uri).pathname);
        workspaceIdentity = { kind, uri };
      }
    } catch (error) {
      if (!missingPath(error))
        workspaceDiagnostics.push({ path: workspaceMetadataPath, category: 'invalid-data', description: describeError(error) });
    }
    diagnostics.push(...workspaceDiagnostics);
    // A missing index is normal. Keep journal discovery independent from optional title metadata.
    const databasePath = path.join(workspaceStoragePath, 'state.vscdb');
    const hasDatabase = await fs.stat(databasePath).then(() => true, (error: unknown) => {
      if (!missingPath(error)) {
        diagnostics.push({
          path: databasePath,
          category: 'unreadable',
          description: describeError(error),
          affectsCandidateDiscovery: true,
        });
      }
      return false;
    });
    const index = hasDatabase ? readChatIndex(workspaceStoragePath) : { entries: new Map<string, Record<string, unknown>>(), diagnostics: [] };
    diagnostics.push(...index.diagnostics);
    const journals = new Map<string, string>();
    const listed = await listJournalFiles(journalDirectory);
    diagnostics.push(...listed.diagnostics);
    for (const file of listed.files)
      journals.set(file.sessionId, file.path);
    const keys = [...new Set([...index.entries.keys(), ...journals.keys()])].sort();
    for (const key of keys) {
      const metadata = index.entries.get(key);
      const journalPath = journals.get(key);
      const provenance = {
        userDataRoot: root, workspaceStoragePath,
        ...(emptyWindow ? { store: 'empty-window' as const } : {}),
        ...(workspaceIdentity === undefined ? {} : { workspaceIdentity }),
        ...(metadata === undefined ? {} : { indexKey: key }),
      };
      const provider = providerOf(key);
      const title = typeof metadata?.title === 'string' ? metadata.title : '';
      const indexedDate = validTimestamp(metadata?.lastMessageDate);
      const row: SessionOccurrence = {
        occurrenceId: occurrenceId(provenance, key), provider, sessionId: key,
        title, titleSource: title ? 'index' : 'fallback',
        activityTimestamp: indexedDate, activitySource: indexedDate === null ? 'unknown' : 'index',
        createdTimestamp: null, promptCount: null,
        provenance, visibility: { status: 'included' },
        ...(journalPath === undefined ? {} : { localJournalPath: journalPath }),
        backing: {
          status: provider === 'external' || provider === 'unknown' ? 'unsupported' : 'unresolved',
          reason: provider === 'local' ? 'Local index entry has no journal.'
            : 'Provider backing has not been verified; index metadata alone is not exportable content.',
        },
        route: metadata === undefined ? 'journal-enumeration' : 'vscode-index',
        diagnostics: [...index.diagnostics, ...workspaceDiagnostics],
      };
      if (journalPath !== undefined && !options.identityOnly) {
        try {
          const lookup = options.listingCache?.isEnabled() ? await options.listingCache.lookup(journalPath, LOCAL_CACHE_VERSION) : null;
          let summary: CachedLocalSummary | undefined;
          let firstPrompt: string | null = null;
          let lastPrompt: string | null = null;
          let journalTitle: string | null = null;
          if (lookup?.mode === 'hit' && isCachedLocalSummary(lookup.data)) {
            summary = lookup.data;
            try {
              firstPrompt = await readCachedPrompt(options.listingCache!, journalPath, summary.firstPrompt);
              lastPrompt = await readCachedPrompt(options.listingCache!, journalPath, summary.lastPrompt);
              journalTitle = summary.title ? await readCachedPrompt(options.listingCache!, journalPath, summary.title) : null;
            } catch {
              options.listingCache!.delete(journalPath, LOCAL_CACHE_VERSION);
              summary = undefined;
            }
          }
          if (lookup?.mode === 'incremental')
            options.listingCache?.markIncrementalFallback(LOCAL_CACHE_VERSION);
          let before = lookup?.stat;
          let rawBytes: Buffer;
          if (summary) {
            rawBytes = Buffer.alloc(0);
            before = lookup!.stat;
            if (!title) {
              row.title = journalTitle ?? (firstPrompt ? defaultSessionTitle(firstPrompt) : '');
              row.titleSource = row.title ? 'journal' : 'fallback';
            }
            row.backing = { status: 'verified', source: {
              kind: 'local-journal', sessionId: key, path: journalPath, schemaVersion: 3,
              sha256: summary.sha256, provenance,
            } };
            row.createdTimestamp = summary.createdTimestamp;
            row.promptCount = summary.promptCount;
            row.listingPrompts = {
              first: firstPrompt ? { value: redactText(previewListingPrompt(firstPrompt).text).text, source: `${journalPath}:turn.firstPrompt`, confidence: 'recorded' } : null,
              last: lastPrompt ? { value: redactText(previewListingPrompt(lastPrompt).text).text, source: `${journalPath}:turn.lastPrompt`, confidence: 'recorded' } : null,
            };
            if (summary.activityTimestamp !== null) {
              row.activityTimestamp = summary.activityTimestamp;
              row.activitySource = 'journal';
            }
            if (summary.confirmedEmpty)
              row.visibility = { status: 'hidden', reason: 'confirmed-empty' };
          } else {
            const read = await readListingFile(fileCache, journalPath);
            rawBytes = read.bytes;
            before = read.stat;
            const raw = rawBytes.toString('utf8');
          validateLocalJournalRecords(raw, key);
          const parsed = parseListingChatSession(fileCache, journalPath, rawBytes, options.retainListingParses !== false).session;
          if (parsed.errors.length)
            throw new Error(parsed.errors.join(' '));
          row.backing = {
            status: 'verified',
            source: {
              kind: 'local-journal', sessionId: key, path: journalPath, schemaVersion: 3,
              sha256: createHash('sha256').update(rawBytes).digest('hex'), provenance,
            },
          };
          row.createdTimestamp = validTimestamp(parsed.creationDate);
          row.promptCount = parsed.turns.length;
          const first = parsed.turns[0]?.prompt;
          const last = parsed.turns.at(-1)?.prompt;
          row.listingPrompts = {
            first: first ? { value: redactText(previewListingPrompt(first).text).text, source: `${journalPath}:turn.firstPrompt`, confidence: 'recorded' } : null,
            last: last ? { value: redactText(previewListingPrompt(last).text).text, source: `${journalPath}:turn.lastPrompt`, confidence: 'recorded' } : null,
          };
          if (!title) {
            row.title = parsed.title;
            row.titleSource = parsed.title ? 'journal' : 'fallback';
          }
          const timestamps = parsed.turns.flatMap((turn) =>
            [validTimestamp(turn.ts), validTimestamp(turn.scalar.responseTimestamp)].filter((value) => value !== null));
          const recordedDate = timestamps.length ? Math.max(...timestamps) : validTimestamp(parsed.creationDate);
          if (recordedDate !== null) {
            row.activityTimestamp = recordedDate;
            row.activitySource = 'journal';
          } else if (indexedDate === null) {
            row.activityTimestamp = before!.mtimeMs;
            row.activitySource = 'filesystem';
          }
          if (parsed.rawRequests.length === 0 && !(parsed.pendingRequests?.length)
            && parsed.hasPendingEdits !== true && metadata?.hasPendingEdits !== true)
            row.visibility = { status: 'hidden', reason: 'confirmed-empty' };
          if (options.listingCache?.isEnabled()) {
            const sha256 = row.backing.status === 'verified' ? row.backing.source.sha256 : createHash('sha256').update(rawBytes).digest('hex');
            const ranges = journalTextRanges(rawBytes, parsed.turns.flatMap((turn) => turn.requestId && turn.prompt
              ? [{ id: turn.requestId, text: turn.prompt }] : []), parsed.customTitle || undefined);
            const cachedSummary: CachedLocalSummary = {
              version: 1,
              sha256,
              createdTimestamp: validTimestamp(parsed.creationDate),
              activityTimestamp: recordedDate,
              promptCount: parsed.turns.length,
              confirmedEmpty: row.visibility.status === 'hidden' && row.visibility.reason === 'confirmed-empty',
              firstPrompt: ranges.first, lastPrompt: ranges.last,
              title: ranges.title,
              models: [...new Set(parsed.rawRequests.flatMap((request) => {
                const result = request.result && typeof request.result === 'object' && !Array.isArray(request.result)
                  ? request.result as Record<string, unknown> : {};
                const metadata = result.metadata && typeof result.metadata === 'object' && !Array.isArray(result.metadata)
                  ? result.metadata as Record<string, unknown> : {};
                const rounds = Array.isArray(metadata.toolCallRounds) ? metadata.toolCallRounds : [];
                const roundModels = rounds.flatMap((round) => round && typeof round === 'object' && !Array.isArray(round)
                  && typeof (round as Record<string, unknown>).modelId === 'string'
                  ? [String((round as Record<string, unknown>).modelId)] : [])
                  .filter((model) => !/(?:^|\/)auto$/iu.test(model));
                const resolved = typeof metadata.resolvedModel === 'string' && !/(?:^|\/)auto$/iu.test(metadata.resolvedModel)
                  ? [metadata.resolvedModel] : [];
                return roundModels.length ? roundModels : resolved;
              }))],
              bytes: rawBytes.length,
              errors: parsed.rawRequests.filter((request) => {
                const result = request.result && typeof request.result === 'object' && !Array.isArray(request.result)
                  ? request.result as Record<string, unknown> : {};
                return (result.errorDetails && typeof result.errorDetails === 'object')
                  || (request.responseErrorDetails && typeof request.responseErrorDetails === 'object');
              }).length,
              canceled: parsed.rawRequests.filter((request) => request.isCanceled === true
                || (request.modelState && typeof request.modelState === 'object' && !Array.isArray(request.modelState)
                  && (request.modelState as Record<string, unknown>).value === 2)).length,
              responsePresent: parsed.turns.some((turn) => turn.prose.length > 0) ? true : false,
            };
            if (before && (!parsed.customTitle || ranges.title))
              await options.listingCache.put(journalPath, LOCAL_CACHE_VERSION, cachedSummary, before);
          }
          }
        } catch (error) {
          const diagnostic: InventoryDiagnostic = {
            path: journalPath, category: 'unreadable', description: describeError(error),
          };
          row.backing = { status: 'unresolved', reason: diagnostic.description };
          row.diagnostics.push(diagnostic);
          diagnostics.push(diagnostic);
        }
      }
      if (/^\/fix(?:\s|$)/iu.test(row.title))
        row.visibility = { status: 'hidden', reason: 'fix' };
      occurrences.push(row);
    }
  }
  const cloudSessions = await discoverVscodeCloudSessions(root);
  for (const row of occurrences) {
    const cloud = row.provenance.indexKey
      ? cloudSessions.byIndexKey.get(row.provenance.indexKey) : undefined;
    if (!cloud)
      continue;
    row.cloud = cloud;
    row.storage = 'remote-only';
    row.execution = cloud.providerType.toLowerCase().startsWith('remote-') ? 'remote-host' : 'cloud';
    row.itemKind = 'agent-session';
    row.itemId = cloud.taskId;
    row.archived = cloud.archived ?? undefined;
    row.createdTimestamp = cloud.createdAt;
    row.activityTimestamp = cloud.updatedAt ?? cloud.lastRequestEndedAt ?? row.activityTimestamp;
    row.backing = {
      status: 'unresolved',
      reason: row.execution === 'remote-host'
        ? 'The conversation runs on a remote host and is not stored in this local listing cache.'
        : 'The conversation is stored on GitHub and is not available in a local journal or transcript.',
    };
  }
  occurrences.push(...cloudSessions.occurrences);
  diagnostics.push(...cloudSessions.diagnostics.filter((item) => !diagnostics.some((existing) =>
    existing.path === item.path && existing.category === item.category && existing.description === item.description)));
  await resolveProviderOccurrences(occurrences, options);
  try {
    for (const diagnostic of await readAgentHostV2CatalogDiagnostics(root))
      !diagnostics.some((item) => item.path === diagnostic.path && item.description === diagnostic.description)
        && diagnostics.push(diagnostic);
  } catch (error) {
    diagnostics.push({
      path: path.join(root, 'User', 'globalStorage', 'agent-host.db'),
      category: 'unreadable', description: `Cannot read Agent Host V2 catalog diagnostics: ${describeError(error)}`,
    });
  }
  const appCatalog = await discoverCopilotAppCatalog(root, occurrences, options);
  occurrences.push(...appCatalog.occurrences);
  diagnostics.push(...appCatalog.diagnostics.filter((item) => !diagnostics.includes(item)));
  const sdkFolders = await discoverUncataloguedSdkFolders(root, occurrences, options);
  occurrences.push(...sdkFolders.occurrences);
  diagnostics.push(...sdkFolders.diagnostics.filter((item) => !diagnostics.includes(item)));
  for (const row of occurrences) {
    if (row.visibility.status === 'included'
      && row.title.trim().toLowerCase() === 'new chat'
      && row.createdTimestamp === null && row.promptCount === null)
      row.visibility = { status: 'hidden', reason: 'new-chat-unknown' };
  }
  for (const row of occurrences)
    for (const diagnostic of row.diagnostics)
      !diagnostics.some((item) => item.path === diagnostic.path
        && item.category === diagnostic.category && item.description === diagnostic.description)
        && diagnostics.push(diagnostic);
  applyCleanupHints(occurrences);
  occurrences.forEach(setSessionSourceFields);
  occurrences.sort((a, b) => (b.activityTimestamp ?? -Infinity) - (a.activityTimestamp ?? -Infinity)
    || a.occurrenceId.localeCompare(b.occurrenceId));
  return {
    userDataRoot: root, occurrences, diagnostics, fileCache,
    sdkFolderDiscovery: sdkFolders.summary, sdkFolderDetails: sdkFolders,
  };
}
