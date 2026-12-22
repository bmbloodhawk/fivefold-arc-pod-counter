import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { createRealtimeServer } from '../src/app.js';
import { createNearbyPodDiscovery } from '../src/community-nearby-pod-service.js';
import { resolveNearbyPodPost } from '../src/community-nearby-pod-posts.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';

const desired = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Friday Pod',
  introduction: 'Precons welcome.', deckExpectations: ['precon'], availability: ['sat-afternoon'] };

async function fixture(t, options = {}) {
  const database = await startCompetitionRestFixture();
  t.after(() => database.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
  store.accessToken = async () => 'local-fixture-only';
  const accountHistory = new AccountHistory({ store });
  const owner = await accountHistory.ensureAccount('owner'), viewer = await accountHistory.ensureAccount('viewer');
  const registry = new PodGroupRegistry({ store, now: () => 1000 });
  const competitions = new Competitions({ store, now: () => 1000, podOwnershipEnabled: true, podContentEraser: registry });
  const { id: podId } = await competitions.createPod(owner, { name: 'Private name', displayName: 'Private owner' });
  const accounts = [{ providerSubject: 'owner', accountId: owner }, { providerSubject: 'viewer', accountId: viewer }];
  const app = createRealtimeServer({ appEnv: 'test', autoRecoverRooms: false, accountHistory,
    accountVerifier: { verify: async token => ({ providerSubject: token }) }, competitions, competitionEraser: competitions,
    podContentPrivacy: { registry, setups: new TrackerSetupStore({ store, authorize: () => false }) },
    nearbyPodTestManifest: { accounts, pods: [podId], areas: [desired.areaId] },
    podConversationEnabled: true, podFeedEnabled: true, ...options });
  await new Promise(done => app.server.listen(0, '127.0.0.1', done));
  t.after(async () => { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(done => app.server.close(done)); });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/community/nearby/pods/';
  const request = (path, body, subject = 'owner', headers = {}) => fetch(base + path, {
    method: path === 'profile' ? 'PUT' : 'POST', signal: AbortSignal.timeout(6000),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + subject,
      'x-account-target': subject === 'owner' ? owner : viewer, ...headers }, body: JSON.stringify(body) });
  const save = async (expectedRevision, discoverable = true) => {
    const result = await request('profile', { ...desired, podId, expectedRevision, discoverable });
    assert.equal(result.status, 200); return (await result.json()).data.profile;
  };
  const visibility = visibility => competitions.podMemberAction(owner, podId, { action: 'visibility', visibility });
  const { listingId, revision: publicationRevision } = await save(0);
  const selected = { kind: 'pod', areaId: desired.areaId, listingId, publicationRevision };
  const { publicFromVersion } = await visibility('public');
  const post = { podId, publicFromVersion, publicationRevision, createRequestId: 'new_post_1', text: 'Public card' };
  const read = async selection => {
    const response = await request('posts', selection ?? selected, 'viewer');
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json(); assert.equal(data.targetAccountId, viewer); return data.data;
  };
  return { owner, viewer, registry, competitions, post, selected, request, save, read, visibility, accountHistory, accounts };
}

test('only a fresh owner publication reaches the authenticated listing, with a minimal receipt and no private posts', async t => {
  const { owner, viewer, post, selected, registry, request, read } = await fixture(t);
  const scope = { podId: post.podId, ownerId: owner, kind: 'post', createRequestId: 'old_private' };
  const staged = await registry.stage(scope, { text: 'Private card' }, undefined, undefined, post.publicFromVersion);
  await registry.publish(scope, staged.revision);
  assert.deepEqual(await read(), { posts: [] });
  assert.equal((await request('post', post, 'viewer')).status, 409);
  assert.equal((await request('post', post, 'owner', { 'x-account-target': viewer })).status, 409);
  assert.equal((await request('posts', selected, 'unknown')).status, 403);
  assert.equal((await request('post', { ...post, text: 'x'.repeat(501) })).status, 400);
  assert.equal((await request('post', { ...post, parentId: staged.id })).status, 400);
  assert.equal((await request('post', { ...post, createRequestId: scope.createRequestId, text: 'Private card' })).status, 409);
  for (let i = 0; i < 2; i++) {
    const response = await request('post', post);
    assert.deepEqual(await response.json(), { targetAccountId: owner, data: { published: true } });
  }
  assert.deepEqual(await read(), { posts: [{ text: post.text, createdAt: 1000 }] });
});

