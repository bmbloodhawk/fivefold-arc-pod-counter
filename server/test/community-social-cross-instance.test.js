import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { friendId } from '../src/community-friendship-store.js';

const interval = 75, social = '/api/community/social/', nearby = '/api/community/nearby/';
const areaId = 'fixture-salem', preferences = { availability: [], deckExpectations: [] };

async function fixture(t) {
  // Only storage is shared. Local watchers and invalidation keys are isolated
  // by store object, just as they are on distinct application instances.
  const shared = new Map();
  const ids = {};
  async function start() {
    const store = new MemoryAccountHistoryStore(), reads = [];
    store.values = shared;
    const read = store.read.bind(store);
    store.read = async path => { reads.push(path); return structuredClone(await read(path)); };
    const history = new AccountHistory({ store });
    for (const name of ['alice', 'bob']) ids[name] ??= await history.ensureAccount(name);
    const accounts = Object.entries(ids).map(([providerSubject, accountId]) => ({ providerSubject, accountId }));
    const registry = new PodGroupRegistry({ store });
    const competitions = new Competitions({ store, podContentEraser: registry });
    const app = createRealtimeServer({
      appEnv: 'test', autoRecoverRooms: false, accountHistory: history,
      accountVerifier: { verify: async providerSubject => ({ providerSubject }) },
      competitions, competitionEraser: competitions,
      podContentPrivacy: { registry, setups: new TrackerSetupStore({ store, authorize: () => false }) },
      nearbyTestManifest: { areas: [areaId], accounts }, communitySocialTestEnabled: true,
      podConversationEnabled: true, podFeedEnabled: true, communitySocialRecheckMs: interval,
    });
    let openStreams = 0;
    app.server.on('request', (request, response) => {
      if (request.headers.accept !== 'text/event-stream') return;
      openStreams++;
      response.once('close', () => { openStreams--; });
    });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      app.closePrivateChallengeLive();
      app.server.closeAllConnections();
      await new Promise(resolve => app.server.close(resolve));
    });
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    const request = (actor, path, body, method = 'POST', headers) => fetch(origin + path, {
      method, signal: AbortSignal.timeout(8000), body: JSON.stringify(body),
      headers: { authorization: 'Bearer ' + actor, 'x-account-target': ids[actor], 'content-type': 'application/json', ...headers },
    });
    async function json(...args) {
      const response = await request(...args), result = await response.json();
      assert.ok(response.ok, JSON.stringify(result));
      return result;
    }
    async function snapshot(actor, operation, body) {
      const response = await request(actor, social + operation, body, 'POST', { accept: 'text/event-stream' });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/event-stream');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        assert.equal(done, false);
        buffer += value;
      }
      const boundary = buffer.indexOf('\n\n');
      const snapshot = JSON.parse(buffer.slice(6, boundary));
      assert.equal(snapshot.targetAccountId, ids[actor]);
      buffer = buffer.slice(boundary + 2);
      return { data: snapshot.data, cancel: () => reader.cancel(), async expectClosed() {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
        }
        // No refresh payload, revocation reason, copied private text or second close.
        assert.equal(buffer, 'data: {"type":"closed"}\n\n');
      } };
    }
    return { request, json, snapshot, reads, openStreams: () => openStreams };
  }
  const writer = await start(), observer = await start();
  const headers = { 'x-nearby-matching': '1' };
  for (const name of Object.keys(ids)) await writer.json(name, nearby + 'profile', {
    ...preferences, areaId, displayName: name, introduction: '', acceptChallenges: true,
    discoverable: true, expectedRevision: 0, matching: { bracket: 3, pace: 7, consistency: 'medium' },
  }, 'PUT', headers);
  for (const name of Object.keys(ids)) {
    const { data } = await writer.json(name, nearby + 'browse', { areaId, preferences }, 'POST', headers);
    const [{ listingId, publicationRevision, choice: { revision, choiceVersion } }] = data.players;
    await writer.json(name, nearby + 'interest', { revision, choiceVersion, interested: true,
      target: { kind: 'player', areaId, listingId, publicationRevision } }, 'POST', headers);
  }
  return { writer, observer, alice: { friendId: friendId(ids.alice, ids.bob) }, bob: { friendId: friendId(ids.bob, ids.alice) } };
}

