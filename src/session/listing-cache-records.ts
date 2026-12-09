import { createHash } from 'node:crypto';
import type { ListingMetadataCache } from './listing-metadata-cache.ts';

export interface CachedTextRange {
  offset: number;
  length: number;
  kind: 'journal-prompt' | 'journal-title' | 'sdk-user' | 'sdk-task';
  id: string;
  hash: string;
}
export interface CachedLocalSummary {
  version: 1;
  sha256: string;
  createdTimestamp: number | null;
  activityTimestamp: number | null;
  promptCount: number;
  confirmedEmpty: boolean;
  firstPrompt: CachedTextRange | null;
  lastPrompt: CachedTextRange | null;
  title: CachedTextRange | null;
  models: string[];
  bytes: number;
  errors: number;
  canceled: number;
  responsePresent: boolean | null;
}
export interface CachedSdkScope {
  id: string;
  agentId: string | null;
  parentToolCallId: string | null;
  evidenceRecordIds: string[];
  activityTimestamp: number | null;
  createdTimestamp: number | null;
  promptCount: number | null;
  confirmedEmpty: boolean;
  firstPrompt: CachedTextRange | null;
  lastPrompt: CachedTextRange | null;
  models: string[];
  bytes: number;
  errors: number;
  canceled: number;
  injectedPrompts: number;
  responsePresent: boolean | null;
}
export interface CachedSdkSummary {
  version: 1;
  sha256: string;
  producer: string | null;
  scopes: CachedSdkScope[];
  childParents: [string, string | null][];
  childProblems: { toolCallId?: string; code: 'missing-tool-id' | 'ambiguous-scope' }[];
}

