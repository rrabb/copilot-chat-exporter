import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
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

export function activeCopilotHome(env = process.env) {
  const configured = env.COPILOT_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), '.copilot');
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
 * An explicit project override is shared as-is and only new session folders are removed.
 */
export function createCopilotAutomationHome(options = {}) {
  const sourceEnv = options.env ?? process.env;
  const keepSessions = options.keepSessions ?? false;
  const configured = sourceEnv[AUTOMATION_COPILOT_HOME]?.trim();
  const ownsHome = !configured;
  const root = options.root ?? DEFAULT_AUTOMATION_HOME_ROOT;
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
