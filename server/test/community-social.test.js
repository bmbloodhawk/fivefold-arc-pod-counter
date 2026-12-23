import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealtimeServer } from '../src/app.js';
import { AccountHistory, MemoryAccountHistoryStore, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { captureAccountExportManifest, ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';

const social = '/api/community/social/', nearby = '/api/community/nearby/';
const areaId = 'fixture-salem';
const preferences = { availability: [], deckExpectations: [] };
const draft = { createRequestId: 'friends_post', text: 'Join our table?' };

async function fixture(t, extras = [], rehearsal = false) {
  const backing = new MemoryAccountHistoryStore();
  const store = rehearsal ? accountHistoryStoreForEnvironment(backing, 'staging') : backing;
  const history = new AccountHistory({ store });
  const names = ['alice', 'bob', ...extras], ids = {};
  for (const name of [...names, 'outsider']) ids[name] = await history.ensureAccount(name);
  const manifest = { areas: [areaId], accounts: names.map(providerSubject => ({ providerSubject, accountId: ids[providerSubject] })) };
  const registry = new PodGroupRegistry({ store }), setups = new TrackerSetupStore({ store, authorize: () => false });
  const competitions = new Competitions({ store, podContentEraser: registry, podOwnershipEnabled: rehearsal });
  async function open(enabled = true, overrides = {}) {
    let verified = 0;
    const app = createRealtimeServer({ appEnv: 'test', autoRecoverRooms: false, accountHistory: history,
      accountVerifier: { verify: async token => { verified++; return { providerSubject: token }; } },
      competitions, competitionEraser: competitions, podContentPrivacy: { registry, setups },
      nearbyTestManifest: enabled ? manifest : undefined, communitySocialTestEnabled: enabled,
      podConversationEnabled: true, podFeedEnabled: true, ...overrides });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      app.closePrivateChallengeLive();
      app.server.closeAllConnections();
      await new Promise(resolve => app.server.close(resolve));
    });
    const request = (subject, path, input, method = input === undefined ? 'GET' : 'POST', headers) =>
      fetch('http://127.0.0.1:' + app.server.address().port + path, { method, signal: AbortSignal.timeout(5000),
        headers: { authorization: 'Bearer ' + subject, 'x-account-target': ids[subject],
          ...(input === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: JSON.stringify(input) });
    async function json(...args) {
      const response = await request(...args), data = await response.json();
      assert.equal(response.status, 200, JSON.stringify(data));
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return data;
    }
    async function snapshot(subject, operation, source = {}) {
      const result = await request(subject, social + operation, source, 'POST', { accept: 'text/event-stream' });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('content-type'), 'text/event-stream');
      const reader = result.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = '';
      async function frame() {
        while (!pending.includes('\n\n')) {
          const { value, done } = await reader.read();
          assert.equal(done, false);
          pending += value;
        }
        const end = pending.indexOf('\n\n'), row = JSON.parse(pending.slice(6, end));
        pending = pending.slice(end + 2);
        return row;
      }
      const payload = await frame();
      assert.equal(payload.targetAccountId, ids[subject]);
      return { ...payload.data, cancel: () => reader.cancel(), async retired() {
        assert.deepEqual(await frame(), { type: 'closed' });
        assert.equal((await reader.read()).done, true);
      } };
    }
    const mutate = async (subject, operation, input) => (await json(subject, social + operation, input)).data;
    async function offer() {
      const headers = { 'x-nearby-matching': '1' };
      for (const subject of ['alice', 'bob']) await json(subject, nearby + 'profile', { ...preferences, displayName: subject, areaId,
        expectedRevision: 0, introduction: '', discoverable: true, acceptChallenges: true,
        matching: { bracket: 3, pace: 7, consistency: 'medium' } }, 'PUT', headers);
      async function card(subject) {
        const [{ listingId, publicationRevision, choice }] = (await json(subject, nearby + 'browse', { areaId, preferences }, 'POST', headers)).data.players;
        return { target: { kind: 'player', areaId, listingId, publicationRevision }, choice };
      }
      for (const subject of ['alice', 'bob']) {
        const { target, choice: { revision, choiceVersion } } = await card(subject);
        await json(subject, nearby + 'interest', { target, revision, choiceVersion, interested: true }, 'POST', headers);
      }
      const { target, choice } = await card('alice');
      await mutate('alice', 'change', { action: 'offer', target, choiceToken: choice.choiceVersion, requestId: 'offer_friends' });
    }
    async function connect() {
      await offer();
      const incoming = await snapshot('bob', 'list');
      const [{ friendId, revision, status }] = incoming.friendships;
      assert.equal(status, 'incoming');
      const pending = await snapshot('bob', 'read');
      assert.ok(pending.posts.every(row => row.audience !== 'friends' || row.mine));
      await pending.cancel();
      await mutate('bob', 'change', { action: 'accept', friendId, revision, requestId: 'accept_friends' });
      await incoming.retired();
      return friendId;
    }
    return { request, json, mutate, snapshot, offer, connect, verified: () => verified };
  }
  return { ids, store, open, competitions, manifest, backing };
}

test('mounted social routes default off before auth, and reject out-of-cohort or unguarded reads', async t => {
  const f = await fixture(t), off = await f.open(false);
  for (const name of ['capability', 'list', 'read', 'change', 'publish', 'remove', 'make-private', 'save', 'follow', 'following', 'thread', 'discuss', 'review', 'report', 'queue', 'reviewer', 'decide', 'messages', 'inbox', 'send', 'receive', 'block', 'availability', 'set-availability',
    'weekly-schedule', 'set-weekly-schedule', 'deck-rating', 'mentions', 'set-mentions', 'planned-deck', 'planned-decks', 'message-permissions', 'message-permission', 'message-request', 'message-requests', 'message-report', 'message-reviewer', 'message-queue', 'message-review', 'message-reviewed']) {
    const response = await off.request('alice', social + name, name === 'capability' ? undefined : {});
    assert.equal(response.status, 404);
  }
  assert.equal(off.verified(), 0);
  const app = await f.open();
  assert.equal((await app.request('outsider', social + 'capability')).status, 403);
  assert.equal((await app.request('alice', social + 'read', {})).status, 400);
  assert.equal((await app.request('alice', social + 'publish', draft, 'POST', { 'x-account-target': f.ids.bob })).status, 409);
});

test('mounted social capability requires a current available account matching the exact cohort pair', async t => {
  const { open, ids, store } = await fixture(t), app = await open(), path = social + 'capability';
  const before = structuredClone(store.values);
  assert.deepEqual(await app.json('alice', path), { enabled: true, syntheticOnly: true });
  const mismatch = await app.request('alice', path, undefined, 'GET', { 'x-account-target': ids.bob });
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).error.code, 'ACCOUNT_TARGET_CHANGED');
  const missing = await fetch(mismatch.url, { headers: { authorization: 'Bearer alice' }, signal: AbortSignal.timeout(5000) });
  assert.equal(missing.status, 400);
  assert.deepEqual(store.values, before);

  // Simulate an account replacement while the original cohort is still loaded.
  const read = store.read.bind(store);
  store.read = async key => key.startsWith('account-history/subjects/') ? { accountId: ids.outsider } : read(key);
  assert.equal((await app.request('alice', path)).status, 409);
  assert.equal((await app.request('alice', path, undefined, 'GET', { 'x-account-target': ids.outsider })).status, 403);
  store.read = async key => key === 'account-history/accounts/' + ids.alice + '.json' ? null : read(key);
  assert.equal((await app.request('alice', path)).status, 409);
  assert.deepEqual(store.values, before);
});

test('mounted friend acceptance opens friends posts, and unfriend and author removal close active feeds', async t => {
  const f = await fixture(t), app = await f.open();
  const { post } = await app.mutate('alice', 'publish', draft);
  assert.equal(post.audience, 'friends');
  const friendId = await app.connect();
  const feed = await app.snapshot('bob', 'read');
  assert.deepEqual(feed.posts, [{ ...post, mine: false, friend: true, author: 'alice', authorRef: friendId }]);
  assert.equal((await app.request('bob', social + 'remove', { postId: post.postId })).status, 409);
  const friends = await app.snapshot('bob', 'list');
  const [{ revision }] = friends.friendships;
  await app.mutate('bob', 'change', { action: 'unfriend', friendId, revision, requestId: 'unfriend_request' });
  await Promise.all([feed.retired(), friends.retired()]);
  const empty = await app.snapshot('bob', 'read');
  assert.deepEqual(empty.posts, []);
  await empty.cancel();
  const published = await app.mutate('alice', 'publish', { createRequestId: 'public_post', text: 'Open seats', audience: 'public' });
  const publicFeed = await app.snapshot('bob', 'read');
  assert.deepEqual(publicFeed.posts.map(row => row.text), ['Open seats']);
  assert.match(publicFeed.posts[0].author, /^Player /);
  await app.mutate('alice', 'remove', { postId: published.post.postId });
  await publicFeed.retired();
});

test('disabling social still supports owner-only export and account deletion with active feed retirement', async t => {
  const f = await fixture(t), app = await f.open();
  const { post } = await app.mutate('alice', 'publish', draft);
  const privateRow = await app.mutate('alice', 'publish', { createRequestId: 'private_post', text: 'Only Alice', audience: 'only-me' });
  await app.connect();
  const feed = await app.snapshot('bob', 'read');
  assert.equal(feed.posts.length, 1);
  const off = await f.open(false);
  async function own(subject) {
    const receipt = await off.json(subject, '/api/account/export', undefined, 'GET', {
      accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
    });
    return captureAccountExportManifest(receipt, f.ids[subject]).export.preferences;
  }
  const alice = await own('alice'), bob = await own('bob');
  assert.deepEqual(new Set(alice.personalPosts.map(row => row.postId)), new Set([post.postId, privateRow.post.postId]));
  assert.equal(bob.personalPosts, undefined);
  assert.equal(bob.friendships[0].status, 'friends');
  assert.ok(!JSON.stringify(bob).includes(draft.text));
  const result = await off.request('alice', '/api/account', {
    targetAccountId: f.ids.alice, deletionId: '32345678-1234-1234-1234-123456789abc',
  }, 'DELETE');
  assert.equal(result.status, 204, await result.text());
  await feed.retired();
  assert.equal((await own('bob')).friendships, undefined);
  const stored = JSON.stringify([...f.store.values]);
  assert.ok(!stored.includes(draft.text) && !stored.includes(privateRow.post.text));
});

test('following grants public updates only and account cleanup removes the edge even with publication disabled', async t => {
  const f = await fixture(t), app = await f.open();
  await app.mutate('alice', 'publish', draft);
  await app.mutate('alice', 'publish', { createRequestId: 'public_post', text: 'Open seats', audience: 'public' });
  const before = await app.snapshot('bob', 'read');
  const [{ authorRef, postId }] = before.posts;
  await app.mutate('bob', 'follow', { action: 'follow', authorRef, postId, requestId: 'follow_request' });
  await before.retired();
  const after = await app.snapshot('bob', 'read');
  assert.deepEqual(after.posts.map(row => [row.text, row.following]), [['Open seats', true]]);
  const list = await app.snapshot('bob', 'following');
  assert.deepEqual(list.following.map(row => row.authorRef), [authorRef]);
  const off = await f.open(false);
  async function follows(subject) {
    const receipt = await off.json(subject, '/api/account/export', undefined, 'GET', {
      accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
    });
    return captureAccountExportManifest(receipt, f.ids[subject]).export.preferences.personalFollows;
  }
  assert.deepEqual(await follows('bob'), [{ authorRef }]);
  assert.equal(await follows('alice'), undefined);
  const result = await off.request('alice', '/api/account', {
    targetAccountId: f.ids.alice, deletionId: '32345678-1234-1234-1234-123456789abc',
  }, 'DELETE');
  assert.equal(result.status, 204, await result.text());
  await Promise.all([after.retired(), list.retired()]);
  assert.equal(await follows('bob'), undefined);
});