async function watch(f) {
  const response = await f.request('posts', f.selected, 'viewer', { accept: 'text/event-stream' });
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.deepEqual(JSON.parse((await reader.read()).value.slice(6)), { targetAccountId: f.viewer,
    data: { posts: [{ text: f.post.text, createdAt: 1000 }] } });
  return async () => {
    assert.equal((await reader.read()).value, 'data: {"type":"closed"}\n\n');
    assert.equal((await reader.read()).done, true);
  };
}

test('visibility restriction retires the open snapshot and reopening cannot revive a prior post or request', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('post', f.post)).status, 200);
  const retired = await watch(f);
  await f.visibility('private');
  await retired();
  assert.deepEqual(await f.read(), { posts: [] });
  const { publicFromVersion } = await f.visibility('public');
  assert.equal((await f.request('post', f.post)).status, 409);
  assert.equal((await f.request('post', { ...f.post, publicFromVersion })).status, 409);
  assert.deepEqual(await f.read(), { posts: [] });
});

for (const reopen of [false, true]) {
  test('cross-instance idle Nearby Pod posts retire after ' + (reopen ? 'private then public between checks' : 'going private'),
    { timeout: 20000 }, async t => {
      let checks = 0, reads = 0, resume;
      const interval = 75, held = new Promise(resolve => { resume = resolve; });
      const f = await fixture(t, {
        nearbyPodRecheckMs: interval,
        accountVerifier: { async verify(token) {
          // Pause the second check before any lookup, so even a quick return
          // to public cannot be detected by observing the intermediate state.
          if (token === 'viewer' && ++checks === 3) await held;
          return { providerSubject: token };
        } },
      });
      const observed = f.accountHistory.store, read = observed.read.bind(observed);
      observed.read = key => { reads++; return read(key); };
      assert.equal((await f.request('post', f.post)).status, 200);

      // A separate store instance shares only the loopback REST database.
      const store = new FirebasePlaytestLedger({ databaseUrl: observed.databaseUrl, clientEmail: 'fixture', privateKey: 'fixture' });
      store.accessToken = async () => 'local-fixture-only';
      const registry = new PodGroupRegistry({ store });
      const competitions = new Competitions({ store, podOwnershipEnabled: true, podContentEraser: registry });
      const writer = createRealtimeServer({
        appEnv: 'test', autoRecoverRooms: false, accountHistory: new AccountHistory({ store }),
        accountVerifier: { verify: async token => ({ providerSubject: token }) }, competitions, competitionEraser: competitions,
        podContentPrivacy: { registry, setups: new TrackerSetupStore({ store, authorize: () => false }) },
      });
      await new Promise(resolve => writer.server.listen(0, '127.0.0.1', resolve));
      t.after(async () => {
        writer.closePrivateChallengeLive();
        writer.server.closeAllConnections();
        await new Promise(resolve => writer.server.close(resolve));
      });
      const url = 'http://127.0.0.1:' + writer.server.address().port + '/api/competitions/pod/' + f.post.podId + '/members';
      async function set(visibility) {
        const response = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(3000),
          headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
          body: JSON.stringify({ action: 'visibility', visibility }) });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).visibility, visibility);
      }
      const retired = await watch(f);
      try {
        const initial = reads, deadline = Date.now() + 3500;
        while (checks < 3 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
        assert.ok(checks === 3 && reads > initial, 'unchanged posts must survive an authenticated storage recheck');
        await set('private');
        if (reopen) await set('public');
      } finally { resume(); }
      await retired();
      const final = [checks, reads];
      await new Promise(resolve => setTimeout(resolve, interval * 3));
      assert.deepEqual([checks, reads], final);
      assert.deepEqual(await f.read(), { posts: [] });
    });
}

