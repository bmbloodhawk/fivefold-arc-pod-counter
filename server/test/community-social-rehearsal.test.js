import { PodGroupService } from '../src/pod-group-service.js';
import { PersonalMessageStore } from '../src/community-personal-messages-store.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { communitySocialStagingOptions, stagingScopePin } from '../src/community-social-staging.js';
import { nearbyStagingCohortFromEnvironment } from '../src/community-nearby-staging.js';
import assert from 'node:assert/strict';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { captureAccountExportManifest, ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions, competitionStoreForEnvironment } from '../src/competitions.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';

function settings(scope) {
  return {
    APP_ENV: 'staging', COMPETITIONS_ENABLED: 'true', POD_CONVERSATION_MODE: 'on', POD_FEED_MODE: 'on',
    POD_NEARBY_STAGING_MODE: 'on', POD_NEARBY_STAGING_COHORT: JSON.stringify(scope),
    POD_COMMUNITY_SOCIAL_MODE: 'synthetic', POD_COMMUNITY_SOCIAL_SCOPE: JSON.stringify(scope),
    POD_COMMUNITY_AUDIENCE_KEY: randomBytes(32).toString('base64url'),
    POD_COMMUNITY_CURSOR_KEY: randomBytes(32).toString('base64url'),
  };
}

test('independent staging pin binds exactly one validated fictional roster and cannot enable Social alone', () => {
  const scope = { accounts: ['first', 'second'].map(providerSubject => ({ providerSubject, accountId: 'acct_' + providerSubject })),
    areas: ['fixture-salem'], pods: ['pod_test'], plans: [{ podId: 'pod_test', planId: 'plan_' + 'a'.repeat(64) }] };
  const pin = stagingScopePin(scope);
  const env = { ...settings(scope), POD_COMMUNITY_SOCIAL_SCOPE: pin };
  const mode = patch => communitySocialStagingOptions({ ...env, ...patch }).communitySocialRehearsal;
  assert.match(pin, /^sha256:[0-9a-f]{64}$/);
  assert.equal(mode({}), 'on');
  const reordered = scope.accounts.map(({ accountId, providerSubject }) => ({ accountId, providerSubject }));
  assert.equal(mode({ POD_NEARBY_STAGING_COHORT: JSON.stringify({ ...scope, accounts: reordered }) }), 'on');
  for (const patch of [
    { accounts: [...scope.accounts].reverse() }, { areas: ['fixture-salem-south'] }, { pods: ['pod_test', 'pod_other'] },
    { plans: [{ podId: 'pod_test', planId: 'plan_' + 'b'.repeat(64) }] },
    { accounts: [scope.accounts[0], { ...scope.accounts[1], providerSubject: 'changed' }] },
    { accounts: [scope.accounts[0], { ...scope.accounts[1], accountId: 'acct_changed' }] },
  ]) assert.equal(mode({ POD_NEARBY_STAGING_COHORT: JSON.stringify({ ...scope, ...patch }) }), 'privacy');
  const town = { ...scope, areas: ['us-or-salem'] };
  assert.equal(mode({ POD_NEARBY_STAGING_COHORT: JSON.stringify(town), POD_COMMUNITY_SOCIAL_SCOPE: stagingScopePin(town) }), 'privacy');
  for (const patch of [{ POD_COMMUNITY_SOCIAL_MODE: 'preflight' }, { POD_COMMUNITY_SOCIAL_SCOPE: pin + ' ' },
    { POD_COMMUNITY_SOCIAL_SCOPE: 'sha256:' }, { POD_COMMUNITY_AUDIENCE_KEY: undefined },
    { POD_COMMUNITY_PUBLIC_MODE: 'on' }, { POD_COMMUNITY_WEB_PUSH_MODE: 'on' }]) assert.equal(mode(patch), 'privacy');
  assert.equal(mode({ APP_ENV: 'production' }), undefined);
});

