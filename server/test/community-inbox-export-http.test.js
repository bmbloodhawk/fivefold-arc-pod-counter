import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const path = '/api/account/export/community-inbox', target = 'acct_alice', foreign = 'acct_bob';
const digest = value => createHash('sha256').update(value).digest('hex');
const item = (n = 1, owner = target) => {
  const value = { kind: 'pod-reply', podId: 'pod_test', postId: 'post_' + 'a'.repeat(64), replyId: 'comment_' + n.toString(16).padStart(64, '0') };
  return { id: 'notice_' + digest(JSON.stringify({ recipientKey: digest(owner), ...value })), ...value, createdAt: n, attention: 'quiet', read: false };
};
const order = row => `i_${String(row.createdAt).padStart(16, '0')}_${row.id}`;
const cursor = (row, extra = {}) => 'ci1.' + Buffer.from(JSON.stringify({ recipientKey: digest(target), direction: 'desc', after: order(row), ...extra })).toString('base64url');
const receipt = (items = [item()], nextCursor = null) => ({ targetAccountId: target, data: { items, nextCursor } });
const noCall = () => assert.fail('Unexpected downstream call');
const service = { exportPage: async () => receipt() };
async function route({ rawUrl = path, method = 'POST', headers = { 'content-type': 'application/json' },
  verifySubject = async () => 'alice', readBody = async () => ({ targetAccountId: target }), source = service } = {}) {
  const { communityInboxExportRoute } = await import('../src/community-inbox-export-http.js');
  return communityInboxExportRoute({ req: { url: rawUrl, method, headers }, url: new URL(rawUrl, 'http://fixture'), verifySubject, readBody, service: source });
}
function safeError(value, status, code) {
  assert.equal(value.status, status); assert.equal(value.headers['cache-control'], 'no-store');
  if (code) assert.equal(value.data.error.code, code);
  assert.doesNotMatch(JSON.stringify(value.data), /PRIVATE|recipient_|schemaVersion/);
}

test('inbox export HTTP rejects route/auth/media/unconfigured paths before downstream work', async () => {
  assert.equal(await route({ rawUrl: '/api/account/export', verifySubject: noCall }), null);
  safeError(await route({ rawUrl: path + '?cursor=x', verifySubject: noCall }), 400);
  safeError(await route({ rawUrl: '/api/account/../account/export/community-inbox', verifySubject: noCall }), 400);
  safeError(await route({ method: 'GET', verifySubject: noCall }), 405);
  safeError(await route({ source: null, verifySubject: noCall }), 503);
  safeError(await route({ headers: {}, verifySubject: noCall }), 415);
  safeError(await route({ verifySubject: async () => null, readBody: noCall }), 401);
  safeError(await route({ verifySubject: async () => { throw Object.assign(new Error('PRIVATE_AUTH'), { status: 401 }); }, readBody: noCall }), 401);
  safeError(await route({ verifySubject: async () => { throw false; }, readBody: noCall }), 503);
});

test('inbox state export HTTP is an explicit captured privacy section with safe settings metadata', async () => {
  const value = { targetAccountId: target, data: { preferences: { mode: 'off', ownPostReplies: true, globalEpoch: 1, replyEpoch: 0, pods: {} }, deliveryOperations: [], nextCursor: null } };
  const result = await route({ readBody: async () => ({ targetAccountId: target, section: 'state' }), source: { exportPage: noCall,
    exportStatePage: async (subject, frozen, page) => { assert.equal(subject, 'alice'); assert.equal(frozen, target); assert.deepEqual(page, { limit: 20, cursor: null }); return value; } } });
  assert.equal(result.status, 200); assert.deepEqual(result.data, value);
  safeError(await route({ readBody: async () => ({ targetAccountId: target, section: 'bad' }) }), 400);
});

test('inbox export HTTP captures exact target/page scalars and rejects malformed or foreign cursors', async () => {
  const invalid = [null, [], {}, { targetAccountId: undefined }, { targetAccountId: foreign, cursor: cursor(item()) },
    { targetAccountId: target, direction: 'desc' }, { targetAccountId: target, limit: undefined }, { targetAccountId: target, limit: 21 },
    { targetAccountId: target, limit: 0 }, { targetAccountId: target, cursor: [] }, { targetAccountId: target, cursor: 'bad' },
    { targetAccountId: target, cursor: cursor(item(), { after: [order(item())] }) },
    { targetAccountId: target, cursor: cursor(item(), { after: { toString: 'invalid' } }) },
    { targetAccountId: target, cursor: cursor(item(), { direction: 'asc' }) }];
  for (const body of invalid) safeError(await route({ readBody: async () => body, source: { exportPage: noCall } }), 400);
  const body = { targetAccountId: target, limit: 1 }, first = item(2), next = cursor(first);
  const result = await route({ readBody: async () => body, source: { exportPage: async (subject, frozen, options) => {
    assert.equal(subject, 'alice'); assert.equal(frozen, target); assert.deepEqual(options, { limit: 1, cursor: null });
    body.targetAccountId = foreign; body.limit = 20; options.limit = 20;
    return receipt([first], next);
  } } });
  assert.equal(result.status, 200); assert.deepEqual(result.data, receipt([first], next));
  safeError(await route({ readBody: async () => ({ targetAccountId: target, limit: 1 }), source: { exportPage: async (_s, _t, options) => {
    options.limit = 20; return receipt([item(2), item(1)]);
  } } }), 503);
});

