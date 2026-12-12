export type SessionProvider = 'local' | 'agent-host' | 'copilot-cli' | 'copilot-app' | 'external' | 'unknown';

export type SessionStorage = 'vscode-journal' | 'sdk-events' | 'remote-only';
export type SessionClient = 'vscode' | 'copilot-cli' | 'copilot-app' | 'external' | 'unknown';
export type SessionRoute =
  | 'vscode-index'
  | 'vscode-cloud-cache'
  | 'agent-host-catalog'
  | 'app-catalog'
  | 'sdk-folder-scan'
  | 'direct-path'
  | 'journal-enumeration'
  | 'derived-event-child';
export type SessionItemKind = 'chat' | 'agent-session' | 'cli-session' | 'project' | 'sub-agent';
export type SessionExecution = 'local' | 'remote-host' | 'cloud' | 'unknown';
export type SessionListLocation =
  | 'local-folder'
  | 'local-repo'
  | 'worktree'
  | 'repo-only'
  | 'no-workspace'
  | 'cloud-github'
  | 'remote-host';
export type SessionMetadataConfidence = 'verified' | 'recorded' | 'inferred' | 'unknown';

export type CleanupHintCode = 'deleted-in-client' | 'one-shot-run' | 'possible-orphaned-chat' | 'workspace-missing' | 'empty-sdk-folder' | 'forked' | 'duplicate-content';
export interface ListingCleanupHint {
  code: CleanupHintCode;
  text: string;
  evidence: string[];
  confidence: 'recorded' | 'inferred';
}
export type SessionMetadataRoute = SessionRoute
  | 'agent-host-catalog-enrichment'
  | 'sdk-index-resolution'
  | 'sdk-event-validation'
  | 'sdk-workspace-metadata'
  | 'local-journal-validation';

export interface SessionMetadataValue<T extends string> {
  value: T | null;
  confidence: SessionMetadataConfidence;
  sourceRoute: SessionMetadataRoute | null;
  evidence: string;
}

export interface SessionSourceMetadata {
  storage: SessionMetadataValue<SessionStorage>;
  client: SessionMetadataValue<SessionClient>;
  route: SessionMetadataValue<SessionRoute>;
  itemKind: SessionMetadataValue<SessionItemKind>;
  execution: SessionMetadataValue<SessionExecution>;
  itemId: SessionMetadataValue<string>;
  chatId: SessionMetadataValue<string>;
  sdkSessionId: SessionMetadataValue<string>;
  parentId: SessionMetadataValue<string>;
  selector: SessionMetadataValue<string>;
  createdByClient: SessionMetadataValue<SessionClient>;
  lastUsedByClient: SessionMetadataValue<SessionClient>;
}

export interface SourceProvenance {
  userDataRoot: string;
  workspaceStoragePath: string;
  /** Set for chats VS Code saved in a window with no folder open (global storage, not a workspace folder). */
  store?: 'empty-window';
  workspaceIdentity?: { kind: 'folder' | 'workspace'; uri: string };
  indexKey?: string;
}

export interface LocalJournalSource {
  kind: 'local-journal';
  sessionId: string;
  path: string;
  schemaVersion: number;
  sha256: string;
  provenance: SourceProvenance;
}

export interface VerifiedChildScope {
  kind: 'subagent';
  agentId: string;
  parentToolCallId: string;
  /** Persisted records establishing the binding, not title/path similarity. */
  evidenceRecordIds: string[];
}

export interface SdkEventSource {
  kind: 'sdk-events';
  provider: 'agent-host' | 'copilot-cli' | 'copilot-app' | 'direct-path';
  sessionId: string;
  path: string;
  schemaVersion: number;
  producer: string | null;
  scope: { kind: 'main' } | VerifiedChildScope;
  /** Stable chat identity, distinct from the SDK backing session and workspace occurrence. */
  chatIdentity: string;
  provenance: SourceProvenance;
  identityEvidence: string[];
  identityWarnings: string[];
  scopeWarnings: string[];
  /** Integrity of the read that established scope; a later loader must revalidate. */
  sha256: string;
  /** A full read checks the SDK header and scopes. Identity-only discovery does not. */
  validation?: 'full' | 'identity-only';
}

export type VerifiedSessionSource = LocalJournalSource | SdkEventSource;

export interface InventoryDiagnostic {
  path: string;
  category: 'unreadable' | 'invalid-data' | 'unsupported' | 'ambiguous' | 'source-unavailable';
  description: string;
  /** A failure in this check can hide selectable chat identities. */
  affectsCandidateDiscovery?: boolean;
  /** Set when one unreadable journal file can hide only this session. */
  hidesSessionId?: string;
}

/**
 * True for a child-scope key: `#subagent/<id>` scopes, and VS Code's background sub-agent index
 * entries `<parent>?subagentChatResource%3D...`. A child exports inside its parent and never
 * competes with the parent for a selector.
 */
export function isChildScopeKey (sessionId: string): boolean {
  return sessionId.includes('#subagent/') || sessionId.includes('?subagentChatResource');
}

