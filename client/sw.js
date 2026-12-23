const CACHE = 'fivefold-arc-v679';
const APP_SHELL = ['./mana-symbols.js?v=1', './mana-symbols.css?v=1', './icons/mana-W.svg', './icons/mana-U.svg', './icons/mana-B.svg', './icons/mana-R.svg', './icons/mana-G.svg', './icons/mana-C.svg', './commander-art.json?v=1', './deck-rating-values.mjs?v=1', './deck-punctuation.mjs?v=1', './community-screen-loader.mjs?v=1', './community-snapshot.mjs?v=1', './deck-match-index.mjs?v=1', './deck-match-rules.mjs?v=1', './deck-selection.mjs?v=16', './deck-review-receipts.mjs?v=1', './deck-game-notes.mjs?v=1', './pod-planned-decks.mjs?v=19', './deck-table-view.mjs?v=15', './deck-fit.mjs?v=12', './deck-land-draws.mjs?v=1', './deck-reference-pairs.mjs?v=1', './deck-match.mjs?v=15', './nearby-matching.mjs?v=7', './index.html', './privacy.html', './terms.html', './styles.css?v=265', './app.js?v=597', './game-alert-pause.mjs?v=3', './public-come-play-request.mjs?v=13', './come-play-venue-favorites.mjs?v=1', './come-play-browse-view.mjs?v=9', './public-card-request.mjs?v=3', './public-card-request.mjs?v=4', './public-card-request.mjs?v=6', './public-card-request.mjs?v=10', './playing-now-request.mjs?v=5', './playing-now-view.mjs?v=9', './public-come-play-view.mjs?v=12', './public-introduction-request.mjs?v=6', './public-introduction-view.mjs?v=21', './public-introduction-report-request.mjs?v=4', './public-introduction-report-request.mjs?v=21', './public-introduction-report-view.mjs?v=4', './public-report-review-view.mjs?v=10', './public-introduction-report-view.mjs?v=20', './nearby-request.mjs?v=6', './nearby-request.mjs?v=27', './nearby-view.mjs?v=14', './nearby-view.mjs?v=15', './nearby-view.mjs?v=16', './nearby-view.mjs?v=73', './community-personal-moderation.mjs?v=4', './community-private-deck-values.mjs?v=2', './community-deck-csv.mjs?v=2', './community-deck-text-export.mjs?v=2', './community-private-deck-lists.mjs?v=23', './community-weekly-schedule.mjs?v=4', './meetup-clock.mjs?v=1', './weekly-zone-preview.mjs?v=1', './community-availability.mjs?v=11', './community-personal-messages.mjs?v=11', './community-personal-mentions.mjs?v=3', './community-personal-discussion.mjs?v=7', './community-contributions.mjs?v=1', './community-my-responses.mjs?v=1', './community-request-activity.mjs?v=3', './community-social-request.mjs?v=26', './community-social-view.mjs?v=11', './nearby-publication-view.mjs?v=21', './nearby-areas.mjs?v=3', './nearby-preferences.mjs?v=2', './private-challenge-request.mjs?v=2', './private-challenge-view.mjs?v=3', './account-export-contract.mjs?v=4', './account-export-contract.mjs?v=7', './account-export-contract.mjs?v=9', './community-inbox-request.mjs?v=13', './community-inbox-request.mjs?v=14', './community-inbox-request.mjs?v=18', './community-inbox-request.mjs?v=21', './community-inbox-request.mjs?v=36', './community-inbox-view.mjs?v=5', './community-inbox-view.mjs?v=17', './community-updates-flow.mjs?v=12', './community-updates-flow.mjs?v=13', './community-updates-flow.mjs?v=19', './community-updates-flow.mjs?v=23', './community-updates-flow.mjs?v=27', './community-updates-flow.mjs?v=28', './community-updates-flow.mjs?v=29', './community-updates-flow.mjs?v=30', './community-updates-flow.mjs?v=61', './exploration-commission.js?v=1', './seat-order.js?v=1', './intermission-panel.js?v=1', './deck-library-view.js?v=4', './dial-layout.css?v=19', './dial-layout.js?v=10', './appearance-preflight.js', './appearance-fonts.js', './appearance-fonts.css', './assets/fonts/cinzel-latin-variable.woff2', './assets/fonts/roboto-condensed-latin-variable.woff2', './assets/fonts/literata-latin-variable.woff2', './assets/fonts/cinzel-OFL.txt', './assets/fonts/cinzel-FONTLOG.txt', './assets/fonts/literata-OFL.txt', './assets/fonts/roboto-condensed-OFL.txt', './assets/fonts/SOURCES.md', './appearance-scene-design.js', './appearance-contrast.js', './appearance-design-schema.js', './appearance-design-artwork.js', './appearance-surface-art.js', './appearance-surface-art.css', './appearance-surface-design.js', './appearance-surface-design.css?v=1', './appearance-table-design.js?v=4', './appearance-table-design.css?v=9', './counter-design.js', './counter-design.js?v=5', './counter-design.css?v=6', './appearance-readability.js?v=4', './commander-glass.js', './commander-art-regions.js', './commander-region-renderer.js', './studio-reward-rule.js', './appearance-practice.js', './appearance-practice.css', './commander-glass-art.js', './renderer-bridge.js?v=11', './appearance-validation.js', './appearance-validation.js?v=5', './renderer-theme.css?v=1', './dial-side-zones.js?v=2', './dial-touch-guard.js?v=1', './appearance-catch-up.js?v=2', './competition.css?v=32', './competition-ui.js?v=98', './store-reference-request.mjs?v=6', './pod-group-request.mjs?v=18', './pod-group-request.mjs?v=19', './pod-group-request.mjs?v=20', './pod-group-request.mjs?v=21', './pod-group-request.mjs?v=24', './pod-group-request.mjs?v=26', './pod-group-request.mjs?v=37', './pod-game-story.mjs?v=4', './pod-game-story.mjs?v=5', './deck-field-note-values.mjs?v=1', './pod-deck-note-composer.mjs?v=1', './pod-deck-note-composer.mjs?v=2', './personal-moment-values.mjs?v=1', './pod-moment-composer.mjs?v=2', './pod-moment-composer.mjs?v=3', './pod-group-view.mjs?v=21', './pod-group-view.mjs?v=22', './pod-group-view.mjs?v=23', './pod-group-view.mjs?v=24', './pod-group-view.mjs?v=32', './pod-group-view.mjs?v=35', './pod-group-view.mjs?v=37', './pod-group-view.mjs?v=38', './pod-group-view.mjs?v=39', './pod-group-view.mjs?v=40', './pod-group-view.mjs?v=66', './pod-friendly-challenges-view.mjs?v=1', './pod-friendly-challenges-view.mjs?v=2', './pod-friendly-challenges-view.mjs?v=3', './pod-friendly-challenges-view.mjs?v=8', './meetup-invitation-settings.mjs?v=2', './pod-attendance-values.mjs?v=2', './pod-attendance-values.mjs?v=3', './external-attendance-request.mjs?v=5', './external-attendance-view.mjs?v=4', './pod-replies-view.mjs?v=6', './pod-report-values.mjs?v=3', './pod-feed-view.mjs?v=7', './pod-history-loading.mjs?v=4', './tournament-table-flow.mjs?v=1', './tournament-refresh.mjs?v=2', './tournament-spectator.mjs?v=2', './pod-invite-qr.mjs?v=1', './competition-model.mjs?v=3', './collection-visual.css?v=6', './collection-visual.js?v=4', './join-qr-scanner.js?v=5', './game-wake-lock.js?v=1', './account-auth.js?v=8', './account-deletion-recovery.js?v=2', './create-account.js?v=2', './vendor/jsqr.js?v=1', './commander-source-flow.js?v=1', './card-interaction-advice.js?v=1', './realtime.js?v=99', './next-game-starter.js?v=1', './elimination-undo.js?v=1', './local-elimination-undo.js?v=1', './table-device-id.js?v=1', './life-adjustment-batcher.js?v=75', './connection-state.js?v=1', './dice-roll-3d.js?v=114', './vendor/three/three.module.js', './vendor/three/three.core.js', './vendor/rapier/rapier.mjs', './staging-appearance-review.js?v=3', './manifest.webmanifest?v=2', './icons/arc-mark.svg', './icons/centered40-180.png', './icons/centered40-192.png', './icons/centered40-512.png', './icons/centered40-maskable-512.png', './icons/neutral-counter-life.svg', './icons/neutral-counter-commander.svg', './icons/neutral-counter-radiation.svg', './icons/neutral-counter-poison.svg', './icons/neutral-counter-energy.svg', './icons/neutral-counter-generic.svg', './icons/neutral-tab-life.svg', './icons/neutral-tab-commander.svg', './icons/neutral-tab-radiation.svg', './icons/neutral-tab-poison.svg', './icons/neutral-tab-energy.svg', './icons/neutral-tab-generic.svg', './icons/tabs-ink.svg', './icons/tabs-circuit.svg', './icons/tabs-glass.svg', './assets/victory-seal-v1.png', './assets/elimination-skull-v1.png', './assets/elimination-skull-poison-v1.png', './assets/elimination-skull-commander-v1.png', './appearance-table-design.js', './appearance-readability.js', './appearance-design-artwork.js?v=2', './commander-glass.js?v=2', './commander-glass-art.js?v=2'];

