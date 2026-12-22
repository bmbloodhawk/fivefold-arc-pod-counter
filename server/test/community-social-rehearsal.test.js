import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { communitySocialStagingOptions } from '../src/community-social-staging.js';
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

test('startup retains privacy by default and requires two matching fictional scopes and distinct adapter keys', () => {
  const pods = ['pod_fixture'];
  const scope = { accounts: ['one', 'two'].map(providerSubject => ({ providerSubject, accountId: 'acct_' + providerSubject })),
    pods, plans: [{ podId: pods[0], planId: 'plan_' + 'c'.repeat(64) }], areas: ['fixture-salem'] };
  const env = settings(scope);
  const paused = { communitySocialRehearsal: 'privacy' };
  assert.deepEqual(communitySocialStagingOptions({ APP_ENV: 'staging' }), paused);
  for (const APP_ENV of ['test', 'production', undefined]) assert.deepEqual(communitySocialStagingOptions({ ...env, APP_ENV }), {});
  for (const field of Object.keys(env).filter(k => k !== 'APP_ENV')) {
    assert.deepEqual(communitySocialStagingOptions({ ...env, [field]: undefined }), paused, field);
  }
  const town = JSON.stringify({ ...scope, areas: ['us-or-salem'] });
  for (const patch of [
    { POD_COMMUNITY_SOCIAL_SCOPE: 'invalid' }, { POD_COMMUNITY_SOCIAL_SCOPE: ' '.repeat(8200) },
    { POD_COMMUNITY_SOCIAL_SCOPE: JSON.stringify({ ...scope, pods: [...pods, 'pod_extra'] }) },
    { POD_COMMUNITY_SOCIAL_SCOPE: town, POD_NEARBY_STAGING_COHORT: town },
    { POD_COMMUNITY_SOCIAL_MODE: 'on' }, { POD_COMMUNITY_PUBLIC_MODE: 'on' }, { POD_COMMUNITY_WEB_PUSH_MODE: 'on' },
    { POD_COMMUNITY_AUDIENCE_KEY: env.POD_COMMUNITY_CURSOR_KEY }, { POD_COMMUNITY_CURSOR_KEY: 'invalid' },
  ]) assert.deepEqual(communitySocialStagingOptions({ ...env, ...patch }), paused);
  const ready = communitySocialStagingOptions(env);
  assert.equal(ready.communitySocialRehearsal, 'on');
  assert.equal(ready.podAudienceReceiptKey.length, 32);
  assert.equal(ready.communityPodCursorKey.length, 32);
});

test('separate staging adapters retain private data duties with competitions shut down', { timeout: 60000 }, async t => {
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
  async function open(active, eraser = true) {
    const adapter = connect(), personal = accountHistoryStoreForEnvironment(adapter, 'staging');
    const store = competitionStoreForEnvironment(connect(), 'staging');
    const registry = new PodGroupRegistry({ store, reportStore: personal });
    const setups = new TrackerSetupStore({ store: accountHistoryStoreForEnvironment(adapter, 'staging'), authorize: () => false });
    const env = active ? settings(cohort) : { APP_ENV: 'staging' };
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
    return (path, body, method = body ? 'POST' : 'GET') =>
      fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + path, {
        method, signal: AbortSignal.timeout(15000),
        headers: { authorization: 'Bearer author', 'x-account-target': accountId, 'content-type': 'application/json',
          ...(path === 'account/export' ? { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION } : {}) },
        body: body && JSON.stringify(body),
      });
  }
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

// Start the executable twice against the same disposable loopback database.
// Stubs are confined to the child. No developer environment is passed through.
async function startTrialProcess(env, accountId, db, signal) {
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
          if (process.env.POD_COMMUNITY_SOCIAL_MODE) {
            const post = await fetch(path + 'publish', { headers, method: 'POST',
              body: JSON.stringify({ createRequestId: 'startup_test', audience: 'only-me', text: 'Restart test' }) });
            result = { capability: capability.status, post: post.status };
          } else {
            const previous = await fetch(origin + '/api/account/export', { headers: { ...headers,
              accept: ${JSON.stringify(ACCOUNT_EXPORT_ACCEPT)},
              'x-community-updates-representation': ${JSON.stringify(COMMUNITY_UPDATES_REPRESENTATION)} } });
            const text = (await previous.json()).export?.preferences?.personalPosts?.[0]?.text;
            const deleted = await fetch(origin + '/api/account', { method: 'DELETE', headers, body: JSON.stringify({
              targetAccountId: headers['x-account-target'], deletionId: '32345678-1234-1234-1234-123456789abc' }) });
            result = { capability: capability.status, exported: previous.status, text, deleted: deleted.status };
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
  return JSON.parse(/^TRIAL (.+)$/m.exec(stdout)?.[1]);
}

test('executable retains export and erasure after removing every staging feature switch', { timeout: 50000 }, async t => {
  const db = await startCompetitionRestFixture();
  t.after(() => db.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture@example.invalid', privateKey: 'local' });
  ledger.accessToken = async () => 'local-fixture-only';
  const history = new AccountHistory({ store: accountHistoryStoreForEnvironment(ledger, 'staging') });
  const accountId = await history.ensureAccount('author'), peer = await history.ensureAccount('peer');
  const scope = { accounts: [{ providerSubject: 'author', accountId }, { providerSubject: 'peer', accountId: peer }],
    pods: ['pod_trial'], plans: [{ podId: 'pod_trial', planId: 'plan_' + 'c'.repeat(64) }], areas: ['fixture-salem'] };
  assert.deepEqual(await startTrialProcess(settings(scope), accountId, db, t.signal), { capability: 200, post: 200 });
  assert.deepEqual(await startTrialProcess({ APP_ENV: 'staging' }, accountId, db, t.signal),
    { capability: 404, exported: 200, text: 'Restart test', deleted: 204 });
  assert.doesNotMatch(JSON.stringify(db.read('/staging.json')), /Restart test/);
  assert.equal(await history.isAccountAvailable(peer), true);
});
