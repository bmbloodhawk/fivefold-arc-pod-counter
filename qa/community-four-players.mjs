// Local Community browser tests only. Each run owns both servers and all four profiles.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { AccountHistory } from '../server/src/account-history.js';
import { createRealtimeServer } from '../server/src/app.js';
import { Competitions } from '../server/src/competitions.js';
import { FirebasePlaytestLedger, MemoryPlaytestLedger } from '../server/src/playtest-ledger.js';
import { PodGroupRegistry } from '../server/src/pod-group-registry.js';
import { PodGroupService } from '../server/src/pod-group-service.js';
import { TrackerSetupStore } from '../server/src/tracker-setup-store.js';
import { startCompetitionRestFixture } from './competition-rest-fixture.mjs';

const names = ['Mira', 'Rowan', 'Jules', 'Nico'];
const subject = name => 'community-fixture:' + name;
const label = name => 'qa-' + name.toLowerCase();
const identities = new Map(names.map(name => [label(name), subject(name)]));

// Keep the actual account module and its session reader. Only the provider imports
// in these four isolated contexts resolve to a local, pre-signed-in test double.
async function openPlayer(browser, origin, name, errors) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  });
  const provider = `
    const uid = ${JSON.stringify(label(name))};
    const user = { uid, getIdToken: async () => uid };
    const auth = { currentUser: sessionStorage.getItem('signed-out') ? null : user };
    const listeners = new Set();
    export function initializeApp() {}
    export function getAuth() { return auth; }
    export function onAuthStateChanged(instance, next) {
      listeners.add(next);
      queueMicrotask(() => { if (listeners.has(next)) next(instance.currentUser); });
      return () => listeners.delete(next);
    }
    export async function signOut(instance) {
      sessionStorage.setItem('signed-out', 'yes');
      instance.currentUser = null;
      for (const next of listeners) next(null);
    }
  `;
  const auth = await readFile(new URL('../client/account-auth.js', import.meta.url), 'utf8');
  const localAuth = auth.replaceAll(/https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/firebase-(?:app|auth)\.js/g, '/qa-provider.js');
  assert.notEqual(localAuth, auth);
  assert.doesNotMatch(localAuth, /https?:\/\//);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push('Blocked non-local browser request');
      return route.abort();
    }
    if (url.pathname === '/account-auth.js') return route.fulfill({ contentType: 'text/javascript', body: localAuth });
    if (url.pathname === '/qa-provider.js') return route.fulfill({ contentType: 'text/javascript', body: provider });
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(name + ': ' + error.message));
  page.setDefaultTimeout(12000);
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.getByText('Signed in', { exact: true }).waitFor();
  return page;
}

