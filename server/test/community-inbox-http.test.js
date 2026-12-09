import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';

const prefix = '/api/community/updates', target = 'acct_alice', noticeId = 'notice_' + 'a'.repeat(64);
const noCall = () => assert.fail('Unexpected downstream call');
const receipt = () => ({ targetAccountId: target, data: { items: [], nextCursor: null } });
async function route({ path = prefix + '/list', method = 'POST', enabled = true,
  headers = { 'content-type': 'application/json' }, verifySubject = async () => 'alice',
  admit = async () => true, readBody = async () => ({ targetAccountId: target }),
  service = { list: async () => receipt(), markRead: async () => undefined } } = {}) {
  const { communityInboxRoute } = await import('../src/community-inbox-http.js');
  return communityInboxRoute({ req: { url: path, method, headers }, url: new URL(path, 'http://fixture'),
    enabled, verifySubject, admit, readBody, service });
}
function safe(value, status) {
  assert.equal(value.status, status); assert.equal(value.headers['cache-control'], 'no-store');
  assert.doesNotMatch(JSON.stringify(value.data) ?? '', /PRIVATE|recipient_|schemaVersion/);
}

test('Updates HTTP capability is default-off and denies before all downstream work', async () => {
  for (const enabled of [null, false, 'true']) safe(await route({ enabled, verifySubject: noCall, admit: noCall, readBody: noCall, service: null }), 404);
  const { communityInboxRoute } = await import('../src/community-inbox-http.js');
  safe(await communityInboxRoute({ req: { url: prefix + '/list' }, url: new URL(prefix + '/list', 'http://fixture'), verifySubject: noCall }), 404);
  assert.equal(await route({ path: '/api/account/export/community-inbox', verifySubject: noCall }), null);
});

test('Updates HTTP requires exact path, method, JSON, verified identity and bounded admission', async () => {
  safe(await route({ path: prefix + '/list?cursor=x', verifySubject: noCall }), 400);
  safe(await route({ method: 'GET', verifySubject: noCall }), 405);
  safe(await route({ headers: {}, verifySubject: noCall }), 415);
  safe(await route({ verifySubject: async () => null, readBody: noCall }), 401);
  safe(await route({ verifySubject: async () => { throw { status: 401 }; }, readBody: noCall }), 401);
  safe(await route({ verifySubject: async () => { throw false; }, readBody: noCall }), 503);
  safe(await route({ admit: async () => false, readBody: noCall }), 429);
  safe(await route({ admit: async () => undefined, readBody: noCall }), 503);
  safe(await route({ headers: { 'content-type': 'application/json', 'content-length': '32769' }, readBody: noCall }), 413);
  safe(await route({ readBody: async limit => { assert.equal(limit, 32768); throw { code: 'BODY_TOO_LARGE' }; } }), 413);
});

test('Updates HTTP requires captured A, bounded list input and owned validated page receipts', async () => {
  for (const body of [{}, { targetAccountId: target, limit: 21 }, { targetAccountId: target, recipientId: 'other' }]) {
    safe(await route({ readBody: async () => body, service: { list: noCall } }), 400);
  }
  const body = { targetAccountId: target, limit: 1 };
  const value = await route({ readBody: async () => body, service: { list: async (subject, captured, options) => {
    assert.equal(subject, 'alice'); assert.equal(captured, target); assert.deepEqual(options, { limit: 1, cursor: null });
    body.targetAccountId = 'acct_other'; options.limit = 20; return receipt();
  } } });
  safe(value, 200); assert.deepEqual(value.data, receipt());
  safe(await route({ service: { list: async () => ({ ...receipt(), targetAccountId: 'acct_other' }) } }), 503);
  safe(await route({ service: { list: async () => ({ targetAccountId: target, data: { items: [], nextCursor: null, body: 'PRIVATE' } }) } }), 503);
});

test('Updates read HTTP captures only A and notice ID and returns a no-content ACK', async () => {
  const path = prefix + '/read', body = { targetAccountId: target, noticeId };
  const value = await route({ path, readBody: async () => body, service: { markRead: async (subject, captured, input) => {
    assert.equal(subject, 'alice'); assert.equal(captured, target); assert.deepEqual(input, { noticeId });
    body.targetAccountId = 'acct_other'; body.noticeId = 'bad';
  } } });
  safe(value, 204); assert.equal(value.data, undefined);
  for (const input of [{}, { targetAccountId: target, noticeId: 'bad' }, { targetAccountId: target, noticeId, podId: 'pod_guess' }]) {
    safe(await route({ path, readBody: async () => input, service: { markRead: noCall } }), 400);
  }
  safe(await route({ path, readBody: async () => ({ targetAccountId: target, noticeId }), service: { markRead: async () => ({ read: true }) } }), 503);
});

