import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial, socialAccountData } from '../src/community-social-http.js';
import { watchPendingRead } from '../src/pending-read.js';

async function setup(audience = 'public') {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const ids = {}, accounts = [];
  for (const providerSubject of ['alice', 'bob', 'carol', 'dana']) {
    const accountId = await history.ensureAccount(providerSubject);
    ids[providerSubject] = accountId;
    accounts.push({ providerSubject, accountId });
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { accounts, areas: ['fixture-salem'] } });
  let clock = 100;
  const { posts, friends, discussion, moderation } = createCommunitySocial(discovery, () => ++clock);
  const draft = { text: 'Original post', createRequestId: 'post_0001', audience, topic: 'event' };
  const { data: { post } } = await posts.publish('alice', ids.alice, draft);
  const root = name => ({ postId: post.postId, authorRef: name === 'alice' ? post.authorRef : friends.friendId(ids[name], ids.alice) });
  const reply = async (name, text, parentId) => discussion.discuss(name, ids[name], { ...root(name), action: 'reply', text,
    requestId: 'request_' + ++clock, ...(parentId ? { parentId } : {}) });
  const thread = async name => (await discussion.thread(name, ids[name], root(name))).data;
  const call = async (name, op, body, watch) => (await moderation[op](name, ids[name], body, watch)).data;
  const grant = (name, revision = 1, scope = 'personal-content') => store.write('account-history/personal-report-grants-v1/' + ids[name] + '.json',
    { scope, active: true, revision });
  const report = (name, replyId, requestId = 'report_01') => call(name, 'report', {
    ...root(name), reason: 'spam', requestId, ...(replyId ? { replyId } : {}),
  });
  const queue = async (name = 'carol') => (await call(name, 'queue', { offset: 0 })).items;
  const review = (reportId, watch) => call('carol', 'review', { reportId }, watch);
  const decide = (reportId, action = 'hide', requestId = 'decide_01') => call('carol', 'decide', { reportId, action, requestId });
  await grant('carol');
  return { ids, draft, store, post, posts, thread, discussion, moderation, discovery, root, reply, grant, call, report, queue, review, decide };
}
const conflict = { status: 409 }, denied = { status: 403 };

test('only a different current personal reviewer can see a single Public post, no private audience, author or reporter bypass', async () => {
  for (const audience of ['friends', 'only-me']) {
    const f = await setup(audience);
    await assert.rejects(f.report('bob'), conflict);
    const privateResponse = await f.reply('alice', 'Private reply');
    assert.ok(privateResponse);
    await assert.rejects(f.report('bob', (await f.thread('alice')).replies[0].replyId), conflict);
    assert.deepEqual(await f.queue(), []);
  }
  const f = await setup();
  await assert.rejects(f.report('alice'), conflict);
  assert.deepEqual(await f.report('bob'), { saved: true });
  assert.deepEqual(await f.report('bob'), { saved: true });
  await f.grant('dana', 1, 'nearby-player-listing');
  assert.deepEqual(await f.call('dana', 'reviewer', {}), { reviewer: false });
  await assert.rejects(f.queue('dana'), denied);
  const [{ reportId }] = await f.queue();
  for (const name of ['alice', 'bob']) {
    await f.grant(name);
    assert.deepEqual(await f.queue(name), []);
    await assert.rejects(f.call(name, 'review', { reportId }), denied);
  }
  const releases = [], view = await f.review(reportId, (store, keys) => releases.push(watchPendingRead(store, keys)));
  assert.deepEqual(view.item, { text: f.draft.text, createdAt: f.post.createdAt });
  assert.ok(!JSON.stringify(view).includes('acct_'));
  assert.ok(!JSON.stringify([...f.store.values].filter(([path]) => path.includes('personal-report'))).includes(f.draft.text));
  assert.deepEqual(await f.decide(reportId), { state: 'hidden' });
  assert.ok(releases.map(finish => finish()).some(Boolean));
  assert.deepEqual(await f.decide(reportId), { state: 'hidden' });
  await assert.rejects(f.decide(reportId, 'decline'), conflict);
  await assert.rejects(f.posts.publish('alice', f.ids.alice, f.draft), conflict);
  assert.deepEqual((await f.posts.read('alice', f.ids.alice, {})).data.posts, []);
  await assert.rejects(f.thread('bob'), conflict);
  const data = socialAccountData(f.store);
  assert.deepEqual((await data.export(f.ids.alice)).personalPosts, [f.post]);
  assert.equal((await data.export(f.ids.bob)).personalReports[0].state, 'hidden');
  await data.reports.erase(f.ids.bob);
  assert.equal((await data.export(f.ids.bob)).personalReports, undefined);
  await assert.rejects(f.thread('dana'), conflict);
});

