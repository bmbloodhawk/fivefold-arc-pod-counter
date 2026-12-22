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

async function fixture(t, { matched = true } = {}) {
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
    return { request, json, snapshot, reads, store, competitions, ids, openStreams: () => openStreams };
  }
  const writer = await start(), observer = await start();
  const headers = { 'x-nearby-matching': '1' };
  for (const name of Object.keys(ids)) await writer.json(name, nearby + 'profile', {
    ...preferences, areaId, displayName: name, introduction: '', acceptChallenges: true,
    discoverable: true, expectedRevision: 0, matching: { bracket: 3, pace: 7, consistency: 'medium' },
  }, 'PUT', headers);
  if (matched) for (const name of Object.keys(ids)) {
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

// Return the observer's already fetched row only after a separate server has
// committed the withdrawal. No local invalidation is shared between servers.
async function expectRetiredFirstRead(observer, operation, input, matches, withdraw, ids) {
  const read = observer.store.read;
  let changed = false;
  observer.store.read = async path => {
    const row = await read(path);
    if (!changed && matches(path, row)) {
      changed = true;
      await withdraw();
    }
    return row;
  };
  const result = await observer.request('bob', social + operation, input, 'POST', { accept: 'text/event-stream' });
  assert.equal(changed, true);
  if (result.ok) await result.body.cancel();
  assert.equal(result.status, 409);
  const error = await result.text();
  assert.doesNotMatch(error, /Original text|Attribution text|Parent text|Nested text|sharedFrom|authorRef/);
  for (const id of ids) assert.equal(error.includes(id), false);
}

for (const filter of ['Saved', 'Mine']) {
  test('initial personal feed fails closed on remote removal of ' +
    (filter === 'Saved' ? 'a saved post' : 'an attributed original'), async t => {
    const { writer, observer, bob } = await fixture(t, { matched: false });
    const { postId } = (await writer.json('alice', social + 'publish', {
      audience: 'public', text: 'Original text', createRequestId: 'first_source',
    })).data.post;
    if (filter === 'Saved') await writer.json('bob', social + 'save', {
      action: 'save', postId, authorRef: bob.friendId, requestId: 'save_source',
    });
    else await writer.json('bob', social + 'publish', {
      sharedPostId: postId, audience: 'public', text: 'Attribution text', createRequestId: 'share_source',
    });
    const initial = await writer.snapshot('bob', 'read', { filter });
    assert.equal(initial.data.posts.length, 1);
    if (filter === 'Saved') assert.equal(initial.data.posts[0].saved, true);
    else assert.equal(initial.data.posts[0].sharedFrom.postId, postId);
    await initial.cancel();
    await expectRetiredFirstRead(observer, 'read', { filter },
      (path, row) => path.includes('/personal-posts-v1/') && row?.posts?.[postId],
      () => writer.json('alice', social + 'remove', { postId }), [postId, bob.friendId]);
    const fresh = await observer.snapshot('bob', 'read', { filter });
    if (filter === 'Saved') assert.deepEqual(fresh.data.posts, []);
    else assert.equal(fresh.data.posts[0].sharedFrom, null);
    await fresh.cancel();
  });
}

test('initial nested thread fails closed on remote removal of the parent reply', async t => {
  const { writer, observer, bob } = await fixture(t, { matched: false });
  const { postId, authorRef } = (await writer.json('alice', social + 'publish', {
    audience: 'public', text: 'Original text', createRequestId: 'thread_source',
  })).data.post;
  const reader = { postId, authorRef: bob.friendId };
  await writer.json('alice', social + 'discuss', { postId, authorRef, action: 'reply',
    requestId: 'first_parent', text: 'Parent text' });
  const parent = await writer.snapshot('bob', 'thread', reader);
  const parentId = parent.data.replies[0].replyId;
  await parent.cancel();
  await writer.json('bob', social + 'discuss', { ...reader, action: 'reply', parentId,
    requestId: 'first_nested', text: 'Nested text' });
  const initial = await writer.snapshot('bob', 'thread', reader);
  const child = initial.data.replies[1];
  assert.equal(child.parentId, parentId);
  await initial.cancel();
  await expectRetiredFirstRead(observer, 'thread', reader,
    (path, row) => path.includes('/personal-discussion-v1/') && row?.threads?.[postId]?.replies?.[parentId],
    () => writer.json('alice', social + 'discuss', { postId, authorRef, action: 'remove',
      replyId: parentId, requestId: 'remove_parent' }), [postId, parentId, child.replyId]);
  const fresh = await observer.snapshot('bob', 'thread', reader);
  assert.deepEqual(fresh.data.replies, []);
  await fresh.cancel();
});

async function sharedList(t) {
  const { writer, observer, alice, bob } = await fixture(t);
  const { deck: { deckId } } = await writer.json('alice', '/api/account/decks', { commanderName: 'Krenko', name: 'Private list' });
  const text = 'Commander\n1 Krenko, Mob Boss\nDeck\n1 Sol Ring\n98 Mountain';
  await writer.json('alice', social + 'set-deck-list', { action: 'save', deckId, revision: 0, text });
  const permission = await writer.snapshot('alice', 'deck-shares', alice);
  await permission.cancel();
  await writer.json('alice', social + 'share-deck', { ...alice, action: 'share', deckId, revision: 1,
    requestId: 'share_browser', shareToken: permission.data.shareToken });
  return { writer, observer, alice, bob, text, deckId };
}

for (const event of ['revoke', 'edit', 'rematch']) {
  test('initial shared deck disclosure fails closed on remote ' + event, async t => {
    const { writer, observer, alice, bob, text, deckId } = await sharedList(t);
    const owner = await writer.snapshot('alice', 'deck-shares', alice);
    const { shareId } = owner.data.outgoing;
    await owner.cancel();
    const read = observer.store.read;
    let changed = false;
    observer.store.read = async path => {
      const row = await read(path);
      if (!changed && path.includes('/private-deck-lists-v1/')) {
        changed = true;
        if (event === 'revoke') await writer.json('alice', social + 'share-deck', { ...alice, action: 'revoke', shareId });
        if (event === 'edit') await writer.json('alice', social + 'set-deck-list', {
          action: 'save', deckId, revision: 1, text: text.replace('Sol Ring', 'Arcane Signet'),
        });
        if (event === 'rematch') for (const interested of [false, true]) {
          const headers = { 'x-nearby-matching': '1' };
          const { data } = await writer.json('alice', nearby + 'browse', { areaId, preferences }, 'POST', headers);
          const [{ listingId, publicationRevision, choice: { revision, choiceVersion } }] = data.players;
          await writer.json('alice', nearby + 'interest', { revision, choiceVersion, interested,
            target: { kind: 'player', areaId, listingId, publicationRevision } }, 'POST', headers);
        }
      }
      return row;
    };
    const result = await observer.request('bob', social + 'deck-shares', bob, 'POST', { accept: 'text/event-stream' });
    assert.equal(changed, true);
    assert.equal(result.status, 409);
    const error = await result.text();
    assert.doesNotMatch(error, /Krenko|Sol Ring|Arcane Signet|shareId|shareToken/);
    assert.equal(error.includes(shareId), false);
  });
}

test('cross-instance deck revocation closes the open full list without sending a second private snapshot', async t => {
  const { writer, observer, alice, bob, text } = await sharedList(t);
  const injected = await observer.request('bob', social + 'deck-shares', { ...bob, rechecking: true }, 'POST',
    { accept: 'text/event-stream' });
  assert.equal(injected.status, 400);
  observer.reads.length = 0;
  const peer = await observer.snapshot('bob', 'deck-shares', bob);
  assert.equal(peer.data.incoming.text, text);
  await unchangedRecheck(observer, '/private-deck-lists-v1/');
  const mapping = observer.reads.flatMap((key, i) => key.includes('/subjects/') ? [i] : []);
  // Each request or timer tick has four subject observations. Count reads
  // up to the next tick because initial confirmation follows viewer auth.
  assert.ok(mapping.length >= 9);
  const counts = i => {
    const paths = observer.reads.slice(mapping[i], mapping[i + 4]);
    return { grants: paths.filter(path => path.includes('/private-deck-shares-v1/')).length,
      lists: paths.filter(path => path.includes('/private-deck-lists-v1/')).length };
  };
  assert.deepEqual(counts(0), { grants: 4, lists: 2 });
  assert.deepEqual(counts(4), { grants: 2, lists: 1 });
  await writer.json('alice', social + 'share-deck', { ...alice, action: 'revoke', shareId: peer.data.incoming.shareId });
  await peer.expectClosed();
  const current = await observer.snapshot('bob', 'deck-shares', bob);
  assert.equal(current.data.incoming, null);
  await current.cancel();
});

for (const operation of ['messages', 'inbox']) {
  test('initial ' + operation + ' fails closed on a remote block and preserves neutral history', async t => {
    const { writer, observer, alice, bob } = await fixture(t);
    const sender = await writer.snapshot('alice', 'messages', alice);
    const grant = { ...alice, sendToken: sender.data.sendToken };
    await sender.cancel();
    const text = 'History kept for reporting';
    await writer.json('alice', social + 'send', { ...grant, text, requestId: 'prior_contact' });
    const body = operation === 'messages' ? bob : {};
    const before = await writer.snapshot('bob', operation, body);
    const contact = data => operation === 'messages' ? data : data.conversations[0];
    assert.equal(contact(before.data).displayName, 'alice');
    if (operation === 'messages') assert.equal(before.data.canSend, true);
    await before.cancel();
    let historyRead = false;
    await expectRetiredFirstRead(observer, operation, body, path => {
      // The transcript computes access before history. Inbox resolves the
      // name after history, so pause at the final viewer identity check.
      if (path.includes('/personal-messages-v1/')) historyRead = true;
      return historyRead && (operation === 'messages' || path.includes('/subjects/'));
    }, () => writer.json('alice', social + 'block', grant),
    ['alice', text, bob.friendId, 'sendToken', 'canSend', 'displayName']);
    const current = await observer.snapshot('bob', operation, body);
    assert.equal(contact(current.data).displayName, 'Player ' + bob.friendId.slice(0, 8));
    if (operation === 'messages') {
      assert.equal(current.data.canSend, false);
      assert.notEqual(current.data.sendToken, before.data.sendToken);
      assert.deepEqual(current.data.messages, before.data.messages);
    }
    await current.cancel();
  });
}

for (const retained of [false, true]) {
  test('cross-instance provisional send stays out of the transcript and inbox ' +
    (retained ? 'with existing history' : 'on first contact'), async t => {
    const { writer, observer, alice, bob } = await fixture(t);
    const source = await writer.snapshot('alice', 'messages', alice);
    const input = { ...alice, sendToken: source.data.sendToken };
    await source.cancel();
    if (retained) await writer.json('alice', social + 'send', {
      ...input, text: 'Confirmed earlier', requestId: 'first_confirmed',
    });
    async function readRecipient() {
      const thread = await observer.snapshot('bob', 'messages', bob);
      await thread.cancel();
      const inbox = await observer.snapshot('bob', 'inbox', {});
      await inbox.cancel();
      return { messages: thread.data.messages, conversations: inbox.data.conversations };
    }
    const previous = await readRecipient();
    assert.deepEqual(previous.messages.map(row => row.text), retained ? ['Confirmed earlier'] : []);
    assert.equal(previous.conversations.length, Number(retained));
    const update = writer.store.update.bind(writer.store);
    let during, paused = false;
    writer.store.update = async (path, change, options) => {
      if (paused || !path.includes('/personal-messages-v1/')) return update(path, change, options);
      const result = await update(path, change, { ...options, beforeWrite: async () => {
        await options.beforeWrite();
        await observer.json('bob', social + 'receive', { revision: 0, receive: 'off' });
        paused = true;
      } });
      // The pair write is visible to the other server. Its acknowledgement
      // has not reached the sender's final permission check yet.
      during = await readRecipient();
      return result;
    };
    const result = await writer.request('alice', social + 'send', {
      ...input, text: 'Unconfirmed send', requestId: 'late_attempt',
    });
    assert.equal(paused, true);
    assert.equal(result.status, 409);
    assert.deepEqual(await readRecipient(), previous);
    assert.deepEqual(during, previous);
  });
}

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

async function comparison(t) {
  const { writer, observer } = await fixture(t);
  const { competitions, ids } = writer;
  const pod = await competitions.createPod(ids.alice, { name: 'Private table', displayName: 'Host' });
  const invite = await competitions.invite(ids.alice, 'pod', pod.id);
  const joined = await competitions.joinPod(ids.bob, invite.token, { displayName: 'Guest' });
  const base = '/api/competitions/pods/' + pod.id + '/conversation/';
  const { data: { entry } } = await writer.json('alice', base + 'entries', {
    targetAccountId: ids.alice, kind: 'meetup', createRequestId: 'planned_decks_fixture',
    content: { title: 'Friday', startsAt: 1900000000000, timeZone: 'America/Los_Angeles',
      place: { kind: 'public-venue', label: 'Shop' }, status: 'scheduled' },
  });
  const plan = { podId: pod.id, postId: entry.id };
  const seat = (subject, operation, termsRevision, expectedVersion, extra = {}) =>
    writer.json(subject, base + 'plans/' + entry.id + '/attendance/change', {
      targetAccountId: ids[subject], operation, termsRevision, expectedVersion, requestId: 'seat_action_' + operation, ...extra,
    });
  await seat('alice', 'configure', 0, 0, { capacity: 8, logistics: 'Logistics' });
  await seat('bob', 'request', 1, 0);
  await seat('alice', 'confirm', 1, 1, { memberId: joined.me });
  const { deck: { deckId } } = await writer.json('alice', '/api/account/decks', { commanderName: 'Veyran', name: 'Private library' });
  const edit = (revision, text) => writer.json('alice', social + 'set-deck-list', { action: 'save', deckId, revision, text });
  await edit(0, '1 Sol Ring');
  const first = await writer.snapshot('alice', 'planned-decks', plan);
  const { token } = first.data;
  await first.cancel();
  const deck = { commander: 'Veyran', bracket: 3, pace: 8, consistency: 'medium', earliest: 6, combo: 'incidental', disruption: [] };
  await writer.json('alice', social + 'planned-deck', { ...plan, token, revision: 0, deck, listSource: { deckId, revision: 1 } });
  return { observer, plan, deck, actions: {
    seat: () => seat('bob', 'withdraw', 1, 2),
    list: () => edit(1, '1 Arcane Signet'),
    declaration: () => writer.json('alice', social + 'planned-deck', { ...plan, token, revision: 1, deck: null }),
    block: async () => {
      const { MeetupInvitationBlocks } = await import('../src/meetup-invitation-blocks.js');
      await new MeetupInvitationBlocks(writer.store).block(ids.alice, ids.bob, 'Guest');
    },
  } };
}

for (const event of ['seat', 'block', 'list', 'declaration']) {
  test('initial planned deck comparison fails closed on a remote change to ' + event, async t => {
    const { observer, plan, actions } = await comparison(t);
    const read = observer.store.read;
    let changed = false;
    observer.store.read = async path => {
      const row = await read(path);
      if (!changed && path.includes('/private-deck-lists-v1/')) {
        changed = true;
        await actions[event]();
      }
      return row;
    };
    const result = await observer.request('bob', social + 'planned-decks', plan, 'POST', { accept: 'text/event-stream' });
    assert.equal(changed, true);
    assert.equal(result.status, 409);
    assert.doesNotMatch(await result.text(), /Veyran|Sol Ring|token|commander/);
  });
}

test('planned deck comparison confirms the first disclosure twice and runs one pass per remote recheck', async t => {
  const { observer, plan, deck, actions } = await comparison(t);
  const injected = await observer.request('bob', social + 'planned-decks', { ...plan, rechecking: true }, 'POST',
    { accept: 'text/event-stream' });
  assert.equal(injected.status, 400);
  observer.reads.length = 0;
  const stream = await observer.snapshot('bob', 'planned-decks', plan);
  assert.deepEqual(stream.data.others, [deck]);
  await unchangedRecheck(observer, '/private-deck-lists-v1/');
  // Each authority.run brackets one complete pass with two subject
  // observations before and two after. Ignore any later timer ticks.
  const mapping = observer.reads.flatMap((key, i) => key.includes('/subjects/') ? [i] : []);
  assert.ok(mapping.length >= 8);
  const counts = i => {
    const paths = observer.reads.slice(mapping[i], mapping[i + 3]);
    return { scope: paths.filter(path => path === 'competitions/pods/' + plan.podId + '.json').length,
      plans: paths.filter(path => path.includes('/planned-decks-v1/')).length,
      lists: paths.filter(path => path.includes('/private-deck-lists-v1/')).length };
  };
  assert.deepEqual(counts(0), { scope: 4, plans: 3, lists: 2 });
  assert.deepEqual(counts(4), { scope: 2, plans: 2, lists: 1 });
  await actions.declaration();
  await stream.expectClosed();
});

test('cross-instance personal mentions lose links on remote opt-out without disclosing reply text', async t => {
  const { writer, observer } = await fixture(t);
  const browse = await writer.json('alice', nearby + 'browse', { areaId, preferences }, 'POST', { 'x-nearby-matching': '1' });
  const [{ listingId, publicationRevision, choice }] = browse.data.players;
  await writer.json('alice', social + 'change', { action: 'offer', target: { kind: 'player', areaId, listingId, publicationRevision },
    choiceToken: choice.choiceVersion, requestId: 'offer_friends' });
  const offer = await writer.snapshot('bob', 'list', {});
  const [{ friendId, revision }] = offer.data.friendships;
  await offer.cancel();
  await writer.json('bob', social + 'change', { action: 'accept', friendId, revision, requestId: 'accept_friends' });
  await writer.json('alice', social + 'set-mentions', { enabled: true, revision: 0 });
  const { postId } = (await writer.json('alice', social + 'publish',
    { text: 'Private root', createRequestId: 'mention_original', audience: 'friends' })).data.post;
  await writer.json('bob', social + 'discuss', { action: 'reply', postId, authorRef: friendId,
    text: 'Private reply', requestId: 'mention_reply', mentionAuthor: true });
  const stream = await observer.snapshot('alice', 'mentions', {});
  assert.deepEqual(stream.data.mentions.map(row => row.postId), [postId]);
  assert.doesNotMatch(JSON.stringify(stream.data), /Private root|Private reply/);
  await unchangedRecheck(observer, '/personal-mentions-v1/');
  await writer.json('alice', social + 'set-mentions', { enabled: false, revision: 1 });
  await stream.expectClosed();
  const after = await observer.snapshot('alice', 'mentions', {});
  assert.deepEqual(after.data.mentions, []);
  await after.cancel();
});

test('cross-instance Pod message requests close when the recipient leaves the shared Pod', async t => {
  const { writer, observer } = await fixture(t, { matched: false });
  const { competitions, ids } = writer;
  const pod = await competitions.createPod(ids.alice, { name: 'Invitation table', displayName: 'Organizer' });
  const invite = await competitions.invite(ids.alice, 'pod', pod.id);
  const joined = await competitions.joinPod(ids.bob, invite.token, { displayName: 'Member' });
  await writer.json('alice', social + 'message-request', { action: 'request', podId: pod.id, memberId: joined.me,
    version: joined.version, requestId: 'request_member' });
  const stream = await observer.snapshot('bob', 'message-requests', {});
  assert.deepEqual(stream.data.requests.map(row => [row.status, row.podName, row.displayName]),
    [['incoming', 'Invitation table', 'Organizer']]);
  await unchangedRecheck(observer, 'competitions/pods/' + pod.id + '.json');
  await competitions.podMemberAction(ids.bob, pod.id, { action: 'leave' });
  await stream.expectClosed();
  const current = await observer.snapshot('bob', 'message-requests', {});
  assert.deepEqual(current.data.requests, []);
  await current.cancel();
});

test('cross-instance public message permissions close on withdrawal of the pending invitation source', async t => {
  const { writer, observer, bob } = await fixture(t, { matched: false });
  const { postId } = (await writer.json('alice', social + 'publish', {
    audience: 'public', text: 'Public invitation source', createRequestId: 'invitation_source',
  })).data.post;
  await writer.json('bob', social + 'message-permission', { ...bob, action: 'invite', postId, requestId: 'ask_author' });
  const stream = await observer.snapshot('alice', 'message-permissions', {});
  assert.deepEqual(stream.data.permissions.map(row => row.status), ['incoming']);
  assert.doesNotMatch(JSON.stringify(stream.data), /Public invitation source|personal_post_|acct_/);
  await unchangedRecheck(observer, '/personal-posts-v1/');
  await writer.json('alice', social + 'remove', { postId });
  await stream.expectClosed();
  const current = await observer.snapshot('alice', 'message-permissions', {});
  assert.deepEqual(current.data.permissions, []);
  await current.cancel();
});

test('cross-instance inbox closes on a receive preference change and preserves participant history', async t => {
  const { writer, observer, alice, bob } = await fixture(t);
  const thread = await writer.snapshot('alice', 'messages', alice);
  const { sendToken } = thread.data;
  await thread.cancel();
  await writer.json('alice', social + 'send', { ...alice, sendToken, requestId: 'before_change', text: 'Retained conversation' });
  const stream = await observer.snapshot('bob', 'inbox', {});
  assert.equal(stream.data.receive, 'matches');
  assert.deepEqual(stream.data.conversations.map(row => row.friendId), [bob.friendId]);
  assert.doesNotMatch(JSON.stringify(stream.data), /Retained conversation/);
  await unchangedRecheck(observer, '/message-contacts-v1/');
  await writer.json('bob', social + 'receive', { receive: 'off', revision: stream.data.revision });
  await stream.expectClosed();
  const current = await observer.snapshot('bob', 'inbox', {});
  assert.equal(current.data.receive, 'off');
  assert.equal(current.data.revision, stream.data.revision + 1);
  assert.deepEqual(current.data.conversations.map(row => row.friendId), [bob.friendId]);
  await current.cancel();
});

test('cross-instance friend list closes without a replacement after the other player removes the friendship', async t => {
  const { writer, observer, alice, bob } = await fixture(t);
  const browse = await writer.json('alice', nearby + 'browse', { areaId, preferences }, 'POST', { 'x-nearby-matching': '1' });
  const [{ listingId, publicationRevision, choice }] = browse.data.players;
  await writer.json('alice', social + 'change', { action: 'offer', target: { kind: 'player', areaId, listingId, publicationRevision },
    choiceToken: choice.choiceVersion, requestId: 'offer_cross_instance' });
  const pending = await writer.snapshot('bob', 'list', {});
  const [{ revision }] = pending.data.friendships;
  await pending.cancel();
  await writer.json('bob', social + 'change', { ...bob, action: 'accept', revision, requestId: 'accept_cross_instance' });
  const stream = await observer.snapshot('alice', 'list', {});
  assert.deepEqual(stream.data.friendships.map(({ friendId, status }) => ({ friendId, status })), [{ ...alice, status: 'friends' }]);
  await unchangedRecheck(observer, '/friend-pairs-v1/');
  await writer.json('bob', social + 'change', { ...bob, action: 'unfriend',
    revision: stream.data.friendships[0].revision, requestId: 'remove_cross_instance' });
  await stream.expectClosed();
  const fresh = await observer.snapshot('alice', 'list', {});
  assert.deepEqual(fresh.data, { friendships: [] });
  await fresh.cancel();
});

test('cross-instance following list closes without a replacement after a remote unfollow', async t => {
  const { writer, observer, bob } = await fixture(t, { matched: false });
  const { postId } = (await writer.json('alice', social + 'publish',
    { text: 'Friday games', createRequestId: 'post_cross_instance', audience: 'public' })).data.post;
  const authorRef = bob.friendId;
  await writer.json('bob', social + 'follow', { action: 'follow', authorRef, postId, requestId: 'follow_cross_instance' });
  const stream = await observer.snapshot('bob', 'following', {});
  assert.deepEqual(stream.data.following.map(row => row.authorRef), [authorRef]);
  await unchangedRecheck(observer, '/personal-follows-v1/');
  await writer.json('bob', social + 'follow', { action: 'unfollow', authorRef, requestId: 'unfollow_cross_instance' });
  await stream.expectClosed();
  const fresh = await observer.snapshot('bob', 'following', {});
  assert.deepEqual(fresh.data, { following: [] });
  await fresh.cancel();
});

test('cross-instance matching retires empty versions on creation, rename and archive, and on saved list changes', async t => {
  const { writer, observer } = await fixture(t);
  const open = () => observer.snapshot('alice', 'deck-versions', {});
  const blank = await open();
  assert.deepEqual(blank.data, { versions: [] });
  await unchangedRecheck(observer, '/private-deck-lists-v1/');
  const { deck: { deckId } } = await writer.json('alice', '/api/account/decks', { commanderName: 'Krenko', name: 'Private name' });
  await blank.expectClosed();
  const unlinked = await open();
  assert.deepEqual(unlinked.data, { versions: [] });
  const path = '/api/account/decks/' + deckId;
  await writer.json('alice', path, { name: 'New private name' }, 'PATCH');
  await unlinked.expectClosed();
  const renamed = await open();
  await writer.json('alice', path, { archived: true }, 'PATCH');
  await renamed.expectClosed();
  await writer.json('alice', path, { archived: false }, 'PATCH');
  const before = await open();
  const update = (revision, card) => writer.json('alice', social + 'set-deck-list',
    { action: 'save', deckId, revision, text: ['Commander', '1 Krenko, Mob Boss', 'Deck', '1 ' + card, '98 Mountain'].join('\n') });
  await update(0, 'Ancient Tomb');
  await before.expectClosed();
  const after = await open();
  assert.deepEqual(after.data, { versions: [{ deckId, revision: 1, hasList: true, minimum: 4 }] });
  await unchangedRecheck(observer, '/private-deck-lists-v1/');
  await update(1, 'Sol Ring');
  await after.expectClosed();
  const latest = await open();
  assert.deepEqual(latest.data, { versions: [{ deckId, revision: 2, hasList: true, minimum: 0 }] });
  await latest.cancel();
});

test('a remote cancellation during the first friend list read suppresses the withdrawn alias', async t => {
  const { writer, observer, alice, bob } = await fixture(t);
  const browse = await writer.json('alice', nearby + 'browse', { areaId, preferences }, 'POST', { 'x-nearby-matching': '1' });
  const [{ listingId, publicationRevision, choice }] = browse.data.players;
  await writer.json('alice', social + 'change', { action: 'offer', target: { kind: 'player', areaId, listingId, publicationRevision },
    choiceToken: choice.choiceVersion, requestId: 'first_offer' });
  const pending = await writer.snapshot('alice', 'list', {});
  const [{ revision }] = pending.data.friendships;
  await pending.cancel();
  await expectRetiredFirstRead(observer, 'list', {}, path => path.includes('/friend-pairs-v1/'),
    () => writer.json('alice', social + 'change', { ...alice, action: 'cancel', revision, requestId: 'first_cancel' }),
    [bob.friendId]);
  const fresh = await observer.snapshot('bob', 'list', {});
  assert.deepEqual(fresh.data.friendships, []);
  await fresh.cancel();
});