const SCOPE = self.registration.scope;
const SHELL_URLS = new Set(APP_SHELL.map(path => new URL(path, SCOPE).href));
const COMPLETE = new URL('./__offline-shell-complete__', SCOPE).href;
const MAX_RUNTIME_ENTRIES = 8;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const OWNED_CACHE = /^fivefold-arc-v\d+$/;
let selectedCache;
let writes = Promise.resolve();

// Waiting (including replaced waiting) workers allocate no caches. Let the browser
// activate normally after existing games close; never take over an active client.
self.addEventListener('activate', event => event.waitUntil(activate()));

function publicResponse(response) {
  return response.status === 200 && !response.redirected && (!response.url || new URL(response.url).origin === self.location.origin)
    && !/\b(?:no-store|private)\b/i.test(response.headers.get('Cache-Control') || '');
}

async function boundedResponse(response) {
  return publicResponse(response) && withinLimit(response, MAX_ENTRY_BYTES);
}

async function withinLimit(response, limit) {
  if (Number(response.headers.get('Content-Length')) > limit) return false;
  const reader = response.clone().body?.getReader();
  if (!reader) return true;
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      size += value.byteLength;
      if (size > limit) { reader.cancel().catch(() => {}); return false; }
    }
  } finally { reader.releaseLock(); }
}