async function unchangedRecheck({ reads, openStreams }, collection) {
  // Sample in separate windows. Two reads inside a single authorization
  // cannot establish that the first recheck left the same stream running.
  for (let pass = 0; pass < 2; pass++) {
    const initial = reads.length;
    const sampled = () => reads.slice(initial).some(path => path.includes(collection));
    for (let i = 0; i < 40 && !sampled(); i++) await delay(interval / 2);
    assert.ok(sampled(), 'Expected a fresh storage read of ' + collection);
    assert.equal(openStreams(), 1);
  }
}

test('cross-instance deck revocation closes the open full list without sending a second private snapshot', async t => {
  const { writer, observer, alice, bob } = await fixture(t);
  const { deck: { deckId } } = await writer.json('alice', '/api/account/decks', { commanderName: 'Krenko', name: 'Private list' });
  const text = 'Commander\n1 Krenko, Mob Boss\nDeck\n1 Sol Ring\n98 Mountain';
  await writer.json('alice', social + 'set-deck-list', { action: 'save', deckId, revision: 0, text });
  const permission = await writer.snapshot('alice', 'deck-shares', alice);
  await permission.cancel();
  await writer.json('alice', social + 'share-deck', { ...alice, action: 'share', deckId, revision: 1,
    requestId: 'share_browser', shareToken: permission.data.shareToken });
  const peer = await observer.snapshot('bob', 'deck-shares', bob);
  assert.equal(peer.data.incoming.text, text);
  await unchangedRecheck(observer, '/private-deck-lists-v1/');
  await writer.json('alice', social + 'share-deck', { ...alice, action: 'revoke', shareId: peer.data.incoming.shareId });
  await peer.expectClosed();
  const current = await observer.snapshot('bob', 'deck-shares', bob);
  assert.equal(current.data.incoming, null);
  await current.cancel();
});

test('cross-instance message permission loss closes the peer stream and disconnect stops further rechecks', async t => {
  const { writer, observer, alice } = await fixture(t);
  const thread = await observer.snapshot('alice', 'messages', alice);
  assert.equal(thread.data.canSend, true);
  await unchangedRecheck(observer, '/message-contacts-v1/');
  await writer.json('bob', social + 'receive', { receive: 'friends', revision: 0 });
  await thread.expectClosed();
  const stale = await observer.request('alice', social + 'send', {
    ...alice, sendToken: thread.data.sendToken, text: 'Do not deliver', requestId: 'stale_message',
  });
  assert.equal(stale.status, 409);
  const current = await observer.snapshot('alice', 'messages', alice);
  assert.equal(current.data.canSend, false);
  assert.deepEqual(current.data.messages, []);
  await unchangedRecheck(observer, '/message-contacts-v1/');
  await current.cancel();
  await delay(interval * 2);
  assert.equal(observer.openStreams(), 0);
  const afterDisconnect = observer.reads.length;
  await delay(interval * 3);
  assert.equal(observer.reads.length, afterDisconnect, 'disconnected snapshots must not poll storage');
});

test('cross-instance personal feed loses a removed original without disclosing a replacement', async t => {
  const { writer, observer } = await fixture(t);
  const publish = async (text, createRequestId) => (await writer.json('alice', social + 'publish',
    { text, createRequestId, audience: 'public' })).data.post;
  const { postId } = await publish('Initial post', 'initial_post');
  const feed = await observer.snapshot('bob', 'read', {});
  assert.deepEqual(feed.data.posts.map(post => post.text), ['Initial post']);
  await publish('Refresh to see this post', 'later_post');
  await unchangedRecheck(observer, '/personal-posts-v1/');
  await writer.json('alice', social + 'remove', { postId });
  await feed.expectClosed();
  const fresh = await observer.snapshot('bob', 'read', {});
  assert.deepEqual(fresh.data.posts.map(post => post.text), ['Refresh to see this post']);
  await fresh.cancel();
});
