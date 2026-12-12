import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import type { CleanupCategory, CleanupReview } from '../src/session/cleanup-review.ts';
import {
  assertCleanupPathInsideRoot, buildCleanupScriptActions, formatCleanupPowerShellScript, writeCleanupRestoreScript,
} from '../src/session/cleanup-script.ts';

const exec = promisify(execFile);
const powershell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';

async function fixtureRoot (name: string): Promise<string> {
  const parent = path.resolve('temp-tool-output');
  await fs.mkdir(parent, { recursive: true });
  return fs.mkdtemp(path.join(parent, `261210-wi100-${name}-`));
}
async function removeFixture (root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}
function reviewFor (
  category: CleanupCategory,
  target: string,
  root: string,
  prompts = 0,
): CleanupReview {
  return {
    generatedAt: new Date().toISOString(),
    largeReviewOnlyBytes: 20 * 1024 * 1024,
    candidates: [{
      candidateId: 'cleanup:fixture',
      categories: [category],
      title: 'Fixture chat',
      selector: 'sdk-folder:/fixture',
      source: 'fixture',
      route: 'sdk-folder-scan',
      created: null,
      updated: new Date().toISOString(),
      ageDays: 0,
      prompts,
      responses: prompts > 0 ? 1 : 0,
      toolCalls: null,
      subagents: null,
      filesEdited: null,
      models: [],
      workspace: null,
      workspaceExists: null,
      workspaceStatus: null,
      mainFolderHint: null,
      location: null,
      lastOpenedIn: null,
      repository: null,
      hostType: null,
      repositoryHost: null,
      branch: null,
      gitRoot: null,
      headCommit: null,
      exportable: false,
      exportableReason: 'synthetic fixture',
      exported: false,
      running: false,
      recent: false,
      bytes: { value: 1, basis: 'empty-folder-files', complete: true },
      byteComposition: {
        mainBytes: null, subagentBytes: null, subagentScopes: null, workspaceBytes: 1, workspaceFiles: 1,
      },
      evidence: [{ code: category, confidence: 'recorded', text: 'fixture evidence', source: 'fixture' }],
      confidence: 'recorded',
      state: null,
      notes: [],
      changedDuringReview: false,
      scriptSources: [{ path: target, root, kind: 'sdk-folder' }],
      producer: { label: 'fixture producer', confidence: 'recorded', evidence: 'fixture' },
      oneShotSource: {
        cwd: category === 'one-shot-run' ? 'C:\\fixture\\project' : null,
        firstPromptPrefix: category === 'one-shot-run' ? 'Review this fixture…' : null,
      },
    }],
    categories: [{
      category, count: 1, knownBytes: 1, unknownBytes: 0,
    }],
    distinctCandidates: 1,
    knownBytes: 1,
    unknownByteCandidates: 0,
    changedDuringReview: 0,
    largeReviewOnlyCandidates: 0,
    largeReviewOnlyKnownBytes: 0,
    largeReviewOnlyUnknownBytes: 0,
    categoryStorageGroups: new Map([[category, 'files-on-disk']]),
    repositories: [],
  };
}
async function runScript (script: string, args: string[] = []) {
  return exec(powershell, ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], {
    windowsHide: true,
  });
}

test('cleanup script path checks require an exact child of the store root', () => {
  const root = path.resolve('temp-tool-output', 'store');
  assert.equal(assertCleanupPathInsideRoot(path.join(root, 'session'), root), 'session');
  assert.throws(() => assertCleanupPathInsideRoot(root, root), /outside its expected store root/u);
  assert.throws(() => assertCleanupPathInsideRoot(path.resolve(root, '..', 'other'), root),
    /outside its expected store root/u);
});

test('cleanup script generation refuses non-UUID SDK folders', async (t) => {
  const root = await fixtureRoot('non-uuid-sdk');
  t.after(() => removeFixture(root));
  const store = path.join(root, 'session-state');
  const target = path.join(store, '.session-operation-locks');
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'lock'), 'active');
  await assert.rejects(
    buildCleanupScriptActions(reviewFor('empty-sdk-folder', target, store), 'empty-sdk-folder'),
    /without a UUID folder name/u,
  );
});

