import { promises as fs } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { readFirstLine } from './locate.ts';
import { occurrenceId } from './occurrence.ts';
import { validStorageId } from './provider-identity.ts';
import { appendSdkFamilyOccurrences, createProviderSourceResolver } from './provider-sources.ts';
import type { ProviderResolverOptions } from './provider-sources.ts';
import type {
  InventoryDiagnostic, ListingCleanupHint, SdkFolderMetadata, SessionClient, SessionOccurrence,
} from './sources.ts';

export interface SdkFolderDiscoverySummary {
  foldersScanned: number;
  eventFolders: number;
  uncataloguedFolders: number;
  uncataloguedOneShotRuns: number;
  uncataloguedOneShotBytes: number;
  uncataloguedVisibleRuns: number;
  emptyFolders: number;
  malformedFolders: number;
  symlinkFolders: number;
}
export interface SdkNoEventFolder {
  sessionId: string;
  path: string;
  updatedTimestamp: number;
  bytes: number | null;
  files: number;
  skippedSymlinks: number;
  changed: boolean;
  diagnostics: InventoryDiagnostic[];
}
export interface SdkFolderDiscovery {
  occurrences: SessionOccurrence[];
  diagnostics: InventoryDiagnostic[];
  summary: SdkFolderDiscoverySummary;
  noEventFolders: SdkNoEventFolder[];
}

