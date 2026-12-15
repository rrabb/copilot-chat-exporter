import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { finishCapture, registerCapture } from '../src/session/source-cache.ts';
import { readLinkedArchiveCompanions } from '../src/verify/images.ts';

const CLI = process.env.CCE_TEST_CLI ?? fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const UUID = '11111111-1111-4111-8111-111111111111';


test('report directory writes terminal, regular, detailed and manifest from one selection', async (context) => {
  const { home, root, invoke } = await fixture(context);
  const directory = path.join(home, 'latest-two');
  const result = invoke('--list', '--limit', '2', '--report-dir', directory, '--user-data-root', root);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual((await fs.readdir(directory)).sort(), ['conversations.csv', 'conversations.json', 'detailed.html', 'manifest.json', 'regular.html', 'terminal.txt']);
  const [terminal, regular, detailed, manifestText] = await Promise.all([
    fs.readFile(path.join(directory, 'terminal.txt'), 'utf8'),
    fs.readFile(path.join(directory, 'regular.html'), 'utf8'),
    fs.readFile(path.join(directory, 'detailed.html'), 'utf8'),
    fs.readFile(path.join(directory, 'manifest.json'), 'utf8'),
  ]);
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.counts.selectedConversations, 2);
  assert.equal(manifest.counts.matchingConversations, 3);
  assert.deepEqual(manifest.flags.workspaces, []);
  assert.equal(manifest.flags.minSize, null);
  assert.equal(manifest.flags.exportable, false);
  assert.equal(manifest.flags.notExportable, false);
  const blocked = invoke('--list', '--report-dir', path.join(root, 'private-report'), '--user-data-root', root);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /outside native session stores/u);
  assert.match(manifest.scope.banner, /2 newest of 3 conversations/u);
  const conversations = JSON.parse(await fs.readFile(path.join(directory, 'conversations.json'), 'utf8'));
  assert.equal(conversations.scope.counts.selectedConversations, 2);
  assert.equal(conversations.conversations.length, 2);
  assert.match(await fs.readFile(path.join(directory, 'conversations.csv'), 'utf8'), /^selector,itemId,chatId,sdkSessionId/u);
  for (const output of [terminal, regular, detailed]) {
    assert.match(output, /2 newest of 3 conversations/u);
    assert.match(output, /GUI title/u);
    assert.doesNotMatch(output, /Provider row/u);
  }
});

test('machine listing formats keep stdout clean and diagnostics on stderr', async (context) => {
  const { invoke } = await fixture(context);
  const json = invoke('--list', '--format', 'json', '--limit', '1', '--no-html');
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.conversations.length, 1);
  assert.equal(parsed.formatVersion, 1);
  assert.equal(parsed.scope.counts.selectedConversations, 1);
  assert.match(json.stderr, /VS Code user-data root:/u);
  assert.doesNotMatch(json.stdout, /VS Code user-data root:|\u001b\[/u);

  const csv = invoke('--list', '--format', 'csv', '--limit', '1', '--no-html');
  assert.equal(csv.status, 0, csv.stderr);
  assert.match(csv.stdout, /^selector,itemId,chatId,sdkSessionId,title,client/u);
  assert.match(csv.stderr, /VS Code user-data root:/u);
  assert.doesNotMatch(csv.stdout, /VS Code user-data root:|\u001b\[/u);
});

test('grouped listing writes group records and report files', async (context) => {
  const { home, invoke } = await fixture(context);
  const directory = path.join(home, 'grouped');
  const result = invoke('--list', '--group-by', 'workspace', '--limit', '2', '--report-dir', directory);
  assert.equal(result.status, 0, result.stderr);
  assert.ok((await fs.readdir(directory)).includes('groups.json'));
  assert.ok((await fs.readdir(directory)).includes('groups.csv'));
  const grouped = JSON.parse(await fs.readFile(path.join(directory, 'groups.json'), 'utf8'));
  assert.deepEqual(Object.keys(grouped), ['formatVersion', 'scope', 'groups']);
  assert.equal(grouped.groups.reduce((sum: number, group: { chatCount: number }) => sum + group.chatCount, 0), 2);
  assert.match(await fs.readFile(path.join(directory, 'terminal.txt'), 'utf8'), /group summary replaces the chat rows/u);
  assert.match(await fs.readFile(path.join(directory, 'groups.csv'), 'utf8'), /^workspace,chatCount,totalSizeBytes/u);

  const machine = invoke('--list', '--group-by', 'workspace', '--format', 'json', '--limit', '1', '--no-html');
  assert.equal(machine.status, 0, machine.stderr);
  assert.ok('groups' in JSON.parse(machine.stdout));
});

test('detailed listing writes only a detailed report while retaining compact console output', async (context) => {
  const { invoke } = await fixture(context);
  const result = invoke('--detailed');
  assert.equal(result.status, 0, result.stderr);
  const reportPath = result.stdout.match(/HTML report: (.+)/u)![1]!.trim();
  assert.match(reportPath, /copilot-chat-sessions-detailed-listing-/u);
  const report = await fs.readFile(reportPath, 'utf8');
  assert.match(report, /Detailed VS Code chat session listing/u);
  assert.match(report, /Ordered prompts \/ delegated tasks/u);
  assert.match(report, /journal.customTitle/u);
  assert.match(result.stdout, /ID\/PREFIX/u);
  assert.doesNotMatch(result.stdout, /Model-switch timeline/u);
});

test('detailed plus no-html warns without failing the console listing or creating reports', async (context) => {
  const { invoke } = await fixture(context);
  const result = invoke('--detailed', '--no-html');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Invalid flag combination/u);
  assert.doesNotMatch(result.stdout, /HTML report:/u);
});