test('private saves retire only the viewer snapshot and export authorized references with the pilot off', async t => {
  const f = await fixture(t), app = await f.open(), off = await f.open(false);
  const own = async subject => {
    const receipt = await off.json(subject, '/api/account/export', undefined, 'GET', {
      accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
    });
    return captureAccountExportManifest(receipt, f.ids[subject]).export.preferences.personalSaves;
  };
  const { post } = await app.mutate('alice', 'publish', { ...draft, audience: 'public' });
  const privatePost = await app.mutate('alice', 'publish', { ...draft, audience: 'only-me', createRequestId: 'only_mine' });
  const before = await app.snapshot('bob', 'read');
  const [{ authorRef, postId }] = before.posts;
  const input = { action: 'save', authorRef, postId, requestId: 'save_public' };
  assert.equal((await off.request('bob', social + 'save', input)).status, 404);
  for (const change of [{ authorRef: post.authorRef }, { postId: privatePost.post.postId }]) {
    assert.equal((await app.request('bob', social + 'save', { ...input, ...change })).status, 409);
  }
  assert.equal((await app.request('bob', social + 'save', { ...input, text: 'injected' })).status, 400);
  const author = await app.snapshot('alice', 'read');
  assert.deepEqual(await app.mutate('bob', 'save', input), { saved: true });
  await before.retired();
  const after = await app.snapshot('bob', 'read');
  assert.deepEqual(after.posts, [{ ...before.posts[0], saved: true }]);
  assert.deepEqual(await own('bob'), [{ authorRef, postId }]);
  assert.equal(await own('alice'), undefined);
  const result = await off.request('alice', '/api/account', {
    targetAccountId: f.ids.alice, deletionId: '32345678-1234-1234-1234-123456789abc',
  }, 'DELETE');
  assert.equal(result.status, 204, await result.text());
  await Promise.all([after.retired(), author.retired()]);
  assert.equal(await own('bob'), undefined);
  const stored = JSON.stringify([...f.store.values].filter(([path]) => path.includes('personal-saves')));
  assert.ok(!stored.includes(postId) && !stored.includes(f.ids.alice));
});

test('renewed friendship never restores a private save from an earlier friendship', async t => {
  const f = await fixture(t), app = await f.open();
  const { post: { postId } } = await app.mutate('alice', 'publish', draft);
  const friendId = await app.connect();
  const save = { action: 'save', authorRef: friendId, postId, requestId: 'save_friends' };
  await app.mutate('bob', 'save', save);
  const feed = await app.snapshot('bob', 'read');
  assert.equal(feed.posts[0].saved, true);
  const list = await app.snapshot('bob', 'list');
  const [{ revision }] = list.friendships;
  await app.mutate('bob', 'change', { action: 'unfriend', friendId, revision, requestId: 'unfriend_request' });
  await Promise.all([list.retired(), feed.retired()]);
  assert.equal((await app.request('bob', social + 'save', save)).status, 409);
  const { data: { players: [{ listingId, publicationRevision, choice }] } } = await app.json('alice', nearby + 'browse',
    { areaId, preferences }, 'POST', { 'x-nearby-matching': '1' });
  const target = { kind: 'player', areaId, listingId, publicationRevision };
  await app.mutate('alice', 'change', { action: 'offer', target, choiceToken: choice.choiceVersion, requestId: 'offer_again' });
  const pending = await app.snapshot('bob', 'list');
  await app.mutate('bob', 'change', { action: 'accept', friendId, revision: pending.friendships[0].revision, requestId: 'accept_again' });
  await pending.retired();
  const reopened = await app.snapshot('bob', 'read');
  assert.equal(reopened.posts[0].postId, postId);
  assert.equal(reopened.posts[0].saved, undefined);
  assert.equal((await app.request('bob', social + 'save', save)).status, 409);
  await reopened.cancel();
});

test('mounted personal discussion rechecks current source, retires on mutations and exports each actor separately', async t => {
  const f = await fixture(t), app = await f.open(), off = await f.open(false);
  const { post } = await app.mutate('alice', 'publish', { ...draft, audience: 'public' });
  const feed = await app.snapshot('bob', 'read');
  const [{ postId, authorRef }] = feed.posts;
  await feed.cancel();
  const bob = { postId, authorRef }, alice = { postId, authorRef: post.authorRef };
  const request = (subject, input) => app.request(subject, social + 'discuss', input);
  assert.equal((await app.request('bob', social + 'thread', bob)).status, 400);
  assert.equal((await off.request('bob', social + 'discuss', bob)).status, 404);
  const first = await app.snapshot('alice', 'thread', alice);
  assert.deepEqual(first.post, post);
  assert.equal(first.liked, false);
  assert.equal(first.likes, 0);
  const reply = { ...bob, action: 'reply', text: 'Friday?', requestId: 'reply_first' };
  assert.equal((await request('bob', { ...reply, ...alice })).status, 409);
  assert.equal((await request('bob', { ...reply, actor: 'alice' })).status, 400);
  assert.deepEqual(await app.mutate('bob', 'discuss', reply), { saved: true });
  await first.retired();
  await app.mutate('bob', 'discuss', reply);
  const second = await app.snapshot('bob', 'thread', bob);
  assert.equal(second.replies.length, 1);
  assert.equal(second.replies[0].mine, true);
  const parentId = second.replies[0].replyId;
  await app.mutate('alice', 'discuss', { ...alice, action: 'reply', text: 'At six', requestId: 'reply_child', parentId });
  await second.retired();
  const third = await app.snapshot('bob', 'thread', bob);
  assert.equal(third.replies[1].parentId, parentId);
  assert.equal(third.replies[1].mine, false);
  assert.equal((await request('bob', { ...reply, requestId: 'nested_fail', parentId: third.replies[1].replyId })).status, 409);
  assert.equal((await request('alice', { ...alice, action: 'remove', replyId: parentId, requestId: 'bad_remove' })).status, 409);
  await app.mutate('bob', 'discuss', { ...bob, action: 'like', requestId: 'like_post' });
  await third.retired();
  const fourth = await app.snapshot('bob', 'thread', bob);
  assert.equal(fourth.liked, true);
  assert.equal(fourth.likes, 1);
  const receipt = await off.json('bob', '/api/account/export', undefined, 'GET', {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  });
  const owned = captureAccountExportManifest(receipt, f.ids.bob).export.preferences.personalDiscussion;
  assert.deepEqual(owned, [{ postId, liked: true, replies: [{ replyId: parentId, text: 'Friday?', createdAt: second.replies[0].createdAt }] }]);
  await app.mutate('bob', 'discuss', { ...bob, action: 'remove', replyId: parentId, requestId: 'real_remove' });
  await fourth.retired();
  const fifth = await app.snapshot('alice', 'thread', alice);
  assert.deepEqual(fifth.replies, []);
  assert.equal(fifth.liked, false);
  assert.equal(fifth.likes, 1);
  await app.mutate('alice', 'remove', { postId });
  await fifth.retired();
  assert.equal((await request('bob', reply)).status, 409);
  const stored = JSON.stringify([...f.store.values].filter(([path]) => path.includes('personal-discussion')));
  assert.ok(!stored.includes(draft.text) && !stored.includes('Friday?'));
});

test('unfriend retires the parent and participant snapshots and withdraws their replies and likes', async t => {
  const f = await fixture(t), app = await f.open();
  const { post } = await app.mutate('alice', 'publish', draft);
  const friendId = await app.connect();
  const bob = { postId: post.postId, authorRef: friendId }, alice = { postId: post.postId, authorRef: post.authorRef };
  await app.mutate('bob', 'discuss', { ...bob, action: 'reply', text: 'Friends reply', requestId: 'reply_friend' });
  const like = { ...bob, action: 'like', requestId: 'like_friend' };
  await app.mutate('bob', 'discuss', like);
  const owner = await app.snapshot('alice', 'thread', alice), participant = await app.snapshot('bob', 'thread', bob);
  assert.equal(owner.replies.length, 1);
  const list = await app.snapshot('bob', 'list');
  await app.mutate('bob', 'change', { action: 'unfriend', friendId, revision: list.friendships[0].revision, requestId: 'unfriend_request' });
  await Promise.all([owner.retired(), participant.retired(), list.retired()]);
  assert.equal((await app.request('bob', social + 'discuss', like)).status, 409);
  const reopened = await app.snapshot('alice', 'thread', alice);
  assert.deepEqual(reopened.replies, []);
  assert.equal(reopened.likes, 0);
  await reopened.cancel();
});

test('deleting a participant with social disabled retires the author thread and removes their replies', async t => {
  const f = await fixture(t), app = await f.open(), off = await f.open(false);
  const { post } = await app.mutate('alice', 'publish', { ...draft, audience: 'public' });
  const feed = await app.snapshot('bob', 'read');
  const [{ postId, authorRef }] = feed.posts;
  await feed.cancel();
  await app.mutate('bob', 'discuss', { postId, authorRef, action: 'reply', text: 'Erase this reply', requestId: 'erase_reply' });
  const source = { postId, authorRef: post.authorRef };
  const before = await app.snapshot('alice', 'thread', source);
  assert.equal(before.replies.length, 1);
  const result = await off.request('bob', '/api/account', {
    targetAccountId: f.ids.bob, deletionId: '32345678-1234-1234-1234-123456789abc',
  }, 'DELETE');
  assert.equal(result.status, 204, await result.text());
  await before.retired();
  const after = await app.snapshot('alice', 'thread', source);
  assert.deepEqual(after.post, post);
  assert.deepEqual(after.replies, []);
  await after.cancel();
  assert.ok(!JSON.stringify([...f.store.values]).includes('Erase this reply'));
});

test('voluntary post types survive feed and discussion without accepting linked private records', async t => {
  const f = await fixture(t), app = await f.open();
  for (const topic of ['deck', 'result', 'moment', 'achievement', 'game', 'invitation', 'advice', 'event']) {
    const body = { ...draft, topic, createRequestId: 'topic_' + topic };
    const { post } = await app.mutate('alice', 'publish', body);
    assert.equal(post.topic, topic);
    assert.equal(post.audience, 'friends');
    assert.equal((await app.request('alice', social + 'publish', { ...body, topic: 'advice' === topic ? 'event' : 'advice' })).status, 409);
  }
  const feed = await app.snapshot('alice', 'read');
  const { postId, authorRef } = feed.posts.find(post => post.topic === 'game');
  const discussion = await app.snapshot('alice', 'thread', { postId, authorRef });
  assert.equal(discussion.post.topic, 'game');
  await discussion.cancel();
  await feed.cancel();
  const peer = await app.snapshot('bob', 'read');
  assert.deepEqual(peer.posts, []);
  await peer.cancel();
  for (const extra of [{ topic: 'match' }, { topic: null }, { topic: 'deck', deckId: 'deck_private' }, { topic: 'game', roomCode: 'private' }]) {
    assert.equal((await app.request('alice', social + 'publish', { ...draft, ...extra })).status, 400);
  }
});