test('cleanup script selectors keep only category row numbers and full selectors', async (t) => {
  const root = await fixtureRoot('selection');
  t.after(() => removeFixture(root));
  const store = path.join(root, 'session-state');
  const first = path.join(store, '11111111-2222-4333-8444-555555555555');
  const second = path.join(store, '22222222-2222-4333-8444-555555555555');
  await fs.mkdir(first, { recursive: true });
  await fs.mkdir(second, { recursive: true });
  await fs.writeFile(path.join(first, 'events.jsonl'), '{}\n');
  await fs.writeFile(path.join(second, 'events.jsonl'), '{}\n');
  const review = reviewFor('empty-sdk-folder', first, store);
  review.candidates.push({
    ...review.candidates[0]!,
    candidateId: 'cleanup:second',
    selector: 'sdk-folder:/second',
    scriptSources: [{ path: second, root: store, kind: 'sdk-folder' }],
  });
  const selected = await buildCleanupScriptActions(review, 'empty-sdk-folder', { only: ['2'] });
  assert.equal(selected.length, 1);
  assert.equal(selected[0]!.selector, 'sdk-folder:/second');
  const excluded = await buildCleanupScriptActions(review, 'empty-sdk-folder', { exclude: ['sdk-folder:/second'] });
  assert.equal(excluded[0]!.selector, 'sdk-folder:/fixture');
  await assert.rejects(
    buildCleanupScriptActions(review, 'empty-sdk-folder', { only: ['sdk-folder:/other'] }),
    /not in cleanup category 'empty-sdk-folder'/u,
  );
});

test('cleanup script generation refuses index-only, large-review and reparse targets', async (t) => {
  const root = await fixtureRoot('refusal');
  t.after(() => removeFixture(root));
  const store = path.join(root, 'session-state');
  const target = path.join(store, '11111111-2222-4333-8444-555555555555');
  const outside = path.join(root, 'outside');
  await fs.mkdir(target, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(target, 'events.jsonl'), '{}\n');
  await assert.rejects(
    buildCleanupScriptActions(reviewFor('fix-title', target, store), 'fix-title'),
    /no file-backed targets/u,
  );
  await assert.rejects(
    buildCleanupScriptActions(reviewFor('large-review-only', target, store), 'large-review-only'),
    /review-only/u,
  );
  const link = path.join(target, 'linked');
  try {
    await fs.symlink(outside, link, 'junction');
  } catch (error) {
    t.skip(`Junction fixture unavailable: ${String(error)}`);
    return;
  }
  await assert.rejects(
    buildCleanupScriptActions(reviewFor('empty-sdk-folder', target, store), 'empty-sdk-folder'),
    /symbolic link or junction/u,
  );
});

test('generated cleanup script has no item-removal commands and skips changed or locked sources', async (t) => {
  const root = await fixtureRoot('skip');
  t.after(() => removeFixture(root));
  const store = path.join(root, 'session-state');
  const target = path.join(store, '11111111-2222-4333-8444-555555555555');
  const quarantine = path.join(root, 'quarantine');
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'events.jsonl'), '{"type":"fixture"}\n');
  const actions = await buildCleanupScriptActions(reviewFor('empty-sdk-folder', target, store), 'empty-sdk-folder');
  const script = path.join(root, 'cleanup.ps1');
  const text = formatCleanupPowerShellScript(actions, path.resolve('src', 'cli.ts'), { quarantineBase: quarantine });
  await fs.writeFile(script, text);
  assert.doesNotMatch(text, /\bRemove-Item\b|RemoveFile|Delete\(/u);

  await fs.writeFile(path.join(target, 'inuse.1.lock'), 'active');
  const locked = await runScript(script, ['-Apply']);
  assert.match(locked.stdout, /SKIP|active session lock/u);
  assert.ok(await fs.stat(target));

  await fs.rm(path.join(target, 'inuse.1.lock'));
  const changedScriptActions = await buildCleanupScriptActions(
    reviewFor('empty-sdk-folder', target, store), 'empty-sdk-folder');
  await fs.writeFile(path.join(root, 'changed.ps1'),
    formatCleanupPowerShellScript(changedScriptActions, path.resolve('src', 'cli.ts'), {
      quarantineBase: path.join(root, 'changed-quarantine'),
    }));
  await fs.appendFile(path.join(target, 'events.jsonl'), 'changed\n');
  const changed = await runScript(path.join(root, 'changed.ps1'), ['-Apply']);
  assert.match(changed.stdout, /SKIP|changed since review/u);
  assert.ok(await fs.stat(target));
});

