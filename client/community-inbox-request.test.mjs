import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const stale = error => error.code === 'UPDATES_STALE';
function fixture() {
  const lease = Object.freeze({ status: 'authorized', targetAccountId: 'acct_alice', uid: 'alice', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 });
  const source = { kind: 'pod-reply', podId: 'pod_test', postId: 'post_' + 'a'.repeat(64), replyId: 'comment_' + 'b'.repeat(64) };
  const item = { id: 'notice_' + digest(JSON.stringify({ recipientKey: digest(lease.targetAccountId), ...source })), ...source, createdAt: 1000, attention: 'quiet', read: false };
  const receipt = { targetAccountId: lease.targetAccountId, data: { items: [item], nextCursor: null } };
  const f = { lease, current: lease, item, receipt, calls: [], token: async captured => { assert.equal(captured, lease); return 'fixture'; } };
  f.fetch = async (path, init) => ({ status: path.endsWith('/read') ? 204 : 200, ok: true, text: async () => path.endsWith('/read') ? '' : JSON.stringify(receipt) });
  f.options = { getAccountAccess: () => f.current, isAccountAccessCurrent: captured => captured === f.current,
    getAccountToken: captured => f.token(captured), fetchImpl: (path, init) => { f.calls.push({ path, init, body: JSON.parse(init.body) }); return f.fetch(path, init); } };
  return f;
}
const load = async f => (await import('./community-inbox-request.mjs')).createCommunityInboxRequest(f.options);
test('Updates selected audience passes through the app’s pinned Discussions module and refreshes without changing selections', async t => {
  // The WeakMap handoff requires the same module instance on both sides.
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
  const [, path] = app.match(/from '([.]\/pod-group-request[.]mjs[?]v=\d+)'/);
  const { createPodDiscussionsRequest } = await import(path);
  const f = fixture(), selection = selectedWindow(f), streams = [];
  let audience = 'page-one';
  f.fetch = async (url, init) => {
    if (url.endsWith('/events')) {
      streams.push(init);
      return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    }
    if (url.endsWith('/open')) return Response.json(selection, { headers: { 'x-pod-audience': audience } });
    return Response.json(f.receipt);
  };
  const updates = (await load(f)).open();
  t.after(() => updates.close());
  await updates.opened;
  const selected = await updates.openNotice(f.item.id);
  assert.deepEqual(selected, selection);
  assert.equal(f.calls[0].init.headers['x-pod-audience'], undefined);
  assert.equal(f.calls[1].init.headers['x-pod-audience'], '1');
  const source = createPodDiscussionsRequest(f.options).fromSelection(updates.pinnedLease(), selected);
  t.after(() => source.close());
  await source.opened;
  let missed = 0;
  source.subscribe({ parentId: f.item.postId }, { onEntry: assert.fail, onClosed: assert.fail, onMissed: () => missed++ });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(streams[0].body).audience, ['page-one']);
  audience = 'page-two';
  const fresh = await updates.openNotice(f.item.id);
  source.trackSelection(fresh);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(streams[0].signal.aborted, true);
  assert.deepEqual(JSON.parse(streams[1].body).audience, ['page-one', 'page-two']);
  assert.equal(missed, 1);
  assert.deepEqual(fresh, selection);
  audience = 'bad.token';
  await assert.rejects(updates.openNotice(f.item.id), { code: 'UPDATES_TARGET_UNAVAILABLE' });
});
function selectedWindow(f) {
  const common = { createdAt: 1000, updatedAt: 1000, revision: 1, content: { text: 'Canonical text' }, author: { label: 'Bob' }, actions: { edit: false, cancel: false, remove: false }, isMine: false };
  return { targetAccountId: f.lease.targetAccountId, data: { podId: f.item.podId, parentId: f.item.postId, selectedReplyId: f.item.replyId,
    root: { ...common, id: f.item.postId, kind: 'post' }, entries: [{ ...common, id: f.item.replyId, kind: 'comment', parentId: f.item.postId }], parentRemoved: false, nextCursor: null } };
}

test('Updates activation sends only the owned notice and retains the original child lease', async () => {
  const f = fixture(), selection = selectedWindow(f);
  f.fetch = async path => ({ status: 200, ok: true, text: async () => JSON.stringify(path.endsWith('/open') ? selection : f.receipt) });
  const handle = (await load(f)).open(); await handle.opened;
  assert.deepEqual(await handle.openNotice(f.item.id), selection); assert.equal(handle.pinnedLease(), f.lease);
  assert.deepEqual(f.calls.at(-1).body, { targetAccountId: f.lease.targetAccountId, noticeId: f.item.id });
  await assert.rejects(handle.openNotice('notice_' + '0'.repeat(64)), error => error.code === 'UPDATES_INPUT');
});

