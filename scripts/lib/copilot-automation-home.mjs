import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const AUTOMATION_COPILOT_HOME = 'CCE_AUTOMATION_COPILOT_HOME';
export const DEFAULT_AUTOMATION_HOME_ROOT = path.join(
  REPOSITORY_ROOT,
  'temp-tool-output',
  'copilot-automation',
);

export const STALE_HOME_MS = 24 * 60 * 60 * 1000;
const KEPT_MARKER = 'KEPT-FOR-DEBUGGING.txt';

export function activeCopilotHome(env = process.env) {
  const configured = env.COPILOT_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), '.copilot');
}

function comparable(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInside(child, parent) {
  const relative = path.relative(comparable(parent), comparable(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Returns why an override is unsafe, or '' when it is allowed.
 * The real home would save checker chats into the user's history, and cleanup can't remove
 * their session-store.db rows. Other folders could hold data that isn't ours to clean.
 */
export function unsafeOverrideReason(configured, allowedRoots = [path.join(REPOSITORY_ROOT, 'temp-tool-output'), os.tmpdir()]) {
  const realHome = path.join(os.homedir(), '.copilot');
  if (isInside(realHome, configured))
    return `${AUTOMATION_COPILOT_HOME} must not be your real Copilot home (${realHome}) or a folder that contains it. Checker chats would appear in your chat history.`;
  if (!allowedRoots.some((root) => isInside(configured, root)))
    return `${AUTOMATION_COPILOT_HOME} must be inside ${allowedRoots.join(' or ')}. Got ${path.resolve(configured)}.`;
  return '';
}

/**
 * Removes temporary homes that an interrupted run left behind. They can hold a copied
 * config.json. Homes kept with --keep-sessions carry a marker and stay.
 */
export function sweepStaleHomes(root, now = Date.now(), maxAgeMs = STALE_HOME_MS) {
  const removed = [];
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return removed;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('home-'))
      continue;
    const home = path.join(root, entry.name);
    try {
      if (existsSync(path.join(home, KEPT_MARKER)) || now - statSync(home).mtimeMs < maxAgeMs)
        continue;
      rmSync(home, { recursive: true, force: true });
      removed.push(home);
    } catch {
      // Another run may be using or removing it. Try again next time.
    }
  }
  return removed;
}

function sessionEntries(home) {
  try {
    return new Set(readdirSync(path.join(home, 'session-state')));
  } catch (error) {
    if (error?.code === 'ENOENT')
      return new Set();
    throw error;
  }
}

/**
 * Gives one Copilot CLI automation run its own COPILOT_HOME.
 * An override is shared as-is and only new session folders are removed. It must sit in a
 * temp folder and never be the real Copilot home.
 */
export function createCopilotAutomationHome(options = {}) {
  const sourceEnv = options.env ?? process.env;
  const keepSessions = options.keepSessions ?? false;
  const configured = sourceEnv[AUTOMATION_COPILOT_HOME]?.trim();
  const ownsHome = !configured;
  const root = options.root ?? DEFAULT_AUTOMATION_HOME_ROOT;
  if (configured) {
    const unsafe = unsafeOverrideReason(configured, options.allowedOverrideRoots);
    if (unsafe)
      throw new Error(unsafe);
  }
  const swept = ownsHome ? sweepStaleHomes(root, options.now?.()) : [];
  if (ownsHome)
    mkdirSync(root, { recursive: true });
  const home = configured
    ? path.resolve(configured)
    : mkdtempSync(path.join(root, 'home-'));
  const copiedAuthConfig = path.join(home, 'config.json');
  let copiedAuthentication = false;
  let before;
  try {
    mkdirSync(home, { recursive: true });
    if (ownsHome && (options.copyAuthentication ?? true)) {
      const authConfig = path.join(options.authHome ?? activeCopilotHome(sourceEnv), 'config.json');
      if (existsSync(authConfig)) {
        copyFileSync(authConfig, copiedAuthConfig);
        copiedAuthentication = true;
      }
    }
    before = sessionEntries(home);
  } catch (error) {
    if (ownsHome)
      rmSync(home, { recursive: true, force: true });
    throw error;
  }
  let cleaned = false;

  return {
    home,
    ownsHome,
    swept,
    env: {
      ...sourceEnv,
      [AUTOMATION_COPILOT_HOME]: home,
      COPILOT_HOME: home,
    },
    cleanup() {
      if (cleaned)
        return;
      cleaned = true;
      if (keepSessions) {
        if (ownsHome && copiedAuthentication)
          rmSync(copiedAuthConfig, { force: true });
        if (ownsHome)
          writeFileSync(path.join(home, KEPT_MARKER), 'Kept by --keep-sessions. The stale-home sweep skips this folder. Delete it by hand when done.\n');
        return;
      }
      if (ownsHome) {
        rmSync(home, { recursive: true, force: true });
        return;
      }
      const sessionRoot = path.join(home, 'session-state');
      for (const entry of sessionEntries(home)) {
        if (!before.has(entry))
          rmSync(path.join(sessionRoot, entry), { recursive: true, force: true });
      }
    },
  };
}