test('personal moderation restricts review to a granted third person and hides only the reported public item', async t => {
  const f = await fixture(t, ['reviewer']), app = await f.open();
  const grant = 'account-history/personal-report-grants-v1/' + f.ids.reviewer + '.json';
  await f.store.write(grant, { scope: 'personal-content', revision: 1, active: true });
  assert.equal((await app.mutate('bob', 'reviewer', {})).reviewer, false);
  assert.equal((await app.mutate('reviewer', 'reviewer', {})).reviewer, true);
  const publish = (text, createRequestId) => app.mutate('alice', 'publish', { audience: 'public', text, createRequestId, topic: 'game' });
  await publish('Keep visible', 'keep_visible');
  await publish('Reported content', 'hide_this_one');
  const feed = await app.snapshot('bob', 'read');
  const { authorRef, postId } = feed.posts.find(row => row.text === 'Reported content');
  const thread = await app.snapshot('bob', 'thread', { authorRef, postId });
  const report = { authorRef, postId, reason: 'spam', requestId: 'report_public_item' };
  assert.deepEqual(await app.mutate('bob', 'report', report), { saved: true });
  assert.ok([403, 409].includes((await app.request('bob', social + 'queue', { offset: 0 })).status));
  const queue = await app.mutate('reviewer', 'queue', { offset: 0 });
  assert.equal(queue.items.length, 1);
  assert.doesNotMatch(JSON.stringify(queue), /Reported content|Keep visible|alice|bob/);
  const { reportId } = queue.items[0];
  const context = await app.snapshot('reviewer', 'review', { reportId });
  assert.equal(context.item.text, 'Reported content');
  assert.equal(context.canHide, true);
  assert.ok(!JSON.stringify(context).includes('Keep visible'));
  const decide = { reportId, action: 'hide', requestId: 'hide_reported_item' };
  assert.deepEqual(await app.mutate('reviewer', 'decide', decide), { state: 'hidden' });
  await Promise.all([context.retired(), thread.retired(), feed.retired()]);
  assert.equal((await app.request('alice', social + 'make-private', { postId })).status, 409);
  const remaining = await app.snapshot('bob', 'read');
  assert.deepEqual(remaining.posts.map(row => row.text), ['Keep visible']);
  await remaining.cancel();
  const off = await f.open(false);
  const receipt = await off.json('alice', '/api/account/export', undefined, 'GET', {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  });
  assert.ok(captureAccountExportManifest(receipt, f.ids.alice).export.preferences.personalPosts.some(row => row.text === 'Reported content'));
});

test('a discussion block closes private views on both sides and removes Nearby eligibility without exposing account IDs', async t => {
  const f = await fixture(t), app = await f.open();
  await app.connect();
  const { post } = await app.mutate('alice', 'publish', draft);
  const alice = await app.snapshot('alice', 'list');
  const bob = await app.snapshot('bob', 'read');
  const [{ authorRef, postId }] = bob.posts;
  const thread = await app.snapshot('bob', 'thread', { authorRef, postId });
  assert.equal(postId, post.postId);
  assert.deepEqual(await app.mutate('bob', 'block', { authorRef, postId }), { blocked: true });
  await Promise.all([alice.retired(), bob.retired(), thread.retired()]);
  for (const name of ['alice', 'bob']) {
    const list = await app.snapshot(name, 'list');
    assert.deepEqual(list.friendships, []);
    await list.cancel();
    const results = await app.json(name, nearby + 'browse', { areaId, preferences }, 'POST', { 'x-nearby-matching': '1' });
    assert.deepEqual(results.data.players, []);
  }
  const after = await app.snapshot('bob', 'read');
  assert.deepEqual(after.posts, []);
  await after.cancel();
});

test('private conversation honors current receipt preferences and block while preserving participant history', async t => {
  const f = await fixture(t), app = await f.open();
  const otherRef = await app.connect();
  const friends = await app.snapshot('alice', 'list');
  const [{ friendId }] = friends.friendships;
  await friends.cancel();
  assert.equal((await app.request('alice', social + 'messages', { friendId: otherRef }, 'POST', { accept: 'text/event-stream' })).status, 409);
  const inbox = await app.snapshot('bob', 'inbox');
  assert.equal(inbox.receive, 'matches');
  const a = await app.snapshot('alice', 'messages', { friendId });
  assert.equal(a.canSend, true);
  const send = { friendId, sendToken: a.sendToken, text: 'Private Saturday plan', requestId: 'message_first' };
  assert.deepEqual(await app.mutate('alice', 'send', send), { saved: true });
  await Promise.all([a.retired(), inbox.retired()]);
  const b = await app.snapshot('bob', 'inbox');
  const [conversation] = b.conversations;
  assert.ok(conversation.friendId);
  assert.doesNotMatch(JSON.stringify(b), /Private Saturday plan/);
  const thread = await app.snapshot('bob', 'messages', { friendId: conversation.friendId });
  assert.deepEqual(thread.messages.map(row => [row.mine, row.text]), [[false, send.text]]);
  const current = await app.snapshot('alice', 'messages', { friendId });
  await app.mutate('bob', 'receive', { receive: 'off', revision: b.revision });
  await Promise.all([current.retired(), b.retired()]);
  await thread.cancel();
  const stale = await app.request('alice', social + 'send', { ...send, requestId: 'later_message', text: 'Do not send' });
  assert.equal(stale.status, 409);
  const off = await app.snapshot('alice', 'messages', { friendId });
  assert.equal(off.canSend, false);
  await app.mutate('alice', 'block', { friendId, sendToken: off.sendToken });
  await off.retired();
  const blocked = await app.snapshot('bob', 'messages', { friendId: conversation.friendId });
  assert.equal(blocked.canSend, false);
  assert.deepEqual(blocked.messages.map(row => row.text), [send.text]);
  await blocked.cancel();
  const disabled = await f.open(false);
  async function preferencesFor(subject) {
    const receipt = await disabled.json(subject, '/api/account/export', undefined, 'GET', {
      accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
    });
    return captureAccountExportManifest(receipt, f.ids[subject]).export.preferences;
  }
  assert.ok(JSON.stringify((await preferencesFor('alice')).personalMessages).includes(send.text));
  const bob = await preferencesFor('bob');
  assert.equal(bob.personalMessageReceive, 'off');
  assert.ok(!JSON.stringify(bob).includes(send.text));
  assert.ok(!JSON.stringify([...f.store.values]).includes('Do not send'));
});

test('temporary status preserves the mutual match but pauses new discovery and never publishes private slots', async t => {
  const f = await fixture(t, ['carol']), app = await f.open();
  await app.connect();
  const headers = { 'x-nearby-matching': '1' };
  await app.json('carol', nearby + 'profile', { ...preferences, displayName: 'carol', areaId,
    expectedRevision: 0, introduction: '', discoverable: true, acceptChallenges: true,
    matching: { bracket: 3, pace: 7, consistency: 'medium' } }, 'PUT', headers);
  async function browse(subject, status = true) {
    const { data } = await app.json(subject, nearby + 'browse', { areaId,
      preferences: { ...preferences, availability: ['sat-evening'] } }, 'POST', { ...headers, ...(status ? { 'x-community-availability': '1' } : {}) });
    return data.players.find(row => row.displayName === 'alice');
  }
  const before = await browse('carol');
  assert.ok(before);
  const body = { mode: 'unavailable', durationMinutes: 120, revision: 0 };
  const pause = await app.mutate('alice', 'set-availability', body);
  assert.equal(pause.mode, 'unavailable');
  assert.equal(await browse('carol'), undefined);
  assert.equal(await browse('carol', false), undefined);
  const held = await browse('bob');
  assert.equal(held.choice.state, 'matched');
  assert.equal(held.availabilityMode, 'unavailable');
  assert.equal(held.publicationRevision, before.publicationRevision);
  assert.doesNotMatch(JSON.stringify(held), /sat-evening|expiresAt|durationMinutes/);
  assert.equal((await app.request('carol', nearby + 'interest', {
    target: { kind: 'player', areaId, listingId: before.listingId, publicationRevision: before.publicationRevision },
    choiceVersion: before.choice.choiceVersion, revision: before.choice.revision, interested: true,
  }, 'POST', headers)).status, 409);
  await app.mutate('alice', 'set-availability', { mode: 'ready', durationMinutes: 120, revision: pause.revision });
  assert.equal((await browse('carol')).availabilityMode, 'ready');
  assert.equal((await browse('carol', false)).availabilityMode, undefined);
  assert.equal((await browse('bob')).choice.state, 'matched');
});

test('only the owner can load a private list and removing the My Decks entry retires and scrubs it with the pilot disabled', async t => {
  const f = await fixture(t), app = await f.open();
  const response = await app.request('alice', '/api/account/decks', { commanderName: 'Krenko', name: 'Goblins' });
  assert.equal(response.status, 201);
  const { deck: { deckId } } = await response.json();
  const text = 'Commander\n1 Krenko, Mob Boss\nDeck\n1 Ancient Tomb\n1 Sol Ring\n97 Mountain';
  const save = { deckId, revision: 0, action: 'save', text };
  assert.deepEqual(await app.mutate('alice', 'set-deck-list', save), { deckId, revision: 1 });
  const read = await app.snapshot('alice', 'deck-list', { deckId });
  assert.equal(read.text, text);
  const versions = await app.snapshot('alice', 'deck-versions');
  assert.deepEqual(versions.versions, [{ deckId, revision: 1, hasList: true, minimum: 4 }]);
  const other = await app.snapshot('bob', 'deck-versions');
  assert.deepEqual(other.versions, []);
  await other.cancel();
  assert.equal((await app.request('bob', social + 'deck-list', { deckId }, 'POST', { accept: 'text/event-stream' })).status, 409);
  assert.equal((await app.request('bob', social + 'set-deck-list', save)).status, 409);
  const disabled = await f.open(false);
  async function exported(subject) {
    const receipt = await disabled.json(subject, '/api/account/export', undefined, 'GET', {
      accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
    });
    return captureAccountExportManifest(receipt, f.ids[subject]).export.preferences.personalDeckLists;
  }
  assert.deepEqual(await exported('alice'), [{ deckId, revision: 1, text }]);
  assert.equal(await exported('bob'), undefined);
  const path = '/api/account/decks/' + deckId;
  assert.equal((await disabled.request('alice', path, { archived: true }, 'PATCH')).status, 200);
  await Promise.all([read.retired(), versions.retired()]);
  assert.equal((await disabled.request('alice', path, { archived: false }, 'PATCH')).status, 200);
  const restored = await app.snapshot('alice', 'deck-list', { deckId });
  assert.equal(restored.text, text);
  const deletion = await disabled.request('alice', path, undefined, 'DELETE');
  assert.equal(deletion.status, 204, await deletion.text());
  await restored.retired();
  assert.equal(await exported('alice'), undefined);
  assert.ok(!JSON.stringify([...f.store.values]).includes('Ancient Tomb'));
});

async function reportedMessage(t) {
  const f = await fixture(t, ['reviewer', 'moderator']), app = await f.open();
  await f.store.write('account-history/personal-report-grants-v1/' + f.ids.moderator + '.json',
    { scope: 'personal-content', revision: 1, active: true });
  await f.store.write('account-history/message-report-grants-v1/' + f.ids.reviewer + '.json',
    { scope: 'private-message', revision: 1, active: true });
  const aliceRef = await app.connect();
  const sender = await app.snapshot('bob', 'messages', { friendId: aliceRef });
  const send = (text, requestId) => app.mutate('bob', 'send', { friendId: aliceRef, sendToken: sender.sendToken, text, requestId });
  await send('Unrelated private message', 'first_private_message');
  await sender.retired();
  await send('Selected private message', 'second_private_message');
  const inbox = await app.snapshot('alice', 'inbox');
  const [{ friendId }] = inbox.conversations;
  await inbox.cancel();
  const recipient = await app.snapshot('alice', 'messages', { friendId });
  await app.mutate('alice', 'block', { friendId, sendToken: recipient.sendToken });
  await recipient.retired();
  const history = await app.snapshot('alice', 'messages', { friendId });
  assert.equal(history.canSend, false);
  assert.equal(history.messages.length, 2);
  const item = history.messages[1];
  await history.cancel();
  const report = { friendId, messageId: item.messageId, reason: 'harassment', requestId: 'report_private_message' };
  assert.deepEqual(await app.mutate('alice', 'message-report', report), { saved: true });
  const queue = await app.mutate('reviewer', 'message-queue', { offset: 0 });
  const reportId = queue.items[0]?.reportId;
  assert.match(reportId, /^message_report_[a-f0-9]{64}$/);
  assert.deepEqual(queue, { items: [{ reportId, reason: report.reason }], more: false });
  return { ...f, app, report, reportId, item, aliceRef };
}

