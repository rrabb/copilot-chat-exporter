import { promises as fs, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { defaultSourceCacheRoot, legacySourceCacheRoots } from './cache-paths.ts';

const OWNER_FILE = '.cce-capture.json';
const temporaryCaptures = new Map<string, string>();
const leases = new Set<string>();
// Normal-exit cleanup. One failed removal mustn't skip the rest. A registration stays when its folder
// can't be removed, so `--cache --clean` can still find the abandoned capture.
process.once('exit', () => {
  for (const lease of leases)
    try {
      rmSync(lease, { force: true });
    } catch {}
  for (const [directory, registration] of temporaryCaptures)
    try {
      rmSync(directory, { recursive: true, force: true });
      rmSync(registration, { force: true });
    } catch {}
});
interface CaptureOwner {
  version: 1;
  id: string;
  directory: string;
  createdAt: string;
  kind: 'local' | 'sdk' | 'corpus';
  activePid: number | null;
  kept: boolean;
  receipts: string[];
}

/** One configurable location for private captures, registrations and receipts. */
export function sourceCacheRoot (): string {
  const configured = process.env.CCE_CACHE_DIR;
  if (configured !== undefined && !configured.trim())
    throw new Error('CCE_CACHE_DIR requires a nonempty directory path.');
  const defaultRoot = defaultSourceCacheRoot();
  if (process.env.NODE_TEST_CONTEXT && (!configured || path.resolve(configured) === path.resolve(defaultRoot)))
    throw new Error('Tests must set an isolated CCE_CACHE_DIR before allocating captures or receipts.');
  const directory = path.resolve(configured ?? defaultRoot);
  assertSafeSourceCacheDestination(directory);
  return directory;
}

export function assertSafeSourceCacheDestination (directory: string): void {
  const home = path.resolve(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'));
  if (/(?:^|[\\/])(?:workspaceStorage|globalStorage|agentSessionData|session-state|\.copilot)(?:[\\/]|$)/iu.test(directory)
    || directory === home || inside(home, directory))
    throw new Error('Private capture destinations must be outside native session stores.');
}

export async function createSourceCacheDirectory (prefix: string): Promise<string> {
  const root = sourceCacheRoot();
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, prefix));
  try {
    await registerCapture(directory, prefix.includes('local') ? 'local' : 'sdk');
  } catch (error) {
    // This call just created the folder, so removing it can't touch user data.
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
  return directory;
}

const registrationFile = (directory: string) => path.join(sourceCacheRoot(), 'registrations',
  `${createHash('sha256').update(path.resolve(directory)).digest('hex')}.json`);

function inside (root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function noLinks (directory: string): Promise<void> {
  let current = path.resolve(directory);
  for (;;) {
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink())
      throw new Error('Cache operations refuse symbolic links and junctions.');
    const parent = path.dirname(current);
    if (parent === current)
      break;
    current = parent;
  }
}

export async function registerCapture (directory: string, kind: CaptureOwner['kind']): Promise<void> {
  directory = path.resolve(directory);
  assertSafeSourceCacheDestination(directory);
  await noLinks(directory);
  const owner: CaptureOwner = { version: 1, id: randomUUID(), directory, kind,
    createdAt: new Date().toISOString(), activePid: process.pid, kept: false, receipts: [] };
  const marker = path.join(directory, OWNER_FILE);
  await fs.writeFile(marker, `${JSON.stringify(owner)}\n`, { flag: 'wx' });
  const registration = registrationFile(directory);
  try {
    await fs.mkdir(path.dirname(registration), { recursive: true });
    await fs.writeFile(registration, `${JSON.stringify({ directory, id: owner.id })}\n`, { flag: 'wx' });
  } catch (error) {
    await fs.rm(marker, { force: true });
    throw error;
  }
  temporaryCaptures.set(directory, registration);
}

async function captureOwner (directory: string): Promise<CaptureOwner> {
  directory = path.resolve(directory);
  await noLinks(directory);
  const marker = path.join(directory, OWNER_FILE);
  await noLinks(marker);
  const owner: CaptureOwner = JSON.parse(await fs.readFile(marker, 'utf8'));
  const registration = registrationFile(directory);
  await noLinks(registration);
  const registered: { directory: string; id: string } = JSON.parse(await fs.readFile(registration, 'utf8'));
  if (owner.version !== 1 || owner.directory !== directory || registered.directory !== directory
    || owner.id !== registered.id || !Array.isArray(owner.receipts)
    || !['local', 'sdk', 'corpus'].includes(owner.kind) || !Number.isFinite(Date.parse(owner.createdAt))
    || (owner.kind !== 'corpus' && !inside(sourceCacheRoot(), directory)))
    throw new Error('Capture ownership does not match its cache registration.');
  return owner;
}

export async function finishCapture (directory: string, kept: boolean, receipt?: string): Promise<void> {
  const owner = await captureOwner(directory);
  owner.activePid = null;
  owner.kept = kept;
  if (receipt && !owner.receipts.includes(receipt))
    owner.receipts.push(receipt);
  await fs.writeFile(path.join(directory, OWNER_FILE), `${JSON.stringify(owner)}\n`);
  kept && temporaryCaptures.delete(path.resolve(directory));
}

export async function keepCaptureDuringFailure (directory: string): Promise<void> {
  const owner = await captureOwner(directory);
  owner.kept = true;
  owner.activePid = process.pid;
  await fs.writeFile(path.join(directory, OWNER_FILE), `${JSON.stringify(owner)}\n`);
  temporaryCaptures.delete(path.resolve(directory));
}

async function leased (directory: string): Promise<boolean> {
  for (const name of await fs.readdir(directory)) {
    const match = /^\.cce-lease-(\d+)-/u.exec(name);
    if (match && running(Number(match[1])))
      return true;
  }
  return false;
}

export async function leaseCapture (directory: string): Promise<() => Promise<void>> {
  await captureOwner(directory);
  const lease = path.join(directory, `.cce-lease-${process.pid}-${randomUUID()}`);
  const deleting = path.join(directory, '.cce-deleting');
  const release = async () => {
    await fs.rm(lease, { force: true });
    leases.delete(lease);
  };
  await fs.writeFile(lease, '', { flag: 'wx' });
  leases.add(lease);
  try {
    try {
      await fs.stat(deleting);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return release;
      throw error;
    }
    throw new Error('Source capture cleanup is in progress. Retry after re-exporting.');
  } catch (error) {
    await release();
    throw error;
  }
}

function running (pid: number | null): boolean {
  if (pid === null)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH')
      return false;
    throw error;
  }
}

