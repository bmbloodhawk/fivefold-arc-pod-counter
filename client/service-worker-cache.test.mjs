import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('./sw.js', import.meta.url), 'utf8');
const origin = 'https://counter.test/';
const currentName = source.match(/const CACHE = '([^']+)'/)[1];
const shell = [...source.match(/const APP_SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(match => new URL(match[1], origin).href);
const url = path => new URL(path, origin).href;

test('the offline shell includes the shared production appearance renderer and validator', () => {
  for (const path of ['./renderer-bridge.js?v=11','./commander-art-regions.js','./commander-region-renderer.js','./studio-reward-rule.js','./appearance-practice.js','./appearance-practice.css','./commander-glass-art.js','./appearance-validation.js','./renderer-theme.css?v=1']) assert.ok(shell.includes(url(path)), `${path} is available offline`);
});

function worker({ offline = false, quota = false, stores = new Map(), artResponse } = {}) {
  const listeners = new Map();
  const requests = [];
  let unavailable = offline;
  let rejectWrites = quota;
  let denyStorage = false;
  let failedAsset = null;
  const key = request => typeof request === 'string' ? url(request) : request.url;
  const cache = entries => ({
    async keys() { return [...entries.keys()].map(value => new Request(value)); },
    async match(request) { return entries.get(key(request))?.clone(); },
    async put(request, response) {
      if (rejectWrites) throw new DOMException('Quota full', 'QuotaExceededError');
      entries.set(key(request), response.clone());
    },
    async delete(request) { return entries.delete(key(request)); },
    async addAll(paths) { for (const path of paths) await this.put(path, await network(path)); },
  });
  const caches = {
    async keys() { return [...stores.keys()]; },
    async open(name) { if (denyStorage) throw new DOMException('Storage blocked', 'SecurityError'); if (!stores.has(name)) stores.set(name, new Map()); return cache(stores.get(name)); },
    async delete(name) { return stores.delete(name); },
    async match(request) { for (const entries of stores.values()) { const hit = await cache(entries).match(request); if (hit) return hit; } },
  };
  async function network(request) {
    const target = key(request);
    requests.push(target);
    if (unavailable) throw new TypeError('Offline');
    const parsed = new URL(target);
    if (artResponse && parsed.hostname === 'cards.scryfall.io') return artResponse();
    if (parsed.pathname === failedAsset) return new Response('not found', { status: 404 });
    if (parsed.pathname.endsWith('/status.png')) return new Response('error', { status: 500 });
    if (parsed.pathname.endsWith('/private.png')) return new Response('private', { headers: { 'Cache-Control': 'private, max-age=20' } });
    if (parsed.pathname.endsWith('/no-store.png')) return new Response('secret', { headers: { 'Cache-Control': 'no-store' } });
    if (parsed.pathname.endsWith('/large.png')) return new Response(new Uint8Array(4 * 1024 * 1024 + 1));
    if (parsed.pathname.endsWith('/redirect.png')) {
      const response = new Response('foreign body');
      Object.defineProperty(response, 'redirected', { value: true });
      Object.defineProperty(response, 'clone', { value: () => response });
      return response;
    }
    return new Response(`body ${parsed.pathname}`);
  }
  vm.runInNewContext(source, {
    self: { location: new URL(origin), registration: { scope: origin }, addEventListener: (name, listener) => listeners.set(name, listener) },
    caches, fetch: network, URL, Request, Response, AbortController, setTimeout, clearTimeout, console,
  });
  async function dispatch(type, request) {
    const pending = [];
    let response;
    listeners.get(type)?.({ request, waitUntil: promise => pending.push(promise), respondWith: promise => { response = promise; } });
    const value = response ? await response : undefined;
    await Promise.all(pending);
    return value;
  }
  async function seed(name, entries) {
    const target = await caches.open(name);
    for (const [path, body] of Object.entries(entries)) await target.put(path, new Response(body));
  }
  return {
    stores, caches, requests, dispatch, seed,
    offline(value) { unavailable = value; }, quota(value) { rejectWrites = value; },
    storageDenied(value) { denyStorage = value; }, failAsset(path) { failedAsset = path; },
    get(path, options) { return dispatch('fetch', new Request(url(path), options)); },
  };
}

test('Built-in dial and tab symbols are all present in the offline shell', async () => {
  const css = await readFile(new URL('./dial-layout.css', import.meta.url), 'utf8');
  const paths = new Set([...css.matchAll(/url\(["']?(icons\/(?:neutral-(?:counter|tab)|tabs)-[a-z]+\.svg)["']?\)/g)].map(match => match[1]));
  const modes = ['life', 'commander', 'radiation', 'poison', 'energy', 'generic'];
  const expected = modes.flatMap(mode => [`icons/neutral-counter-${mode}.svg`, `icons/neutral-tab-${mode}.svg`]);
  expected.push(...['ink','circuit','glass'].map(set => `icons/tabs-${set}.svg`));
  assert.deepEqual(paths, new Set(expected));
  for (const path of paths) {
    assert.ok(shell.includes(url(path)), `missing offline symbol: ${path}`);
    assert.match(await readFile(new URL(path, import.meta.url), 'utf8'), /<svg\b/);
  }
});

test('waiting installs create no build caches, including repeated replacements', async () => {
  const w = worker();
  for (let n = 0; n < 10; n++) await w.dispatch('install');
  assert.deepEqual(await w.caches.keys(), []);
  assert.equal(w.requests.length, 0);
  assert.doesNotMatch(source, /skipWaiting\(|clients\.claim\(/);
});

test('activation pins the complete current local module graph and essential HTML assets', async () => {
  const seen = new Set();
  async function imports(specifier) {
    if (seen.has(specifier)) return;
    seen.add(specifier);
    assert.ok(shell.includes(url(specifier)), `missing offline module: ${specifier}`);
    const file = new URL(specifier, new URL('./', import.meta.url));
    file.search = '';
    const js = await readFile(file, 'utf8');
    for (const match of js.matchAll(/(?:from\s*|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g)) {
      if (match[1].startsWith('.')) await imports(new URL(match[1], url(specifier)).href.slice(origin.length));
    }
  }
  const index = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  for (const match of index.matchAll(/<(?:script|link|img)\b[^>]*(?:src|href)="([^"#]+)"/g)) {
    if (/^(?:https?:|data:)/.test(match[1])) continue;
    assert.ok(shell.includes(url(match[1])), `missing initial HTML asset: ${match[1]}`);
    if (/\.m?js(?:\?|$)/.test(match[1]) && !match[1].startsWith('vendor/')) await imports(match[1]);
  }
  const manifestPath = index.match(/<link rel="manifest" href="([^"]+)">/)?.[1];
  assert.ok(manifestPath, 'missing web app manifest');
  const manifestUrl = new URL(manifestPath, import.meta.url);
  const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
  for (const icon of manifest.icons) {
    assert.ok(shell.includes(new URL(icon.src, url(manifestPath)).href), `missing offline install icon: ${icon.src}`);
    if (icon.type !== 'image/png') continue;
    const bytes = await readFile(new URL(icon.src, manifestUrl));
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', icon.src);
    assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes, icon.src);
  }
  const authFamily = [...seen].filter(path => new URL(path, origin).pathname.endsWith('/account-auth.js'));
  assert.deepEqual(authFamily.map(path => url(path)), [url('account-auth.js?v=8')], 'one exact auth module URL owns the paired reader');
  assert.ok([...seen].some(path => url(path) === url('account-deletion-recovery.js?v=2')));
  const realtimeUrls = paths => [...paths].map(path => url(path)).filter(path => new URL(path).pathname.endsWith('/realtime.js'));
  assert.deepEqual(realtimeUrls(seen), [url('realtime.js?v=99')]);
  assert.deepEqual(realtimeUrls(shell), [url('realtime.js?v=99')]);
  for (const name of ['app.js', 'competition-ui.js', 'community-inbox-request.mjs', 'community-updates-flow.mjs',
    'pod-group-request.mjs', 'pod-group-view.mjs', 'pod-friendly-challenges-view.mjs']) {
    const versions = [...seen].map(path => url(path)).filter(path => new URL(path).pathname.endsWith('/' + name));
    assert.equal(new Set(versions).size, 1, `${name} has one exact module URL across current entry paths: ${versions.join(', ')}`);
  }
  const w = worker();
  await w.seed('unrelated-data', { '/other': 'keep' });
  await w.seed('fivefold-arc-v100', { '/obsolete': 'old' });
  await w.dispatch('activate');
  assert.ok(w.stores.has('unrelated-data'));
  assert.ok(!w.stores.has('fivefold-arc-v100'));
  for (const pin of shell) assert.ok(await (await w.caches.open(currentName)).match(pin), pin);
});

test('offline activation retains the complete older active graph instead of newer incomplete waiting precaches', async () => {
  const w = worker();
  const old = { '/index.html': '<script type="module" src="app.js?v=old"></script>', '/app.js?v=old': "import './connection-state.js?v=old';", '/connection-state.js?v=old': 'export const connected = true;' };
  await w.seed('fivefold-arc-v100', old);
  await w.seed('fivefold-arc-v101', { '/index.html': old['/index.html'], '/app.js?v=old': old['/app.js?v=old'] });
  await w.seed('unrelated-data', { '/other': 'keep' });
  w.offline(true);
  await w.dispatch('activate');
  assert.deepEqual((await w.caches.keys()).sort(), ['fivefold-arc-v100', 'unrelated-data']);
  assert.equal(await (await w.get('/index.html')).text(), old['/index.html']);
  assert.equal(await (await w.get('/app.js?v=old')).text(), old['/app.js?v=old']);
  assert.equal(await (await w.get('/connection-state.js?v=old')).text(), old['/connection-state.js?v=old']);
});

test('missing decorative art does not disqualify a complete older boot graph', async () => {
  const w = worker();
  await w.seed('fivefold-arc-v100', { '/index.html': '<link rel="icon" href="icons/missing.svg"><link rel="manifest" href="manifest.webmanifest"><img src="assets/optional.png"><script type="module" src="app.js?v=old"></script>', '/app.js?v=old': 'window.oldApp = true;' });
  w.offline(true);
  await w.dispatch('activate');
  assert.deepEqual(await w.caches.keys(), ['fivefold-arc-v100']);
  assert.match(await (await w.get('/index.html')).text(), /app\.js\?v=old/);
});

test('runtime writes keep at most eight extra static entries under concurrent requests, preserving pinned HTML', async () => {
  const w = worker();
  await w.dispatch('activate');
  const target = await w.caches.open(currentName);
  const original = await (await target.match('/index.html')).text();
  await Promise.all(Array.from({ length: 20 }, (_, n) => w.get(`/assets/runtime-${n}.png`)));
  const extra = (await target.keys()).filter(request => request.url.includes('/assets/runtime-'));
  assert.equal(extra.length, 8);
  await w.get('/index.html');
  assert.equal(await (await target.match('/index.html')).text(), original);
});

test('runtime ignores query variants, API, non-public/error responses, no-store requests and oversized bodies', async () => {
  const w = worker();
  await w.dispatch('activate');
  for (const path of ['/assets/a.png?v=1', '/api/room', '/api', '/health', '/random.html', '/assets/status.png', '/assets/private.png', '/assets/no-store.png', '/assets/large.png', '/assets/redirect.png', '/appearance-collection.enc']) await w.get(path);
  await w.get('/assets/request-secret.png', { cache: 'no-store' });
  await w.get('/assets/header-secret.png', { headers: { 'Cache-Control': 'no-store' } });
  await w.get('/assets/account.png', { headers: { Authorization: 'test-only' } });
  const target = await w.caches.open(currentName);
  for (const request of await target.keys()) assert.ok(shell.includes(request.url) || request.url.includes('__offline-shell-complete__'), `unexpected cache entry: ${request.url}`);
});

test('offline invite navigation uses common HTML while preserving exact module versions', async () => {
  const w = worker();
  await w.dispatch('activate');
  w.offline(true);
  const request = new Request(url('/?join=INVITE'));
  Object.defineProperty(request, 'mode', { value: 'navigate' });
  const response = await w.dispatch('fetch', request);
  assert.equal(await response.text(), 'body /index.html');
  const missing = await w.get('/app.js?v=unavailable');
  assert.equal(missing.type, 'error');
  assert.equal(request.url, url('/?join=INVITE'));
});

test('failed precaching discards partial new HTML and keeps the earlier complete graph', async () => {
  const w = worker();
  await w.seed('fivefold-arc-v100', {
    '/index.html': '<script type="module" src="app.js?v=old"></script>',
    '/app.js?v=old': 'window.oldApp = true;',
    '/assets/old.png?variant=100': 'remove legacy excess',
  });
  w.quota(true);
  await w.dispatch('activate');
  assert.ok(!w.stores.has(currentName));
  assert.ok(w.stores.has('fivefold-arc-v100'));
  const previous = await w.caches.open('fivefold-arc-v100');
  assert.equal(await previous.match('/assets/old.png?variant=100'), undefined);
  w.offline(true);
  const index = await w.get('/index.html');
  assert.match(await index.text(), /app\.js\?v=old/);
});

test('quota and cache errors do not break successful network responses or later caching', async () => {
  const w = worker();
  await w.dispatch('activate');
  w.quota(true);
  const response = await w.get('/assets/quota.png');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'body /assets/quota.png');
  w.quota(false);
  await w.get('/assets/recovered.png');
  assert.ok(await (await w.caches.open(currentName)).match('/assets/recovered.png'));
  w.storageDenied(true);
  assert.equal((await w.get('/assets/storage-denied.png')).status, 200);
});

test('one missing pinned asset retains the complete older graph and discards partial replacement', async () => {
  const w = worker();
  await w.seed('fivefold-arc-v100', { '/index.html': '<script type="module" src="app.js?v=old"></script>', '/app.js?v=old': 'window.oldApp = true;' });
  w.failAsset('/connection-state.js');
  await w.dispatch('activate');
  assert.deepEqual(await w.caches.keys(), ['fivefold-arc-v100']);
  w.offline(true);
  assert.match(await (await w.get('/index.html')).text(), /app\.js\?v=old/);
});

test('a restarted worker rediscovers its complete shell without network or a new cache', async () => {
  const first = worker();
  await first.dispatch('activate');
  const restarted = worker({ offline: true, stores: first.stores });
  assert.equal((await restarted.get('/index.html')).status, 200);
  assert.equal((await restarted.get('/connection-state.js?v=1')).status, 200);
  assert.deepEqual(await restarted.caches.keys(), [currentName]);
});

test('every delivered push displays a silent generic notification even in an open tab', async () => {
  const handlers = new Map(), shown = [];
  const self = { location: new URL(origin), addEventListener: (type, fn) => handlers.set(type, fn),
    clients: { matchAll: async () => [{ visibilityState: 'visible' }] },
    registration: { scope: origin, showNotification: async (...args) => shown.push(JSON.parse(JSON.stringify(args))) } };
  vm.runInNewContext(source, { self, URL });
  let pending;
  handlers.get('push')({ data: { text: () => 'private' }, waitUntil: p => { pending = p; } });
  await pending;
  assert.deepEqual(shown, [['Fivefold Arc', { body: 'You have an update.', silent: true, tag: 'community-updates' }]]);
});

const artURL = 'https://cards.scryfall.io/art_crop/front/1/c/1cb06c70-7ff2-4c88-9931-1bfe8a3226d9.jpg?';
const artResponse = () => new Response('art', { headers: { 'Content-Type': 'image/jpeg' } });
function artRequest(app, address, options = {}) {
  const request = new Request(address, { mode: 'cors', ...options });
  Object.defineProperty(request, 'destination', { value: 'image' });
  return app.dispatch('fetch', request);
}

test('offline gallery includes the index and reuses versioned art after a worker restart', async () => {
  assert.ok(shell.includes(url('./commander-art.json?v=1')));
  const app = worker({ artResponse });
  await artRequest(app, artURL + 1);
  const next = worker({ stores: app.stores, offline: true });
  assert.equal(await (await artRequest(next, artURL + 1)).text(), 'art');
  assert.equal(next.requests.length, 0);
  await assert.rejects(artRequest(next, artURL + 2), /Offline/);
});

test('concurrent commander art writes keep only 80 images without evicting the shell', async () => {
  const app = worker({ artResponse });
  await app.dispatch('activate');
  await Promise.all(Array.from({ length: 84 }, (_, n) => artRequest(app, artURL + n)));
  assert.ok(await app.caches.match(url('./index.html')));
  assert.equal(await app.caches.match(artURL + 3), undefined);
  assert.ok(await app.caches.match(artURL + 4));
  assert.ok(await app.caches.match(artURL + 83));
});

test('art cache skips credentials, non-image requests, other origins, failures and oversized files', async () => {
  const address = artURL + 1;
  const app = worker({ artResponse });
  for (const options of [{ credentials: 'include' }, { cache: 'no-store' }, { headers: { Authorization: 'test' } }, { mode: 'no-cors' }]) {
    assert.equal(await artRequest(app, address, options), undefined);
  }
  assert.equal(await app.get(address), undefined);
  assert.equal(await artRequest(app, address.replace('cards.scryfall.io', 'example.org')), undefined);
  assert.equal(app.requests.length, 0);
  for (const response of [
    new Response('error', { status: 404 }),
    new Response('not art', { headers: { 'Content-Type': 'text/html' } }),
    new Response('private', { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private' } }),
    new Response(new Uint8Array(256 * 1024 + 1), { headers: { 'Content-Type': 'image/jpeg' } }),
  ]) {
    const bad = worker({ artResponse: () => response });
    await artRequest(bad, address);
    assert.equal(await bad.caches.match(address), undefined);
  }
  app.storageDenied(true);
  assert.equal(await (await artRequest(app, address)).text(), 'art');
  app.storageDenied(false);
  app.quota(true);
  assert.equal(await (await artRequest(app, address)).text(), 'art');
  assert.equal(await app.caches.match(address), undefined);
});