test('compressed detailed listing writes an offline shell and gzip payload', async (context) => {
  const { invoke } = await fixture(context);
  const result = invoke('--detailed', '--compressed');
  assert.equal(result.status, 0, result.stderr);
  const reportPath = result.stdout.match(/HTML report: (.+)/u)![1]!.trim();
  const report = await fs.readFile(reportPath, 'utf8');
  assert.match(report, /id="conversation-index"/u);
  assert.match(report, /id="report-payload"/u);
  assert.match(report, /new DecompressionStream\(["']gzip["']\)/u);
  assert.doesNotMatch(report, /<iframe/u);
  assert.match(result.stdout, /ID\/PREFIX/u);
});

for (const codec of ['gzip', 'brotli']) {
  test(`explicit ${codec} compression writes a standalone detailed report`, async (context) => {
    const { invoke } = await fixture(context);
    const result = invoke('--detailed', '--compression', codec);
    assert.equal(result.status, 0, result.stderr);
    const report = await fs.readFile(result.stdout.match(/HTML report: (.+)/u)![1]!.trim(), 'utf8');
    assert.match(report, /id="report-payload"/u);
    assert.equal(report.includes('id="report-decoder"'), codec === 'brotli');
    assert.equal(report.includes("'wasm-unsafe-eval'"), codec === 'brotli');
    if (codec === 'brotli')
      assert.match(result.stderr, /Brotli output \([\d,]+ bytes\) is larger than gzip would be \([\d,]+ bytes\); consider --compression gzip/u);
    else
      assert.doesNotMatch(result.stderr, /Brotli output/u);
  });
}

test('an Agent Host chat is exported by prefix, with companions, left-out counts and an independent content check', async (context) => {
  const { home, root, workspace, env, invoke } = await fixture(context);
  const chat = 'aaaaaaaa-1111-4111-8111-111111111111';
  const database = new DatabaseSync(path.join(workspace, 'state.vscdb'));
  try {
    const row = database.prepare('SELECT value FROM ItemTable WHERE key = ?').get('chat.ChatSessionStore.index') as { value: string };
    const index = JSON.parse(String(row.value));
    index.entries[`agent-host-copilotcli:/${chat}`] = { title: 'Agent title', lastMessageDate: 1700000000000 };
    database.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(JSON.stringify(index), 'chat.ChatSessionStore.index');
  } finally {
    database.close();
  }
  const metadata = new DatabaseSync(await (async () => {
    const file = path.join(root, 'agentSessionData', chat, 'session.db');
    await fs.mkdir(path.dirname(file), { recursive: true });
    return file;
  })());
  try {
    metadata.exec('CREATE TABLE session_metadata (key TEXT PRIMARY KEY, value TEXT)');
  } finally {
    metadata.close();
  }
  const events = [
    { id: 'start', type: 'session.start', data: { sessionId: chat, version: 1, producer: 'synthetic-test', copilotVersion: '9.9.9' } },
    { id: 'sys', type: 'system.message', data: { role: 'system', content: 'You are a test assistant.' } },
    { id: 'u1', type: 'user.message', timestamp: '2026-10-14T10:00:00.000Z', data: { content: 'Why is the build red?', messageId: 'm1' } },
    { id: 'a1', type: 'assistant.message', timestamp: '2026-10-14T10:00:02.000Z', data: { model: 'claude-test', reasoningText: 'The compiler error points at the parser.', content: 'It is the parser.', toolRequests: [{ toolCallId: 't1', name: 'view', arguments: { path: 'p.ts' }, intentionSummary: 'Open the parser' }] } },
    { id: 't1s', type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'view', arguments: { path: 'p.ts' } } },
    { id: 't1c', type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'parser source line' } } },
    { id: 'perm', type: 'permission.requested', data: {} },
  ];
  const file = path.join(home, 'copilot', 'session-state', chat, 'events.jsonl');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, events.map((event) => JSON.stringify(event)).join('\n'));
  const output = path.join(home, 'agent-export.md');
  const result = invoke('aaaaaaaa', output, '--explain', '--user-data-root', root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Exported session agent-host-copilotcli:\/aaaaaaaa/u);
  assert.match(result.stdout, /Left out \(counted, not exported\): permission prompts 1/u);
  assert.match(result.stdout, /Every checked piece of recorded content appears in the export\./u);
  assert.match(result.stdout, /Verification report:/u);
  const explanation = await fs.readFile(path.join(home, 'agent-export.verification.md'), 'utf8');
  assert.match(explanation, /# Verification report/u);
  assert.match(explanation, /## Source census/u);
  assert.match(explanation, /## Export summary/u);
  assert.match(explanation, /## Recorded text by category/u);
  const markdown = await fs.readFile(output, 'utf8');
  assert.equal((await fs.readdir(env.CCE_CACHE_DIR)).filter((name) => name.startsWith('cce-')).length, 0);
  assert.match(markdown, /The compiler error points at the parser\./u);
  assert.match(markdown, /\*\*Intent:\*\* Open the parser/u);
  assert.match(markdown, /Copilot SDK event log/u);
  const assets = (await fs.readdir(home)).find((name) => name.startsWith('agent-export_assets_'));
  assert.ok(assets, 'the system prompt is saved as a companion folder entry');
  assert.deepEqual((await fs.readdir(path.join(home, assets))).map((name) => name.replace(/-[0-9a-f]{8}\.md$/u, '.md')), ['system-prompt-1.md']);
  assert.match(markdown, new RegExp(`${assets}/system-prompt-1-[0-9a-f]{8}\\.md`, 'u'));
  const verify = invoke('--verify', '--strict', 'aaaaaaaa', '--user-data-root', root);
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);
  assert.match(verify.stdout, /Unhandled event types: none/u);
  assert.match(verify.stdout, /# Verification report/u);
  await fs.appendFile(file, '\n{"id":"active","type":"assistant.message","data":{"content":');
  const activeOutput = path.join(home, 'active-sdk.md');
  const active = invoke('aaaaaaaa', activeOutput, '--strict', '--keep-source', '--user-data-root', root);
  assert.equal(active.status, 0, active.stdout + active.stderr);
  assert.match(await fs.readFile(activeOutput, 'utf8'), /skipped one incomplete trailing record/u);
  await fs.appendFile(file, '"New SDK content after the export"}}\n');
  const frozen = invoke('--verify', '--strict', '--json', 'aaaaaaaa', activeOutput, '--user-data-root', root);
  assert.equal(frozen.status, 0, frozen.stdout + frozen.stderr);
  assert.deepEqual(JSON.parse(frozen.stdout).failureReasons, []);
  const savedExplanation = await fs.readFile(path.join(home, 'active-sdk.verification.md'), 'utf8');
  assert.match(savedExplanation, /# Verification report/u);
  assert.match(savedExplanation, /## Image check/u);
  assert.match(savedExplanation, /## Markdown structure/u);
  await fs.appendFile(file, '{"invalid":\n{"still":"invalid preceding record"}\n');
  const broken = invoke('aaaaaaaa', path.join(home, 'bad-sdk.md'), '--user-data-root', root);
  assert.notEqual(broken.status, 0);
  const repeated = invoke('--verify', '--strict', '--json', 'aaaaaaaa', activeOutput, '--user-data-root', root);
  assert.equal(repeated.status, 0, 'SDK verification keeps the saved snapshot after further live writes');
  const savedMarkdown = await fs.readFile(activeOutput, 'utf8');
  await fs.writeFile(activeOutput, savedMarkdown.replaceAll('The compiler error points at the parser.', 'Removed recorded reasoning.'));
  const edited = invoke('--verify', '--strict', '--json', 'aaaaaaaa', activeOutput, '--user-data-root', root);
  assert.equal(edited.status, 2, 'SDK verification checks the saved Markdown, not a new rendering');
  assert.ok(JSON.parse(edited.stdout).failureReasons.includes('layer-d'));
  const diagnosticFiles = (await fs.readdir(home)).filter((name) => name.startsWith('active-sdk.diagnostics-') && name.endsWith('.json'));
  const diagnostics = await Promise.all(diagnosticFiles.map(async (name) =>
    JSON.parse(await fs.readFile(path.join(home, name), 'utf8'))));
  const editedManifest = diagnostics.find((manifest) => manifest.archive?.path === activeOutput);
  assert.equal(editedManifest?.archive.outputHash.state, 'differs-from-export');
  await fs.writeFile(activeOutput, savedMarkdown);
  const activeAssets = (await fs.readdir(home)).find((name) => name.startsWith('active-sdk_assets_'))!;
  const promptPath = path.join(home, activeAssets, (await fs.readdir(path.join(home, activeAssets)))[0]!);
  const promptBytes = await fs.readFile(promptPath);
  await fs.unlink(promptPath);
  const missingCompanion = invoke('--verify', '--strict', '--json', 'aaaaaaaa', activeOutput, '--user-data-root', root);
  assert.equal(missingCompanion.status, 2, 'missing SDK text companions are loss, not replaced with generated companions');
  await fs.writeFile(promptPath, promptBytes);
  await fs.rm(root, { recursive: true });
  await fs.rm(env.COPILOT_HOME, { recursive: true });
  const withoutNative = invoke('--verify', '--strict', '--json', 'aaaaaaaa', activeOutput, '--user-data-root', root);
  assert.equal(withoutNative.status, 0, 'kept SDK file verification never requires native index/event/usage stores');
});

test('Fusion long companions verify in memory and saved archives with order, redaction and missing-body checks', async (context) => {
  const { home, root, workspace, invoke } = await fixture(context);
  const chat = 'dddddddd-1111-4111-8111-111111111111';
  const database = new DatabaseSync(path.join(workspace, 'state.vscdb'));
  try {
    const row = database.prepare('SELECT value FROM ItemTable WHERE key = ?').get('chat.ChatSessionStore.index');
    assert.ok(row);
    const index = JSON.parse(String(row.value));
    index.entries[`agent-host-copilotcli:/${chat}`] = { title: 'Fusion companions' };
    database.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(JSON.stringify(index), 'chat.ChatSessionStore.index');
  } finally {
    database.close();
  }
  const metadata = path.join(root, 'agentSessionData', chat, 'session.db');
  await fs.mkdir(path.dirname(metadata), { recursive: true });
  const agentDb = new DatabaseSync(metadata);
  try {
    agentDb.exec('CREATE TABLE session_metadata (key TEXT PRIMARY KEY, value TEXT)');
  } finally {
    agentDb.close();
  }
  const body = (label: string) => Array.from({ length: 340 }, (_unused, index) =>
    `${label} line ${index + 1}: ${'complete evidence '.repeat(5)}authorization: bearer cli-fusion-secret`).join('\n');
  const events = [
    { type: 'session.start', data: { sessionId: chat, version: 1, producer: 'synthetic-test' } },
    { type: 'user.message', data: { content: 'Keep long Fusion outputs' } },
    { type: 'assistant.fusion_phase_completed', data: {
      fusionId: 'cli-fusion', phaseId: 'primary', phaseKind: 'primary', content: body('PHASE'),
      projectionMessage: { role: 'assistant', content: body('PROJECTION') },
    } },
    { type: 'session.fusion_handoff', data: {
      fusionId: 'cli-fusion', sourcePhaseId: 'primary', targetPhaseId: 'repair', message: { role: 'assistant', content: body('HANDOFF') },
    } },
    { type: 'assistant.message', data: { content: 'Ordinary answer between phases.' } },
    { type: 'assistant.fusion_phase_completed', data: { fusionId: 'next', phaseKind: 'repair', content: 'Final phase content.' } },
  ];
  const eventPath = path.join(home, 'copilot', 'session-state', chat, 'events.jsonl');
  await fs.mkdir(path.dirname(eventPath), { recursive: true });
  await fs.writeFile(eventPath, events.map((event) => JSON.stringify(event)).join('\n'));
  const memory = invoke('--verify', '--strict', '--json', 'dddddddd', '--user-data-root', root);
  assert.equal(memory.status, 0, memory.stdout + memory.stderr);
  assert.equal(JSON.parse(memory.stdout).layerD.failed, false);
  const output = path.join(home, 'fusion.md');
  const exported = invoke('dddddddd', output, '--strict', '--keep-source', '--user-data-root', root);
  assert.equal(exported.status, 0, exported.stdout + exported.stderr);
  const markdown = await fs.readFile(output, 'utf8');
  const companions = await readLinkedArchiveCompanions(markdown, output);
  assert.equal(companions.length, 2);
  assert.doesNotMatch(`${markdown}\n${companions.map((item) => Buffer.from(item.bytes).toString('utf8')).join('\n')}`, /cli-fusion-secret/u);
  const verify = () => {
    const result = invoke('--verify', '--strict', '--json', 'dddddddd', output, '--user-data-root', root);
    return { status: result.status, report: JSON.parse(result.stdout) };
  };
  assert.equal(verify().status, 0);
  const phase = companions.find((item) => Buffer.from(item.bytes).toString('utf8').includes('PHASE line 170'))!;
  assert.ok(phase);
  const fullPath = path.join(home, phase.relativePath);
  await fs.writeFile(fullPath, Buffer.from(phase.bytes).toString('utf8').replace('PHASE line 170', 'CORRUPTED line 170'));
  const corrupt = verify();
  assert.equal(corrupt.status, 2);
  assert.ok(corrupt.report.failureReasons.includes('layer-d'));
  await fs.writeFile(fullPath, phase.bytes);
  const decoyName = `${path.dirname(phase.relativePath)}/decoy.txt`;
  const decoyPath = path.join(home, decoyName);
  await fs.writeFile(decoyPath, phase.bytes);
  const phaseLinkStart = markdown.lastIndexOf('[', markdown.indexOf(phase.relativePath));
  const phaseLinkEnd = markdown.indexOf(')', phaseLinkStart) + 1;
  const withDecoy = `${markdown.slice(0, phaseLinkStart)}[decoy body](${decoyName})\n\n${markdown.slice(phaseLinkStart, phaseLinkEnd)}${markdown.slice(phaseLinkEnd)}`;
  await fs.writeFile(output, withDecoy);
  assert.equal(verify().status, 0, 'the linked duplicate must not change the verification result');
  await fs.rename(fullPath, `${fullPath}.unlinked`);
  const maskedMissing = verify();
  assert.equal(maskedMissing.status, 2, 'a missing linked companion must fail even when another companion contains its lines');
  assert.ok(maskedMissing.report.failureReasons.includes('companion-loss'), JSON.stringify(maskedMissing.report));
  await fs.rename(`${fullPath}.unlinked`, fullPath);
  await fs.rm(decoyPath);
  await fs.writeFile(output, markdown);
  const link = markdown.match(/\[[^\]\n]+\]\([^)]*\.txt\)/u)![0];
  await fs.writeFile(output, markdown.replace(link, '[full body link removed]'));
  assert.equal(verify().status, 2, 'unused files do not replace a removed live link');
  const blocks = [...markdown.matchAll(/<details><summary>[^\n]*Fusion (?:phase|handoff)[^\n]*<\/summary>[\s\S]*?<\/details>/gu)];
  assert.equal(blocks.length, 3);
  const swapped = markdown.replace(blocks[0]![0], 'SYNTHETIC_SWAP').replace(blocks[1]![0], blocks[0]![0]).replace('SYNTHETIC_SWAP', blocks[1]![0]);
  await fs.writeFile(output, swapped);
  const reordered = verify();
  assert.equal(reordered.status, 2);
  assert.ok(reordered.report.layerD.order.outOfOrder > 0);
  await fs.writeFile(output, markdown);
  assert.equal(verify().status, 0);
});

test('an unknown agent event type is schema drift that --verify --strict reports', async (context) => {
  const { home, root, workspace, env, invoke } = await fixture(context);
  const chat = 'bbbbbbbb-1111-4111-8111-111111111111';
  const database = new DatabaseSync(path.join(workspace, 'state.vscdb'));
  try {
    const row = database.prepare('SELECT value FROM ItemTable WHERE key = ?').get('chat.ChatSessionStore.index') as { value: string };
    const index = JSON.parse(String(row.value));
    index.entries[`agent-host-copilotcli:/${chat}`] = { title: 'Drift' };
    database.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(JSON.stringify(index), 'chat.ChatSessionStore.index');
  } finally {
    database.close();
  }
  const metadata = path.join(root, 'agentSessionData', chat, 'session.db');
  await fs.mkdir(path.dirname(metadata), { recursive: true });
  const db = new DatabaseSync(metadata);
  try {
    db.exec('CREATE TABLE session_metadata (key TEXT PRIMARY KEY, value TEXT)');
  } finally {
    db.close();
  }
  const file = path.join(home, 'copilot', 'session-state', chat, 'events.jsonl');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, [
    { id: 'start', type: 'session.start', data: { sessionId: chat, version: 1 } },
    { id: 'u', type: 'user.message', data: { content: 'Hello there' } },
    { id: 'i', type: 'instruction.update', data: { content: 'Recorded update.', futureField: true } },
    { id: 'x', type: 'brand.new.kind', data: {} },
  ].map((event) => JSON.stringify(event)).join('\n'));
  const result = invoke('--verify', '--strict', 'bbbbbbbb', '--user-data-root', root);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /UNHANDLED event types: brand\.new\.kind=1/u);
  assert.match(result.stdout, /Unsupported payload variants: instruction\.update=1/u);
  assert.match(result.stdout, /Diagnostic task:/u);
  const diagnosticDirectory = path.join(env.CCE_CACHE_DIR, 'diagnostics');
  const firstDiagnostics = (await fs.readdir(diagnosticDirectory)).filter((name) => name.endsWith('.json'));
  assert.equal(firstDiagnostics.length, 1);
  const firstManifest = JSON.parse(await fs.readFile(path.join(diagnosticDirectory, firstDiagnostics[0]!), 'utf8'));
  assert.ok(firstManifest.samples.schema.groups.some((group: { type: string }) => group.type === 'brand.new.kind'));
  assert.doesNotMatch(JSON.stringify(firstManifest.samples.schema), /Recorded update\./u);
  const output = path.join(home, 'drift.md');
  const exported = invoke('bbbbbbbb', output, '--user-data-root', root);
  assert.equal(exported.status, 0, exported.stdout + exported.stderr);
  assert.match(exported.stdout, /Diagnostic task:/u);
  assert.match(exported.stdout, /Plain-English report: .*drift\.verification\.md/u);
  const driftFiles = (await fs.readdir(home));
  assert.ok(driftFiles.some((name) => /^drift\.diagnostics-.*\.json$/u.test(name)));
  assert.ok(driftFiles.includes('drift.verification.md'));
  const driftTaskName = (await fs.readdir(home, { withFileTypes: true }))
    .find((entry) => entry.isFile() && /^drift\.diagnostics-.*\.md$/u.test(entry.name))!.name;
  assert.match((await fs.readFile(path.join(home, driftTaskName), 'utf8')).split('\n')[0]!, /Plain-English report: \[drift\.verification\.md\]/u);
  const json = invoke('--verify', '--strict', '--json', 'bbbbbbbb', '--user-data-root', root);
  assert.equal(json.status, 2, json.stdout + json.stderr);
  assert.match(json.stderr, /Diagnostic task:/u);
  const report = JSON.parse(json.stdout);
  assert.equal(report.path, 'sdk');
  assert.deepEqual(report.failureReasons, ['unhandled-kind']);
  assert.deepEqual(report.census.unhandled, { 'instruction.update:unsupported': 1, 'brand.new.kind': 1 });
});

test('ambiguous child content is omitted with an archive warning while --strict passes', async (context) => {
  const { home, root, workspace, env, invoke } = await fixture(context);
  const chat = 'cccccccc-1111-4111-8111-111111111111';
  const database = new DatabaseSync(path.join(workspace, 'state.vscdb'));
  try {
    const row = database.prepare('SELECT value FROM ItemTable WHERE key = ?').get('chat.ChatSessionStore.index') as { value: string };
    const index = JSON.parse(String(row.value));
    index.entries[`agent-host-copilotcli:/${chat}`] = { title: 'Ambiguous child' };
    database.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(JSON.stringify(index), 'chat.ChatSessionStore.index');
  } finally {
    database.close();
  }
  const metadata = path.join(root, 'agentSessionData', chat, 'session.db');
  await fs.mkdir(path.dirname(metadata), { recursive: true });
  const agentDb = new DatabaseSync(metadata);
  try {
    agentDb.exec('CREATE TABLE session_metadata (key TEXT PRIMARY KEY, value TEXT)');
  } finally {
    agentDb.close();
  }
  const eventPath = path.join(env.COPILOT_HOME, 'session-state', chat, 'events.jsonl');
  await fs.mkdir(path.dirname(eventPath), { recursive: true });
  await fs.writeFile(eventPath, [
    { id: 'start', type: 'session.start', data: { sessionId: chat, version: 1 } },
    { id: 'prompt', type: 'user.message', data: { content: 'Main question' } },
    { id: 'answer', type: 'assistant.message', data: {
      content: 'Main answer',
      toolRequests: [{ toolCallId: 'delegation', name: 'task' }],
    } },
    { id: 'tool', type: 'tool.execution_start', data: { toolCallId: 'delegation', toolName: 'task' } },
    { id: 'child-start-a', type: 'subagent.started', agentId: 'first-child', data: { toolCallId: 'delegation', agentName: 'First child' } },
    { id: 'child-start-b', type: 'subagent.started', agentId: 'second-child', data: { toolCallId: 'delegation', agentName: 'Second child' } },
    { id: 'child-prompt', type: 'user.message', agentId: 'second-child', data: { content: 'Private child prompt' } },
    { id: 'child-answer', type: 'assistant.message', agentId: 'second-child', data: { content: 'Private child answer' } },
  ].map((event) => JSON.stringify(event)).join('\n'));

  const output = path.join(home, 'ambiguous-child.md');
  const result = invoke('cccccccc', output, '--strict', '--user-data-root', root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const markdown = await fs.readFile(output, 'utf8');
  assert.match(markdown, /1 child conversation was omitted because its sub-agent mapping was ambiguous or incomplete/u);
  assert.match(markdown, /Main answer/u);
  assert.doesNotMatch(markdown, /Private child (?:prompt|answer)/u);
});

test('--verify prints the independent content check, explanation and --strict fails only when content is missing', async (context) => {
  const { env, invoke } = await fixture(context);
  const clean = invoke('--verify', UUID);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /Layer D - recorded content vs the Markdown this build would write/u);
  assert.match(clean.stdout, /Every checked piece of recorded content appears in the export\./u);
  assert.match(clean.stdout, /# Verification report/u);
  assert.equal(invoke('--verify', '--strict', UUID).status, 0);
  assert.ok(!(await fs.readdir(env.CCE_CACHE_DIR)).includes('diagnostics'));
});

test('--verify --json writes one JSON document with counts and the same exit code', async (context) => {
  const { invoke } = await fixture(context);
  const result = invoke('--verify', '--strict', '--json', UUID);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 1, 'JSON mode prints nothing but the document');
  const report = JSON.parse(lines[0]!);
  assert.equal(report.version, 5);
  assert.equal(report.path, 'local');
  assert.equal(report.parser.failed, false);
  assert.equal(report.parser.skipped, null, 'the dev parser is installed, so the check runs');
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.failureReasons, []);
  assert.equal(report.layerB.rawRequests, 1);
  assert.equal(report.layerC.skipped, 'no-output-path');
  assert.equal(report.layerD.target, 'in-memory');
  assert.ok(report.layerD.checked > 0);
  assert.doesNotMatch(result.stdout, /Question|Answer/u, 'recorded text stays out of the JSON');
  const unreadable = invoke('--verify', '--json', UUID, 'missing.md');
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.stderr, /saved export snapshot is unavailable/u);
});

