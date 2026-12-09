import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertSafeSourceCacheDestination, sourceCacheRoot } from './source-cache.ts';

const CACHE_VERSION = 2;
const TAIL_WINDOW = 4096;

interface CacheEntry {
  parserVersion: number;
  size: number;
  mtimeMs: number;
  offset: number;
  tailHash: string;
  data: unknown;
}
interface CacheDocument {
  version: number;
  updatedAt: string;
  entries: Record<string, CacheEntry>;
}
export interface ListingCacheLookup {
  mode: 'hit' | 'incremental' | 'full';
  data?: unknown;
  suffix?: Buffer;
  stat: Stats;
  offset: number;
}
export interface ListingCacheDiagnostics {
  kind: 'corrupt' | 'version' | 'unavailable';
  message: string;
}
export interface ListingCacheStats {
  hits: number;
  misses: number;
  incremental: number;
  full: number;
  writes: number;
  growthFallbacks: number;
  missesByParser: Record<string, number>;
  growthFallbacksByParser: Record<string, number>;
  missReasons: { missing: number; size: number; mtime: number; tail: number };
  entries: number;
  enabled: boolean;
  file: string | null;
}
export interface ListingCacheFileSystem {
  mkdir: typeof fs.mkdir;
  readFile: typeof fs.readFile;
  writeFile: typeof fs.writeFile;
  rename: typeof fs.rename;
  rm: typeof fs.rm;
  stat: typeof fs.stat;
  open: typeof fs.open;
}
export interface ListingCacheOptions {
  enabled?: boolean;
  root?: string;
  fileSystem?: ListingCacheFileSystem;
  clock?: () => Date;
}