test('startup retains privacy by default and requires two matching fictional scopes and distinct adapter keys', () => {
  const pods = ['pod_fixture'];
  const scope = { accounts: ['one', 'two'].map(providerSubject => ({ providerSubject, accountId: 'acct_' + providerSubject })),
    pods, plans: [{ podId: pods[0], planId: 'plan_' + 'c'.repeat(64) }], areas: ['fixture-salem'] };
  const env = settings(scope);
  const paused = { communitySocialRehearsal: 'privacy' };
  assert.deepEqual(communitySocialStagingOptions({ APP_ENV: 'staging' }), paused);
  for (const APP_ENV of ['test', 'production', undefined]) assert.deepEqual(communitySocialStagingOptions({ ...env, APP_ENV }), {});
  for (const field of Object.keys(env).filter(k => k !== 'APP_ENV')) {
    const options = communitySocialStagingOptions({ ...env, [field]: undefined });
    assert.equal(options.communitySocialRehearsal, 'privacy', field);
    if (field.endsWith('_KEY')) assert.deepEqual(options, paused);
  }
  const town = JSON.stringify({ ...scope, areas: ['us-or-salem'] });
  for (const patch of [
    { POD_COMMUNITY_SOCIAL_SCOPE: 'invalid' }, { POD_COMMUNITY_SOCIAL_SCOPE: ' '.repeat(8200) },
    { POD_COMMUNITY_SOCIAL_SCOPE: JSON.stringify({ ...scope, pods: [...pods, 'pod_extra'] }) },
    { POD_COMMUNITY_SOCIAL_SCOPE: town, POD_NEARBY_STAGING_COHORT: town },
    { POD_COMMUNITY_SOCIAL_MODE: 'on' }, { POD_COMMUNITY_PUBLIC_MODE: 'on' }, { POD_COMMUNITY_WEB_PUSH_MODE: 'on' },
  ]) assert.equal(communitySocialStagingOptions({ ...env, ...patch }).communitySocialRehearsal, 'privacy');
  for (const patch of [
    { POD_COMMUNITY_AUDIENCE_KEY: env.POD_COMMUNITY_CURSOR_KEY }, { POD_COMMUNITY_CURSOR_KEY: 'invalid' },
    { POD_COMMUNITY_AUDIENCE_KEY: env.POD_COMMUNITY_AUDIENCE_KEY + '=' },
    { POD_COMMUNITY_SOCIAL_MODE: undefined, POD_COMMUNITY_CURSOR_KEY: 'x'.repeat(43) },
  ]) assert.deepEqual(communitySocialStagingOptions({ ...env, ...patch }), paused);
  const ready = communitySocialStagingOptions(env);
  assert.equal(ready.communitySocialRehearsal, 'on');
  assert.equal(ready.podAudienceReceiptKey.length, 32);
  assert.equal(ready.communityPodCursorKey.length, 32);
});

async function stagingFixture(t) {
  const db = await startCompetitionRestFixture();
  t.after(() => db.close());
  function connect() {
    const ledger = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture@example.invalid', privateKey: 'local',
      fetchImpl(url, init) { assert.equal(new URL(url).origin, db.url); return fetch(url, init); } });
    ledger.accessToken = async () => 'local-fixture-only';
    return ledger;
  }
  const history = new AccountHistory({ store: accountHistoryStoreForEnvironment(connect(), 'staging') });
  const accountId = await history.ensureAccount('author'), other = await history.ensureAccount('other');
  const { deckId } = await history.createDeck(accountId, { name: 'Rehearsal', commanderName: 'Kess' });
  const podId = 'pod_fixture', planId = 'plan_' + 'c'.repeat(64);
  const cohort = { accounts: [{ providerSubject: 'author', accountId }, { providerSubject: 'other', accountId: other }],
    pods: [podId], plans: [{ podId, planId }], areas: ['fixture-salem'] };
  async function open(active, eraser = true, env = active ? settings(cohort) : { APP_ENV: 'staging' }) {
    const adapter = connect(), personal = accountHistoryStoreForEnvironment(adapter, 'staging');
    const store = competitionStoreForEnvironment(connect(), 'staging');
    const registry = new PodGroupRegistry({ store, reportStore: personal });
    const setups = new TrackerSetupStore({ store: accountHistoryStoreForEnvironment(adapter, 'staging'), authorize: () => false });
    const app = createRealtimeServer({
      appEnv: 'staging', accountHistory: new AccountHistory({ store: personal }), autoRecoverRooms: false,
      accountVerifier: { verify: async providerSubject => ({ providerSubject }) },
      competitionStore: active ? store : null, podContentPrivacy: { registry, setups },
      competitionEraser: eraser ? new Competitions({ store, podOwnershipEnabled: true, podContentEraser: registry }) : null,
      podConversationEnabled: active, podFeedEnabled: active,
      nearbyStagingCohort: nearbyStagingCohortFromEnvironment(env), ...communitySocialStagingOptions(env),
    });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      app.closePrivateChallengeLive();
      app.server.closeAllConnections();
      await new Promise(resolve => app.server.close(resolve));
    });
    return (path, body, method = body ? 'POST' : 'GET', headers = {}) =>
      fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + path, {
        method, signal: AbortSignal.timeout(15000),
        headers: { authorization: 'Bearer author', 'x-account-target': accountId, 'content-type': 'application/json', ...headers,
          ...(path === 'account/export' ? { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION } : {}) },
        body: body && JSON.stringify(body),
      });
  }
  return { db, history, accountId, other, deckId, connect, open, cohort };
}