function runtimeAsset(url) {
  return !url.search && /\/(?:assets|icons)\/[^?]+\.(?:png|jpe?g|webp|svg|avif|gif|woff2?)$/i.test(url.pathname);
}

// Old waiting precaches omitted imported modules. Validate the cached HTML/import
// graph before choosing the one previous cache retained for offline activation.
async function legacyShell(cache) {
  const indexURL = new URL('./index.html', SCOPE).href;
  const index = await cache.match(indexURL);
  if (!index || !publicResponse(index)) return null;
  const keep = new Set([indexURL]);
  const html = await index.text();
  const modules = [];
  for (const match of html.matchAll(/<(script|link|img)\b[^>]*(?:src|href)=["']([^"'#]+)["']/g)) {
    const url = new URL(match[2], indexURL);
    if (url.origin !== self.location.origin) continue;
    const response = await cache.match(url.href);
    if (!response || !publicResponse(response)) {
      const required = match[1] === 'script' || (match[1] === 'link' && /\brel=["']stylesheet["']/i.test(match[0]));
      if (required) return null;
      continue;
    }
    keep.add(url.href);
    if (/\.m?js$/.test(url.pathname)) modules.push(url.href);
  }
  if (!modules.length) return null;
  for (let i = 0; i < modules.length; i++) {
    const moduleURL = modules[i];
    const response = await cache.match(moduleURL);
    if (!response || !publicResponse(response)) return null;
    const source = await response.text();
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*(?!\()\s*)['"]([^'"]+)['"]/g)) {
      if (!match[1].startsWith('.')) continue;
      const imported = new URL(match[1], moduleURL).href;
      if (keep.has(imported)) continue;
      keep.add(imported);
      modules.push(imported);
    }
  }
  for (const path of ['./privacy.html', './terms.html', './manifest.webmanifest', './assets/elimination-skull-v1.png', './assets/elimination-skull-poison-v1.png', './assets/elimination-skull-commander-v1.png']) {
    const url = new URL(path, SCOPE).href;
    if (await cache.match(url)) keep.add(url);
  }
  return keep;
}