test('mounted private message reports survive a block and require a separate third-party grant for just the selected message', async t => {
  const { app, report, reportId, item, aliceRef, store, ids } = await reportedMessage(t);
  const stream = { accept: 'text/event-stream' };
  assert.deepEqual(await app.mutate('moderator', 'reviewer', {}), { reviewer: true });
  assert.deepEqual(await app.mutate('moderator', 'message-reviewer', {}), { reviewer: false });
  assert.deepEqual(await app.mutate('reviewer', 'message-reviewer', {}), { reviewer: true });
  assert.deepEqual(await app.mutate('reviewer', 'reviewer', {}), { reviewer: false });
  assert.deepEqual(await app.mutate('moderator', 'queue', { offset: 0 }), { items: [], more: false });
  const receipt = { reportId, requestId: 'acknowledge_report' };
  async function denied(actor, operation, body, headers) {
    const response = await app.request(actor, social + operation, body, 'POST', headers);
    assert.ok([403, 409].includes(response.status), operation + ' returned ' + response.status);
    assert.doesNotMatch(await response.text(), /private message|acct_|message_report_|harassment/i);
  }
  await denied('moderator', 'message-queue', { offset: 0 });
  await denied('moderator', 'message-review', { reportId }, stream);
  await denied('moderator', 'message-reviewed', receipt);
  await denied('bob', 'message-report', { ...report, friendId: aliceRef });
  await denied('reviewer', 'messages', { friendId: report.friendId }, stream);
  assert.equal((await app.request('reviewer', social + 'message-review', { reportId })).status, 400);
  assert.equal((await app.request('alice', social + 'message-report', { ...report, text: 'Substituted text' })).status, 400);
  assert.deepEqual(await app.mutate('alice', 'message-report', report), { saved: true });
  for (const name of ['alice', 'bob']) {
    await store.write('account-history/message-report-grants-v1/' + ids[name] + '.json',
      { scope: 'private-message', revision: 1, active: true });
    assert.deepEqual(await app.mutate(name, 'message-queue', { offset: 0 }), { items: [], more: false });
    await denied(name, 'message-review', { reportId }, stream);
  }
  const context = await app.snapshot('reviewer', 'message-review', { reportId });
  const { cancel, retired, ...data } = context;
  const exported = await app.json('reviewer', '/api/account/export', undefined, 'GET', {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  });
  assert.doesNotMatch(JSON.stringify(exported), /Selected private message|Unrelated private message|message_report_/);
  assert.deepEqual(data, { reportId, reason: report.reason, item: { text: item.text, createdAt: item.createdAt } });
  assert.deepEqual(await app.mutate('reviewer', 'message-reviewed', receipt), { state: 'reviewed' });
  await context.retired();
  assert.deepEqual(await app.mutate('reviewer', 'message-queue', { offset: 0 }), { items: [], more: false });
  await denied('reviewer', 'message-review', { reportId }, stream);
  const retained = await app.snapshot('alice', 'messages', { friendId: report.friendId });
  assert.deepEqual(retained.messages.map(row => row.text), ['Unrelated private message', 'Selected private message']);
  await retained.cancel();
});

test('mounted private message review retires when the participant erases their account with social disabled', async t => {
  const f = await reportedMessage(t);
  const context = await f.app.snapshot('reviewer', 'message-review', { reportId: f.reportId });
  assert.equal(context.item.text, f.item.text);
  const disabled = await f.open(false);
  const result = await disabled.request('bob', '/api/account', {
    targetAccountId: f.ids.bob, deletionId: '32345678-1234-1234-1234-123456789abc',
  }, 'DELETE');
  assert.equal(result.status, 204, await result.text());
  await context.retired();
  assert.deepEqual(await f.app.mutate('reviewer', 'message-queue', { offset: 0 }), { items: [], more: false });
  assert.doesNotMatch(JSON.stringify([...f.store.values]), /Selected private message|Unrelated private message/);
});

test('Pod contact requires consent, grants no deck access and retires the open thread on leaving', async t => {
  const { ids, competitions, open } = await fixture(t);
  const pod = await competitions.createPod(ids.alice, { name: 'Private Pod', displayName: 'A' });
  const invite = await competitions.invite(ids.alice, 'pod', pod.id);
  const joined = await competitions.joinPod(ids.bob, invite.token, { displayName: 'B' });
  const app = await open();
  const request = { action: 'request', podId: pod.id, memberId: joined.me, version: joined.version, requestId: 'ask_alice' };
  assert.equal((await app.request('alice', social + 'message-request', { ...request, text: 'Not yet' })).status, 400);
  assert.deepEqual(await app.mutate('alice', 'message-request', request), { saved: true });
  const pending = await app.snapshot('bob', 'message-requests');
  const [{ friendId, revision, status, displayName }] = pending.requests;
  assert.equal(status, 'incoming');
  assert.equal(displayName, 'A');
  const source = { friendId };
  const stream = { accept: 'text/event-stream' };
  assert.equal((await app.request('bob', social + 'messages', source, 'POST', stream)).status, 409);
  await app.mutate('bob', 'message-request', { action: 'accept', friendId, revision, requestId: 'accept_bob' });
  await pending.retired();
  const deck = await app.snapshot('bob', 'deck-shares', source);
  assert.equal(deck.canShare, false);
  await deck.cancel();
  const current = await app.snapshot('bob', 'messages', source);
  assert.equal(current.canSend, true);
  const send = { friendId, sendToken: current.sendToken, requestId: 'send_bob', text: 'Confirmed' };
  await app.mutate('bob', 'send', send);
  await current.retired();
  const live = await app.snapshot('bob', 'messages', source);
  await competitions.podMemberAction(ids.bob, pod.id, { action: 'leave' });
  await live.retired();
  assert.equal((await app.request('bob', social + 'send', { ...send, requestId: 'send_old' })).status, 409);
  const history = await app.snapshot('bob', 'messages', source);
  assert.equal(history.canSend, false);
  assert.deepEqual(history.messages.map(row => row.text), ['Confirmed']);
  await history.cancel();
});

const publicOriginal = { createRequestId: 'original_public', text: 'Original public text', audience: 'public' };
const shareDraft = sharedPostId => ({ createRequestId: 'my_comment', text: 'My own comment', audience: 'public', sharedPostId });

test('mounted make-private replaces a friends post only for its author and never recreates a deleted replacement', async t => {
  const f = await fixture(t), app = await f.open();
  await app.connect();
  const body = { ...draft, topic: 'game' };
  const { post } = await app.mutate('alice', 'publish', body);
  const original = { postId: post.postId };
  const before = await app.snapshot('bob', 'read');
  assert.equal(before.posts[0].postId, post.postId);
  assert.equal((await app.request('bob', social + 'make-private', original)).status, 409);
  assert.equal((await app.request('alice', social + 'make-private', original, 'POST', { 'x-account-target': f.ids.bob })).status, 409);
  assert.equal((await app.request('alice', social + 'make-private', { ...original, audience: 'public' })).status, 400);
  const makePrivate = () => app.mutate('alice', 'make-private', original);
  assert.deepEqual(await makePrivate(), { saved: true });
  await before.retired();
  assert.deepEqual(await makePrivate(), { saved: true });
  assert.equal((await app.request('alice', social + 'publish', body)).status, 409);
  const after = await app.snapshot('bob', 'read'), mine = await app.snapshot('alice', 'read');
  assert.deepEqual(after.posts, []);
  const [{ postId }] = mine.posts;
  assert.notEqual(postId, post.postId);
  assert.deepEqual(mine.posts, [{ ...post, postId, audience: 'only-me' }]);
  await Promise.all([after.cancel(), mine.cancel()]);
  assert.equal((await app.request('alice', social + 'make-private', { postId })).status, 409);
  await app.mutate('alice', 'remove', { postId });
  assert.deepEqual(await makePrivate(), { saved: true });
  const final = await app.snapshot('alice', 'read');
  assert.deepEqual(final.posts, []);
  await final.cancel();
});

test('mounted make-private retires public attribution, reports and nested threads while retaining withdrawal of own replies', async t => {
  const f = await fixture(t, ['reviewer']), app = await f.open();
  await f.store.write('account-history/personal-report-grants-v1/' + f.ids.reviewer + '.json',
    { scope: 'personal-content', revision: 1, active: true });
  const { post } = await app.mutate('alice', 'publish', publicOriginal);
  const { postId } = post, owner = { postId, authorRef: post.authorRef };
  const initial = await app.snapshot('bob', 'read');
  const source = { postId, authorRef: initial.posts[0].authorRef };
  await initial.cancel();
  await app.mutate('bob', 'discuss', { ...source, action: 'reply', text: 'Parent', requestId: 'public_parent' });
  const parent = await app.snapshot('alice', 'thread', owner);
  const parentId = parent.replies[0].replyId;
  await parent.cancel();
  await app.mutate('alice', 'discuss', { ...owner, action: 'reply', parentId, text: 'Child', requestId: 'public_child' });
  await app.mutate('bob', 'save', { ...source, action: 'save', requestId: 'save_original' });
  const { post: note } = await app.mutate('bob', 'publish', shareDraft(postId));
  const report = { ...source, reason: 'spam', requestId: 'original_report' };
  await app.mutate('bob', 'report', report);
  const { items: [{ reportId }] } = await app.mutate('reviewer', 'queue', { offset: 0 });
  const review = await app.snapshot('reviewer', 'review', { reportId });
  assert.equal(review.item.text, post.text);
  const feed = await app.snapshot('bob', 'read'), thread = await app.snapshot('bob', 'thread', source);
  assert.equal(feed.posts.find(row => row.postId === note.postId).sharedFrom.postId, postId);
  assert.equal(feed.posts.find(row => row.postId === postId).saved, true);
  assert.equal(thread.replies[1].parentId, parentId);
  assert.deepEqual(await app.mutate('alice', 'make-private', { postId }), { saved: true });
  await Promise.all([feed.retired(), thread.retired(), review.retired()]);
  const after = await app.snapshot('bob', 'read');
  assert.deepEqual(after.posts, [{ ...note, sharedFrom: null }]);
  await after.cancel();
  const retired = await app.snapshot('reviewer', 'review', { reportId });
  assert.equal(retired.item, null);
  assert.equal(retired.canHide, false);
  assert.equal(retired.canDecline, true);
  await retired.cancel();
  const mine = await app.snapshot('alice', 'read');
  const replacement = mine.posts.find(row => row.mine);
  assert.notEqual(replacement.postId, postId);
  assert.equal(replacement.audience, 'only-me');
  await mine.cancel();
  const fresh = await app.snapshot('alice', 'thread', { ...owner, postId: replacement.postId });
  assert.deepEqual(fresh.replies, []);
  await fresh.cancel();
  for (const id of [postId, replacement.postId]) {
    const target = { ...source, postId: id };
    assert.equal((await app.request('bob', social + 'thread', target, 'POST', { accept: 'text/event-stream' })).status, 409);
    assert.equal((await app.request('bob', social + 'discuss', { ...target, action: 'reply', parentId,
      text: 'Delayed', requestId: 'late_public_reply' })).status, 409);
    assert.equal((await app.request('bob', social + 'report', { ...report, ...target, requestId: 'late_report' })).status, 409);
  }
  for (const [actor, text] of [['bob', 'Parent'], ['alice', 'Child']]) {
    const [{ token, text: retained }] = (await app.mutate(actor, 'my-responses', { offset: 0 })).items;
    assert.equal(retained, text);
    assert.deepEqual(await app.mutate(actor, 'withdraw-response', { token, requestId: 'withdraw_' + actor }), { saved: true });
    assert.deepEqual((await app.mutate(actor, 'my-responses', { offset: 0 })).items, []);
  }
});

