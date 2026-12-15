import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { CommunityInboxStore, inboxNoticeId } from '../src/community-inbox-store.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const event = (n = 1) => ({ kind: 'pod-reply', podId: 'pod_private', postId: 'post_' + 'a'.repeat(64),
  replyId: 'comment_' + n.toString(16).padStart(64, '0'), attention: 'quiet' });
const key = account => createHash('sha256').update(account).digest('hex');
const root = account => 'community-inbox-v1/recipient_' + key(account);
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
async function fixture(t, options) {
  const database = await startCompetitionRestFixture(options); t.after(() => database.close());
  const writer = (fetchImpl = fetch) => {
    const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl });
    ledger.accessToken = async () => 'local-fixture-only'; return ledger;
  };
  return { database, writer, inbox: (fetchImpl, now = () => 1000) => new CommunityInboxStore({ store: writer(fetchImpl), now }) };
}

test('reading an already marked Update or one covered by Mark all never repeats a PUT', async t => {
  const f = await fixture(t), inbox = f.inbox();
  const first = await inbox.append('acct_A', event(1)), second = await inbox.append('acct_A', event(2));
  assert.equal((await inbox.markRead('acct_A', first.id)).read, true);
  const repeat = async id => {
    const before = f.database.calls.length;
    assert.equal((await f.inbox().markRead('acct_A', id)).read, true);
    assert.deepEqual(f.database.calls.slice(before).map(call => call.method), ['GET', 'GET', 'GET']);
  };
  await repeat(first.id);
  await inbox.markAllRead('acct_A');
  await repeat(second.id);
});

test('legacy registrations cannot authorize or mark a notice that requires its own visible phase', async t => {
  const f = await fixture(t), writer = f.writer(), inbox = f.inbox(), owner = 'acct_A';
  const planId = 'plan_' + 'a'.repeat(64), podId = 'pod_private', attention = 'quiet';
  const supported = { includeInvitations: true, includeAnnouncements: true, includeFriendlyChallenges: true, includeMentions: true };
  for (const value of [
    { kind: 'pod-invitation', planId, planRevision: 1, invitationId: 'inv_' + 'b'.repeat(64) },
    { kind: 'pod-meetup-announcement', planId },
    { kind: 'pod-mention', postId: 'post_' + 'c'.repeat(64) },
    { kind: 'pod-friendly-challenge', challengeId: 'challenge_' + 'd'.repeat(64) },
  ]) {
    const id = inboxNoticeId(key(owner), { ...value, podId });
    await writer.update(root(owner) + '/head.json', () => ({ schemaVersion: 1, state: 'active', notices: { [id]: { createdAt: 1000, attention } } }));
    await writer.update(root(owner) + '/rows/i_0000000000001000_' + id + '.json',
      () => ({ schemaVersion: 1, state: 'active', id, ...value, podId, attention, createdAt: 1000, read: false }));
    const start = f.database.calls.length;
    assert.equal(await inbox.get(owner, id), null);
    assert.equal(await inbox.markRead(owner, id, supported), null);
    await inbox.markAllRead(owner, true, true, true, true);
    assert.ok(f.database.calls.slice(start).every(call => call.method === 'GET'));
  }
});

test('native preferences survive an unknown ACK without duplicate epochs and erase through fresh adapters', { timeout: 10000 }, async t => {
  const f = await fixture(t); let lost = false;
  const faulty = f.inbox(async (url, options) => {
    const response = await fetch(url, options);
    if (!lost && options?.method === 'PUT' && new URL(url).pathname.endsWith('/head.json')) { lost = true; await response.arrayBuffer(); throw new Error('UNKNOWN_PREFERENCE_ACK'); }
    return response;
  });
  await assert.rejects(faulty.setPreferences('acct_A', { mode: 'off' }), { code: 'INBOX_STORAGE' }); assert.equal(lost, true);
  assert.equal((await f.inbox().preferences('acct_A')).globalEpoch, 1);
  assert.equal((await f.inbox().setPreferences('acct_A', { mode: 'off' })).globalEpoch, 1);
  assert.deepEqual(await f.inbox().eraseAccount('acct_A'), { erased: true });
  await assert.rejects(f.inbox().setPreferences('acct_A', { mode: 'quiet' }), { code: 'INBOX_CLOSED' });
});