test('separate staging adapters retain private data duties with competitions shut down', { timeout: 60000 }, async t => {
  const { db, history, accountId, other, deckId, open } = await stagingFixture(t);
  const active = await open(true);
  for (const [op, data] of [
    ['publish', { createRequestId: 'private_test', audience: 'only-me', text: 'Retained note' }],
    ['set-weekly-schedule', { revision: 0, slots: ['wed-evening'] }],
    ['set-deck-list', { deckId, revision: 0, action: 'save', text: '1 Sol Ring' }],
  ]) {
    const response = await active('community/social/' + op, data);
    assert.equal(response.status, 200, op + ' ' + await response.text());
  }
  const incomplete = await open(false, false);
  const intent = { targetAccountId: accountId, deletionId: '32345678-1234-1234-1234-123456789abc' };
  assert.equal((await incomplete('account', intent, 'DELETE')).status, 503);
  const paused = await open(false);
  assert.equal((await paused('community/social/capability')).status, 404);
  const exported = await paused('account/export');
  assert.equal(exported.status, 200);
  const prefs = captureAccountExportManifest(await exported.json(), accountId).export.preferences;
  assert.equal(prefs.personalPosts[0].text, 'Retained note');
  assert.deepEqual(prefs.personalWeeklySchedule.slots, ['wed-evening']);
  assert.equal(prefs.personalDeckLists[0].text, '1 Sol Ring');
  const deleted = await paused('account', intent, 'DELETE');
  assert.equal(deleted.status, 204, await deleted.text());
  assert.ok(db.calls.every(call => call.path.startsWith('/staging/')));
  assert.doesNotMatch(JSON.stringify(db.read('/staging.json')), /Retained note|Sol Ring|wed-evening/);
  assert.equal(await history.isAccountAvailable(other), true);
});

