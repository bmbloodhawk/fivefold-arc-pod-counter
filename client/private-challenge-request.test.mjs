import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrivateChallengeRequest } from './private-challenge-request.mjs';

const target = 'acct_private_test', other = 'acct_other';
const context = { sourcePodId: 'pod_test', planId: 'plan_' + 'a'.repeat(64), planRevision: 1 };
const pointer = { sourcePodId: context.sourcePodId, id: 'challenge_' + 'b'.repeat(64) };
const preview = { source: { name: 'Friday Pod' }, meetup: { title: 'Friday', startsAt: 1900000000000, timeZone: 'UTC', status: 'scheduled' } };
const envelope = 'p2a1.fixture.' + Buffer.alloc(12, 1).toString('base64url') + '.YQ.' + Buffer.alloc(16, 2).toString('base64url');
const response = (value, status = 200) => ({ ok: status === 200, status, text: async () => JSON.stringify(value) });
function fixture() {
  const lease = { status: 'authorized', uid: 'user', targetAccountId: target, sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  let live = true, token = async () => 'fixture-token', answer = async () => response({ enabled: true, newInvitesEnabled: true });
  const calls = [];
  const requests = createPrivateChallengeRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: value => live && value === lease,
    getAccountToken: value => token(value), fetchImpl: async (path, init) => { calls.push({ path, init }); return answer(path, init); } });
  return { lease, calls, requests, retire() { live = false; }, token(fn) { token = fn; }, answer(fn) { answer = fn; },
    receipt(data, account = target) { answer = async () => response({ targetAccountId: account, data }); } };
}
test('private account capability is independent of Pods and disabled response is quiet', async () => {
  const f = fixture(), handle = f.requests.open();
  assert.deepEqual(await handle.opened, { enabled: true, newInvitesEnabled: true });
  assert.equal(f.calls[0].path, '/api/community/private-challenges/capability'); assert.equal(f.calls[0].init.method, 'GET');
  assert.equal(f.calls[0].init.body, undefined);
  f.answer(async () => response({ error: { code: 'GROUP_CONTENT_UNAVAILABLE', message: 'PRIVATE' } }, 404));
  assert.equal(await f.requests.open().opened, null);
});
test('private inputs reject additions and accessors before token or network', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened; f.calls.length = 0;
  f.token(() => assert.fail('Invalid input requested a token'));
  for (const value of [{ ...context, allowNew: true }, { ...context, planRevision: 129 }, { ...context, sourcePodId: 'wrong' },
    { ...context, get hidden() { assert.fail('Invoked an accessor'); } }]) await assert.rejects(h.prepareRequest(value), { code: 'PRIVATE_CHALLENGE_INPUT' });
  assert.deepEqual(f.calls, []);
});
test('private request pins the account lease through delayed token and response waits', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened; f.calls.length = 0;
  f.token(async () => { f.lease.targetAccountId = other; return 'late'; });
  await assert.rejects(h.pending({ limit: 8, cursor: null }), { code: 'PRIVATE_CHALLENGE_STALE' }); assert.deepEqual(f.calls, []);
  assert.equal(h.isCurrent(), false);
});
test('unknown Send ACK retains identical bytes and blocks replacement attempts', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  f.answer(async () => { throw new Error('PRIVATE network detail'); });
  const input = { preparedAction: envelope };
  await assert.rejects(h.commitSend(input), { code: 'PRIVATE_CHALLENGE_UNKNOWN' });
  input.preparedAction = 'changed'; const first = f.calls.at(-1);
  assert.equal(h.hasUncertain(), true);
  await assert.rejects(h.prepareRequest(context), { code: 'PRIVATE_CHALLENGE_BUSY' });
  f.receipt(pointer); assert.deepEqual((await h.retry()).data, pointer);
  assert.equal(f.calls.at(-1).init.body, first.init.body); assert.equal(f.calls.at(-1).path, first.path);
  assert.equal(h.hasUncertain(), false); assert.equal(f.calls.filter(call => call.path.endsWith('/send/prepare')).length, 0);
});
test('unconfirmed success remains uncertain and never exposes a foreign target', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened; f.receipt(pointer, other);
  await assert.rejects(h.commitSend({ preparedAction: envelope }), { code: 'PRIVATE_CHALLENGE_UNKNOWN' });
  assert.equal(h.hasUncertain(), true); f.receipt(pointer);
  assert.equal((await h.retry()).targetAccountId, target);
});
test('uncertain Send survives paused-mode denial and a failed token refresh without replacing its envelope', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  f.answer(async () => { throw new Error('lost ACK'); });
  await assert.rejects(h.commitSend({ preparedAction: envelope }), { code: 'PRIVATE_CHALLENGE_UNKNOWN' });
  const body = f.calls.at(-1).init.body;
  f.answer(async () => response({ error: { code: 'GROUP_CONTENT_UNAVAILABLE' } }, 404));
  await assert.rejects(h.retry(), { code: 'PRIVATE_CHALLENGE_UNKNOWN' }); assert.equal(h.hasUncertain(), true);
  f.token(async () => { throw new Error('temporary token failure'); });
  await assert.rejects(h.retry(), { code: 'PRIVATE_CHALLENGE_UNKNOWN' }); assert.equal(h.hasUncertain(), true);
  f.token(async () => 'fixture-token'); f.receipt(pointer); await h.retry();
  assert.equal(f.calls.at(-1).init.body, body);
});
test('private response validation rejects hidden fields and oversized or duplicate pending pages', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  const item = { ...pointer, role: 'recipient', preview };
  for (const data of [{ items: [item, item], nextCursor: null }, { items: [{ ...item, privateLabel: 'Hidden' }], nextCursor: null },
    { items: [{ ...item, preview: { ...preview, hostId: 'PRIVATE' } }], nextCursor: null }, { items: [], nextCursor: 'invalid' }]) {
    f.receipt(data); await assert.rejects(h.pending({ limit: 8, cursor: null }), { code: 'PRIVATE_CHALLENGE_UNAVAILABLE' });
  }
  f.receipt({ items: [item], nextCursor: null }); assert.equal((await h.pending({ limit: 8, cursor: null })).data.items.length, 1);
});
test('preparations expose only validated opaque action and safe own reduction handle', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  const ownReference = { sourcePodId: context.sourcePodId, contactId: 'c'.repeat(64) };
  f.receipt({ preview, preparedAction: envelope, ownReference });
  const result = await h.prepareApproval({ requestCode: 'tc1.' + 'd'.repeat(64) + '.' + 'e'.repeat(32), privateLabel: 'A friend', enabled: true });
  assert.deepEqual(result.data.ownReference, ownReference);
  f.receipt({ preview, preparedAction: envelope, action: { raw: 'PRIVATE' } });
  await assert.rejects(h.prepareRequest(context), { code: 'PRIVATE_CHALLENGE_UNAVAILABLE' });
});
test('terminal failures use safe copy and account changes retire all private state', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  f.answer(async () => response({ error: { code: 'GROUP_CONTENT_UNAVAILABLE', message: 'PRIVATE secret' } }, 404));
  await assert.rejects(h.openThread(pointer), e => e.code === 'PRIVATE_CHALLENGE_NOT_FOUND' && !e.message.includes('PRIVATE secret'));
  f.answer(async () => { f.retire(); return response({ targetAccountId: target, data: pointer }); });
  await assert.rejects(h.commitSend({ preparedAction: envelope }), { code: 'PRIVATE_CHALLENGE_STALE' });
  assert.equal(h.hasUncertain(), false); assert.equal(h.isCurrent(), false);
});
test('reply retries pin text and requestId, and close prevents late delivery', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  const reply = { ...pointer, requestId: 'frozen_reply', text: 'Hello' };
  f.answer(async () => response({ error: { code: 'GROUP_CONTENT_STORAGE', message: 'PRIVATE' } }, 503));
  await assert.rejects(h.reply(reply), { code: 'PRIVATE_CHALLENGE_UNKNOWN' });
  const body = f.calls.at(-1).init.body; reply.text = 'Replacement';
  f.receipt({ ...pointer, reply: { id: 'challenge_reply_' + 'f'.repeat(64), text: 'Hello', createdAt: 1000, isMine: true } });
  await h.retry(); assert.equal(f.calls.at(-1).init.body, body);
  h.close(); await assert.rejects(h.pending({ limit: 8, cursor: null }), { code: 'PRIVATE_CHALLENGE_STALE' });
});
test('first dispatched mutations retain uncertainty for malformed or mismatched public denials', async () => {
  for (const result of [response({ error: { code: 'PRIVATE_PROXY', message: 'secret' } }, 404),
    { ok: false, status: 404, text: async () => 'proxy HTML' },
    response({ error: { code: 'ACCOUNT_TARGET_CHANGED', message: 'wrong status' } }, 503),
    response({ error: { code: 'GROUP_CONTENT_LIMIT', message: 'reply-only denial on Send' } }, 409)]) {
    const f = fixture(), h = f.requests.open(); await h.opened; f.answer(async () => result);
    await assert.rejects(h.commitSend({ preparedAction: envelope }), { code: 'PRIVATE_CHALLENGE_UNKNOWN' });
    assert.equal(h.hasUncertain(), true); assert.equal(h.isCurrent(), true);
  }
});
test('valid maximum escaped thread and exact trailing-newline reply remain supported', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  const replies = Array.from({ length: 40 }, (_, i) => ({ id: 'challenge_reply_' + i.toString(16).padStart(64, '0'), text: '\\'.repeat(8192), createdAt: 1000, isMine: true }));
  f.receipt({ ...pointer, role: 'recipient', preview, replies }); assert.equal((await h.openThread(pointer)).data.replies.length, 40);
  const text = 'Hello\n'; f.receipt({ ...pointer, reply: { ...replies[0], text } });
  await h.reply({ ...pointer, requestId: 'newline_reply', text }); assert.equal(JSON.parse(f.calls.at(-1).init.body).text, text);
});
test('own disable can explicitly supersede only its matching uncertain approval and inherits uncertainty', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  const ownReference = { sourcePodId: context.sourcePodId, contactId: 'c'.repeat(64) };
  f.receipt({ preview, preparedAction: envelope, ownReference });
  await h.prepareApproval({ requestCode: 'tc1.' + 'd'.repeat(64) + '.' + 'e'.repeat(32), privateLabel: 'A friend', enabled: true });
  f.answer(async () => { throw new Error('lost approval ACK'); });
  await assert.rejects(h.commitApproval({ preparedAction: envelope }), { code: 'PRIVATE_CHALLENGE_UNKNOWN' });
  await assert.rejects(h.prepareDisable({ ...ownReference, contactId: 'f'.repeat(64) }), { code: 'PRIVATE_CHALLENGE_BUSY' });
  const disableEnvelope = envelope.replace('.YQ.', '.Yg.'); f.receipt({ preparedAction: disableEnvelope });
  await h.prepareDisable(ownReference);
  f.token(async () => { throw new Error('temporary token failure'); });
  await assert.rejects(h.commitDisable({ preparedAction: disableEnvelope }), { code: 'PRIVATE_CHALLENGE_UNKNOWN' });
  assert.equal(h.hasUncertain(), true);
  f.token(async () => 'fixture-token'); f.receipt({ disabled: true }); await h.retry();
  assert.ok(f.calls.at(-1).path.endsWith('/disable/commit'));
  assert.equal(f.calls.filter(call => call.path.endsWith('/approval/commit')).length, 1);
});
test('validated full-thread reply denial settles an uncertain nonadmitted reply without replacing its body', async () => {
  const f = fixture(), h = f.requests.open(); await h.opened;
  const input = { ...pointer, requestId: 'full_thread_reply', text: 'Keep own draft\n' };
  f.answer(async () => { throw new Error('Response lost'); });
  await assert.rejects(h.reply(input), { code: 'PRIVATE_CHALLENGE_UNKNOWN' });
  const body = f.calls.at(-1).init.body;
  f.answer(async () => response({ error: { code: 'GROUP_CONTENT_LIMIT', message: 'Reply limit reached.' } }, 409));
  await assert.rejects(h.retry(), { code: 'PRIVATE_CHALLENGE_FULL' });
  assert.equal(h.hasUncertain(), false); assert.equal(f.calls.at(-1).init.body, body);
  assert.equal(JSON.parse(body).text, input.text);
});
