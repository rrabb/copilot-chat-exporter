// Reading the journal file into turns.
//
// The journal is a log of changes, not a document: the first line is a full snapshot, and every
// line after it sets, pushes or truncates an array, or deletes a value. Replaying those in order
// rebuilds the final request objects, which then become the turns in `../types.ts`.
//
// Two rules here are easy to get wrong and expensive to lose:
//   - VS Code's kind 2 `Push` is not append-only. Its optional `i` truncates the target array
//     before pushing replacement values. Ignoring it retained a superseded request, exported an
//     extra question, and shifted every later request-index update to the wrong turn.
//   - `response[]` holds nested arrays and numeric-keyed objects like `{"0": ...}`. Skipping
//     that flattening makes most tool calls vanish - an early version reported 72 for a session
//     that had over 400.
//   - the journal re-emits a tool call each time its status changes, so later copies are merged
//     into the first, which is the order the chat displayed.

import type { AutoModelResolution, ParsedSession, QuestionRecord, TurnNode } from '../types.ts';
import { COLLATOR, parseJson } from '../text.ts';
import { workspacePath } from '../host.ts';
import type { ListingFileCache } from './listing-file-cache.ts';
import { collectRecordedImages, hasRecordedImage } from '../images.ts';
import { isQuestionLikeTool, parseGuessedQuestion, questionCensus, questionWarningDetails } from './questions.ts';
import {
  GENERIC_TOOL_PAYLOAD_KINDS, HANDLED_RESPONSE_KINDS, HANDLED_TOOL_PAYLOAD_KINDS,
  GENERIC_RESPONSE_KINDS, IGNORED_RESPONSE_KINDS, classifyNode, fileOperation, thinkingText,
} from './classify.ts';

// Per-request metadata copied straight through. Some are collected but not yet rendered.
const SCALAR_FIELDS = [
  'modelId', 'modelState', 'responseId', 'timestamp', 'responseTimestamp',
  'promptTokens', 'completionTokens', 'copilotCredits', 'elapsedMs', 'timeSpentWaiting',
  'promptTokenDetails', 'followups', 'result', 'contentReferences', 'codeCitations',
  'agent', 'modeInfo', 'variableData', 'isCanceled',
];

export function messageText (message: any) {
  if (typeof message === 'string')
    return message;
  if (!message || typeof message !== 'object')
    return '';
  if (typeof message.text === 'string')
    return message.text;
  if (Array.isArray(message.parts))
    return message.parts.map((part: any) => (part && part.text) || '').join('');
  return '';
}

// Mirrors ChatModel.getDefaultTitle in VS Code: first request, first line, at most 200
// characters. Keep this rule source-linked in docs/CHAT-SESSION-TITLES.md when it changes.
export function defaultSessionTitle (prompt: string) {
  return prompt.split('\n')[0].substring(0, 200);
}

// A splice arrives as an object with numeric string keys rather than an array.
function spliceValues (value: any) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length && keys.every((key) => /^\d+$/.test(key)))
      return keys.map(Number).sort((a, b) => a - b).map((key) => value[String(key)]);
  }
  return [value];
}

export function requestValues (value: any) {
  return Array.isArray(value) ? value : spliceValues(value);
}

export function* flattenItems (item: any): Generator<any> {
  if (item == null)
    return;
  if (Array.isArray(item)) {
    for (const child of item)
      yield* flattenItems(child);
    return;
  }
  if (typeof item === 'object') {
    const keys = Object.keys(item);
    if (keys.length && keys.every((key) => /^\d+$/.test(key))) {
      for (const key of keys.map(Number).sort((a, b) => a - b))
        yield* flattenItems(item[String(key)]);
      return;
    }
    yield item;
  }
}

export interface ParseChatSessionOptions {
  /** Exports decode images. Listings only need image presence. */
  images?: 'full' | 'count';
}

