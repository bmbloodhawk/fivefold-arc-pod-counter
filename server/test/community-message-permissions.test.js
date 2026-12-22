import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial, socialAccountData } from '../src/community-social-http.js';
import { MessagePermissionStore } from '../src/community-message-permissions.js';
import { moderatePersonalPost } from '../src/community-personal-posts.js';
import { watchPendingRead } from '../src/pending-read.js';

const conflict = { status: 409 };
async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {}, names = ['author', 'reader', 'third'];
  for (const name of names) ids[name] = await accountHistory.ensureAccount(name);
  const manifest = { accounts: names.map(providerSubject => ({ providerSubject, accountId: ids[providerSubject] })), areas: ['fixture-salem'] };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  const { messages, posts, follows, friends } = createCommunitySocial(discovery, () => 12);
  const publish = async (audience = 'public') => (await posts.publish('author', ids.author, {
    createRequestId: 'publish_' + audience, text: 'A personal post', audience,
  })).data.post;
  await publish();
  const [{ authorRef, postId }] = (await posts.read('reader', ids.reader, {})).data.posts;
  const invite = { friendId: authorRef, postId, action: 'invite', requestId: 'offer_permission' };
  const ref = name => friends.friendId(ids[name], name === 'author' ? ids.reader : ids.author);
  const call = async (name, operation, value, watch) => (await messages[operation](name, ids[name], value, watch)).data;
  const list = async (name, watch) => (await call(name, 'message-permissions', {}, watch)).permissions;
  const change = (name, value) => call(name, 'message-permission', value);
  const start = (value = invite) => change('reader', value);
  const action = (name, action, revision) => change(name, { friendId: ref(name), action, revision, requestId: 'permission_' + action });
  const accept = async () => { await start(); await action('author', 'accept', 1); };
  const open = (name, watch) => call(name, 'messages', { friendId: ref(name) }, watch);
  const send = (name, { friendId, sendToken }, requestId = 'permission_message') => call(name, 'send',
    { friendId, sendToken, requestId, text: 'Hello' });
  const guards = [], watch = (s, keys) => guards.push(watchPendingRead(s, keys));
  const retired = () => guards.splice(0).map(finish => finish()).some(Boolean);
  const worker = () => {
    const remote = new MemoryAccountHistoryStore();
    remote.values = store.values;
    return createCommunitySocial(createNearbyDiscovery({ appEnv: 'test',
      accountHistory: new AccountHistory({ store: remote }), manifest }), () => 13);
  };
  return { store, ids, messages, posts, discovery, follows, friends, invite, ref, publish, call, list, change, start, action, accept, worker,
    open, send, watch, retired, records: new MessagePermissionStore(store) };
}

test('only an exact current public post permits a text-free invite, and neither publishing nor following enables contact', async () => {
  const f = await fixture();
  await assert.rejects(f.open('reader'), conflict);
  await f.follows.follow('reader', f.ids.reader, { action: 'follow', postId: f.invite.postId,
    authorRef: f.invite.friendId, requestId: 'follow_author' });
  await assert.rejects(f.open('reader'), conflict);
  for (const audience of ['friends', 'only-me']) {
    const { postId } = await f.publish(audience);
    await assert.rejects(f.start({ ...f.invite, postId }), conflict);
  }
  for (const extra of [{ text: 'attempt' }, { owner: f.ids.author }, { postId: 'post' }, { revision: 1 }]) {
    await assert.rejects(f.start({ ...f.invite, ...extra }), { status: 400 });
  }
  await assert.rejects(f.start({ ...f.invite, friendId: f.friends.friendId(f.ids.reader, f.ids.third) }), conflict);
  await assert.rejects(f.change('third', f.invite), conflict);
  await assert.rejects(f.change('author', f.invite), conflict);
  assert.deepEqual(await f.list('author', f.watch), []);
  await f.start();
  assert.equal(f.retired(), true);
  await f.start();
  assert.deepEqual(await f.list('author', f.watch), [{ friendId: f.ref('author'), status: 'incoming', revision: 1 }]);
  assert.deepEqual(await f.list('reader'), [{ friendId: f.ref('reader'), status: 'outgoing', revision: 1 }]);
  assert.deepEqual(await f.list('third'), []);
  await assert.rejects(f.action('reader', 'accept', 1), conflict);
  await assert.rejects(f.open('reader'), conflict);
  await assert.rejects(f.open('author'), conflict);
  await f.action('author', 'accept', 1);
  assert.equal(f.retired(), true);
  await f.action('author', 'accept', 1);
  assert.deepEqual(await f.list('reader'), [{ friendId: f.ref('reader'), status: 'accepted', revision: 2 }]);
  assert.equal(await f.friends.accepted(f.ids.reader, f.ids.author), false);
  assert.match((await f.open('reader')).displayName, /^Player /);
  await f.send('reader', await f.open('reader'));
  await f.send('author', await f.open('author'));
  const active = await f.open('reader', f.watch);
  assert.equal(active.messages.length, 2);
  await f.action('author', 'remove', 2);
  assert.equal(f.retired(), true);
  assert.equal((await f.open('reader')).canSend, false);
  await assert.rejects(f.send('reader', active, 'late_message'), conflict);
  await assert.rejects(f.start({ ...f.invite, requestId: 'repeat_offer' }), conflict);
});