test('reply hide retires just its branch, preserving siblings, root, author export and a separate duplicate report', async () => {
  const f = await setup();
  await f.reply('bob', 'Reported text');
  const [{ replyId }] = (await f.thread('alice')).replies;
  await f.reply('alice', 'Nested', replyId);
  await f.reply('bob', 'Sibling');
  await assert.rejects(f.report('bob', replyId), conflict);
  await f.report('alice', replyId);
  await f.report('dana', replyId);
  const [first, other] = await f.queue();
  const detail = await f.review(first.reportId);
  assert.equal(detail.kind, 'reply');
  assert.equal(detail.item.text, 'Reported text');
  assert.ok(!JSON.stringify(detail).includes('Original post'));
  await f.decide(first.reportId);
  const view = await f.thread('alice');
  assert.deepEqual(view.post, f.post);
  assert.deepEqual(view.replies.map(row => row.text), ['Sibling']);
  assert.equal((await f.review(other.reportId)).canHide, false);
  await assert.rejects(f.decide(other.reportId), conflict);
  await f.decide(other.reportId, 'decline');
  assert.deepEqual(await f.queue(), []);
  await f.reply('bob', 'Next reply');
  assert.deepEqual((await f.thread('bob')).replies.map(row => row.text), ['Sibling', 'Next reply']);
  assert.deepEqual((await f.discussion.export(f.ids.bob))[0].replies.map(row => row.text), ['Reported text', 'Sibling', 'Next reply']);
  await assert.rejects(f.reply('dana', 'Hidden parent', replyId), conflict);
});

test('lost hide acknowledgement settles without re-exposing the source and cannot be converted to decline', async () => {
  for (const kind of ['post', 'reply']) {
    const f = await setup();
    let replyId;
    if (kind === 'reply') {
      await f.reply('bob', 'Reported text');
      replyId = (await f.thread('dana')).replies[0].replyId;
    }
    await f.report('dana', replyId);
    const [{ reportId }] = await f.queue();
    const update = f.store.update.bind(f.store);
    f.store.update = async (path, change, options) => {
      const value = await update(path, change, options);
      if (value?.moderation) {
        f.store.update = update;
        throw new Error('Lost acknowledgement');
      }
      return value;
    };
    await assert.rejects(f.decide(reportId), /Lost acknowledgement/);
    const pending = await f.review(reportId);
    assert.equal(pending.pendingHide, true);
    assert.equal(pending.canHide, true);
    assert.equal(pending.item, null);
    assert.equal(pending.canDecline, false);
    await assert.rejects(f.decide(reportId, 'decline'), conflict);
    assert.deepEqual(await f.decide(reportId, 'hide', 'recover_01'), { state: 'hidden' });
    if (replyId) assert.deepEqual((await f.thread('dana')).replies, []);
    else await assert.rejects(f.thread('bob'), conflict);
  }
});

test('reporter erasure fences a delayed hide after a block', async () => {
  const f = await setup();
  await f.report('bob');
  const [{ reportId }] = await f.queue();
  const update = f.store.update.bind(f.store);
  let resume, started;
  const paused = new Promise(resolve => { started = resolve; });
  const release = new Promise(resolve => { resume = resolve; });
  f.store.update = async (path, change, options) => {
    if (path.includes('personal-posts-v1/')) {
      f.store.update = update;
      return update(path, change, { beforeWrite: async () => {
        await options.beforeWrite();
        started();
        await release;
      } });
    }
    return update(path, change, options);
  };
  const hiding = f.decide(reportId);
  await paused;
  try {
    await f.discovery.blocks.block(f.ids.alice, f.ids.bob, 'Player');
    await f.moderation.reports.erase(f.ids.bob);
  } finally { resume(); }
  await assert.rejects(hiding);
  assert.equal((await f.thread('dana')).post.text, f.post.text);
  assert.deepEqual(await f.queue(), []);
});