async function treeSize (directory: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink())
      throw new Error('Cache capture contains a link; cleanup refused.');
    if (entry.isDirectory()) {
      const size = await treeSize(file);
      bytes += size.bytes;
      files += size.files;
    } else if (entry.isFile()) {
      bytes += (await fs.stat(file)).size;
      files++;
    } else {
      throw new Error('Cache capture contains an unsupported filesystem entry.');
    }
  }
  return { bytes, files };
}

/** Exact registered directory only. Never removes borrowed snapshots or native input paths. */
export async function discardCapture (directory: string): Promise<number> {
  const owner = await captureOwner(directory);
  const deleting = path.join(directory, '.cce-deleting');
  await fs.writeFile(deleting, '', { flag: 'wx' });
  try {
    if ((owner.activePid !== process.pid && running(owner.activePid)) || await leased(directory))
      throw new Error('The source capture is in use; cleanup refused.');
    const { bytes } = await treeSize(directory);
    for (const receipt of owner.receipts) {
      if (!inside(path.join(sourceCacheRoot(), 'receipts'), receipt))
        throw new Error('Capture receipt lies outside the configured receipt store.');
      await noLinks(receipt);
    }
    for (const receipt of owner.receipts)
      await fs.rm(receipt);
    await fs.rm(directory, { recursive: true });
    await fs.rm(registrationFile(directory), { force: true });
    temporaryCaptures.delete(path.resolve(directory));
    return bytes;
  } finally {
    await fs.rm(deleting, { force: true });
  }
}