for (const failurePhase of ['row', 'retire-head']) test(`native delivered source retains cleanup routing after job retirement and parent erasure (${failurePhase})`, { timeout: 10000 }, async t => {
  const f = await fixture(t), store = f.writer(), { PodGroupStore } = await import('../src/pod-group-store.js');
  const { deliveryChange, workRecord, replyWorkPath } = await import('../src/community-reply-state.js');
  const point = new PodGroupStore({ store, now: () => 1000 }), inbox = new CommunityInboxStore({ store });
  const parent = { podId: 'pod_native', ownerId: 'acct_A', kind: 'post', createRequestId: 'native_parent_01' };
  const rootEntry = await point.stage(parent, { text: 'Parent' }); await point.publish(parent, 1);
  const child = { podId: parent.podId, ownerId: 'acct_B', kind: 'comment', parentId: rootEntry.id, createRequestId: 'native_delivery_01' };
  await point.stage(child, { text: 'Independent reply' }); const prepared = await point.prepareReplyDelivery(child, 300000);
  const route = { workId: prepared.decision.workId, podId: child.podId, postId: rootEntry.id, replyId: prepared.placement.id,
    replyKey: prepared.placement.key, parentKey: 'i_0000000000001000_' + rootEntry.id };
  const reserved = await inbox.reserveDelivery('acct_A', { ...route, admission: { globalEpoch: 0, replyEpoch: 0, podEpoch: 0,
    recipientIdentityId: 'identity_A', recipientMemberId: 'member_A', recipientMembershipRevision: 0 } });
  await deliveryChange(store, replyWorkPath(route.workId), () => ({ schemaVersion: 1, state: 'preparing', ...route, expiresAt: 300000,
    recipientKey: reserved.recipientKey, reservationDigest: reserved.reservationDigest }), workRecord);
  await point.publish(child, 1, undefined, { v: 1, decision: 'owed', workId: route.workId, noticeId: reserved.id, recipientKey: reserved.recipientKey, reservationDigest: reserved.reservationDigest });
  await inbox.materializeDelivery(reserved.recipientKey, reserved.id, route.workId, reserved.reservationDigest);
  await inbox.makeDeliveryVisible(reserved.recipientKey, reserved.id, route.workId, reserved.reservationDigest);
  await deliveryChange(store, replyWorkPath(route.workId), () => ({ schemaVersion: 1, state: 'closed' }), workRecord);
  await inbox.markAllRead('acct_A');
  const start = f.database.calls.length;
  await inbox.materializeDelivery(reserved.recipientKey, reserved.id, route.workId, reserved.reservationDigest);
  assert.equal(await inbox.makeDeliveryVisible(reserved.recipientKey, reserved.id, route.workId, reserved.reservationDigest), true);
  await inbox.markAllRead('acct_A');
  assert.equal((await inbox.get('acct_A', reserved.id)).read, true);
  assert.ok(f.database.calls.slice(start).every(call => call.method === 'GET'), 'late delivery and repeated Mark all should make no writes');
  await point.erase(parent); assert.equal((await point.readPublished(child)).content.text, 'Independent reply');
  let failed = false;
  const faulty = new PodGroupStore({ store: f.writer(async (url, options) => {
    const path = new URL(url).pathname, body = options?.method === 'PUT' ? JSON.parse(options.body) : null;
    if (!failed && body && (failurePhase === 'row' ? path.includes('/rows/') && body.state === 'closed'
      : path.endsWith('/head.json') && body.state === 'active' && !body.notices?.[reserved.id])) {
      failed = true; throw new Error('UNKNOWN_NOTICE_CLOSURE');
    }
    return fetch(url, options);
  }) });
  await assert.rejects(faulty.erase(child), { code: 'GROUP_CONTENT_STORAGE' }); assert.equal(failed, true);
  await new PodGroupStore({ store: f.writer() }).erase(child); assert.equal(await inbox.get('acct_A', reserved.id), null);
  const state = await inbox.finalizeExportState('acct_A', await inbox.prepareExportState('acct_A'));
  assert.deepEqual(state.deliveryOperations, []);
  assert.deepEqual(await inbox.list('acct_A'), { items: [], nextCursor: null });
  assert.deepEqual(f.database.read(replyWorkPath(route.workId)), { schemaVersion: 1, state: 'closed' });
});

