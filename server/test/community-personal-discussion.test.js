import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial } from '../src/community-social-http.js';
import { watchPendingRead } from '../src/pending-read.js';

async function setup(audience = 'public') {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const ids = {}, accounts = [];
  for (const providerSubject of ['alice', 'bob', 'carol']) {
    const accountId = await history.ensureAccount(providerSubject);
    ids[providerSubject] = accountId;
    accounts.push({ providerSubject, accountId });
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { accounts, areas: ['fixture-salem'] } });
  let tick = 100;
  const { posts, friends, discussion } = createCommunitySocial(discovery, () => ++tick);
  const { data: { post } } = await posts.publish('alice', ids.alice, { text: 'Friday', createRequestId: 'publish_01', audience });
  const source = name => ({ postId: post.postId, authorRef: name === 'alice' ? post.authorRef : friends.friendId(ids[name], ids.alice) });
  const thread = async (name, watch) => (await discussion.thread(name, ids[name], source(name), watch)).data;
  const write = async (name, action, requestId, payload) => (await discussion.discuss(name, ids[name], {
    ...source(name), action, requestId, ...payload,
  })).data;
  const remove = () => posts.remove('alice', ids.alice, { postId: post.postId });
  const block = async (name, extra) =>
    (await discussion.block(name, ids[name], { ...source(name), ...extra })).data;
  return { ids, source, store, discovery, discussion, thread, write, remove, block };
}
const conflict = { code: 'COMMUNITY_SOCIAL_CONFLICT' };

