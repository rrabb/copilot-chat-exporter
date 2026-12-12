import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { redactText } from '../redaction.ts';
import { parseListingChatSession, messageText } from './journal.ts';
import { readChatIndex } from './inventory.ts';
import { childScopes, eventsInScope, isRecord, readSdkEvents } from './sdk-events.ts';
import { attachSdkListingUsage, readLogUsage } from './listing-sdk-usage.ts';
import type { LogUsage } from './listing-sdk-usage.ts';
import type { SdkEvent } from './sdk-events.ts';
import type { SessionOccurrence, SdkEventSource } from './sources.ts';
import type { ListingEvidence, ListingTurnEvidence, ListingArtifactLocation } from './listing-evidence-types.ts';
import { localListingChanges, listingToolChanges, incompleteLocalListingEdits, listingRecordedItems } from './listing-edits.ts';
import { collectListingStorage, readListingDirectory, type ListingDirectoryCache } from './listing-storage.ts';
import { createListingFileCache, ListingFileChangedError, readListingFile, type ListingFileCache } from './listing-file-cache.ts';
import type { ListingMetadataCache } from './listing-metadata-cache.ts';
import { isCachedLocalSummary, isCachedSdkSummary } from './listing-cache-records.ts';
import { readFirstLine } from './locate.ts';