test('a Local selector typo is a user error and writes no diagnostic bundle', async (context) => {
  const { home, root, env, invoke } = await fixture(context);
  const result = invoke('ffffffff', path.join(home, 'missing.md'), '--user-data-root', root);
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /No Local chat session matching/u);
  await assert.rejects(fs.stat(path.join(env.CCE_CACHE_DIR, 'diagnostics')), { code: 'ENOENT' });
  assert.equal((await fs.readdir(home)).some((name) => name.startsWith('missing.diagnostics-')), false);
});

test('a diagnostic writer failure keeps the original verification failure visible', async (context) => {
  const { home, sessionPath, root, env, invoke } = await fixture(context);
  const output = path.join(home, 'writer-failure.md');
  const exported = invoke(sessionPath, output, '--strict', '--keep-source', '--user-data-root', root);
  assert.equal(exported.status, 0, exported.stdout + exported.stderr);
  const markdown = await fs.readFile(output, 'utf8');
  await fs.writeFile(output, markdown.replaceAll('Answer', 'Removed recorded answer'));
  const preload = path.join(home, 'diagnostic-writer-failure.mjs');
  await fs.writeFile(preload, `
import { promises as fs } from 'node:fs';
const original = fs.writeFile;
fs.writeFile = async function (file, ...args) {
  if (String(file).includes('.diagnostics-'))
    throw new Error('Synthetic diagnostic writer failure');
  return original.call(this, file, ...args);
};
`);
  env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(preload).href}`;
  const result = invoke('--verify', '--strict', sessionPath, output, '--user-data-root', root);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Failed checks: layer-d/u);
  assert.match(result.stderr, /Diagnostic bundle could not be written: Synthetic diagnostic writer failure/u);
  await assert.rejects(fs.stat(path.join(home, 'writer-failure.verification.md')), { code: 'ENOENT' });
});

test('a running Local chat exports complete records and verifies the original copy after live growth', async (context) => {
  const { home, sessionPath, invoke } = await fixture(context);
  await fs.appendFile(sessionPath, '\n{"kind":1,"k":["requests",0,"response"],"v":');
  const output = path.join(home, 'active-local.md');
  const exported = invoke(sessionPath, output, '--strict', '--keep-source');
  assert.equal(exported.status, 0, exported.stdout + exported.stderr);
  assert.match(await fs.readFile(output, 'utf8'), /skipped one incomplete trailing record/u);
  await fs.appendFile(sessionPath, '[{"value":"New live content that is not in the copy"}]}\n');
  const checked = invoke('--verify', '--strict', '--json', sessionPath, output);
  assert.equal(checked.status, 0, checked.stderr + checked.stdout);
  assert.equal(JSON.parse(checked.stdout).layerD.failed, false);
  await fs.writeFile(sessionPath, '{"broken":\n{"valid":true}\n');
  assert.equal(invoke(sessionPath, path.join(home, 'broken.md')).status, 1);
  const again = invoke('--verify', '--strict', '--json', sessionPath, output);
  assert.equal(again.status, 0, 'verification must not reread even a now-invalid original source');
});

test('--json is refused without --verify', async (context) => {
  const { invoke } = await fixture(context);
  const result = invoke('--json', UUID);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--json is available only with --verify/u);
});

test('default export verifies before discarding its source and later file verification explains --keep-source', async (context) => {
  const { home, sessionPath, raw, env, invoke } = await fixture(context);
  const output = path.join(home, 'default.md');
  const exported = invoke(sessionPath, output, '--explain');
  assert.equal(exported.status, 0, exported.stderr + exported.stdout);
  assert.match(await fs.readFile(path.join(home, 'default.verification.md'), 'utf8'), /# Verification report/u);
  assert.match(exported.stdout, /Every checked piece of recorded content/u);
  assert.doesNotMatch(await fs.readFile(output, 'utf8'), /private source copy was kept/u);
  assert.equal((await fs.readdir(env.CCE_CACHE_DIR)).filter((name) => name.startsWith('cce-')).length, 0);
  const checked = invoke('--verify', sessionPath, output);
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /source copy was not kept.*--keep-source/u);
  const kept = invoke(sessionPath, output, '--overwrite', '--keep-source');
  assert.equal(kept.status, 0, kept.stderr + kept.stdout);
  assert.match(await fs.readFile(output, 'utf8'), /private source copy was kept/u);
  const directories = (await fs.readdir(env.CCE_CACHE_DIR)).filter((name) => name.startsWith('cce-'));
  assert.equal(directories.length, 1);
  const listing = invoke('--cache');
  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /Total: 1 captures/u);
  const preview = invoke('--clean', '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Would remove 1 captures/u);
  assert.equal(invoke('--verify', '--strict', sessionPath, output).status, 0);
  const listed = invoke('--clean');
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /--yes/u);
  assert.equal((await fs.readdir(env.CCE_CACHE_DIR)).filter((name) => name.startsWith('cce-')).length, 1);
  const cleaned = invoke('--clean', '--yes');
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.equal((await fs.readdir(path.join(env.CCE_CACHE_DIR, 'receipts'))).length, 0);
  assert.equal(await fs.readFile(sessionPath, 'utf8'), raw);
});

test('cleanup lists first, excludes corpus by default and requires approval before deletion', async (context) => {
  const { home, env, invoke } = await fixture(context);
  const corpus = path.join(home, 'retained-corpus');
  await fs.mkdir(corpus);
  await fs.writeFile(path.join(corpus, 'source-snapshot.json'), '{}');
  const previous = process.env.CCE_CACHE_DIR;
  process.env.CCE_CACHE_DIR = env.CCE_CACHE_DIR;
  try {
    await registerCapture(corpus, 'corpus');
    await finishCapture(corpus, true);
  } finally {
    process.env.CCE_CACHE_DIR = previous;
  }
  const skipped = invoke('--clean', '--yes');
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /Skipped/u);
  assert.ok(await fs.stat(corpus));
  const preview = invoke('--clean', '--include-corpus');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Age \(days\)/u);
  assert.match(preview.stdout, /Nothing deleted.*--yes/u);
  assert.ok(await fs.stat(corpus));
  const dry = invoke('--clean', '--include-corpus', '--yes', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(await fs.stat(corpus));
  const preload = path.join(home, 'terminal.mjs');
  await fs.writeFile(preload, "Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});");
  for (const answer of ['\n', 'n\n', 'yes\n']) {
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, CLI, '--clean', '--include-corpus'], {
      cwd: home, env, input: answer, encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(result.stdout.indexOf(corpus) < result.stdout.indexOf('Delete the eligible'));
    if (answer !== 'yes\n')
      assert.ok(await fs.stat(corpus));
    else
      await assert.rejects(fs.stat(corpus), { code: 'ENOENT' });
  }
});

test('cache reporting includes legacy temp captures without deleting them', async (context) => {
  const { home, env, invoke } = await fixture(context);
  const legacy = path.join(home, 'copilot-chat-exporter-cache');
  await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy, 'old-receipt.json'), '{}');
  const preload = path.join(home, 'legacy-temp.mjs');
  await fs.writeFile(preload, `import os from 'node:os';os.tmpdir=()=>${JSON.stringify(home)};`);
  env.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`;
  const report = invoke('--cache');
  assert.equal(report.status, 0, report.stderr);
  assert.ok(report.stdout.includes(`Legacy cache (report only): ${legacy}`));
  assert.ok(await fs.stat(legacy));
});

