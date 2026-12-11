import assert from 'node:assert/strict';
import { spawnSync as realSpawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  AI_CHARS_PER_TOKEN,
  AI_CLI_OVERHEAD_TOKENS,
  AI_COMPACTION_FRACTION,
  AI_DEFAULT_PROMPT_TOKENS,
  AI_MAX_PROMPT_TOKENS,
  AI_MIN_CHARS_PER_TOKEN,
  aiPromptTokenBudget,
  calibrateCharsPerToken,
  checkText,
  COPILOT_MODEL_CATALOG,
  collectReviewSources,
  exitCodeForFindings,
  findCopilotModel,
  findUncoveredFiles,
  formatUsageFooter,
  main,
  parseAiReview,
  parseArgs,
  parseDiffRanges,
  parseUsageReport,
  resolveCopilotModelId,
  reviewWithModel,
  selectCopilotModel,
} from '../scripts/check-prose.mjs';

const options = (values = {}) => ({
  all: false,
  fail: false,
  maxWords: 20,
  ai: false,
  model: 'claude-haiku-5.5',
  requestedModel: 'claude-haiku-5.5',
  modelSelection: null,
  reasoningEffort: null,
  maxAiCredits: 10,
  keepSessions: false,
  stdin: false,
  paths: [],
  ...values,
});

test('catalog enumerates the documented models with unique IDs', () => {
  assert.equal(COPILOT_MODEL_CATALOG.length, 34);
  assert.equal(new Set(COPILOT_MODEL_CATALOG.map((model) => model.id)).size, COPILOT_MODEL_CATALOG.length);
  assert.equal(findCopilotModel('Claude Haiku 5.5')?.id, 'claude-haiku-5.5');
  assert.equal(findCopilotModel('claude-opus-4.8-fast-mode')?.releaseStatus, 'preview');
  assert.equal(findCopilotModel('custom-enterprise-model'), undefined);
  assert.equal(resolveCopilotModelId('Claude Haiku 5.5'), 'claude-haiku-5.5');
  assert.equal(resolveCopilotModelId('custom-enterprise-model'), 'custom-enterprise-model');
});

test('catalog keeps current token prices separate from legacy premium multipliers', () => {
  const codex = findCopilotModel('gpt-5.3-codex');
  assert.equal(codex?.pricingUsdPerMillionTokens.default.input, 1.75);
  assert.equal(codex?.legacyPremiumMultiplier, 6);

  const haiku = findCopilotModel('claude-haiku-5.5');
  assert.equal(haiku?.pricingUsdPerMillionTokens.default.output, 0.5);
  assert.equal(haiku?.pricingUsdPerMillionTokens.longContext?.startsAboveInputTokens, 100_000);
  assert.equal(haiku?.pricingUsdPerMillionTokens.longContext?.pricing.input, 0.5);
  assert.equal(haiku?.legacyPremiumMultiplier, null);

  const carbon = findCopilotModel('gemini-4-carbon');
  assert.equal(carbon?.pricingPromotion?.endsOn, '2026-12-01');
  assert.equal(carbon?.pricingPromotion?.next?.input, 4);
});

test('model argument accepts a catalog name and keeps a custom ID', () => {
  assert.equal(parseArgs(['--stdin', '--model', 'Claude Haiku 5.5']).model, 'claude-haiku-5.5');
  assert.equal(parseArgs(['--stdin', '--model', 'my-company/model']).model, 'my-company/model');
});

test('default model is GPT-6 Luna', () => {
  const defaults = parseArgs(['--stdin']);
  assert.equal(defaults.model, 'gpt-6-luna');
  assert.equal(defaults.requestedModel, 'gpt-6-luna');
});

test('model lookup accepts case, spaces and short Haiku names', () => {
  const selectors = [
    'haiku-5.5',
    'haiku 5.5',
    'haiku',
    'claude haiku',
    'CLAUDE  HAIKU 5.5',
    'Claude-Haiku-5.5',
    'haiku5.5',
  ];
  for (const selector of selectors)
    assert.equal(resolveCopilotModelId(selector), 'claude-haiku-5.5');

  assert.equal(resolveCopilotModelId('Haiku 4.5'), 'claude-haiku-4.5');
  assert.equal(resolveCopilotModelId('haiku4.5'), 'claude-haiku-4.5');
  assert.equal(resolveCopilotModelId('KIMI K3'), 'kimi-k3');
  assert.equal(resolveCopilotModelId('MAI CODE 2'), 'mai-code-2');
});

test('model lookup selects the cheapest match for partial names', () => {
  const selection = selectCopilotModel('luna');
  assert.equal(selection.kind, 'cheapest');
  assert.equal(selection.model?.id, 'gpt-6-luna');
  assert.deepEqual(selection.matches.map((model) => model.id), ['gpt-6-luna', 'gpt-5.6-luna']);
  assert.equal(resolveCopilotModelId('codex'), 'gpt-5.3-codex');

  const options = parseArgs(['--stdin', '--ai', '--model', 'luna']);
  assert.equal(options.model, 'gpt-6-luna');
  assert.equal(options.requestedModel, 'luna');
  assert.equal(
    options.modelSelection?.message,
    '2 models matched "luna". Selected the cheapest model: gpt-6-luna.',
  );
});