export function parseChatSession (
  sessionPath: string,
  raw: string,
  onReplayedState?: (state: unknown) => void,
  options: ParseChatSessionOptions = {},
): ParsedSession {
  const countImages = options.images === 'count';
  const recordedImages = (value: unknown, location: Parameters<typeof collectRecordedImages>[1]) =>
    countImages ? [] : collectRecordedImages(value, location);
  // Replay the chatSessions journal mutations to reconstruct final
  // request objects before deriving turn-level render nodes.
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const errors = [];
  // Only these four fields are read; the journal record carries more.
  let header: {
    customTitle?: string;
    creationDate?: number;
    responderUsername?: string;
    initialLocation?: string;
    hasPendingEdits?: boolean;
    pendingRequests?: unknown[];
    workingDirectory?: string;
    [field: string]: unknown;
  } = {};
  let state: any = null;

  const ensurePathContainer = (container: any, key: string | number, nextKey: string | number) => {
    if (container[key] != null)
      return container[key];
    container[key] = typeof nextKey === 'number' ? [] : {};
    return container[key];
  };

  const setAtPath = (root: any, pathParts: Array<string | number>, value: any) => {
    if (!root || !pathParts.length)
      return;
    let target = root;
    for (let i = 0; i < pathParts.length - 1; i += 1) {
      const key = pathParts[i];
      const nextKey = pathParts[i + 1];
      if (typeof key === 'number') {
        if (!Array.isArray(target))
          return;
        target = ensurePathContainer(target, key, nextKey);
      } else {
        target = ensurePathContainer(target, key, nextKey);
      }
    }
    const last = pathParts[pathParts.length - 1];
    if (typeof last === 'number') {
      if (!Array.isArray(target))
        return;
      target[last] = value;
      return;
    }
    target[last] = value;
  };

  // Matches ObjectMutationLog._applyPush: `i` is the array length to resume from, not an
  // insertion index. Truncate first, then append `v`; absent `v` means truncation only.
  const pushAtPath = (root: any, pathParts: Array<string | number>, value: any, startIndex?: number) => {
    if (!root || !pathParts.length)
      return;
    let target = root;
    for (let i = 0; i < pathParts.length - 1; i += 1) {
      const key = pathParts[i];
      const nextKey = pathParts[i + 1];
      if (typeof key === 'number') {
        if (!Array.isArray(target))
          return;
        target = ensurePathContainer(target, key, nextKey);
      } else {
        target = ensurePathContainer(target, key, nextKey);
      }
    }
    const last = pathParts[pathParts.length - 1];
    const values = value === undefined ? [] : requestValues(value);
    if (typeof last === 'number') {
      if (!Array.isArray(target))
        return;
      const existing = Array.isArray(target[last]) ? target[last] : [];
      if (startIndex !== undefined)
        existing.length = startIndex;
      existing.push(...values);
      target[last] = existing;
      return;
    }
    const existing = Array.isArray(target[last]) ? target[last] : [];
    if (startIndex !== undefined)
      existing.length = startIndex;
    existing.push(...values);
    target[last] = existing;
  };
  const deleteAtPath = (root: any, pathParts: Array<string | number>) => {
    if (!root || !pathParts.length)
      return;
    let target = root;
    for (const key of pathParts.slice(0, -1)) {
      if (target[key] == null)
        return;
      target = target[key];
    }
    delete target[pathParts[pathParts.length - 1]];
  };
  for (const [lineIndex, line] of lines.entries()) {
    const record = parseJson(line);
    if (!record) {
      errors.push(`chatSessions line ${lineIndex + 1} is not valid JSON.`);
      continue;
    }
    if (record.kind === 0 && record.v) {
      header = record.v;
      state = record.v;
      continue;
    }
    if (!state || !Array.isArray(record.k))
      continue;
    // Apply the recorded path exactly. Correct kind 2 replay keeps later numeric request paths
    // aligned, including /compact; prompt-specific index remapping would corrupt valid journals.
    if (record.kind === 1)
      setAtPath(state, record.k, record.v);
    else if (record.kind === 2)
      pushAtPath(state, record.k, record.v, record.i);
    else if (record.kind === 3)
      deleteAtPath(state, record.k);
  }

  onReplayedState?.(state);
  const requests = Array.isArray(state?.requests) ? state.requests : [];
  const collapsePrefixes = (texts: string[]) => texts.filter((text, i) => !texts.some((other, j) => j !== i && other.length > text.length && other.startsWith(text)));
  const mergeToolNode = (target: any, next: any) => {
    next.pastTense && (target.pastTense = next.pastTense);
    next.title && (target.title = next.title);
    next.invocation && (target.invocation = next.invocation);
    next.command && (target.command = next.command);
    next.promptText && (target.promptText = next.promptText);
    next.inputText && (target.inputText = next.inputText);
    next.inputLanguage && (target.inputLanguage = next.inputLanguage);
    next.resultDetails != null && (target.resultDetails = next.resultDetails);
    next.output && (target.output = next.output);
    next.resultText && (target.resultText = next.resultText);
    next.images?.length && (target.images = next.images);
    next.fileUri && !target.fileUri && (target.fileUri = next.fileUri);
    next.toolSpecificData && (target.toolSpecificData = next.toolSpecificData);
    Array.isArray(next.todos) && next.todos.length && (target.todos = next.todos);
    next.exitCode != null && (target.exitCode = next.exitCode);
    next.duration != null && (target.duration = next.duration);
    target.isComplete = target.isComplete || next.isComplete;
  };
  const collectThinking = (node: any, sink: string[]) => {
    if (!node || typeof node !== 'object')
      return;
    if (node.kind === 'thinking') {
      const text = thinkingText(node.value).trim();
      if (text && !sink.includes(text))
        sink.push(text);
    }
    for (const key of Object.keys(node))
      collectThinking(node[key], sink);
  };

  const editedFiles = new Set<string>();
  const census = {
    seen: new Map<string, number>(),
    dropped: new Map<string, number>(),
    unreviewed: new Map<string, number>(),
    toolData: new Map<string, number>(),
  };
  const tally = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  let syntheticRequestId = 0;
  let noContentTools = 0;
  const turns = requests
    .map((request: any) => {
      const requestId = request?.requestId || `synthetic_request_${++syntheticRequestId}`;
      const promptText = messageText(request?.message).trim();
      if (!promptText && !(countImages ? hasRecordedImage(request.variableData) : collectRecordedImages(request.variableData).length))
        return null;

      const nodes = [];
      const autoModelResolutions: AutoModelResolution[] = [];
      const toolNodesById = new Map();
      const carousels = new Map<string, QuestionRecord>();
      const carouselNotes = new Map<TurnNode, string>();
      for (const item of Array.isArray(request?.response) ? request.response : [])
        for (const leaf of flattenItems(item)) {
          const produced = classifyNode(leaf);
          // A single workspaceEdit can carry several file operations, so classifyNode may
          // return a list.
          const classified = Array.isArray(produced) ? produced : (produced ? [produced] : []);
          const kind = typeof leaf.kind === 'string' ? leaf.kind : (classified.length ? '(implicit text)' : '(no kind or value)');
          tally(census.seen, kind);
          const resolveId = kind === 'questionCarousel' && typeof leaf.resolveId === 'string' ? leaf.resolveId : '';
          for (const node of classified) {
            if (!resolveId || node.type !== 'note' || !node.question)
              continue;
            carouselNotes.set(node, resolveId);
            const earlier = carousels.get(resolveId);
            (!earlier || earlier.outcome === 'unanswered') && carousels.set(resolveId, node.question);
          }
          if (typeof leaf.toolSpecificData?.kind === 'string')
            tally(census.toolData, leaf.toolSpecificData.kind);
          if (!classified.length) {
            tally(census.dropped, kind);
            continue;
          }
          for (const node of classified) {
            node.type === 'tool' && node.noRecordedContent && (noContentTools += 1);
            if (node.type === 'unknownResponse' && !GENERIC_RESPONSE_KINDS.has(node.kind))
              tally(census.unreviewed, node.kind);
            if (node.type === 'autoModel') {
              const { type: _type, ...resolution } = node;
              autoModelResolutions.push(resolution as AutoModelResolution);
              continue;
            }
            if (node.type === 'tool' && node.toolCallId) {
              const existing = toolNodesById.get(node.toolCallId);
              // Only fold this node into an already-tracked one while that one is still
              // incomplete (a genuine progress update). VS Code can reuse the same toolCallId
              // for a brand new invocation of an identical command run again later in the same
              // turn, so once the tracked entry is complete, a further same-id node is a fresh
              // call, not a duplicate status update - merging it in would silently hide the
              // second real invocation.
              if (existing && !existing.isComplete) {
                mergeToolNode(existing, node);
                continue;
              }
              toolNodesById.set(node.toolCallId, node);
            }
            nodes.push(node);
          }
        }
      // A vscode_askQuestions call's answers live in a separate carousel part keyed by its call id.
      // The paired call renders the question, so its carousel notes are dropped.
      const paired = new Set<string>();
      for (const node of nodes) {
        if (node.type !== 'tool' || node.toolId !== 'vscode_askQuestions' || !carousels.has(node.toolCallId))
          continue;
        node.question = carousels.get(node.toolCallId);
        paired.add(node.toolCallId);
      }
      paired.size && nodes.splice(0, nodes.length, ...nodes.filter((node) => !paired.has(carouselNotes.get(node) ?? '')));
      for (const node of nodes) {
        if (node.type !== 'tool' || node.question || !isQuestionLikeTool(node.toolId))
          continue;
        const payload = node.toolSpecificData as { rawInput?: unknown } | null;
        const details = node.resultDetails as { input?: unknown } | null;
        let args: unknown = payload?.rawInput ?? details?.input ?? node.inputText;
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args);
          } catch {
            args = { message: args };
          }
        }
        node.question = parseGuessedQuestion(node.toolId, args, {
          isComplete: node.isComplete, content: node.resultText, detailed: '', raw: node.resultDetails,
          ...(node.resultError ? { error: node.resultError } : {}),
        });
      }

      const scalar: Record<string, unknown> = {};
      for (const field of SCALAR_FIELDS)
        if (request?.[field] != null)
          scalar[field] = request[field];
      autoModelResolutions.length && (scalar.autoModelResolutions = autoModelResolutions);

      const thoughts: string[] = [];
      collectThinking(request, thoughts);
      const reasoning = collapsePrefixes(thoughts);

    for (const node of nodes) {
      if (node.type !== 'tool')
        continue;
      const images = [
        ...recordedImages(node.resultDetails, { sourceId: 'local-journal', requestId, toolCallId: node.toolCallId, field: 'resultDetails' }),
        ...recordedImages(request.result?.metadata?.toolCallResults?.[node.toolCallId], {
          sourceId: 'local-journal', requestId, toolCallId: node.toolCallId, field: 'toolCallResults',
        }),
      ];
      images.length && (node.images = images);
    }
    // A result can survive without its response node. Keep it at the end of that request rather
    // than attaching it to another tool with similar text.
    for (const [id, result] of Object.entries(request.result?.metadata?.toolCallResults ?? {})) {
      if (nodes.some((node) => node.type === 'tool' && node.toolCallId === id))
        continue;
      const images = recordedImages(result, { sourceId: 'local-journal', requestId, toolCallId: id, field: 'toolCallResults' });
      images.length && nodes.push({ type: 'note' as const, title: 'Recorded image result without a response tool record', images });
    }
    const prose = nodes.filter((node) => node.type === 'text' || node.type === 'ref');
    const toolNodes = nodes.filter((node) => node.type === 'tool');
    const todosNode = [...toolNodes].reverse().find((node) => Array.isArray(node.todos) && node.todos.length);
    const todos = todosNode ? todosNode.todos : [];
    const seenFiles = new Map();
    for (const node of nodes) {
      let file = '';
      let op = '';
      if (node.type === 'edit' && node.uri) {
        file = workspacePath(node.uri.replace(/^\//, ''));
        op = node.op || 'modified';
      } else if (node.type === 'tool' && node.fileUri) {
        op = fileOperation(node.toolId);
        file = op ? workspacePath(node.fileUri) : '';
      }
      if (!file || !op)
        continue;
      editedFiles.add(file);
      (seenFiles.get(file) === 'created' || op === 'created') ? seenFiles.set(file, 'created') : seenFiles.set(file, seenFiles.get(file) || op);
    }
    const filesTouched = [...seenFiles.entries()].map(([file, op]) => ({ file, op }));
    // Reasoning stays in the body at its recorded position so the export matches the
    // chat, where thoughts appear between tool calls rather than hoisted to the top.
    const keptThoughts = new Set(reasoning);
    const emittedThoughts = new Set();
    const body = nodes.filter((node) => {
      if (node.type !== 'think')
        return true;
      if (!keptThoughts.has(node.text) || emittedThoughts.has(node.text))
        return false;
      emittedThoughts.add(node.text);
      return true;
    });
      const requestError = typeof request?.result?.errorDetails?.message === 'string' ? request.result.errorDetails.message : '';
      return {
        requestId, ts: request?.timestamp ?? null, prompt: promptText, reasoning, prose, body,
        promptImages: recordedImages(request.variableData, { sourceId: 'local-journal', requestId, field: 'variableData' }),
        toolNodes, todos, filesTouched, scalar, ...(requestError ? { requestError } : {}),
      };
    })
    .filter(Boolean)
    .map((turn: any, order: number) => ({ ...turn, number: order + 1 }));

  const customTitle = header.customTitle || '';
  const defaultTitle = defaultSessionTitle(turns[0]?.prompt ?? '');
  // A handled kind can still be unreviewed when its record is malformed (markdownVuln falls back
  // to JSON), so the handled/ignored filter applies only to dropped kinds.
  const droppedUnhandled = [...census.dropped.keys()]
    .filter((kind) => !HANDLED_RESPONSE_KINDS.has(kind) && !IGNORED_RESPONSE_KINDS.has(kind)
      && !GENERIC_RESPONSE_KINDS.has(kind) && kind !== '(no kind or value)');
  const unhandledKinds = [...new Set([...droppedUnhandled, ...census.unreviewed.keys()])]
    .map((kind): [string, number] => [kind,
      (droppedUnhandled.includes(kind) ? census.dropped.get(kind) ?? 0 : 0) + (census.unreviewed.get(kind) ?? 0)])
    .sort((left, right) => right[1] - left[1]);

  return {
    title: customTitle || defaultTitle,
    customTitle,
    defaultTitle,
    creationDate: header.creationDate ?? null,
    responderUsername: header.responderUsername || '',
    initialLocation: header.initialLocation || '',
    hasPendingEdits: header.hasPendingEdits,
    inputState: header.inputState,
    repoData: header.repoData,
    pendingRequests: header.pendingRequests,
    workingDirectory: header.workingDirectory,
    turns,
    rawRequests: requests,
    census: {
      ...(noContentTools ? { representationCounts: { 'tool-no-content': noContentTools } } : {}),
      seen: census.seen,
      dropped: census.dropped,
      toolData: census.toolData,
      // Generic fallback remains strict until each kind has been reviewed or approved above.
      unhandled: unhandledKinds,
      // Weaker signal than `unhandled` - the content still reaches the page, just generically.
      // Reported because an unnoticed rename of `terminal` would strip every command block,
      // exit code and duration from the export while every other check stayed green.
      unrecognizedToolData: [...census.toolData.entries()]
        .filter(([kind]) => !HANDLED_TOOL_PAYLOAD_KINDS.has(kind) && !GENERIC_TOOL_PAYLOAD_KINDS.has(kind))
        .sort((left, right) => right[1] - left[1]),
      questionWarnings: questionCensus(turns),
      questionWarningDetails: questionWarningDetails(turns),
    },
    editedFiles: [...editedFiles].sort((left, right) => COLLATOR.compare(left, right)),
    errors,
  };
}

interface CachedListingSession { bytes: Buffer; session: ParsedSession; state: unknown }
const cachedListingSessions = new WeakMap<ListingFileCache, Map<string, CachedListingSession>>();

/** Replays a Local journal once per listing run while export keeps the full image decoder. */
export function parseListingChatSession (cache: ListingFileCache, file: string, bytes: Buffer, retainParsed = true) {
  const sessions: Map<string, CachedListingSession> = cachedListingSessions.get(cache) ?? new Map();
  cachedListingSessions.set(cache, sessions);
  const cached = retainParsed ? sessions.get(file) : undefined;
  if (cached?.bytes === bytes)
    return cached;
  let state: unknown;
  const session = parseChatSession(file, new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    (value) => { state = value; }, { images: 'count' });
  const result: CachedListingSession = { bytes, session, state };
  retainParsed && sessions.set(file, result);
  return result;
}