function missingPath (error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
function describeError (error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function record (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function scalar (raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'"))
    return value.slice(1, -1).replaceAll("''", "'");
  const comment = value.indexOf(' #');
  return (comment >= 0 ? value.slice(0, comment) : value).trim();
}
function yamlValues (raw: string): Map<string, string[]> {
  const values = new Map<string, string[]>();
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^([a-zA-Z_][a-zA-Z0-9_-]*)\s*:\s*(.*?)\s*$/u.exec(line);
    if (!match)
      continue;
    values.set(match[1], [...(values.get(match[1]) ?? []), scalar(match[2])]);
  }
  return values;
}
function one (values: Map<string, string[]>, key: string): string | null {
  const entries = values.get(key) ?? [];
  return entries.length === 1 && entries[0] ? entries[0] : null;
}
async function measureFolder (folder: string): Promise<{
  bytes: number; files: number; skippedSymlinks: number; changed: boolean; diagnostics: InventoryDiagnostic[];
}> {
  const diagnostics: InventoryDiagnostic[] = [];
  const stamps = new Map<string, { size: number; mtime: number; kind: 'file' | 'directory' }>();
  let bytes = 0;
  let files = 0;
  let skippedSymlinks = 0;
  const walk = async (current: string): Promise<void> => {
    const before = await fs.lstat(current);
    stamps.set(current, {
      size: before.size,
      mtime: before.mtimeMs,
      kind: before.isDirectory() ? 'directory' : 'file',
    });
    for (const entry of (await fs.readdir(current, { withFileTypes: true }))
      .sort((left, right) => left.name.localeCompare(right.name))) {
      const child = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        skippedSymlinks += 1;
        diagnostics.push({
          path: child, category: 'invalid-data', description: 'SDK folder symlink was not followed; recursive bytes are unknown.',
        });
      } else if (entry.isDirectory()) {
        await walk(child);
      } else if (entry.isFile()) {
        const stat = await fs.lstat(child);
        stamps.set(child, { size: stat.size, mtime: stat.mtimeMs, kind: 'file' });
        bytes += stat.size;
        files += 1;
      }
    }
  };
  await walk(folder);
  let changed = false;
  for (const [item, stamp] of stamps) {
    const after = await fs.lstat(item);
    if (after.isSymbolicLink() || after.size !== stamp.size || after.mtimeMs !== stamp.mtime
      || (stamp.kind === 'directory' ? !after.isDirectory() : !after.isFile())) {
      changed = true;
      break;
    }
  }
  if (changed) {
    diagnostics.push({
      path: folder, category: 'invalid-data',
      description: 'SDK folder changed during recursive measurement; bytes are unknown.',
    });
  }
  return { bytes, files, skippedSymlinks, changed, diagnostics };
}
async function safeMeasureFolder (folder: string) {
  try {
    return await measureFolder(folder);
  } catch (error) {
    return {
      bytes: 0,
      files: 0,
      skippedSymlinks: 0,
      changed: true,
      diagnostics: [{
        path: folder, category: 'unreadable' as const,
        description: `Cannot measure SDK folder: ${describeError(error)}`,
      }],
    };
  }
}
function normalizedClient (value: string | null): SessionClient | null {
  if (value === 'github/cli') return 'copilot-cli';
  if (value === 'vscode-agent-host' || value === 'vscode') return 'vscode';
  if (value === 'github/autopilot') return 'copilot-app';
  return null;
}
async function workspaceMetadata (file: string, folderId: string): Promise<{
  metadata: SdkFolderMetadata; identityValid: boolean; diagnostics: InventoryDiagnostic[];
}> {
  const diagnostics: InventoryDiagnostic[] = [];
  const empty: SdkFolderMetadata = {
    id: null, cwd: null, gitRoot: null, repository: null, hostType: null, repositoryHost: null,
    branch: null, headCommit: null, name: null, forkCount: null, createdAt: null, updatedAt: null,
    clientName: null, lastClientName: null,
  };
  let raw: string;
  try {
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink())
      return { metadata: empty, identityValid: false, diagnostics: [{
        path: file, category: 'invalid-data', description: 'workspace.yaml is a symbolic link; it was not followed.',
      }] };
    raw = new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(file));
  } catch (error) {
    if (missingPath(error)) return { metadata: empty, identityValid: true, diagnostics };
    return { metadata: empty, identityValid: false, diagnostics: [{
      path: file, category: 'unreadable', description: `Cannot read workspace metadata: ${describeError(error)}`,
    }] };
  }
  const values = yamlValues(raw);
  const ids = values.get('id') ?? [];
  let identityValid = ids.length <= 1 && (ids.length === 0 || ids[0] === folderId);
  if (ids.length > 1 || (ids.length === 1 && ids[0] !== folderId)) {
    identityValid = false;
    diagnostics.push({ path: file, category: 'invalid-data', description: ids.length > 1
      ? 'workspace.yaml has duplicate session identities.'
      : 'workspace.yaml identity does not match the SDK folder.' });
  }
  const forkText = one(values, 'fork_count');
  const forkCount = forkText !== null && /^\d+$/u.test(forkText) && Number.isSafeInteger(Number(forkText))
    ? Number(forkText) : null;
  if (forkText !== null && forkCount === null)
    diagnostics.push({ path: file, category: 'invalid-data', description: 'workspace.yaml fork_count is not a safe nonnegative integer.' });
  const metadata: SdkFolderMetadata = {
    id: one(values, 'id'), cwd: one(values, 'cwd'), name: one(values, 'name'), forkCount,
    gitRoot: one(values, 'git_root'), repository: one(values, 'repository'),
    hostType: one(values, 'host_type'), repositoryHost: one(values, 'repository_host')
      ?? one(values, 'repositoryHost'),
    branch: one(values, 'branch'), headCommit: one(values, 'head_commit') ?? one(values, 'headCommit'),
    createdAt: one(values, 'created_at'), updatedAt: one(values, 'updated_at'),
    clientName: one(values, 'client_name'), lastClientName: one(values, 'last_client_name'),
  };
  if (metadata.clientName && metadata.lastClientName && metadata.clientName !== metadata.lastClientName)
    diagnostics.push({
      path: file, category: 'ambiguous',
      description: 'workspace.yaml records different created-client and last-client markers. Both are retained as evidence, not as a catalog-owner claim.',
    });
  return { metadata, identityValid, diagnostics };
}
function isOneShot (promptCount: number | null | undefined): boolean {
  return promptCount !== null && promptCount !== undefined && promptCount >= 0 && promptCount <= 2;
}
function hasRecordedVscodeClient (metadata: SdkFolderMetadata | undefined): boolean {
  return [metadata?.clientName, metadata?.lastClientName].some((value) => value?.trim().toLowerCase().startsWith('vscode') === true);
}
function isUncataloguedOneShot (row: SessionOccurrence): boolean {
  return row.route === 'sdk-folder-scan' && isOneShot(row.promptCount) && !hasRecordedVscodeClient(row.sdkFolder);
}
function possibleOrphanedChatHint (metadata: SdkFolderMetadata): ListingCleanupHint {
  const evidence = ['No supported catalog lists this SDK folder.'];
  if (metadata.clientName) evidence.push(`workspace.yaml:client_name=${metadata.clientName}`);
  if (metadata.lastClientName) evidence.push(`workspace.yaml:last_client_name=${metadata.lastClientName}`);
  return {
    code: 'possible-orphaned-chat',
    text: 'No supported catalog lists this chat; it may be an old or orphaned VS Code chat. Inference, not proof.',
    evidence, confidence: 'inferred',
  };
}
function oneShotHint (row: SessionOccurrence): ListingCleanupHint {
  const evidence = [`${row.promptCount} recorded user prompt${row.promptCount === 1 ? '' : 's'}.`];
  if (row.createdTimestamp != null && row.activityTimestamp != null && row.activityTimestamp >= row.createdTimestamp)
    evidence.push(`Recorded duration ${Math.max(0, Math.round((row.activityTimestamp - row.createdTimestamp) / 1000))} seconds.`);
  if (row.sdkFolder?.clientName === null)
    evidence.push('workspace.yaml has no client_name marker.');
  if ((row.sdkFolder?.name?.length ?? 0) >= 120)
    evidence.push(`workspace.yaml name has ${row.sdkFolder!.name!.length} characters and looks instruction-like; the text is not used as identity evidence.`);
  return {
    code: 'one-shot-run',
    text: 'Likely an automated one-shot run; this is an inference, not proof.',
    evidence, confidence: 'inferred',
  };
}
async function workspaceMissingHint (metadata: SdkFolderMetadata): Promise<ListingCleanupHint | null> {
  if (!metadata.cwd || !path.isAbsolute(metadata.cwd))
    return null;
  try {
    await fs.lstat(metadata.cwd);
    return null;
  } catch (error) {
    if (!missingPath(error)) return null;
    return {
      code: 'workspace-missing', text: 'The recorded workspace path does not exist.',
      evidence: [`workspace.yaml:cwd no longer resolves: ${metadata.cwd}`], confidence: 'recorded',
    };
  }
}
function forkHint (metadata: SdkFolderMetadata): ListingCleanupHint | null {
  return metadata.forkCount !== null && metadata.forkCount > 0 ? {
    code: 'forked', text: 'The SDK workspace records one or more forks.',
    evidence: [`workspace.yaml:fork_count=${metadata.forkCount}`], confidence: 'recorded',
  } : null;
}

