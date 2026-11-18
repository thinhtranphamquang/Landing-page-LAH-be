const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MediaCache } = require('../dist/utils/mediaCache.util');

test('media cache shares pending work, expires from request start and retries errors', async () => {
  let now = 0, calls = 0, release;
  const cache = new MediaCache(4, 100, 50, () => now);
  const gate = new Promise(resolve => { release = resolve; });
  const load = async () => { calls++; await gate; return 'clip'; };
  const first = cache.read('clip', load, value => value.length);
  const second = cache.read('clip', load, value => value.length);
  await Promise.resolve();
  release();
  assert.deepEqual(await Promise.all([first, second]), ['clip', 'clip']);
  assert.equal(calls, 1);
  now = 51;
  assert.equal(await cache.read('clip', async () => 'new', v => v.length), 'new');
  await assert.rejects(cache.read('bad', async () => { throw new Error('offline'); }, () => 1));
  assert.equal(await cache.read('bad', async () => 'retry', v => v.length), 'retry');
});

test('media cache bounds bytes and entries, and never retains an expired signed URL', async () => {
  let now = 0;
  const cache = new MediaCache(2, 6, 50, () => now);
  await cache.read('a', async () => 'aaa', v => v.length);
  await cache.read('b', async () => 'bbb', v => v.length);
  await cache.read('c', async () => 'ccc', v => v.length);
  assert.equal(await cache.read('a', async () => 'fresh', v => v.length), 'fresh');
  await cache.read('large', async () => 'oversized', v => v.length);
  assert.equal(await cache.read('large', async () => 'again', v => v.length), 'again');
  await cache.read('slow', async () => { now = 100; return 'old'; }, v => v.length);
  assert.equal(await cache.read('slow', async () => 'fresh', v => v.length), 'fresh');
});
