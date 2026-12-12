import type {
  SessionClient, SessionExecution, SessionItemKind, SessionMetadataConfidence, SessionMetadataRoute,
  SessionMetadataValue, SessionOccurrence, SessionRoute, SessionSourceMetadata, SessionStorage,
} from './sources.ts';
import { isChildScopeKey } from './sources.ts';

export type {
  SessionMetadataConfidence, SessionMetadataRoute, SessionMetadataValue, SessionSourceMetadata,
} from './sources.ts';

const unknown = <T extends string>(evidence: string): SessionMetadataValue<T> => ({
  value: null, confidence: 'unknown', sourceRoute: null, evidence,
});

function normalizedRoute (row: SessionOccurrence): SessionRoute | null {
  if (row.route)
    return row.route;
  if (row.provenance.indexKey)
    return 'vscode-index';
  if (row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
    && row.backing.source.scope.kind === 'subagent')
    return 'derived-event-child';
  if (isChildScopeKey(row.sessionId))
    return 'derived-event-child';
  if (row.localJournalPath)
    return 'journal-enumeration';
  return null;
}

function sdkValidation (row: SessionOccurrence): 'full' | 'identity-only' | null {
  if (row.backing.status !== 'verified' || row.backing.source.kind !== 'sdk-events')
    return null;
  return row.backing.source.validation
    ?? (row.backing.source.sha256 ? 'full' : 'identity-only');
}

