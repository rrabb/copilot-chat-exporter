import { redactText } from '../redaction.ts';
import type { SessionOccurrence } from './sources.ts';
import type {
  SessionMetadataConfidence, SessionSourceMetadata,
} from './session-source-metadata.ts';
import { sessionSourceLabel, sessionSourceMetadata } from './session-source-metadata.ts';

type SourceMetadataField = SessionSourceMetadata[keyof SessionSourceMetadata];

export interface ListingSourceMetadataValue {
  value: string | null;
  confidence: SessionMetadataConfidence;
  sourceRoute: string | null;
  evidence: string;
}

export type ListingSourceMetadata = {
  [Key in keyof SessionSourceMetadata]: ListingSourceMetadataValue;
};

export const sourceMetadataFields: readonly [keyof ListingSourceMetadata, string][] = [
  ['storage', 'Storage'],
  ['client', 'Client'],
  ['route', 'Route'],
  ['itemKind', 'Item kind'],
  ['execution', 'Execution'],
  ['itemId', 'Item ID'],
  ['chatId', 'Chat ID'],
  ['sdkSessionId', 'SDK session ID'],
  ['parentId', 'Parent ID'],
  ['selector', 'Exact selector'],
  ['createdByClient', 'Created by client'],
  ['lastUsedByClient', 'Last used by client'],
];

const redacted = (value: string): string => redactText(value).text;

function redactedField (field: SourceMetadataField, redactValue: boolean): ListingSourceMetadataValue {
  return {
    value: redactValue && field.value !== null ? redacted(field.value) : field.value,
    confidence: field.confidence,
    sourceRoute: field.sourceRoute,
    evidence: redacted(field.evidence),
  };
}

export function listingSourceMetadata (row: SessionOccurrence): ListingSourceMetadata {
  const metadata = sessionSourceMetadata(row);
  return {
    storage: redactedField(metadata.storage, false),
    client: redactedField(metadata.client, false),
    route: redactedField(metadata.route, false),
    itemKind: redactedField(metadata.itemKind, false),
    execution: redactedField(metadata.execution, false),
    itemId: redactedField(metadata.itemId, true),
    chatId: redactedField(metadata.chatId, true),
    sdkSessionId: redactedField(metadata.sdkSessionId, true),
    parentId: redactedField(metadata.parentId, true),
    selector: redactedField(metadata.selector, true),
    createdByClient: redactedField(metadata.createdByClient, false),
    lastUsedByClient: redactedField(metadata.lastUsedByClient, false),
  };
}

export function listingSourceLabel (row: SessionOccurrence): string {
  return sessionSourceLabel(row);
}