test('only the owner can participate on Only me, and neither source nor target can be substituted', async () => {
  const f = await setup('only-me');
  await assert.rejects(f.thread('bob'), conflict);
  await assert.rejects(f.write('bob', 'like', 'like_000'), conflict);
  await assert.rejects(f.discussion.thread('alice', f.ids.bob, f.source('alice')), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(f.discussion.thread('alice', f.ids.alice, { ...f.source('alice'), name: 'bob' }), { status: 400 });
  await f.write('alice', 'like', 'like_000');
  await f.write('alice', 'reply', 'reply_01', { text: 'Private' });
  const view = await f.thread('alice');
  assert.equal(view.likes, 1);
  assert.equal(view.replies[0].author, 'You');
  await f.write('alice', 'unlike', 'unlike_0');
  await assert.rejects(f.write('alice', 'like', 'like_000'), conflict);
  assert.equal((await f.thread('alice')).likes, 0);
});

test('third-party blocks hide branches and likes, and author block epochs retire old contributions', async () => {
  const f = await setup();
  await f.write('bob', 'reply', 'reply_01', { text: 'Parent' });
  await f.write('bob', 'like', 'like_001');
  const parentId = (await f.thread('carol')).replies[0].replyId;
  await f.write('carol', 'reply', 'reply_02', { text: 'Nested', parentId });
  const guards = [], watch = (store, keys) => guards.push(watchPendingRead(store, keys));
  assert.equal((await f.thread('alice', watch)).replies.length, 2);
  const { blocks } = f.discovery;
  await blocks.block(f.ids.bob, f.ids.carol, 'Player');
  assert.ok(guards.map(finish => finish()).some(Boolean));
  const hidden = await f.thread('carol');
  assert.equal(hidden.likes, 0);
  assert.deepEqual(hidden.replies, []);
  await assert.rejects(f.write('carol', 'reply', 'reply_03', { text: 'Retry', parentId }), conflict);
  const [{ id }] = await blocks.list(f.ids.bob);
  await blocks.unblock(f.ids.bob, id);
  assert.deepEqual((await f.thread('alice')).replies.map(row => row.text), ['Parent']);
  await blocks.block(f.ids.alice, f.ids.bob, 'Player');
  await assert.rejects(f.thread('bob'), conflict);
  assert.equal((await f.thread('alice')).likes, 0);
  await blocks.unblock(f.ids.alice, (await blocks.list(f.ids.alice))[0].id);
  assert.deepEqual((await f.thread('carol')).replies, []);
  await assert.rejects(f.write('bob', 'like', 'like_001'), conflict);
  await f.write('bob', 'like', 'fresh_like');
  assert.equal((await f.thread('alice')).likes, 1);
});

test('reply capacity reopens on parent removal, and participant erasure retires without a root copy', async () => {
  const f = await setup();
  await f.write('alice', 'reply', 'reply_01', { text: 'Parent' });
  const parentId = (await f.thread('bob')).replies[0].replyId;
  for (let i = 0; i < 4; i++) await f.write('bob', 'reply', 'reply_0' + i, { text: 'Nested', parentId });
  await assert.rejects(f.write('bob', 'reply', 'reply_04', { text: 'New' }), { code: 'COMMUNITY_SOCIAL_LIMIT' });
  await f.write('alice', 'remove', 'remove_1', { replyId: parentId });
  await f.write('bob', 'reply', 'reply_04', { text: 'New' });
  const guards = [], view = await f.thread('alice', (store, keys) => guards.push(watchPendingRead(store, keys)));
  assert.deepEqual(view.replies.map(row => row.text), ['New']);
  await f.discussion.erase(f.ids.bob);
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.equal(await f.discussion.pending(f.ids.bob), false);
  assert.deepEqual(await f.discussion.export(f.ids.bob), []);
  assert.deepEqual((await f.thread('alice')).replies, []);
  await assert.rejects(f.write('bob', 'like', 'like_001'), conflict);
});

test('source retirement before publication or during final authority confirmation fails closed', async () => {
  for (const phase of ['write', 'read']) {
    const f = await setup();
    const authority = f.discovery.authority;
    if (phase === 'write') {
      const confirm = authority.confirm.bind(authority);
      authority.confirm = async (...args) => {
        authority.confirm = confirm;
        await f.remove();
        return confirm(...args);
      };
      await assert.rejects(f.write('bob', 'reply', 'reply_01', { text: 'Will not publish' }), conflict);
      assert.deepEqual(await f.discussion.export(f.ids.bob), []);
    } else {
      const run = authority.run.bind(authority);
      authority.run = async (...args) => {
        const result = await run(...args);
        authority.run = run;
        await f.remove();
        return result;
      };
      await assert.rejects(f.thread('bob'), conflict);
    }
  }
});

test('blocking a visible reply resolves only its author, retires the viewer thread, rejects self and stale references', async () => {
  const f = await setup();
  await f.write('bob', 'reply', 'reply_01', { text: 'Open' });
  const guards = [];
  const [{ replyId }] = (await f.thread('carol', (store, keys) => guards.push(watchPendingRead(store, keys)))).replies;
  await assert.rejects(f.block('bob', { replyId }), conflict);
  await assert.rejects(f.block('alice'), conflict);
  await assert.rejects(f.block('carol', { authorRef: f.source('bob').authorRef, replyId }), conflict);
  await assert.rejects(f.block('carol', { actor: f.ids.bob }), { status: 400 });
  await assert.rejects(f.block('carol', { replyId: '0'.repeat(64) }), conflict);
  assert.deepEqual(await f.block('carol', { replyId }), { blocked: true });
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.equal(await f.discovery.blocks.blocks(f.ids.carol, f.ids.bob), true);
  assert.equal(await f.discovery.blocks.blocks(f.ids.carol, f.ids.alice), false);
  await assert.rejects(f.block('carol', { replyId }), conflict);
  assert.deepEqual((await f.thread('carol')).replies, []);
  assert.deepEqual(await f.block('carol'), { blocked: true });
  await assert.rejects(f.thread('carol'), conflict);
});

test('friends-only threads require a current friendship to block and allow the owner to block a reply', async () => {
  const f = await setup('friends'), { alice, bob } = f.ids;
  await assert.rejects(f.block('bob'), conflict);
  await f.discussion.pairs.register(alice, bob);
  await f.discussion.pairs.save(alice, bob, null, { state: 'friends', from: alice, to: bob, profiles: [1, 1],
    versions: [0, 0], revision: 2, last: 'a'.repeat(64), offers: ['b'.repeat(64)] });
  await f.write('bob', 'reply', 'reply_01', { text: 'Friends only' });
  const [{ replyId }] = (await f.thread('alice')).replies;
  await assert.rejects(f.block('carol', { replyId }), conflict);
  assert.deepEqual(await f.block('alice', { replyId }), { blocked: true });
  await assert.rejects(f.thread('bob'), conflict);
  assert.deepEqual((await f.thread('alice')).replies, []);
});

test('reply withdrawal during account confirmation and intervening unblock both prevent a stale block', async () => {
  const f = await setup();
  await f.write('bob', 'reply', 'reply_01', { text: 'Withdrawn' });
  const [{ replyId }] = (await f.thread('carol')).replies;
  const { authority, blocks } = f.discovery;
  const run = authority.run.bind(authority);
  authority.run = async (...args) => {
    const result = await run(...args);
    authority.run = run;
    await f.write('bob', 'remove', 'remove_1', { replyId });
    return result;
  };
  await assert.rejects(f.block('carol', { replyId }), conflict);
  const block = blocks.block.bind(blocks);
  blocks.block = async (...args) => {
    await block(f.ids.carol, f.ids.alice, 'Player');
    await blocks.unblock(f.ids.carol, (await blocks.list(f.ids.carol))[0].id);
    return block(...args);
  };
  await assert.rejects(f.block('carol'), { status: 409 });
  assert.deepEqual(await blocks.list(f.ids.carol), []);
});

test('themed reactions replace a like, survive replies and respect the viewer’s blocks', async () => {
  const f = await setup();
  const react = (reaction, id) => f.write('bob', 'react', id, { reaction });
  await f.write('alice', 'like', 'regular_like');
  await f.write('bob', 'like', 'first_like');
  await react('combo', 'react_combo');
  await react('combo', 'react_combo');
  await assert.rejects(react('mana', 'react_combo'), conflict);
  await assert.rejects(react('invalid', 'react_bad'), { status: 400 });
  await f.write('bob', 'reply', 'reply_001', { text: 'Nice' });
  const owner = await f.thread('alice');
  assert.equal(owner.likes, 2);
  assert.equal(owner.reaction, 'like');
  assert.deepEqual(owner.reactions, { mana: 0, gg: 0, combo: 1 });
  assert.equal((await f.thread('carol')).reaction, null);
  assert.equal((await f.discussion.export(f.ids.bob))[0].reaction, 'combo');
  await react('gg', 'react_gg');
  assert.equal((await f.thread('bob')).reaction, 'gg');
  await f.discovery.blocks.block(f.ids.bob, f.ids.carol, 'Player');
  const third = await f.thread('carol');
  assert.equal(third.likes, 1);
  assert.equal(third.reactions, undefined);
  await react('like', 'like_again');
  assert.equal((await f.thread('bob')).reactions, undefined);
  await react('mana', 'mana_001');
  await f.write('bob', 'unlike', 'unlike_001');
  assert.equal((await f.thread('alice')).likes, 1);
  assert.equal((await f.discussion.export(f.ids.bob))[0].reaction, undefined);
});
