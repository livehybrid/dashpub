// Search result cache with stale-if-error.
//
// An entry is fresh until expiresAt (its refresh time). After that it is stale: a new
// search is run, and if that search fails the stale entry is served instead of an error,
// for up to maxStaleAgeMs past expiresAt. cleanupCache() only removes entries beyond that,
// so a Splunk restart longer than a dashboard's refresh still has something to fall back to.
//
// Kept free of dependencies so it can be unit tested without the rest of server.js.

const DEFAULT_MAX_STALE_AGE_SECONDS = 24 * 60 * 60;

// DASHPUB_CACHE_MAX_STALE_AGE is in seconds (default 24 h). 0 disables stale-if-error.
function maxStaleAgeMsFromEnv(env = process.env) {
  const seconds = parseInt(env.DASHPUB_CACHE_MAX_STALE_AGE, 10);
  return (Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_MAX_STALE_AGE_SECONDS) * 1000;
}

function isFresh(entry, now) {
  return Boolean(entry) && now < entry.expiresAt;
}

function isServableStale(entry, now, maxStaleAgeMs) {
  return Boolean(entry) && now - entry.expiresAt <= maxStaleAgeMs;
}

// Removes only entries more than maxStaleAgeMs past their refresh time.
function cleanupCache(cache, { now = Date.now(), maxStaleAgeMs }) {
  let cleaned = 0;
  for (const [key, entry] of cache.entries()) {
    if (!isServableStale(entry, now, maxStaleAgeMs)) {
      cache.delete(key);
      cleaned++;
    }
  }
  return cleaned;
}

function staleHeaders(entry, now) {
  return {
    'X-Dashpub-Stale': '1',
    'X-Dashpub-Stale-Age': String(Math.max(0, Math.floor((now - entry.expiresAt) / 1000))),
    Age: String(Math.max(0, Math.floor((now - entry.createdAt) / 1000))),
    // Do not let a CDN keep serving the stale copy once Splunk is back.
    'cache-control': 'no-store'
  };
}

// Returns { source: 'cache' | 'splunk' | 'stale', entry, headers?, error? }.
// Throws the search error only when there is no servable stale entry.
async function getSearchResult({ cache, key, refreshSeconds, search, maxStaleAgeMs, clock = Date.now, onSearchError }) {
  const cached = cache.get(key);
  if (isFresh(cached, clock())) {
    return { source: 'cache', entry: cached };
  }

  try {
    const data = await search();
    const createdAt = clock();
    const entry = { data, createdAt, expiresAt: createdAt + refreshSeconds * 1000 };
    cache.set(key, entry);
    return { source: 'splunk', entry };
  } catch (error) {
    if (onSearchError) onSearchError(error);
    const now = clock();
    if (isServableStale(cached, now, maxStaleAgeMs)) {
      return { source: 'stale', entry: cached, headers: staleHeaders(cached, now), error };
    }
    throw error;
  }
}

module.exports = {
  DEFAULT_MAX_STALE_AGE_SECONDS,
  maxStaleAgeMsFromEnv,
  isFresh,
  isServableStale,
  cleanupCache,
  staleHeaders,
  getSearchResult
};