export function diagnosticAffectsSelector (diagnostic: InventoryDiagnostic, selector: string): boolean {
  if (!diagnostic.affectsCandidateDiscovery)
    return false;
  if (!diagnostic.hidesSessionId)
    return true;
  const wanted = selector.toLowerCase().replaceAll('-', '');
  const prefix = wanted.length >= 8 && /^[0-9a-f]+$/u.test(wanted);
  return prefix && diagnostic.hidesSessionId.replaceAll('-', '').toLowerCase().startsWith(wanted);
}

export interface AppCatalogWorkspace {
  id: string | null;
  projectId: string | null;
  projectName: string | null;
  workspaceName: string | null;
  path: string | null;
  branch: string | null;
  sourcePrRepository?: string | null;
  sourcePrNumber?: number | null;
  sourcePrUrl?: string | null;
  createdPrRepository?: string | null;
  createdPrNumber?: number | null;
  createdPrUrl?: string | null;
}

export interface SdkFolderMetadata {
  id: string | null;
  cwd: string | null;
  gitRoot: string | null;
  repository: string | null;
  hostType: string | null;
  repositoryHost: string | null;
  branch: string | null;
  headCommit: string | null;
  name: string | null;
  forkCount: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  clientName: string | null;
  lastClientName: string | null;
}

export interface AppCatalogMetadata {
  databasePath: string;
  sessionType: string;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  workspaces: AppCatalogWorkspace[];
  parentId: string | null;
  repository?: string | null;
  model?: string | null;
  remoteSessionMode?: string | null;
  remoteAvailability?: string | null;
  remoteCreateState?: string | null;
  totalNanoAiu?: number | null;
  totalInputTokens?: number | null;
  totalOutputTokens?: number | null;
}

export interface CloudSessionMetadata {
  providerType: string;
  taskId: string;
  resource: string;
  legacyResource: string | null;
  cloudSessionId: string | null;
  environmentId: string | null;
  environment: string | null;
  repository: string | null;
  branch: string | null;
  model: string | null;
  pullRequest: { repository: string | null; number: number | null; url: string | null } | null;
  status: string | number | boolean | null;
  statusKnown: boolean | null;
  eventType: string | null;
  createdAt: number | null;
  lastRequestStartedAt: number | null;
  lastRequestEndedAt: number | null;
  updatedAt: number | null;
  readAt: number | null;
  archived: boolean | null;
  seenInWorkspaces: number;
  conversationAvailableLocally: false;
  sources: string[];
}

export interface SessionOccurrence {
  occurrenceId: string;
  provider: SessionProvider;
  sessionId: string;
  title: string;
  titleSource: 'index' | 'journal' | 'events' | 'catalog' | 'fallback';
  activityTimestamp: number | null;
  activitySource: 'index' | 'journal' | 'events' | 'catalog' | 'filesystem' | 'unknown';
  createdTimestamp?: number | null;
  promptCount?: number | null;
  cleanupHints?: ListingCleanupHint[];
  /** Exact events.jsonl file bytes measured during a direct SDK-folder scan. */
  sdkEventLogBytes?: number;
  /** Recursive regular-file bytes in the same SDK folder, when the scan was stable. */
  sdkFolderBytes?: number | null;
  sdkFolderFileCount?: number | null;
  sdkFolder?: SdkFolderMetadata;
  /** Compact, redaction-ready values captured during inventory parsing. */
  listingPrompts?: {
    first: { value: string; source: string; confidence: 'recorded' } | null;
    last: { value: string; source: string; confidence: 'recorded' } | null;
  };
  appCatalog?: AppCatalogMetadata;
  cloud?: CloudSessionMetadata;
  archived?: boolean;
  provenance: SourceProvenance;
  /** A Local journal found by filename, even when the backing has not been parsed yet. */
  localJournalPath?: string;
  backing:
    | { status: 'verified'; source: VerifiedSessionSource }
    | { status: 'unresolved' | 'unsupported'; reason: string };
  visibility:
    | { status: 'included' }
    | { status: 'hidden'; reason: 'fix' | 'confirmed-empty' | 'superseded-placeholder' | 'ambiguous' | 'new-chat-unknown' | 'uncatalogued-one-shot' | 'deleted-in-client' };
  parentOccurrenceId?: string;
  diagnostics: InventoryDiagnostic[];
  /**
   * Normalized inventory fields. They are optional for callers that still build legacy rows.
   * sourceMetadata keeps one evidence record when inventory normalization runs.
   */
  storage?: SessionStorage | null;
  client?: SessionClient | null;
  route?: SessionRoute | null;
  itemKind?: SessionItemKind | null;
  execution?: SessionExecution | null;
  itemId?: string | null;
  chatId?: string | null;
  sdkSessionId?: string | null;
  parentId?: string | null;
  selector?: string | null;
  location?: SessionListLocation | null;
  createdByClient?: SessionClient | null;
  lastUsedByClient?: SessionClient | null;
  /** Authoritative normalized evidence. Derived flat fields below are never promoted back into this record. */
  sourceMetadata?: SessionSourceMetadata;
}
