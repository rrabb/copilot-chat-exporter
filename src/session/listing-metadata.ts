import type { ConversationGroup } from './listing-model.ts';
import path from 'node:path';
import type { ListingCleanupHint } from './sources.ts';
import type { ListingEvidence } from './listing-evidence-types.ts';
import { previewListingPrompt, sdkListingPromptOverview } from './listing-preview.ts';
import { redactText } from '../redaction.ts';
import { classifyListingFolder, type ListingFolderStatus } from './listing-location.ts';
import { classifyListingLocation } from './listing-location.ts';
import type { SessionListLocation } from './sources.ts';

export type ListingConfidence = 'recorded' | 'inferred' | 'unknown';
export interface ListingMetadataField<T> {
  value: T | null;
  source: string | null;
  confidence: ListingConfidence;
}
export interface ListingMetadata {
  title: ListingMetadataField<string>;
  firstPrompt: ListingMetadataField<string>;
  lastPrompt: ListingMetadataField<string>;
  workspace: ListingMetadataField<string>;
  repository: ListingMetadataField<string>;
  hostType: ListingMetadataField<string>;
  repositoryHost: ListingMetadataField<string>;
  branch: ListingMetadataField<string>;
  gitRoot: ListingMetadataField<string>;
  headCommit: ListingMetadataField<string>;
  folderStatus: ListingMetadataField<ListingFolderStatus>;
  location: ListingMetadataField<SessionListLocation>;
  mainFolderHint: ListingMetadataField<string>;
  seenInWorkspaces: ListingMetadataField<number>;
  models: ListingMetadataField<string[]>;
  created: ListingMetadataField<number>;
  updated: ListingMetadataField<number>;
  lastEvent: ListingMetadataField<number>;
  turns: ListingMetadataField<number>;
  eventLogBytes: ListingMetadataField<number>;
  sdkEventLogBytes: ListingMetadataField<number>;
  cleanupHints: ListingMetadataField<ListingCleanupHint[]>;
  recordedClient: ListingMetadataField<string>;
  recordedLastClient: ListingMetadataField<string>;
  stateLabel: ListingMetadataField<string>;
}
export type ListingMetadataMap = ReadonlyMap<string, ListingMetadata>;

const unknown = <T>(): ListingMetadataField<T> => ({ value: null, source: null, confidence: 'unknown' });
const recorded = <T>(value: T, source: string): ListingMetadataField<T> => ({ value, source, confidence: 'recorded' });
const inferred = <T>(value: T, source: string): ListingMetadataField<T> => ({ value, source, confidence: 'inferred' });
const representativeData = (group: ConversationGroup, evidence: ReadonlyMap<string, ListingEvidence>) =>
  group.occurrences.map((row) => evidence.get(row.occurrenceId)).find((data) => data?.state === 'read')
  ?? evidence.get(group.representative.occurrenceId);