test('post moderation retires a pending invite, but removing the post after acceptance does not revoke explicit consent', async () => {
  const f = await fixture();
  await f.start();
  await f.list('author', f.watch);
  await moderatePersonalPost(f.store, { authorId: f.ids.author, postId: f.invite.postId }, 'test_report', 'hide');
  assert.equal(f.retired(), true);
  assert.deepEqual(await f.list('author'), []);
  await assert.rejects(f.action('author', 'accept', 1), conflict);
  await assert.rejects(f.start(), conflict);
  const g = await fixture();
  await g.accept();
  await g.open('author', g.watch);
  await g.posts.remove('author', g.ids.author, { postId: g.invite.postId });
  assert.equal(g.retired(), false);
  assert.equal((await g.open('reader')).canSend, true);
});

test('cancellation fences delayed retries, and recipient decline prevents repeated contact', async () => {
  const f = await fixture();
  await f.start();
  await f.action('reader', 'remove', 1);
  await f.action('reader', 'remove', 1);
  await assert.rejects(f.start(), conflict);
  await f.start({ ...f.invite, requestId: 'another_offer' });
  await assert.rejects(f.action('author', 'accept', 1), conflict);
  await f.action('author', 'remove', 3);
  await assert.rejects(f.start({ ...f.invite, requestId: 'third_offer' }), conflict);
  assert.deepEqual(await f.list('author'), []);
});

for (const actor of ['reader', 'author']) test('strict settings and bilateral block epochs retire permission for ' + actor, async () => {
  const f = await fixture();
  await f.accept();
  const old = await f.open('reader', f.watch);
  await f.call(actor, 'receive', { receive: 'friends', revision: 0 });
  assert.equal(f.retired(), true);
  assert.deepEqual(await f.list('author'), []);
  await assert.rejects(f.start({ ...f.invite, requestId: 'invite_2' }), conflict);
  await f.call(actor, 'receive', { receive: 'matches', revision: 1 });
  await assert.rejects(f.start(), conflict);
  await f.start({ ...f.invite, requestId: 'invite_2' });
  await f.action('author', 'accept', 3);
  await assert.rejects(f.send('reader', old), conflict);
  await f.open('reader', f.watch);
  const blocks = f.discovery.blocks;
  await blocks.block(f.ids[actor], f.ids[actor === 'reader' ? 'author' : 'reader'], 'Player');
  assert.equal(f.retired(), true);
  await blocks.unblock(f.ids[actor], (await blocks.list(f.ids[actor]))[0].id);
  assert.deepEqual(await f.list('reader'), []);
  await assert.rejects(f.action('author', 'accept', 3), conflict);
  await f.start({ ...f.invite, requestId: 'invite_3' });
  assert.equal((await f.list('author'))[0].revision, 5);
});