function git(cwd: string, ...args: string[]) {
  const result = realSpawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

test('diff ranges merge changed hunks and recover a deletion line', () => {
  assert.deepEqual(parseDiffRanges([
    '@@ -1,2 +1,2 @@',
    ' old',
    '-removed',
    '+changed',
    '@@ -10,1 +10,0 @@',
  ].join('\n'), 12), [[1, 2], [10, 10]]);
});

test('deterministic findings use recommend severity', () => {
  const findings = checkText('A sentence; another sentence.\nA short line.', options());
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, 'recommend');
  assert.equal(findings[0].rule, 'semicolon');
});

test('plain avoid list is checked with technical exceptions', () => {
  const findings = checkText([
    'The old notes retain prior context.',
    'The proposed cadence needs review.',
    'Keep the swimlane as a diagram term.',
    'WI-040 has a Superseded status.',
  ].join('\n'), options());

  assert.deepEqual(findings.map((finding) => finding.rule), ['avoid-word', 'avoid-word']);
  assert.match(findings[0].message, /retain/u);
  assert.match(findings[1].message, /cadence/u);
  assert.match(findings[1].message, /name the action, result or owner/u);
  assert.deepEqual(findings.map((finding) => finding.line), [1, 2]);
});

test('word list catches inflections, restored words and exact technical phrases', () => {
  const lines = [
    'Leveraging the cache is crucial.',
    'This definitely codifies the rule.',
    'Notably, the demo is showcasing it.',
    'Prefix it with an underscore.',
    'Shrink the attack surface first.',
  ];
  const findings = checkText(lines.join('\n'), options());
  const byLine = (line: number) => findings.filter((finding) => finding.line === line).map((finding) => finding.rule);

  assert.deepEqual(byLine(1), ['avoid-word', 'avoid-word']);
  assert.deepEqual(byLine(2), ['avoid-word', 'avoid-word']);
  assert.deepEqual(byLine(3), ['avoid-word', 'avoid-word']);
  assert.deepEqual(byLine(4), []);
  assert.deepEqual(byLine(5), []);
});

test('policy word lists are skipped only in the policy files', () => {
  const text = '## Words\n\nWords like retain belong here.\n\n## Next\n';
  assert.equal(checkText(text, options(), undefined, 'notes.md').length, 1);
  assert.equal(checkText(text, options(), undefined, path.join('x', 'writing-style.instructions.md')).length, 0);
});

test('AI mode holds word-list hits aside and keeps other deterministic rules', (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cce-prose-ai-split-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'draft.md');
  writeFileSync(file, 'We retain the cache; it helps.\n');

  const [deterministic] = collectReviewSources(options({ all: true, paths: [file] }), { cwd: root });
  assert.deepEqual(deterministic.findings.map((finding) => finding.rule).sort(), ['avoid-word', 'semicolon']);

  const [ai] = collectReviewSources(options({ all: true, ai: true, paths: [file] }), { cwd: root });
  assert.deepEqual(ai.findings.map((finding) => finding.rule), ['semicolon']);
  assert.deepEqual(ai.wordFallback?.map((finding) => finding.rule), ['avoid-word']);
  assert.deepEqual(ai.passages[0].deterministic.map((finding) => finding.rule), ['semicolon']);
});

test('file scope uses changed lines only for dirty tracked files', (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cce-prose-scope-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init');
  const tracked = path.join(root, 'tracked.md');
  writeFileSync(tracked, 'First line.\nOriginal line.\nLast line.\n');
  git(root, 'add', 'tracked.md');
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'initial');

  const clean = collectReviewSources(options({ paths: [tracked] }), { cwd: root });
  assert.equal(clean[0].scope.name, 'clean');
  assert.deepEqual(clean[0].scope.ranges, [[1, 3]]);

  writeFileSync(tracked, 'First line.\nChanged line; second clause.\nLast line.\n');
  const dirty = collectReviewSources(options({ paths: [tracked] }), { cwd: root });
  assert.equal(dirty[0].scope.name, 'git-changed');
  assert.deepEqual(dirty[0].scope.ranges, [[2, 2]]);
  assert.deepEqual(dirty[0].findings.map((finding) => finding.line), [2]);
  assert.equal(dirty[0].passages[0].reviewText, 'Changed line; second clause.');
  assert.deepEqual(dirty[0].passages[0].reviewRanges, [[2, 2]]);

  const full = collectReviewSources(options({ all: true, paths: [tracked] }), { cwd: root });
  assert.equal(full[0].scope.name, 'all');
  assert.deepEqual(full[0].scope.ranges, [[1, 3]]);

  const untracked = path.join(root, 'new.md');
  writeFileSync(untracked, 'One line; another clause.\n');
  const added = collectReviewSources(options({ paths: [untracked] }), { cwd: root });
  assert.equal(added[0].scope.name, 'untracked');
  assert.deepEqual(added[0].scope.ranges, [[1, 1]]);
});