const defaultFileSystem: ListingCacheFileSystem = {
  mkdir: fs.mkdir, readFile: fs.readFile, writeFile: fs.writeFile, rename: fs.rename,
  rm: fs.rm, stat: fs.stat, open: fs.open,
};
const emptyDocument = (clock: () => Date): CacheDocument => ({
  version: CACHE_VERSION, updatedAt: clock().toISOString(), entries: {},
});
function isRecord (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validEntry (value: unknown): value is CacheEntry {
  if (!isRecord(value))
    return false;
  const size = value.size;
  const offset = value.offset;
  return Number.isSafeInteger(value.parserVersion) && typeof size === 'number' && Number.isSafeInteger(size) && size >= 0
    && typeof value.mtimeMs === 'number' && Number.isFinite(value.mtimeMs)
    && typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 && offset <= size
    && typeof value.tailHash === 'string' && /^[0-9a-f]{64}$/u.test(value.tailHash);
}
function keyFor (file: string, parserVersion: number): string {
  const normalized = path.resolve(file);
  const identity = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  return createHash('sha256').update(`${identity}\0${parserVersion}`).digest('hex');
}
export function listingMetadataCachePath (root = sourceCacheRoot()): string {
  const directory = path.join(path.resolve(root), 'listing-cache');
  assertSafeSourceCacheDestination(directory);
  return path.join(directory, 'metadata.json');
}
async function tailHash (file: string, offset: number, fileSystem: ListingCacheFileSystem): Promise<string> {
  if (offset === 0)
    return createHash('sha256').update('').digest('hex');
  const start = Math.max(0, offset - TAIL_WINDOW);
  const handle = await fileSystem.open(file, 'r');
  try {
    const bytes = Buffer.allocUnsafe(offset - start);
    await handle.read(bytes, 0, bytes.length, start);
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    await handle.close();
  }
}

export class ListingMetadataCache {
  private document: CacheDocument;
  private readonly fileSystem: ListingCacheFileSystem;
  private readonly clock: () => Date;
  private dirty = false;
  private readonly stats: ListingCacheStats;
  readonly diagnostics: ListingCacheDiagnostics[] = [];

  private constructor (enabled: boolean, file: string | null, document: CacheDocument,
    fileSystem: ListingCacheFileSystem, clock: () => Date) {
    this.document = document;
    this.fileSystem = fileSystem;
    this.clock = clock;
    this.stats = {
      hits: 0, misses: 0, incremental: 0, full: 0, writes: 0, growthFallbacks: 0,
      missesByParser: {}, growthFallbacksByParser: {},
      missReasons: { missing: 0, size: 0, mtime: 0, tail: 0 }, entries: 0, enabled, file,
    };
  }

  static async open (options: ListingCacheOptions = {}): Promise<ListingMetadataCache> {
    const enabled = options.enabled !== false;
    const fileSystem = options.fileSystem ?? defaultFileSystem;
    const clock = options.clock ?? (() => new Date());
    const file = enabled ? listingMetadataCachePath(options.root ?? sourceCacheRoot()) : null;
    const document = emptyDocument(clock);
    const cache = new ListingMetadataCache(enabled, file, document, fileSystem, clock);
    if (!enabled || !file)
      return cache;
    try {
      const raw: unknown = JSON.parse(await fileSystem.readFile(file, 'utf8'));
      if (!isRecord(raw) || raw.version !== CACHE_VERSION) {
        cache.diagnostics.push({ kind: 'version', message: 'Listing metadata cache version is unknown and was discarded.' });
        cache.dirty = true;
      } else if (!isRecord(raw.entries) || typeof raw.updatedAt !== 'string') {
        cache.diagnostics.push({ kind: 'corrupt', message: 'Listing metadata cache is corrupt and was discarded.' });
        cache.dirty = true;
      } else {
        cache.document = { version: CACHE_VERSION, updatedAt: raw.updatedAt, entries: {} };
        for (const [key, entry] of Object.entries(raw.entries)) {
          if (/^[0-9a-f]{64}$/u.test(key) && validEntry(entry))
            cache.document.entries[key] = entry;
          else {
            cache.diagnostics.push({ kind: 'corrupt', message: 'One listing metadata cache entry is corrupt and was discarded.' });
            cache.dirty = true;
          }
        }
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        cache.diagnostics.push({ kind: 'corrupt', message: 'Listing metadata cache could not be read and was discarded.' });
        cache.dirty = true;
      }
    }
    cache.stats.entries = Object.keys(cache.document.entries).length;
    return cache;
  }

  static async clear (options: ListingCacheOptions = {}): Promise<void> {
    const fileSystem = options.fileSystem ?? defaultFileSystem;
    const file = listingMetadataCachePath(options.root ?? sourceCacheRoot());
    await fileSystem.rm(path.dirname(file), { recursive: true, force: true });
  }

  isEnabled (): boolean {
    return this.stats.enabled;
  }

  async lookup (file: string, parserVersion: number): Promise<ListingCacheLookup> {
    const stat = await this.fileSystem.stat(file);
    if (!this.stats.enabled) {
      this.stats.misses += 1;
      this.stats.full += 1;
      return { mode: 'full', stat, offset: 0 };
    }
    const key = keyFor(file, parserVersion);
    const entry = this.document.entries[key];
    if (entry?.parserVersion === parserVersion && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs) {
      this.stats.hits += 1;
      return { mode: 'hit', data: entry.data, stat, offset: entry.offset };
    }
    this.stats.misses += 1;
    const parserKey = String(parserVersion);
    this.stats.missesByParser[parserKey] = (this.stats.missesByParser[parserKey] ?? 0) + 1;
    if (!entry || entry.parserVersion !== parserVersion)
      this.stats.missReasons.missing += 1;
    else if (entry.size !== stat.size)
      this.stats.missReasons.size += 1;
    else
      this.stats.missReasons.mtime += 1;
    if (entry?.parserVersion === parserVersion && stat.size > entry.size) {
      try {
        if (await tailHash(file, entry.offset, this.fileSystem) === entry.tailHash) {
          const handle = await this.fileSystem.open(file, 'r');
          try {
            const suffix = Buffer.allocUnsafe(stat.size - entry.offset);
            await handle.read(suffix, 0, suffix.length, entry.offset);
            this.stats.incremental += 1;
            return { mode: 'incremental', data: entry.data, suffix, stat, offset: entry.offset };
          } finally {
            await handle.close();
          }
        }
        this.stats.missReasons.tail += 1;
      } catch (error) {
        this.stats.missReasons.tail += 1;
        this.diagnostics.push({ kind: 'unavailable', message: `Listing cache tail validation failed for a source file: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
    this.stats.full += 1;
    return { mode: 'full', stat, offset: 0 };
  }

  markIncrementalFallback (parserVersion?: number): void {
    if (this.stats.incremental > 0) {
      this.stats.incremental -= 1;
      this.stats.full += 1;
      this.stats.growthFallbacks += 1;
      if (parserVersion !== undefined) {
        const parserKey = String(parserVersion);
        this.stats.growthFallbacksByParser[parserKey] = (this.stats.growthFallbacksByParser[parserKey] ?? 0) + 1;
      }
    }
  }

  delete (file: string, parserVersion: number): void {
    if (!this.stats.enabled)
      return;
    const key = keyFor(file, parserVersion);
    if (this.document.entries[key]) {
      delete this.document.entries[key];
      this.dirty = true;
    }
  }

  async put (file: string, parserVersion: number, data: unknown, stat?: Stats): Promise<void> {
    if (!this.stats.enabled || !this.stats.file)
      return;
    const current = stat ?? await this.fileSystem.stat(file);
    const key = keyFor(file, parserVersion);
    const hash = await tailHash(file, current.size, this.fileSystem);
    const entry: CacheEntry = {
      parserVersion, size: current.size, mtimeMs: current.mtimeMs, offset: current.size,
      tailHash: hash, data,
    };
    if (isDeepStrictEqual(this.document.entries[key], entry))
      return;
    this.document.entries[key] = entry;
    this.dirty = true;
    this.stats.entries = Object.keys(this.document.entries).length;
  }

  async readRange (file: string, offset: number, length: number): Promise<Buffer> {
    const handle = await this.fileSystem.open(file, 'r');
    try {
      const bytes = Buffer.allocUnsafe(length);
      const read = await handle.read(bytes, 0, length, offset);
      if (read.bytesRead !== length)
        throw new Error('Cached byte range is shorter than expected.');
      return bytes;
    } finally {
      await handle.close();
    }
  }

  async flush (): Promise<void> {
    if (!this.stats.enabled || !this.stats.file || !this.dirty)
      return;
    await this.fileSystem.mkdir(path.dirname(this.stats.file), { recursive: true });
    this.document.updatedAt = this.clock().toISOString();
    const temporary = `${this.stats.file}.${process.pid}-${randomUUID()}.tmp`;
    try {
      await this.fileSystem.writeFile(temporary, `${JSON.stringify(this.document)}\n`, { flag: 'wx' });
      await this.fileSystem.rename(temporary, this.stats.file);
      this.stats.writes += 1;
    } catch (error) {
      await this.fileSystem.rm(temporary, { force: true }).catch(() => undefined);
      this.diagnostics.push({ kind: 'unavailable', message: `Listing metadata cache could not be written: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    this.dirty = false;
  }

  snapshot (): ListingCacheStats {
    return { ...this.stats, entries: Object.keys(this.document.entries).length };
  }
}

