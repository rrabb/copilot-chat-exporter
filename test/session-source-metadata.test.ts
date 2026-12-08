import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import type { SessionOccurrence } from '../src/session/sources.ts';
import {
  sessionSourceLabel, sessionSourceMetadata, setSessionSourceFields,
} from '../src/session/session-source-metadata.ts';

const metadataFields = [
  'storage', 'client', 'route', 'itemKind', 'execution',
  'itemId', 'chatId', 'sdkSessionId', 'parentId', 'selector',
  'createdByClient', 'lastUsedByClient',
];

function localRow (): SessionOccurrence {
  const provenance = {
    userDataRoot: 'C:\\Invented',
    workspaceStoragePath: 'C:\\Invented\\User\\workspaceStorage\\hash',
  };
  const journal = path.join(provenance.workspaceStoragePath, 'chatSessions', '11111111-1111-4111-8111-111111111111.jsonl');
  return {
    occurrenceId: 'local-occurrence', provider: 'local',
    sessionId: '11111111-1111-4111-8111-111111111111',
    title: 'Invented', titleSource: 'journal',
    activityTimestamp: null, activitySource: 'unknown', provenance, localJournalPath: journal,
    backing: {
      status: 'verified',
      source: {
        kind: 'local-journal', sessionId: '11111111-1111-4111-8111-111111111111',
        path: journal, schemaVersion: 3, sha256: 'invented', provenance,
      },
    },
    visibility: { status: 'included' }, diagnostics: [],
  };
}

function sdkRow (validation: 'full' | 'identity-only' = 'full'): SessionOccurrence {
  const row = localRow();
  return {
    ...row,
    occurrenceId: 'sdk-occurrence', provider: 'agent-host',
    sessionId: 'agent-host-copilotcli:/owner',
    provenance: { ...row.provenance, indexKey: 'agent-host-copilotcli:/owner' },
    localJournalPath: undefined,
    backing: {
      status: 'verified',
      source: {
        kind: 'sdk-events', provider: 'agent-host', sessionId: 'backing',
        path: 'C:\\Invented\\.copilot\\session-state\\backing\\events.jsonl',
        schemaVersion: 1, producer: 'synthetic-test', scope: { kind: 'main' },
        chatIdentity: 'ahp-chat://default/Y29waWxvdGNsaTovb3duZXI',
        provenance: row.provenance, identityEvidence: [], identityWarnings: [], scopeWarnings: [],
        sha256: validation === 'full' ? 'invented' : '', validation,
      },
    },
  };
}

test('source metadata is flat and gives verified Local rows an exact path selector', () => {
  const row = localRow();
  const metadata = sessionSourceMetadata(row);
  assert.deepEqual(Object.keys(metadata), metadataFields);
  assert.deepEqual(metadata.storage, {
    value: 'vscode-journal', confidence: 'verified', sourceRoute: 'local-journal-validation',
    evidence: 'The Local journal backing was read and validated.',
  });
  assert.equal(metadata.selector.value, row.localJournalPath);
  assert.equal(metadata.selector.confidence, 'verified');
  assert.equal(metadata.itemId.value, null);
  assert.equal(metadata.chatId.value, row.sessionId);
  assert.equal(metadata.execution.value, null);
  assert.equal(sessionSourceLabel(row), 'VS Code chat');
});

test('unresolved rows keep IDs conservative and do not claim an export selector', () => {
  const row = localRow();
  row.backing = { status: 'unresolved', reason: 'Journal is unreadable.' };
  const metadata = sessionSourceMetadata(row);
  assert.equal(metadata.itemId.value, null);
  assert.equal(metadata.chatId.value, row.sessionId);
  assert.equal(metadata.sdkSessionId.value, null);
  assert.equal(metadata.selector.value, null);
  assert.equal(metadata.selector.confidence, 'unknown');
});

test('full SDK rows use qualified selectors while identity-only rows do not claim validation', () => {
  const full = sessionSourceMetadata(sdkRow());
  assert.equal(full.selector.value, 'agent-host-copilotcli:/owner');
  assert.equal(full.itemKind.value, 'chat');
  assert.equal(full.itemId.value, 'owner');
  assert.equal(full.chatId.value, 'ahp-chat://default/Y29waWxvdGNsaTovb3duZXI');
  assert.equal(full.sdkSessionId.value, 'backing');
  assert.notEqual(full.itemId.value, full.chatId.value);
  assert.notEqual(full.chatId.value, full.sdkSessionId.value);
  assert.equal(full.sdkSessionId.confidence, 'verified');
  assert.equal(full.chatId.confidence, 'recorded');
  assert.equal(full.chatId.sourceRoute, 'agent-host-catalog-enrichment');
  assert.equal(sessionSourceLabel(sdkRow()), 'VS Code Agent Host chat');

  const identityOnly = sessionSourceMetadata(sdkRow('identity-only'));
  assert.equal(identityOnly.sdkSessionId.value, 'backing');
  assert.equal(identityOnly.sdkSessionId.confidence, 'recorded');
  assert.equal(identityOnly.selector.value, null);
});