test('uncommitted pending hide can be declined once the source is no longer visible', async () => {
  const f = await setup();
  await f.report('bob');
  const [{ reportId }] = await f.queue();
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change, options) => {
    if (path.includes('personal-posts-v1/')) {
      f.store.update = update;
      throw new Error('Source unavailable');
    }
    return update(path, change, options);
  };
  await assert.rejects(f.decide(reportId), /Source unavailable/);
  const current = await f.review(reportId);
  assert.equal(current.pendingHide, true);
  assert.ok(current.canHide && !current.canDecline);
  await f.discovery.blocks.block(f.ids.alice, f.ids.bob, 'Player');
  const stale = await f.review(reportId);
  assert.ok(stale.item === null && !stale.canHide && stale.canDecline);
  await assert.rejects(f.decide(reportId), conflict);
  await f.decide(reportId, 'decline', 'decline_pending');
  assert.equal((await f.thread('dana')).post.text, f.post.text);
});

test('reviewer grant rotation or block during final authority confirmation discards context', async () => {
  for (const event of ['revoke', 'block']) {
    const f = await setup();
    await f.report('bob');
    const [{ reportId }] = await f.queue();
    const authority = f.discovery.authority, run = authority.run.bind(authority);
    authority.run = async (...args) => {
      const result = await run(...args);
      authority.run = run;
      if (event === 'revoke') await f.grant('carol', 2);
      else await f.discovery.blocks.block(f.ids.alice, f.ids.carol, 'Player');
      return result;
    };
    await assert.rejects(f.review(reportId), event === 'block' ? conflict : denied);
  }
});

test('reported nested reply is unavailable when the parent is removed, including an already open review', async () => {
  const f = await setup();
  await f.reply('dana', 'Parent');
  const [{ replyId: parentId }] = (await f.thread('bob')).replies;
  await f.reply('bob', 'Reported child', parentId);
  const { replyId } = (await f.thread('alice')).replies[1];
  await f.report('alice', replyId);
  const [{ reportId }] = await f.queue();
  const guards = [];
  const view = await f.review(reportId, (store, keys) => guards.push(watchPendingRead(store, keys)));
  assert.equal(view.item.text, 'Reported child');
  await f.discussion.discuss('dana', f.ids.dana, { ...f.root('dana'), action: 'remove', requestId: 'remove_parent', replyId: parentId });
  assert.ok(guards.map(finish => finish()).some(Boolean));
  const stale = await f.review(reportId);
  assert.ok(!stale.item && !stale.canHide && stale.canDecline);
  await assert.rejects(f.decide(reportId), conflict);
  await f.decide(reportId, 'decline');
});

test('Public moderation archival pages and cleanup survive beyond 24 settled reports without exposing text', async () => {
  const f = await setup();
  for (let n = 0; n < 49; n++) {
    const { data: { post } } = await f.posts.publish('alice', f.ids.alice, { ...f.draft, createRequestId: 'archive_post_' + n });
    await f.call('bob', 'report', { ...f.root('bob'), postId: post.postId, requestId: 'archive_report_' + n, reason: 'other' });
    let row;
    for (let offset = 0; !row && offset < 24; offset += 6) {
      [row] = (await f.call('carol', 'queue', { offset })).items;
    }
    await f.decide(row.reportId, 'decline', 'decline_' + n);
    await f.posts.remove('alice', f.ids.alice, { postId: post.postId });
  }
  const data = socialAccountData(f.store), pages = {};
  const first = await data.export(f.ids.bob, pages);
  const last = await data.reports.exportPage(f.ids.bob, pages.personalReports);
  const rows = [...first.personalReports, ...last.rows];
  assert.equal(new Set(rows.map(row => row.reportId)).size, 49);
  assert.equal(last.nextCursor, null);
  assert.ok(rows.every(row => row.state === 'declined' && !Object.hasOwn(row, 'text')));
  await assert.rejects(data.reports.erase(f.ids.bob), { code: 'COMMUNITY_SOCIAL_CLEANUP_PENDING' });
  assert.equal(await data.reports.pending(f.ids.bob), true);
  await data.reports.erase(f.ids.bob);
  assert.equal(await data.reports.pending(f.ids.bob), false);
  assert.deepEqual(await data.reports.export(f.ids.bob), []);
});