test('AI findings require structured severity and source identity', () => {
  const text = JSON.stringify({
    review: 'complete',
    findings: [{
      severity: 'blocker',
      source: 'S1P1',
      quote: 'ambiguous words',
      reason: 'The source meaning is unclear.',
      suggestion: 'Name the source behavior.',
    }],
  });
  assert.equal(parseAiReview(text, ['S1P1']).findings[0].severity, 'blocker');
  assert.throws(() => parseAiReview('FAIL', ['S1P1']), /JSON/u);
});

test('exit policy fails deterministic recommendations and AI blockers only', () => {
  assert.equal(exitCodeForFindings(options(), { deterministicRecommend: 0, blocker: 0 }), 0);
  assert.equal(exitCodeForFindings(options({ fail: true }), { deterministicRecommend: 1, blocker: 0 }), 1);
  assert.equal(exitCodeForFindings(options({ fail: true, ai: false }), { deterministicRecommend: 0, blocker: 1 }), 0);
  assert.equal(exitCodeForFindings(options({ fail: true, ai: true }), { deterministicRecommend: 0, blocker: 1 }), 1);
});

test('usage report reads the CLI billing and token fields', () => {
  const usage = parseUsageReport(JSON.stringify({
    totalNanoAiu: 90000000,
    totalPremiumRequestCost: 1,
    modelMetrics: {
      'claude-haiku-5.5': {
        inputTokens: 1000,
        outputTokens: 200,
        cacheReadTokens: 300,
        cacheWriteTokens: 40,
        reasoningTokens: 50,
        requests: { count: 2, cost: 1 },
      },
    },
    agentMetrics: {
      main: { invocationCount: 1 },
    },
  }));
  assert.equal(usage.credits, 0.09);
  assert.equal(usage.premium, 1);
  assert.equal(usage.requests, 2);
  assert.deepEqual(usage.models, ['claude-haiku-5.5']);
  assert.deepEqual(usage.tokens, { input: 1000, output: 200, cacheRead: 300, cacheWrite: 40, reasoning: 50 });
});

type FakeResult = string | ((prompt: string) => string);

function fakeCopilotResponse(result: FakeResult, usagePaths: string[], prompts: string[] = [], inputTokens = 100) {
  return (command: string, args: string[], spawnOptions: Record<string, unknown> = {}) => {
    if (args[0] === '--version')
      return { status: 0, stdout: 'GitHub Copilot CLI 1.0.116.\n', stderr: '' };
    assert.equal(command, 'copilot');
    const prompt = String(spawnOptions.input);
    prompts.push(prompt);
    const usageFlag = args.indexOf('--usage-output-file');
    assert.ok(usageFlag >= 0);
    const usagePath = args[usageFlag + 1];
    usagePaths.push(usagePath);
    writeFileSync(usagePath, JSON.stringify({
      totalNanoAiu: 10000000,
      totalPremiumRequestCost: 1,
      modelMetrics: {
        'claude-haiku-5.5': {
          inputTokens,
          outputTokens: 20,
          cacheReadTokens: 10,
          cacheWriteTokens: 0,
          reasoningTokens: 5,
        },
      },
    }));
    return { status: 0, stdout: typeof result === 'function' ? result(prompt) : result, stderr: '' };
  };
}

type PromptPassage = { id: string; text: string; review?: string; found?: string[] };

// Reads the <file> blocks back out of a prompt.
function promptFiles(prompt: string) {
  return [...prompt.matchAll(/<file path=("[^"\n]*")>\n(.*)\n<\/file>/gu)].map((match) => ({
    path: JSON.parse(match[1]) as string,
    passages: (JSON.parse(match[2]) as { passages: PromptPassage[] }).passages,
  }));
}

// Answers like a model that accounts for every file in the prompt.
const coveringResponse = (findings: unknown[] = [], skip: string[] = [], filterFindings = true) => (prompt: string) =>
  JSON.stringify({
    review: 'complete',
    files: promptFiles(prompt).filter((file) => !skip.includes(file.path)).map((file) => {
      const last = file.passages.at(-1)!;
      return { path: file.path, last: last.id, quote: last.text.split('\n')[0] };
    }),
    findings: findings.filter((finding) => !filterFindings || promptFiles(prompt)
      .some((file) => file.passages.some((passage) => passage.id === (finding as { source: string }).source))),
  });

function reviewSource(name: string, sourceIndex: number, passageTexts = ['Clear text.']) {
  return {
    name,
    text: passageTexts.join('\n'),
    findings: [],
    scope: { name: 'all', ranges: [[1, passageTexts.length]] },
    passages: passageTexts.map((text, passageIndex) => ({
      id: `S${sourceIndex + 1}P${passageIndex + 1}`,
      source: name,
      startLine: passageIndex + 1,
      endLine: passageIndex + 1,
      text,
      deterministic: [],
    })),
  };
}

test('AI review packs three small sources into one covered batch', () => {
  const usagePaths: string[] = [];
  const prompts: string[] = [];
  const response = coveringResponse();
  const names = ['one.md', 'two.md', 'three.md'];
  const sources = names.map((name, index) => reviewSource(name, index));
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse(response, usagePaths, prompts),
    now: (() => { let value = 0; return () => { value += 100; return value; }; })(),
  });
  assert.equal(result.error, undefined);
  assert.equal(usagePaths.length, 1);
  assert.deepEqual(promptFiles(prompts[0]).map((file) => file.path), names);
  assert.ok(usagePaths.every((file) => !existsSync(file)));
  assert.equal(result.usage.credits, 0.01);
  assert.match(formatUsageFooter(result, 3, 3), /sources=3/u);
  assert.match(formatUsageFooter(result, 3, 3), /reruns=0 \| uncovered=0/u);
});

