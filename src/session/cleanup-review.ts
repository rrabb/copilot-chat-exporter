import { createHash } from 'node:crypto';
import { redactText } from '../redaction.ts';
import type { ListingEvidence } from './listing-evidence-types.ts';
import type { ConversationGroup, SessionListingOptions } from './listing-model.ts';
import type { ListingSelection } from './listing-selection.ts';
import { listingConversationOutputs } from './listing-output.ts';
import { listingSourceLabel } from './listing-source-metadata.ts';
import type { SdkNoEventFolder } from './sdk-folder-discovery.ts';
import type { ListingCleanupHint, SessionOccurrence } from './sources.ts';
import { formatListingByteSize } from './listing-size.ts';

export const CLEANUP_LARGE_LOG_BYTES = 20 * 1024 * 1024;
export type CleanupCategory =
  | 'uncatalogued-sdk-folder'
  | 'one-shot-run'
  | 'possible-orphaned-chat'
  | 'workspace-missing'
  | 'duplicate-content'
  | 'confirmed-empty'
  | 'fix-title'
  | 'new-chat-unknown'
  | 'deleted-in-client'
  | 'ambiguous'
  | 'superseded-placeholder'
  | 'empty-sdk-folder'
  | 'large-log';
export interface CleanupEvidence {
  code: string;
  confidence: 'recorded' | 'inferred';
  text: string;
  source: string;
}
export interface CleanupCandidate {
  candidateId: string;
  categories: CleanupCategory[];
  title: string;
  selector: string;
  source: string;
  route: string;
  updated: string | null;
  ageDays: number | null;
  prompts: number | null;
  bytes: {
    value: number | null;
    basis: 'source-file' | 'source-group' | 'empty-folder-files' | 'unmeasured';
    complete: boolean;
  };
  byteComposition: {
    mainBytes: number | null;
    subagentBytes: number | null;
    subagentScopes: number;
    workspaceBytes: number | null;
    workspaceFiles: number | null;
  };
  evidence: CleanupEvidence[];
  confidence: 'recorded' | 'inferred';
  state: string | null;
  notes: string[];
  changedDuringReview: boolean;
}
export interface CleanupCategoryTotal {
  category: CleanupCategory;
  count: number;
  knownBytes: number;
  unknownBytes: number;
}
export interface CleanupReview {
  generatedAt: string;
  largeLogBytes: number;
  candidates: CleanupCandidate[];
  categories: CleanupCategoryTotal[];
  distinctCandidates: number;
  knownBytes: number;
  unknownByteCandidates: number;
  changedDuringReview: number;
}

function clean (value: string): string {
  return redactText(value).text;
}
function iso (value: number | null): string | null {
  return value === null || !Number.isFinite(value) ? null : new Date(value).toISOString();
}
function candidateId (value: string): string {
  return `cleanup:${createHash('sha256').update(value).digest('hex').slice(0, 20)}`;
}
const HIDDEN_CATEGORIES: Record<Exclude<SessionOccurrence['visibility'], { status: 'included' }>['reason'], CleanupCategory> = {
  'confirmed-empty': 'confirmed-empty',
  fix: 'fix-title',
  'new-chat-unknown': 'new-chat-unknown',
  'deleted-in-client': 'deleted-in-client',
  ambiguous: 'ambiguous',
  'uncatalogued-one-shot': 'one-shot-run',
  'superseded-placeholder': 'superseded-placeholder',
};

