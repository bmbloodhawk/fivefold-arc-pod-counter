import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../src/competition-values.js';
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
  await assert.rejects(f.reply(post, 4, { parentId: 'invalid' }), { status: 400 });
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

async function nestedFixture({ audience = 'public', parent = 'other', enabled = true } = {}) {
  const f = await fixture();
  await f.friendship(true);
  if (audience === 'friends' && parent === 'other') await f.friendship(true, f.ids.other);
  if (enabled) await f.set(true, 0);
  const post = await f.create(1, audience);
  const parentSource = { postId: post.postId, authorRef: parent === 'owner'
    ? post.authorRef : f.friends.friendId(f.ids[parent], f.ids.owner) };
  await f.discussion.discuss(parent, f.ids[parent], { ...parentSource, action: 'reply', requestId: 'parent_reply', text: 'Parent' });
  const [{ replyId: parentId }] = (await f.view(post)).replies;
  const child = (n = 1) => f.reply(post, n, { parentId });
  const removeParent = () => f.discussion.discuss(parent, f.ids[parent], {
    ...parentSource, action: 'remove', replyId: parentId, requestId: 'parent_remove',
  });
  return { ...f, post, parentId, child, removeParent };
}

test('nested consent points only to the root owner, including owner or sender parents, without changing thread or export data', async () => {
  for (const parent of ['owner', 'actor', 'other']) {
    const f = await nestedFixture({ parent });
    await f.discussion['set-mentions']('other', f.ids.other, { enabled: true, revision: 0 });
    assert.deepEqual(await f.child(), { saved: true });
    assert.deepEqual(await f.child(), { saved: true });
    const thread = await f.view(f.post);
    assert.equal(thread.replies.length, 2);
    const { replyId, author, createdAt, parentId } = thread.replies[1];
    assert.equal(parentId, f.parentId);
    const owner = await f.read();
    assert.deepEqual(owner.mentions, [{ postId: f.post.postId, authorRef: f.post.authorRef, replyId, author, createdAt }]);
    assert.deepEqual((await f.discussion.mentions('other', f.ids.other, {})).data.mentions, []);
    assert.doesNotMatch(JSON.stringify([thread, await f.discussion.export(f.ids.actor)]), /mention|parentProof|acct_/);
    await assert.rejects(f.reply(f.post, 4, { parentId: replyId }), conflict);
    await assert.rejects(f.reply(f.post, 5, { parentId, mentionTarget: f.ids.other }), { status: 400 });
  }
});

test('nested replies survive missed consent without retroactive delivery', async () => {
  const f = await nestedFixture({ enabled: false });
  await f.child();
  await f.set(true, 0);
  await f.child();
  await f.friendship(false);
  await f.child(2);
  await f.friendship(true);
  assert.deepEqual((await f.read()).mentions, []);
  assert.equal((await f.view(f.post)).replies.length, 3);
  await f.child(3);
  assert.equal((await f.read()).mentions.length, 1);
  await f.set(false, 1);
  await f.set(true, 2);
  assert.deepEqual((await f.read()).mentions, []);
  assert.equal((await f.view(f.post)).replies.length, 4);
});

test('nested mentions retire under both live guards and scoped reads when parent visibility or branch consent ends', async () => {
  for (const event of ['remove', 'moderate', 'erase', 'owner block', 'sender block', 'lost parent friendship', 'lost sender friendship']) {
    const f = await nestedFixture({ audience: event === 'lost parent friendship' ? 'friends' : 'public' });
    await f.child();
    const { actor, owner, other } = f.ids;
    let contributors;
    const first = await f.read(f.watch, { captureContributors: ids => { contributors = ids; } });
    assert.deepEqual(contributors, [actor]);
    const scoped = () => f.read(undefined, { contributors });
    assert.deepEqual(await scoped(), first);
    if (event === 'remove') await f.removeParent();
    if (event === 'moderate') await moderatePersonalReply(f.store, {
      authorId: other, postId: f.post.postId, sourceBinding: { replyId: f.parentId },
    }, 'report_nested', 'hide');
    if (event === 'erase') await f.discussion.erase(other);
    if (event === 'lost parent friendship') await f.friendship(false, other);
    if (event === 'lost sender friendship') await f.friendship(false);
    if (event.endsWith('block')) {
      const target = event === 'sender block' ? actor : owner;
      await f.discovery.blocks.block(other, target, 'Player');
      assert.deepEqual((await scoped()).mentions, []);
      const [{ id }] = await f.discovery.blocks.list(other);
      await f.discovery.blocks.unblock(other, id);
    }
    assert.equal(f.retired(), true, event);
    assert.deepEqual((await scoped()).mentions, [], event);
    assert.deepEqual((await f.read()).mentions, [], event);
  }
});