test('CLI cleanup previews and age-deletes cache failure logs without touching logs beside exports', async (context) => {
  const { home, env, invoke } = await fixture(context);
  const directory = path.join(env.CCE_CACHE_DIR, 'failures');
  await fs.mkdir(directory, { recursive: true });
  const old = path.join(directory, 'failed-synthetic-261001_120000.log');
  const recent = path.join(directory, 'failed-synthetic-261021_120000.log');
  const beside = path.join(home, 'failed-beside-261001_120000.log');
  for (const file of [old, recent, beside])
    await fs.writeFile(file, 'WARNING: This log may contain session content.\n{}\n');
  await fs.utimes(old, new Date(0), new Date(0));
  assert.ok(invoke('--cache').stdout.includes(old));
  const preview = invoke('--clean', '--older-than', '7');
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.stdout.includes(old));
  assert.match(preview.stdout, /Nothing deleted/u);
  assert.ok(await fs.stat(old));
  const dry = invoke('--clean', '--older-than', '7', '--yes', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(await fs.stat(old));
  const clean = invoke('--clean', '--older-than', '7', '--yes');
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /1 cached failure logs/u);
  await assert.rejects(fs.stat(old), { code: 'ENOENT' });
  assert.ok(await fs.stat(recent));
  assert.ok(await fs.stat(beside));
});