test('only the recipient of a pending public invitation can block, without accepting or creating a conversation', async () => {
  const f = await fixture(), blocks = f.discovery.blocks;
  const input = { friendId: f.ref('author'), action: 'block', revision: 1, requestId: 'block_invitation' };
  await assert.rejects(f.change('author', input), conflict);
  await f.start();
  await assert.rejects(f.action('reader', 'block', 1), conflict);
  await assert.rejects(f.change('third', input), conflict);
  await assert.rejects(f.change('author', { ...input, friendId: f.friends.friendId(f.ids.author, f.ids.third) }), conflict);
  await assert.rejects(f.change('author', { ...input, postId: f.invite.postId }), { status: 400 });
  await assert.rejects(f.action('author', 'block', 2), conflict);
  await assert.rejects(f.messages['message-permission']('author', f.ids.reader, input), conflict);
  assert.deepEqual(await blocks.list(f.ids.author), []);
  await f.list('author', f.watch);
  await f.list('reader', f.watch);
  assert.deepEqual(await f.change('author', input), { saved: true });
  assert.equal(f.retired(), true);
  const [block] = await blocks.list(f.ids.author);
  assert.equal(block.label, 'Player ' + input.friendId.slice(0, 8));
  assert.equal(await blocks.between(f.ids.reader, f.ids.author), true);
  assert.deepEqual(await f.list('author'), []);
  assert.deepEqual(await f.list('reader'), []);
  assert.deepEqual(await f.records.export(f.ids.author), []);
  assert.deepEqual((await f.call('author', 'inbox', {})).conversations, []);
  await assert.rejects(f.change('author', input), conflict);
  await assert.rejects(f.action('author', 'accept', 1), conflict);
  await blocks.unblock(f.ids.author, block.id);
  await assert.rejects(f.change('author', input), conflict);
  await f.start({ ...f.invite, requestId: 'another_invitation' });
  await assert.rejects(f.change('author', input), conflict);
  assert.deepEqual(await blocks.list(f.ids.author), []);
  assert.equal((await f.list('author'))[0].revision, 2);
});

for (const outcome of ['accept', 'remove', 'delete source', 'change settings']) {
  test('delayed public invitation block rejects a stale request after ' + outcome, async () => {
    const f = await fixture();
    await f.start();
    const update = f.store.update.bind(f.store);
    let changed = false;
    f.store.update = (path, change, options) => {
      if (changed || !path.includes('/meetup-invitation-blocks/')) return update(path, change, options);
      return update(path, change, { beforeWrite: async () => {
        changed = true;
        const { messages, posts } = f.worker();
        if (outcome === 'delete source') await posts.remove('author', f.ids.author, { postId: f.invite.postId });
        else if (outcome === 'change settings') await messages.receive('reader', f.ids.reader, { receive: 'off', revision: 0 });
        else await messages['message-permission']('author', f.ids.author, {
          action: outcome, friendId: f.ref('author'), requestId: 'new_decision', revision: 1 });
        await options.beforeWrite();
      } });
    };
    await assert.rejects(f.action('author', 'block', 1), conflict);
    assert.equal(changed, true);
    assert.deepEqual(await f.discovery.blocks.list(f.ids.author), []);
    if (outcome === 'accept') {
      await assert.rejects(f.action('author', 'block', 2), conflict);
      assert.equal((await f.open('reader')).canSend, true);
    }
  });
}

test('a conditional block retry checks the invitation again after a concurrent cancellation', async () => {
  const f = await fixture(), other = f.worker();
  await f.start();
  let attempts = 0;
  const update = f.store.update.bind(f.store);
  f.store.update = (path, change, options) => {
    if (!path.includes('/meetup-invitation-blocks/')) return update(path, change, options);
    return update(path, change, { beforeWrite: async () => {
      attempts++;
      if (attempts === 1) {
        await options.beforeWrite();
        await other.discovery.blocks.block(f.ids.author, f.ids.third, 'Other');
        return;
      }
      await other.messages['message-permission']('reader', f.ids.reader, {
        action: 'remove', friendId: f.ref('reader'), requestId: 'cancel_retry', revision: 1 });
      await options.beforeWrite();
    } });
  };
  await assert.rejects(f.action('author', 'block', 1), conflict);
  assert.equal(attempts, 2);
  assert.deepEqual((await f.discovery.blocks.list(f.ids.author)).map(row => row.label), ['Other']);
});

