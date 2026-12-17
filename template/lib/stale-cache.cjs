'use strict';

/*
 * In-memory cache for search results, with stale-if-error.
 *
 * An entry is FRESH until its refresh time (expiresAt). After that it is STALE:
 * the next request runs the search again, and only if that search fails is the
 * stale copy served. A stale entry is kept for staleMaxMs past its expiry, so a
 * Splunk (or Traefik) outage longer than a panel's refresh still has something
 * to show. Entries past the stale window are dropped by sweep() and by get().
 *
 * Memory is bounded by maxEntries: the least recently used entry goes first.
 * A Map keeps insertion order, and get()/set() re-insert, so the first key is
 * always the least recently used one.
 *
 * markFailed() records a failed refresh. For errorBackoffMs after that, callers
 * can serve the stale copy at once instead of waiting for Splunk to fail again
 * on every request (each failed search costs the full retry backoff).
 */
class StaleCache {
  constructor({ maxEntries = 1000, staleMaxMs = 24 * 60 * 60 * 1000, now = Date.now } = {}) {
    this.maxEntries = Math.max(1, maxEntries);
    this.staleMaxMs = Math.max(0, staleMaxMs);
    this.now = now;
    this.map = new Map();
  }

  get size() {
    return this.map.size;
  }

  // The entry for key, fresh or stale, or undefined once it is past the stale window.
  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.isPastStaleMax(entry)) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry;
  }

  set(key, data, ttlMs) {
    const t = this.now();
    this.map.delete(key);
    this.map.set(key, { data, createdAt: t, expiresAt: t + ttlMs, failedAt: null });
    while (this.map.size > this.maxEntries) {
      this.map.delete(this.map.keys().next().value);
    }
  }

  isFresh(entry) {
    return this.now() < entry.expiresAt;
  }

  isPastStaleMax(entry) {
    return this.now() > entry.expiresAt + this.staleMaxMs;
  }

  markFailed(key) {
    const entry = this.map.get(key);
    if (entry) entry.failedAt = this.now();
  }

  // True while a refresh of this entry failed less than backoffMs ago.
  inErrorBackoff(entry, backoffMs) {
    return entry.failedAt != null && this.now() - entry.failedAt < backoffMs;
  }

  // Drop every entry past the stale window. Returns how many went.
  sweep() {
    let removed = 0;
    for (const [key, entry] of this.map) {
      if (this.isPastStaleMax(entry)) {
        this.map.delete(key);
        removed++;
      }
    }
    return removed;
  }
}

module.exports = { StaleCache };