test('mounted personal shares require public originals, preserve the new audience and never copy into a thread or receipt', async t => {
  const f = await fixture(t, ['carol']), app = await f.open();
  await app.connect();
  for (const audience of ['friends', 'only-me']) {
    const { post } = await app.mutate('alice', 'publish', { ...draft, audience, createRequestId: 'private_' + audience });
    const rejected = await app.request('bob', social + 'publish', shareDraft(post.postId));
    assert.ok([403, 409].includes(rejected.status));
    assert.ok(!(await rejected.text()).includes(post.postId));
  }
  const { post: original } = await app.mutate('alice', 'publish', publicOriginal);
  const body = { ...shareDraft(original.postId), audience: 'friends', topic: 'game' };
  const { post } = await app.mutate('bob', 'publish', body);
  assert.deepEqual(await app.mutate('bob', 'publish', body), { post });
  assert.equal(post.audience, 'friends');
  assert.equal(post.text, body.text);
  assert.ok(!JSON.stringify(post).includes(original.postId));
  assert.doesNotMatch(JSON.stringify(post), /sharedFrom|sharedPostId|Original public text|acct_/);
  const owner = await app.snapshot('alice', 'read');
  const comment = owner.posts.find(row => row.postId === post.postId);
  assert.deepEqual(comment.sharedFrom, { postId: original.postId, author: 'You', authorRef: original.authorRef });
  await owner.cancel();
  const thread = await app.snapshot('alice', 'thread', { postId: post.postId, authorRef: comment.authorRef });
  assert.ok(!JSON.stringify(thread).includes(original.postId));
  assert.doesNotMatch(JSON.stringify(thread), /sharedFrom|sharedPostId|Original public text|acct_/);
  await thread.cancel();
  const other = await app.snapshot('carol', 'read');
  assert.deepEqual(other.posts.map(row => row.postId), [original.postId]);
  await other.cancel();
  const { post: visible } = await app.mutate('alice', 'publish', shareDraft(original.postId));
  assert.ok([403, 409].includes((await app.request('carol', social + 'publish', shareDraft(visible.postId))).status));
  assert.equal((await app.request('bob', social + 'publish', { ...body, sharedPostId: visible.postId })).status, 409);
});

test('mounted personal shares revoke attribution for a blocked viewer and for everyone after moderation hides the original', async t => {
  const f = await fixture(t, ['carol', 'reviewer']), app = await f.open();
  await f.store.write('account-history/personal-report-grants-v1/' + f.ids.reviewer + '.json',
    { scope: 'personal-content', revision: 1, active: true });
  const { post: original } = await app.mutate('alice', 'publish', publicOriginal);
  const { post } = await app.mutate('bob', 'publish', shareDraft(original.postId));
  const before = await app.snapshot('carol', 'read');
  const { postId, authorRef, author } = before.posts.find(item => item.postId === original.postId);
  assert.deepEqual(before.posts.find(item => item.postId === post.postId).sharedFrom, { postId, authorRef, author });
  await app.mutate('carol', 'block', { postId, authorRef });
  await before.retired();
  async function unavailable(viewer) {
    const feed = await app.snapshot(viewer, 'read');
    assert.equal(feed.posts.length, 1);
    assert.equal(feed.posts[0].postId, post.postId);
    assert.equal(feed.posts[0].sharedFrom, null);
    assert.ok(!JSON.stringify(feed).includes(original.postId));
    assert.doesNotMatch(JSON.stringify(feed), /Original public text|sharedPostId|acct_/);
    await feed.cancel();
  }
  await unavailable('carol');
  const sharer = await app.snapshot('bob', 'read');
  const source = sharer.posts.find(item => item.postId === original.postId);
  assert.equal(sharer.posts.find(item => item.postId === post.postId).sharedFrom.authorRef, source.authorRef);
  await app.mutate('bob', 'report', { postId, authorRef: source.authorRef, reason: 'spam', requestId: 'report_original' });
  const { items: [{ reportId }] } = await app.mutate('reviewer', 'queue', { offset: 0 });
  await app.mutate('reviewer', 'decide', { reportId, action: 'hide', requestId: 'hide_original' });
  await sharer.retired();
  await unavailable('bob');
  await unavailable('reviewer');
});

test('mounted personal shares retire on source deletion even when the original is outside the latest feed page', async t => {
  const f = await fixture(t, ['carol', 'dave']), app = await f.open();
  const { post: original } = await app.mutate('alice', 'publish', publicOriginal);
  for (let i = 0; i < 32; i++) {
    await app.mutate(i < 16 ? 'carol' : 'dave', 'publish', { ...publicOriginal, text: 'Another post', createRequestId: 'another_post_' + i });
  }
  const { post } = await app.mutate('bob', 'publish', shareDraft(original.postId));
  const before = await app.snapshot('bob', 'read');
  assert.ok(!before.posts.some(item => item.postId === original.postId));
  assert.equal(before.posts.find(item => item.postId === post.postId).sharedFrom.postId, original.postId);
  await app.mutate('alice', 'remove', { postId: original.postId });
  await before.retired();
  const after = await app.snapshot('bob', 'read');
  assert.equal(after.posts.find(item => item.postId === post.postId).sharedFrom, null);
  assert.ok(!JSON.stringify(after).includes(original.postId));
  await after.cancel();
});

test('mounted personal shares remove the link for third parties on a source-author block and omit pointers from export', async t => {
  const f = await fixture(t, ['carol']), app = await f.open();
  const { post: original } = await app.mutate('alice', 'publish', publicOriginal);
  const { post } = await app.mutate('bob', 'publish', shareDraft(original.postId));
  const before = await app.snapshot('carol', 'read');
  assert.equal(before.posts.find(item => item.postId === post.postId).sharedFrom.postId, original.postId);
  const alice = await app.snapshot('alice', 'read');
  const { authorRef, postId } = alice.posts.find(item => item.postId === post.postId);
  await alice.cancel();
  await app.mutate('alice', 'block', { authorRef, postId });
  await before.retired();
  const after = await app.snapshot('carol', 'read');
  assert.ok(after.posts.some(item => item.postId === original.postId));
  assert.equal(after.posts.find(item => item.postId === post.postId).sharedFrom, null);
  await after.cancel();
  const receipt = await app.json('bob', '/api/account/export', undefined, 'GET', {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  });
  const { personalPosts } = captureAccountExportManifest(receipt, f.ids.bob).export.preferences;
  assert.deepEqual(personalPosts, [post]);
  assert.ok(!JSON.stringify(receipt).includes(original.postId));
});

async function confirmedMeetup(t) {
  const { open, ids, competitions } = await fixture(t), app = await open();
  const pod = await competitions.createPod(ids.alice, { name: 'Private table', displayName: 'Organizer' });
  const invite = await competitions.invite(ids.alice, 'pod', pod.id);
  const joined = await competitions.joinPod(ids.bob, invite.token, { displayName: 'Member' });
  const base = '/api/competitions/pods/' + pod.id + '/conversation/';
  const created = await app.request('alice', base + 'entries', {
    targetAccountId: ids.alice, kind: 'meetup', createRequestId: 'planned_decks_fixture',
    content: { title: 'Friday', startsAt: 1900000000000, timeZone: 'America/Los_Angeles',
      place: { kind: 'public-venue', label: 'Shop' }, status: 'scheduled' },
  });
  const payload = await created.json();
  assert.equal(created.status, 201, JSON.stringify(payload));
  const plan = { podId: pod.id, postId: payload.data.entry.id };
  const attendance = base + 'plans/' + plan.postId + '/attendance/';
  const seat = (subject, operation, termsRevision, expectedVersion, extra = {}) =>
    app.json(subject, attendance + 'change', { targetAccountId: ids[subject], operation, termsRevision, expectedVersion,
      requestId: 'planned_seat_' + operation, ...extra });
  const unavailable = async () => {
    const response = await app.request('bob', social + 'planned-decks', plan, 'POST', { accept: 'text/event-stream' });
    assert.equal(response.status, 409);
    assert.doesNotMatch(await response.text(), /Private table|Organizer|Logistics|Member|Veyran/);
  };
  await seat('alice', 'configure', 0, 0, { capacity: 8, logistics: 'Logistics' });
  await seat('bob', 'request', 1, 0);
  await unavailable();
  await seat('alice', 'confirm', 1, 1, { memberId: joined.me });
  return { app, ids, open, plan, seat, unavailable };
}

test('mounted planned decks require a confirmed seat, retire on withdrawal and allow clearing the retained owner declaration', async t => {
  const { app, ids, open, plan, seat, unavailable } = await confirmedMeetup(t);
  const host = await app.snapshot('alice', 'planned-decks', plan);
  assert.deepEqual(host.others, []);
  assert.equal(host.unknown, 1);
  assert.equal(host.own, null);
  const guest = await app.snapshot('bob', 'planned-decks', plan);
  assert.equal(guest.revision, 0);
  const deck = { commander: 'Veyran', bracket: 3, pace: 8, consistency: 'medium', earliest: 6, combo: 'incidental', disruption: [] };
  const input = { ...plan, deck, revision: 0, token: guest.token };
  assert.deepEqual(await app.mutate('bob', 'planned-deck', input), { saved: true });
  await Promise.all([host.retired(), guest.retired()]);
  const visible = await app.snapshot('alice', 'planned-decks', plan);
  const own = await app.snapshot('bob', 'planned-decks', plan);
  assert.deepEqual(own.own, deck);
  assert.equal(visible.unknown, 0);
  assert.deepEqual(visible.others, [deck]);
  assert.deepEqual(Object.keys(visible).sort(), ['cancel', 'others', 'own', 'retired', 'revision', 'token', 'unknown']);
  assert.doesNotMatch(JSON.stringify(visible), /acct_|member_|Logistics|Organizer|Member/);
  assert.notEqual(visible.token, guest.token);
  await seat('bob', 'withdraw', 1, 2);
  await Promise.all([visible.retired(), own.retired()]);
  await unavailable();
  const after = await app.snapshot('alice', 'planned-decks', plan);
  assert.deepEqual(after.others, []);
  assert.equal(after.unknown, 0);
  await after.cancel();
  assert.equal((await app.request('bob', social + 'planned-deck', input)).status, 409);
  const mine = await app.snapshot('bob', 'planned-decks', { mine: true });
  assert.deepEqual(mine.declarations, [{ ...input, revision: 1 }]);
  const off = await open(false);
  const exported = await off.json('bob', '/api/account/export', undefined, 'GET', {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  });
  assert.deepEqual(captureAccountExportManifest(exported, ids.bob).export.preferences.plannedDecks,
    [{ ...plan, revision: 1, deck }]);
  const clear = { ...mine.declarations[0], deck: null };
  assert.deepEqual(await app.mutate('bob', 'planned-deck', clear), { saved: true });
  await mine.retired();
  const cleared = await app.snapshot('bob', 'planned-decks', { mine: true });
  assert.deepEqual(cleared.declarations, []);
  await cleared.cancel();
});

test('mounted public chat invitations require consent, revoke live sending and retain reportable history', async t => {
  const f = await fixture(t), app = await f.open();
  await app.mutate('alice', 'publish', { createRequestId: 'public_invite', text: 'Join us', audience: 'public' });
  const feed = await app.snapshot('bob', 'read');
  const [{ authorRef: friendId, postId }] = feed.posts;
  await feed.cancel();
  const invite = { action: 'invite', friendId, postId, requestId: 'invite_author' };
  const stream = { accept: 'text/event-stream' };
  assert.equal((await app.request('bob', social + 'message-permission', { ...invite, text: 'Unwanted' })).status, 400);
  await app.mutate('bob', 'message-permission', invite);
  const pending = await app.snapshot('alice', 'message-permissions');
  assert.equal(pending.permissions.length, 1);
  const [{ status, revision }] = pending.permissions;
  assert.equal(status, 'incoming');
  const aliceRef = pending.permissions[0].friendId;
  assert.notEqual(aliceRef, friendId);
  assert.doesNotMatch(JSON.stringify(pending), /acct_|personal_post_|Join us/);
  for (const subject of ['bob', 'alice']) {
    assert.equal((await app.request(subject, social + 'messages', { friendId: subject === 'alice' ? aliceRef : friendId }, 'POST', stream)).status, 409);
  }
  await app.mutate('alice', 'message-permission', { action: 'accept', friendId: aliceRef, revision, requestId: 'accept_bob' });
  await pending.retired();
  const accepted = await app.snapshot('alice', 'message-permissions');
  assert.equal(accepted.permissions[0].status, 'accepted');
  const conversation = await app.snapshot('bob', 'messages', { friendId });
  assert.equal(conversation.canSend, true);
  const send = { friendId, sendToken: conversation.sendToken, requestId: 'send_bob', text: 'See you soon' };
  await app.mutate('bob', 'send', send);
  await conversation.retired();
  const live = await app.snapshot('bob', 'messages', { friendId });
  const disabled = await f.open(false);
  const receipt = await disabled.json('alice', '/api/account/export', undefined, 'GET', {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  });
  const { messagePermissions } = captureAccountExportManifest(receipt, f.ids.alice).export.preferences;
  assert.equal(messagePermissions[0].friendId, aliceRef);
  assert.ok(!JSON.stringify(messagePermissions).includes(postId));
  await app.mutate('alice', 'message-permission', { action: 'remove', friendId: aliceRef,
    revision: accepted.permissions[0].revision, requestId: 'remove_chat' });
  await live.retired();
  await accepted.retired();
  assert.equal((await app.request('bob', social + 'send', { ...send, requestId: 'send_stale', sendToken: live.sendToken })).status, 409);
  const retained = await app.snapshot('alice', 'messages', { friendId: aliceRef });
  assert.equal(retained.canSend, false);
  assert.equal(retained.messages[0].text, send.text);
  await retained.cancel();
});

