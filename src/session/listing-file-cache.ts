import { promises as fs, type Stats } from 'node:fs';

export class ListingFileChangedError extends Error {
  readonly file: string;

  constructor (file: string) {
    super(`File changed while listing bytes were read: ${file}`);
    this.name = 'ListingFileChangedError';
    this.file = file;
  }
}

export interface CachedListingFile {
  bytes: Buffer;
  stat: Stats;
}
interface CachedListingRead {
  size: number;
  mtimeMs: number;
  read: Promise<CachedListingFile>;
}
export type ListingFileCache = Map<string, CachedListingRead>;

export function createListingFileCache (): ListingFileCache {
  return new Map();
}

/** Reuses stable raw bytes and rechecks the file stamp before every consumer. */
export async function readListingFile (cache: ListingFileCache, file: string): Promise<CachedListingFile> {
  const current = await fs.stat(file);
  const size = current.size;
  const mtimeMs = current.mtimeMs;
  let cached = cache.get(file);
  if (!cached || cached.size !== size || cached.mtimeMs !== mtimeMs) {
    const read = (async () => {
      const bytes = await fs.readFile(file);
      const after = await fs.stat(file);
      if (after.size !== size || after.mtimeMs !== mtimeMs)
        throw new ListingFileChangedError(file);
      return { bytes, stat: after };
    })();
    cached = { size, mtimeMs, read };
    cache.set(file, cached);
  }
  try {
    const result = await cached.read;
    const after = await fs.stat(file);
    if (after.size !== cached.size || after.mtimeMs !== cached.mtimeMs) {
      if (cache.get(file) === cached)
        cache.delete(file);
      return readListingFile(cache, file);
    }
    return result;
  } catch (error) {
    cache.get(file) === cached && cache.delete(file);
    throw error;
  }
}