test('AI calls use an isolated Copilot home and remove its session state', (context) => {
  const testRoot = path.join(process.cwd(), 'temp-tool-output', 'wi102-tests');
  mkdirSync(testRoot, { recursive: true });
  const root = mkdtempSync(path.join(testRoot, 'isolated-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const authHome = path.join(root, 'auth-source');
  mkdirSync(authHome, { recursive: true });
  writeFileSync(path.join(authHome, 'config.json'), '{"lastLoggedInUser":{"host":"example.test","login":"fixture"}}\n');
  const homes: string[] = [];
  const delegate = fakeCopilotResponse(coveringResponse(), []);
  const runner = (command: string, args: string[], spawnOptions: Record<string, any> = {}) => {
    const childEnv = spawnOptions.env;
    assert.ok(childEnv);
    assert.equal(childEnv.COPILOT_HOME, childEnv.CCE_AUTOMATION_COPILOT_HOME);
    assert.equal(path.dirname(childEnv.COPILOT_HOME), root);
    assert.equal(
      readFileSync(path.join(childEnv.COPILOT_HOME, 'config.json'), 'utf8'),
      '{"lastLoggedInUser":{"host":"example.test","login":"fixture"}}\n',
    );
    homes.push(childEnv.COPILOT_HOME);
    if (args[0] !== '--version') {
      assert.ok(args.includes('--sync-session=off'));
      const session = path.join(childEnv.COPILOT_HOME, 'session-state', 'stub-session');
      mkdirSync(session, { recursive: true });
      writeFileSync(path.join(session, 'events.jsonl'), '{}\n');
    }
    return delegate(command, args, spawnOptions);
  };

  const result = reviewWithModel([reviewSource('one.md', 0)], options({ ai: true }), {
    automationHomeRoot: root,
    authenticationHome: authHome,
    copyAuthentication: true,
    spawnSync: runner,
  });

  assert.equal(result.error, undefined);
  assert.equal(homes.length, 2);
  assert.equal(new Set(homes).size, 1);
  assert.equal(existsSync(homes[0]), false);
});

test('AI calls honor an automation home override and keep only older sessions', (context) => {
  const testRoot = path.join(process.cwd(), 'temp-tool-output', 'wi102-tests');
  mkdirSync(testRoot, { recursive: true });
  const root = mkdtempSync(path.join(testRoot, 'override-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const oldSession = path.join(root, 'session-state', 'old-session');
  mkdirSync(oldSession, { recursive: true });
  writeFileSync(path.join(oldSession, 'events.jsonl'), '{}\n');
  const delegate = fakeCopilotResponse(coveringResponse(), []);
  const runner = (command: string, args: string[], spawnOptions: Record<string, any> = {}) => {
    assert.equal(spawnOptions.env?.COPILOT_HOME, root);
    if (args[0] !== '--version') {
      const session = path.join(root, 'session-state', 'new-session');
      mkdirSync(session, { recursive: true });
      writeFileSync(path.join(session, 'events.jsonl'), '{}\n');
    }
    return delegate(command, args, spawnOptions);
  };

  const result = reviewWithModel([reviewSource('one.md', 0)], options({ ai: true }), {
    env: { ...process.env, CCE_AUTOMATION_COPILOT_HOME: root },
    spawnSync: runner,
  });

  assert.equal(result.error, undefined);
  assert.equal(existsSync(oldSession), true);
  assert.equal(existsSync(path.join(root, 'session-state', 'new-session')), false);
  assert.equal(existsSync(root), true);
});

test('keep-sessions leaves the isolated Copilot home for debugging', (context) => {
  const testRoot = path.join(process.cwd(), 'temp-tool-output', 'wi102-tests');
  mkdirSync(testRoot, { recursive: true });
  const root = mkdtempSync(path.join(testRoot, 'kept-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const authHome = path.join(root, 'auth-source');
  mkdirSync(authHome, { recursive: true });
  writeFileSync(path.join(authHome, 'config.json'), '{"lastLoggedInUser":{}}\n');
  let home = '';
  const delegate = fakeCopilotResponse(coveringResponse(), []);
  const runner = (command: string, args: string[], spawnOptions: Record<string, any> = {}) => {
    home = spawnOptions.env.COPILOT_HOME;
    if (args[0] !== '--version') {
      const session = path.join(home, 'session-state', 'kept-session');
      mkdirSync(session, { recursive: true });
      writeFileSync(path.join(session, 'events.jsonl'), '{}\n');
    }
    return delegate(command, args, spawnOptions);
  };

  const result = reviewWithModel([reviewSource('one.md', 0)], options({ ai: true, keepSessions: true }), {
    automationHomeRoot: root,
    authenticationHome: authHome,
    copyAuthentication: true,
    spawnSync: runner,
  });

  assert.equal(result.error, undefined);
  assert.equal(existsSync(path.join(home, 'session-state', 'kept-session')), true);
  assert.equal(existsSync(path.join(home, 'config.json')), false);
});

test('AI review splits four small sources at the three-file boundary', () => {
  const prompts: string[] = [];
  const names = ['one.md', 'two.md', 'three.md', 'four.md'];
  const sources = names.map((name, index) => reviewSource(name, index));
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse(coveringResponse(), [], prompts),
  });
  assert.equal(result.error, undefined);
  assert.deepEqual(
    prompts.map((prompt) => promptFiles(prompt).map((file) => file.path)),
    [['one.md', 'two.md', 'three.md'], ['four.md']],
  );
  assert.deepEqual(result.metadata.uncovered, []);
});

test('AI review keeps a 51-passage source separate from a small source', () => {
  const prompts: string[] = [];
  const long = reviewSource('long.md', 0, Array.from({ length: 51 }, (_, index) => `Passage ${index + 1}.`));
  const small = reviewSource('small.md', 1);
  const result = reviewWithModel([long, small], options({ ai: true }), {
    spawnSync: fakeCopilotResponse(coveringResponse(), [], prompts),
  });
  assert.equal(result.error, undefined);
  assert.deepEqual(
    prompts.map((prompt) => promptFiles(prompt).map((file) => file.path)),
    [['long.md'], ['small.md']],
  );
  assert.equal(promptFiles(prompts[0])[0].passages.length, 51);
});

test('AI review splits small sources when the mixed prompt exceeds its cap', () => {
  const prompts: string[] = [];
  const sources = ['one.md', 'two.md'].map((name, index) =>
    reviewSource(name, index, ['x'.repeat(13_000)]));
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse(coveringResponse(), [], prompts),
  });
  assert.equal(result.error, undefined);
  assert.deepEqual(
    prompts.map((prompt) => promptFiles(prompt).map((file) => file.path)),
    [['one.md'], ['two.md']],
  );
  assert.ok(prompts.every((prompt) => prompt.length < 50_000));
});

test('AI review reruns a skipped file alone and keeps the rerun findings for it', () => {
  const prompts: string[] = [];
  const sources = ['one.md', 'two.md'].map((source, sourceIndex) => ({
    name: source,
    text: 'Clear text.',
    findings: [],
    scope: { name: 'all', ranges: [[1, 1]] },
    passages: [{ id: `S${sourceIndex + 1}P1`, source, startLine: 1, endLine: 1, text: 'Clear text here.', deterministic: [] }],
  }));
  const finding = (source: string, quote: string) => ({ severity: 'recommend', source, quote, reason: 'r', suggestion: 's' });
  // The first call skips two.md but returns a stray finding for it. The rerun covers it.
  const responses = [
    coveringResponse([finding('S1P1', 'first'), finding('S2P1', 'stray')], ['two.md']),
    coveringResponse([finding('S2P1', 'rerun')]),
  ];
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse((prompt) => responses[prompts.length - 1](prompt), [], prompts),
  });
  assert.equal(result.error, undefined);
  assert.equal(prompts.length, 2);
  assert.deepEqual(promptFiles(prompts[1]).map((file) => file.path), ['two.md']);
  assert.deepEqual(result.findings.map((item) => item.quote), ['first', 'rerun']);
  assert.equal(result.metadata.reruns, 1);
  assert.deepEqual(result.metadata.uncovered, []);
  assert.equal(result.usage.credits, 0.02);
});