test('derived child metadata keeps its immediate parent and the parent export key', () => {
  const parent = sdkRow();
  const child: SessionOccurrence = {
    ...parent,
    occurrenceId: 'child-occurrence',
    sessionId: 'agent-host-copilotcli:/owner#subagent/child-tool',
    route: 'derived-event-child',
    parentId: 'agent-host-copilotcli:/owner#subagent/parent-tool',
    parentOccurrenceId: 'parent-child-occurrence',
    selector: 'agent-host-copilotcli:/owner#peer',
    backing: {
      status: 'verified',
      source: {
        ...parent.backing.status === 'verified' && parent.backing.source.kind === 'sdk-events'
          ? parent.backing.source : (() => { throw new Error('Expected SDK fixture.'); })(),
        scope: {
          kind: 'subagent', agentId: 'child', parentToolCallId: 'child-tool',
          evidenceRecordIds: ['binding'],
        },
      },
    },
  };
  const metadata = sessionSourceMetadata(child);
  assert.equal(metadata.itemKind.value, 'sub-agent');
  assert.equal(metadata.itemId.value, null);
  assert.equal(metadata.parentId.value, 'agent-host-copilotcli:/owner#subagent/parent-tool');
  assert.equal(metadata.parentId.confidence, 'verified');
  assert.equal(metadata.selector.value, 'agent-host-copilotcli:/owner#peer');
  assert.equal(sessionSourceLabel(child), 'Sub-agent');
});

test('standalone children do not invent a parent selector or verified parent binding', () => {
  const child = sdkRow();
  if (child.backing.status !== 'verified' || child.backing.source.kind !== 'sdk-events')
    throw new Error('Expected SDK fixture.');
  child.sessionId = 'agent-host-copilotcli:/owner?subagentChatResource=encoded-child';
  child.route = 'vscode-index';
  child.parentId = 'agent-host-copilotcli:/owner#peer';
  child.backing = {
    status: 'verified',
    source: {
      ...child.backing.source,
      scope: {
        kind: 'subagent', agentId: 'child', parentToolCallId: 'tool',
        evidenceRecordIds: ['binding'],
      },
    },
  };
  const metadata = sessionSourceMetadata(child);
  assert.equal(metadata.route.value, 'vscode-index');
  assert.equal(metadata.parentId.value, 'agent-host-copilotcli:/owner#peer');
  assert.notEqual(metadata.parentId.confidence, 'verified');
  assert.equal(metadata.selector.value, null);
  assert.equal(metadata.selector.confidence, 'unknown');
});

test('legacy indexed child keys keep the index route before child fallback', () => {
  const child = sdkRow();
  child.route = undefined;
  child.sessionId = 'agent-host-copilotcli:/owner?subagentChatResource=encoded-child';
  child.provenance.indexKey = child.sessionId;
  child.backing = {
    status: 'verified',
    source: {
      ...child.backing.status === 'verified' && child.backing.source.kind === 'sdk-events'
        ? child.backing.source : (() => { throw new Error('Expected SDK fixture.'); })(),
      scope: {
        kind: 'subagent', agentId: 'child', parentToolCallId: 'tool',
        evidenceRecordIds: ['binding'],
      },
    },
  };
  assert.equal(sessionSourceMetadata(child).route.value, 'vscode-index');
});

test('normalization is cached as one typed evidence record without promoting inferences', () => {
  const row = sdkRow();
  setSessionSourceFields(row);
  const first = sessionSourceMetadata(row);
  setSessionSourceFields(row);
  const second = sessionSourceMetadata(row);
  assert.equal(first, second);
  assert.equal(second.client.confidence, 'inferred');
  assert.equal(second.itemKind.confidence, 'inferred');
});

test('unknown providers stay null with unknown confidence', () => {
  const row = localRow();
  row.provider = 'unknown';
  row.client = 'unknown';
  row.localJournalPath = undefined;
  row.backing = { status: 'unsupported', reason: 'Unknown provider.' };
  const metadata = sessionSourceMetadata(row);
  assert.deepEqual(metadata.client, {
    value: null,
    confidence: 'unknown',
    sourceRoute: null,
    evidence: 'No supported client route identifies this occurrence.',
  });
});

test('normalized Copilot app labels keep native kinds and keep external and unknown distinct', () => {
  const base = localRow();
  const app: SessionOccurrence = {
    ...base, provider: 'unknown', backing: { status: 'unsupported', reason: 'Remote only.' },
    client: 'copilot-app', storage: 'remote-only', route: 'app-catalog', itemKind: 'agent-session',
    execution: 'remote-host', itemId: 'invented-app-item',
  };
  assert.equal(sessionSourceLabel(app), 'Copilot app agent session');
  assert.equal(sessionSourceMetadata(app).execution.value, 'remote-host');
  assert.equal(sessionSourceLabel({ ...base, provider: 'external' }), 'External');
  assert.equal(sessionSourceLabel({ ...base, provider: 'unknown' }), 'Unknown');
});