function describe (error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function missing (error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
function text (value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
export function listingResponsePreview (value: string | null): string | null {
  if (!value)
    return null;
  const sourceLines = value.trim().split(/\r?\n/u);
  const kept: string[] = [];
  let count = 0;
  let clipped = false;
  for (const [index, line] of sourceLines.entries()) {
    const words = line.trim().split(/\s+/u).filter(Boolean);
    const remaining = 100 - count;
    if (words.length > remaining) {
      kept.push(words.slice(0, remaining).join(' '));
      count = 100;
      clipped = true;
      break;
    }
    kept.push(line.trimEnd());
    count += words.length;
    if (count === 100 && index < sourceLines.length - 1) {
      clipped = true;
      break;
    }
  }
  const preview = kept.join('\n').trim();
  return preview ? `${preview}${clipped ? ' …' : ''}` : null;
}
export function listingTimestamp (value: unknown): number | null {
  const number = typeof value === 'number' ? value
    : typeof value === 'string' && /^\d{10,13}$/u.test(value) ? Number(value) : null;
  const timestamp = number === null ? typeof value === 'string' ? Date.parse(value) : NaN
    : number > 0 && number < 100_000_000_000 ? number * 1000 : number;
  return Number.isFinite(timestamp) && Number.isFinite(new Date(timestamp).getTime()) ? timestamp : null;
}
export function isAutoListingModel (model: string | null): boolean {
  return model !== null && /(?:^|\/)auto$/iu.test(model);
}
function uniqueModels (models: readonly string[]): string[] {
  return [...new Set(models.filter((model) => !isAutoListingModel(model)))];
}
function emptyEvidence (): ListingEvidence {
  return {
    state: 'unavailable', titles: [], dates: [], turns: [], models: [], files: [],
    bytes: null, byteScope: 'unknown', editTurns: null, errors: null, canceled: null,
    responsePresent: null, injectedPrompts: null, artifacts: [], artifactLocations: [], auditedBytes: null, artifactState: 'not-applicable',
    history: { state: 'not-applicable', turns: null, path: null }, context: [], fork: null,
    flags: [], diagnostics: [],
  };
}
function fields (evidence: ListingEvidence, record: unknown, source: string) {
  if (!isRecord(record))
    return;
  for (const [key, value] of Object.entries(record)) {
    if (/title/iu.test(key) && text(value))
      evidence.titles.push({ source: `${source}.${key}`, value: String(value) });
    if (/(?:Date|Timestamp)$/iu.test(key) || /^(?:createdAt|updatedAt|created_at|updated_at|timestamp|startTime|endTime)$/u.test(key)) {
      const timestamp = listingTimestamp(value);
      timestamp !== null && evidence.dates.push({ source: `${source}.${key}`, timestamp, recordedValue: String(value) });
    }
    key === 'timing' && fields(evidence, value, `${source}.timing`);
  }
}

function contextValue (context: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = text(context[key]);
    if (value)
      return value;
  }
  return null;
}

function addContext (evidence: ListingEvidence, field: string, value: string | null, source: string): void {
  if (value && !evidence.context.some((item) => item.field === field))
    evidence.context.push({ field, value, source });
}

function sdkStartContext (evidence: ListingEvidence, record: unknown, source: string): void {
  if (!isRecord(record) || record.type !== 'session.start' || !isRecord(record.data) || !isRecord(record.data.context))
    return;
  const context = record.data.context;
  addContext(evidence, 'cwd', contextValue(context, 'cwd', 'workingDirectory'), `${source}:session.start.context`);
  addContext(evidence, 'git_root', contextValue(context, 'gitRoot', 'git_root'), `${source}:session.start.context`);
  addContext(evidence, 'repository', contextValue(context, 'repository'), `${source}:session.start.context`);
  addContext(evidence, 'host_type', contextValue(context, 'hostType', 'host_type'), `${source}:session.start.context`);
  addContext(evidence, 'repository_host', contextValue(context, 'repositoryHost', 'repository_host'),
    `${source}:session.start.context`);
  addContext(evidence, 'branch', contextValue(context, 'branch'), `${source}:session.start.context`);
  addContext(evidence, 'head_commit', contextValue(context, 'headCommit', 'head_commit'),
    `${source}:session.start.context`);
}

async function sdkStartContextFromFile (evidence: ListingEvidence, source: SdkEventSource): Promise<void> {
  try {
    sdkStartContext(evidence, JSON.parse(await readFirstLine(source.path)), source.path);
  } catch {
    // The verified inventory and enrichment stages report source errors. Context fallback is optional.
  }
}
export function localListingTurn (request: Record<string, unknown>, id: string, prompt: string, includeFiles = true): ListingTurnEvidence {
  const result = isRecord(request.result) ? request.result : {};
  const metadata = isRecord(result.metadata) ? result.metadata : {};
  const rounds = listingRecordedItems(metadata.toolCallRounds) ?? [];
  const selected = text(request.modelId);
  const roundModels = rounds.flatMap((round) => isRecord(round) && text(round.modelId) ? [String(round.modelId)] : []);
  const resolved = text(metadata.resolvedModel);
  const recordedRoundModels = uniqueModels(roundModels);
  const models = recordedRoundModels.length ? recordedRoundModels : uniqueModels(resolved ? [resolved] : []);
  return {
    id, prompt, role: 'human', timestamp: listingTimestamp(request.timestamp),
    selectedModel: selected, models, auto: isAutoListingModel(selected),
    effort: text(metadata.reasoningEffort) ?? text(request.reasoningEffort),
    credits: typeof request.copilotCredits === 'number' && Number.isFinite(request.copilotCredits) && request.copilotCredits >= 0
      ? request.copilotCredits : null,
    promptTokens: typeof request.promptTokens === 'number' && Number.isSafeInteger(request.promptTokens) && request.promptTokens >= 0
      ? request.promptTokens : null,
    completionTokens: typeof request.completionTokens === 'number' && Number.isSafeInteger(request.completionTokens) && request.completionTokens >= 0
      ? request.completionTokens : null,
    responsePresent: Array.isArray(request.response) ? request.response.length > 0 : null,
    canceled: request.isCanceled === true || (isRecord(request.modelState) && request.modelState.value === 2),
    error: isRecord(result.errorDetails) || isRecord(request.responseErrorDetails),
    files: includeFiles ? localListingChanges(request) : [],
  };
}
function summarize (evidence: ListingEvidence) {
  evidence.models = uniqueModels([...evidence.models, ...evidence.turns.flatMap((turn) => turn.models)]);
  evidence.files = evidence.turns.flatMap((turn) => turn.files);
  evidence.editTurns = evidence.turns.filter((turn) => turn.files.length > 0).length;
  evidence.flags.includes('incomplete-edit-evidence') && (evidence.editTurns = null);
}
async function history (evidence: ListingEvidence, journal: string, id: string, requests: Set<string>) {
  const file = path.join(path.dirname(path.dirname(journal)), 'chatEditingSessions', id, 'state.json');
  evidence.history.path = file;
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    evidence.history.state = missing(error) ? 'missing' : 'unreadable';
    if (!missing(error))
      evidence.diagnostics.push({ path: file, description: `Editing history: ${describe(error)}` });
    return;
  }
  const operations = isRecord(raw) && isRecord(raw.timeline) ? listingRecordedItems(raw.timeline.operations) : null;
  if (!operations) {
    evidence.history.state = 'unreadable';
    evidence.diagnostics.push({ path: file, description: 'Editing history has no supported timeline.operations array; count is unknown.' });
    return;
  }
  const ids = new Set<string>();
  for (const item of operations) {
    if (isRecord(item) && typeof item.requestId === 'string' && requests.has(item.requestId))
      ids.add(item.requestId);
  }
  evidence.history = { state: ids.size ? 'recorded' : 'empty', turns: ids.size, path: file };
}
async function artifacts (evidence: ListingEvidence, workspace: string, id: string, journal: string, directories: ListingDirectoryCache) {
  const copilot = path.join(workspace, 'GitHub.copilot-chat');
  const locations: { kind: string; path: string; form: 'file' | 'directory' }[] = [
    { kind: 'journal', path: journal, form: 'file' },
    { kind: 'chatEditingSessions', path: path.join(workspace, 'chatEditingSessions', id), form: 'directory' },
    { kind: 'transcript', path: path.join(copilot, 'transcripts', `${id}.jsonl`), form: 'file' },
    { kind: 'debug-logs', path: path.join(copilot, 'debug-logs', id), form: 'directory' },
    { kind: 'chat-session-resources', path: path.join(copilot, 'chat-session-resources', id), form: 'directory' },
  ];
  for (const location of locations) {
    const inventory: ListingArtifactLocation = { ...location, state: 'missing', bytes: null, files: null };
    evidence.artifactLocations.push(inventory);
    let bytes = 0;
    let files = 0;
    let present = false;
    const walk = async (folder: string): Promise<void> => {
      const entries = [...(await readListingDirectory(directories, folder)).entries]
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const file = path.join(folder, entry.name);
        if (entry.isSymbolicLink())
          throw new Error(`Artifact link not followed: ${file}. Directory size is unknown.`);
        if (entry.isDirectory())
          await walk(file);
        else if (entry.isFile()) {
          const size = (await fs.stat(file)).size;
          bytes += size;
          files += 1;
          location.kind === 'chat-session-resources' && evidence.artifacts.push({ path: file, bytes: size });
        }
      }
    };
    try {
      const stat = await fs.lstat(location.path);
      present = true;
      if (stat.isSymbolicLink() || (location.form === 'file' ? !stat.isFile() : !stat.isDirectory()))
        throw new Error('Artifact location has an unsupported file kind or link.');
      if (location.form === 'directory')
        await walk(location.path);
      else {
        bytes = stat.size;
        files = 1;
      }
      inventory.state = 'present';
      inventory.bytes = bytes;
      inventory.files = files;
    } catch (error) {
      if (!missing(error) || present) {
        inventory.state = 'unreadable';
        evidence.diagnostics.push({ path: location.path, description: `Artifact inventory incomplete: ${describe(error)}` });
      }
    }
  }
  evidence.artifactState = evidence.artifactLocations.some((item) => item.state === 'unreadable') ? 'unreadable' : 'read';
  evidence.auditedBytes = evidence.artifactState === 'read'
    ? evidence.artifactLocations.reduce((sum, item) => sum + (item.bytes ?? 0), 0) : null;
}