test('inbox export HTTP validates dense exact eight-field owned ordered pages and advancing last-row continuation', async () => {
  const good = item(2), older = item(1), invalid = [undefined, null, receipt(new Array(1)), receipt([good, good]),
    receipt([{ ...good, state: 'active' }]), receipt([{ ...good, schemaVersion: 1 }]), receipt([{ ...good, read: 'false' }]),
    receipt([{ ...good, content: 'PRIVATE' }]), receipt([item(1, foreign)]), receipt([older, good]),
    { ...receipt(), targetAccountId: foreign }, { ...receipt(), proof: {} },
    { targetAccountId: target, data: { items: [good], nextCursor: null, head: {} } },
    receipt([good], cursor(good, { direction: 'asc' }))];
  for (const value of invalid) safeError(await route({ source: { exportPage: async () => value } }), 503);
  safeError(await route({ readBody: async () => ({ targetAccountId: target, limit: 1, cursor: cursor(good) }),
    source: { exportPage: async () => receipt([good], cursor(good)) } }), 503);
  const valid = await route({ readBody: async () => ({ targetAccountId: target, limit: 1, cursor: cursor(good) }),
    source: { exportPage: async () => receipt([older], null) } });
  assert.equal(valid.status, 200); assert.deepEqual(valid.data, receipt([older], null));
  for (const value of [receipt([], cursor(good)), receipt([good], cursor(older))]) assert.equal((await route({ source: { exportPage: async () => value } })).status, 200);
});

test('inbox export HTTP sanitizes source/account errors and enforces declared and streamed body bounds', async () => {
  const errors = [false, undefined, new Error('PRIVATE_SOURCE'), { code: 'toString', status: 418 },
    Object.defineProperty({}, 'code', { get() { throw new Error('PRIVATE_GETTER'); } })];
  for (const cause of errors) safeError(await route({ source: { exportPage: async () => { throw cause; } } }), 503);
  for (const [code, status] of [['ACCOUNT_TARGET_CHANGED', 409], ['INBOX_CLOSED', 409], ['INBOX_STORAGE', 503]]) {
    safeError(await route({ source: { exportPage: async () => { throw { code, status: 418, message: 'PRIVATE' }; } } }), status, code);
  }
  safeError(await route({ headers: { 'content-type': 'application/json', 'content-length': '32769' }, readBody: noCall }), 413);
  safeError(await route({ readBody: async limit => { assert.equal(limit, 32768); throw { code: 'BODY_TOO_LARGE', status: 413 }; } }), 413);
  safeError(await route({ readBody: async () => { throw { code: 'INVALID_JSON', status: 400 }; } }), 400);
});

test('inbox export HTTP actual chunked JSON verifies auth before body and refuses excess bytes', { timeout: 5000 }, async t => {
  const { communityInboxExportRoute } = await import('../src/community-inbox-export-http.js');
  let calls = 0;
  const server = createServer(async (req, res) => {
    const response = await communityInboxExportRoute({ req, url: new URL(req.url, 'http://fixture'), service: { exportPage: async () => { calls++; return receipt(); } },
      verifySubject: async request => { if (request.headers.authorization !== 'Bearer fixture') throw { status: 401 }; return 'alice'; },
      readBody: async limit => {
        let text = ''; for await (const chunk of req) { text += chunk; if (Buffer.byteLength(text) > limit) throw { code: 'BODY_TOO_LARGE', status: 413 }; }
        try { return JSON.parse(text); } catch { throw { code: 'INVALID_JSON', status: 400 }; }
      } });
    res.writeHead(response.status, { 'content-type': 'application/json', ...response.headers }); res.end(JSON.stringify(response.data));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); });
  const url = `http://127.0.0.1:${server.address().port}${path}`;
  const valid = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' }, body: JSON.stringify({ targetAccountId: target }) });
  assert.equal(valid.status, 200); assert.equal(valid.headers.get('cache-control'), 'no-store'); await valid.arrayBuffer();
  async function* chunks() { yield '{"targetAccountId":"' + target + '","extra":"'; yield 'X'.repeat(32768); yield '"}'; }
  const oversized = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' }, body: chunks(), duplex: 'half' });
  assert.equal(oversized.status, 413); await oversized.arrayBuffer();
  const unauthorized = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{invalid' });
  assert.equal(unauthorized.status, 401); await unauthorized.arrayBuffer(); assert.equal(calls, 1);
});
