import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { appendSdkFamilyOccurrences, createProviderSourceResolver, workspaceClientMetadata } from './provider-sources.ts';
import type { ProviderResolverOptions } from './provider-sources.ts';
import { occurrenceId } from './occurrence.ts';
import type {
  AppCatalogMetadata, AppCatalogWorkspace, InventoryDiagnostic, SessionClient, SessionExecution,
  SessionItemKind, SessionOccurrence, SourceProvenance,
} from './sources.ts';

const APP_SCHEMA_VERSION = 229;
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

function tableColumns (database: DatabaseSync, table: string): Set<string> {
  return new Set((database.prepare(`PRAGMA table_info(${table})`).all() as { name?: unknown }[])
    .flatMap((column) => typeof column.name === 'string' ? [column.name] : []));
}

function optionalColumn (columns: ReadonlySet<string>, table: string, column: string, alias: string): string {
  return columns.has(column) ? `${table}.${column} AS ${alias}` : `NULL AS ${alias}`;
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
  repository: string | null;
  model: string | null;
  remoteSessionMode: string | null;
  remoteAvailability: string | null;
  remoteCreateState: string | null;
  providerId: string | null;
  remoteConnectTarget: string | null;
  pullRequest: { repository: string | null; number: number | null; url: string | null } | null;
  totalNanoAiu: number | null;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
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
    const sessionColumns = tableColumns(database, 'sessions');
    const projectColumns = tableColumns(database, 'projects');
    const workspaceColumns = tableColumns(database, 'workspaces');
    const records = database.prepare(`
      SELECT
        s.id, s.title, s.session_type, s.created_at, s.updated_at, s.archived_at,
        s.execution_location, s.is_cloud_worker, s.forked_from_session_id,
        w.id AS workspace_id, w.project_id, w.name AS workspace_name,
        w.branch AS workspace_branch, w.source_path, w.archived_at AS workspace_archived_at,
        p.name AS project_name, p.main_repo_path,
        ${optionalColumn(sessionColumns, 's', 'model', 'session_model')},
        ${optionalColumn(sessionColumns, 's', 'remote_session_mode', 'remote_session_mode')},
        ${optionalColumn(sessionColumns, 's', 'remote_availability', 'remote_availability')},
        ${optionalColumn(sessionColumns, 's', 'remote_create_state', 'remote_create_state')},
        ${optionalColumn(sessionColumns, 's', 'provider_id', 'provider_id')},
        ${optionalColumn(sessionColumns, 's', 'remote_connect_target', 'remote_connect_target')},
        ${optionalColumn(sessionColumns, 's', 'total_nano_aiu', 'total_nano_aiu')},
        ${optionalColumn(sessionColumns, 's', 'total_input_tokens', 'total_input_tokens')},
        ${optionalColumn(sessionColumns, 's', 'total_output_tokens', 'total_output_tokens')},
        ${optionalColumn(projectColumns, 'p', 'github_owner', 'github_owner')},
        ${optionalColumn(projectColumns, 'p', 'github_repo', 'github_repo')},
        ${optionalColumn(workspaceColumns, 'w', 'source_pr_repo_full_name', 'source_pr_repo_full_name')},
        ${optionalColumn(workspaceColumns, 'w', 'source_pr_number', 'source_pr_number')},
        ${optionalColumn(workspaceColumns, 'w', 'source_pr_html_url', 'source_pr_html_url')},
        ${optionalColumn(workspaceColumns, 'w', 'created_pr_repo_full_name', 'created_pr_repo_full_name')},
        ${optionalColumn(workspaceColumns, 'w', 'created_pr_number', 'created_pr_number')},
        ${optionalColumn(workspaceColumns, 'w', 'created_pr_html_url', 'created_pr_html_url')}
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
        const owner = text(record.github_owner, 'github_owner');
        const repo = text(record.github_repo, 'github_repo');
        const workspace: AppCatalogWorkspace = {
          id: text(record.workspace_id, 'workspace_id'),
          projectId: text(record.project_id, 'project_id'),
          projectName: text(record.project_name, 'project_name'),
          workspaceName: text(record.workspace_name, 'workspace_name'),
          path: text(record.main_repo_path, 'main_repo_path') ?? text(record.source_path, 'source_path'),
          branch: text(record.workspace_branch, 'workspace_branch'),
          sourcePrRepository: text(record.source_pr_repo_full_name, 'source_pr_repo_full_name'),
          sourcePrNumber: typeof record.source_pr_number === 'number' ? record.source_pr_number : null,
          sourcePrUrl: text(record.source_pr_html_url, 'source_pr_html_url'),
          createdPrRepository: text(record.created_pr_repo_full_name, 'created_pr_repo_full_name'),
          createdPrNumber: typeof record.created_pr_number === 'number' ? record.created_pr_number : null,
          createdPrUrl: text(record.created_pr_html_url, 'created_pr_html_url'),
        };
        const pullRequest = text(record.source_pr_html_url, 'source_pr_html_url')
          || typeof record.source_pr_number === 'number'
          ? {
            repository: text(record.source_pr_repo_full_name, 'source_pr_repo_full_name')
              ?? (owner && repo ? `${owner}/${repo}` : null),
            number: typeof record.source_pr_number === 'number' ? record.source_pr_number : null,
            url: text(record.source_pr_html_url, 'source_pr_html_url'),
          }
          : text(record.created_pr_html_url, 'created_pr_html_url')
            || typeof record.created_pr_number === 'number'
            ? {
              repository: text(record.created_pr_repo_full_name, 'created_pr_repo_full_name')
                ?? (owner && repo ? `${owner}/${repo}` : null),
              number: typeof record.created_pr_number === 'number' ? record.created_pr_number : null,
              url: text(record.created_pr_html_url, 'created_pr_html_url'),
            }
            : null;
        const existing = grouped.get(id);
        if (existing) {
          if (workspace.id !== null && !existing.workspaces.some((item) => item.id === workspace.id))
            existing.workspaces.push(workspace);
          existing.pullRequest ??= pullRequest;
          existing.repository ??= owner && repo ? `${owner}/${repo}`
            : workspace.sourcePrRepository ?? workspace.createdPrRepository ?? null;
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
          parentId,
          repository: owner && repo ? `${owner}/${repo}`
            : text(record.source_pr_repo_full_name, 'source_pr_repo_full_name')
              ?? text(record.created_pr_repo_full_name, 'created_pr_repo_full_name'),
          model: text(record.session_model, 'model'),
          remoteSessionMode: text(record.remote_session_mode, 'remote_session_mode'),
          remoteAvailability: text(record.remote_availability, 'remote_availability'),
          remoteCreateState: text(record.remote_create_state, 'remote_create_state'),
          providerId: text(record.provider_id, 'provider_id'),
          remoteConnectTarget: text(record.remote_connect_target, 'remote_connect_target'),
          pullRequest,
          totalNanoAiu: typeof record.total_nano_aiu === 'number' ? record.total_nano_aiu : null,
          totalInputTokens: typeof record.total_input_tokens === 'number' ? record.total_input_tokens : null,
          totalOutputTokens: typeof record.total_output_tokens === 'number' ? record.total_output_tokens : null,
          workspaces: workspace.id === null ? [] : [workspace],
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
  const sdkResolver = createProviderSourceResolver(options);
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
      repository: record.repository, model: record.model,
      remoteSessionMode: record.remoteSessionMode,
      remoteAvailability: record.remoteAvailability,
      remoteCreateState: record.remoteCreateState,
      totalNanoAiu: record.totalNanoAiu,
      totalInputTokens: record.totalInputTokens,
      totalOutputTokens: record.totalOutputTokens,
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
    let sdkFamily: Awaited<ReturnType<typeof sdkResolver.readFolder>> | null = null;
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
            sdkFamily = await sdkResolver.readFolder(record.id);
            const prompts = sdkFamily.listingPrompts.get('');
            promptCount = sdkFamily.promptCounts.get('') ?? null;
            listingPrompts = {
              first: prompts?.first ? { value: prompts.first, source: `${file}:events.user.message`, confidence: 'recorded' } : null,
              last: prompts?.last ? { value: prompts.last, source: `${file}:events.user.message`, confidence: 'recorded' } : null,
            };
            const clients = await workspaceClientMetadata(home, record.id, true);
            createdByClient = clients.createdByClient ?? record.client;
            lastUsedByClient = clients.lastUsedByClient;
            diagnostics.push(...clients.diagnostics);
            backing = { status: 'verified', source: {
              kind: 'sdk-events', provider: 'copilot-app', sessionId: record.id, path: file,
              schemaVersion: 1, producer: sdkFamily.producer, scope: { kind: 'main' }, chatIdentity: `app:${record.id}`,
              provenance, identityEvidence: [
                `${databasePath}:sessions.id=${record.id}`,
                ...(clients.idMatched ? [`${path.join(home, 'session-state', record.id, 'workspace.yaml')}:id matches the catalog ID.`] : []),
                `${file}:session.start ID and version match the catalog ID.`,
              ], identityWarnings: [], scopeWarnings: [], sha256: sdkFamily.sha256, validation: 'full',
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
      ...(record.execution === 'cloud' ? {
        cloud: {
          providerType: 'copilot-app',
          taskId: record.id,
          resource: `copilot-app:/${record.id}`,
          legacyResource: null,
          cloudSessionId: record.id,
          environmentId: record.providerId,
          environment: record.remoteConnectTarget ?? record.providerId,
          repository: record.repository,
          branch: record.workspaces.find((workspace) => workspace.branch)?.branch ?? null,
          model: record.model,
          pullRequest: record.pullRequest,
          status: record.remoteCreateState ?? record.remoteAvailability,
          statusKnown: record.remoteCreateState !== null || record.remoteAvailability !== null,
          eventType: record.remoteSessionMode,
          createdAt: timestamp(record.createdAt, 'created_at', diagnostics, databasePath),
          lastRequestStartedAt: null,
          lastRequestEndedAt: null,
          updatedAt: timestamp(record.updatedAt, 'updated_at', diagnostics, databasePath),
          readAt: null,
          archived: record.archivedAt !== null,
          seenInWorkspaces: record.workspaces.length,
          conversationAvailableLocally: false as const,
          sources: [databasePath],
        },
      } : {}),
    };
    if (record.kind === null)
      row.diagnostics.push({ path: databasePath, category: 'unsupported', description: `Unsupported catalog session_type ${record.sessionType}.` });
    occurrences.push(row);
    if (sdkFamily && row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events') {
      const source = row.backing.source;
      source.scopeWarnings.push(...sdkFamily.childProblems.map((problem) =>
        `${problem.reason} Affected child remains unresolved; main scope is independently verified.`));
      appendSdkFamilyOccurrences(occurrences, row, {
        source,
        children: sdkFamily.scopes.map((scope) => ({ ...source, scope })),
        childParents: sdkFamily.childParents,
        childActivity: sdkFamily.activity,
        childCreated: sdkFamily.created,
        childPromptCounts: sdkFamily.promptCounts,
        listingPrompts: sdkFamily.listingPrompts,
        childProblems: sdkFamily.childProblems,
      });
    }
  }
  return { occurrences, diagnostics };
}