export function sdkListingTurns (all: readonly SdkEvent[], source: SdkEventSource): ListingTurnEvidence[] {
  const scoped = eventsInScope(all, source.scope);
  const failedToolCallIds = new Set(scoped.flatMap((event) =>
    event.type === 'tool.execution_complete' && event.data.success === false
      && typeof event.data.toolCallId === 'string' ? [event.data.toolCallId] : []));
  const prompts = scoped.filter((event) => event.type === 'user.message'
    && typeof event.data.content === 'string' && event.data.content.trim()
    && (source.scope.kind === 'subagent' || event.data.source === undefined || event.data.source === ''
      || (typeof event.data.source === 'string' && event.data.source.toLowerCase() === 'user')));
  const result: ListingTurnEvidence[] = [];
  const seenCalls = new Set<string>();
  const filesFor = (records: readonly SdkEvent[]) => records.flatMap((event) => {
    if (event.type !== 'tool.execution_start' || typeof event.data.toolName !== 'string' || typeof event.data.toolCallId !== 'string')
      return [];
    const toolCallId = event.data.toolCallId;
    if (seenCalls.has(toolCallId))
      return [];
    seenCalls.add(toolCallId);
    if (failedToolCallIds.has(toolCallId))
      return [];
    return listingToolChanges(event.data.toolName, event.data.arguments, `events.line:${event.line}`);
  });
  let selected: string | null = null;
  let effort: string | null = null;
  const settings = new Map<SdkEvent, { selected: string | null; effort: string | null }>();
  for (const event of all) {
    if (event.agentId === undefined && !event.data.parentToolCallId) {
      if (event.type === 'session.start' || event.type === 'session.resume' || event.type === 'session.model_change') {
        selected = text(event.data.newModel) ?? text(event.data.selectedModel) ?? selected;
        effort = text(event.data.reasoningEffort) ?? effort;
      }
    }
    settings.set(event, { selected, effort });
  }
  for (let index = 0; index < prompts.length; index += 1) {
    const prompt = prompts[index];
    const records = scoped.slice(scoped.indexOf(prompt) + 1, index + 1 < prompts.length ? scoped.indexOf(prompts[index + 1]) : scoped.length);
    const state = settings.get(prompt);
    const models = uniqueModels(records.flatMap((event) =>
      event.type === 'assistant.message' && text(event.data.model) ? [String(event.data.model)] : []));
    const files = filesFor(records);
    const assistant = records.filter((event) => event.type === 'assistant.message');
    const assistantText = [...assistant].reverse().map((event) =>
      typeof event.data.content === 'string' ? event.data.content : '').find((value) => value.trim()) ?? null;
    result.push({
      id: prompt.id ?? `line:${prompt.line}`, prompt: String(prompt.data.content),
      responsePreview: listingResponsePreview(assistantText),
      role: source.scope.kind === 'subagent'
        ? typeof prompt.data.source === 'string' && prompt.data.source !== '' && prompt.data.source.toLowerCase() !== 'user'
          ? index === 0 ? 'delegated' : 'follow-up' : 'follow-up'
        : 'human',
      timestamp: listingTimestamp(prompt.timestamp), models, selectedModel: state?.selected ?? null,
      auto: isAutoListingModel(state?.selected ?? null), effort: state?.effort ?? null, files,
      responsePresent: assistant.some((event) => text(event.data.content) || text(event.data.reasoningText)) ? true
        : assistant.some((event) => typeof event.data.content !== 'string') ? null : false,
      error: records.some((event) => event.type === 'session.error'),
      canceled: records.some((event) => event.type === 'abort' || event.type === 'session.abort'),
    });
  }
  if (source.scope.kind === 'subagent' && !result.some((turn) => turn.role === 'delegated')) {
    const parentToolCallId = source.scope.parentToolCallId;
    const calls = all.filter((event) => event.type === 'tool.execution_start' && event.data.toolCallId === parentToolCallId);
    const args = calls.length === 1 && isRecord(calls[0].data.arguments) ? calls[0].data.arguments : {};
    const task = text(args.prompt) ?? text(args.task) ?? text(args.description);
    if (task && result[0]?.prompt.trim() === task.trim())
      result[0].role = 'delegated';
    else if (task) {
      const firstPrompt = prompts[0];
      const initial = scoped.slice(0, firstPrompt ? scoped.indexOf(firstPrompt) : scoped.length);
      const initialAssistant = [...initial].reverse().find((event) =>
        event.type === 'assistant.message' && typeof event.data.content === 'string'
        && event.data.content.trim()) as SdkEvent | undefined;
      const initialText = initialAssistant?.type === 'assistant.message'
        && typeof initialAssistant.data.content === 'string' ? initialAssistant.data.content : null;
      result.unshift({
        id: parentToolCallId, prompt: task, role: 'delegated', timestamp: listingTimestamp(calls[0].timestamp),
        responsePreview: listingResponsePreview(initialText),
        selectedModel: settings.get(calls[0])?.selected ?? null,
        models: uniqueModels(initial.flatMap((event) => event.type === 'assistant.message' && text(event.data.model) ? [String(event.data.model)] : [])),
        auto: isAutoListingModel(settings.get(calls[0])?.selected ?? null),
        effort: settings.get(calls[0])?.effort ?? null,
        responsePresent: initial.some((event) => event.type === 'assistant.message' && text(event.data.content)),
        files: filesFor(initial), canceled: initial.some((event) => event.type === 'abort' || event.type === 'session.abort'),
        error: initial.some((event) => event.type === 'session.error'),
      });
    }
  }
  return result;
}