test('meetup announcement v3 opens only its ordinary selected Discussions entry under the captured account', async () => {
  const f = fixture(), planId = 'plan_' + 'a'.repeat(64);
  const source = { kind: 'pod-meetup-announcement', podId: f.item.podId, planId };
  const id = 'notice_' + digest(JSON.stringify({ recipientKey: digest(f.lease.targetAccountId), ...source }));
  const item = { id, ...source, createdAt: 1000, attention: 'quiet', read: false };
  const entry = { id: planId, kind: 'meetup', createdAt: 1000, updatedAt: 1000, revision: 2, isMine: false,
    content: { title: 'Exact private meetup', startsAt: 5000, timeZone: 'UTC', place: { kind: 'private-area', label: 'Local area' }, status: 'scheduled' },
    author: { label: 'Bob' }, actions: { edit: false, cancel: false, remove: false } };
  const selection = { targetAccountId: f.lease.targetAccountId, data: { ...source, entry } };
  let receipt = selection;
  f.fetch = async path => ({ status: 200, ok: true, text: async () => JSON.stringify(path.endsWith('/open') ? receipt
    : { targetAccountId: f.lease.targetAccountId, data: { items: [item], nextCursor: null } }) });
  const updates = (await load(f)).open();
  assert.deepEqual((await updates.opened).data.items, [item]);
  assert.equal(f.calls[0].init.headers['x-community-updates-representation'], '5');
  const opened = await updates.openNotice(id);
  const { createPodDiscussionsRequest } = await import('./pod-group-request.mjs');
  const discussion = createPodDiscussionsRequest({ ...f.options,
    getAccountAccess: () => assert.fail('The selected meetup cannot recapture a different account.') });
  const child = discussion.fromMeetupAnnouncement(updates.pinnedLease(), opened);
  assert.deepEqual((await child.opened).data.entries, [entry]);
  receipt = { ...selection, data: { ...selection.data, participation: { state: 'confirmed' } } };
  await assert.rejects(updates.openNotice(id), error => error.code === 'UPDATES_UNAVAILABLE');
  f.current = { ...f.lease, targetAccountId: 'acct_other' };
  assert.equal(child.isCurrent(), false);
});


test('v4 challenge Update pins the listed exact challenge and starts a selected child without ordinary history', async () => {
  const f = fixture(), challengeId = 'challenge_' + 'a'.repeat(64), podId = f.item.podId;
  const source = { kind: 'pod-friendly-challenge', podId, challengeId };
  const id = 'notice_' + digest(JSON.stringify({ recipientKey: digest(f.lease.targetAccountId), ...source }));
  const item = { id, ...source, createdAt: 1000, attention: 'quiet', read: false };
  const selection = { targetAccountId: f.lease.targetAccountId, data: source };
  let reply = selection;
  f.fetch = async path => ({ status: 200, ok: true, text: async () => JSON.stringify(path.endsWith('/open') ? reply
    : { targetAccountId: f.lease.targetAccountId, data: { items: [item], nextCursor: null } }) });
  const updates = (await load(f)).open();
  assert.deepEqual((await updates.opened).data.items, [item]);
  const opened = await updates.openNotice(id);
  const { createPodDiscussionsRequest } = await import('./pod-group-request.mjs');
  const discussion = createPodDiscussionsRequest({ ...f.options, getAccountAccess: () => assert.fail('The selected Challenge recaptured the account.'),
    fetchImpl: () => assert.fail('The selected challenge read ordinary Discussions.') });
  const child = discussion.fromFriendlyChallenge(updates.pinnedLease(), opened);
  assert.deepEqual((await child.opened).data, { podId, entries: [], nextCursor: null });
  reply = { ...selection, data: { ...source, challengeId: 'challenge_' + 'b'.repeat(64) } };
  await assert.rejects(updates.openNotice(id), error => error.code === 'UPDATES_UNAVAILABLE');
  f.current = { ...f.lease, targetAccountId: 'acct_other' };
  assert.equal(child.isCurrent(), false);
});

test('selected window validation preserves parent-bound physical cursor beyond filtered following rows', async () => {
  const f = fixture(), selection = selectedWindow(f);
  selection.data.nextCursor = 'pc1.' + Buffer.from(JSON.stringify({ podId: f.item.podId, parentId: f.item.postId,
    direction: 'asc', key: 'i_0000000000001001_comment_' + 'c'.repeat(64) })).toString('base64url');
  const { validateSelectedReplyWindow } = await import('./pod-group-request.mjs');
  assert.equal(validateSelectedReplyWindow(selection, f.lease.targetAccountId).data.nextCursor, selection.data.nextCursor);
});