test('AI review treats missing coverage in a single-file batch as an error', () => {
  const prompts: string[] = [];
  const result = reviewWithModel(clearSource(), options({ ai: true }), {
    spawnSync: fakeCopilotResponse(JSON.stringify({ review: 'complete', findings: [] }), [], prompts),
  });
  assert.ok(result.error);
  assert.match(result.error, /one\.md/u);
  assert.equal(prompts.length, 1);
  assert.deepEqual(result.metadata.uncovered, ['one.md']);
  assert.match(formatUsageFooter(result, 1, 1), /reruns=0 \| uncovered=one\.md/u);
});

test('AI review keeps valid findings when a coverage retry fails', () => {
  const prompts: string[] = [];
  const sources = ['one.md', 'two.md'].map((name, index) => reviewSource(name, index));
  const finding = { severity: 'recommend', source: 'S1P1', quote: 'Clear', reason: 'r', suggestion: 's' };
  const responses = [
    coveringResponse([finding], ['two.md']),
    () => 'FAIL',
  ];
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse((prompt) => responses[prompts.length - 1](prompt), [], prompts),
  });
  assert.match(result.error ?? '', /JSON|expected/u);
  assert.deepEqual(result.findings, [finding]);
  assert.deepEqual(result.metadata.uncovered, ['two.md']);
  assert.equal(result.metadata.reruns, 1);
  assert.deepEqual(promptFiles(prompts[1]).map((file) => file.path), ['two.md']);
});

test('coverage needs the last passage id and a quote from it', () => {
  const passages = [
    { id: 'S1P1', source: 'a.md', text: 'First part.' },
    { id: 'S1P2', source: 'a.md', text: 'The `final` passage text.' },
  ];
  const entry = (last: string, quote: string) => [{ path: 'a.md', last, quote }];
  assert.deepEqual(findUncoveredFiles(passages, entry('S1P2', 'the  final passage')), []);
  assert.deepEqual(findUncoveredFiles(passages, entry('S1P1', 'First part')), ['a.md']);
  assert.deepEqual(findUncoveredFiles(passages, entry('S1P2', 'invented words')), ['a.md']);
  assert.deepEqual(findUncoveredFiles(passages, []), ['a.md']);
});

