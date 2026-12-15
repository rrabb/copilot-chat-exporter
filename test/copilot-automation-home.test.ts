import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AUTOMATION_COPILOT_HOME, createCopilotAutomationHome, sweepStaleHomes, unsafeOverrideReason } from '../scripts/lib/copilot-automation-home.mjs';

test('automation home override refuses the real Copilot home and folders outside temp', () => {
  const realHome = path.join(os.homedir(), '.copilot');
  assert.match(unsafeOverrideReason(realHome), /real Copilot home/u);
  assert.match(unsafeOverrideReason(os.homedir()), /real Copilot home/u);
  assert.match(unsafeOverrideReason(path.join(os.homedir(), 'elsewhere-home')), /must be inside/u);
  assert.equal(unsafeOverrideReason(path.join(os.tmpdir(), 'cce-home')), '');
  assert.throws(() => createCopilotAutomationHome({ env: { [AUTOMATION_COPILOT_HOME]: realHome } }), /real Copilot home/u);
});

test('stale temporary homes are swept unless young or kept for debugging', (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cce-sweep-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const old = Date.now() / 1000 - 2 * 24 * 60 * 60;
  for (const name of ['home-stale', 'home-kept', 'home-young', 'other-stale']) {
    mkdirSync(path.join(root, name));
    writeFileSync(path.join(root, name, 'config.json'), '{}\n');
  }
  writeFileSync(path.join(root, 'home-kept', 'KEPT-FOR-DEBUGGING.txt'), 'kept\n');
  for (const name of ['home-stale', 'home-kept', 'other-stale'])
    utimesSync(path.join(root, name), old, old);
  assert.deepEqual(sweepStaleHomes(root), [path.join(root, 'home-stale')]);
  assert.deepEqual(['home-stale', 'home-kept', 'home-young', 'other-stale'].map((name) => existsSync(path.join(root, name))), [false, true, true, true]);

  const kept = createCopilotAutomationHome({ env: {}, root, keepSessions: true, copyAuthentication: false });
  kept.cleanup();
  assert.equal(existsSync(path.join(kept.home, 'KEPT-FOR-DEBUGGING.txt')), true);
});