/** Adds exact cross-log duplicate evidence after all supported catalogs have been read. */
export function applyCleanupHints (occurrences: readonly SessionOccurrence[]): void {
  const hashPaths = new Map<string, Set<string>>();
  for (const row of occurrences) {
    if (row.backing.status !== 'verified' || !row.backing.source.sha256)
      continue;
    const paths = hashPaths.get(row.backing.source.sha256) ?? new Set<string>();
    paths.add(row.backing.source.path.toLowerCase());
    hashPaths.set(row.backing.source.sha256, paths);
  }
  for (const row of occurrences) {
    const hints = (row.cleanupHints ?? []).filter((hint) => hint.code !== 'one-shot-run'
      || isUncataloguedOneShot(row));
    if (isUncataloguedOneShot(row) && !hints.some((hint) => hint.code === 'one-shot-run'))
      hints.push(oneShotHint(row));
    if (row.route === 'sdk-folder-scan' && hasRecordedVscodeClient(row.sdkFolder)
      && !hints.some((hint) => hint.code === 'possible-orphaned-chat'))
      hints.push(possibleOrphanedChatHint(row.sdkFolder!));
    if (row.backing.status === 'verified' && row.backing.source.sha256
      && (hashPaths.get(row.backing.source.sha256)?.size ?? 0) > 1
      && !hints.some((hint) => hint.code === 'duplicate-content')) {
      hints.push({
        code: 'duplicate-content', text: 'A different source log has the same exact SHA-256.',
        evidence: [`sha256=${row.backing.source.sha256}; distinct source path count=${hashPaths.get(row.backing.source.sha256)!.size}`],
        confidence: 'recorded',
      });
    }
    row.cleanupHints = hints;
  }
}