async function personalMentionFixture(t) {
  const f = await fixture(t, ['carol']), app = await f.open();
  const friendId = await app.connect();
  const { post } = await app.mutate('alice', 'publish', { ...draft, audience: 'public' });
  const source = { postId: post.postId, authorRef: post.authorRef };
  const sender = { postId: post.postId, authorRef: friendId };
  const reply = { ...sender, action: 'reply', mentionAuthor: true, text: 'Private mention fixture', requestId: 'mention_reply' };
  const settings = (enabled, revision) => app.mutate('alice', 'set-mentions', { enabled, revision });
  async function read(subject = 'alice') {
    const { cancel, retired, ...data } = await app.snapshot(subject, 'mentions');
    return { data, cancel, retired };
  }
  return { ...f, app, source, sender, friendId, reply, settings, read };
}

test('mounted personal mentions default off, bind the owner session and never deliver skipped requests later', async t => {
  const { app, ids, open, source, reply, settings, read } = await personalMentionFixture(t);
  const stream = { accept: 'text/event-stream' };
  assert.equal((await app.request('alice', social + 'mentions', {})).status, 400);
  assert.equal((await app.request('bob', social + 'mentions', {}, 'POST', { ...stream, 'x-account-target': ids.alice })).status, 409);
  assert.equal((await app.request('alice', social + 'mentions', { accountId: ids.bob }, 'POST', stream)).status, 400);
  const initial = await read();
  assert.deepEqual(initial.data, { enabled: false, revision: 0, mentions: [] });
  assert.deepEqual(await app.mutate('bob', 'discuss', reply), { saved: true });
  assert.deepEqual(await settings(true, 0), { saved: true });
  await initial.retired();
  assert.equal((await app.request('alice', social + 'set-mentions', { enabled: false, revision: 0 })).status, 409);
  assert.deepEqual(await app.mutate('bob', 'discuss', reply), { saved: true });
  const publicRows = await app.snapshot('carol', 'read');
  const stranger = publicRows.posts.find(row => row.postId === source.postId);
  await publicRows.cancel();
  assert.deepEqual(await app.mutate('carol', 'discuss', { ...reply, authorRef: stranger.authorRef }), { saved: true });
  assert.deepEqual(await app.mutate('alice', 'discuss', { ...reply, ...source }), { saved: true });
  const thread = await app.snapshot('alice', 'thread', source);
  assert.equal(thread.replies.length, 3);
  assert.doesNotMatch(JSON.stringify(thread), /mentionAuthor|mentionRevision|mentionSettings/);
  await thread.cancel();
  const after = await read();
  assert.deepEqual(after.data, { enabled: true, revision: 1, mentions: [] });
  await after.cancel();
  const off = await open(false);
  const receipt = await off.json('alice', '/api/account/export', undefined, 'GET', {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  });
  assert.deepEqual(captureAccountExportManifest(receipt, ids.alice).export.preferences.personalMentionSettings,
    { enabled: true, revision: 1 });
});

test('mounted personal mentions contain only newest-first root-owner pointers and retire on reply or source removal', async t => {
  const { app, source, sender, reply, settings, read } = await personalMentionFixture(t);
  await settings(true, 0);
  for (const actor of ['bob', 'carol']) await app.mutate(actor, 'set-mentions', { enabled: true, revision: 0 });
  assert.deepEqual(await app.mutate('bob', 'discuss', reply), { saved: true });
  await app.mutate('bob', 'discuss', reply);
  const regular = { ...sender, action: 'reply', text: 'Ordinary reply', requestId: 'plain_reply' };
  await app.mutate('bob', 'discuss', regular);
  await app.mutate('bob', 'discuss', { ...reply, text: 'Second mention fixture', requestId: 'second_mention' });
  const thread = await app.snapshot('alice', 'thread', source);
  assert.equal(thread.replies.length, 3);
  const expected = thread.replies.filter(row => row.text !== regular.text).reverse().map(({ replyId, author, createdAt }) =>
    ({ ...source, replyId, author, createdAt }));
  assert.doesNotMatch(JSON.stringify(thread), /mentionAuthor|mentionRevision|mentionSettings/);
  await thread.cancel();
  for (const patch of [{ mentionAuthor: false }, { parentId: 'invalid' }, { accountId: 'acct_alice' }]) {
    assert.equal((await app.request('bob', social + 'discuss', { ...reply, requestId: 'bad_mention', ...patch })).status, 400);
  }
  for (const actor of ['bob', 'carol']) {
    const other = await read(actor);
    assert.deepEqual(other.data, { enabled: true, revision: 1, mentions: [] });
    await other.cancel();
  }
  await app.mutate('bob', 'discuss', { ...reply, text: 'Nested mention', requestId: 'nested_mention', parentId: expected[0].replyId });
  const nested = await app.snapshot('alice', 'thread', source);
  const { replyId, author, createdAt } = nested.replies.find(row => row.parentId === expected[0].replyId);
  await nested.cancel();
  const received = await read();
  assert.deepEqual(received.data, { enabled: true, revision: 1, mentions: [{ ...source, replyId, author, createdAt }, ...expected] });
  await app.mutate('bob', 'discuss', { ...sender, action: 'remove', replyId: expected[0].replyId, requestId: 'remove_mention' });
  await received.retired();
  const remaining = await read();
  assert.deepEqual(remaining.data.mentions, [expected[1]]);
  await app.mutate('alice', 'remove', { postId: source.postId });
  await remaining.retired();
  const removed = await read();
  assert.deepEqual(removed.data.mentions, []);
  await removed.cancel();
});

test('mounted personal mentions retire on loss of friendship even when the public thread remains available', async t => {
  const { app, friendId, source, reply, settings, read } = await personalMentionFixture(t);
  await settings(true, 0);
  await app.mutate('bob', 'discuss', reply);
  const live = await read();
  assert.equal(live.data.mentions.length, 1);
  const list = await app.snapshot('bob', 'list');
  await app.mutate('bob', 'change', { action: 'unfriend', friendId, revision: list.friendships[0].revision, requestId: 'unfriend_mentions' });
  await Promise.all([live.retired(), list.retired()]);
  const after = await read();
  assert.deepEqual(after.data.mentions, []);
  await after.cancel();
  const publicThread = await app.snapshot('alice', 'thread', source);
  assert.equal(publicThread.replies.length, 1);
  await publicThread.cancel();
});

test('mounted personal mentions clear on mute and a later opt-in cannot restore old references', async t => {
  const { app, reply, settings, read } = await personalMentionFixture(t);
  await settings(true, 0);
  await app.mutate('bob', 'discuss', reply);
  const current = await read();
  assert.equal(current.data.mentions.length, 1);
  await settings(false, 1);
  await current.retired();
  const muted = await read();
  assert.deepEqual(muted.data, { enabled: false, revision: 2, mentions: [] });
  await settings(true, 2);
  await muted.retired();
  await app.mutate('bob', 'discuss', reply);
  const reopened = await read();
  assert.deepEqual(reopened.data, { enabled: true, revision: 3, mentions: [] });
  await reopened.cancel();
});

test('mounted personal mentions reject a pending snapshot when a mute races the settings read', async t => {
  const { app, store, reply, settings } = await personalMentionFixture(t);
  await settings(true, 0);
  await app.mutate('bob', 'discuss', reply);
  const read = store.read.bind(store);
  let muted = false;
  store.read = async key => {
    const row = await read(key);
    if (!muted && key.startsWith('account-history/personal-mentions-v1/') && row?.enabled) {
      muted = true;
      await settings(false, 1);
    }
    return row;
  };
  const pending = await app.request('alice', social + 'mentions', {}, 'POST', { accept: 'text/event-stream' });
  assert.equal(muted, true);
  assert.ok([403, 409].includes(pending.status), 'pending snapshot returned ' + pending.status);
  assert.doesNotMatch(await pending.text(), /personal_post_|replyId|mention fixture/);
});

test('mounted personal mentions return only the newest 50 references across posts', async t => {
  const { app, friendId, settings, open, read } = await personalMentionFixture(t);
  await settings(true, 0);
  const expected = [];
  let sender;
  for (let i = 0; i < 13; i++) {
    // Use fresh local server windows to stay below the per-minute write budget.
    if (i % 4 === 0) sender = await open();
    const { post: { postId, authorRef } } = await app.mutate('alice', 'publish', { ...draft, createRequestId: 'mention_page_' + i });
    for (let j = 0; j < 4; j++) {
      await sender.mutate('bob', 'discuss', { postId, authorRef: friendId, action: 'reply', mentionAuthor: true,
        text: 'Friends-only reply', requestId: 'mention_item_' + i + '_' + j });
    }
    const thread = await app.snapshot('alice', 'thread', { postId, authorRef });
    expected.push(...thread.replies.map(({ replyId, author, createdAt }) => ({ postId, authorRef, replyId, author, createdAt })));
    await thread.cancel();
  }
  assert.equal(expected.length, 52);
  expected.sort((a, b) => b.createdAt - a.createdAt || a.replyId.localeCompare(b.replyId));
  const latest = await read();
  assert.deepEqual(latest.data.mentions, expected.slice(0, 50));
  await latest.cancel();
});