test('native source erase fences a held recipient reservation before its first slot exists', { timeout: 10000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let armed = false, held = false;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => { if (armed && !held && path.endsWith('/head.json')) { held = true; entered.release(); await gate.promise; } } });
  const store = f.writer(), { PodGroupStore } = await import('../src/pod-group-store.js'), { deliveryChange, workRecord, replyWorkPath } = await import('../src/community-reply-state.js');
  const point = new PodGroupStore({ store, now: () => 1000 }), inbox = new CommunityInboxStore({ store });
  const parent = { podId: 'pod_native', ownerId: 'acct_A', kind: 'post', createRequestId: 'late_parent_01' }, post = await point.stage(parent, { text: 'Parent' }); await point.publish(parent, 1);
  const child = { podId: parent.podId, ownerId: 'acct_B', kind: 'comment', parentId: post.id, createRequestId: 'late_reply_001' }; await point.stage(child, { text: 'Unpublished' });
  const prepared = await point.prepareReplyDelivery(child, 300000), route = { workId: prepared.decision.workId, podId: child.podId, postId: post.id, replyId: prepared.placement.id, replyKey: prepared.placement.key, parentKey: 'i_0000000000001000_' + post.id };
  const admission = { globalEpoch: 0, replyEpoch: 0, podEpoch: 0, recipientIdentityId: 'identity_A', recipientMemberId: 'member_A', recipientMembershipRevision: 0 };
  const recipientKey = key('acct_A'), id = 'notice_' + key(JSON.stringify({ recipientKey, kind: 'pod-reply', podId: route.podId, postId: route.postId, replyId: route.replyId }));
  const reservationDigest = key(JSON.stringify({ recipientKey, id, ...route, admission }));
  await deliveryChange(store, replyWorkPath(route.workId), () => ({ schemaVersion: 1, state: 'preparing', ...route, expiresAt: 300000, recipientKey, reservationDigest }), workRecord);
  armed = true; const running = inbox.reserveDelivery('acct_A', { ...route, admission }).then(saved => ({ saved }), error => ({ error })); await entered.promise;
  try { await point.erase(child); } finally { gate.release(); }
  const outcome = await running, state = await inbox.finalizeExportState('acct_A', await inbox.prepareExportState('acct_A'));
  assert.deepEqual(state.deliveryOperations, []); assert.equal(outcome.error?.code, 'INBOX_STORAGE');
  assert.deepEqual(f.database.read(replyWorkPath(route.workId)), { schemaVersion: 1, state: 'closed' });
});

test('native ordered export across fresh adapters is bounded, read-only and retains read state', { timeout: 10000 }, async t => {
  const f = await fixture(t), left = f.inbox();
  const rows = [];
  for (let n = 1; n <= 23; n++) rows.push(await left.append('acct_A', event(n)));
  await f.inbox().markRead('acct_A', rows[0].id);
  const start = f.database.calls.length, page = await f.inbox().exportPage('acct_A');
  const rest = await f.inbox().exportPage('acct_A', { cursor: page.nextCursor });
  assert.equal(page.items.length, 20); assert.equal(rest.items.length, 3); assert.equal(rest.nextCursor, null);
  assert.deepEqual([...page.items, ...rest.items].map(row => row.id), rows.map(row => row.id).sort().reverse());
  assert.equal([...page.items, ...rest.items].find(row => row.id === rows[0].id).read, true);
  const calls = f.database.calls.slice(start);
  assert.ok(calls.every(call => call.method === 'GET'));
  assert.ok(calls.every(call => call.path !== '/' + root('acct_A') + '.json'));
  const pages = calls.filter(call => call.query);
  assert.equal(pages.length, 2); assert.ok(pages.every(call => call.returnedEntries <= 22 && call.query.includes('limitToLast=')));
  assert.ok(!JSON.stringify(f.database.read(root('acct_A') + '.json')).includes('acct_A'));
  t.diagnostic(JSON.stringify({ exportReads: calls.length, queryRows: pages.map(call => call.returnedEntries),
    responseBytes: calls.reduce((sum, call) => sum + (call.responseBytes ?? 0), 0) }));
});

test('native Mark all freezes its set through a real losing ETag and preserves prepared export read state', { timeout: 10000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let armed = false, held = false, firstId;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (armed && !held && path.endsWith('/head.json')) { held = true; entered.release(); await gate.promise; }
  } });
  const inbox = f.inbox(), slots = [];
  for (let n = 1; n <= 2; n++) {
    const source = event(n), route = { workId: 'reply_' + key(JSON.stringify({ podId: source.podId, replyId: source.replyId })), podId: source.podId,
      postId: source.postId, replyId: source.replyId, parentKey: 'i_0000000000001000_' + source.postId, replyKey: 'i_0000000000001000_' + source.replyId,
      admission: { globalEpoch: 0, replyEpoch: 0, podEpoch: 0, recipientIdentityId: 'identity_A', recipientMemberId: 'member_A', recipientMembershipRevision: 0 } };
    const slot = await inbox.reserveDelivery('acct_A', route); await inbox.materializeDelivery(slot.recipientKey, slot.id, route.workId, slot.reservationDigest); slots.push({ route, slot });
  }
  const [a, b] = slots; firstId = a.slot.id; await inbox.makeDeliveryVisible(a.slot.recipientKey, a.slot.id, a.route.workId, a.slot.reservationDigest);
  const proof = await inbox.prepareExportPage('acct_A'); armed = true;
  const pending = f.inbox().markAllRead('acct_A'); await entered.promise;
  try { await inbox.makeDeliveryVisible(b.slot.recipientKey, b.slot.id, b.route.workId, b.slot.reservationDigest); } finally { gate.release(); }
  await pending; assert.ok(f.database.conflicts > 0);
  assert.equal((await f.inbox().get('acct_A', a.slot.id)).read, true); assert.equal((await f.inbox().get('acct_A', b.slot.id)).read, false);
  assert.equal((await inbox.finalizeExportPage('acct_A', proof)).items[0].read, false);
});

