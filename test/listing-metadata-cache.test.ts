import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ListingMetadataCache, listingMetadataCachePath } from '../src/session/listing-metadata-cache.ts';
import { hashText, readCachedPrompt, type CachedTextRange } from '../src/session/listing-cache-records.ts';

async function fixture (context: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cce-listing-cache-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'events.jsonl');
  await fs.writeFile(file, '{"type":"one"}\n');
  return { root, file };
}

test('persistent cache hits stable files and misses size or mtime changes', async (context) => {
  const { root, file } = await fixture(context);
  const cache = await ListingMetadataCache.open({ root });
  assert.equal((await cache.lookup(file, 7)).mode, 'full');
  await cache.put(file, 7, { count: 1 });
  await cache.put(file, 8, { count: 1, parser: 8 });
  await cache.flush();
  assert.equal(cache.snapshot().writes, 1, 'many in-memory updates still produce one atomic file write');
  const reopened = await ListingMetadataCache.open({ root });
  assert.deepEqual((await reopened.lookup(file, 7)).data, { count: 1 });
  await reopened.put(file, 7, { count: 1 });
  await reopened.flush();
  assert.equal(reopened.snapshot().writes, 0, 'unchanged entries do not rewrite the cache');
  await fs.appendFile(file, '{"type":"two"}\n');
  assert.equal((await reopened.lookup(file, 7)).mode, 'incremental');
  reopened.markIncrementalFallback(7);
  assert.equal(reopened.snapshot().growthFallbacks, 1);
  assert.equal(reopened.snapshot().growthFallbacksByParser['7'], 1);
  assert.equal(reopened.snapshot().missesByParser['7'], 1);
  assert.equal(reopened.snapshot().missReasons.size, 1);
  await fs.writeFile(file, 'xxxxxxxxxxxxxxx\n');
  assert.equal((await reopened.lookup(file, 7)).mode, 'full');
});

test('incremental append data can match a full parse', async (context) => {
  const { root, file } = await fixture(context);
  const cache = await ListingMetadataCache.open({ root });
  await cache.put(file, 1, { lines: 1, bytes: (await fs.stat(file)).size });
  await cache.flush();
  await fs.appendFile(file, '{"type":"two"}\n{"type":"three"}\n');
  const lookup = await (await ListingMetadataCache.open({ root })).lookup(file, 1);
  assert.equal(lookup.mode, 'incremental');
  const previous = lookup.data as { lines: number; bytes: number };
  const suffixLines = lookup.suffix!.toString('utf8').trim().split(/\r?\n/u).length;
  assert.deepEqual({ lines: previous.lines + suffixLines, bytes: previous.bytes + lookup.suffix!.length }, {
    lines: 3, bytes: (await fs.readFile(file)).length,
  });
});

test('tail mismatch and truncation force a full read', async (context) => {
  const { root, file } = await fixture(context);
  const cache = await ListingMetadataCache.open({ root });
  const original = await fs.readFile(file);
  await cache.put(file, 2, original.length);
  await cache.flush();
  const changed = Buffer.from(original);
  changed[1] = 'X'.charCodeAt(0);
  await fs.writeFile(file, Buffer.concat([changed, Buffer.from('{"type":"two"}\n')]));
  assert.equal((await (await ListingMetadataCache.open({ root })).lookup(file, 2)).mode, 'full');

  const second = await ListingMetadataCache.open({ root });
  await second.put(file, 2, 2);
  await second.flush();
  await fs.writeFile(file, 'x');
  assert.equal((await (await ListingMetadataCache.open({ root })).lookup(file, 2)).mode, 'full');
});

test('corrupt and unknown-version caches are discarded without failure', async (context) => {
  const { root, file } = await fixture(context);
  const target = listingMetadataCachePath(root);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, '{bad');
  const corrupt = await ListingMetadataCache.open({ root });
  assert.ok(corrupt.diagnostics.some((item) => item.kind === 'corrupt'));
  assert.equal((await corrupt.lookup(file, 1)).mode, 'full');

  await fs.writeFile(target, JSON.stringify({ version: 999, updatedAt: new Date().toISOString(), entries: {} }));
  const version = await ListingMetadataCache.open({ root });
  assert.ok(version.diagnostics.some((item) => item.kind === 'version'));
  assert.equal((await version.lookup(file, 1)).mode, 'full');
});

test('parser version changes invalidate records and --no-cache writes nothing', async (context) => {
  const { root, file } = await fixture(context);
  const cache = await ListingMetadataCache.open({ root });
  await cache.put(file, 4, { value: 1 });
  await cache.flush();
  assert.equal((await (await ListingMetadataCache.open({ root })).lookup(file, 5)).mode, 'full');

  const disabledRoot = path.join(root, 'disabled');
  const disabled = await ListingMetadataCache.open({ root: disabledRoot, enabled: false });
  await disabled.put(file, 4, { value: 1 });
  await disabled.flush();
  await assert.rejects(fs.stat(listingMetadataCachePath(disabledRoot)), /ENOENT/u);
});

test('cache destination refuses native session stores', async (context) => {
  const { root } = await fixture(context);
  assert.throws(() => listingMetadataCachePath(path.join(root, '.copilot')),
    /outside native session stores/u);
  assert.throws(() => listingMetadataCachePath(path.join(root, 'User', 'workspaceStorage')),
    /outside native session stores/u);
});

test('prompt byte reads validate content hashes before use', async (context) => {
  const { root, file } = await fixture(context);
  const raw = JSON.stringify({ type: 'user.message', id: 'one', data: { content: 'private prompt' } });
  await fs.writeFile(file, raw);
  const range: CachedTextRange = {
    offset: 0, length: Buffer.byteLength(raw), kind: 'sdk-user', id: 'one', hash: hashText('private prompt'),
  };
  const cache = await ListingMetadataCache.open({ root });
  assert.equal(await readCachedPrompt(cache, file, range), 'private prompt');
  const before = await fs.stat(file);
  await fs.writeFile(file, raw.replace('private', 'changed'));
  const after = await fs.stat(file);
  await fs.utimes(file, new Date(after.atime), new Date(after.mtime));
  assert.equal(after.size, before.size);
  await assert.rejects(readCachedPrompt(cache, file, range), /hash/u);
});

test('clear removes only the listing cache before the next run', async (context) => {
  const { root, file } = await fixture(context);
  const cache = await ListingMetadataCache.open({ root });
  await cache.put(file, 1, { value: 1 });
  await cache.flush();
  await fs.writeFile(path.join(root, 'unrelated.txt'), 'keep');
  await ListingMetadataCache.clear({ root });
  await assert.rejects(fs.stat(listingMetadataCachePath(root)), /ENOENT/u);
  assert.equal(await fs.readFile(path.join(root, 'unrelated.txt'), 'utf8'), 'keep');
});