test('nested rechecks read only the contributing actor and exact parent, reuse guards, and fail closed during removal', async () => {
  const f = await nestedFixture();
  const { actor, other } = f.ids;
  const check = () => f.read(undefined, { contributors: [actor] });
  const reads = [], read = f.store.read.bind(f.store);
  f.store.read = key => { reads.push(key); return read(key); };
  await f.child();
  reads.length = 0;
  assert.equal((await check()).mentions.length, 1);
  const single = reads.length;
  await f.child(2);
  await f.child(3);
  reads.length = 0;
  assert.equal((await check()).mentions.length, 3);
  assert.equal(reads.length, single);
  assert.equal(reads.filter(path => path.includes('/personal-discussion-v1/')).length, 2);
  assert.equal(single, 28);
  f.discovery.manifest.accounts.delete(other);
  assert.deepEqual((await check()).mentions, []);
  f.discovery.manifest.accounts.add(other);
  const location = 'account-history/personal-discussion-v1/' + digest(['personal-discussion-v1', other]) + '.json';
  f.store.read = async key => {
    const row = await read(key);
    if (key === location) {
      f.store.read = read;
      await f.removeParent();
    }
    return row;
  };
  await assert.rejects(check(), conflict);
});

async function commentFixture(audience = 'public', parent = 'actor') {
  const f = await nestedFixture({ parent, audience });
  const { owner, actor } = f.ids, { postId, authorRef } = f.post;
  const set = (revision, patch = {}) => f.discussion['set-mentions']('actor', actor, { enabled: true, revision, ...patch });
  const read = async (watch, options) => (await f.discussion.mentions('actor', actor, {}, watch, options)).data;
  const respond = async (n = 1, patch = {}) => (await f.discussion.discuss('owner', owner, {
    postId, authorRef, action: 'reply', parentId: f.parentId, requestId: 'response_' + n,
    mentionParent: true, text: 'Owner response', ...patch,
  })).data;
  return { ...f, setComments: set, comments: read, respond };
}

test('comment mentions keep independent opt-in periods and never deliver skipped or withdrawn requests on retry', async () => {
  const f = await commentFixture(), { actor, owner } = f.ids;
  const allow = { includeReplies: true };
  await f.setComments(0);
  const own = (await f.posts.publish('actor', actor, { audience: 'friends', text: 'Root', createRequestId: 'actor_post' })).data.post;
  await f.discussion.discuss('owner', owner, { postId: own.postId, authorRef: f.friends.friendId(owner, actor),
    action: 'reply', text: 'On root', requestId: 'owner_reply', mentionAuthor: true });
  const [original] = (await f.comments()).mentions;
  assert.equal(original.postId, own.postId);
  await f.respond();
  await f.setComments(1, allow);
  await f.setComments(1, allow);
  await assert.rejects(f.setComments(1), conflict);
  await f.respond();
  assert.deepEqual(await f.comments(), { enabled: true, revision: 2, includeReplies: true, mentions: [original] });
  await f.setComments(2);
  assert.deepEqual(await f.comments(), { enabled: true, revision: 3, mentions: [original] });
  await f.setComments(3, allow);
  await f.friendship(false);
  await f.respond(2);
  await f.friendship(true);
  await f.respond(2);
  assert.deepEqual((await f.comments()).mentions, []);
  await f.respond(3);
  const [comment] = (await f.comments()).mentions;
  assert.equal(comment.postId, f.post.postId);
  await f.setComments(4, allow);
  assert.deepEqual((await f.comments(f.watch)).mentions, [comment]);
  assert.deepEqual((await socialAccountData(f.store).export(actor)).personalMentionSettings,
    { enabled: true, revision: 5, includeReplies: true });
  await f.setComments(5);
  assert.ok(f.retired());
  await f.setComments(6, allow);
  await f.respond(3);
  assert.deepEqual((await f.comments()).mentions, []);
  assert.equal((await f.view(f.post)).replies.length, 4);
});