test('AI review batches inputs over the model budget', () => {
  const usagePaths: string[] = [];
  const args: string[][] = [];
  const response = coveringResponse();
  const size = aiPromptTokenBudget('claude-haiku-5.5') * AI_CHARS_PER_TOKEN * 2;
  const sources = [{
    name: 'large.md',
    text: 'x'.repeat(size),
    findings: [],
    scope: { name: 'all', ranges: [[1, 1]] },
    passages: [{
      id: 'S1P1',
      source: 'large.md',
      startLine: 1,
      endLine: 1,
      text: 'x'.repeat(size),
      deterministic: [],
    }],
  }];
  const fake = fakeCopilotResponse(response, usagePaths);
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: (command: string, callArgs: string[], spawnOptions?: Record<string, unknown>) => {
      args.push(callArgs);
      return fake(command, callArgs, spawnOptions);
    },
  });
  assert.equal(result.error, undefined);
  assert.ok(usagePaths.length > 1);
  assert.equal(result.metadata.batches, usagePaths.length);
  assert.equal(result.usage.credits, usagePaths.length * 0.01);
  const reviewCall = args.find((callArgs) => callArgs.includes('--model'));
  assert.ok(reviewCall);
  assert.equal(reviewCall[reviewCall.indexOf('--context') + 1], 'default');
  // A bare --available-tools gives the model every tool. The empty value turns them off.
  assert.equal(reviewCall[reviewCall.indexOf('--available-tools') + 1], '');
  assert.match(formatUsageFooter(result, 1, 1), new RegExp(`budget=${aiPromptTokenBudget('claude-haiku-5.5')} tokens/batch`, 'u'));
});

test('characters-per-token calibration only lowers the ratio', () => {
  const usage = (input: number, requests: number | null = 1) => ({
    tokens: { input, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    requests,
  });
  assert.equal(calibrateCharsPerToken(2.75, 20_000, usage(10_000)), 2);
  assert.equal(calibrateCharsPerToken(2.75, 40_000, usage(10_000)), 2.75);
  assert.equal(calibrateCharsPerToken(2.75, 20_000, usage(20_000, 2)), 2);
  assert.equal(calibrateCharsPerToken(2.75, 1_000, usage(10_000)), AI_MIN_CHARS_PER_TOKEN);
  assert.equal(calibrateCharsPerToken(2.75, 20_000, usage(0)), 2.75);
});

test('AI review shrinks later batches after a dense batch', () => {
  const usagePaths: string[] = [];
  const prompts: string[] = [];
  const response = coveringResponse();
  const passages = Array.from({ length: 60 }, (_, index) => ({
    id: `S1P${index + 1}`,
    source: 'dense.md',
    startLine: index + 1,
    endLine: index + 1,
    text: 'y'.repeat(10_000),
    deterministic: [],
  }));
  const sources = [{
    name: 'dense.md',
    text: '',
    findings: [],
    scope: { name: 'all', ranges: [[1, 60]] },
    passages,
  }];
  // Reports 1 token per 2 prompt characters, denser than the 2.75 start ratio.
  const firstCap = aiPromptTokenBudget('claude-haiku-5.5') * AI_CHARS_PER_TOKEN;
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse(response, usagePaths, prompts, Math.ceil(firstCap / 2)),
  });
  assert.equal(result.error, undefined);
  assert.ok(prompts.length >= 3);
  assert.ok(result.metadata.charsPerToken);
  assert.ok(result.metadata.charsPerToken.final < AI_CHARS_PER_TOKEN);
  assert.ok(prompts[1].length < prompts[0].length);
  assert.match(formatUsageFooter(result, 1, 60), /charsPerToken=2\.75->\d/u);
});

test('AI prompt budget stays under the CLI compaction point', () => {
  assert.equal(aiPromptTokenBudget('claude-haiku-5.5'),
    100_000 * AI_COMPACTION_FRACTION - AI_CLI_OVERHEAD_TOKENS);
  const wide = COPILOT_MODEL_CATALOG.find((model) =>
    (model.pricingUsdPerMillionTokens.longContext?.startsAboveInputTokens ?? 0) >= 200_000);
  assert.ok(wide);
  assert.equal(aiPromptTokenBudget(wide.id), AI_MAX_PROMPT_TOKENS);
  assert.equal(aiPromptTokenBudget('local-model'), AI_DEFAULT_PROMPT_TOKENS);
});