function evidenceFor (hint: ListingCleanupHint): CleanupEvidence {
  return {
    code: hint.code,
    confidence: hint.confidence,
    text: clean(hint.text),
    source: hint.evidence.map(clean).join(' | '),
  };
}
function hiddenEvidence (group: ConversationGroup): CleanupEvidence[] {
  if (group.visibility.status !== 'hidden')
    return [];
  const reason = group.visibility.reason;
  const descriptions: Record<typeof reason, string> = {
    'confirmed-empty': 'No recorded prompts, pending requests or pending edits were found.',
    fix: 'The title starts with /fix.',
    'new-chat-unknown': 'The title is New Chat and both creation and prompt count are unknown.',
    'deleted-in-client': 'The client catalog records this chat as deleted.',
    ambiguous: 'Identity or child-scope evidence is ambiguous.',
    'uncatalogued-one-shot': 'The uncatalogued SDK chat has 0-2 recorded prompts and no VS Code client marker.',
    'superseded-placeholder': 'The inventory marks this row as a superseded placeholder.',
  };
  return [{
    code: HIDDEN_CATEGORIES[reason],
    confidence: reason === 'uncatalogued-one-shot' ? 'inferred' : 'recorded',
    text: descriptions[reason],
    source: `visibility.reason=${reason}`,
  }];
}
function pathValues (group: ConversationGroup, evidence: ReadonlyMap<string, ListingEvidence>) {
  const values = new Map<string, { bytes: number; row: SessionOccurrence }>();
  let incomplete = false;
  let changed = false;
  for (const row of group.occurrences) {
    const backing = row.backing.status === 'verified' ? row.backing.source : null;
    if (!backing)
      continue;
    const data = evidence.get(row.occurrenceId);
    changed ||= data?.state === 'changed';
    const bytes = data?.state === 'changed' ? null : data?.bytes
      ?? (row.route === 'sdk-folder-scan' ? row.sdkEventLogBytes ?? null : null);
    const key = backing.path.toLowerCase();
    if (bytes === null) {
      incomplete = true;
    } else {
      values.set(key, { bytes, row });
    }
  }
  return {
    values,
    changed,
    complete: values.size > 0 && !incomplete,
    bytes: values.size > 0 && !incomplete
      ? [...values.values()].reduce((sum, value) => sum + value.bytes, 0) : null,
  };
}
function chatCandidate (
  group: ConversationGroup,
  selection: ListingSelection,
  normal: ReturnType<typeof listingConversationOutputs>[number],
  options: SessionListingOptions,
  evidence: ReadonlyMap<string, ListingEvidence>,
  now: number,
): CleanupCandidate | null {
  const hints = [...new Map(group.occurrences.flatMap((row) => row.cleanupHints ?? [])
    .map((hint) => [`${hint.code}:${hint.evidence.join('|')}`, hint] as const)).values()];
  const categories = new Set<CleanupCategory>();
  if (group.occurrences.some((row) => row.route === 'sdk-folder-scan'))
    categories.add('uncatalogued-sdk-folder');
  for (const hint of hints) {
    if (hint.code === 'one-shot-run' || hint.code === 'possible-orphaned-chat'
      || hint.code === 'workspace-missing' || hint.code === 'duplicate-content')
      categories.add(hint.code);
  }
  if (group.visibility.status === 'hidden' && HIDDEN_CATEGORIES[group.visibility.reason])
    categories.add(HIDDEN_CATEGORIES[group.visibility.reason]);
  const measurement = pathValues(group, evidence);
  if (measurement.bytes !== null && measurement.bytes >= CLEANUP_LARGE_LOG_BYTES)
    categories.add('large-log');
  if (!categories.size)
    return null;
  const sourceEvidence = group.occurrences.flatMap((row) => {
    const data = evidence.get(row.occurrenceId);
    return data?.state === 'read' ? [data] : [];
  });
  const composition = sourceEvidence.find((data) => data.mainBytes !== undefined)
    ?? sourceEvidence[0];
  const folder = group.occurrences.find((row) => row.route === 'sdk-folder-scan');
  const updated = selection.updatedDates.get(group.key)?.timestamp ?? null;
  const categoryEvidence = [...hiddenEvidence(group), ...hints.map(evidenceFor)];
  if (categories.has('uncatalogued-sdk-folder'))
    categoryEvidence.push({
      code: 'uncatalogued-sdk-folder', confidence: 'recorded',
      text: 'No supported client catalog claims this verified SDK folder.',
      source: 'route=sdk-folder-scan',
    });
  if (categories.has('large-log'))
    categoryEvidence.push({
      code: 'large-log', confidence: 'recorded',
      text: `The measured source is at least ${CLEANUP_LARGE_LOG_BYTES.toLocaleString('en-US')} bytes.`,
      source: '20 MiB cleanup review threshold',
    });
  const notes = [
    !measurement.complete ? 'At least one source byte measurement is unknown. Unknown is not zero.' : '',
    measurement.changed ? 'The source changed during review. Byte measurements are unapproved.' : '',
    'A cleanup category does not prove the chat is safe to remove.',
  ].filter(Boolean);
  return {
    candidateId: candidateId(group.key),
    categories: [...categories],
    title: normal.title,
    selector: normal.selector,
    source: listingSourceLabel(group.representative),
    route: group.representative.route ?? 'unknown',
    updated: iso(updated),
    ageDays: updated === null ? null : Math.max(0, Math.floor((now - updated) / 86_400_000)),
    prompts: group.promptCount,
    bytes: {
      value: measurement.bytes,
      basis: measurement.bytes === null ? 'unmeasured' : measurement.values.size === 1 ? 'source-file' : 'source-group',
      complete: measurement.complete,
    },
    byteComposition: {
      mainBytes: composition?.mainBytes ?? null,
      subagentBytes: composition?.subagentBytes ?? null,
      subagentScopes: composition?.subagentScopes ?? 0,
      workspaceBytes: folder?.sdkFolderBytes ?? null,
      workspaceFiles: folder?.sdkFolderFileCount ?? null,
    },
    evidence: categoryEvidence,
    confidence: categoryEvidence.some((item) => item.confidence === 'inferred') ? 'inferred' : 'recorded',
    state: group.visibility.status === 'hidden' ? group.visibility.reason : null,
    notes,
    changedDuringReview: measurement.changed,
  };
}
function emptyFolderCandidate (folder: SdkNoEventFolder, now: number): CleanupCandidate {
  const notes = [
    'This folder has no events.jsonl. It is not necessarily file-empty.',
    'A cleanup category does not prove the folder is safe to remove.',
    ...(folder.skippedSymlinks ? [`${folder.skippedSymlinks} symlink(s) were not followed.`] : []),
    ...(folder.changed ? ['The folder changed during review. Byte measurements are unknown.'] : []),
  ];
  return {
    candidateId: candidateId(`sdk-no-events:${folder.path}`),
    categories: ['empty-sdk-folder'],
    title: `SDK folder ${folder.sessionId}`,
    selector: `sdk-folder:/${folder.sessionId}`,
    source: 'SDK folder without events.jsonl',
    route: 'sdk-folder-scan',
    updated: iso(folder.updatedTimestamp),
    ageDays: Math.max(0, Math.floor((now - folder.updatedTimestamp) / 86_400_000)),
    prompts: null,
    bytes: {
      value: folder.bytes,
      basis: folder.bytes === null ? 'unmeasured' : 'empty-folder-files',
      complete: folder.bytes !== null,
    },
    byteComposition: {
      mainBytes: null,
      subagentBytes: null,
      subagentScopes: 0,
      workspaceBytes: folder.bytes,
      workspaceFiles: folder.files,
    },
    evidence: [{
      code: 'empty-sdk-folder',
      confidence: 'recorded',
      text: `No events.jsonl is present. The folder holds ${folder.files} regular file(s).`,
      source: 'immediate SDK session-state folder scan',
    }],
    confidence: 'recorded',
    state: 'no-events-jsonl',
    notes,
    changedDuringReview: folder.changed,
  };
}
export function buildCleanupReview (
  selection: ListingSelection,
  options: SessionListingOptions,
  evidence: ReadonlyMap<string, ListingEvidence>,
  noEventFolders: readonly SdkNoEventFolder[] = [],
  now = Date.now(),
): CleanupReview {
  const normalRows = listingConversationOutputs(selection, options);
  const chatCandidates = selection.selectedGroups.flatMap((group, index) => {
    const candidate = chatCandidate(group, selection, normalRows[index]!, options, evidence, now);
    return candidate ? [{ candidate, group }] : [];
  });
  const folderCandidates = noEventFolders.map((folder) => ({
    candidate: emptyFolderCandidate(folder, now),
    group: null,
  }));
  const all = [...chatCandidates, ...folderCandidates];
  const compareNumbers = (left: number | null, right: number | null) =>
    left === null ? right === null ? 0 : 1 : right === null ? -1 : right - left;
  all.sort((left, right) => {
    const primary = options.sort === 'size'
      ? compareNumbers(left.candidate.bytes.value, right.candidate.bytes.value)
      : options.sort === 'turns'
        ? compareNumbers(left.candidate.prompts, right.candidate.prompts)
        : options.sort === 'created'
          ? compareNumbers(
            selection.createdDates.get(left.group?.key ?? '')?.timestamp ?? null,
            selection.createdDates.get(right.group?.key ?? '')?.timestamp ?? null)
          : compareNumbers(
            left.candidate.updated === null ? null : Date.parse(left.candidate.updated),
            right.candidate.updated === null ? null : Date.parse(right.candidate.updated));
    return primary || left.candidate.candidateId.localeCompare(right.candidate.candidateId);
  });
  const limit = options.limit;
  const limitedRows = limit === undefined ? all : all.slice(0, limit);
  const limited = limitedRows.map((item) => item.candidate);
  const knownPaths = new Map<string, number>();
  for (const { candidate, group } of limitedRows) {
    if (candidate.bytes.value === null)
      continue;
    if (candidate.bytes.basis === 'empty-folder-files') {
      knownPaths.set(`folder:${candidate.candidateId}`, candidate.bytes.value);
      continue;
    }
    if (!group) {
      knownPaths.set(`candidate:${candidate.candidateId}`, candidate.bytes.value);
      continue;
    }
    const paths = pathValues(group, evidence).values;
    for (const [sourcePath, value] of paths)
      knownPaths.set(sourcePath, value.bytes);
  }
  const categories = [...new Set(limited.flatMap((candidate) => candidate.categories))].sort().map((category) => {
    const members = limited.filter((candidate) => candidate.categories.includes(category));
    return {
      category,
      count: members.length,
      knownBytes: members.reduce((sum, candidate) => sum + (candidate.bytes.value ?? 0), 0),
      unknownBytes: members.filter((candidate) => candidate.bytes.value === null).length,
    };
  });
  return {
    generatedAt: new Date(now).toISOString(),
    largeLogBytes: CLEANUP_LARGE_LOG_BYTES,
    candidates: limited,
    categories,
    distinctCandidates: limited.length,
    knownBytes: [...knownPaths.values()].reduce((sum, bytes) => sum + bytes, 0),
    unknownByteCandidates: limited.filter((candidate) => candidate.bytes.value === null).length,
    changedDuringReview: limited.filter((candidate) => candidate.changedDuringReview).length,
  };
}
export function formatCleanupReview (review: CleanupReview): string {
  const lines = [
    'Cleanup review - read only. No source data was changed.',
    `${review.distinctCandidates} distinct candidates, ${formatListingByteSize(review.knownBytes)} known source bytes, ${review.unknownByteCandidates} unknown-byte candidates.`,
    `Large logs are at least ${formatListingByteSize(review.largeLogBytes)}. Age is context only, not a cleanup signal.`,
    'Category totals overlap. Use the distinct total above. Bytes are measured source bytes, not reclaimable disk space.',
    '',
  ];
  for (const total of review.categories) {
    lines.push(`${total.category}: ${total.count} candidate(s), ${formatListingByteSize(total.knownBytes)} known bytes, ${total.unknownBytes} unknown`);
    lines.push('CANDIDATE | UPDATED | AGE | PROMPTS | BYTES | BYTE BASIS | TITLE | SELECTOR | STATE | EVIDENCE');
    for (const candidate of review.candidates.filter((item) => item.categories.includes(total.category))) {
      lines.push([
        candidate.candidateId,
        candidate.updated ?? 'unknown',
        candidate.ageDays === null ? 'unknown' : `${candidate.ageDays}d`,
        candidate.prompts ?? 'unknown',
        candidate.bytes.value === null ? 'unknown' : candidate.bytes.value,
        candidate.bytes.basis,
        candidate.title.replaceAll('|', '¦'),
        candidate.selector,
        candidate.state ?? 'visible',
        candidate.evidence.filter((item) => item.code === total.category || candidate.categories.includes(item.code as CleanupCategory))
          .map((item) => item.text).join(' '),
      ].join(' | '));
      const composition = candidate.byteComposition;
      if (composition.mainBytes !== null || composition.workspaceBytes !== null) {
        lines.push(`  composition: main=${composition.mainBytes ?? 'unknown'}, subagents=${composition.subagentBytes ?? 'unknown'}, scopes=${composition.subagentScopes}, workspace=${composition.workspaceBytes ?? 'unknown'}, workspace files=${composition.workspaceFiles ?? 'unknown'}`);
      }
      candidate.notes.forEach((note) => lines.push(`  note: ${note}`));
    }
    lines.push('Category totals overlap. Use the distinct total above.', '');
  }
  return lines.join('\n');
}
export function formatCleanupJson (review: CleanupReview): string {
  return `${JSON.stringify({
    mode: 'cleanup-review',
    generatedAt: review.generatedAt,
    summary: {
      distinctCandidates: review.distinctCandidates,
      knownBytes: review.knownBytes,
      unknownByteCandidates: review.unknownByteCandidates,
      changedDuringReview: review.changedDuringReview,
      largeLogBytes: review.largeLogBytes,
      categoryTotals: review.categories,
      reclaimableBytes: null,
    },
    candidates: review.candidates,
    privacy: [
      'Bytes are measured source bytes, not reclaimable disk space.',
      'Category totals overlap. Add only distinct physical sources from the summary.',
      'Age is informational and is not a cleanup signal.',
    ],
  }, null, 2)}\n`;
}
function csvCell (value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@]/u.test(text))
    text = `'${text}`;
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
export const CLEANUP_CSV_COLUMNS = [
  'candidateId', 'categories', 'title', 'selector', 'source', 'route', 'updated', 'ageDays', 'prompts',
  'bytes', 'byteBasis', 'bytesComplete', 'mainBytes', 'subagentBytes', 'subagentScopes',
  'workspaceBytes', 'workspaceFiles', 'evidence', 'confidence', 'state', 'notes', 'changedDuringReview',
] as const;
export function formatCleanupCsv (review: CleanupReview): string {
  const rows = review.candidates.map((candidate) => ({
    ...candidate,
    categories: candidate.categories.join('|'),
    bytes: candidate.bytes.value,
    byteBasis: candidate.bytes.basis,
    bytesComplete: candidate.bytes.complete,
    mainBytes: candidate.byteComposition.mainBytes,
    subagentBytes: candidate.byteComposition.subagentBytes,
    subagentScopes: candidate.byteComposition.subagentScopes,
    workspaceBytes: candidate.byteComposition.workspaceBytes,
    workspaceFiles: candidate.byteComposition.workspaceFiles,
    evidence: candidate.evidence.map((item) => item.code).join('|'),
    notes: candidate.notes.join('|'),
  }));
  return [
    CLEANUP_CSV_COLUMNS.join(','),
    ...rows.map((row) => CLEANUP_CSV_COLUMNS.map((column) => csvCell(row[column])).join(',')),
  ].join('\r\n') + '\r\n';
}
export function formatCleanupGroupsJson (review: CleanupReview): string {
  return `${JSON.stringify({
    categories: review.categories,
    memberships: review.categories.flatMap((total) => review.candidates
      .filter((candidate) => candidate.categories.includes(total.category))
      .map((candidate) => ({ category: total.category, candidateId: candidate.candidateId }))),
  }, null, 2)}\n`;
}
export function formatCleanupGroupsCsv (review: CleanupReview): string {
  const rows = review.categories.flatMap((total) => review.candidates
    .filter((candidate) => candidate.categories.includes(total.category))
    .map((candidate) => [total.category, candidate.candidateId, candidate.bytes.value, candidate.bytes.basis]));
  return ['category,candidateId,bytes,byteBasis', ...rows.map((row) => row.map(csvCell).join(','))].join('\r\n') + '\r\n';
}
function html (value: unknown): string {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
export function formatCleanupReviewHtml (review: CleanupReview): string {
  const categories = review.categories.map((total) => {
    const rows = review.candidates.filter((candidate) => candidate.categories.includes(total.category)).map((candidate) => `
<tr><td><code>${html(candidate.candidateId)}</code></td><td>${html(candidate.updated ?? 'unknown')}</td>
<td>${html(candidate.ageDays ?? 'unknown')}</td><td>${html(candidate.prompts ?? 'unknown')}</td>
<td>${html(candidate.bytes.value ?? 'unknown')}</td><td>${html(candidate.bytes.basis)}</td>
<td>${html(candidate.title)}</td><td><code>${html(candidate.selector)}</code></td><td>${html(candidate.state ?? 'visible')}</td>
<td>${html(candidate.evidence.map((item) => item.text).join(' '))}<br>Main ${html(candidate.byteComposition.mainBytes ?? 'unknown')}; sub-agents ${html(candidate.byteComposition.subagentBytes ?? 'unknown')} across ${candidate.byteComposition.subagentScopes} scope(s); workspace ${html(candidate.byteComposition.workspaceBytes ?? 'unknown')} in ${html(candidate.byteComposition.workspaceFiles ?? 'unknown')} file(s).</td></tr>`).join('');
    return `<section><h2>${html(total.category)}</h2><p>${total.count} candidate(s), ${html(total.knownBytes)} known bytes, ${total.unknownBytes} unknown-byte candidate(s).</p>
<p><strong>Category totals overlap. Use the distinct total above.</strong></p>
<table><thead><tr><th>Candidate</th><th>Updated</th><th>Age days</th><th>Prompts</th><th>Bytes</th><th>Byte basis</th><th>Title</th><th>Selector</th><th>State</th><th>Evidence</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Copilot cleanup review</title><style>body{font:16px system-ui;margin:2rem}table{border-collapse:collapse;width:100%;font-size:.85rem}th,td{border:1px solid #ccc;padding:.4rem;text-align:left;vertical-align:top}th{background:#eef3f8}.metric{font-size:1.2rem}</style></head>
<body><h1>Cleanup review</h1><p class="metric">${review.distinctCandidates} distinct candidates, ${html(review.knownBytes)} known source bytes, ${review.unknownByteCandidates} unknown-byte candidates.</p>
<p><strong>Read only.</strong> A category is not evidence that a source is safe to remove. Bytes aren't reclaimable disk space. Unknown bytes aren't zero. Age is context only.</p>${categories}</body></html>`;
}