for (const sdk of [false, true]) {
  for (const failure of sdk ? ['missing-content', 'read-error', 'missing-companion'] : ['missing-content', 'read-error']) {
    for (const keepFlag of [null, '--keep-source', '--keep-source-on-problem']) {
    test(`failed ${sdk ? 'SDK' : 'Local'} ${keepFlag ?? 'default'} export ${keepFlag ? 'keeps' : 'removes'} its capture after ${failure}`, async (context) => {
      const { home, root, sessionPath, env, invoke } = await fixture(context);
      let selector = sessionPath;
      if (sdk) {
        selector = 'copilotcli:/failure-fixture';
        const database = new DatabaseSync(path.join(root, 'User', 'workspaceStorage', 'hash', 'state.vscdb'));
        try {
          database.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(JSON.stringify({
            version: 1, entries: { [selector]: { title: 'Failure fixture' } },
          }), 'chat.ChatSessionStore.index');
        } finally {
          database.close();
        }
        const events = path.join(env.COPILOT_HOME, 'session-state', 'failure-fixture', 'events.jsonl');
        await fs.mkdir(path.dirname(events), { recursive: true });
        await fs.writeFile(events, [
          { type: 'session.start', data: { sessionId: 'failure-fixture', version: 1, copilotVersion: 'test-copilot', vscodeVersion: 'test-vscode' } },
          { type: 'system.message', data: { role: 'system', content: 'Companion system instructions' } },
          { type: 'user.message', data: { content: 'Question' } },
          { type: 'assistant.message', data: { content: 'Answer' } },
        ].map((event) => JSON.stringify(event)).join('\n'));
      }
      const sourceFile = sdk ? path.join(env.COPILOT_HOME, 'session-state', 'failure-fixture', 'events.jsonl') : sessionPath;
      const sourceHash = createHash('sha256').update(await fs.readFile(sourceFile)).digest('hex');
      const output = path.join(home, 'failed.md');
      const preload = path.join(home, 'verification-failure.mjs');
      await fs.writeFile(preload, `
import { promises as fs } from 'node:fs';
const original = fs.readFile;
let stagedRead = false;
fs.readFile = async function (file, ...args) {
  ${failure === 'missing-companion' ? `
  if (stagedRead && String(file).includes('_assets_') && String(file).includes('system-prompt-')) {
    const bytes = await original.call(this, file, ...args);
    return typeof bytes === 'string' ? bytes.replaceAll('Companion system instructions', 'Removed companion text')
      : Buffer.from(bytes.toString('utf8').replaceAll('Companion system instructions', 'Removed companion text'));
  }` : ''}
  if (String(file).startsWith(${JSON.stringify(path.join(home, '.chat-export-'))}) && args[0] === 'utf8') {
    stagedRead = true;
    ${failure === 'read-error' ? "throw new Error('Synthetic saved-file read failure');" : ''}
    const bytes = await original.call(this, file, ...args);
    return typeof bytes === 'string' && ${failure !== 'missing-companion'} ? bytes.replaceAll('Question', 'Removed!') : bytes;
  }
  return original.call(this, file, ...args);
};
`);
      const previousNodeOptions = env.NODE_OPTIONS;
      env.NODE_OPTIONS = `${previousNodeOptions} --import=${pathToFileURL(preload).href}`;
      await fs.writeFile(output, 'Existing successful archive');
      const result = invoke(selector, output, '--overwrite', '--explain', ...(keepFlag ? [keepFlag] : []), '--user-data-root', root);
      assert.notEqual(result.status, 0, result.stdout + result.stderr);
      assert.equal(createHash('sha256').update(await fs.readFile(sourceFile)).digest('hex'), sourceHash);
      const captures = (await fs.readdir(env.CCE_CACHE_DIR)).filter((name) => name.startsWith('cce-'));
      assert.equal(captures.length, keepFlag ? 1 : 0, result.stdout + result.stderr);
      const capture = keepFlag ? path.join(env.CCE_CACHE_DIR, captures[0]!) : null;
      if (capture) {
        assert.ok(result.stderr.includes(capture), 'failure diagnostic includes the kept capture path');
        assert.match(result.stderr, /verification failed.*source copy.*kept/iu);
      } else {
        assert.match(result.stderr, /Frozen source removed \(\d+\.\d MiB\).*--keep-source-on-problem/u);
        assert.doesNotMatch(result.stderr, /source copy kept/u);
      }
      assert.equal(await fs.readFile(output, 'utf8'), 'Existing successful archive');
      const failed = path.join(home, 'failed.verify-failed.md');
      const failedMarkdown = await fs.readFile(failed, 'utf8');
      const explanation = await fs.readFile(path.join(home, 'failed.verify-failed.verification.md'), 'utf8');
      const diagnosticNames = (await fs.readdir(home)).filter((name) =>
        name.startsWith('failed.verify-failed.diagnostics-') && name.endsWith('.json'));
      assert.equal(diagnosticNames.length, 1, 'failed verification writes a Local or SDK diagnostic bundle through the CLI');
      const diagnostic = JSON.parse(await fs.readFile(path.join(home, diagnosticNames[0]!), 'utf8'));
      assert.equal(diagnostic.provider, sdk ? 'sdk' : 'local');
      assert.match(explanation, /# Verification report/u);
      assert.match(explanation, /## Failed checks/u);
      assert.match(explanation, /failure log/u);
      assert.match(explanation, /frozen source/u);
      assert.match(failedMarkdown, /^>.*Verification failed/iu);
      assert.ok(capture ? failedMarkdown.includes(capture) : failedMarkdown.includes('Frozen source removed'));
      assert.match(failedMarkdown, /### Chat Export Artifact\s+- `[^`]*failed\.verify-failed\.md`/u);
      assert.equal((result.stderr.match(/Export verification failed; private source copy kept at:/gu) ?? []).length, capture ? 1 : 0);
      assert.doesNotMatch(result.stderr, /"failureReasons"|"stack"|"layerD"/u);
      assert.doesNotMatch(result.stdout, /Exported session/u);
      assert.match(result.stdout, /Export failed verification; written as .*failed\.verify-failed\.md/u);
      const logs = (await fs.readdir(home)).filter((name) => /^failed-.+-\d{6}_\d{6}(?:-\d+)?\.log$/u.test(name));
      assert.equal(logs.length, 1);
      const assetsFolder = (await fs.readdir(home)).find((name) => name.startsWith('failed_assets_'));
      if (sdk) {
        assert.ok(assetsFolder, 'failed companion files are retained');
        const logTimestamp = logs[0]!.match(/-(\d{6}_\d{6})(?:-\d+)?\.log$/u)?.[1];
        assert.ok(logTimestamp);
        assert.ok(assetsFolder!.endsWith(logTimestamp), 'companion and diagnostic log use the same local timestamp');
      }
      const logText = await fs.readFile(path.join(home, logs[0]!), 'utf8');
      assert.match(logText, /^WARNING: This log may contain session content\./u);
      const logData = JSON.parse(logText.slice(logText.indexOf('\n') + 1));
      assert.equal(logData.output, failed);
      assert.match(logData.exporterVersion, /^\d+\.\d+\.\d+/u);
      assert.equal(typeof logData.exporterCommit, 'string');
      assert.ok(logData.exporterCommit.length > 0);
      if (process.env.CCE_TEST_CLI) {
        assert.match(logData.exporterCommit, /^[a-f\d]{7,40}(?:-dirty)?$/u);
        assert.ok(failedMarkdown.includes(`commit \`${logData.exporterCommit}\``));
      }
      assert.equal(typeof logData.vscodeVersion, 'string');
      assert.equal(typeof logData.copilotVersion, 'string');
      if (sdk) {
        assert.equal(logData.vscodeVersion, 'test-vscode');
        assert.equal(logData.copilotVersion, 'test-copilot');
      }
      if (failure !== 'read-error') {
        assert.equal(logData.details.layerD.target, 'file');
        assert.ok(failedMarkdown.includes(failure === 'missing-companion' ? 'system-prompt' : 'request 1 prompt'));
      }
      env.NODE_OPTIONS = previousNodeOptions;
      if (!capture) {
        assert.equal(logData.capture, null);
        const verify = invoke('--verify', '--strict', selector, failed, '--user-data-root', root);
        assert.notEqual(verify.status, 0);
        assert.match(verify.stderr, /source copy was not kept.*--keep-source-on-problem/u);
        return;
      }
      assert.equal(JSON.parse(await fs.readFile(path.join(capture, '.cce-capture.json'), 'utf8')).kept, true);
      const cleanupPreview = invoke('--clean');
      assert.equal(cleanupPreview.status, 0, cleanupPreview.stdout + cleanupPreview.stderr);
      assert.match(cleanupPreview.stdout, /Nothing deleted/u);
      assert.ok(cleanupPreview.stdout.includes(capture));
      assert.ok(await fs.stat(capture));
      const verify = invoke('--verify', '--strict', selector, failed, '--user-data-root', root);
      assert.equal(verify.status, 0, verify.stdout + verify.stderr);
      const success = invoke(selector, output, '--overwrite', '--user-data-root', root);
      assert.equal(success.status, 0, success.stdout + success.stderr);
      assert.match(success.stdout, /older.*verify-failed/iu);
      assert.equal(await fs.readFile(failed, 'utf8'), failedMarkdown);
    });
    }
  }
}


async function addAppCatalog (home: string, rows: { id: string; title: string; execution?: string }[]) {
  await fs.mkdir(home, { recursive: true });
  const database = new DatabaseSync(path.join(home, 'data.db'));
  try {
    database.exec(`PRAGMA user_version = 229;
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, session_type TEXT, created_at TEXT,
        updated_at TEXT, archived_at TEXT, execution_location TEXT, is_cloud_worker INTEGER,
        forked_from_session_id TEXT);
      CREATE TABLE projects (id TEXT, name TEXT, main_repo_path TEXT);
      CREATE TABLE workspaces (id TEXT, project_id TEXT, workspace_type TEXT, name TEXT, branch TEXT,
        source_path TEXT, session_id TEXT, archived_at TEXT);
      CREATE TABLE workspace_session_aliases (session_id TEXT, workspace_id TEXT);
      CREATE TABLE workspace_side_chats (workspace_id TEXT, session_id TEXT);`);
    const insert = database.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)');
    for (const row of rows)
      insert.run(row.id, row.title, 'general_chat', '2026-12-01T10:00:00Z', '2026-12-08T10:00:00Z',
        null, row.execution ?? 'local', row.execution === 'cloud' ? 1 : 0, null);
  } finally {
    database.close();
  }
}

async function fixture (context: test.TestContext, multipleRoots = false) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'cce-cli-'));
  context.after(() => fs.rm(home, { recursive: true, force: true }));
  const parent = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : home;
  const root = path.join(parent, 'Code');
  const workspace = path.join(root, 'User', 'workspaceStorage', 'hash');
  const sessionPath = path.join(workspace, 'chatSessions', `${UUID}.jsonl`);
  await fs.mkdir(path.dirname(sessionPath), { recursive: true });
  const raw = JSON.stringify({ kind: 0, v: {
    version: 3, sessionId: UUID, customTitle: 'Synthetic safe listing', requests: [{
      requestId: 'one', timestamp: 1700000000000, message: { text: 'Question' }, response: [{ value: 'Answer' }],
    }],
  } });
  await fs.writeFile(sessionPath, raw);
  const database = new DatabaseSync(path.join(workspace, 'state.vscdb'));
  try {
    database.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)');
    database.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('chat.ChatSessionStore.index', JSON.stringify({
      version: 1, entries: {
        [UUID]: { title: 'GUI title' },
        '22222222-2222-4222-8222-222222222222': { title: 'No journal' },
        'agent-host-copilotcli:/synthetic': { title: 'Provider row' },
      },
    }));
  } finally {
    database.close();
  }
  multipleRoots && await fs.mkdir(path.join(parent, 'Code - Insiders'), { recursive: true });
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, APPDATA: parent, XDG_CONFIG_HOME: parent,
    NODE_OPTIONS: process.env.NODE_OPTIONS ?? '',
    COPILOT_HOME: path.join(home, 'copilot'),
    CCE_CACHE_DIR: await fs.mkdtemp(path.join(process.env.CCE_CACHE_DIR!, 'cli-')),
    VSCODE_TARGET_SESSION_LOG: path.join(workspace, 'GitHub.copilot-chat', 'debug-logs', UUID),
  };
  context.after(() => fs.rm(env.CCE_CACHE_DIR, { recursive: true, force: true }));
  function invoke (...args: string[]) {
    return spawnSync(process.execPath, [CLI, ...args], { cwd: home, env, encoding: 'utf8', timeout: 30_000 });
  }
  return { home, root, workspace, sessionPath, raw, env, invoke };
}