for (const phase of ['head', 'row']) {
  test(`erase fences an absent row while append is held at ${phase}, with actual losing ETag`, { timeout: 10000 }, async t => {
    const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
    const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
      if (!held && (phase === 'head' ? path.endsWith('/head.json') : path.includes('/rows/'))) {
        held = true; entered.release(); await gate.promise;
      }
    } });
    const running = f.inbox().append('acct_A', event()), denied = assert.rejects(running, { code: 'INBOX_CLOSED' });
    await entered.promise;
    try { assert.deepEqual(await f.inbox().eraseAccount('acct_A'), { erased: true }); } finally { gate.release(); }
    await denied; assert.ok(f.database.conflicts > 0);
    assert.deepEqual(f.database.read(root('acct_A') + '/head.json'), { schemaVersion: 1, state: 'closed' });
    const data = f.database.read(root('acct_A') + '/rows.json');
    assert.ok(data === null || Object.values(data).every(row => row.state === 'closed' && Object.keys(row).length === 2));
  });
}

test('concurrent same-event registration uses the winning time and one canonical row', { timeout: 10000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (!held && path.endsWith('/head.json')) { held = true; entered.release(); await gate.promise; }
  } });
  const delayed = f.inbox(undefined, () => 1000).append('acct_A', event());
  await entered.promise;
  let winner;
  try { winner = await f.inbox(undefined, () => 9000).append('acct_A', event()); } finally { gate.release(); }
  assert.deepEqual(await delayed, winner); assert.equal(winner.createdAt, 9000);
  assert.ok(f.database.conflicts > 0);
  assert.deepEqual(Object.keys(f.database.read(root('acct_A') + '/rows.json')), ['i_0000000000009000_' + winner.id]);
});

for (const phase of ['registration', 'row', 'mark', 'close-head', 'close-row', 'retire-head']) {
  test(`lost ${phase} ACK resumes through a fresh native adapter without retarget or resurrection`, { timeout: 10000 }, async t => {
    const f = await fixture(t), normal = f.inbox();
    const cleanup = phase.startsWith('close') || phase === 'retire-head';
    let saved;
    if (cleanup || phase === 'mark') saved = await normal.append('acct_A', event());
    let lost = false;
    const faulty = f.inbox(async (url, options) => {
      const response = await fetch(url, options);
      if (!lost && options?.method === 'PUT' && response.ok) {
        const path = new URL(url).pathname, body = JSON.parse(options.body), head = path.endsWith('/head.json');
        const matches = phase === 'registration' ? head && body.state === 'active'
          : phase === 'row' ? !head && body.state === 'active'
            : phase === 'mark' ? !head && body.read === true
              : phase === 'close-head' ? head && body.state === 'closing'
                : phase === 'close-row' ? !head && body.state === 'closed' : head && body.state === 'closed';
        if (matches) { lost = true; await response.arrayBuffer(); throw new Error('UNKNOWN_LOCAL_ACK'); }
      }
      return response;
    });
    await assert.rejects(cleanup ? faulty.eraseAccount('acct_A') : phase === 'mark'
      ? faulty.markRead('acct_A', saved.id) : faulty.append('acct_A', event()), { code: 'INBOX_STORAGE' });
    assert.equal(lost, true);
    if (cleanup) {
      assert.deepEqual(await f.inbox().eraseAccount('acct_A'), { erased: true });
      await assert.rejects(normal.append('acct_A', event()), { code: 'INBOX_CLOSED' });
      const freshB = await f.inbox().append('acct_B', event());
      assert.equal((await f.inbox().get('acct_B', freshB.id)).read, false);
    } else {
      const before = f.database.calls.length;
      if (phase === 'registration') {
        assert.equal(await normal.get('acct_A', Object.keys(f.database.read(root('acct_A') + '/head.json').notices)[0]), null);
        assert.deepEqual(await normal.list('acct_A'), { items: [], nextCursor: null });
        assert.ok(f.database.calls.slice(before).every(call => call.method === 'GET'));
      }
      const retry = await f.inbox(undefined, () => 9000).append('acct_A', event());
      assert.equal(retry.createdAt, 1000); assert.equal(retry.read, phase === 'mark');
      assert.equal(Object.keys(f.database.read(root('acct_A') + '/rows.json')).length, 1);
    }
  });
}