test('mounted planned decks keep private list links owner-only and stop showing a changed source until explicitly selected again', async t => {
  const { app, plan } = await confirmedMeetup(t);
  const created = await app.request('bob', '/api/account/decks', { commanderName: 'Krenko, Mob Boss', name: 'Private library name' });
  assert.equal(created.status, 201);
  const { deck: { deckId } } = await created.json();
  const text = 'Commander\n1 Krenko, Mob Boss\nDeck\n1 Sol Ring\n98 Mountain';
  const save = { action: 'save', deckId, revision: 0, text };
  assert.deepEqual(await app.mutate('bob', 'set-deck-list', save), { deckId, revision: 1 });
  const listSource = { deckId, revision: 1 };
  const deck = { commander: 'Krenko, Mob Boss', bracket: 3, pace: 7, consistency: 'medium', earliest: 4, combo: 'none', disruption: [] };
  const ownerView = () => app.snapshot('bob', 'planned-decks', plan);
  const peerView = () => app.snapshot('alice', 'planned-decks', plan);
  const change = ({ revision, token }) => ({ ...plan, token, revision, deck });
  const before = await ownerView(), host = await peerView();
  assert.equal((await app.request('alice', social + 'planned-deck', { ...change(host), listSource })).status, 409);
  assert.equal((await app.request('bob', social + 'planned-deck', { ...change(before), listSource: { ...listSource, text } })).status, 400);
  assert.deepEqual(await app.mutate('bob', 'planned-deck', { ...change(before), listSource }), { saved: true });
  await Promise.all([before.retired(), host.retired()]);
  const linked = await ownerView();
  assert.equal(linked.ownLinked, true);
  assert.deepEqual(linked.own, deck);
  const edited = { ...deck, pace: 8 };
  assert.deepEqual(await app.mutate('bob', 'planned-deck', { ...change(linked), deck: edited }), { saved: true });
  await linked.retired();
  const current = await ownerView(), peer = await peerView();
  assert.equal(current.ownLinked, true);
  assert.deepEqual(current.own, edited);
  assert.deepEqual(peer.others, [edited]);
  assert.equal(peer.unknown, 0);
  assert.deepEqual(Object.keys(peer).sort(), ['cancel', 'others', 'own', 'retired', 'revision', 'token', 'unknown']);
  assert.doesNotMatch(JSON.stringify([peer, current]), /deckId|listSource|Private library name|Sol Ring|Mountain|acct_|member_/);
  assert.ok(!JSON.stringify([peer, current]).includes(deckId));
  assert.deepEqual(await app.mutate('bob', 'set-deck-list', { ...save, revision: 1, text: text.replace('Sol Ring', 'Arcane Signet') }),
    { deckId, revision: 2 });
  await Promise.all([current.retired(), peer.retired()]);
  const stale = await ownerView(), after = await peerView();
  assert.equal(stale.own, null);
  assert.equal(Object.hasOwn(stale, 'ownLinked'), false);
  assert.equal(stale.revision, current.revision);
  assert.notEqual(stale.token, current.token);
  assert.deepEqual(after.others, []);
  assert.equal(after.unknown, 1);
  assert.doesNotMatch(JSON.stringify([stale, after]), /Krenko|Arcane Signet|deckId|listSource|ownLinked/);
  await Promise.all([stale.cancel(), after.cancel()]);
  assert.equal((await app.request('bob', social + 'planned-deck', change(current))).status, 409);
  assert.equal((await app.request('bob', social + 'planned-deck', { ...change(stale), listSource })).status, 409);
  const mine = await app.snapshot('bob', 'planned-decks', { mine: true });
  assert.deepEqual(mine.declarations, [{ ...change(current), deck: edited }]);
  assert.deepEqual(await app.mutate('bob', 'planned-deck', { ...mine.declarations[0], deck: null }), { saved: true });
  await mine.retired();
  const cleared = await app.snapshot('bob', 'planned-decks', { mine: true });
  assert.deepEqual(cleared.declarations, []);
  await cleared.cancel();
  const list = await app.snapshot('bob', 'deck-list', { deckId });
  assert.equal(list.revision, 2);
  assert.match(list.text, /Arcane Signet/);
  await list.cancel();
});

test('mounted private weekly schedules synchronize across sessions without changing Nearby listings or temporary status', async t => {
  const f = await fixture(t), first = await f.open(), second = await f.open();
  await first.connect();
  const read = (app, subject = 'alice') => app.mutate(subject, 'weekly-schedule', {});
  const save = (app, revision, slots) => app.mutate('alice', 'set-weekly-schedule', { revision, slots });
  const empty = { revision: 0, slots: null };
  assert.deepEqual(await read(first), empty);
  assert.deepEqual(await read(second), empty);
  const headers = { 'x-nearby-matching': '1' };
  const profile = () => second.json('alice', nearby + 'profile', undefined, 'GET', headers);
  const browse = () => first.json('bob', nearby + 'browse', { areaId, preferences }, 'POST',
    { ...headers, 'x-community-availability': '1' });
  const temporary = await first.mutate('alice', 'set-availability', { mode: 'ready', durationMinutes: 120, revision: 0 });
  const ownBefore = await profile(), publicBefore = await browse();
  assert.equal(publicBefore.data.players[0].availabilityMode, 'ready');
  const slots = ['mon-morning', 'wed-evening', 'sat-afternoon'];
  assert.deepEqual(await save(first, 0, [...slots].reverse()), { revision: 1, slots });
  assert.deepEqual(await save(first, 0, slots), { revision: 1, slots });
  assert.deepEqual(await read(second), { revision: 1, slots });
  assert.deepEqual(await read(second, 'bob'), empty);
  const stale = await second.request('alice', social + 'set-weekly-schedule', { revision: 0, slots: [] });
  assert.equal(stale.status, 409);
  assert.doesNotMatch(await stale.text(), /mon-morning|wed-evening|sat-afternoon/);
  assert.deepEqual(await read(first), { revision: 1, slots });
  for (const [op, input] of [['weekly-schedule', {}], ['set-weekly-schedule', { revision: 1, slots: [] }]]) {
    const mismatch = await second.request('bob', social + op, input, 'POST', { 'x-account-target': f.ids.alice });
    assert.equal(mismatch.status, 409);
    assert.doesNotMatch(await mismatch.text(), /mon-morning|wed-evening|sat-afternoon/);
  }
  assert.deepEqual(await profile(), ownBefore);
  assert.deepEqual(await browse(), publicBefore);
  const current = await second.mutate('alice', 'availability', {});
  assert.equal(current.mode, temporary.mode);
  assert.equal(current.expiresAt, temporary.expiresAt);
  assert.equal(current.revision, temporary.revision);
  await second.mutate('alice', 'set-availability', { mode: 'unavailable', durationMinutes: 60, revision: current.revision });
  assert.deepEqual(await read(first), { revision: 1, slots });
  assert.doesNotMatch(JSON.stringify(await browse()), /mon-morning|wed-evening|sat-afternoon/);
  assert.deepEqual(await save(second, 1, []), { revision: 2, slots: [] });
  assert.deepEqual(await read(first), { revision: 2, slots: [] });
});

test('mounted weekly schedule rejects malformed input, exports only owner choices, clears and erases with pilot disabled', async t => {
  const f = await fixture(t), app = await f.open(), off = await f.open(false);
  const exported = async subject => {
    const receipt = await off.json(subject, '/api/account/export', undefined, 'GET', {
      accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
    });
    return captureAccountExportManifest(receipt, f.ids[subject]).export.preferences.personalWeeklySchedule;
  };
  const change = (revision, slots) => app.mutate('alice', 'set-weekly-schedule', { revision, slots });
  assert.equal(await exported('alice'), undefined);
  assert.equal((await app.request('alice', social + 'weekly-schedule', { accountId: f.ids.bob })).status, 400);
  assert.equal((await app.request('outsider', social + 'weekly-schedule', {})).status, 403);
  for (const invalid of [{ slots: ['fri-evening', 'fri-evening'] }, { slots: ['midnight'] }, { slots: 'fri-evening' },
    { slots: [null] }, { revision: -1 }, { revision: 1.5 }, { location: 'private place' }, { user: 'bob' }]) {
    const response = await app.request('alice', social + 'set-weekly-schedule', { revision: 0, slots: [], ...invalid });
    assert.equal(response.status, 400);
  }
  const any = await change(0, []);
  assert.deepEqual(any, { revision: 1, slots: [] });
  assert.deepEqual(await exported('alice'), any);
  assert.deepEqual(await change(1, null), { revision: 2, slots: null });
  assert.deepEqual(await app.mutate('alice', 'weekly-schedule', {}), { revision: 2, slots: null });
  assert.equal(await exported('alice'), undefined);
  const slots = ['tue-afternoon', 'sun-evening'];
  assert.deepEqual(await change(2, slots), { revision: 3, slots });
  assert.deepEqual(await exported('alice'), { revision: 3, slots });
  assert.equal(await exported('bob'), undefined);
  assert.match(JSON.stringify([...f.store.values]), /tue-afternoon/);
  const erased = await off.request('alice', '/api/account', {
    targetAccountId: f.ids.alice, deletionId: '32345678-1234-1234-1234-123456789abc',
  }, 'DELETE');
  assert.equal(erased.status, 204, await erased.text());
  assert.doesNotMatch(JSON.stringify([...f.store.values]), /tue-afternoon|sun-evening/);
});

async function pendingCountsFixture(t) {
  const { MeetupInvitationBlocks } = await import('../src/meetup-invitation-blocks.js');
  const { ids, store, open, competitions } = await fixture(t, ['carol', 'dave']);
  const app = await open();
  await app.offer();
  const pod = await competitions.createPod(ids.dave, { name: 'Private Pod', displayName: 'Dave' });
  const invite = await competitions.invite(ids.dave, 'pod', pod.id);
  const joined = await competitions.joinPod(ids.bob, invite.token, { displayName: 'Bob' });
  await app.mutate('dave', 'message-request', { action: 'request', podId: pod.id, memberId: joined.me,
    version: joined.version, requestId: 'pending_request' });
  await app.mutate('bob', 'publish', { createRequestId: 'pending_post', text: 'Public post', audience: 'public' });
  const feed = await app.snapshot('carol', 'read');
  const [{ authorRef, postId }] = feed.posts;
  await feed.cancel();
  await app.mutate('carol', 'message-permission', { action: 'invite', friendId: authorRef, postId, requestId: 'pending_permission' });
  const kinds = ['friends', 'requests', 'permissions'];
  const summary = async (subject = 'bob', selected = kinds) => {
    const receipt = await app.json(subject, social + 'pending', { kinds: selected });
    assert.deepEqual(Object.keys(receipt).sort(), ['data', 'targetAccountId']);
    assert.equal(receipt.targetAccountId, ids[subject]);
    return receipt.data;
  };
  return { app, ids, store, kinds, summary, competitions, pod, postId, blocks: new MeetupInvitationBlocks(store) };
}

test('mounted pending counts recheck only positive contributors and skip zero categories', async t => {
  const { store, summary, kinds, app } = await pendingCountsFixture(t);
  const read = store.read.bind(store), paths = [];
  store.read = key => { paths.push(key); return read(key); };
  const pairs = ['/friend-pairs-v1/', '/pod-message-requests-v1/', '/message-permissions-v1/'];
  for (const viewer of ['bob', 'alice']) {
    for (const requested of [...kinds.map(kind => [kind]), kinds]) {
      paths.length = 0;
      const { counts } = await summary(viewer, requested);
      const positive = viewer === 'bob';
      const expected = requested.map(kind => [kind, positive ? 1 : 0]);
      assert.deepEqual(counts, Object.fromEntries(expected));
      const pairReads = pairs.map(folder => paths.filter(key => key.includes(folder)).length);
      assert.deepEqual(pairReads, kinds.map(kind => !requested.includes(kind) ? 0 : positive ? 2 : Number(kind === 'friends')));
      assert.ok(paths.length <= (positive ? 84 : 12));
    }
  }
  // A positive category can also contain outgoing records. Only the
  // incoming contributor should have its pair read twice.
  await app.mutate('dave', 'publish', { createRequestId: 'other_public', text: 'Second post', audience: 'public' });
  const feed = await app.snapshot('bob', 'read');
  const { authorRef, postId } = feed.posts.find(post => !post.mine);
  await feed.cancel();
  await app.mutate('bob', 'message-permission', { action: 'invite', friendId: authorRef, postId, requestId: 'other_invite' });
  paths.length = 0;
  assert.deepEqual(await summary('bob', ['permissions']), { counts: { permissions: 1 } });
  const reads = paths.filter(key => key.includes('/message-permissions-v1/'));
  assert.equal(reads.length, 3);
  assert.equal(new Set(reads).size, 2);
});

test('mounted pending counts return only selected incoming totals without subscriptions, transcript reads or writes', async t => {
  const { store, summary, app, kinds } = await pendingCountsFixture(t);
  const before = structuredClone(store.values), read = store.read.bind(store), paths = [];
  store.read = key => { paths.push(key); return read(key); };
  assert.deepEqual(await summary(), { counts: { friends: 1, requests: 1, permissions: 1 } });
  for (const sender of ['alice', 'carol', 'dave']) {
    assert.deepEqual(await summary(sender), { counts: { friends: 0, requests: 0, permissions: 0 } });
  }
  const folders = { friends: '/friend-pairs-v1/', requests: '/pod-message-requests-v1/', permissions: '/message-permissions-v1/' };
  for (const kind of kinds) {
    paths.length = 0;
    assert.deepEqual(await summary('bob', [kind]), { counts: { [kind]: 1 } });
    for (const other of kinds) assert.equal(paths.some(key => key.includes(folders[other])), kind === other);
    assert.ok(paths.every(key => !key.includes('/personal-messages-v1/') && !key.includes('nearby-profiles')));
  }
  const response = await app.request('bob', social + 'pending', { kinds }, 'POST', { accept: 'text/event-stream' });
  assert.match(response.headers.get('content-type'), /application\/json/);
  assert.deepEqual((await response.json()).data, { counts: { friends: 1, requests: 1, permissions: 1 } });
  assert.deepEqual(store.values, before);
  for (const [operation, list, key] of [['change', 'list', 'friendships'], ['message-request', 'message-requests', 'requests'],
    ['message-permission', 'message-permissions', 'permissions']]) {
    const snapshot = await app.snapshot('bob', list);
    const [{ friendId, revision }] = snapshot[key];
    await snapshot.cancel();
    await app.mutate('bob', operation, { action: 'accept', friendId, revision, requestId: 'pending_accept_' + key });
  }
  assert.deepEqual(await summary(), { counts: { friends: 0, requests: 0, permissions: 0 } });
});