// Start the executable in three modes against the same disposable loopback database.
// Stubs are confined to the child. No developer environment is passed through.
async function startTrialProcess(env, accountId, db, signal, deckId) {
  const moduleUrl = name => JSON.stringify(new URL('../src/' + name + '.js', import.meta.url).href);
  const program = `
    import { Server } from 'node:http';
    import { FirebasePlaytestLedger } from ${moduleUrl('playtest-ledger')};
    import { FirebaseIdTokenVerifier } from ${moduleUrl('firebase-id-token')};
    FirebasePlaytestLedger.prototype.accessToken = async () => 'local-fixture-only';
    FirebaseIdTokenVerifier.prototype.verify = async () => ({ providerSubject: 'author' });
    const listen = Server.prototype.listen;
    const request = globalThis.fetch;
    let origin;
    globalThis.fetch = (url, init) => {
      if (![origin, process.env.FIREBASE_DATABASE_URL].includes(new URL(url).origin)) throw Error('Loopback only');
      return request(url, init);
    };
    Server.prototype.listen = function (port, host, ready) {
      return listen.call(this, port, '127.0.0.1', async () => {
        origin = 'http://127.0.0.1:' + this.address().port;
        ready();
        const headers = { authorization: 'Bearer fixture', 'x-account-target': ${JSON.stringify(accountId)},
          'content-type': 'application/json' };
        try {
          const path = origin + '/api/community/social/';
          const capability = await fetch(path + 'capability', { headers });
          let result;
          if (process.env.POD_COMMUNITY_SOCIAL_MODE === 'preflight' || process.env.POD_COMMUNITY_SOCIAL_SCOPE?.startsWith('sha256:')) {
            result = { capability: capability.status };
          } else if (!process.env.POD_COMMUNITY_SOCIAL_MODE && process.env.COMPETITIONS_ENABLED === 'true') {
            const api = origin + '/api/';
            const send = (route, body) => fetch(api + route, { headers, method: 'POST', body: JSON.stringify(body) });
            const pod = await send('competitions/pods', { name: 'Opening night', displayName: 'Owner' });
            const route = 'competitions/pod/' + (await pod.json()).id;
            const detail = await fetch(api + route, { headers });
            const history = await send(route + '/members', { action: 'history', historyPolicy: 'since-joining' });
            const nearby = await fetch(api + 'community/nearby/capability', { headers });
            const interest = await send('community/nearby/interest', {});
            result = { capability: capability.status, pod: pod.status, detail: detail.status,
              policy: (await detail.json()).podPolicyWritesEnabled, history: history.status,
              nearby: nearby.status, interest: interest.status };
          } else if (process.env.POD_COMMUNITY_SOCIAL_MODE) {
            const post = await fetch(path + 'publish', { headers, method: 'POST',
              body: JSON.stringify({ createRequestId: 'startup_test', audience: 'only-me', text: 'Restart test' }) });
            const save = (revision, text) => fetch(path + 'set-deck-list', { headers, method: 'POST',
              body: JSON.stringify({ deckId: ${JSON.stringify(deckId)}, revision, action: 'save', text }) });
            const first = await save(0, '1 Sol Ring');
            const edit = await save(1, '1 Summon: Bahamut');
            result = { capability: capability.status, post: post.status, first: first.status, edit: edit.status };
          } else {
            const previous = await fetch(origin + '/api/account/export', { headers: { ...headers,
              accept: ${JSON.stringify(ACCOUNT_EXPORT_ACCEPT)},
              'x-community-updates-representation': ${JSON.stringify(COMMUNITY_UPDATES_REPRESENTATION)} } });
            const prefs = (await previous.json()).export?.preferences;
            const text = prefs?.personalPosts?.[0]?.text;
            const list = prefs?.personalDeckLists?.[0];
            const sent = prefs?.personalMessages?.[0]?.messages?.map(row => row.text);
            const deleted = await fetch(origin + '/api/account', { method: 'DELETE', headers, body: JSON.stringify({
              targetAccountId: headers['x-account-target'], deletionId: '32345678-1234-1234-1234-123456789abc' }) });
            result = { capability: capability.status, exported: previous.status, text, list, sent, deleted: deleted.status };
          }
          console.log('TRIAL ' + JSON.stringify(result));
        } finally {
          this.close();
          this.closeAllConnections();
        }
      });
    };
    await import(${moduleUrl('index')});
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', program], {
    signal, timeout: 20000, windowsHide: true, env: {
      ...env, PORT: '0', FIREBASE_PROJECT_ID: 'fixture-local', FIREBASE_DATABASE_URL: db.url,
      FIREBASE_SERVICE_ACCOUNT_EMAIL: 'fixture', FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY: 'fixture',
      DURABLE_ROOM_RECOVERY_ENABLED: 'false',
    },
  });
  if (env.POD_COMMUNITY_SOCIAL_MODE === 'preflight') {
    const probe = JSON.parse(/^Community staging preflight (.+)$/m.exec(stdout)?.[1]);
    return { ...JSON.parse(/^TRIAL (.+)$/m.exec(stdout)?.[1]), probe };
  }
  return JSON.parse(/^TRIAL (.+)$/m.exec(stdout)?.[1]);
}

test('executable only opens the pinned pilot after independently verifying the group', { timeout: 60000 }, async t => {
  const db = await startCompetitionRestFixture();
  t.after(() => db.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture@example.invalid', privateKey: 'local' });
  ledger.accessToken = async () => 'local-fixture-only';
  const history = new AccountHistory({ store: accountHistoryStoreForEnvironment(ledger, 'staging') });
  const accountId = await history.ensureAccount('author'), peer = await history.ensureAccount('peer');
  const store = competitionStoreForEnvironment(ledger, 'staging');
  const registry = new PodGroupRegistry({ store, reportStore: history.store });
  const domain = new Competitions({ store, podContentEraser: registry, podOwnershipEnabled: true, podPolicyWritesEnabled: false });
  const { id: podId } = await domain.createPod(accountId, { name: 'Pilot', displayName: 'Host' });
  const groups = new PodGroupService({ accountHistory: history, competitions: domain, registry });
  const { data: { entry } } = await groups.create('author', accountId, {
    podId, kind: 'meetup', createRequestId: 'trial_fixture_meetup', content: { title: 'Sample game',
      startsAt: Date.now() + 86400000, timeZone: 'America/Los_Angeles',
      place: { kind: 'private-area', label: 'Private sample' }, status: 'scheduled' },
  });
  const scope = { accounts: [{ providerSubject: 'author', accountId }, { providerSubject: 'peer', accountId: peer }],
    pods: [podId], plans: [{ podId, planId: entry.id }], areas: ['fixture-salem'] };
  const env = settings(scope);
  delete env.POD_COMMUNITY_SOCIAL_SCOPE;
  const preflight = await startTrialProcess({ ...env, POD_COMMUNITY_SOCIAL_MODE: 'preflight' }, accountId, db, t.signal);
  assert.deepEqual(preflight, { capability: 404, probe: { ready: true, accounts: 2, pods: 1, plans: 1, pin: stagingScopePin(scope) } });
  const pinned = { ...env, POD_COMMUNITY_SOCIAL_SCOPE: preflight.probe.pin };
  assert.equal((await startTrialProcess(pinned, accountId, db, t.signal)).capability, 200);
  const outsider = await history.ensureAccount('outside');
  const invite = await domain.invite(accountId, 'pod', podId);
  await domain.joinPod(outsider, invite.token, { displayName: 'Outside' });
  assert.equal((await startTrialProcess(pinned, accountId, db, t.signal)).capability, 404);
});

test('executable retains export and erasure after removing every staging feature switch', { timeout: 50000 }, async t => {
  const db = await startCompetitionRestFixture();
  t.after(() => db.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture@example.invalid', privateKey: 'local' });
  ledger.accessToken = async () => 'local-fixture-only';
  const history = new AccountHistory({ store: accountHistoryStoreForEnvironment(ledger, 'staging') });
  const accountId = await history.ensureAccount('author'), peer = await history.ensureAccount('peer');
  const scope = { accounts: [{ providerSubject: 'author', accountId }, { providerSubject: 'peer', accountId: peer }],
    pods: ['pod_trial'], plans: [{ podId: 'pod_trial', planId: 'plan_' + 'c'.repeat(64) }], areas: ['fixture-salem'] };
  const { deckId } = await history.createDeck(accountId, { name: 'Synthetic deck', commanderName: 'Kess' });
  const phaseOne = settings(scope);
  for (const key of Object.keys(phaseOne)) if (key.startsWith('POD_COMMUNITY_')) delete phaseOne[key];
  assert.deepEqual(await startTrialProcess(phaseOne, accountId, db, t.signal, deckId),
    { capability: 404, pod: 201, detail: 200, policy: false, history: 403, nearby: 200, interest: 404 });
  assert.deepEqual(await startTrialProcess(settings(scope), accountId, db, t.signal, deckId),
    { capability: 200, post: 200, first: 200, edit: 200 });

  // Seed the on-disk shape of a worker exit after reserving a send. Only
  // the acknowledged message belongs in an export. Erasure must also remove the pending marker.
  const store = accountHistoryStoreForEnvironment(ledger, 'staging');
  const messages = new PersonalMessageStore(store);
  const confirm = async () => {};
  await messages.register(accountId, peer, confirm);
  await messages.append(accountId, peer, { requestId: 'sent_sample', text: 'Confirmed note' }, Date.now(), confirm);
  let marker;
  const interrupted = new PersonalMessageStore({ ...store, async update(...args) {
    if (marker) throw Error('Stopped worker');
    const result = await store.update(...args);
    marker = result?.pending?.[0];
    return result;
  } });
  await assert.rejects(interrupted.append(accountId, peer, { requestId: 'pending_sample', text: 'Unsent note' },
    Date.now(), confirm), /Stopped worker/);
  assert.ok(marker && JSON.stringify(db.read('/staging.json')).includes(marker));
  assert.doesNotMatch(JSON.stringify(db.read('/staging.json')), /Unsent note/);
  assert.deepEqual(await startTrialProcess({ APP_ENV: 'staging' }, accountId, db, t.signal, deckId),
    { capability: 404, exported: 200, text: 'Restart test', list: { deckId, revision: 2, text: '1 Summon: Bahamut' },
      sent: ['Confirmed note'], deleted: 204 });
  const retained = JSON.stringify(db.read('/staging.json'));
  assert.doesNotMatch(retained, /Restart test|Confirmed note|Summon: Bahamut/);
  assert.equal(retained.includes(marker), false);
  assert.equal(await history.isAccountAvailable(peer), true);
});

test('Social-only pause keeps Pod receipts and feed cursors valid on another staging worker', { timeout: 60000 }, async t => {
  const { db, history, accountId, other, connect, open, cohort } = await stagingFixture(t);
  const domain = new Competitions({ store: competitionStoreForEnvironment(connect(), 'staging'), podOwnershipEnabled: true });
  const { id: podId } = await domain.createPod(other, { name: 'Fictional group', displayName: 'Host' });
  const invite = await domain.invite(other, 'pod', podId);
  await domain.joinPod(accountId, invite.token, { displayName: 'Viewer' });
  const env = settings({ ...cohort, pods: [podId], plans: [{ podId, planId: cohort.plans[0].planId }] });
  const active = await open(true, true, env), base = 'competitions/pods/' + podId + '/';
  const post = { createRequestId: 'retained_post', audience: 'only-me', text: 'Private sample' };
  assert.equal((await active('community/social/publish', post)).status, 200);
  for (let i = 0; i < 7; i++) {
    const created = await active(base + 'conversation/entries', { targetAccountId: other, kind: 'message',
      createRequestId: 'paused_message_' + i, content: { text: 'Message ' + i } }, 'POST',
      { authorization: 'Bearer other', 'x-account-target': other });
    assert.equal(created.status, 201);
  }
  const headers = { 'x-pod-audience': '1' };
  const initial = await active(base + 'discussions/open', { limit: 1 }, 'POST', headers);
  assert.equal(initial.status, 200);
  const receipt = initial.headers.get('x-pod-audience');
  assert.ok(receipt);
  const page = { targetAccountId: accountId, podId, limit: 6 };
  const first = await active('community/feed', page);
  assert.equal(first.status, 200);
  const { data: { nextCursor } } = await first.json();
  assert.ok(nextCursor);

  const pausedEnv = { ...env };
  delete pausedEnv.POD_COMMUNITY_SOCIAL_MODE;
  const paused = await open(true, true, pausedEnv);
  assert.equal((await paused('community/social/capability')).status, 404);
  assert.equal((await paused('community/social/publish', post)).status, 404);
  const live = await paused(base + 'discussions/events', { targetAccountId: accountId, audience: [receipt] },
    'POST', { ...headers, accept: 'text/event-stream' });
  assert.equal(live.status, 200);
  const reader = live.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    let frame = '';
    while (!frame.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      frame += value;
    }
    assert.deepEqual(JSON.parse(frame.split('\n\n')[0].slice(6)), { type: 'ready' });
  } finally { await reader.cancel(); }
  const second = await paused('community/feed', { ...page, cursor: nextCursor });
  assert.equal(second.status, 200);
  assert.deepEqual((await second.json()).data.entries.map(row => row.entry.content.text), ['Message 0']);
  const exported = await paused('account/export');
  assert.equal(exported.status, 200);
  assert.equal(captureAccountExportManifest(await exported.json(), accountId).export.preferences.personalPosts[0].text, post.text);
  const removed = await paused('account', { targetAccountId: accountId, deletionId: '32345678-1234-1234-1234-123456789abc' }, 'DELETE');
  assert.equal(removed.status, 204);
  assert.equal(await history.isAccountAvailable(other), true);
  assert.ok(db.calls.every(call => call.path.startsWith('/staging/')));
  assert.doesNotMatch(JSON.stringify(db.read('/staging.json')), /Private sample/);
});