test('selected Discussions handle initializes canonical rows under provided A without account recapture or network open', async () => {
  const f = fixture(), selection = selectedWindow(f);
  const { createPodDiscussionsRequest } = await import('./pod-group-request.mjs');
  const source = createPodDiscussionsRequest({ ...f.options, getAccountAccess: () => assert.fail('Child recaptured an account'),
    fetchImpl: async (_path, init) => { f.calls.push({ body: JSON.parse(init.body) }); return { status: 200, ok: true, text: async () => JSON.stringify({ targetAccountId: f.lease.targetAccountId,
      data: { podId: f.item.podId, parentId: f.item.postId, entries: selection.data.entries, parentRemoved: false, nextCursor: null } }) }; } });
  const handle = source.fromSelection(f.lease, selection), opened = await handle.opened;
  assert.deepEqual(opened.data.entries, [selection.data.root]); assert.equal(f.calls.length, 0);
  await handle.comments(f.item.postId, { limit: 5 }); assert.equal(f.calls[0].body.targetAccountId, f.lease.targetAccountId);
  f.current = { ...f.lease, targetAccountId: 'acct_bob' }; assert.equal(handle.isCurrent(), false);
  await assert.rejects(handle.comments(f.item.postId), error => error.code === 'POD_GROUP_STALE');
});

test('Updates request uses provided A, validated owned list metadata and an empty204 read response', async () => {
  const f = fixture(), handle = (await load(f)).open();
  assert.deepEqual(await handle.opened, f.receipt);
  assert.equal(await handle.markRead(f.item.id), undefined);
  assert.deepEqual(f.calls.map(call => call.body), [{ targetAccountId: f.lease.targetAccountId, limit: 20, cursor: null }, { targetAccountId: f.lease.targetAccountId, noticeId: f.item.id }]);
  for (const call of f.calls) { assert.equal(call.init.cache, 'no-store'); assert.equal(call.init.credentials, 'omit'); assert.equal(call.init.redirect, 'error'); }
});

test('Updates settings validate fixed-A preferences and capture an absolute SET before token waits', async () => {
  const f = fixture(), handle = (await load(f)).open(); await handle.opened;
  const preferences = { mode: 'off', ownPostReplies: true, globalEpoch: 1, replyEpoch: 0, pods: {} };
  f.fetch = async path => ({ status: path.endsWith('/set') ? 204 : 200, ok: true, text: async () => path.endsWith('/set') ? '' : JSON.stringify({ targetAccountId: f.lease.targetAccountId, data: { preferences } }) });
  assert.deepEqual((await handle.preferences()).data.preferences, preferences);
  const gate = deferred(); f.token = () => gate.promise; const patch = { mode: 'quiet' }, pending = handle.setPreferences(patch); patch.mode = 'off'; gate.release('fixture');
  assert.equal(await pending, undefined); assert.deepEqual(f.calls.at(-1).body, { targetAccountId: f.lease.targetAccountId, change: { mode: 'quiet' } });
  const count = f.calls.length; await assert.rejects(handle.setPreferences({ mode: 'off', ownPostReplies: false })); assert.equal(f.calls.length, count);
});

test('Mark all uses one captured-account request and never automatically replays an unknown ACK', async () => {
  const f = fixture(), handle = (await load(f)).open(); await handle.opened;
  f.fetch = async () => { throw new Error('UNKNOWN'); }; const before = f.calls.length;
  await assert.rejects(handle.markAllRead(), error => error.code === 'UPDATES_UNAVAILABLE'); assert.equal(f.calls.length, before + 1);
  assert.deepEqual(f.calls.at(-1).body, { targetAccountId: f.lease.targetAccountId }); assert.match(f.calls.at(-1).path, /read-all$/);
  f.fetch = async () => ({ status: 204, ok: true, text: async () => '' }); assert.equal(await handle.markAllRead(), undefined);
  const gate = deferred(); f.token = () => gate.promise; const pending = handle.markAllRead(), denied = assert.rejects(pending, stale);
  f.current = { ...f.lease, targetAccountId: 'acct_bob' }; gate.release('fixture'); await denied; assert.equal(f.calls.length, before + 2);
});

test('Updates request guest access never acquires tokens or reaches transport', async () => {
  const f = fixture(); f.current = { status: 'guest' }; f.token = f.fetch = () => assert.fail('Guest reached dependency');
  await assert.rejects((await load(f)).open().opened, error => error.code === 'UPDATES_AUTH');
});