async function previousShell(names) {
  for (const name of names.filter(name => name !== CACHE).sort((a, b) => Number(b.match(/\d+$/)[0]) - Number(a.match(/\d+$/)[0]))) {
    const cache = await caches.open(name);
    if (await cache.match(COMPLETE)) return { name, keep: null };
    const keep = await legacyShell(cache);
    if (keep) return { name, keep };
  }
  return null;
}

async function activate() {
  try {
    const names = (await caches.keys()).filter(name => OWNED_CACHE.test(name));
    const previous = await previousShell(names);
    await Promise.all(names.filter(name => name !== previous?.name).map(name => caches.delete(name)));
    if (previous?.keep) {
      const cache = await caches.open(previous.name);
      // Remove legacy query variants and runtime extras before filling the new shell.
      for (const request of await cache.keys()) if (!previous.keep.has(request.url)) await cache.delete(request);
    }
    const cache = await caches.open(CACHE);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const results = await Promise.allSettled(APP_SHELL.map(async path => {
        const url = new URL(path, SCOPE).href;
        const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
        if (!await boundedResponse(response)) throw new Error('Uncacheable offline asset');
        await cache.put(url, response);
      }));
      if (results.some(result => result.status === 'rejected')) throw new Error('Incomplete offline shell');
      await cache.put(COMPLETE, new Response('complete'));
      selectedCache = CACHE;
      if (previous) await caches.delete(previous.name);
    } catch {
      await caches.delete(CACHE);
      // Keep a coherent old graph until a later worker update can replace it.
      // Online requests still use the network; no partial shell is published.
      selectedCache = previous?.name || null;
    } finally { clearTimeout(timeout); }
  } catch {
    // Storage denial must not prevent the online app or worker from activating.
    selectedCache = null;
  }
}

async function readableCache() {
  if (selectedCache === undefined) {
    const names = (await caches.keys()).filter(name => OWNED_CACHE.test(name));
    if (names.includes(CACHE) && await (await caches.open(CACHE)).match(COMPLETE)) selectedCache = CACHE;
    else selectedCache = (await previousShell(names))?.name || null;
  }
  return selectedCache ? caches.open(selectedCache) : null;
}

function cacheRuntime(url, response) {
  writes = writes.catch(() => {}).then(async () => {
    if (selectedCache === undefined) await readableCache();
    if (selectedCache !== CACHE || !await boundedResponse(response)) return;
    const cache = await caches.open(CACHE);
    const extras = (await cache.keys()).filter(request => !SHELL_URLS.has(request.url) && request.url !== COMPLETE);
    // Serialize eviction and insertion, including concurrent successful requests.
    for (const request of extras.slice(0, Math.max(0, extras.length - MAX_RUNTIME_ENTRIES + 1))) await cache.delete(request);
    await cache.put(url.href, response);
  }).catch(() => {});
  return writes;
}