function record (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function integer (value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
function timestamp (value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}
function textRange (value: unknown): value is CachedTextRange {
  if (!record(value))
    return false;
  return integer(value.offset) && integer(value.length) && typeof value.id === 'string'
    && typeof value.hash === 'string' && /^[0-9a-f]{64}$/u.test(value.hash)
    && ['journal-prompt', 'journal-title', 'sdk-user', 'sdk-task'].includes(String(value.kind));
}
function optionalRange (value: unknown): value is CachedTextRange | null {
  return value === null || textRange(value);
}
function strings (value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
export function isCachedLocalSummary (value: unknown): value is CachedLocalSummary {
  if (!record(value))
    return false;
  return value.version === 1 && typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256)
    && timestamp(value.createdTimestamp) && timestamp(value.activityTimestamp) && integer(value.promptCount)
    && typeof value.confirmedEmpty === 'boolean' && optionalRange(value.firstPrompt) && optionalRange(value.lastPrompt)
    && optionalRange(value.title) && strings(value.models) && integer(value.bytes) && integer(value.errors)
    && integer(value.canceled) && (value.responsePresent === null || typeof value.responsePresent === 'boolean');
}
export function isCachedSdkSummary (value: unknown): value is CachedSdkSummary {
  if (!record(value) || value.version !== 1 || typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(value.sha256)
    || !(value.producer === null || typeof value.producer === 'string') || !Array.isArray(value.scopes)
    || !Array.isArray(value.childParents) || !Array.isArray(value.childProblems))
    return false;
  const scopes = value.scopes.every((scope: unknown) => {
    if (!record(scope))
      return false;
    return typeof scope.id === 'string' && (scope.agentId === null || typeof scope.agentId === 'string')
      && (scope.parentToolCallId === null || typeof scope.parentToolCallId === 'string') && strings(scope.evidenceRecordIds)
      && timestamp(scope.activityTimestamp) && timestamp(scope.createdTimestamp)
      && (scope.promptCount === null || integer(scope.promptCount)) && typeof scope.confirmedEmpty === 'boolean'
      && optionalRange(scope.firstPrompt) && optionalRange(scope.lastPrompt) && strings(scope.models)
      && integer(scope.bytes) && integer(scope.errors) && integer(scope.canceled) && integer(scope.injectedPrompts)
      && (scope.responsePresent === null || typeof scope.responsePresent === 'boolean');
  });
  return scopes
    && value.childParents.every((item: unknown) => Array.isArray(item) && item.length === 2
      && typeof item[0] === 'string' && (item[1] === null || typeof item[1] === 'string'))
    && value.childProblems.every((item: unknown) => record(item) && (item.toolCallId === undefined || typeof item.toolCallId === 'string')
      && (item.code === 'missing-tool-id' || item.code === 'ambiguous-scope'));
}
export function hashText (value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
function forEachLine (bytes: Buffer, visit: (offset: number, length: number, value: unknown) => void): void {
  let offset = 0;
  while (offset < bytes.length) {
    const newline = bytes.indexOf(10, offset);
    const end = newline < 0 ? bytes.length : newline;
    const length = bytes[end - 1] === 13 ? end - offset - 1 : end - offset;
    const text = bytes.subarray(offset, offset + length).toString('utf8');
    let value: unknown = null;
    try {
      value = text.trim() ? JSON.parse(text) : null;
    } catch {}
    visit(offset, length, value);
    offset = newline < 0 ? bytes.length : end + 1;
  }
}
function nestedRequest (value: unknown, id: string): unknown {
  if (!record(value))
    return undefined;
  if (value.requestId === id)
    return value;
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) {
      for (const item of child) {
        const found = nestedRequest(item, id);
        if (found !== undefined)
          return found;
      }
    } else {
      const found = nestedRequest(child, id);
      if (found !== undefined)
        return found;
    }
  }
}
function promptText (request: unknown): string | null {
  if (!record(request) || !record(request.message))
    return null;
  const value = request.message.text;
  return typeof value === 'string' ? value : null;
}
export function journalTextRanges (bytes: Buffer, prompts: readonly { id: string; text: string }[], title?: string): {
  first: CachedTextRange | null; last: CachedTextRange | null; title: CachedTextRange | null;
} {
  const first = prompts[0];
  const last = prompts.at(-1);
  let firstRange: CachedTextRange | null = null;
  let lastRange: CachedTextRange | null = null;
  let titleRange: CachedTextRange | null = null;
  forEachLine(bytes, (offset, length, value) => {
    if ((!firstRange && first) || (!lastRange && last)) {
      const firstRequest = first && nestedRequest(value, first.id);
      const lastRequest = last && nestedRequest(value, last.id);
      if (!firstRange && first && firstRequest !== undefined && promptText(firstRequest) === first.text)
        firstRange = { offset, length, kind: 'journal-prompt', id: first.id, hash: hashText(first.text) };
      if (!lastRange && last && lastRequest !== undefined && promptText(lastRequest) === last.text)
        lastRange = { offset, length, kind: 'journal-prompt', id: last.id, hash: hashText(last.text) };
    }
    if (title && record(value)) {
      const body = record(value.v) ? value.v : null;
      const set = value.kind === 1 && Array.isArray(value.k) && value.k.at(-1) === 'customTitle' && value.v === title;
      if (body?.customTitle === title || set)
        titleRange = { offset, length, kind: 'journal-title', id: 'customTitle', hash: hashText(title) };
    }
  });
  return { first: firstRange, last: lastRange, title: titleRange };
}
export async function readCachedPrompt (cache: ListingMetadataCache, file: string, range: CachedTextRange | null): Promise<string | null> {
  if (!range)
    return null;
  const raw = JSON.parse((await cache.readRange(file, range.offset, range.length)).toString('utf8'));
  let value: string | null = null;
  if (range.kind === 'journal-prompt')
    value = promptText(nestedRequest(raw, range.id));
  else if (range.kind === 'journal-title') {
    if (record(raw) && raw.kind === 1 && Array.isArray(raw.k) && raw.k.at(-1) === 'customTitle' && typeof raw.v === 'string')
      value = raw.v;
    else if (record(raw) && record(raw.v) && typeof raw.v.customTitle === 'string')
      value = raw.v.customTitle;
  } else if (range.kind === 'sdk-user' && record(raw) && raw.type === 'user.message' && record(raw.data)
    && (raw.id === range.id || `line:${range.offset}` === range.id) && typeof raw.data.content === 'string')
    value = raw.data.content.trim();
  else if (range.kind === 'sdk-task' && record(raw) && raw.type === 'tool.execution_start' && record(raw.data)
    && raw.data.toolCallId === range.id && record(raw.data.arguments)) {
    const task = raw.data.arguments.prompt ?? raw.data.arguments.task;
    value = typeof task === 'string' ? task.trim() : null;
  }
  if (value === null || hashText(value) !== range.hash)
    throw new Error('Cached byte range did not match the recorded prompt or title hash.');
  return value;
}
export function eventLineRanges (bytes: Buffer): Map<number, { offset: number; length: number }> {
  const ranges = new Map<number, { offset: number; length: number }>();
  let offset = 0;
  let line = 1;
  while (offset < bytes.length) {
    const newline = bytes.indexOf(10, offset);
    const end = newline < 0 ? bytes.length : newline;
    const length = bytes[end - 1] === 13 ? end - offset - 1 : end - offset;
    ranges.set(line, { offset, length });
    offset = newline < 0 ? bytes.length : end + 1;
    line += 1;
  }
  return ranges;
}

export function sdkPromptRange (event: { type: string; id?: string; line: number; data: Record<string, unknown> },
  prompt: string, ranges: ReadonlyMap<number, { offset: number; length: number }>, kind: 'sdk-user' | 'sdk-task'): CachedTextRange | null {
  const range = ranges.get(event.line);
  if (!range)
    return null;
  const id = kind === 'sdk-task' && typeof event.data.toolCallId === 'string' ? event.data.toolCallId
    : event.id ?? `line:${range.offset}`;
  return { ...range, kind, id, hash: hashText(prompt) };
}