export async function startFourPlayers(t, { reviewIntroductions = false, playingNow = false } = {}) {
  const { chromium } = createRequire(process.env.PLAYWRIGHT_TOOLING || import.meta.url)('playwright-core');
  const database = await startCompetitionRestFixture();
  const ledger = new MemoryPlaytestLedger();
  const errors = [];
  let browser, app;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try {
        if (app) {
          app.closePrivateChallengeLive();
          for (const connection of app.service.connections.values()) app.service.closeStreams(connection, 'qa_shutdown');
          app.server.closeAllConnections();
          if (app.server.listening) await new Promise(resolve => app.server.close(resolve));
          await ledger.flush();
        }
      } finally { await database.close(); }
    }
    assert.deepEqual(errors, [], 'Browser errors or unexpected external calls');
  });

  function store() {
    const adapter = new FirebasePlaytestLedger({
      databaseUrl: database.url, clientEmail: 'qa', privateKey: 'unused-local-fixture',
      fetchImpl(url, options) {
        assert.equal(new URL(url).origin, database.url);
        return fetch(url, { ...options, redirect: 'error' });
      },
    });
    adapter.accessToken = async () => 'local-fixture-only';
    return adapter;
  }
  const accountHistory = new AccountHistory({ store: store() });
  const ids = {};
  for (const name of names) ids[name] = await accountHistory.ensureAccount(subject(name));
  assert.equal(new Set(Object.values(ids)).size, names.length);
  const accounts = names.map(name => ({ providerSubject: subject(name), accountId: ids[name] }));
  if (reviewIntroductions) {
    // A separate fixture-only grant. Neither Pod ownership nor membership assigns this role.
    await accountHistory.store.write('account-history/introduction-report-grants-v1/' + ids.Rowan + '.json',
      { scope: 'public-introduction', revision: 1, active: true });
  }
  const podStore = store();
  const registry = new PodGroupRegistry({ store: podStore });
  const competitions = new Competitions({ store: podStore, podContentEraser: registry, podOwnershipEnabled: true });
  const cedar = await competitions.createPod(ids.Mira, { name: 'Private Cedar Pod', displayName: 'Mira' });
  const river = await competitions.createPod(ids.Jules, { name: 'Private River Pod', displayName: 'Jules' });
  const invite = await competitions.invite(ids.Mira, 'pod', cedar.id);
  await competitions.joinPod(ids.Rowan, invite.token, { displayName: 'Rowan' });
  const groups = new PodGroupService({ accountHistory, competitions, registry });
  const { data: { entry } } = await groups.create(subject('Mira'), ids.Mira, {
    podId: cedar.id, kind: 'meetup', createRequestId: 'community_fixture_meetup',
    content: { title: 'Cedar Commander', startsAt: Date.now() + 7 * 86_400_000,
      timeZone: 'America/Los_Angeles', place: { kind: 'private-area', label: 'Private Cedar location' }, status: 'scheduled' },
  });
  const plan = { podId: cedar.id, planId: entry.id };
  const listings = { accounts, areas: ['fixture-salem'] };
  const pods = { ...listings, pods: [cedar.id, river.id] };
  app = createRealtimeServer({
    appEnv: 'test', staticDir: fileURLToPath(new URL('../client/', import.meta.url)),
    autoRecoverRooms: false, durableRecoveryEnabled: false, feedbackPortalKey: '',
    accountHistory, competitions, competitionEraser: competitions, ledger,
    podContentPrivacy: { registry, setups: new TrackerSetupStore({ store: podStore, authorize: () => false }) },
    podConversationEnabled: true, podFeedEnabled: true, communityUpdatesEnabled: true,
    nearbyTestManifest: listings, nearbyPodTestManifest: pods, nearbyRequestTestManifest: { ...pods, plans: [plan] },
    externalAttendanceTestManifest: { accounts }, nearbyPlannedAttendanceTestEnabled: true,
    publicIntroductionTestManifest: { accounts }, privateFollowTestManifest: { accounts },
    ...(playingNow ? { playingNowTestManifest: { accounts } } : {}),
    ...(reviewIntroductions ? { publicIntroductionReportTestManifest: { accounts } } : {}),
    accountVerifier: { async verify(value) {
      if (!identities.has(value)) throw Object.assign(new Error('Unknown fixture player'), { status: 401 });
      return { providerSubject: identities.get(value) };
    } },
    lookupCommanderIdentity: async () => null,
    fetchImpl: async () => { errors.push('Blocked external service call'); throw new Error('Local QA only'); },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function publish(name, podId) {
    const path = podId ? '/api/community/nearby/pods/profile' : '/api/community/nearby/profile';
    const discoverable = name === 'Nico' || name === 'Jules';
    const response = await fetch(origin + path, { method: 'PUT', redirect: 'error',
      headers: { authorization: 'Bearer ' + label(name), 'x-account-target': ids[name], 'content-type': 'application/json' },
      body: JSON.stringify({ podId, expectedRevision: 0, discoverable, acceptChallenges: discoverable,
        displayName: podId ? 'River players' : discoverable ? name : '', introduction: '', areaId: listings.areas[0],
        deckExpectations: ['precon'], availability: ['sat-afternoon'] }),
    });
    assert.equal(response.status, 200, await response.text());
  }
  for (const name of names) await publish(name);
  await publish('Jules', river.id);
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }) });
  const pages = Object.fromEntries(await Promise.all(names.map(async name =>
    [name, await openPlayer(browser, origin, name, errors)])));
  return { pages, ids, plan: { ...plan, planRevision: entry.revision }, origin };
}
