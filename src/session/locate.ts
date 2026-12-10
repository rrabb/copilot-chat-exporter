// Finding the journal file for a session: listing what exists, and resolving what the user asked
// for into one path.
//
// `chatSessions/<id>.jsonl` is the definitive store. The sibling `transcripts/<id>.jsonl` is a
// different format entirely, so a filename that is not a session UUID is rejected rather than
// parsed into an empty export.

import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import type { SessionLocation } from '../types.ts';
import type { InventoryDiagnostic } from './sources.ts';
import { diagnosticAffectsSelector } from './sources.ts';
import { listJournalFiles } from './journal-files.ts';
import { parseJson } from '../text.ts';
import { resolveUserDataRoot } from './roots.ts';
import { assertLocalJournalSnapshot } from './journal-validation.ts';

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_ID_PREFIX_PATTERN = /^[0-9a-f]{8,32}$/i;
const SDK_SESSION_KEY_PATTERN = /^(?:agent-host-copilotcli|copilotcli|copilot-app|sdk-folder):\/[a-z0-9._~-]+(?:(?:[/#?])[a-z0-9._~%=-]+)*$/i;
const CHAT_INDEX_KEY = 'chat.ChatSessionStore.index';

// A journal's first record is a full state snapshot, so it can be megabytes on a long session,
// but the rest of the file is always larger. Reading to the first newline avoids materializing
// a 24 MB file as a JS string just to read one header field. Also used to read the version
// header out of a transcript.
export async function readFirstLine (filePath: string) {
  const handle = await fs.open(filePath, 'r');
  try {
    const chunk = Buffer.alloc(64 * 1024);
    const parts = [];
    let offset = 0;
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      if (!bytesRead)
        break;
      const newline = chunk.subarray(0, bytesRead).indexOf(0x0a);
      // Slice before decoding: splitting UTF-8 across chunk boundaries would corrupt the text.
      parts.push(Buffer.from(chunk.subarray(0, newline >= 0 ? newline : bytesRead)));
      if (newline >= 0)
        break;
      offset += bytesRead;
    }
    return Buffer.concat(parts).toString('utf8');
  } finally {
    await handle.close();
  }
}

// Distinguishes "the first argument names a session" from "the first argument is an output
// path", so the id pattern stays in one place.
export function looksLikeSessionArgument (value?: string) {
  return Boolean(value?.endsWith('.jsonl')
    || SESSION_ID_PATTERN.test(value ?? '')
    || SESSION_ID_PREFIX_PATTERN.test(value ?? '')
    || SDK_SESSION_KEY_PATTERN.test(value ?? ''));
}

export function currentSessionFromEnv () {
  const target = process.env.VSCODE_TARGET_SESSION_LOG;
  if (!target)
    return null;
  const sessionId = path.basename(target);
  if (!SESSION_ID_PATTERN.test(sessionId) || path.basename(path.dirname(target)) !== 'debug-logs'
    || path.basename(path.dirname(path.dirname(target))) !== 'GitHub.copilot-chat')
    return null;
  return { sessionId, hashRoot: path.dirname(path.dirname(path.dirname(target))) };
}

export async function readSessionTitle (sessionPath: string) {
  let title = '';
  let lineNumber = 0;
  const lines = createInterface({
    input: createReadStream(sessionPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of lines) {
    lineNumber += 1;
    if (lineNumber > 1 && !line.includes('"customTitle"'))
      continue;
    const record = parseJson(line);
    if (record?.kind === 0) {
      title = typeof record.v?.customTitle === 'string' ? record.v.customTitle : '';
      continue;
    }
    // Only a root replacement changes the session title. Response objects can contain fields
    // with the same name, so accepting a nested path would misidentify the whole conversation.
    if (
      record?.kind === 1
      && Array.isArray(record.k)
      && record.k.length === 1
      && record.k[0] === 'customTitle'
    )
      title = typeof record.v === 'string' ? record.v : '';
  }

  return title;
}

// VS Code's setSessionTitle() writes the current GUI rename to this index without necessarily
// updating the journal. Read it once per workspace and keep the database strictly read-only.
function readIndexedTitles (hashRoot: string) {
  const titles = new Map<string, string>();
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(path.join(hashRoot, 'state.vscdb'), { readOnly: true });
    const row = database.prepare('SELECT value FROM ItemTable WHERE key = ?').get(CHAT_INDEX_KEY) as { value?: unknown } | undefined;
    const entries = parseJson(typeof row?.value === 'string' ? row.value : '')?.entries;
    if (!entries || typeof entries !== 'object')
      return titles;
    for (const [sessionId, entry] of Object.entries(entries)) {
      const title = (entry as { title?: unknown })?.title;
      if (SESSION_ID_PATTERN.test(sessionId) && typeof title === 'string' && title)
        titles.set(sessionId, title);
    }
  } catch {
    // The index is optional and can be absent, locked, or from an older VS Code version.
  } finally {
    try {
      database?.close();
    } catch {
      // Closing optional title metadata must not prevent journal fallback.
    }
  }
  return titles;
}

// The workspace index holds the current GUI title, including manual renames that VS Code does not
// write back to the journal. When the index has no entry, `--list` replays journal title changes.
export async function listSessions ({ withTitles = false, userDataRoot }: {
  withTitles?: boolean;
  userDataRoot?: string;
} = {}) {
  return (await discoverSessions({ withTitles, userDataRoot })).sessions;
}

function missingPath (error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function describeError (error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function discoverSessions ({ withTitles = false, userDataRoot }: {
  withTitles?: boolean;
  userDataRoot?: string;
} = {}) {
  const root = await resolveUserDataRoot({ userDataRoot });
  const sessions = [];
  const diagnostics: InventoryDiagnostic[] = [];
  for (const storageRoot of [path.join(root, 'User', 'workspaceStorage')]) {
    let hashes = [];
    try {
      hashes = await fs.readdir(storageRoot, { withFileTypes: true });
    } catch (error) {
      if (!missingPath(error)) {
        diagnostics.push({
          path: storageRoot,
          category: 'unreadable',
          description: describeError(error),
          affectsCandidateDiscovery: true,
        });
      }
      continue;
    }
    for (const hash of hashes) {
      if (!hash.isDirectory())
        continue;
      const hashRoot = path.join(storageRoot, hash.name);
      const indexedTitles = readIndexedTitles(hashRoot);
      const listed = await listJournalFiles(path.join(hashRoot, 'chatSessions'));
      diagnostics.push(...listed.diagnostics);
      for (const file of listed.files) {
        const { sessionId, path: sessionPath, mtimeMs } = file;
        const indexedTitle = indexedTitles.get(sessionId) ?? '';
        let title = indexedTitle;
        if (withTitles && !title) {
          try {
            title = await readSessionTitle(sessionPath);
          } catch {
            // Title is best-effort.
          }
        }
        sessions.push({ sessionId, hashRoot, sessionPath, mtimeMs, title, indexedTitle });
      }
    }
  }
  const globalStorageRoot = path.join(root, 'User', 'globalStorage');
  const emptyWindowDir = path.join(globalStorageRoot, 'emptyWindowChatSessions');
  const indexedTitles = readIndexedTitles(globalStorageRoot);
  const listed = await listJournalFiles(emptyWindowDir);
  diagnostics.push(...listed.diagnostics);
  for (const file of listed.files) {
    const { sessionId, path: sessionPath, mtimeMs } = file;
    const indexedTitle = indexedTitles.get(sessionId) ?? '';
    let title = indexedTitle;
    if (withTitles && !title) {
      try {
        title = await readSessionTitle(sessionPath);
      } catch {
        // Title is best-effort.
      }
    }
    sessions.push({ sessionId, hashRoot: globalStorageRoot, sessionPath, mtimeMs, title, indexedTitle });
  }
  return { sessions: sessions.sort((left, right) => right.mtimeMs - left.mtimeMs), diagnostics };
}

export interface SessionSelectionOptions {
  userDataRoot?: string;
  current?: boolean;
}

export class SessionSelectionError extends Error {
  constructor (message: string) {
    super(message);
    this.name = 'SessionSelectionError';
  }
}

async function validateJournalIdentity (sessionPath: string, sessionId: string) {
  const header = parseJson(await readFirstLine(sessionPath));
  assertLocalJournalSnapshot(header, sessionId);
}

function withinRoot (filePath: string, root: string) {
  const relative = path.relative(root, filePath);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function resolveSession (sourceArgument?: string, options: SessionSelectionOptions = {}): Promise<SessionLocation> {
  if (options.current && sourceArgument)
    throw new SessionSelectionError('Select either an explicit session or --current, not both.');
  if (!sourceArgument && !options.current)
    throw new SessionSelectionError('Choose an explicit session UUID or .jsonl path, or request --current. Use --list to discover sessions.');
  if (sourceArgument?.endsWith('.jsonl')) {
    const sessionPath = path.resolve(sourceArgument);
    const sessionId = path.basename(sessionPath, '.jsonl');
    if (!SESSION_ID_PATTERN.test(sessionId))
      throw new SessionSelectionError(`Transcript filename must be a session UUID: ${sourceArgument}`);
    if (options.userDataRoot !== undefined) {
      const root = await resolveUserDataRoot({ userDataRoot: options.userDataRoot });
      if (!withinRoot(sessionPath, root))
        throw new SessionSelectionError('Explicit journal path conflicts with --user-data-root.');
    }
    await validateJournalIdentity(sessionPath, sessionId);
    const hashRoot = path.dirname(path.dirname(sessionPath));
    return { sessionId, sessionPath, hashRoot, indexedTitle: readIndexedTitles(hashRoot).get(sessionId) };
  }
  const root = await resolveUserDataRoot({ userDataRoot: options.userDataRoot });
  if (sourceArgument) {
    const discovery = await discoverSessions({ userDataRoot: root });
    const sessions = discovery.sessions;
    const isPrefix = SESSION_ID_PREFIX_PATTERN.test(sourceArgument);
    const candidates = sessions.filter((session) => isPrefix
      ? session.sessionId.replaceAll('-', '').toLowerCase().startsWith(sourceArgument.toLowerCase())
      : session.sessionId.toLowerCase() === sourceArgument.toLowerCase());
    const distinctByPath = new Map();
    for (const candidate of candidates) {
      const resolvedPath = path.resolve(candidate.sessionPath);
      const key = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
      distinctByPath.set(key, candidate);
    }
    const matches = [...distinctByPath.values()];
    const blockingDiagnostics = discovery.diagnostics
      .filter((diagnostic) => diagnosticAffectsSelector(diagnostic, sourceArgument));
    if (blockingDiagnostics.length) {
      const failures = blockingDiagnostics.map((diagnostic) => `  ${diagnostic.path}: ${diagnostic.description}`);
      const alternatives = matches.map((match) => `  Local journal: ${match.sessionPath}`);
      const advice = alternatives.length
        ? `Use one precise source:\n${alternatives.join('\n')}`
        : 'Pass an exact .jsonl path to select a verified journal.';
      throw new SessionSelectionError(`Local candidate discovery is incomplete for ${sourceArgument}:\n${failures.join('\n')}\n${advice}`);
    }
    const matchingIds = [...new Set(matches.map((match) => match.sessionId))];
    if (isPrefix && matchingIds.length > 1)
      throw new SessionSelectionError(`Session ID prefix ${sourceArgument} is ambiguous. Matching Local IDs:\n${matchingIds.map((id) => `  ${id}`).join('\n')}\nPass a longer unique prefix or an exact .jsonl path.`);
    if (matches.length > 1)
      throw new SessionSelectionError(`Session ${sourceArgument} occurs in multiple journal files. Pass an exact .jsonl path to select one:\n${matches.map((match) => `  ${match.sessionPath}`).join('\n')}`);
    if (matches.length === 1) {
      await validateJournalIdentity(matches[0].sessionPath, matches[0].sessionId);
      return matches[0];
    }
    throw new SessionSelectionError(`No Local chat session matching ${sourceArgument} was found under ${root}. Run --list to see available sessions, set --user-data-root to the correct VS Code profile, or pass the exact .jsonl path.`);
  }
  const current = currentSessionFromEnv();
  if (!current)
    throw new SessionSelectionError('--current requires a verified Local VSCODE_TARGET_SESSION_LOG identity. No current session could be identified; pass an explicit source.');
  const storageRoot = path.join(root, 'User', 'workspaceStorage');
  const hashRelative = path.relative(storageRoot, current.hashRoot);
  if (!withinRoot(current.hashRoot, storageRoot) || !hashRelative || hashRelative.includes(path.sep))
    throw new SessionSelectionError('Current-session evidence conflicts with the selected VS Code user-data root.');
  const sessionPath = path.join(current.hashRoot, 'chatSessions', `${current.sessionId}.jsonl`);
  await validateJournalIdentity(sessionPath, current.sessionId);
  return { sessionId: current.sessionId, sessionPath, hashRoot: current.hashRoot, indexedTitle: readIndexedTitles(current.hashRoot).get(current.sessionId) };
}