test('AI review drops bad findings and keeps the valid ones', () => {
  const text = JSON.stringify({ review: 'complete', files: [{
    path: 'one.md',
    last: 'S1P1',
    quote: 'Clear text',
  }], findings: [
    { severity: 'recommend', source: 'docs/a.md:L16', quote: 'q', reason: 'r', suggestion: 's' },
    { severity: 'urgent', source: 'S1P1', quote: 'q', reason: 'r', suggestion: 's' },
    { severity: 'consider', source: 'S1P1', quote: 'q', reason: 'r', suggestion: 's' },
  ] });
  const review = parseAiReview(text, ['S1P1']);
  assert.deepEqual(review.findings.map((finding) => finding.severity), ['consider']);
  assert.deepEqual(review.dropped, [
    { source: 'docs/a.md:L16', reason: 'unknown passage' },
    { reason: 'invalid finding' },
  ]);

  const result = reviewWithModel(clearSource(), options({ ai: true }), {
    spawnSync: fakeCopilotResponse(text, []),
  });
  assert.equal(result.error, undefined);
  assert.equal(result.findings.length, 1);
  assert.match(formatUsageFooter(result, 1, 1), /dropped=2/u);
});

test('AI prompt encodes passages by file with line ranges and review scope', () => {
  const prompts: string[] = [];
  const sources = [{
    name: 'one.md',
    text: '',
    findings: [],
    scope: { name: 'git-changed', ranges: [[3, 3]] },
    passages: [{
      id: 'S1P1',
      source: 'one.md',
      startLine: 2,
      endLine: 4,
      text: 'Before.\nChanged; line.\nAfter.',
      reviewRanges: [[3, 3]],
      deterministic: [{ line: 3, rule: 'semicolon', message: 'm' }],
    }],
  }];
  reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse(coveringResponse(), [], prompts),
  });
  const files = promptFiles(prompts[0]);
  assert.deepEqual(files, [{ path: 'one.md', passages: [{
    id: 'S1P1', lines: '2-4', text: 'Before.\nChanged; line.\nAfter.', review: '3', found: ['3 semicolon'],
  }] }]);
});

test('long passages split into pieces with their own review lines and findings', () => {
  const prompts: string[] = [];
  const line = 'z'.repeat(1000);
  const lines = Array.from({ length: 600 }, () => line);
  const sources = [{
    name: 'long.md',
    text: '',
    findings: [],
    scope: { name: 'git-changed', ranges: [[1, 1], [600, 600]] },
    passages: [{
      id: 'S1P1',
      source: 'long.md',
      startLine: 1,
      endLine: 600,
      text: lines.join('\n'),
      reviewRanges: [[1, 1], [600, 600]],
      deterministic: [{ line: 600, rule: 'semicolon', message: 'm' }],
    }],
  }];
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse(coveringResponse(), [], prompts),
  });
  assert.equal(result.error, undefined);
  const pieces = prompts.flatMap((prompt) => promptFiles(prompt)[0].passages);
  // Middle pieces have no review lines, so they are skipped.
  assert.ok(pieces.length >= 2);
  assert.ok(pieces.every((piece: { id: string }) => /^S1P1\.\d+$/u.test(piece.id)));
  const first = pieces[0];
  const last = pieces.at(-1);
  assert.ok(first);
  assert.ok(last);
  assert.equal(first.review, '1');
  assert.equal(first.found, undefined);
  assert.equal(last.review, '600');
  assert.deepEqual(last.found, ['600 semicolon']);
});

test('the credit cap stops before the next batch once the spent credits reach it', () => {
  assert.equal(parseArgs(['--stdin']).maxAiCredits, 10);
  assert.equal(parseArgs(['--stdin', '--max-ai-credits', '0.5']).maxAiCredits, 0.5);
  assert.throws(() => parseArgs(['--stdin', '--max-ai-credits', '0']), /Usage/u);
  assert.throws(() => parseArgs(['--stdin', '--max-ai-credits', 'lots']), /Usage/u);

  const args: string[][] = [];
  const usagePaths: string[] = [];
  const passages = Array.from({ length: 60 }, (_, index) => ({
    id: `S1P${index + 1}`, source: 'big.md', startLine: index + 1, endLine: index + 1,
    text: 'w'.repeat(10_000), deterministic: [],
  }));
  const sources = [{ name: 'big.md', text: '', findings: [], scope: { name: 'all', ranges: [[1, 60]] }, passages }];
  const finding = { severity: 'recommend', source: 'S1P1', quote: 'q', reason: 'r', suggestion: 's' };
  const fake = fakeCopilotResponse(coveringResponse([finding], [], false), usagePaths);
  // Each fake batch reports 0.01 credits, so a 0.015 cap allows 2 batches.
  const result = reviewWithModel(sources, options({ ai: true, maxAiCredits: 0.015 }), {
    spawnSync: (command: string, callArgs: string[], spawnOptions?: Record<string, unknown>) => {
      args.push(callArgs);
      return fake(command, callArgs, spawnOptions);
    },
  });
  assert.ok(args.length > 2);
  assert.ok(args.every((callArgs) => !callArgs.includes('--max-ai-credits')));
  assert.match(result.error ?? '', /Stopped before call 3: the 0\.015-credit cap is spent/u);
  assert.equal(result.metadata.batches, usagePaths.length);
  assert.deepEqual(result.metadata.uncovered, ['big.md']);
  // Batch 2 doesn't hold S1P1, so its copy of the finding is dropped.
  assert.equal(result.findings.length, 1);
  assert.equal(result.metadata.droppedFindings, 1);
  const footer = formatUsageFooter(result, 1, 60);
  assert.match(footer, /batches=2 .*uncovered=big\.md/u);
  assert.match(footer, /maxCredits=0\.015/u);
});