/** Scans only immediate SDK state folders and refuses identity or symlink mismatches. */
export async function discoverUncataloguedSdkFolders (
  userDataRoot: string, existing: readonly SessionOccurrence[], options: ProviderResolverOptions = {},
): Promise<SdkFolderDiscovery> {
  const home = path.resolve(options.copilotHome ?? (process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot')));
  const scopeRoot = path.join(home, 'session-state');
  const diagnostics: InventoryDiagnostic[] = [];
  const occurrences: SessionOccurrence[] = [];
  const noEventFolders: SdkNoEventFolder[] = [];
  const summary: SdkFolderDiscoverySummary = {
    foldersScanned: 0, eventFolders: 0, uncataloguedFolders: 0, uncataloguedOneShotRuns: 0,
    uncataloguedOneShotBytes: 0, uncataloguedVisibleRuns: 0, emptyFolders: 0, malformedFolders: 0, symlinkFolders: 0,
  };
  let rootStat;
  try {
    rootStat = await fs.lstat(scopeRoot);
  } catch (error) {
    return { occurrences, diagnostics: missingPath(error) ? diagnostics : [{
      path: scopeRoot, category: 'unreadable', description: describeError(error), affectsCandidateDiscovery: true,
    }], summary, noEventFolders };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory())
    return { occurrences, diagnostics: [{
      path: scopeRoot, category: 'invalid-data', description: 'session-state is a symbolic link or not a directory; folder scanning refused it.',
      affectsCandidateDiscovery: true,
    }], summary, noEventFolders };
  const represented = new Set(existing.flatMap((row) => row.backing.status === 'verified'
    && row.backing.source.kind === 'sdk-events' && row.backing.source.scope.kind === 'main'
    ? [row.backing.source.sessionId] : []));
  let entries: Dirent[];
  try {
    entries = await fs.readdir(scopeRoot, { withFileTypes: true });
  } catch (error) {
    diagnostics.push({ path: scopeRoot, category: 'unreadable', description: describeError(error), affectsCandidateDiscovery: true });
    return { occurrences, diagnostics, summary, noEventFolders };
  }
  const resolver = createProviderSourceResolver(options);
  for (const entry of entries.filter((item) => item.isDirectory() || item.isSymbolicLink()).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(entry.name))
      continue;
    summary.foldersScanned += 1;
    const directory = path.join(scopeRoot, entry.name);
    if (entry.isSymbolicLink()) {
      summary.symlinkFolders += 1;
      diagnostics.push({ path: directory, category: 'invalid-data', description: 'SDK state child is a symbolic link; it was not followed.' });
      continue;
    }
    const eventFile = path.join(directory, 'events.jsonl');
    let eventStat;
    try {
      eventStat = await fs.lstat(eventFile);
      if (eventStat.isSymbolicLink())
        throw new Error('events.jsonl is a symbolic link; it was not followed.');
      if (!eventStat.isFile())
        throw new Error('events.jsonl is not a regular file.');
    } catch (error) {
      if (missingPath(error)) {
        summary.emptyFolders += 1;
        const folderStat = await fs.lstat(directory);
        const measured = await safeMeasureFolder(directory);
        diagnostics.push(...measured.diagnostics);
        noEventFolders.push({
          sessionId: entry.name,
          path: directory,
          updatedTimestamp: folderStat.mtimeMs,
          bytes: measured.skippedSymlinks || measured.changed ? null : measured.bytes,
          files: measured.files,
          skippedSymlinks: measured.skippedSymlinks,
          changed: measured.changed,
          diagnostics: measured.diagnostics,
        });
        continue;
      }
      summary.malformedFolders += 1;
      diagnostics.push({ path: eventFile, category: 'invalid-data', description: describeError(error), hidesSessionId: entry.name });
      continue;
    }
    summary.eventFolders += 1;
    if (!validStorageId(entry.name)) {
      summary.malformedFolders += 1;
      diagnostics.push({ path: directory, category: 'invalid-data', description: 'SDK state child has an unsupported folder identity.' });
      continue;
    }
    if (represented.has(entry.name))
      continue;
    const workspace = await workspaceMetadata(path.join(directory, 'workspace.yaml'), entry.name);
    diagnostics.push(...workspace.diagnostics);
    if (!workspace.identityValid) {
      summary.malformedFolders += 1;
      continue;
    }
    let producer: string | null = null;
    let sha256 = '';
    let createdTimestamp: number | null = null;
    let activityTimestamp: number | null = null;
    let promptCount: number | null = null;
    let firstPrompt: string | null = null;
    let lastPrompt: string | null = null;
    let confirmedEmpty = false;
    let scanned: Awaited<ReturnType<typeof resolver.readFolder>> | null = null;
    try {
      if (options.identityOnly) {
        const raw: unknown = JSON.parse(await readFirstLine(eventFile));
        if (!record(raw) || raw.type !== 'session.start' || !record(raw.data)
          || raw.data.sessionId !== entry.name || raw.data.version !== 1 || raw.agentId !== undefined)
          throw new Error('SDK session.start identity/version does not match the folder.');
        producer = typeof raw.data.producer === 'string' ? raw.data.producer : null;
      } else {
        scanned = await resolver.readFolderCompact(entry.name);
        if (!workspace.metadata.name && !scanned.listingPrompts.has(''))
          scanned = await resolver.readFolder(entry.name);
        sha256 = scanned.sha256;
        producer = scanned.producer;
        createdTimestamp = scanned.created.get('') ?? null;
        activityTimestamp = scanned.activity.get('') ?? null;
        promptCount = scanned.promptCounts.get('') ?? null;
        firstPrompt = scanned.listingPrompts.get('')?.first ?? null;
        lastPrompt = scanned.listingPrompts.get('')?.last ?? null;
        confirmedEmpty = scanned.confirmedEmpty.get('') ?? false;
      }
    } catch (error) {
      summary.malformedFolders += 1;
      diagnostics.push({
        path: eventFile, category: 'invalid-data', description: describeError(error), affectsCandidateDiscovery: true,
        hidesSessionId: entry.name,
      });
      continue;
    }
    const provenance = {
      userDataRoot, workspaceStoragePath: directory,
      ...(workspace.metadata.cwd && path.isAbsolute(workspace.metadata.cwd)
        ? { workspaceIdentity: { kind: 'folder' as const, uri: pathToFileURL(workspace.metadata.cwd).href } } : {}),
    };
    const hints: ListingCleanupHint[] = [];
    const missing = await workspaceMissingHint(workspace.metadata);
    const forked = forkHint(workspace.metadata);
    missing && hints.push(missing);
    forked && hints.push(forked);
    const row: SessionOccurrence = {
      occurrenceId: occurrenceId(provenance, `sdk-folder:${entry.name}`), provider: 'unknown', sessionId: entry.name,
      title: workspace.metadata.name ?? firstPrompt?.trim() ?? 'Uncatalogued SDK folder',
      titleSource: workspace.metadata.name ? 'catalog' : firstPrompt ? 'events' : 'fallback',
      activityTimestamp, activitySource: activityTimestamp === null ? 'filesystem' : 'events',
      createdTimestamp, promptCount,
      listingPrompts: { first: firstPrompt ? { value: firstPrompt, source: `${eventFile}:events.user.message`, confidence: 'recorded' } : null,
        last: lastPrompt ? { value: lastPrompt, source: `${eventFile}:events.user.message`, confidence: 'recorded' } : null },
      provenance, backing: { status: 'verified', source: {
        kind: 'sdk-events', provider: 'direct-path', sessionId: entry.name, path: eventFile, schemaVersion: 1,
        producer, scope: { kind: 'main' }, chatIdentity: `sdk-folder:/${entry.name}`, provenance,
        identityEvidence: [
          `${eventFile}:session.start ID and version match the folder`,
          ...(workspace.metadata.id ? [`${path.join(directory, 'workspace.yaml')}:id matches the folder`] : []),
        ], identityWarnings: [], scopeWarnings: [], sha256, validation: options.identityOnly ? 'identity-only' : 'full',
      } },
      visibility: { status: 'included' },
      route: 'sdk-folder-scan', diagnostics: workspace.diagnostics, storage: 'sdk-events', client: null,
      itemKind: 'chat', execution: 'unknown', itemId: entry.name, sdkSessionId: entry.name,
      selector: `sdk-folder:/${entry.name}`,
      createdByClient: normalizedClient(workspace.metadata.clientName),
      lastUsedByClient: normalizedClient(workspace.metadata.lastClientName),
      cleanupHints: hints, sdkEventLogBytes: eventStat.size, sdkFolder: workspace.metadata,
    };
    const measured = await safeMeasureFolder(directory);
    diagnostics.push(...measured.diagnostics);
    row.diagnostics.push(...measured.diagnostics);
    row.sdkFolderBytes = measured.skippedSymlinks || measured.changed ? null : measured.bytes;
    row.sdkFolderFileCount = measured.files;
    if (isUncataloguedOneShot(row))
      row.visibility = { status: 'hidden', reason: 'uncatalogued-one-shot' };
    else if (confirmedEmpty && !hasRecordedVscodeClient(workspace.metadata))
      row.visibility = { status: 'hidden', reason: 'confirmed-empty' };
    occurrences.push(row);
    if (scanned && row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events') {
      const source = row.backing.source;
      source.scopeWarnings.push(...scanned.childProblems.map((problem) =>
        `${problem.reason} Affected child remains unresolved; main scope is independently verified.`));
      row.diagnostics.push(...source.scopeWarnings.map((description) => ({
        path: source.path, category: 'ambiguous' as const, description,
      })));
      appendSdkFamilyOccurrences(occurrences, row, {
        source,
        children: scanned.scopes.map((scope) => ({ ...source, scope })),
        childParents: scanned.childParents,
        childActivity: scanned.activity,
        childCreated: scanned.created,
        childPromptCounts: scanned.promptCounts,
        listingPrompts: scanned.listingPrompts,
        childProblems: scanned.childProblems,
      });
    }
    summary.uncataloguedFolders += 1;
    if (isUncataloguedOneShot(row)) {
      summary.uncataloguedOneShotRuns += 1;
      summary.uncataloguedOneShotBytes += eventStat.size;
    } else {
      summary.uncataloguedVisibleRuns += 1;
    }
  }
  applyCleanupHints(occurrences);
  return { occurrences, diagnostics, summary, noEventFolders };
}