test('no-argument CLI lists even when a current-session environment exists', async (context) => {
  const { home, root, sessionPath, raw, invoke } = await fixture(context);
  const result = invoke();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Showing 3 of 3 eligible conversations/);
  assert.match(result.stdout, /TURNS/);
  assert.match(result.stdout, /TURNS = user prompts\. With child chats: add delegated prompts and one delegation per child\./);
  assert.match(result.stdout, /CREATED/);
  assert.match(result.stdout, /GUI title/);
  assert.match(result.stdout, /No journal/);
  assert.match(result.stdout, /Provider row/);
  assert.match(result.stdout, /VS Code Agent Host chat\s+\|.*❓/);
  assert.match(result.stdout, /HTML report:/);
  assert.doesNotMatch(result.stdout, /Exported session|Output:/);
  assert.equal(await fs.readFile(sessionPath, 'utf8'), raw);
  const homeEntries = await fs.readdir(home);
  const reportName = homeEntries.find((entry) => /^copilot-chat-sessions-listing-\d{6}_\d{6}\.html$/u.test(entry));
  assert.ok(reportName, 'default listing writes a timestamped HTML report');
  const report = await fs.readFile(path.join(home, reportName), 'utf8');
  assert.match(report, /How VS Code stores chats/);
  assert.match(report, /<details class="guide" id="storage-guide">/);
  assert.match(report, /GUI title/);
  assert.match(report, /ID \/ selector/);
  assert.equal(homeEntries.length, 2);
  const fullIds = invoke('--list', '--full-ids', '--no-html', '--user-data-root', root);
  assert.equal(fullIds.status, 0, fullIds.stderr);
  assert.ok(fullIds.stdout.includes(UUID));
  const output = path.join(home, 'prefix-export.md');
  const shortId = invoke(UUID.slice(0, 8), output, '--user-data-root', root);
  assert.equal(shortId.status, 0, shortId.stderr);
  assert.match(shortId.stdout, /Exported session/);
  assert.ok((await fs.stat(output)).isFile());
});