/** One normalized, evidence-carrying metadata record per grouped conversation. */
export function listingMetadata (
  group: ConversationGroup, evidence: ReadonlyMap<string, ListingEvidence>,
): ListingMetadata {
  const row = group.representative;
  const data = representativeData(group, evidence);
  const turns = data?.state === 'read' ? data.turns : [];
  const prompt = (turn: { prompt: string } | undefined) => turn?.prompt
    ? previewListingPrompt(row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
      && row.backing.source.scope.kind === 'main' ? sdkListingPromptOverview(turn.prompt) : turn.prompt).text : null;
  const quick = group.occurrences.map((item) => item.listingPrompts).find((item) => item?.first || item?.last);
  const quickPrompt = (value: string) => previewListingPrompt(row.backing.status === 'verified'
    && row.backing.source.kind === 'sdk-events' && row.backing.source.scope.kind === 'main'
    ? sdkListingPromptOverview(value) : value).text;
  const first = prompt(turns[0]) ?? (quick?.first ? redactText(quickPrompt(quick.first.value)).text : null);
  const last = prompt(turns.at(-1)) ?? (quick?.last ? redactText(quickPrompt(quick.last.value)).text : null);
  const title = row.title.trim();
  const sourcePath = row.backing.status === 'verified' ? row.backing.source.path : null;
  const pathSource = sourcePath ? `${row.route ?? 'inventory'}:${sourcePath}` : row.route ?? 'inventory';
  const context = data?.context ?? [];
  const app = group.occurrences.find((item) => item.appCatalog)?.appCatalog;
  const cloud = group.occurrences.find((item) => item.cloud)?.cloud;
  const sdkFolder = group.occurrences.find((item) => item.sdkFolder)?.sdkFolder;
  const sdkWorkspace = context.find((item) => item.field === 'cwd' || item.field === 'workingDirectory')?.value
    ?? sdkFolder?.cwd;
  const sdkBacking = row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events';
  const workspaceValue = app?.workspaces.find((item) => item.path)?.path
    ?? (sdkBacking ? sdkWorkspace : null)
    ?? row.provenance.workspaceIdentity?.uri
    ?? (!sdkBacking ? sdkWorkspace : null)
    ?? context.find((item) => item.field === 'git_root')?.value;
  const repositoryValue = context.find((item) => item.field === 'repository')?.value
    ?? sdkFolder?.repository
    ?? cloud?.repository
    ?? app?.repository
    ?? app?.workspaces.find((item) => item.projectName)?.projectName;
  const branchValue = app?.workspaces.find((item) => item.branch)?.branch
    ?? context.find((item) => item.field === 'branch')?.value
    ?? sdkFolder?.branch;
  const hostTypeValue = context.find((item) => item.field === 'host_type')?.value ?? sdkFolder?.hostType;
  const repositoryHostValue = context.find((item) => item.field === 'repository_host')?.value
    ?? sdkFolder?.repositoryHost;
  const gitRootValue = context.find((item) => item.field === 'git_root')?.value ?? sdkFolder?.gitRoot;
  const headCommitValue = context.find((item) => item.field === 'head_commit')?.value ?? sdkFolder?.headCommit;
  const folderStatusValue = classifyListingFolder(workspaceValue ?? null, gitRootValue ?? null, branchValue ?? null);
  const workspaceUri = row.provenance.workspaceIdentity?.uri ?? null;
  const locationValue = classifyListingLocation(
    row.execution ?? null, workspaceValue ?? null, repositoryValue ?? null, gitRootValue ?? null,
    workspaceValue ? folderStatusValue : null, workspaceUri, cloud?.providerType ?? null,
  );
  const dates = data?.dates ?? [];
  const creation = dates.find((item) => /(?:creationDate|created_at)$/u.test(item.source));
  const scopedDates = row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
    ? dates.filter((item) => /^events\.line:\d+\.timestamp$/u.test(item.source)) : [];
  const updatedDate = scopedDates.at(-1);
  const created = creation?.timestamp ?? group.createdTimestamp;
  const updated = scopedDates.length ? Math.max(...scopedDates.map((item) => item.timestamp)) : group.activityTimestamp;
  const hints = [...new Map(group.occurrences.flatMap((item) => item.cleanupHints ?? [])
    .map((hint) => [`${hint.code}:${hint.evidence.join('|')}`, {
      ...hint, text: redactText(hint.text).text, evidence: hint.evidence.map((value) => redactText(value).text),
    }] as const)).values()];
  const scanFolder = group.occurrences.find((item) => item.route === 'sdk-folder-scan');
  const workspaceCount = cloud?.seenInWorkspaces ?? new Set(group.occurrences
      .filter((item) => path.basename(path.dirname(item.provenance.workspaceStoragePath)).toLowerCase() === 'workspacestorage')
      .map((item) => item.provenance.workspaceStoragePath.toLowerCase())).size;
  return {
    title: !title ? unknown() : row.titleSource === 'fallback' ? inferred(title, pathSource) : recorded(title, `listing.${row.titleSource}`),
    firstPrompt: first ? recorded(first, quick?.first?.source ?? pathSource) : unknown(),
    lastPrompt: last ? recorded(last, quick?.last?.source ?? pathSource) : unknown(),
    workspace: workspaceValue ? recorded(workspaceValue, app ? 'copilot-app:data.db:workspace' : context.length ? 'listing.context' : 'vscode:workspaceStorage') : unknown(),
    repository: repositoryValue ? recorded(repositoryValue, context.some((item) => item.field === 'repository')
      ? 'listing.context:repository' : cloud ? `listing:${cloud.providerType}:repository`
        : app ? 'copilot-app:data.db:project' : 'sdk-folder:workspace.yaml:repository') : unknown(),
    hostType: hostTypeValue ? recorded(hostTypeValue, 'listing.context:host_type') : unknown(),
    repositoryHost: repositoryHostValue ? recorded(repositoryHostValue, 'listing.context:repository_host') : unknown(),
    branch: branchValue ? recorded(branchValue, app ? 'copilot-app:data.db:branch' : 'listing.context:branch') : unknown(),
    gitRoot: gitRootValue ? recorded(gitRootValue, 'listing.context:git_root') : unknown(),
    headCommit: headCommitValue ? recorded(headCommitValue, 'listing.context:head_commit') : unknown(),
    folderStatus: workspaceValue ? recorded(folderStatusValue, 'filesystem:recorded workspace path') : unknown(),
    location: recorded(locationValue, cloud ? `listing:${cloud.providerType}:location` : 'listing:workspace metadata'),
    mainFolderHint: unknown(),
    seenInWorkspaces: workspaceCount > 0 ? recorded(workspaceCount, cloud ? 'vscode:cloud cache workspace count' : 'listing:workspace references') : unknown(),
    models: data?.models.length ? recorded([...data.models], pathSource)
      : cloud?.model ? recorded([cloud.model], `listing:${cloud.providerType}:model`)
        : app?.model ? recorded([app.model], 'copilot-app:data.db:model') : unknown(),
    created: created == null ? unknown() : recorded(created, creation?.source ?? `listing.${row.activitySource}.created`),
    updated: updated == null ? unknown() : recorded(updated, updatedDate?.source ?? `listing.${row.activitySource}`),
    lastEvent: scopedDates.length ? recorded(scopedDates.at(-1)!.timestamp, scopedDates.at(-1)!.source) : unknown(),
    turns: data?.state === 'read' && !data.flags.includes('incomplete-prompt-evidence')
      ? recorded(turns.length, pathSource) : group.promptCount == null ? unknown() : inferred(group.promptCount, 'inventory.promptCount'),
    eventLogBytes: data?.bytes == null ? unknown() : recorded(data.bytes, pathSource),
    sdkEventLogBytes: scanFolder?.sdkEventLogBytes == null ? unknown() : recorded(scanFolder.sdkEventLogBytes, `${scanFolder.route}:${scanFolder.backing.status === 'verified' ? scanFolder.backing.source.path : 'events.jsonl'}`),
    cleanupHints: recorded(hints, 'listing.cleanup-hints'),
    recordedClient: scanFolder?.sdkFolder?.clientName ? recorded(scanFolder.sdkFolder.clientName, 'sdk-folder-scan:workspace.yaml:client_name') : unknown(),
    recordedLastClient: scanFolder?.sdkFolder?.lastClientName ? recorded(scanFolder.sdkFolder.lastClientName, 'sdk-folder-scan:workspace.yaml:last_client_name') : unknown(),
    stateLabel: scanFolder ? recorded('uncatalogued SDK folder', 'sdk-folder-scan') : unknown(),
  };
}

export function listingMetadataMap (
  groups: readonly ConversationGroup[], evidence: ReadonlyMap<string, ListingEvidence>,
): ListingMetadataMap {
  const result = new Map(groups.map((group) => [group.key, listingMetadata(group, evidence)]));
  const knownFolders = new Map<string, string[]>();
  for (const metadata of result.values()) {
    const repository = metadata.repository.value?.toLowerCase();
    const workspace = metadata.workspace.value;
    if (!repository || !workspace || metadata.folderStatus.value !== 'exists')
      continue;
    knownFolders.set(repository, [...(knownFolders.get(repository) ?? []), workspace]);
  }
  for (const metadata of result.values()) {
    const repository = metadata.repository.value?.toLowerCase();
    if (!repository || (metadata.folderStatus.value !== 'gone' && metadata.folderStatus.value !== 'gone-worktree'))
      continue;
    const candidates = [...new Set(knownFolders.get(repository) ?? [])]
      .sort((left, right) => left.length - right.length || left.localeCompare(right));
    if (candidates[0])
      metadata.mainFolderHint = inferred(candidates[0], 'listing:existing workspace path for the same repository');
  }
  return result;
}