async function offlineResponse(request, url) {
  try {
    const cache = await readableCache();
    if (cache) {
      const cached = await cache.match(request);
      if (cached) return cached;
      const relative = url.pathname.slice(new URL(SCOPE).pathname.length);
      if (request.mode === 'navigate' && ['', 'index.html', 'privacy.html', 'terms.html'].includes(relative)) {
        const page = await cache.match(new URL(relative || 'index.html', SCOPE).href);
        if (page) return page;
      }
    }
  } catch { /* Cache denial is equivalent to an offline miss. */ }
  return Response.error();
}

// This cache survives shell upgrades. The printing ID and timestamp change
// when artwork changes. Never store account responses or opaque images here.
const ART_CACHE = 'fivefold-arc-commander-art-v1';
const ART_LIMIT = 80;
const ART_URL = /^https:\/\/cards\.scryfall\.io\/art_crop\/front\/[a-f0-9]\/[a-f0-9]\/[a-f0-9-]{36}\.jpg\?\d+$/;
let artWrites = Promise.resolve();

async function saveArt(cache, request, response) {
  if (!await withinLimit(response, 256 * 1024)) return;
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - ART_LIMIT + 1))) await cache.delete(key);
  await cache.put(request, response);
}

function serveArt(event) {
  const { request } = event;
  let saving;
  const result = (async () => {
    let cache;
    try {
      cache = await caches.open(ART_CACHE);
      const hit = await cache.match(request);
      if (hit) return hit;
    } catch { /* Browser storage may be disabled. */ }
    const response = await fetch(request);
    if (cache && response.status === 200 && !response.redirected &&
        response.headers.get('Content-Type')?.split(';')[0] === 'image/jpeg' &&
        !/\b(?:private|no-store|no-cache)\b/i.test(response.headers.get('Cache-Control') || '')) {
      const copy = response.clone();
      saving = artWrites = artWrites.then(() => saveArt(cache, request, copy)).catch(() => {});
    }
    return response;
  })();
  event.respondWith(result);
  event.waitUntil(result.then(() => saving).catch(() => {}));
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.headers.has('Authorization') || request.cache === 'no-store' || /\b(?:no-store|private)\b/i.test(request.headers.get('Cache-Control') || '')) return;
  if (request.destination === 'image' && request.mode === 'cors' && request.credentials !== 'include' && ART_URL.test(url.href)) {
    return serveArt(event);
  }
  if (url.origin !== self.location.origin || /^\/api(?:\/|$)/.test(url.pathname) || url.pathname === '/health') return;
  let caching = Promise.resolve();
  const network = fetch(request).then(response => {
    // Runtime HTML/module writes could mix a newer server graph into the pinned
    // active shell. Only optional unversioned public art may grow this cache.
    if (runtimeAsset(url) && !SHELL_URLS.has(url.href)) caching = cacheRuntime(url, response.clone());
    return response;
  });
  event.respondWith(network.catch(() => offlineResponse(request, url)));
  event.waitUntil(network.then(() => caching).catch(() => {}));
});

// Push is an opt-in signal only. Never display contents supplied by a sender.
self.addEventListener('push', event => {
  // userVisibleOnly requires a notification for every delivered signal.
  // Apply quiet rules before dispatch, including the private game pause.
  event.waitUntil(self.registration.showNotification('Fivefold Arc', {
    body: 'You have an update.', silent: true, tag: 'community-updates',
  }));
});
self.addEventListener('notificationclick', event => {
  if (event.notification.tag !== 'community-updates') return;
  event.notification.close();
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = pages.find(page => ['/', '/index.html'].includes(new URL(page.url).pathname));
    if (app) await app.focus();
    else await self.clients.openWindow('./');
  })());
});