test('listing supports --no-html and explicit HTML destinations with safe overwrite', async (context) => {
  const { home, root, invoke } = await fixture(context);
  const disabled = invoke('--list', '--no-html', '--user-data-root', root);
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.doesNotMatch(disabled.stdout, /HTML report:/);
  assert.deepEqual(await fs.readdir(home), [path.basename(root)]);

  const reportPath = path.join(home, 'chosen-report.html');
  const first = invoke('--list', '--html-output', reportPath, '--user-data-root', root);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(first.stdout.includes(`HTML report: ${reportPath}`));
  const original = await fs.readFile(reportPath, 'utf8');
  const refused = invoke('--list', '--html-output', reportPath, '--user-data-root', root);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already exists.*--overwrite/);
  assert.equal(await fs.readFile(reportPath, 'utf8'), original);
  await fs.writeFile(reportPath, '<p>previous report</p>');
  const replaced = invoke('--list', '--html-output', reportPath, '--overwrite', '--user-data-root', root);
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.match(await fs.readFile(reportPath, 'utf8'), /<!doctype html>/i);
});

test('listing ends with a separator only on a terminal and never changes JSON output', async (context) => {
  const { home, root, sessionPath, env, invoke } = await fixture(context);
  const ending = `\n\n${'-'.repeat(60)}\n\n`;
  const redirected = invoke('--list', '--no-html', '--user-data-root', root);
  assert.equal(redirected.status, 0, redirected.stderr);
  assert.ok(!redirected.stdout.endsWith(ending));
  assert.match(redirected.stdout, new RegExp(`Year ${new Date().getFullYear()} is omitted`, 'u'));

  const preload = path.join(home, 'terminal-output.mjs');
  await fs.writeFile(preload, "Object.defineProperty(process.stdout, 'isTTY', { value: true });");
  env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import=${pathToFileURL(preload).href}`;
  const plain = invoke('--list', '--no-html', '--user-data-root', root);
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(plain.stdout.endsWith(ending), plain.stdout);
  const reportPath = path.join(home, 'terminal-report.html');
  const html = invoke('--list', '--html-output', reportPath, '--user-data-root', root);
  assert.equal(html.status, 0, html.stderr);
  assert.ok(html.stdout.endsWith(`HTML report: ${reportPath}${ending}`), html.stdout);
  const json = invoke('--verify', sessionPath, '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.doesNotThrow(() => JSON.parse(json.stdout));
  assert.ok(!json.stdout.endsWith(ending));
});

test('non-interactive ambiguity never chooses the first or newest root', async (context) => {
  const { root, invoke } = await fixture(context, true);
  const ambiguous = invoke('--list');
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /More than one VS Code user-data root/);
  assert.match(ambiguous.stderr, /Code - Insiders/);
  assert.match(ambiguous.stderr, /--user-data-root/);
  const explicit = invoke('--user-data-root', root);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.match(explicit.stdout, /Showing 3 of 3 eligible conversations/);
});

test('output-only CLI refuses instead of exporting the current/newest session', async (context) => {
  const { home, invoke } = await fixture(context);
  const result = invoke('unwanted.md');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires an explicit session/);
  await assert.rejects(fs.stat(path.join(home, 'unwanted.md')), /ENOENT/);
});

test('ambiguous short IDs fail without creating an export', async (context) => {
  const { home, root, invoke } = await fixture(context);
  const otherId = '11111111-2222-4222-8222-222222222222';
  const otherJournal = path.join(root, 'User', 'workspaceStorage', 'other', 'chatSessions', `${otherId}.jsonl`);
  await fs.mkdir(path.dirname(otherJournal), { recursive: true });
  await fs.writeFile(otherJournal, JSON.stringify({
    kind: 0, v: { version: 3, sessionId: otherId, requests: [] },
  }));

  const output = path.join(home, 'ambiguous-prefix.md');
  const result = invoke(UUID.slice(0, 8), output, '--user-data-root', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /prefix .* is ambiguous.*Matching Local IDs/s);
  await assert.rejects(fs.stat(output), /ENOENT/);
});

test('--current fails explicitly without identity and never falls back', async (context) => {
  const { root, env, invoke } = await fixture(context);
  env.VSCODE_TARGET_SESSION_LOG = '';
  const result = invoke('--current', '--user-data-root', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No current session could be identified/);
  assert.doesNotMatch(result.stdout, /Exported session/);
});

test('approved Agent Host default fallback is visible in console warnings', async (context) => {
  const { root, env, invoke } = await fixture(context);
  const directory = path.join(root, 'agentSessionData', 'synthetic');
  await fs.mkdir(directory, { recursive: true });
  const db = new DatabaseSync(path.join(directory, 'session.db'));
  db.exec('CREATE TABLE session_metadata (key TEXT PRIMARY KEY, value TEXT)');
  db.close();
  const sdk = path.join(env.COPILOT_HOME, 'session-state', 'synthetic');
  await fs.mkdir(sdk, { recursive: true });
  await fs.writeFile(path.join(sdk, 'events.jsonl'), [
    {
      type: 'session.start', timestamp: '2026-10-01T12:00:00.000Z',
      data: { sessionId: 'synthetic', version: 1 },
    },
    {
      type: 'user.message', timestamp: '2026-10-01T12:01:00.000Z',
      data: { source: 'user', content: 'Synthetic prompt' },
    },
  ].map((event) => JSON.stringify(event)).join('\n'));
  const result = invoke('--list', '--no-html', '--user-data-root', root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VS Code Agent Host chat\s+\|.*✅/);
  assert.match(result.stdout, /(?:\d{2})?\d{4}-\d{2}:\d{2}(?:[+-][\d:]+h?)?\s+\|\s+(?:\d{2})?\d{4}-\d{2}:\d{2}(?:[+-][\d:]+h?)?\s+\|\s+1/);
  assert.match(result.stdout, /identity warning\(s\)/);
  assert.doesNotMatch(result.stdout, /existing local session database and matching SDK session.start/);
  assert.doesNotMatch(result.stderr, /Identity warning/);
});

test('ambiguous children show orange question icons without invalidating main identity', async (context) => {
  const { root, workspace, env, invoke } = await fixture(context);
  const db = new DatabaseSync(path.join(workspace, 'state.vscdb'));
  try {
    db.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(JSON.stringify({
      version: 1, entries: { 'copilotcli:/ambiguous': { title: 'Main stays available' } },
    }), 'chat.ChatSessionStore.index');
  } finally {
    db.close();
  }
  const directory = path.join(env.COPILOT_HOME, 'session-state', 'ambiguous');
  await fs.mkdir(directory, { recursive: true });
  const agentSession = path.join(root, 'agentSessionData', 'ambiguous');
  await fs.mkdir(agentSession, { recursive: true });
  const agentDb = new DatabaseSync(path.join(agentSession, 'session.db'));
  agentDb.exec('CREATE TABLE session_metadata (key TEXT PRIMARY KEY, value TEXT)');
  agentDb.close();
  await fs.writeFile(path.join(directory, 'events.jsonl'), [
    { type: 'session.start', data: { sessionId: 'ambiguous', version: 1 } },
    { type: 'user.message', data: { source: 'user', content: 'Main prompt' } },
    { type: 'subagent.started', agentId: 'a', data: { toolCallId: 'call' } },
    { type: 'subagent.started', agentId: 'b', data: { toolCallId: 'call' } },
  ].map((event) => JSON.stringify(event)).join('\n'));
  const result = invoke('--list', '--no-html', '--user-data-root', root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Main stays available/);
  assert.doesNotMatch(result.stdout, /Ambiguous subagent/);
  assert.match(result.stdout, /Ignored by default: 1 ambiguous child scope/);
  const all = invoke('--list', '--show-ignored', '--subagents', '--no-html', '--user-data-root', root);
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /⚠️/);
  assert.match(all.stdout, /Ambiguous subagent/);
});

test('CLI preserves an existing explicit output unless overwrite is requested', async (context) => {
  const { home, root, sessionPath, invoke } = await fixture(context);
  const output = path.join(home, 'saved.md');
  await fs.writeFile(output, 'Previous archive');
  const refused = invoke(sessionPath, output, '--workspace-root', home, '--user-data-root', root);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /already exists.*--overwrite/);
  assert.equal(await fs.readFile(output, 'utf8'), 'Previous archive');
  assert.doesNotMatch(refused.stdout, /Exported session|Output:/);
  const replaced = invoke(sessionPath, output, '--workspace-root', home, '--user-data-root', root, '--overwrite');
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.match(replaced.stdout, /Exported session/);
  assert.notEqual(await fs.readFile(output, 'utf8'), 'Previous archive');
  assert.equal((await fs.readdir(home)).filter((name) => name.startsWith('.chat-export-')).length, 0);
});


test('CCE_USER_DATA_ROOT supplies the listing root and the flag wins', async (context) => {
  const { root, env, invoke } = await fixture(context, true);
  Object.assign(env, { CCE_USER_DATA_ROOT: root });
  const fromEnvironment = invoke('--list', '--no-html');
  assert.equal(fromEnvironment.status, 0, fromEnvironment.stderr);
  assert.match(fromEnvironment.stdout, /GUI title/u);

  Object.assign(env, { CCE_USER_DATA_ROOT: path.join(root, 'missing') });
  const invalidEnvironment = invoke('--list', '--no-html');
  assert.equal(invalidEnvironment.status, 1);
  assert.match(invalidEnvironment.stderr, /CCE_USER_DATA_ROOT path does not exist/u);
  const explicitWins = invoke('--list', '--no-html', '--user-data-root', root);
  assert.equal(explicitWins.status, 0, explicitWins.stderr);
});

test('--open records the written regular report and is not called on publication error', async (context) => {
  const { home, root, env, invoke } = await fixture(context);
  const directory = path.join(home, 'openable-report');
  const log = path.join(home, 'open-log.txt');
  Object.assign(env, { CCE_TEST_OPEN_LOG: log });
  const opened = invoke('--list', '--open', '--report-dir', directory, '--user-data-root', root);
  assert.equal(opened.status, 0, opened.stderr);
  assert.equal((await fs.readFile(log, 'utf8')).trim(), path.join(directory, 'regular.html'));
  await fs.rm(log);
  const failed = invoke('--list', '--open', '--report-dir', directory, '--user-data-root', root);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /already exists/u);
  await assert.rejects(fs.access(log), /ENOENT/u);
});


test('report manifest and scope banner retain every new filter', async (context) => {
  const { home, root, invoke } = await fixture(context);
  const directory = path.join(home, 'filtered-report');
  const result = invoke('--list', '--workspace', 'missing-workspace', '--min-size', '1B', '--max-size', '10MB',
    '--not-exportable', '--report-dir', directory, '--user-data-root', root);
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.flags.workspaces, ['missing-workspace']);
  assert.equal(manifest.flags.minSize, '1B');
  assert.equal(manifest.flags.maxSize, '10MB');
  assert.equal(manifest.flags.notExportable, true);
  assert.match(manifest.scope.banner, /workspace: missing-workspace/u);
  assert.match(manifest.scope.banner, /min size 1B/u);
  assert.match(manifest.scope.banner, /max size 10MB/u);
  assert.match(manifest.scope.banner, /not exportable/u);
  assert.equal(manifest.counts.selectedConversations, 0);
});


test('Copilot app exact IDs export, bare prefixes collide safely, and missing events fail before output', async (context) => {
  const { home, root, env, invoke } = await fixture(context);
  const missingId = 'bbbbbbbb-2222-4222-8222-222222222222';
  await addAppCatalog(env.COPILOT_HOME, [
    { id: UUID, title: 'App copy of Local ID' },
    { id: missingId, title: 'Metadata only app item' },
  ]);
  const appEvents = path.join(env.COPILOT_HOME, 'session-state', UUID, 'events.jsonl');
  await fs.mkdir(path.dirname(appEvents), { recursive: true });
  await fs.writeFile(appEvents, [
    { type: 'session.start', data: { sessionId: UUID, version: 1 } },
    { type: 'user.message', data: { content: 'App prompt' } },
    { type: 'assistant.message', data: { content: 'App answer' } },
  ].map((event) => JSON.stringify(event)).join('\n'));

  const listed = invoke('--list', '--client', 'copilot-app', '--no-html', '--user-data-root', root);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /App exact selector .*copilot-app:\/11111111-1111-4111-8111-111111111111/u);
  const ambiguousOutput = path.join(home, 'ambiguous-app-prefix.md');
  const ambiguous = invoke(UUID.slice(0, 8), ambiguousOutput, '--user-data-root', root);
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /Local journal:/u);
  assert.match(ambiguous.stderr, /SDK chat key: copilot-app:\/11111111-1111-4111-8111-111111111111/u);
  await assert.rejects(fs.stat(ambiguousOutput), { code: 'ENOENT' });

  const output = path.join(home, 'app-export.md');
  const exported = invoke(`copilot-app:/${UUID}`, output, '--keep-source', '--user-data-root', root);
  assert.equal(exported.status, 0, exported.stdout + exported.stderr);
  const verified = invoke('--verify', `copilot-app:/${UUID}`, output, '--user-data-root', root);
  assert.equal(verified.status, 0, verified.stdout + verified.stderr);
  const missingOutput = path.join(home, 'missing-app-export.md');
  const missing = invoke(`copilot-app:/${missingId}`, missingOutput, '--user-data-root', root);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /recorded mapping that could not be verified|no verified SDK chat/u);
  await assert.rejects(fs.stat(missingOutput), { code: 'ENOENT' });
});

test('--sdk-events exports and verifies a direct non-UUID SDK identity from the kept frozen copy', async (context) => {
  const { home, invoke } = await fixture(context);
  const events = path.join(home, 'raw-events.jsonl');
  await fs.writeFile(events, [
    { type: 'session.start', data: { sessionId: 'caller-chosen-id', version: 1 } },
    { type: 'user.message', data: { content: 'Direct prompt' } },
    { type: 'assistant.message', data: { content: 'Direct answer' } },
  ].map((event) => JSON.stringify(event)).join('\n'));
  const output = path.join(home, 'direct-export.md');
  const exported = invoke('--sdk-events', events, output, '--keep-source');
  assert.equal(exported.status, 0, exported.stdout + exported.stderr);
  await fs.appendFile(events, `\n${JSON.stringify({ type: 'user.message', data: { content: 'newer live prompt' } })}`);
  const verified = invoke('--verify', '--sdk-events', events, output);
  assert.equal(verified.status, 0, verified.stdout + verified.stderr);
  assert.doesNotMatch(verified.stdout + verified.stderr, /newer live prompt/u);
});