function sdkListingCoreTurns (all: readonly SdkEvent[], source: SdkEventSource): ListingTurnEvidence[] {
  const child = source.scope.kind === 'subagent' ? source.scope : null;
  const scoped = eventsInScope(all, source.scope);
  const prompts = scoped.filter((event) => event.type === 'user.message'
    && typeof event.data.content === 'string' && event.data.content.trim()
    && (source.scope.kind === 'subagent' || event.data.source === undefined || event.data.source === ''
      || (typeof event.data.source === 'string' && event.data.source.toLowerCase() === 'user')));
  const turns: ListingTurnEvidence[] = prompts.map((prompt, index) => ({
    id: prompt.id ?? `line:${prompt.line}`, prompt: String(prompt.data.content),
    role: source.scope.kind === 'subagent' ? index === 0 ? 'delegated' : 'follow-up' : 'human',
    timestamp: listingTimestamp(prompt.timestamp), selectedModel: null, models: [], auto: false,
    effort: null, files: [], responsePresent: null, canceled: false, error: false,
  }));
  if (child) {
    const calls = all.filter((event) => event.type === 'tool.execution_start'
      && event.data.toolCallId === child.parentToolCallId);
    const args = calls.length === 1 && isRecord(calls[0].data.arguments) ? calls[0].data.arguments : {};
    const task = text(args.prompt) ?? text(args.task) ?? text(args.description);
    if (task && turns[0]?.prompt.trim() === task.trim())
      turns[0].role = 'delegated';
    else if (task)
      turns.unshift({
        id: child.parentToolCallId, prompt: task, role: 'delegated', timestamp: listingTimestamp(calls[0].timestamp),
        selectedModel: null, models: [], auto: false, effort: null, files: [], responsePresent: null,
        canceled: false, error: false,
      });
  }
  return turns;
}