test('Updates request captures bounded page input before token awaits', async () => {
  const f = fixture(), gate = deferred(); f.token = () => gate.promise;
  const input = { limit: 1 }, handle = (await load(f)).open(input); input.limit = 20;
  gate.release('fixture'); await handle.opened;
  assert.equal(f.calls[0].body.limit, 1);
});

for (const phase of ['token', 'text']) test(`Updates request retires held ${phase} work without adopting B`, async () => {
  const f = fixture(), gate = deferred(), entered = deferred();
  if (phase === 'token') f.token = async () => { entered.release(); return gate.promise; };
  else f.fetch = async () => ({ status: 200, ok: true, text: async () => { entered.release(); await gate.promise; return JSON.stringify(f.receipt); } });
  const handle = (await load(f)).open(), denied = assert.rejects(handle.opened, stale); await entered.promise;
  f.current = Object.freeze({ ...f.lease, targetAccountId: 'acct_bob', hostEpoch: 2, sessionKey: {} }); gate.release('fixture');
  await denied; assert.equal(handle.isCurrent(), false);
  if (phase === 'token') assert.equal(f.calls.length, 0);
});

test('Updates request close aborts owned work and cannot retire a newer owner', async () => {
  const f = fixture(), controller = await load(f), first = controller.open(); await first.opened;
  const second = controller.open(); await second.opened; first.close();
  assert.equal(first.isCurrent(), false); assert.equal(second.isCurrent(), true);
  assert.equal(f.calls[0].init.signal.aborted, true);
  second.close(); assert.equal(f.calls[1].init.signal.aborted, true);
});

test('Updates request rejects mismatched metadata, unsafe receipts and nonempty read ACKs', async () => {
  const f = fixture(), controller = await load(f);
  f.fetch = async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ ...f.receipt, targetAccountId: 'acct_other' }) });
  await assert.rejects(controller.open().opened, error => error.code === 'UPDATES_UNAVAILABLE');
  f.fetch = async path => ({ status: path.endsWith('/read') ? 204 : 200, ok: true, text: async () => path.endsWith('/read') ? '{}' : JSON.stringify(f.receipt) });
  const handle = controller.open(); await handle.opened;
  await assert.rejects(handle.markRead(f.item.id), error => error.code === 'UPDATES_UNAVAILABLE');
});

test('only a current device mismatch permits fresh enrollment after a category edit', async () => {
  const f = fixture(), categories = ['pod-reply'], subscription = digest('browser');
  const handle = (await load(f)).open(); await handle.opened;
  let code = 'INBOX_PUSH_DIFFERENT_DEVICE', status = 409;
  f.fetch = async () => Response.json({ error: { code } }, { status });
  assert.equal(await handle.setPushCategories(3, subscription, categories), null);
  assert.equal(f.calls.at(-1).path, '/api/community/updates/push/categories');
  assert.deepEqual(f.calls.at(-1).body, { targetAccountId: f.lease.targetAccountId, expectedGeneration: 3, change: { subscription, categories } });
  status = 503;
  await assert.rejects(handle.setPushCategories(3, subscription, categories), { code: 'UPDATES_UNAVAILABLE' });
  status = 409; code = 'INBOX_PUSH_CONFLICT';
  await assert.rejects(handle.setPushCategories(3, subscription, categories), { code: 'UPDATES_PUSH_CHANGED' });
  f.current = null;
  await assert.rejects(handle.setPushCategories(3, subscription, categories), stale);
});

test('quiet hours pin the signed-in account, validate the response and reject a stale save', async () => {
  const f = fixture(), hours = { start: '20:30', end: '06:00', timeZone: 'America/Los_Angeles' };
  const device = { enabled: true, generation: 3, categories: ['pod-mention'], publicKey: 'B' + 'a'.repeat(86) };
  let stored = hours;
  const pending = deferred();
  f.fetch = async path => {
    if (path.endsWith('/hours')) await pending.promise;
    return Response.json(path.endsWith('/list') ? f.receipt : { targetAccountId: f.lease.targetAccountId, data: { ...device, quietHours: stored } });
  };
  const handle = (await load(f)).open(); await handle.opened;
  assert.deepEqual((await handle.pushState()).quietHours, hours);
  stored = { ...hours, privateNote: 'invalid' };
  await assert.rejects(handle.pushState());
  const second = (await load(f)).open(); await second.opened;
  const change = second.setQuietHours(3, hours);
  await new Promise(setImmediate);
  assert.deepEqual(f.calls.at(-1).body, { targetAccountId: f.lease.targetAccountId, expectedGeneration: 3, quietHours: hours });
  f.current = null; stored = hours; pending.release();
  await assert.rejects(change, stale);
});