for (const operation of ['get', 'markRead', 'exportPage']) {
  test(`held native ${operation} cannot finish across recipient closure`, { timeout: 10000 }, async t => {
    const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
    const f = await fixture(t), saved = await f.inbox().append('acct_A', event());
    const faulty = f.inbox(async (url, options) => {
      const path = new URL(url).pathname;
      if (operation === 'markRead' && !held && options?.method === 'PUT' && path.includes('/rows/')) {
        held = true; entered.release(); await gate.promise;
      }
      const response = await fetch(url, options);
      if (operation !== 'markRead' && !held && options?.method !== 'PUT' && path.includes('/rows')) {
        held = true; entered.release(); await gate.promise;
      }
      return response;
    });
    const running = operation === 'exportPage' ? faulty.exportPage('acct_A') : faulty[operation]('acct_A', saved.id);
    const denied = assert.rejects(running, { code: 'INBOX_CLOSED' });
    await entered.promise;
    try { await f.inbox().eraseAccount('acct_A'); } finally { gate.release(); }
    await denied;
    if (operation === 'markRead') assert.ok(f.database.conflicts > 0);
    assert.ok(Object.values(f.database.read(root('acct_A') + '/rows.json')).every(row => row.state === 'closed'));
  });
}

test('concurrent erasers preserve bounded discovery and finish through fresh adapters', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  for (let n = 1; n <= 23; n++) await f.inbox().append('acct_A', event(n));
  await Promise.all([f.inbox().eraseAccount('acct_A', { limit: 7 }), f.inbox().eraseAccount('acct_A', { limit: 5 })]);
  for (let step = 0; step < 10; step++) if ((await f.inbox().eraseAccount('acct_A', { limit: 5 })).erased) break;
  assert.deepEqual(f.database.read(root('acct_A') + '/head.json'), { schemaVersion: 1, state: 'closed' });
  const rows = Object.values(f.database.read(root('acct_A') + '/rows.json'));
  assert.equal(rows.length, 23); assert.ok(rows.every(row => row.state === 'closed' && Object.keys(row).length === 2));
  assert.deepEqual(await f.inbox().eraseAccount('acct_absent'), { erased: true });
  await assert.rejects(f.inbox().append('acct_absent', event()), { code: 'INBOX_CLOSED' });
});

test('native concurrent final-capacity reservations have one winner without eviction', { timeout: 10000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let armed = false, held = false;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (armed && !held && path.endsWith('/head.json')) { held = true; entered.release(); await gate.promise; }
  } });
  const first = await f.inbox().append('acct_A', event());
  await f.inbox().markRead('acct_A', first.id);
  // Seed valid reserved intents at the documented operational bound. Their
  // absent rows are deliberate pending deliveries, not synthetic delivered items.
  await f.writer().update(root('acct_A') + '/head.json', current => {
    const notices = { ...current.notices };
    for (let n = 2; n <= 255; n++) {
      const source = event(n), id = 'notice_' + createHash('sha256').update(JSON.stringify({ recipientKey: key('acct_A'),
        kind: source.kind, podId: source.podId, postId: source.postId, replyId: source.replyId })).digest('hex');
      notices[id] = { createdAt: 1000, attention: 'quiet' };
    }
    return { ...current, notices };
  });
  armed = true;
  const delayed = f.inbox().append('acct_A', event(256)), limited = assert.rejects(delayed, { code: 'INBOX_LIMIT' });
  await entered.promise;
  let winner;
  try { winner = await f.inbox().append('acct_A', event(257)); } finally { gate.release(); }
  await limited; assert.ok(f.database.conflicts > 0);
  assert.equal(Object.keys(f.database.read(root('acct_A') + '/head.json').notices).length, 256);
  assert.equal(Object.keys(f.database.read(root('acct_A') + '/rows.json')).length, 2);
  assert.equal((await f.inbox().get('acct_A', first.id)).read, true);
  assert.equal((await f.inbox().get('acct_A', winner.id)).read, false);
});