test('full block list preserves the pending public invitation', async () => {
  const f = await fixture();
  await f.start();
  for (let i = 0; i < 64; i++) await f.discovery.blocks.block(f.ids.author, 'acct_other_' + i, 'Other');
  await assert.rejects(f.action('author', 'block', 1), { status: 409, code: 'GROUP_CONTENT_LIMIT' });
  assert.equal((await f.list('author'))[0].status, 'incoming');
});

test('owner-only offline export and erasure work without a manifest or transcript', async () => {
  const f = await fixture();
  await f.start();
  const offline = socialAccountData(f.store);
  assert.deepEqual((await offline.export(f.ids.reader)).messagePermissions,
    [{ friendId: f.ref('reader'), action: 'invite', revision: 1 }]);
  assert.equal((await offline.export(f.ids.author)).messagePermissions, undefined);
  await f.action('author', 'accept', 1);
  await f.list('reader', f.watch);
  assert.deepEqual(await f.records.export(f.ids.author), [{ friendId: f.ref('author'), action: 'accept', revision: 2 }]);
  await f.records.erase(f.ids.author);
  assert.equal(f.retired(), true);
  assert.equal(await f.records.pending(f.ids.author), false);
  assert.deepEqual(await f.records.export(f.ids.reader), []);
  assert.deepEqual(await f.list('reader'), []);
  assert.doesNotMatch(JSON.stringify([...f.store.values].filter(([key]) => key.includes('message-permission'))), /acct_|personal_post_/);
});

test('erasure and lost consent during conditional writes cannot revive an invite or delayed message', async () => {
  for (const actor of ['author', 'reader']) {
    const f = await fixture(), update = f.store.update.bind(f.store);
    f.store.update = (path, change, options) => {
      if (!path.includes('message-permissions-v1')) return update(path, change, options);
      f.store.update = update;
      return update(path, change, { beforeWrite: async () => {
        await options.beforeWrite();
        await f.records.erase(f.ids[actor]);
      } });
    };
    await assert.rejects(f.start(), conflict);
    assert.deepEqual(await f.records.export(f.ids.reader), []);
  }
  const f = await fixture();
  await f.accept();
  const current = await f.open('reader');
  const update = f.store.update.bind(f.store);
  f.store.update = (path, change, options) => {
    if (!path.includes('personal-messages-v1')) return update(path, change, options);
    f.store.update = update;
    return update(path, change, { beforeWrite: async () => {
      await options.beforeWrite();
      await f.action('author', 'remove', 2);
    } });
  };
  await assert.rejects(f.send('reader', current), conflict);
  assert.deepEqual(await f.messages.repository.history(f.ids.reader, f.ids.author), []);
});

test('accepted explicit permission export preserves the exact invitation without peer status, source or contact rights', async () => {
  const f = await fixture(), offline = socialAccountData(f.store);
  const sent = async () => (await offline.export(f.ids.reader)).messagePermissions;
  await f.start();
  await f.action('reader', 'remove', 1);
  await f.start({ ...f.invite, requestId: 'second_invite' });
  const original = await sent();
  assert.deepEqual(original, [{ friendId: f.ref('reader'), action: 'invite', revision: 3 }]);
  await f.action('author', 'accept', 3);
  assert.deepEqual(await sent(), original);
  assert.deepEqual((await offline.export(f.ids.author)).messagePermissions,
    [{ friendId: f.ref('author'), action: 'accept', revision: 4 }]);
  await f.discovery.blocks.block(f.ids.author, f.ids.reader, 'Player');
  assert.deepEqual(await sent(), original);
  await f.records.erase(f.ids.author);
  assert.equal(await sent(), undefined);
});

test('accepted explicit permission export omits impossible revisions and never reconstructs a peer removal', async () => {
  const f = await fixture(), offline = socialAccountData(f.store);
  await f.start();
  await f.action('author', 'remove', 1);
  assert.equal((await offline.export(f.ids.reader)).messagePermissions, undefined);
  const path = [...f.store.values.keys()].find(key => key.includes('/message-permissions-v1/'));
  const row = await f.store.read(path);
  for (const revision of [1, 3]) {
    await f.store.write(path, { ...row, action: 'accept', revision });
    assert.equal((await offline.export(f.ids.reader)).messagePermissions, undefined);
  }
});
