// node --test tests/cache/searchCache.unit.mjs      (or: npm run test:cache)
// Splunk is mocked by the `search` function passed to getSearchResult; nothing touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { cleanupCache, getSearchResult, maxStaleAgeMsFromEnv } = require('../../searchCache.js');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const MAX_STALE = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 15, 9, 0, 0);

const entry = (createdAt, refreshSeconds, rows) => ({
  data: { fields: ['n'], columns: [rows], meta: { totalCount: rows.length } },
  createdAt,
  expiresAt: createdAt + refreshSeconds * 1000
});

test('max stale age defaults to 24 h and follows DASHPUB_CACHE_MAX_STALE_AGE', () => {
  assert.equal(maxStaleAgeMsFromEnv({}), 24 * HOUR);
  assert.equal(maxStaleAgeMsFromEnv({ DASHPUB_CACHE_MAX_STALE_AGE: '600' }), 10 * MIN);
  assert.equal(maxStaleAgeMsFromEnv({ DASHPUB_CACHE_MAX_STALE_AGE: 'junk' }), 24 * HOUR);
});

test('cleanupCache keeps an entry past its refresh but within the max stale age', () => {
  const cache = new Map([['ds1', entry(T0, 60, [1])]]);
  // 20 minutes on: long past the 60 s refresh, well within 24 h
  const cleaned = cleanupCache(cache, { now: T0 + 20 * MIN, maxStaleAgeMs: MAX_STALE });
  assert.equal(cleaned, 0);
  assert.ok(cache.has('ds1'));
});

test('cleanupCache removes an entry past the max stale age', () => {
  const cache = new Map([
    ['old', entry(T0, 60, [1])],
    ['recent', entry(T0 + 24 * HOUR, 60, [2])]
  ]);
  const cleaned = cleanupCache(cache, { now: T0 + 25 * HOUR, maxStaleAgeMs: MAX_STALE });
  assert.equal(cleaned, 1);
  assert.ok(!cache.has('old'));
  assert.ok(cache.has('recent'));
});

test('a failing search with a stale entry returns the stale data, marked stale', async () => {
  const stale = entry(T0, 60, [1, 2, 3]);
  const cache = new Map([['ds1', stale]]);
  const errors = [];
  const result = await getSearchResult({
    cache,
    key: 'ds1',
    refreshSeconds: 60,
    search: async () => { throw new Error('connect ECONNREFUSED splunk:8089'); },
    maxStaleAgeMs: MAX_STALE,
    clock: () => T0 + 10 * MIN,
    onSearchError: (e) => errors.push(e.message)
  });
  assert.equal(result.source, 'stale');
  assert.deepEqual(result.entry.data.columns, [[1, 2, 3]]);
  assert.equal(result.headers['X-Dashpub-Stale'], '1');
  assert.equal(result.headers['X-Dashpub-Stale-Age'], String(9 * 60));
  assert.equal(result.headers.Age, String(10 * 60));
  assert.deepEqual(errors, ['connect ECONNREFUSED splunk:8089']);
  assert.equal(cache.get('ds1'), stale);
});

test('a failing search with no usable stale entry still throws', async () => {
  const cache = new Map([['ds1', entry(T0, 60, [1])]]);
  await assert.rejects(getSearchResult({
    cache,
    key: 'ds1',
    refreshSeconds: 60,
    search: async () => { throw new Error('down'); },
    maxStaleAgeMs: MAX_STALE,
    clock: () => T0 + 25 * HOUR
  }), /down/);
});

test('a successful search replaces the stale entry with a fresh one', async () => {
  const cache = new Map([['ds1', entry(T0, 60, [1])]]);
  const now = T0 + 30 * MIN;
  const fresh = { fields: ['n'], columns: [[42]], meta: { totalCount: 1 } };
  const result = await getSearchResult({
    cache,
    key: 'ds1',
    refreshSeconds: 60,
    search: async () => fresh,
    maxStaleAgeMs: MAX_STALE,
    clock: () => now
  });
  assert.equal(result.source, 'splunk');
  assert.equal(result.headers, undefined);
  assert.equal(cache.get('ds1').data, fresh);
  assert.equal(cache.get('ds1').expiresAt, now + 60 * 1000);

  // And the next request inside the refresh window is a plain cache hit, not stale
  const again = await getSearchResult({
    cache, key: 'ds1', refreshSeconds: 60, maxStaleAgeMs: MAX_STALE,
    search: async () => { throw new Error('should not search'); },
    clock: () => now + 30 * 1000
  });
  assert.equal(again.source, 'cache');
  assert.equal(again.entry.data, fresh);
});
