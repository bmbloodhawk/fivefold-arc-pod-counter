import test from 'node:test';
import assert from 'node:assert/strict';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { captureAccountExportManifest, ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions, competitionStoreForEnvironment } from '../src/competitions.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';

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
    const app = createRealtimeServer({
      appEnv: 'staging', accountHistory: new AccountHistory({ store: personal }), autoRecoverRooms: false,
      accountVerifier: { verify: async providerSubject => ({ providerSubject }) },
      competitionStore: active ? store : null, podContentPrivacy: { registry, setups },
      competitionEraser: eraser ? new Competitions({ store, podOwnershipEnabled: true, podContentEraser: registry }) : null,
      podConversationEnabled: active, podFeedEnabled: active,
      nearbyStagingCohort: active ? cohort : null, communitySocialRehearsal: active ? 'on' : 'privacy',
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