function sdkItemId (sessionId: string): string {
  if (sessionId.startsWith('agent-host-copilotcli:/'))
    return sessionId.slice('agent-host-copilotcli:/'.length).split(/[?#]/u, 1)[0];
  if (sessionId.startsWith('copilotcli:/'))
    return sessionId.slice('copilotcli:/'.length).split(/[?#]/u, 1)[0];
  return sessionId;
}

function clientFor (row: SessionOccurrence): SessionMetadataValue<SessionClient> {
  if (row.client && row.client !== 'unknown')
    return {
      value: row.client, confidence: 'recorded', sourceRoute: normalizedRoute(row),
      evidence: 'The occurrence records its route-associated client.',
    };
  if (row.provider === 'local')
    return {
      value: 'vscode', confidence: 'inferred', sourceRoute: normalizedRoute(row),
      evidence: 'VS Code journal discovery identifies the client route.',
    };
  if (row.provider === 'agent-host')
    return {
      value: 'vscode', confidence: 'inferred', sourceRoute: normalizedRoute(row),
      evidence: 'The Agent Host index key identifies the VS Code client route.',
    };
  if (row.provider === 'copilot-cli')
    return {
      value: 'copilot-cli', confidence: 'inferred', sourceRoute: normalizedRoute(row),
      evidence: 'The Copilot CLI index key identifies the client route.',
    };
  if (row.provider === 'external' && row.client === undefined)
    return {
      value: 'external', confidence: 'recorded', sourceRoute: normalizedRoute(row),
      evidence: 'The indexed provider key belongs to an unsupported external client.',
    };
  return unknown('No supported client route identifies this occurrence.');
}

function itemKindFor (row: SessionOccurrence): SessionMetadataValue<SessionItemKind> {
  if (row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
    && row.backing.source.scope.kind === 'subagent')
    return {
      value: 'sub-agent', confidence: 'verified', sourceRoute: 'sdk-event-validation',
      evidence: 'A verified SDK event scope identifies this child item.',
    };
  if (isChildScopeKey(row.sessionId))
    return {
      value: 'sub-agent', confidence: 'recorded', sourceRoute: normalizedRoute(row),
      evidence: 'The recorded child key identifies a child item.',
    };
  if (row.itemKind)
    return {
      value: row.itemKind, confidence: 'recorded', sourceRoute: normalizedRoute(row),
      evidence: 'The occurrence records its native item kind.',
    };
  if (row.provider === 'local')
    return {
      value: 'chat', confidence: 'inferred', sourceRoute: normalizedRoute(row),
      evidence: 'A VS Code journal row represents a chat.',
    };
  if (row.provider === 'agent-host')
    return {
      value: 'chat', confidence: 'inferred', sourceRoute: normalizedRoute(row),
      evidence: 'Each Agent Host inventory occurrence represents one chat inside the owning session.',
    };
  if (row.provider === 'copilot-cli')
    return {
      value: 'cli-session', confidence: 'inferred', sourceRoute: normalizedRoute(row),
      evidence: 'The Copilot CLI route represents a CLI session.',
    };
  return unknown('No supported route identifies an item kind.');
}

function storageFor (row: SessionOccurrence): SessionMetadataValue<SessionStorage> {
  if (row.provider === 'local' || row.localJournalPath)
    return {
      value: 'vscode-journal',
      confidence: row.backing.status === 'verified' ? 'verified' : 'inferred',
      sourceRoute: row.backing.status === 'verified' ? 'local-journal-validation' : normalizedRoute(row),
      evidence: row.backing.status === 'verified'
        ? 'The Local journal backing was read and validated.'
        : 'The Local discovery route names VS Code journal storage.',
    };
  if (row.provider === 'agent-host' || row.provider === 'copilot-cli'
    || (row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events')) {
    const validation = sdkValidation(row);
    return {
      value: 'sdk-events',
      confidence: validation === 'full' ? 'verified' : 'inferred',
      sourceRoute: validation === 'full' ? 'sdk-event-validation' : normalizedRoute(row),
      evidence: validation === 'full'
        ? 'The SDK event backing was read and its header and scopes were validated.'
        : 'The supported provider route names SDK event storage, without full event validation.',
    };
  }
  if (row.storage)
    return {
      value: row.storage, confidence: 'recorded', sourceRoute: normalizedRoute(row),
      evidence: 'The occurrence records its storage.',
    };
  return unknown('No supported route identifies storage.');
}

function sdkId (row: SessionOccurrence): SessionMetadataValue<string> {
  const validation = sdkValidation(row);
  if (validation === null)
    return unknown('No resolved SDK backing is available.');
  const source = row.backing.status === 'verified' && row.backing.source.kind === 'sdk-events'
    ? row.backing.source : null;
  if (!source)
    return unknown('No resolved SDK backing is available.');
  return {
    value: source.sessionId,
    confidence: validation === 'full' ? 'verified' : 'recorded',
    sourceRoute: validation === 'full' ? 'sdk-event-validation' : 'sdk-index-resolution',
    evidence: validation === 'full'
      ? 'The SDK session.start ID matches the resolved backing ID.'
      : 'The backing ID comes from catalog or index resolution. The SDK header was not read in this pass.',
  };
}

export function sessionSourceMetadata (row: SessionOccurrence): SessionSourceMetadata {
  return row.sourceMetadata ?? deriveSessionSourceMetadata(row);
}

function deriveSessionSourceMetadata (row: SessionOccurrence): SessionSourceMetadata {
  const route = normalizedRoute(row);
  const storage = storageFor(row);
  const client = clientFor(row);
  const itemKind = itemKindFor(row);
  const backing = row.backing.status === 'verified' ? row.backing.source : null;
  const validation = sdkValidation(row);
  const fullSdk = validation === 'full' && backing?.kind === 'sdk-events';
  const localVerified = backing?.kind === 'local-journal';
  const child = itemKind.value === 'sub-agent';
  const qualifiedSdkKey = fullSdk
    && (backing.provider === 'agent-host' ? row.sessionId.startsWith('agent-host-copilotcli:/')
      : row.sessionId.startsWith('copilotcli:/'));
  const catalogSdkSelector = row.route === 'app-catalog' && backing?.kind === 'sdk-events'
    ? row.selector ?? null : null;
  const folderSdkSelector = row.route === 'sdk-folder-scan' && backing?.kind === 'sdk-events'
    ? row.selector ?? null : null;
  const selector = localVerified
    ? {
      value: backing.path, confidence: 'verified' as const, sourceRoute: 'local-journal-validation' as const,
      evidence: 'The exact validated journal path is copyable and collision-safe.',
    }
    : catalogSdkSelector || folderSdkSelector
      ? {
        value: catalogSdkSelector || folderSdkSelector, confidence: fullSdk ? 'verified' as const : 'recorded' as const,
        sourceRoute: fullSdk ? 'sdk-event-validation' as const : 'sdk-index-resolution' as const,
        evidence: folderSdkSelector
          ? 'The exact SDK folder ID was header-validated; it is not a catalog-owner claim.'
          : 'This catalog row has a checked exact selector for its app identity and SDK backing.',
      }
    : qualifiedSdkKey && !child && row.selector !== null
      ? {
        value: row.sessionId,
        confidence: 'verified' as const, sourceRoute: 'sdk-event-validation' as const,
        evidence: 'The qualified SDK key resolves to a header-validated backing.',
      }
      : child && fullSdk && row.selector !== null
        ? {
          value: row.sessionId, confidence: 'verified' as const, sourceRoute: 'sdk-event-validation' as const,
          evidence: 'The exact child scope key resolves to its verified SDK backing.',
        }
        : unknown<string>('No unique, verified export selector is available for this reference.');
  const itemId = child
    ? unknown<string>('A child scope has no separate catalog item ID.')
    : row.provider === 'agent-host' || row.provider === 'copilot-cli'
    ? {
      value: sdkItemId(row.sessionId), confidence: 'recorded' as const,
      sourceRoute: route,
      evidence: 'The discovery key records the owning item ID.',
    }
    : row.provider !== 'local' && row.itemId
      ? {
        value: row.itemId, confidence: 'recorded' as const, sourceRoute: route,
        evidence: 'The occurrence records an item ID from its owning catalog.',
      }
      : unknown<string>('No supported owning catalog ID is available.');
  const chatId = backing?.kind === 'sdk-events' && row.provider === 'agent-host'
    ? {
      value: backing.chatIdentity,
      confidence: backing.identityWarnings.some((warning) => warning.includes('fallback')) ? 'inferred' as const : 'recorded' as const,
      sourceRoute: 'agent-host-catalog-enrichment' as const,
      evidence: backing.identityWarnings.some((warning) => warning.includes('fallback'))
        ? 'No persisted chat mapping was found. The default chat identity comes from the provider fallback.'
        : 'Agent Host provider resolution maps this occurrence to the exact persisted chat identity.',
    }
    : row.provider === 'local'
      ? {
        value: row.sessionId, confidence: 'recorded' as const,
        sourceRoute: route,
        evidence: 'The Local discovery key records the chat UUID.',
      }
    : unknown<string>('This item has no separate client chat ID.');
  const metadata: SessionSourceMetadata = {
    storage,
    client,
    route: route
      ? {
        value: route, confidence: 'recorded', sourceRoute: route,
        evidence: 'The inventory route records how this occurrence was found.',
      }
      : unknown('No inventory route is recorded.'),
    itemKind,
    execution: row.execution
      ? {
        value: row.execution, confidence: 'recorded', sourceRoute: route,
        evidence: 'The occurrence records where execution runs.',
      }
      : unknown('No source independently records where execution runs.'),
    itemId,
    chatId,
    sdkSessionId: sdkId(row),
    parentId: row.parentId
      ? {
        value: row.parentId, confidence: child && row.parentOccurrenceId ? 'verified' : 'recorded',
        sourceRoute: child && row.parentOccurrenceId ? 'sdk-event-validation' : route,
        evidence: child && row.parentOccurrenceId
          ? 'Persisted SDK event bindings identify the immediate parent.'
          : 'The occurrence records an immediate parent ID.',
      }
      : unknown('No immediate parent is independently evidenced.'),
    selector,
    createdByClient: row.createdByClient
      ? {
        value: row.createdByClient, confidence: 'recorded',
        sourceRoute: route === 'app-catalog' ? 'app-catalog' : route,
        evidence: route === 'app-catalog'
          ? 'The Copilot app catalog records this client. The field name is kept for compatibility.'
          : 'Inventory metadata records this client. The field does not prove which client created the chat.',
      }
      : unknown('No independent session-creator marker is available. workspace.yaml:client_name is a last-opened client marker.'),
    lastUsedByClient: row.lastUsedByClient
      ? {
        value: row.lastUsedByClient, confidence: 'recorded', sourceRoute: 'sdk-workspace-metadata',
        evidence: route === 'sdk-folder-scan'
          ? 'workspace.yaml:last_client_name or client_name records the last client that opened this chat. It does not prove origin.'
          : 'A matching SDK workspace record identifies the last client that opened this chat.',
      }
      : unknown('No matching SDK workspace last-opened client marker is available.'),
  };
  return metadata;
}

export function setSessionSourceFields (row: SessionOccurrence): void {
  const metadata = row.sourceMetadata ?? deriveSessionSourceMetadata(row);
  row.sourceMetadata = metadata;
  row.storage = metadata.storage.value;
  row.client = metadata.client.value;
  row.route = metadata.route.value;
  row.itemKind = metadata.itemKind.value;
  row.execution = metadata.execution.value;
  row.itemId = metadata.itemId.value;
  row.chatId = metadata.chatId.value;
  row.sdkSessionId = metadata.sdkSessionId.value;
  row.parentId = metadata.parentId.value;
  row.selector = metadata.selector.value;
  row.createdByClient = metadata.createdByClient.value;
  row.lastUsedByClient = metadata.lastUsedByClient.value;
}

export function sessionSourceLabel (row: SessionOccurrence): string {
  if (row.cloud && row.execution === 'cloud')
    return 'Cloud conversation';
  if (row.cloud && row.execution === 'remote-host')
    return 'Remote host conversation';
  if (row.route === 'sdk-folder-scan')
    return 'Uncatalogued SDK folder';
  const metadata = sessionSourceMetadata(row);
  if (metadata.itemKind.value === 'sub-agent')
    return 'Sub-agent';
  if (metadata.client.value === 'vscode')
    return row.provider === 'agent-host' ? 'VS Code Agent Host chat' : 'VS Code chat';
  if (metadata.client.value === 'copilot-cli')
    return 'Copilot CLI session';
  if (metadata.client.value === 'copilot-app') {
    const kind = metadata.itemKind.value;
    const label: Record<Exclude<SessionItemKind, 'sub-agent'>, string> = {
      chat: 'chat', 'agent-session': 'agent session', 'cli-session': 'CLI session', project: 'project',
    };
    return `Copilot app${kind ? ` ${label[kind as Exclude<SessionItemKind, 'sub-agent'>]}` : ''}`;
  }
  if (metadata.client.value === 'external')
    return 'External';
  return 'Unknown';
}