export interface CacheEntry {
  ownerId: string;
  directory: string;
  kind: CaptureOwner['kind'];
  createdAt: string;
  bytes: number;
  files: number;
  receipts: string[];
  active: boolean;
  kept: boolean;
  /** Not kept, and its owner process is gone, for example after a crash or forced kill. */
  abandoned: boolean;
  outputs: string[];
}

/** A registration whose capture folder no longer exists. It holds no chat data. */
export interface StaleRegistration {
  file: string;
  directory: string;
  modifiedAt: string;
  identity: string;
}

async function missing (file: string): Promise<boolean> {
  try {
    await fs.lstat(file);
    return false;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return true;
    throw error;
  }
}

async function scanSourceCache (): Promise<{ entries: CacheEntry[]; stale: StaleRegistration[] }> {
  const folder = path.join(sourceCacheRoot(), 'registrations');
  let names;
  try {
    names = await fs.readdir(folder);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return { entries: [], stale: [] };
    throw error;
  }
  await noLinks(folder);
  const results: CacheEntry[] = [];
  const stale: StaleRegistration[] = [];
  for (const name of names) {
    const registration = path.join(folder, name);
    await noLinks(registration);
    const text = await fs.readFile(registration, 'utf8');
    const registered: { directory: string } = JSON.parse(text);
    if (typeof registered.directory !== 'string' || registrationFile(registered.directory) !== registration)
      throw new Error('Capture ownership does not match its cache registration.');
    if (await missing(registered.directory)) {
      const stat = await fs.stat(registration);
      stale.push({ file: registration, directory: registered.directory, modifiedAt: stat.mtime.toISOString(),
        identity: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${text}` });
      continue;
    }
    const owner = await captureOwner(registered.directory);
    const size = await treeSize(owner.directory);
    const outputs: string[] = [];
    for (const receipt of owner.receipts) {
      if (!inside(path.join(sourceCacheRoot(), 'receipts'), receipt))
        throw new Error('Capture receipt lies outside the configured receipt store.');
      await noLinks(receipt);
      const value: { output?: string } = JSON.parse(await fs.readFile(receipt, 'utf8'));
      value.output && outputs.push(value.output);
    }
    const active = running(owner.activePid) || await leased(owner.directory);
    results.push({ ownerId: owner.id, directory: owner.directory, kind: owner.kind, createdAt: owner.createdAt, ...size,
      receipts: owner.receipts, outputs, active, kept: owner.kept, abandoned: !owner.kept && !active });
  }

  results.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  stale.sort((a, b) => a.modifiedAt.localeCompare(b.modifiedAt));
  return { entries: results, stale };
}

export async function listSourceCache (): Promise<CacheEntry[]> {
  return (await scanSourceCache()).entries;
}

export async function listStaleRegistrations (): Promise<StaleRegistration[]> {
  return (await scanSourceCache()).stale;
}

export async function sourceCacheSize () {
  const root = sourceCacheRoot();
  const entries = await listSourceCache();
  const size = await fs.stat(root).then(() => treeSize(root), (error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return { bytes: 0, files: 0 };
    throw error;
  });
  const external = entries.filter((entry) => !inside(root, entry.directory)).reduce((sum, entry) => sum + entry.bytes, 0);
  return { ...size, externalSnapshotBytes: external, totalBytes: size.bytes + external };
}

export async function legacySourceCacheSizes () {
  const roots = [...legacySourceCacheRoots()];
  for (const entry of await fs.readdir(os.tmpdir(), { withFileTypes: true }))
    if (entry.isDirectory() && /^cce-(?:local-source-|sources-|export-snapshots$)/u.test(entry.name))
      roots.push(path.join(os.tmpdir(), entry.name));
  const results = [];
  for (const directory of roots) {
    try {
      await noLinks(directory);
      results.push({ directory, ...await treeSize(directory) });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        throw error;
    }
  }
  return results;
}

export interface CachedFailureLog {
  file: string;
  bytes: number;
  modifiedAt: string;
  identity: string;
}

export async function listFailureLogs (): Promise<CachedFailureLog[]> {
  const directory = path.join(sourceCacheRoot(), 'failures');
  const logs: CachedFailureLog[] = [];
  try {
    await noLinks(directory);
    for (const name of await fs.readdir(directory)) {
      if (!/^failed-[a-zA-Z0-9_-]+-\d{6}_\d{6}(?:-\d+)?\.log$/u.test(name))
        continue;
      const file = path.join(directory, name);
      await noLinks(file);
      const stat = await fs.stat(file);
      if (!stat.isFile())
        throw new Error('Failure log is not a regular file; cleanup refused.');
      logs.push({
        file, bytes: stat.size, modifiedAt: stat.mtime.toISOString(),
        identity: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
      });
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
  }
  return logs;
}

export async function cleanSourceCache (options: {
  olderThanDays?: number; dryRun?: boolean; yes?: boolean; includeCorpus?: boolean;
  targets?: CacheEntry[];
  failureLogTargets?: CachedFailureLog[];
  staleTargets?: StaleRegistration[];
} = {}) {
  const days = options.olderThanDays ?? 0;
  if (!Number.isFinite(days) || days < 0)
    throw new Error('--older-than requires a nonnegative number of days.');
  const cutoff = Date.now() - days * 86_400_000;
  const { entries, stale } = await scanSourceCache();
  const failureLogs = await listFailureLogs();
  const selectedFailureLogs = failureLogs.filter((log) => Date.parse(log.modifiedAt) <= cutoff
    && (!options.failureLogTargets || options.failureLogTargets.some((target) => target.file === log.file && target.identity === log.identity)));
  const selected = entries.filter((entry) => (entry.kept || entry.abandoned) && !entry.active && Date.parse(entry.createdAt) <= cutoff
    && (entry.kind !== 'corpus' || options.includeCorpus)
    && (!options.targets || options.targets.some((target) => target.directory === entry.directory && target.ownerId === entry.ownerId)));
  const selectedStale = stale.filter((item) => Date.parse(item.modifiedAt) <= cutoff
    && (!options.staleTargets || options.staleTargets.some((target) => target.file === item.file && target.identity === item.identity)));
  let freedBytes = 0;
  if (options.yes && !options.dryRun)
    for (const entry of selected) {
      const owner = await captureOwner(entry.directory);
      if (owner.id !== entry.ownerId || owner.kept !== entry.kept || running(owner.activePid) || await leased(entry.directory))
        throw new Error('The source capture changed or is in use; cleanup refused.');
      freedBytes += await discardCapture(entry.directory);
    }
  if (options.yes && !options.dryRun)
    for (const item of selectedStale) {
      const current = (await scanSourceCache()).stale.find((candidate) => candidate.file === item.file);
      if (!current || current.identity !== item.identity)
        throw new Error('Stale registration changed after preview; cleanup refused.');
      await fs.unlink(item.file);
    }
  if (options.yes && !options.dryRun)
    for (const log of selectedFailureLogs) {
      const current = (await listFailureLogs()).find((item) => item.file === log.file);
      if (!current || current.identity !== log.identity)
        throw new Error('Failure log changed after preview; cleanup refused.');
      await fs.unlink(log.file);
      freedBytes += log.bytes;
    }
  return { entries, selected, failureLogs, selectedFailureLogs, stale, selectedStale, freedBytes, dryRun: options.dryRun === true || !options.yes };
}