const clearSource = () => [{
  name: 'one.md',
  text: 'Clear text.',
  findings: [],
  scope: { name: 'all', ranges: [[1, 1]] },
  passages: [{ id: 'S1P1', source: 'one.md', startLine: 1, endLine: 1, text: 'Clear text.', deterministic: [] }],
}];

test('AI prompt sends the core and reference writing rules with their paths', () => {
  const prompts: string[] = [];
  const response = coveringResponse();
  const result = reviewWithModel(clearSource(), options({ ai: true }), {
    spawnSync: fakeCopilotResponse(response, [], prompts),
  });
  assert.equal(result.error, undefined);
  assert.equal(prompts.length, 1);
  const prompt = prompts[0];
  const reference = readFileSync(new URL('../.github/instructions/writing-style-reference.md', import.meta.url), 'utf8');
  const coreHeading = prompt.indexOf('CORE WRITING RULES (.github/instructions/writing-style.instructions.md, wins on conflict):');
  const referenceHeading = prompt.indexOf('REFERENCE WRITING RULES (.github/instructions/writing-style-reference.md,');
  assert.ok(coreHeading >= 0);
  assert.ok(referenceHeading > coreHeading);
  const files = prompt.indexOf('FILES TO REVIEW (1):\n<file path="one.md">');
  assert.ok(files > referenceHeading);
  // The task comes after the long inputs.
  assert.ok(prompt.indexOf('\nTASK\n') > files);
  assert.ok(prompt.includes(reference.trim()));
});

test('AI review names a writing-style file it cannot read', (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cce-prose-style-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const styleFiles = {
    core: {
      path: '.github/instructions/writing-style.instructions.md',
      url: new URL('../.github/instructions/writing-style.instructions.md', import.meta.url),
    },
    reference: { path: 'missing-reference.md', url: pathToFileURL(path.join(root, 'missing-reference.md')) },
  };
  assert.throws(
    () => reviewWithModel(clearSource(), options({ ai: true }), {
      spawnSync: fakeCopilotResponse('{}', []),
      styleFiles,
    }),
    /Writing-style file can't be read: missing-reference\.md \(ENOENT\)/u,
  );
});

test('every run starts with a header that names both writing-style files', (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cce-prose-header-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'draft.md');
  writeFileSync(file, 'Clear text.\n');
  const log = context.mock.method(console, 'log', () => {});
  assert.equal(main(['--all', file], { cwd: root }), 0);
  const header = log.mock.calls[0].arguments.join(' ');
  assert.match(header, /^Project writing rules \(copilot-chat-exporter\):/u);
  assert.match(header, /core: {6}\.github\/instructions\/writing-style\.instructions\.md \(wins on conflict\)/u);
  assert.match(header, /reference: \.github\/instructions\/writing-style-reference\.md/u);
  assert.match(header, /Read both before applying findings\./u);
});

test('CLI exits 2 when an AI coverage error remains', (context) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cce-prose-coverage-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'draft.md');
  writeFileSync(file, 'Clear text.\n');
  const error = context.mock.method(console, 'error', () => {});
  context.mock.method(console, 'log', () => {});
  const exit = main(['--all', '--ai', file], {
    cwd: root,
    spawnSync: fakeCopilotResponse(JSON.stringify({ review: 'complete', findings: [] }), []),
  });
  assert.equal(exit, 2);
  assert.match(error.mock.calls[0].arguments.join(' '), /review-error:.*draft\.md/u);
});

test('malformed AI output returns an operational review error', () => {
  const usagePaths: string[] = [];
  const sources = [{
    name: 'one.md',
    text: 'Clear text.',
    findings: [],
    scope: { name: 'all', ranges: [[1, 1]] },
    passages: [{
      id: 'S1P1',
      source: 'one.md',
      startLine: 1,
      endLine: 1,
      text: 'Clear text.',
      deterministic: [],
    }],
  }];
  const result = reviewWithModel(sources, options({ ai: true }), {
    spawnSync: fakeCopilotResponse('FAIL', usagePaths),
  });
  assert.ok(result.error);
  assert.match(result.error, /JSON|expected/u);
  assert.ok(usagePaths.every((file) => !existsSync(file)));
});

test('a missing usage file keeps the prose result and reports unavailable usage', () => {
  const runner = (command: string, args: string[], spawnOptions: Record<string, unknown>) => {
    if (args[0] === '--version')
      return { status: 0, stdout: 'GitHub Copilot CLI 1.0.116.\n', stderr: '' };
    assert.equal(command, 'copilot');
    return {
      status: 0,
      stdout: coveringResponse()(String(spawnOptions.input)),
      stderr: '',
    };
  };
  const result = reviewWithModel([{
    name: 'one.md',
    text: 'Clear text.',
    findings: [],
    scope: { name: 'all', ranges: [[1, 1]] },
    passages: [{
      id: 'S1P1',
      source: 'one.md',
      startLine: 1,
      endLine: 1,
      text: 'Clear text.',
      deterministic: [],
    }],
  }], options({ ai: true }), { spawnSync: runner });
  assert.equal(result.error, undefined);
  assert.equal(result.metadata.usageStatus, 'unavailable');
});
