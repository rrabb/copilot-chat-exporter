import { lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionListLocation } from './sources.ts';

export type ListingFolderStatus = 'exists' | 'gone-worktree' | 'gone' | 'unknown';

export const LISTING_LOCATIONS = [
  'local-folder', 'local-repo', 'worktree', 'repo-only', 'no-workspace', 'cloud-github', 'remote-host',
] as const satisfies readonly SessionListLocation[];

function localPath (value: string | null): string | null {
  if (!value)
    return null;
  try {
    return /^file:/iu.test(value) ? fileURLToPath(value) : value;
  } catch {
    return null;
  }
}

function normalizedPath (value: string | null): string | null {
  const local = localPath(value);
  if (!local || !path.isAbsolute(local))
    return null;
  return path.resolve(local).replace(/[\\/]+$/u, '').toLocaleLowerCase();
}

function finalPathPart (value: string | null): string | null {
  const normalized = normalizedPath(value);
  return normalized?.split(/[\\/]/u).filter(Boolean).at(-1) ?? null;
}

export function classifyListingFolder (
  folder: string | null,
  gitRoot: string | null,
  branch: string | null,
): ListingFolderStatus {
  const local = localPath(folder);
  if (!local || !path.isAbsolute(local))
    return 'unknown';
  try {
    lstatSync(local);
    return 'exists';
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT')
      return 'unknown';
  }

  const parts = normalizedPath(folder)?.split(/[\\/]/u).filter(Boolean) ?? [];
  if (parts.some((part) => part.endsWith('.worktrees')))
    return 'gone-worktree';

  const branchTail = branch?.replace(/[\\/]+$/u, '').split('/').filter(Boolean).at(-1)?.toLocaleLowerCase() ?? null;
  const folderTail = finalPathPart(folder);
  const rootTail = finalPathPart(gitRoot);
  if (branchTail && (branchTail === folderTail || branchTail === rootTail))
    return 'gone-worktree';
  return 'gone';
}

export function listingFolderStatusText (status: ListingFolderStatus | null | undefined): string {
  if (status === 'exists')
    return 'exists';
  if (status === 'gone-worktree')
    return 'gone · worktree';
  if (status === 'gone')
    return 'gone';
  return '?';
}

export function classifyListingLocation (
  execution: string | null,
  folder: string | null,
  repository: string | null,
  gitRoot: string | null,
  folderStatus: ListingFolderStatus | null,
  workspaceUri: string | null,
  providerType: string | null = null,
): SessionListLocation {
  const normalizedProvider = providerType?.toLowerCase() ?? '';
  if (execution === 'cloud'
    || /^(?:copilot-cloud-agent|cloud-sandbox(?:-task)?|cloud-automation-run)$/u.test(normalizedProvider))
    return 'cloud-github';
  if (execution === 'remote-host' || normalizedProvider.startsWith('remote-')
    || /^vscode-remote:/iu.test(workspaceUri ?? ''))
    return 'remote-host';
  if (folderStatus === 'gone-worktree'
    || folder?.toLowerCase().includes('.worktrees\\')
    || folder?.toLowerCase().includes('.worktrees/'))
    return 'worktree';
  if (folder && folderStatus !== 'gone' && folderStatus !== 'unknown' && gitRoot)
    return 'local-repo';
  if (folder && folderStatus !== 'gone' && folderStatus !== 'unknown')
    return 'local-folder';
  if (repository)
    return 'repo-only';
  return 'no-workspace';
}
