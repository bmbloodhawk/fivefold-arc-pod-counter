import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial, socialAccountData } from '../src/community-social-http.js';
import { PersonalMentionStore } from '../src/community-personal-mentions.js';
import { moderatePersonalPost } from '../src/community-personal-posts.js';
import { moderatePersonalReply } from '../src/community-personal-discussion.js';
import { watchPendingRead } from '../src/pending-read.js';

const conflict = { status: 409 };
async function fixture(extra = []) {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {}, names = ['owner', 'actor', 'other', ...extra];
  for (const name of names) ids[name] = await accountHistory.ensureAccount(name);
  const manifest = { areas: ['fixture-salem'], accounts: names.map(providerSubject => ({ providerSubject, accountId: ids[providerSubject] })) };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  let tick = 0;
  const { discussion, posts, friends } = createCommunitySocial(discovery, () => ++tick);
  const { actor, owner } = ids;
  const friendship = async (active, actor = ids.actor) => {
    const pairs = discussion.pairs;
    await pairs.register(actor, owner);
    const prior = await pairs.read(actor, owner), revision = (prior?.revision ?? 1) + 1;
    const value = { revision, last: revision.toString(16).padStart(64, '0'), offers: ['f'.repeat(64)] };
    await pairs.save(actor, owner, prior, active ? { ...value, state: 'friends', from: actor, to: owner,
      profiles: [1, 1], versions: [0, 0] } : { ...value, state: 'ended' });
  };
  const create = async (n = 1, audience = 'public') => (await posts.publish('owner', owner,
    { audience, text: 'Private context ' + n, createRequestId: 'publish_' + n })).data.post;
  const set = async (enabled, revision) => (await discussion['set-mentions']('owner', owner, { enabled, revision })).data;
  const guards = [], watch = (s, keys) => guards.push(watchPendingRead(s, keys));
  const retired = () => guards.splice(0).map(finish => finish()).some(Boolean);
  const read = async (callback, options) => (await discussion.mentions('owner', owner, {}, callback, options)).data;
  const source = (post, name) => ({ postId: post.postId, authorRef: name === 'owner' ? post.authorRef : friends.friendId(ids[name], owner) });
  const reply = async (post, n = 1, extra = {}, name = 'actor') => (await discussion.discuss(name, ids[name], {
    ...source(post, name), action: 'reply', text: 'Message ' + n, requestId: 'mention_' + n, mentionAuthor: true, ...extra,
  })).data;
  const view = async post => (await discussion.thread('owner', owner, source(post, 'owner'))).data;
  const remove = (post, replyId) => discussion.discuss('actor', actor, {
    ...source(post, 'actor'), action: 'remove', replyId, requestId: 'remove_reply',
  });
  return { store, ids, discovery, discussion, posts, friends, friendship, create, set, watch, retired, read, reply, view, remove };
}

test('off by default, an explicit top-level mention is scoped to consent at the first write', async () => {
  const f = await fixture(), post = await f.create();
  assert.deepEqual(await f.read(f.watch), { enabled: false, revision: 0, mentions: [] });
  await f.friendship(true);
  assert.deepEqual(await f.reply(post), { saved: true });
  await f.set(true, 0);
  assert.equal(f.retired(), true);
  await f.set(true, 0);
  assert.deepEqual(await f.reply(post), { saved: true });
  assert.deepEqual(await f.reply(post, 2, {}, 'other'), { saved: true });
  await f.reply(post, 3, {}, 'owner');
  assert.deepEqual((await f.read()).mentions, []);
  const { replies } = await f.view(post);
  assert.ok(replies.every(row => !('mention' in row) && !('mentionAuthor' in row)));
  await assert.rejects(f.reply(post, 4, { mentionAuthor: false }), { status: 400 });
  await assert.rejects(f.reply(post, 4, { parentId: replies[0].replyId }), { status: 400 });
  await f.reply(post, 4);
  const [entry] = (await f.read(f.watch)).mentions;
  const last = (await f.view(post)).replies.at(-1);
  assert.deepEqual(entry, { postId: post.postId, authorRef: post.authorRef, replyId: last.replyId,
    author: 'Player ' + f.friends.friendId(f.ids.owner, f.ids.actor).slice(0, 8), createdAt: last.createdAt });
  assert.doesNotMatch(JSON.stringify(await f.discussion.export(f.ids.actor)), /mention|acct_/);
  await f.set(false, 1);
  assert.equal(f.retired(), true);
  assert.deepEqual(await f.reply(post, 4), { saved: true });
  await f.set(true, 2);
  assert.deepEqual((await f.read()).mentions, []);
  await assert.rejects(f.set(true, 0), conflict);
});

test('manual snapshots expire on source, reply, author, block and friendship revocation', async () => {
  for (const event of ['delete', 'hide', 'hideRoot', 'remove', 'erase', 'block', 'reverse', 'unfriend']) {
    const f = await fixture(), post = await f.create();
    await f.friendship(true);
    await f.set(true, 0);
    await f.reply(post);
    let contributors;
    const [{ postId, replyId }] = (await f.read(f.watch, { captureContributors: actors => { contributors = actors; } })).mentions;
    assert.deepEqual(contributors, [f.ids.actor]);
    const { owner, actor } = f.ids;
    if (event === 'delete') await f.posts.remove('owner', owner, { postId });
    if (event === 'hide') await moderatePersonalReply(f.store, { authorId: actor, postId, sourceBinding: { replyId } }, 'report_1', 'hide');
    if (event === 'hideRoot') await moderatePersonalPost(f.store, { authorId: owner, postId }, 'report_2', 'hide');
    if (event === 'remove') await f.remove(post, replyId);
    if (event === 'erase') await f.discussion.erase(actor);
    if (event === 'block') await f.discovery.blocks.block(owner, actor, 'Player');
    if (event === 'reverse') await f.discovery.blocks.block(actor, owner, 'Player');
    if (event === 'unfriend') { await f.friendship(false); await f.friendship(true); }
    assert.equal(f.retired(), true, event);
    assert.deepEqual((await f.read(undefined, { contributors })).mentions, [], event);
    assert.deepEqual((await f.read()).mentions, [], event);
  }
});

