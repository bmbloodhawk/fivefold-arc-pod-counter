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

test('owner responses withdraw after a block or root removal and keep moderation receipts private', async () => {
  const f = await setup(), actor = f.ids.bob;
  const { moderatePersonalReply } = await import('../src/community-personal-discussion.js');
  await f.write('bob', 'reply', 'response_1', { text: 'Mine' });
  await f.write('bob', 'like', 'response_2');
  const [{ replyId, createdAt }] = (await f.thread('bob')).replies;
  const target = { authorId: actor, postId: f.source('bob').postId, sourceBinding: { replyId } };
  const moderate = mode => moderatePersonalReply(f.store, target, 'test_report', mode);
  assert.equal(await moderate('hide'), 'committed');
  await f.discovery.blocks.block(f.ids.alice, actor, 'Player');
  await assert.rejects(f.thread('bob'), conflict);
  const list = async () => (await f.discussion['my-responses']('bob', actor, { offset: 0 })).data;
  const withdraw = async (token, requestId) => (await f.discussion['withdraw-response']('bob', actor, { token, requestId })).data;
  const page = await list(), [reply, like] = page.items;
  assert.deepEqual(page, { hasMore: false, items: [
    { token: reply.token, kind: 'reply', text: 'Mine', createdAt }, { token: like.token, kind: 'reaction', reaction: 'like' },
  ] });
  for (const item of page.items) assert.match(item.token, /^[0-9a-f]{64}$/);
  assert.deepEqual(await withdraw(reply.token, 'withdraw_1'), { saved: true });
  assert.equal(await moderate('inspect'), 'committed');
  await f.remove();
  const [{ token }] = (await list()).items;
  assert.deepEqual(await withdraw(token, 'withdraw_2'), { saved: true });
  assert.deepEqual(await list(), { items: [], hasMore: false });
  assert.deepEqual(await f.discussion.export(actor), []);
  assert.equal(await moderate('inspect'), 'committed');
});

test('owner responses fence stale reactions, preserve prior tombstones and acknowledge only exact retries', async () => {
  const f = await setup(), actor = f.ids.bob;
  const current = async () => (await f.discussion['my-responses']('bob', actor, { offset: 0 })).data.items[0];
  const withdraw = (token, requestId) => f.discussion['withdraw-response']('bob', actor, { token, requestId });
  const react = requestId => f.write('bob', 'react', requestId, { reaction: 'combo' });
  await react('reaction_a');
  const first = await current();
  assert.equal(first.reaction, 'combo');
  await f.write('bob', 'unlike', 'reaction_b');
  await react('reaction_c');
  const second = await current();
  assert.notEqual(first.token, second.token);
  await assert.rejects(withdraw(first.token, 'withdraw_a'), conflict);
  await assert.rejects(withdraw(second.token, 'reaction_c'), conflict);
  const guards = [];
  await f.thread('carol', (store, keys) => guards.push(watchPendingRead(store, keys)));
  await withdraw(second.token, 'withdraw_b');
  assert.ok(guards.map(finish => finish()).some(Boolean));
  await assert.rejects(react('reaction_c'), conflict);
  await react('reaction_d');
  const before = structuredClone(f.store.values);
  await withdraw(second.token, 'withdraw_b');
  await assert.rejects(withdraw(second.token, 'withdraw_c'), conflict);
  await assert.rejects(withdraw((await current()).token, 'withdraw_b'), conflict);
  assert.deepEqual(f.store.values, before);
  assert.equal((await f.thread('bob')).reaction, 'combo');
});

test('owner responses page newest replies before reactions without fetching any posts or other actors', async () => {
  const f = await setup(), actor = f.ids.bob;
  const { posts } = createCommunitySocial(f.discovery);
  for (let i = 0; i < 5; i++) {
    const { data: { post } } = await posts.publish('bob', actor, { createRequestId: 'response_post_' + i, text: 'Never shown' });
    const source = { authorRef: post.authorRef, postId: post.postId };
    for (let j = 0; j < 4; j++) {
      const n = i * 4 + j;
      await f.discussion.discuss('bob', actor, { ...source, requestId: 'response_reply_' + n, action: 'reply', text: 'Reply ' + n });
    }
    await f.discussion.discuss('bob', actor, { ...source, requestId: 'response_like_' + i, action: 'like' });
  }
  const paths = [], read = f.store.read.bind(f.store);
  f.store.read = key => { paths.push(key); return read(key); };
  const list = async offset => (await f.discussion['my-responses']('bob', actor, { offset })).data;
  const first = await list(0), next = await list(20);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.items.map(row => row.text), Array.from({ length: 20 }, (_, i) => 'Reply ' + (19 - i)));
  assert.equal(next.hasMore, false);
  assert.deepEqual(next.items.map(row => row.reaction), Array(5).fill('like'));
  assert.equal(new Set([...first.items, ...next.items].map(row => row.token)).size, 25);
  assert.equal(paths.filter(key => key.includes('/personal-discussion-v1/')).length, 2);
  assert.ok(!paths.some(key => key.includes('/personal-posts-v1/')));
  for (const offset of [-20, 1, '0', 520]) await assert.rejects(list(offset), { status: 400 });
});

test('owner responses reconfirm identity immediately before withdrawal', async () => {
  const f = await setup(), actor = f.ids.bob;
  await f.write('bob', 'reply', 'before_swap', { text: 'Still here' });
  const [{ token }] = (await f.discussion['my-responses']('bob', actor, { offset: 0 })).data.items;
  const read = f.store.read.bind(f.store), update = f.store.update.bind(f.store);
  f.store.update = (key, ...args) => {
    if (key.includes('/personal-discussion-v1/')) {
      f.store.read = async path => path.includes('/subjects/') ? { accountId: f.ids.carol } : read(path);
    }
    return update(key, ...args);
  };
  const before = structuredClone(f.store.values);
  await assert.rejects(f.discussion['withdraw-response']('bob', actor, { token, requestId: 'swap_attempt' }),
    { code: 'ACCOUNT_TARGET_CHANGED' });
  assert.deepEqual(f.store.values, before);
});