async function sdkMetadata (evidence: ListingEvidence, source: SdkEventSource) {
  const folder = path.dirname(source.path);
  const metadataFile = path.join(folder, 'vscode.metadata.json');
  try {
    const value: unknown = JSON.parse(await fs.readFile(metadataFile, 'utf8'));
    if (!isRecord(value))
      throw new Error('Expected metadata object.');
    fields(evidence, value, 'sdk.vscode.metadata');
    if (source.scope.kind === 'main' && value.kind === 'forked' && typeof value.parentSessionId === 'string'
      && /^[a-zA-Z0-9_-]+$/u.test(value.parentSessionId))
      evidence.fork = { parentSessionId: value.parentSessionId, source: `${metadataFile}: kind=forked; parentSessionId` };
  } catch (error) {
    !missing(error) && evidence.diagnostics.push({ path: metadataFile, description: describe(error) });
  }
  const workspace = path.join(folder, 'workspace.yaml');
  try {
    const raw = await fs.readFile(workspace, 'utf8');
    const scalars = new Map<string, string>();
    for (const line of raw.split(/\r?\n/u)) {
      const match = /^([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*?)\s*$/u.exec(line);
      if (!match)
        continue;
      if (scalars.has(match[1]))
        throw new Error(`Duplicate workspace.yaml field: ${match[1]}.`);
      let value = match[2];
      if (value.startsWith('"'))
        value = JSON.parse(value);
      else if (value.startsWith("'") && value.endsWith("'"))
        value = value.slice(1, -1).replaceAll("''", "'");
      else {
        if (/^[|>\[\]{}&*!]/u.test(value))
          throw new Error(`Unsupported workspace YAML scalar for ${match[1]}.`);
        value = value.replace(/\s+#.*$/u, '');
      }
      if (typeof value !== 'string')
        throw new Error('Unsupported workspace scalar.');
      scalars.set(match[1], value);
    }
    if (scalars.has('id') && scalars.get('id') !== source.sessionId)
      throw new Error('Workspace YAML identity changed or differs from verified backing.');
    const name = scalars.get('name');
    name && evidence.titles.push({ source: 'sdk.workspace.name', value: name });
    for (const field of ['created_at', 'updated_at']) {
      const value = scalars.get(field);
      const timestamp = listingTimestamp(value);
      value && timestamp !== null && evidence.dates.push({ source: `sdk.workspace.${field}`, timestamp, recordedValue: value });
    }
    for (const [field, aliases] of [
      ['cwd', ['cwd']], ['git_root', ['git_root', 'gitRoot']],
      ['repository', ['repository']], ['host_type', ['host_type', 'hostType']],
      ['repository_host', ['repository_host', 'repositoryHost']], ['branch', ['branch']],
      ['head_commit', ['head_commit', 'headCommit']],
    ] as const) {
      const value = aliases.map((alias) => scalars.get(alias)).find(Boolean);
      value && evidence.context.push({ field, value, source: workspace });
    }
  } catch (error) {
    !missing(error) && evidence.diagnostics.push({ path: workspace, description: describe(error) });
  }
}

async function cachedCoreEvidence (evidence: ListingEvidence, occurrence: SessionOccurrence,
  cache: ListingMetadataCache, stat: (timestamp: number, source: string) => void): Promise<boolean> {
  const source = occurrence.backing.status === 'verified' ? occurrence.backing.source : null;
  if (!source)
    return false;
  const lookup = await cache.lookup(source.path, source.kind === 'local-journal' ? 101 : 103);
  if (lookup.mode !== 'hit')
    return false;
  const first = occurrence.listingPrompts?.first?.value ?? '';
  const last = occurrence.listingPrompts?.last?.value ?? '';
  const placeholderTurns = (count: number) => Array.from({ length: count }, (_, index) => ({
    id: `cached:${index + 1}`, prompt: count === 1 ? first : index === 0 ? first : index === count - 1 ? last : '',
    role: 'human' as const, timestamp: null, selectedModel: null, models: [] as string[], auto: false,
    effort: null, responsePresent: null, canceled: false, error: false, files: [],
  }));
  if (source.kind === 'local-journal' && isCachedLocalSummary(lookup.data)) {
    const summary = lookup.data;
    if (summary.sha256 !== source.sha256)
      return false;
    evidence.state = 'read';
    evidence.turns = placeholderTurns(summary.promptCount);
    evidence.models = summary.models;
    evidence.bytes = summary.bytes;
    evidence.byteScope = 'Complete Local journal file, including separators; resources shown separately.';
    evidence.errors = summary.errors;
    evidence.canceled = summary.canceled;
    evidence.responsePresent = summary.responsePresent;
    evidence.editTurns = 0;
    summary.createdTimestamp !== null && stat(summary.createdTimestamp, 'journal.creationDate');
    summary.activityTimestamp !== null && stat(summary.activityTimestamp, 'prompt.lastTimestamp');
  } else if (source.kind === 'sdk-events' && isCachedSdkSummary(lookup.data)) {
    const summary = lookup.data;
    if (summary.sha256 !== source.sha256)
      return false;
    const id = source.scope.kind === 'main' ? '' : source.scope.agentId;
    const scoped = summary.scopes.find((item) => item.id === id);
    if (!scoped)
      return false;
    evidence.state = 'read';
    evidence.turns = placeholderTurns(scoped.promptCount ?? 0);
    evidence.models = scoped.models;
    if (source.scope.kind === 'main') {
      const subagentBytes = summary.scopes.filter((item) => item.agentId !== null)
        .reduce((sum, item) => sum + item.bytes, 0);
      evidence.bytes = lookup.stat.size;
      evidence.mainBytes = lookup.stat.size - subagentBytes;
      evidence.subagentBytes = subagentBytes;
      evidence.subagentScopes = summary.scopes.filter((item) => item.agentId !== null).length;
      evidence.byteScope = 'Whole SDK event log. Main and separator bytes are separated from scoped sub-agent record text.';
    } else {
      evidence.bytes = scoped.bytes;
      evidence.byteScope = 'Exact scoped SDK record text, UTF-8 bytes excluding separators; not whole-file disk usage.';
    }
    evidence.errors = scoped.errors;
    evidence.canceled = scoped.canceled;
    evidence.injectedPrompts = scoped.injectedPrompts;
    evidence.responsePresent = scoped.responsePresent;
    evidence.editTurns = 0;
    scoped.createdTimestamp !== null && stat(scoped.createdTimestamp, 'events.created');
    scoped.activityTimestamp !== null && stat(scoped.activityTimestamp, 'events.lastActivity');
    if (source.scope.kind === 'main' && occurrence.route !== 'sdk-folder-scan') {
      await sdkMetadata(evidence, source);
      await sdkStartContextFromFile(evidence, source);
    }
    else if (occurrence.route === 'sdk-folder-scan' && occurrence.sdkFolder) {
      const folder = occurrence.sdkFolder;
      folder.name && evidence.titles.push({ source: 'sdk.workspace.name', value: folder.name });
      for (const [field, value] of [
        ['cwd', folder.cwd], ['git_root', folder.gitRoot], ['repository', folder.repository],
        ['host_type', folder.hostType], ['repository_host', folder.repositoryHost],
        ['branch', folder.branch], ['head_commit', folder.headCommit],
      ] as const) {
        value && evidence.context.push({ field, value, source: `${path.dirname(source.path)}\\workspace.yaml` });
      }
      await sdkStartContextFromFile(evidence, source);
    }
  } else {
    return false;
  }
  stat(lookup.stat.birthtimeMs, 'filesystem.birthtime');
  stat(lookup.stat.mtimeMs, 'filesystem.mtime');
  stat(lookup.stat.ctimeMs, 'filesystem.ctime');
  first && evidence.titles.push({ source: 'derived.firstPrompt', value: first });
  summarize(evidence);
  return true;
}
/** Optional enrichment never changes backing verification, grouping, selection or visibility. */
export interface ListingEvidenceOptions {
  fileCache?: ListingFileCache;
  /** Core metadata avoids sibling, history and storage scans used only by detailed reports. */
  detail?: 'core' | 'detailed';
  /** Persistent numbers-only summaries used by core listings. */
  listingCache?: ListingMetadataCache;
}

export async function collectListingEvidence (
  occurrences: readonly SessionOccurrence[], options: ListingEvidenceOptions = {},
): Promise<Map<string, ListingEvidence>> {
  const detail = options.detail ?? 'detailed';
  const fileCache = options.fileCache ?? createListingFileCache();
  const result = new Map<string, ListingEvidence>();
  const indexes = new Map<string, ReturnType<typeof readChatIndex>>();
  const logs = new Map<string, { log: Awaited<ReturnType<typeof readSdkEvents>>; size: number; mtime: number }>();
  const logUsage = new Map<string, LogUsage>();
  const directories: ListingDirectoryCache = new Map();
  for (const occurrence of occurrences) {
    const evidence = emptyEvidence();
    result.set(occurrence.occurrenceId, evidence);
    evidence.titles.push({ source: `listing.${occurrence.titleSource}`, value: occurrence.title });
    occurrence.visibility.status === 'hidden' && evidence.flags.push(`ignored:${occurrence.visibility.reason}`);
    const provenance = occurrence.provenance;
    if (provenance.indexKey) {
      let index = indexes.get(provenance.workspaceStoragePath);
      if (!index) {
        index = readChatIndex(provenance.workspaceStoragePath);
        indexes.set(provenance.workspaceStoragePath, index);
      }
      fields(evidence, index.entries.get(provenance.indexKey), 'index');
      evidence.diagnostics.push(...index.diagnostics.map((item) => ({ path: item.path, description: item.description })));
    }
    if (occurrence.backing.status !== 'verified') {
      evidence.flags.push('backing-unavailable');
      provenance.indexKey && evidence.flags.push('index-only');
      evidence.titles = evidence.titles.map((title) => ({ ...title, value: redactText(title.value).text }));
      continue;
    }
    const source = occurrence.backing.source;
    if (detail === 'core' && options.listingCache?.isEnabled()) {
      const addDate = (timestamp: number, dateSource: string) => evidence.dates.push({
        source: dateSource, timestamp, recordedValue: new Date(timestamp).toISOString(),
      });
      try {
        if (await cachedCoreEvidence(evidence, occurrence, options.listingCache, addDate)) {
          for (const turn of evidence.turns)
            turn.prompt = redactText(turn.prompt).text;
          evidence.titles = evidence.titles.map((title) => ({ ...title, value: redactText(title.value).text }));
          continue;
        }
      } catch {
        options.listingCache.delete(source.path, source.kind === 'local-journal' ? 101 : 103);
      }
    }
    try {
      const before = await fs.stat(source.path);
      if (source.kind === 'local-journal') {
        !provenance.indexKey && evidence.flags.push('journal-only');
        const bytes = (await readListingFile(fileCache, source.path)).bytes;
        if (createHash('sha256').update(bytes).digest('hex') !== source.sha256) {
          evidence.state = 'changed';
          throw new Error('Backing changed since inventory; rich conversation evidence omitted. Refresh the report.');
        }
        const replayed = parseListingChatSession(fileCache, source.path, bytes);
        const session = replayed.session;
        fields(evidence, replayed.state, 'journal');
        if (isRecord(replayed.state) && (replayed.state.hasPendingEdits === true
          || (Array.isArray(replayed.state.pendingRequests) && replayed.state.pendingRequests.length > 0)))
          evidence.flags.push('pending-work');
        if (isRecord(replayed.state) && text(replayed.state.workingDirectory))
          evidence.context.push({ field: 'workingDirectory', value: String(replayed.state.workingDirectory), source: 'journal' });
        if (session.errors.length)
          throw new Error(session.errors.join(' '));
        let synthetic = 0;
        const requests = new Map<string, Record<string, unknown>[]>();
        for (const request of session.rawRequests) {
          const id = typeof request.requestId === 'string' && request.requestId ? request.requestId : `synthetic_request_${++synthetic}`;
          if (!messageText(request.message).trim())
            continue;
          const bucket = requests.get(id) ?? [];
          bucket.push(request);
          requests.set(id, bucket);
        }
        evidence.turns = session.turns.map((turn) => {
          const request = requests.get(turn.requestId)?.shift();
          if (!request)
            throw new Error(`Replayed request identity missing for turn ${turn.number}; rich evidence omitted.`);
          const item = localListingTurn(request, turn.requestId, turn.prompt, detail === 'detailed');
          const prose = turn.prose.filter((node) => node.type === 'text' || node.type === 'ref')
            .map((node) => node.text).join('\n');
          item.responsePreview = listingResponsePreview(prose);
          return item;
        });
        session.rawRequests.forEach((request, index) => fields(evidence, request, `request.${index + 1}`));
        session.rawRequests.some(incompleteLocalListingEdits) && evidence.flags.push('incomplete-edit-evidence');
        evidence.titles.push({ source: 'derived.firstPrompt', value: session.defaultTitle });
        evidence.responseCount = evidence.turns.some((turn) => turn.responsePresent === null)
          ? null
          : evidence.turns.filter((turn) => turn.responsePresent === true).length;
        evidence.toolCallCount = session.turns.reduce((sum, turn) => sum + turn.toolNodes.length, 0);
        evidence.bytes = bytes.length;
        evidence.byteScope = 'Complete Local journal file, including separators; resources shown separately.';
        evidence.errors = session.rawRequests.filter((request) =>
          isRecord(request.responseErrorDetails) || (isRecord(request.result) && isRecord(request.result.errorDetails))).length;
        evidence.canceled = session.rawRequests.filter((request) =>
          request.isCanceled === true || (isRecord(request.modelState) && request.modelState.value === 2)).length;
        evidence.flags.push(...session.census.unhandled.map(([kind, count]) => `unhandled:${kind}=${count}`),
          ...session.census.unrecognizedToolData.map(([kind, count]) => `unrecognized-tool:${kind}=${count}`));
        if (detail === 'detailed') {
          await history(evidence, source.path, source.sessionId, new Set(requests.keys()));
          await artifacts(evidence, provenance.workspaceStoragePath, source.sessionId, source.path, directories);
        }
      } else {
        let cached = logs.get(source.path);
        if (!cached) {
          const log = await readSdkEvents(source.path, source.sessionId, fileCache, true, source.sha256);
          const stat = await fs.stat(source.path);
          cached = { log, size: stat.size, mtime: stat.mtimeMs };
          logs.set(source.path, cached);
        }
        if (cached.size !== before.size || cached.mtime !== before.mtimeMs) {
          evidence.state = 'changed';
          throw new Error('SDK backing changed since enrichment cache read; refresh the report.');
        }
        const log = cached.log;
        if (log.sha256 !== source.sha256) {
          evidence.state = 'changed';
          throw new Error('SDK backing changed since inventory; scoped conversation evidence omitted. Refresh the report.');
        }
        if (source.scope.kind === 'subagent') {
          const scope = source.scope;
          if (!childScopes(log.events).scopes.some((item) => item.agentId === scope.agentId && item.parentToolCallId === scope.parentToolCallId))
            throw new Error('Recorded child scope no longer matches verified identity.');
          const calls = log.events.filter((event) => event.type === 'tool.execution_start' && event.data.toolCallId === scope.parentToolCallId);
          if (calls.length === 1 && isRecord(calls[0].data.arguments)) {
            for (const key of ['description', 'name']) {
              const value = text(calls[0].data.arguments[key]);
              value && evidence.titles.push({ source: `delegation.arguments.${key}`, value });
            }
          }
          const starts = log.events.filter((event) => event.type === 'subagent.started'
            && event.agentId === scope.agentId && event.data.toolCallId === scope.parentToolCallId);
          for (const event of starts) {
            const value = text(event.data.agentDisplayName);
            value && evidence.titles.push({ source: 'subagent.started.agentDisplayName', value });
          }
        }
        const scoped = eventsInScope(log.events, source.scope);
        const assistant = scoped.filter((event) => event.type === 'assistant.message');
        const responseEvents = assistant.filter((event) => text(event.data.content) || text(event.data.reasoningText)
          || (Array.isArray(event.data.toolRequests) && event.data.toolRequests.length > 0));
        const toolCalls = new Set(scoped.filter((event) => event.type === 'tool.execution_start'
          && typeof event.data.toolCallId === 'string').map((event) => String(event.data.toolCallId)));
        evidence.responseCount = responseEvents.length;
        evidence.toolCallCount = toolCalls.size;
        evidence.models = uniqueModels(assistant.flatMap((event) => text(event.data.model) ? [String(event.data.model)] : []));
        evidence.responsePresent = assistant.some((event) => text(event.data.content) || text(event.data.reasoningText)) ? true
          : assistant.some((event) => typeof event.data.content !== 'string'
            || (Array.isArray(event.data.toolRequests) && event.data.toolRequests.length > 0)) ? null : false;
        scoped.some((event) => event.type === 'tool.execution_start' && typeof event.data.toolName === 'string'
          && /(?:apply_?patch|create_?file|replace_?string|multi_?replace_?string)/iu.test(event.data.toolName)
          && listingToolChanges(event.data.toolName, event.data.arguments, `line:${event.line}`).length === 0)
          && evidence.flags.push('incomplete-edit-evidence');
        evidence.turns = detail === 'detailed' ? sdkListingTurns(log.events, source) : sdkListingCoreTurns(log.events, source);
        if (detail === 'detailed') {
          let usage = logUsage.get(source.path);
          if (!usage) {
            usage = readLogUsage(log.events, source);
            logUsage.set(source.path, usage);
          }
          attachSdkListingUsage(evidence, log.events, scoped, source, usage);
        }
        source.scope.kind === 'subagent' && !evidence.turns.some((turn) => turn.role === 'delegated')
          && evidence.flags.push('delegated-task-unavailable');
        const scopedBytes = scoped.reduce((sum, event) => sum + Buffer.byteLength(event.recordedLine, 'utf8'), 0);
        if (source.scope.kind === 'main') {
          const childScopeResult = childScopes(log.events);
          const childAgents = new Set(childScopeResult.scopes.map((scope) => scope.agentId));
          const childEvents = log.events.filter((event) => event.agentId && childAgents.has(event.agentId));
          const subagentBytes = childEvents.reduce((sum, event) => sum + Buffer.byteLength(event.recordedLine, 'utf8'), 0);
          evidence.bytes = cached.size;
          evidence.mainBytes = cached.size - subagentBytes;
          evidence.subagentBytes = subagentBytes;
          evidence.subagentScopes = childScopeResult.scopes.length;
          evidence.byteScope = 'Whole SDK event log. Main and separator bytes are separated from scoped sub-agent record text.';
        } else {
          evidence.bytes = scopedBytes;
          evidence.byteScope = 'Exact scoped SDK record text, UTF-8 bytes excluding separators; not whole-file disk usage.';
        }
        evidence.errors = scoped.filter((event) => event.type === 'session.error').length;
        evidence.canceled = scoped.filter((event) => event.type === 'abort' || event.type === 'session.abort').length;
        evidence.injectedPrompts = scoped.filter((event) => event.type === 'user.message' && typeof event.data.source === 'string'
          && event.data.source !== '' && event.data.source.toLowerCase() !== 'user').length;
        const malformed = scoped.some((event) => event.type === 'user.message' && (typeof event.data.content !== 'string'
          || (event.data.source !== undefined && typeof event.data.source !== 'string')));
        malformed && evidence.flags.push('incomplete-prompt-evidence');
        evidence.flags.push(...source.identityWarnings.map(() => 'identity-fallback'), ...source.scopeWarnings.map(() => 'scope-warning'));
        if (source.scope.kind === 'main') {
          if (occurrence.route !== 'sdk-folder-scan')
            await sdkMetadata(evidence, source);
          else if (occurrence.sdkFolder) {
            const folder = occurrence.sdkFolder;
            folder.name && evidence.titles.push({ source: 'sdk.workspace.name', value: folder.name });
            for (const [field, value] of [
              ['cwd', folder.cwd], ['git_root', folder.gitRoot], ['repository', folder.repository],
              ['host_type', folder.hostType], ['repository_host', folder.repositoryHost],
              ['branch', folder.branch], ['head_commit', folder.headCommit],
            ] as const) {
              addContext(evidence, field, value, `${path.dirname(source.path)}\\workspace.yaml`);
            }
          }
          const start = log.events.find((event) => event.type === 'session.start' && event.agentId === undefined);
          start && sdkStartContext(evidence, { type: start.type, data: start.data }, source.path);
        }
        for (const event of new Set([scoped.find((item) => listingTimestamp(item.timestamp) !== null),
          scoped.findLast((item) => listingTimestamp(item.timestamp) !== null)])) {
          if (event)
            fields(evidence, { timestamp: event.timestamp }, `events.line:${event.line}`);
        }
      }
      const after = await fs.stat(source.path);
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
        evidence.state = 'changed';
        throw new Error('Source changed during enrichment; rich evidence omitted.');
      }
      for (const [field, value] of [['birthtime', before.birthtimeMs], ['mtime', before.mtimeMs], ['ctime', before.ctimeMs]] as const)
        evidence.dates.push({ source: `filesystem.${field}`, timestamp: value, recordedValue: new Date(value).toISOString() });
      evidence.turns.forEach((turn, index) => {
        turn.timestamp !== null && evidence.dates.push({ source: `prompt.${index + 1}.timestamp`, timestamp: turn.timestamp, recordedValue: String(turn.timestamp) });
      });
      evidence.filesEditedCount = evidence.files.length
        ? new Set(evidence.files.map((file) => file.file)).size
        : detail === 'detailed' ? 0 : null;
      evidence.state = 'read';
      if (source.kind === 'local-journal')
        evidence.responsePresent = evidence.turns.some((turn) => turn.responsePresent === true) ? true
          : evidence.turns.some((turn) => turn.responsePresent === null) ? null : false;
      summarize(evidence);
    } catch (error) {
      error instanceof ListingFileChangedError && (evidence.state = 'changed');
      evidence.diagnostics.push({ path: source.path, description: describe(error) });
      evidence.turns = [];
      delete evidence.usage;
      evidence.models = [];
      evidence.files = [];
      evidence.bytes = null;
      evidence.editTurns = null;
      evidence.errors = null;
      evidence.canceled = null;
      evidence.responsePresent = null;
      evidence.history = { state: 'unreadable', turns: null, path: null };
      evidence.artifacts = [];
      evidence.artifactLocations = [];
      evidence.auditedBytes = null;
      evidence.artifactState = 'unreadable';
      evidence.context = [];
      evidence.fork = null;
      evidence.dates = evidence.dates.filter((date) => date.source.startsWith('index.'));
      evidence.titles = evidence.titles.filter((title) => title.source.startsWith('index.') || title.source.startsWith('listing.'));
      evidence.flags.push(evidence.state === 'changed' ? 'source-changed' : 'enrichment-unavailable');
    }
    for (const turn of evidence.turns) {
      const redacted = redactText(turn.prompt);
      turn.prompt = redacted.text;
      redacted.counts.size && evidence.flags.push('redacted-text');
      if (turn.responsePreview) {
        const preview = redactText(turn.responsePreview);
        turn.responsePreview = preview.text;
        preview.counts.size && evidence.flags.push('redacted-text');
      }
    }
    evidence.titles = evidence.titles.map((title) => ({ ...title, value: redactText(title.value).text }));
    evidence.flags = [...new Set(evidence.flags)];
  }
  for (const occurrence of occurrences) {
    const data = result.get(occurrence.occurrenceId);
    const parent = occurrence.parentOccurrenceId ? result.get(occurrence.parentOccurrenceId) : undefined;
    if (data && parent) {
      const locationFields = new Set([
        'cwd', 'workingDirectory', 'git_root', 'repository', 'host_type',
        'repository_host', 'branch', 'head_commit',
      ]);
      for (const item of parent.context.filter((context) => locationFields.has(context.field))) {
        if (!data.context.some((existing) => existing.field === item.field))
          data.context.push({ ...item, source: `parent.${item.source}` });
      }
    }
  }
  detail === 'detailed' && await collectListingStorage(occurrences, result, directories, fileCache, options.listingCache);
  return result;
}
