import { lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ListingFolderStatus = 'exists' | 'gone-worktree' | 'gone' | 'unknown';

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