test('mounted pending counts drop stale permissions, departed Pod seats and blocked offers', async t => {
  const { summary, app, ids, competitions, pod, postId, blocks } = await pendingCountsFixture(t);
  await app.mutate('bob', 'remove', { postId });
  assert.deepEqual(await summary(), { counts: { friends: 1, requests: 1, permissions: 0 } });
  await competitions.podMemberAction(ids.bob, pod.id, { action: 'leave' });
  assert.deepEqual(await summary(), { counts: { friends: 1, requests: 0, permissions: 0 } });
  await blocks.block(ids.alice, ids.bob, 'Bob');
  assert.deepEqual(await summary(), { counts: { friends: 0, requests: 0, permissions: 0 } });
});

test('mounted pending counts guard earlier categories until final account confirmation and honor receive policy', async t => {
  const { store, app, ids, blocks, summary, kinds } = await pendingCountsFixture(t);
  const read = store.read.bind(store);
  let blocked = false;
  store.read = async key => {
    if (!blocked && key.includes('/pod-message-requests-v1/')) {
      blocked = true;
      await blocks.block(ids.bob, ids.alice, 'Alice');
    }
    return read(key);
  };
  const response = await app.request('bob', social + 'pending', { kinds });
  assert.equal(blocked, true);
  assert.equal(response.status, 409);
  assert.doesNotMatch(await response.text(), /counts|acct_|Dave/);
  await app.mutate('bob', 'receive', { receive: 'off', revision: 0 });
  assert.deepEqual(await summary(), { counts: { friends: 0, requests: 0, permissions: 0 } });
});

test('mounted pending counts reject a remote withdrawal or block while later categories are read', async t => {
  const { createCommunitySocial } = await import('../src/community-social-http.js');
  const { createNearbyDiscovery } = await import('../src/community-nearby-service.js');
  const { ids, app, store, competitions, postId } = await pendingCountsFixture(t);
  // Separate process-local guards, same persisted values. Remote writes cannot
  // retire the observer's pending checks through the in-memory hooks.
  const writer = new MemoryAccountHistoryStore();
  writer.values = store.values;
  const accountHistory = new AccountHistory({ store: writer });
  const accounts = ['alice', 'bob', 'carol', 'dave'].map(providerSubject => ({ providerSubject, accountId: ids[providerSubject] }));
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { areas: [areaId], accounts } });
  const remote = createCommunitySocial(discovery, Date.now, competitions);
  const read = store.read.bind(store);
  async function race(kind, next, path, change) {
    let changed = false;
    store.read = async key => {
      if (!changed && key.includes(path)) {
        changed = true;
        await change();
      }
      return read(key);
    };
    const response = await app.request('bob', social + 'pending', { kinds: [kind, next] });
    store.read = read;
    assert.equal(changed, true);
    assert.equal(response.status, 409);
    assert.doesNotMatch(await response.text(), /counts|acct_|Dave/);
  }
  await race('friends', 'requests', '/pod-message-requests-v1/', () => discovery.blocks.block(ids.alice, ids.bob, 'Bob'));
  await race('permissions', 'requests', '/pod-message-requests-v1/', () => remote.posts.remove('bob', ids.bob, { postId }));
  await race('requests', 'friends', '/friend-pairs-v1/', () => discovery.blocks.block(ids.bob, ids.dave, 'Dave'));
});

test('mounted pending counts require the social pilot, current target and exact requested categories', async t => {
  const { ids, open } = await fixture(t), off = await open(false), app = await open();
  const route = social + 'pending', body = { kinds: ['friends'] };
  assert.equal((await off.request('alice', route, body)).status, 404);
  assert.equal(off.verified(), 0);
  assert.equal((await app.request('outsider', route, body)).status, 403);
  assert.equal((await app.request('alice', route, body, 'POST', { 'x-account-target': ids.bob })).status, 409);
  for (const bad of [{}, { kinds: [] }, { kinds: 'friends' }, { kinds: ['friends', 'friends'] },
    { kinds: ['inbox'] }, { kinds: ['__proto__'] }, { ...body, target: ids.bob }]) {
    assert.equal((await app.request('alice', route, bad)).status, 400);
  }
});

test('local rehearsal requires fictional areas and explicit scope, retains cleanup after the switch closes', async t => {
  const f = await fixture(t, [], true);
  const podId = 'pod_test', planId = 'plan_' + 'a'.repeat(64);
  const scope = { ...f.manifest, pods: [podId], plans: [{ podId, planId }] };
  const opts = { appEnv: 'staging', nearbyStagingCohort: scope, communitySocialRehearsal: 'on' };
  for (const change of [{ appEnv: 'production' }, { communitySocialRehearsal: undefined },
    { nearbyStagingCohort: { ...scope, areas: ['us-or-salem'] } },
    { nearbyStagingCohort: { ...scope, plans: [] } }, { podFeedEnabled: false }, { podConversationEnabled: false }]) {
    const denied = await f.open(true, { ...opts, ...change });
    assert.equal((await denied.request('alice', social + 'capability')).status, 404);
    assert.equal(denied.verified(), 0);
  }
  const app = await f.open(false, opts);
  assert.equal((await app.json('alice', social + 'capability')).syntheticOnly, true);
  assert.equal((await app.request('outsider', social + 'capability')).status, 403);
  await app.mutate('alice', 'publish', draft);
  const off = await f.open(false, { appEnv: 'staging', communitySocialRehearsal: 'privacy',
    podConversationEnabled: false, podFeedEnabled: false });
  assert.equal((await off.request('alice', social + 'publish', draft)).status, 404);
  const receipt = await off.json('alice', '/api/account/export', undefined, 'GET', {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  });
  assert.equal(captureAccountExportManifest(receipt, f.ids.alice).export.preferences.personalPosts[0].text, draft.text);
  const result = await off.request('alice', '/api/account', {
    targetAccountId: f.ids.alice, deletionId: '32345678-1234-1234-1234-123456789abc',
  }, 'DELETE');
  assert.equal(result.status, 204, await result.text());
  assert.ok([...f.backing.values.keys()].every(key => key.startsWith('staging/')));
  assert.ok(!JSON.stringify([...f.backing.values]).includes(draft.text));
});

test('mounted owner responses withdraw a parent and retire the thread and mentions without authorizing other players', async t => {
  const { app, ids, open, reply, settings, source } = await personalMentionFixture(t);
  await settings(true, 0);
  await app.mutate('bob', 'discuss', reply);
  const mentions = await app.snapshot('alice', 'mentions');
  assert.equal(mentions.mentions.length, 1);
  const { replyId } = mentions.mentions[0];
  await app.mutate('alice', 'discuss', { ...source, action: 'reply', text: 'Child', parentId: replyId, requestId: 'child_reply' });
  const thread = await app.snapshot('alice', 'thread', source);
  assert.equal(thread.replies.length, 2);
  const list = { offset: 0 }, mine = await app.mutate('bob', 'my-responses', list);
  const [{ token }] = mine.items;
  const remove = { token, requestId: 'withdraw_parent' };
  assert.equal((await app.request('bob', social + 'my-responses', { ...list, postId: source.postId })).status, 400);
  assert.equal((await app.request('bob', social + 'withdraw-response', { ...remove, replyId })).status, 400);
  assert.equal((await app.request('bob', social + 'withdraw-response', remove, 'POST', { 'x-account-target': ids.alice })).status, 409);
  assert.equal((await app.request('alice', social + 'withdraw-response', remove)).status, 409);
  const off = await open(false);
  assert.equal((await off.request('bob', social + 'my-responses', list)).status, 404);
  assert.equal((await off.request('bob', social + 'withdraw-response', remove)).status, 404);
  assert.deepEqual(await app.mutate('bob', 'withdraw-response', remove), { saved: true });
  await Promise.all([thread.retired(), mentions.retired()]);
  const refreshed = await app.snapshot('alice', 'thread', source);
  assert.deepEqual(refreshed.replies, []);
  await refreshed.cancel();
  const [child] = (await app.mutate('alice', 'my-responses', list)).items;
  assert.equal(child.text, 'Child');
  assert.deepEqual(await app.mutate('alice', 'withdraw-response', { token: child.token, requestId: 'withdraw_child' }), { saved: true });
});

test('deck rating uses only current owner text and discards results after an edit or account change', async t => {
  const f = await fixture(t), history = new AccountHistory({ store: f.store });
  const { deckId } = await history.createDeck(f.ids.alice, { name: 'Private', commanderName: 'Talrand' });
  const seen = [], point = { deckId, revision: 1 }, path = social + 'deck-rating';
  const rating = { schema: 1, reason: 'size' };
  let hook;
  const worker = await f.open(true, { deckRating: async text => {
    seen.push(text);
    await hook?.();
    return rating;
  } });
  const edit = await f.open();
  await edit.mutate('alice', 'set-deck-list', { deckId, action: 'save', revision: 0, text: '1 Sol Ring\r\n1 Island' });
  const before = structuredClone(f.store.values);
  assert.deepEqual(await edit.mutate('alice', 'deck-rating', point), { ...point, rating: null });
  for (const invalid of [{ ...point, text: '1 Island' }, { ...point, revision: 0 }, { deckId }])
    assert.equal((await worker.request('alice', path, invalid)).status, 400);
  assert.equal((await worker.request('bob', path, point)).status, 409);
  assert.equal((await worker.request('alice', path, { ...point, revision: 2 })).status, 409);
  assert.equal((await worker.request('outsider', path, point)).status, 403);
  for (const [session, header] of [[worker, '1'], [edit, null]]) {
    const res = await session.request('alice', social + 'deck-list', { deckId }, 'POST', { accept: 'text/event-stream' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-fivefold-rating'), header);
    await res.body.cancel();
  }
  assert.deepEqual(seen, []);
  const read = f.store.read.bind(f.store);
  let reads = 0;
  f.store.read = (...args) => { reads++; return read(...args); };
  await worker.mutate('alice', 'deck-observation', point);
  const baseline = reads;
  reads = 0;
  assert.deepEqual(await worker.json('alice', path, point), { targetAccountId: f.ids.alice, data: { ...point, rating } });
  assert.ok(baseline > 0);
  assert.equal(reads, baseline);
  f.store.read = read;
  assert.deepEqual(seen, ['1 Sol Ring\n1 Island']);
  assert.deepEqual(f.store.values, before);
  hook = () => edit.mutate('alice', 'set-deck-list', { ...point, action: 'save', text: '2 Island' });
  assert.equal((await worker.request('alice', path, point)).status, 409);
  hook = async () => {
    const result = await edit.request('alice', '/api/account', { targetAccountId: f.ids.alice,
      deletionId: '42345678-1234-1234-1234-123456789abc' }, 'DELETE');
    assert.equal(result.status, 204);
  };
  assert.equal((await worker.request('alice', path, { deckId, revision: 2 })).status, 409);
  assert.deepEqual(seen, ['1 Sol Ring\n1 Island', '1 Sol Ring\n1 Island', '2 Island']);
  assert.equal(await history.isAccountAvailable(f.ids.alice), false);
});