test('generated script fails helpfully when its tool entry is missing', async (t) => {
  const root = await fixtureRoot('missing-tool');
  t.after(() => removeFixture(root));
  const store = path.join(root, 'session-state');
  const target = path.join(store, '11111111-2222-4333-8444-555555555555');
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'events.jsonl'), '{}\n');
  const actions = await buildCleanupScriptActions(
    reviewFor('one-shot-run', target, store, 1), 'one-shot-run');
  const script = path.join(root, 'cleanup.ps1');
  const missingTool = path.join(root, 'missing-checkout', 'src', 'cli.ts');
  await fs.writeFile(script, formatCleanupPowerShellScript(actions, missingTool));
  await assert.rejects(runScript(script), (error: unknown) => {
    assert.match(String(error), /Cleanup script tool entry is missing:/u);
    assert.match(String(error), /Recreate this script from the current checkout/u);
    return true;
  });
});

test('generated scripts apply and restore a temporary fixture', async (t) => {
  const root = await fixtureRoot('roundtrip');
  t.after(() => removeFixture(root));
  const store = path.join(root, 'session-state');
  const target = path.join(store, '11111111-2222-4333-8444-555555555555');
  const quarantine = path.join(root, 'quarantine');
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'workspace.yaml'), 'id: fixture\n');
  const actions = await buildCleanupScriptActions(reviewFor('empty-sdk-folder', target, store), 'empty-sdk-folder');
  const script = path.join(root, 'cleanup.ps1');
  await fs.writeFile(script,
    formatCleanupPowerShellScript(actions, path.resolve('src', 'cli.ts'), { quarantineBase: quarantine }));

  const dryRun = await runScript(script);
  assert.match(dryRun.stdout, /Dry run only/u);
  assert.ok(await fs.stat(target));

  const applied = await runScript(script, ['-Apply']);
  assert.match(applied.stdout, /Cleanup summary: 1 moved/u);
  await assert.rejects(fs.stat(target), /ENOENT/u);
  const [runFolder] = await fs.readdir(quarantine);
  assert.ok(runFolder);
  const quarantineFolder = path.join(quarantine, runFolder!);
  const manifest = JSON.parse(await fs.readFile(path.join(quarantineFolder, 'manifest.json'), 'utf8'));
  assert.equal(manifest.entries.length, 1);
  assert.equal(manifest.entries[0].files, 1);
  assert.equal(manifest.entries[0].selector, 'sdk-folder:/fixture');
  const restore = path.join(quarantineFolder, 'restore.ps1');
  assert.ok(await fs.stat(restore));
  await fs.writeFile(restore, 'stale');
  assert.equal(await writeCleanupRestoreScript(quarantineFolder), restore);
  assert.match(await fs.readFile(restore, 'utf8'), /Dry run only/u);

  const restored = await runScript(restore, ['-Apply']);
  assert.match(restored.stdout, /Restore summary: 1 moved/u);
  assert.match(await fs.readFile(path.join(target, 'workspace.yaml'), 'utf8'), /id: fixture/u);
});

test('a failed export skips the move', async (t) => {
  const root = await fixtureRoot('export-failure');
  t.after(() => removeFixture(root));
  const store = path.join(root, 'session-state');
  const target = path.join(store, '11111111-2222-4333-8444-555555555555');
  const quarantine = path.join(root, 'quarantine');
  const failingTool = path.join(root, 'failing-tool.cjs');
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'events.jsonl'), '{"type":"user"}\n');
  await fs.writeFile(failingTool, "process.exit(7);\n");
  const actions = await buildCleanupScriptActions(
    reviewFor('one-shot-run', target, store, 1), 'one-shot-run');
  const script = path.join(root, 'cleanup.ps1');
  await fs.writeFile(script,
    formatCleanupPowerShellScript(actions, failingTool, { quarantineBase: quarantine }));
  assert.match(await fs.readFile(script, 'utf8'),
    /C:\\fixture\\project \| "Review this fixture…": 1, \d[\d,]* bytes/u);
  const result = await runScript(script, ['-Apply']);
  assert.match(result.stdout, /export failed/u);
  assert.ok(await fs.stat(target));
});