test('withdrawal closes open listing posts and relisting cannot revive the prior audience', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('post', f.post)).status, 200);
  const retired = await watch(f);
  const withdrawn = await f.save(1, false);
  await retired();
  const { revision: publicationRevision } = await f.save(withdrawn.revision);
  assert.equal((await f.request('post', f.post)).status, 409);
  assert.equal((await f.request('posts', f.selected, 'viewer')).status, 409);
  assert.deepEqual(await f.read({ ...f.selected, publicationRevision }), { posts: [] });
  assert.equal((await f.request('post', { ...f.post, publicationRevision })).status, 409);
});

test('post endpoints stay absent without both Pod gates', async t => {
  const f = await fixture(t, { podFeedEnabled: false });
  assert.equal((await f.request('post', f.post)).status, 404);
  assert.equal((await f.request('posts', f.selected, 'viewer')).status, 404);
});

test('owner transfer retires the prior snapshot and rejects the predecessor’s listing and publisher', async t => {
  const f = await fixture(t);
  const { podId } = f.post;
  const invite = await f.competitions.invite(f.owner, 'pod', podId);
  const joined = await f.competitions.joinPod(f.viewer, invite.token, { displayName: 'Successor' });
  const targetId = joined.members.find(member => member.name === 'Successor').id;
  await f.competitions.podMemberAction(f.owner, podId, { action: 'admin', targetId, enabled: true });
  assert.equal((await f.request('post', f.post)).status, 200);
  const retired = await watch(f);
  await f.competitions.podMemberAction(f.owner, podId, { action: 'leave' });
  await retired();
  assert.equal((await f.request('posts', f.selected, 'viewer')).status, 409);
  assert.equal((await f.request('post', f.post)).status, 403);
  assert.equal((await f.request('post', f.post, 'viewer')).status, 409);
});

test('post reports require negotiated opaque references and resolve only the exact current public post', async t => {
  const f = await fixture(t), { accounts, accountHistory, competitions, registry, post } = f;
  const { podId } = post;
  const discovery = createNearbyPodDiscovery({ appEnv: 'test', podPrivacyReady: true, accountHistory, competitions, registry,
    manifest: { accounts, pods: [podId], areas: [desired.areaId] } });
  const point = await discovery.listings.read(podId);
  const read = value => f.request('posts', f.selected, 'viewer', { 'x-nearby-post-reports': value });
  assert.equal((await read('2')).status, 400);
  assert.equal((await f.request('post', post)).status, 200);
  assert.deepEqual((await f.read()).posts, [{ text: post.text, createdAt: 1000 }]);
  const [row] = (await (await read('1')).json()).data.posts;
  assert.match(row.postRef, /^[a-f0-9]{64}$/);
  assert.deepEqual(row, { text: post.text, createdAt: 1000, postRef: row.postRef });
  const resolve = ref => resolveNearbyPodPost(discovery, podId, point, ref);
  assert.deepEqual(await resolve(row.postRef), row);
  assert.equal(await resolve('0'.repeat(64)), null);
  assert.equal((await f.request('post', { ...post, createRequestId: 'new_post_2' })).status, 200);
  const pair = (await (await read('1')).json()).data.posts;
  assert.equal(new Set(pair.map(r => r.postRef)).size, 2);
  assert.ok(pair.some(r => r.postRef === row.postRef));
  await f.visibility('private');
  assert.equal(await resolve(row.postRef), null);
  await f.visibility('public');
  assert.equal(await resolve(row.postRef), null);
});