test('Mark all HTTP accepts only captured A and confirms an empty204 without enumerating items', async () => {
  const service = { markAllRead: async (subject, targetAccountId, input) => { assert.equal(subject, 'alice'); assert.equal(targetAccountId, target); assert.deepEqual(input, {}); } };
  safe(await route({ path: prefix + '/read-all', service }), 204);
  safe(await route({ path: prefix + '/read-all', service, readBody: async () => ({ targetAccountId: target, cursor: null }) }), 400);
  safe(await route({ path: prefix + '/read-all', service: { markAllRead: async () => ({ read: true }) } }), 503);
});

test('Updates settings HTTP has a separate explicit read and exact idempotent no-content SET', async () => {
  const prefs = { mode: 'quiet', ownPostReplies: true, globalEpoch: 0, replyEpoch: 0, pods: {} };
  const service = { preferences: async (subject, captured) => { assert.equal(captured, target); return { targetAccountId: target, data: { preferences: prefs } }; },
    setPreferences: async (subject, captured, patch) => { assert.equal(captured, target); assert.deepEqual(patch, { mode: 'off' }); } };
  const read = await route({ path: prefix + '/preferences', service, admit: async value => { assert.equal(value.operation, 'history'); return true; } });
  safe(read, 200); assert.deepEqual(read.data.data.preferences, prefs);
  safe(await route({ path: prefix + '/preferences/set', service, readBody: async () => ({ targetAccountId: target, change: { mode: 'off' } }) }), 204);
  safe(await route({ path: prefix + '/preferences/set', service, readBody: async () => ({ targetAccountId: target, change: { mode: 'off', muted: true } }) }), 400);
});

test('Updates HTTP safely preserves service/account failures and never ACKs an unknown mark outcome', async () => {
  for (const method of ['list', 'markRead']) for (const cause of [false, undefined, new Error('PRIVATE_SOURCE'),
    { code: 'toString' }, Object.defineProperty({}, 'code', { get() { throw new Error('PRIVATE_GET'); } })]) {
    safe(await route({ path: prefix + (method === 'list' ? '/list' : '/read'),
      readBody: async () => ({ targetAccountId: target, ...(method === 'markRead' ? { noticeId } : {}) }),
      service: { [method]: async () => { throw cause; } } }), 503);
  }
  const value = await route({ service: { list: async () => { throw { code: 'ACCOUNT_TARGET_CHANGED', status: 200, message: 'PRIVATE' }; } } });
  safe(value, 409); assert.equal(value.data.error.code, 'ACCOUNT_TARGET_CHANGED');
});

test('Updates activation HTTP retains safe physical progress when following source rows are filtered', async () => {
  const podId = 'pod_test', parentId = 'post_' + 'a'.repeat(64), replyId = 'comment_' + 'b'.repeat(64);
  const common = { createdAt: 1000, updatedAt: 1000, revision: 1, content: { text: 'Canonical text' }, author: { label: 'Bob' }, actions: { edit: false, cancel: false, remove: false }, isMine: false };
  const nextCursor = 'pc1.' + Buffer.from(JSON.stringify({ podId, parentId, direction: 'asc', key: 'i_0000000000001001_comment_' + 'c'.repeat(64) })).toString('base64url');
  const digest = text => createHash('sha256').update(text).digest('hex');
  const id = 'notice_' + digest(JSON.stringify({ recipientKey: digest(target), kind: 'pod-reply', podId, postId: parentId, replyId }));
  const value = { targetAccountId: target, data: { podId, parentId, selectedReplyId: replyId, parentRemoved: false,
    root: { ...common, id: parentId, kind: 'post' }, entries: [{ ...common, id: replyId, kind: 'comment', parentId }], nextCursor } };
  const result = await route({ path: prefix + '/open', readBody: async () => ({ targetAccountId: target, noticeId: id }), service: { openNotice: async () => value } });
  safe(result, 200); assert.equal(result.data.data.nextCursor, nextCursor);
});
