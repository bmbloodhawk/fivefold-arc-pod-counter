import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { friendId } from '../src/community-friendship-store.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { CommunityMessageReports } from '../src/community-message-reports.js';
import { messageGrantKey, PersonalMessageStore } from '../src/community-personal-messages-store.js';
import { CommunityPersonalMessages } from '../src/community-personal-messages.js';
import { socialAccountData } from '../src/community-social-http.js';
import { watchPendingRead } from '../src/pending-read.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {}, names = ['sender', 'recipient', 'reviewer'];
  for (const name of names) ids[name] = await accountHistory.ensureAccount(name);
  const manifest = { areas: ['fixture-salem'], accounts: names.map(providerSubject => ({ providerSubject, accountId: ids[providerSubject] })) };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  const messages = new PersonalMessageStore(store), reports = new CommunityMessageReports(discovery, () => 17);
  const { sender, recipient, reviewer } = ids;
  const grant = { scope: 'private-message', active: true, revision: 1 };
  await store.write(messageGrantKey(reviewer), grant);
  // A retained conversation without any current contact permission.
  await messages.register(sender, recipient, async () => {});
  const send = n => messages.append(sender, recipient, { text: 'Private body ' + n, requestId: 'message_' + n }, n, async () => {});
  await send(1);
  const call = async (verb, actor, body, watch) => (await reports['message-' + verb](actor, ids[actor], body, watch)).data;
  const input = { friendId: friendId(recipient, sender), messageId: (await messages.history(sender, recipient))[0].messageId,
    requestId: 'report_1', reason: 'spam' };
  const submit = (body = input) => call('report', 'recipient', body);
  const queue = (offset = 0) => call('queue', 'reviewer', { offset });
  const guards = [], watch = (s, keys) => guards.push(watchPendingRead(s, keys));
  const retired = () => guards.splice(0).map(finish => finish()).some(Boolean);
  return { ids, discovery, store, messages, input, call, submit, queue, send, watch, retired, grant };
}

test('report and review leave sender transcript and export unchanged, with only a reference in recipient export', async () => {
  const { ids, discovery, store, input, call, submit, queue, watch, retired } = await fixture();
  const offline = socialAccountData(store);
  const before = await offline.export(ids.sender);
  const active = new CommunityPersonalMessages(discovery);
  await active.messages('sender', ids.sender, { friendId: friendId(ids.sender, ids.recipient) }, watch);
  await submit();
  await submit();
  await assert.rejects(submit({ ...input, reason: 'other' }), { status: 409 });
  const { items: [{ reportId }] } = await queue();
  const receipt = { reportId, requestId: 'review_1' };
  await call('reviewed', 'reviewer', receipt);
  await call('reviewed', 'reviewer', receipt);
  await submit();
  assert.equal(retired(), false);
  assert.deepEqual(await offline.export(ids.sender), before);
  assert.deepEqual((await offline.export(ids.recipient)).personalMessageReports, [
    { reportId, messageId: input.messageId, reason: 'spam', submittedAt: 17, state: 'reviewed' },
  ]);
  assert.deepEqual(await queue(), { items: [], more: false });
  assert.doesNotMatch(JSON.stringify([...store.values].filter(([path]) => path.includes('message-reports-v1'))), /Private body|acct_/);
});

test('bounded queue pages never load transcripts, retained source is exact and unrelated activity stays private', async () => {
  const { ids, store, input, call, submit, queue, send, messages, watch, retired } = await fixture();
  for (let n = 2; n <= 7; n++) await send(n);
  const history = await messages.history(ids.sender, ids.recipient);
  for (const [n, { messageId }] of history.entries()) await submit({ ...input, messageId, requestId: 'submission_' + n });
  const read = store.read.bind(store);
  store.read = path => { assert.ok(!path.includes('personal-messages-v1')); return read(path); };
  const first = await queue(), last = await queue(6);
  assert.equal(first.items.length, 6);
  assert.equal(first.more, true);
  assert.equal(last.items.length, 1);
  assert.equal(last.more, false);
  assert.equal(new Set([...first.items, ...last.items].map(row => row.reportId)).size, 7);
  store.read = read;
  const { reportId } = last.items[0];
  await call('review', 'reviewer', { reportId }, watch);
  await send(8);
  assert.equal(retired(), false);
  await call('review', 'reviewer', { reportId }, watch);
  await messages.erase(ids.reviewer);
  assert.equal(retired(), true);
  assert.equal(await read(messageGrantKey(ids.reviewer)), null);
  assert.equal(await messages.pending(ids.reviewer), false);
});

test('either reviewer conflict blocks context and receipt, including grant rotation while opening', async () => {
  const { ids, store, input, discovery, call, submit, queue, grant, watch, retired } = await fixture();
  await submit();
  const { items: [{ reportId }] } = await queue();
  const read = store.read.bind(store);
  store.read = async path => {
    if (path.includes('personal-messages-v1')) await store.write(messageGrantKey(ids.reviewer), { ...grant, revision: 2 });
    return read(path);
  };
  await assert.rejects(call('review', 'reviewer', { reportId }), { status: 403 });
  store.read = read;
  for (const actor of ['recipient', 'sender']) {
    await store.write(messageGrantKey(ids[actor]), grant);
    await assert.rejects(call('reviewed', actor, { reportId, requestId: input.requestId }), { status: 409 });
    await call('review', 'reviewer', { reportId }, watch);
    await discovery.blocks.block(ids[actor], ids.reviewer, 'Reviewer');
    assert.equal(retired(), true);
    assert.deepEqual(await queue(), { items: [], more: false });
    await assert.rejects(call('review', 'reviewer', { reportId }), { status: 409 });
    await assert.rejects(call('reviewed', 'reviewer', { reportId, requestId: input.requestId }), { status: 409 });
    await discovery.blocks.unblock(ids[actor], (await discovery.blocks.list(ids[actor]))[0].id);
  }
});

test('erasing either actor fences a delayed first report even after source verification', async () => {
  for (const actor of ['sender', 'recipient']) {
    const { ids, store, messages, submit, queue } = await fixture();
    const update = store.update.bind(store);
    store.update = async (path, change, options) => {
      if (!path.includes('message-reports-v1')) return update(path, change, options);
      store.update = update;
      return update(path, change, { beforeWrite: async () => {
        await options.beforeWrite();
        await messages.erase(ids[actor]);
      } });
    };
    await assert.rejects(submit(), { status: 409 });
    assert.deepEqual(await queue(), { items: [], more: false });
    assert.doesNotMatch(JSON.stringify([...store.values]), /message_report_|Private body/);
  }
});

for (const [left, right] of [['sender', 'reviewer'], ['reviewer', 'recipient']]) {
  test('reported text stays private after a remote block during source read by ' + left, async () => {
    const { ids, store, submit, queue, call } = await fixture();
    await submit();
    const { items: [{ reportId }] } = await queue();
    const read = store.read.bind(store);
    // One backing store, separate watcher identities as on separate workers.
    const remote = new MeetupInvitationBlocks({ read, update: store.update.bind(store) });
    let changed = false;
    store.read = async path => {
      const result = await read(path);
      if (!changed && path.includes('personal-messages-v1/')) {
        changed = true;
        await remote.block(ids[left], ids[right], 'Player');
      }
      return result;
    };
    await assert.rejects(call('review', 'reviewer', { reportId }), { status: 409 });
    assert.ok(changed);
    assert.deepEqual(await queue(), { items: [], more: false });
    await assert.rejects(call('reviewed', 'reviewer', { reportId, requestId: 'review_late' }), { status: 409 });
  });
}