test('comment mentions reject arbitrary, non-owner, dual, self and malformed targets', async () => {
  const f = await commentFixture(), { actor, other, owner } = f.ids;
  for (const patch of [{ includeReplies: false }, { enabled: false, includeReplies: true }, { authorEpoch: 1 }]) {
    await assert.rejects(f.setComments(0, patch), { status: 400 });
  }
  await f.setComments(0, { includeReplies: true });
  for (const patch of [{ mentionParent: false }, { mentionAuthor: true }, { target: actor }]) {
    await assert.rejects(f.respond(1, patch), { status: 400 });
  }
  const base = { postId: f.post.postId, action: 'reply', text: 'Comment', requestId: 'wrong_target', mentionParent: true };
  await assert.rejects(f.discussion.discuss('owner', owner, { ...base, authorRef: f.post.authorRef }), { status: 400 });
  await assert.rejects(f.discussion.discuss('other', other, { ...base, authorRef: f.friends.friendId(other, owner),
    parentId: f.parentId }), conflict);
  await assert.rejects((await commentFixture('public', 'owner')).respond(), conflict);
  assert.deepEqual(await f.respond(), { saved: true });
  await assert.rejects(f.discussion.discuss('owner', owner, { postId: base.postId, authorRef: f.post.authorRef,
    action: 'reply', text: 'Owner response', requestId: 'response_1', parentId: f.parentId }), conflict);
  assert.doesNotMatch(JSON.stringify([await f.view(f.post), await f.discussion.export(owner)]), /mention|Epoch|acct_/);
});

test('comment mentions verify the exact owner, root and comment on initial and scoped reads', async () => {
  for (const event of ['parent', 'root', 'hideParent', 'hideReply', 'hideRoot', 'unfriend', 'block', 'reverse', 'erase']) {
    const f = await commentFixture(event === 'unfriend' ? 'friends' : 'public');
    const { actor, owner } = f.ids, { postId } = f.post;
    await f.setComments(0, { includeReplies: true });
    await f.respond();
    let contributors;
    const data = await f.comments(f.watch, { captureContributors: ids => { contributors = ids; } });
    assert.deepEqual(contributors, [owner]);
    const authorRef = f.friends.friendId(actor, owner);
    const thread = (await f.discussion.thread('actor', actor, { authorRef, postId })).data;
    const { createdAt, replyId, author } = thread.replies[1];
    assert.deepEqual(data.mentions, [{ postId, authorRef, createdAt, replyId, author }]);
    const check = () => f.comments(undefined, { contributors });
    assert.deepEqual(await check(), data);
    if (event === 'parent') await f.removeParent();
    if (event === 'root') await f.posts.remove('owner', owner, { postId });
    if (event === 'hideParent' || event === 'hideReply') await moderatePersonalReply(f.store, {
      postId, authorId: event === 'hideParent' ? actor : owner,
      sourceBinding: { replyId: event === 'hideParent' ? f.parentId : replyId },
    }, 'report_comment', 'hide');
    if (event === 'hideRoot') await moderatePersonalPost(f.store, { authorId: owner, postId }, 'report_root', 'hide');
    if (event === 'erase') await f.discussion.erase(owner);
    if (event === 'unfriend') { await f.friendship(false); await f.friendship(true); }
    if (event === 'block' || event === 'reverse') {
      const [a, b] = event === 'block' ? [actor, owner] : [owner, actor];
      await f.discovery.blocks.block(a, b, 'Player');
      assert.deepEqual((await check()).mentions, []);
      const [{ id }] = await f.discovery.blocks.list(a);
      await f.discovery.blocks.unblock(a, id);
    }
    assert.equal(f.retired(), true, event);
    assert.deepEqual((await check()).mentions, [], event);
    assert.deepEqual((await f.comments()).mentions, [], event);
  }
});