test('newest fifty references reuse one owner post collection and one discussion read per indexed actor', async () => {
  const f = await fixture();
  await f.friendship(true);
  await f.set(true, 0);
  for (let n = 0; n < 13; n++) {
    const post = await f.create(n, n % 2 ? 'friends' : 'public');
    for (let i = 0; i < 4; ++i) await f.reply(post, n * 4 + i);
  }
  const reads = [], original = f.store.read.bind(f.store);
  f.store.read = key => { reads.push(key); return original(key); };
  const { mentions } = await f.read();
  assert.equal(mentions.length, 50);
  assert.equal(new Set(mentions.map(entry => entry.replyId)).size, 50);
  assert.equal(mentions[0].createdAt, 65);
  assert.equal(mentions.at(-1).createdAt, 4);
  assert.ok(mentions.every((entry, i) => !i || entry.createdAt < mentions[i - 1].createdAt));
  for (const category of ['personal-posts-v1', 'personal-discussion-v1', 'friend-pairs-v1']) {
    assert.equal(reads.filter(path => path.includes(category)).length, 1, category);
  }
});

test('earlier cache hits cannot retain withdrawn later roots or survive a preference change before response', async () => {
  for (const event of ['root', 'mute']) {
    const f = await fixture(), first = await f.create(), second = await f.create(2);
    await f.friendship(true);
    await f.set(true, 0);
    await f.reply(first);
    await f.reply(second, 2);
    const read = f.store.read.bind(f.store);
    f.store.read = async path => {
      const value = await read(path);
      if (path.includes('personal-posts-v1')) {
        f.store.read = read;
        if (event === 'root') await f.posts.remove('owner', f.ids.owner, { postId: first.postId });
        else await f.set(false, 1);
      }
      return value;
    };
    await assert.rejects(f.read(), conflict);
  }
});

test('owner-only preference export, erasure and stale update fencing work with the pilot absent', async () => {
  const f = await fixture(), { owner } = f.ids;
  const offline = socialAccountData(f.store), settings = new PersonalMentionStore(f.store);
  assert.equal(await settings.export(owner), null);
  await f.set(true, 0);
  assert.deepEqual((await offline.export(owner)).personalMentionSettings, { enabled: true, revision: 1 });
  assert.equal((await offline.export(f.ids.other)).personalMentionSettings, undefined);
  assert.equal(await settings.pending(owner), true);
  await f.read(f.watch);
  await settings.erase(owner);
  assert.equal(f.retired(), true);
  assert.equal(await settings.export(owner), null);
  assert.equal(await settings.pending(owner), false);
  await assert.rejects(f.set(true, 0), conflict);
});

test('mention rechecks stay within the visible 50 links and ignore unrelated indexed actors', async () => {
  const f = await fixture(Array.from({ length: 47 }, (_, i) => 'extra' + i));
  const { owner, actor } = f.ids;
  await assert.rejects(f.discussion.mentions('owner', owner, { contributors: [actor] }), { status: 400 });
  let contributors;
  const captureContributors = actors => { contributors = Object.freeze([...actors]); };
  await f.read(undefined, { captureContributors });
  assert.deepEqual(contributors, []);
  for (const account of Object.values(f.ids)) {
    if (account !== owner) await f.friendship(true, account);
  }
  await f.set(true, 0);
  const older = await f.create(20);
  await f.reply(older, 90, {}, 'other');
  for (let n = 0; n < 13; n++) {
    const post = await f.create(n, n % 2 ? 'friends' : 'public');
    for (let i = 0; i < 4; i++) await f.reply(post, n * 4 + i);
  }
  const reads = [], read = f.store.read.bind(f.store);
  f.store.read = key => { reads.push(key); return read(key); };
  const discussionReads = () => reads.filter(key => key.includes('/personal-discussion-v1/')).length;
  const first = await f.read(undefined, { captureContributors });
  assert.equal(first.mentions.length, 50);
  assert.deepEqual(contributors, [actor]);
  assert.equal(discussionReads(), 49);
  const initial = reads.length;
  reads.length = 0;
  const check = () => f.read(undefined, { contributors });
  assert.deepEqual(await check(), first);
  assert.equal(discussionReads(), 1);
  assert.equal(reads.filter(key => key.includes('/personal-posts-v1/')).length, 1);
  assert.deepEqual({ initial, scoped: reads.length }, { initial: 78, scoped: 21 });
  await f.reply(older, 91, {}, 'other');
  assert.deepEqual(await check(), first);
  assert.notDeepEqual(await f.read(), first);
  f.discovery.manifest.accounts.delete(actor);
  await assert.rejects(check(), conflict);
  f.discovery.manifest.accounts.add(actor);
  await f.set(false, 1);
  assert.deepEqual(await check(), { enabled: false, revision: 2, mentions: [] });
  await f.set(true, 2);
  assert.deepEqual((await check()).mentions, []);
});
