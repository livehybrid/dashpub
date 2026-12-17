// stale-if-error for /api/data/:dsid (server.js + lib/stale-cache.cjs).
//
// Runs the real server.js against a fake splunkd, lets a result expire, takes
// Splunk away and checks what a browser would get. Everything is observed from
// outside: HTTP status, headers and body from the server, and the number of
// search dispatches the fake splunkd received.
//
// node --test tests/cache/       (or: npm run test:cache)
// Named .unit.mjs, not .test.mjs: Playwright collects *.test.* under tests/.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const templateDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- a fake splunkd ----------
function fakeSplunk() {
  const state = { up: true, dispatches: 0, generation: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (code, obj) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (req.url.startsWith('/services/authentication/current-context')) {
        return send(200, { entry: [{ content: { username: 'tester' } }] });
      }
      if (req.method === 'POST' && /\/search\/jobs$/.test(req.url)) {
        state.dispatches++;
        if (!state.up) return send(503, { messages: [{ type: 'ERROR', text: 'Splunk is restarting' }] });
        state.generation++;
        return send(201, { sid: `sid-${state.generation}` });
      }
      if (!state.up) return send(503, {});
      const results = req.url.match(/\/search\/v2\/jobs\/sid-(\d+)\/results/);
      if (results) {
        return send(200, { fields: ['value'], columns: [[`generation-${results[1]}`]] });
      }
      if (/\/search\/v2\/jobs\/sid-\d+/.test(req.url)) {
        return send(200, { entry: [{ content: { isDone: true, isFailed: false } }] });
      }
      send(404, {});
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ state, url: `http://127.0.0.1:${server.address().port}`, server }));
  });
}

// ---------- the real server.js, in a throwaway app folder ----------
async function freePort() {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function startDashpub(splunkUrl, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashpub-stale-'));
  fs.copyFileSync(path.join(templateDir, 'server.js'), path.join(dir, 'server.js'));
  fs.cpSync(path.join(templateDir, 'lib'), path.join(dir, 'lib'), { recursive: true });
  fs.symlinkSync(path.join(templateDir, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<html><head><title>t</title></head><body></body></html>');
  fs.mkdirSync(path.join(dir, 'src/pages/api/data'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'src/pages/api/data/_datasources.json'),
    JSON.stringify({
      ds_test: { id: 'ds_test', app: 'search', search: { query: '| makeresults', refresh: 1, queryParameters: { earliest: '-1m', latest: 'now' } } },
    })
  );
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      SPLUNKD_URL: splunkUrl,
      SPLUNKD_USER: 'tester',
      SPLUNKD_TOKEN: 'fake-token-for-tests',
      SEARCH_JOB_DELAY_MS: '10',
      LOG_DIR: path.join(dir, 'logs'),
      DASHPUB_CACHE_CLEANUP_SECONDS: '0.2',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${base}/api/data/nope`);
      break;
    } catch {
      if (child.exitCode !== null) throw new Error(`server.js exited:\n${output}`);
      await sleep(100);
    }
  }
  const stop = async () => {
    child.kill('SIGKILL');
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { base, stop, output: () => output };
}

async function getData(base) {
  const res = await fetch(`${base}/api/data/ds_test`);
  const body = await res.json();
  return {
    status: res.status,
    stale: res.headers.get('x-dashpub-stale'),
    value: body.columns ? body.columns[0][0] : undefined,
    body,
  };
}

// ---------- the tests ----------
test('Splunk down after the result expired: the last result is served, flagged stale', { timeout: 60000 }, async (t) => {
  const splunk = await fakeSplunk();
  const dashpub = await startDashpub(splunk.url, { DASHPUB_STALE_MAX_SECONDS: '3600', DASHPUB_STALE_RETRY_SECONDS: '2' });
  t.after(async () => {
    await dashpub.stop();
    splunk.server.close();
  });

  const fresh = await getData(dashpub.base);
  assert.equal(fresh.status, 200);
  assert.equal(fresh.value, 'generation-1');
  assert.equal(fresh.stale, null, 'a fresh result must not be flagged stale');

  // Splunk goes away. Wait past the 1 s refresh and several 0.2 s cache sweeps.
  splunk.state.up = false;
  await sleep(1600);

  const before = splunk.state.dispatches;
  const stale = await getData(dashpub.base);
  assert.ok(splunk.state.dispatches > before, 'the expired result must be refreshed from Splunk first');
  assert.equal(stale.status, 200, `expected the stale result, got ${stale.status}: ${JSON.stringify(stale.body)}`);
  assert.equal(stale.value, 'generation-1');
  assert.equal(stale.stale, '1');
  assert.equal(stale.body.meta.stale, true);

  // Inside DASHPUB_STALE_RETRY_SECONDS the stale copy comes back at once, without asking Splunk.
  const during = splunk.state.dispatches;
  const again = await getData(dashpub.base);
  assert.equal(again.status, 200);
  assert.equal(again.stale, '1');
  assert.equal(again.value, 'generation-1');
  assert.equal(splunk.state.dispatches, during, 'no search while the last refresh failed moments ago');

  // Splunk is back and the retry window has passed: a fresh result, no stale flag.
  splunk.state.up = true;
  await sleep(2200);
  const recovered = await getData(dashpub.base);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.stale, null);
  assert.notEqual(recovered.value, 'generation-1');
});

test('past DASHPUB_STALE_MAX_SECONDS the result is gone: Splunk down gives an error', { timeout: 60000 }, async (t) => {
  const splunk = await fakeSplunk();
  const dashpub = await startDashpub(splunk.url, { DASHPUB_STALE_MAX_SECONDS: '1', DASHPUB_STALE_RETRY_SECONDS: '2' });
  t.after(async () => {
    await dashpub.stop();
    splunk.server.close();
  });

  assert.equal((await getData(dashpub.base)).status, 200);
  splunk.state.up = false;
  await sleep(2600); // 1 s refresh + 1 s stale window + sweeps

  const res = await getData(dashpub.base);
  assert.equal(res.status, 500);
  assert.equal(res.stale, null);
});

// ---------- lib/stale-cache.cjs on a fake clock ----------
const { StaleCache } = require('../../lib/stale-cache.cjs');

test('StaleCache: keeps expired entries for the stale window, then drops them', () => {
  let now = 0;
  const c = new StaleCache({ maxEntries: 10, staleMaxMs: 1000, now: () => now });
  const ref = { rows: 1 };
  c.set('k', ref, 100);
  now = 500;
  assert.equal(c.sweep(), 0);
  const e = c.get('k');
  assert.equal(e.data, ref);
  assert.equal(c.isFresh(e), false);
  now = 1101;
  assert.equal(c.sweep(), 1);
  assert.equal(c.get('k'), undefined);
});

test('StaleCache: bounded, least recently used goes first', () => {
  let now = 0;
  const c = new StaleCache({ maxEntries: 2, staleMaxMs: 1000, now: () => now });
  const a = {}, b = {}, d = {};
  c.set('a', a, 100);
  c.set('b', b, 100);
  c.get('a'); // a is now more recent than b
  c.set('d', d, 100);
  assert.equal(c.size, 2);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a').data, a);
  assert.equal(c.get('d').data, d);
});
