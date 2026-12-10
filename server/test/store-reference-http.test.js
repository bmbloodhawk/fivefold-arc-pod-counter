import assert from 'node:assert/strict';
import test from 'node:test';
import { storeReferenceRoute } from '../src/store-reference-http.js';

const path = '/api/community/store-references';
const request = (url = path, method = 'POST', headers = {}) => ({ url, method, headers: { 'content-type': 'application/json', 'x-account-target': 'acct_original', ...headers } });
const forbidden = () => assert.fail('Denied route touched a dependent operation.');

test('off route ignores malformed bodies, guest headers and every dependency before returning its generic denial', async () => {
  const result = await storeReferenceRoute({ req: request(path, 'POST', { 'x-event-viewer-token': 'guest' }), url: new URL(path, 'http://local'),
    service: null, verifySubject: forbidden, readBody: forbidden, admit: forbidden });
  assert.equal(result.status, 404); assert.equal(result.data.error.code, 'STORE_REFERENCE_UNAVAILABLE');
  assert.equal(result.headers['cache-control'], 'no-store');
});

test('exact path, method and raw URL are required before verification or body parsing', async () => {
  for (const [url, method] of [[path + 'X', 'POST'], [path + '/', 'POST'], [path + '?x=1', 'POST'], [path + '#x', 'POST'], [path, 'GET'], [path, 'PUT']]) {
    const result = await storeReferenceRoute({ req: request(url, method), url: new URL(url, 'http://local'), service: {},
      verifySubject: forbidden, readBody: forbidden, admit: forbidden });
    assert.equal(result.status, 404, `${method} ${url}`);
  }
});

test('store references require JSON and never accept event guest or spectator authority', async () => {
  for (const [headers, status] of [[{ 'content-type': 'text/plain' }, 415], [{ 'x-event-token': 'guest' }, 403], [{ 'x-event-viewer-token': 'spectator' }, 403]]) {
    const result = await storeReferenceRoute({ req: request(path, 'POST', headers), url: new URL(path, 'http://local'), service: {},
      verifySubject: forbidden, readBody: forbidden, admit: forbidden });
    assert.equal(result.status, status);
  }
});

test('target account is captured before verifier waits and the body uses the bounded reader', async () => {
  let release, entered; const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
  const req = request(), body = { fixture: true };
  const pending = storeReferenceRoute({ req, url: new URL(path, 'http://local'),
    verifySubject: async () => { entered(); await gate; return 'representative'; }, admit: () => true,
    readBody: async limit => { assert.equal(limit, 4096); return body; },
    service: { allowsSubject: () => true, async resolve(subject, target, input) {
      assert.equal(subject, 'representative'); assert.equal(target, 'acct_original'); assert.equal(input, body);
      return { accountId: target, data: { reference: { eventId: 'event_fixture', version: 1 } } };
    } } });
  await started; req.headers['x-account-target'] = 'acct_changed'; release();
  assert.equal((await pending).data.targetAccountId, 'acct_original');
});

test('unlisted subjects stop before body parsing and internal error text never enters the response', async () => {
  const unlisted = await storeReferenceRoute({ req: request(), url: new URL(path, 'http://local'), verifySubject: async () => 'other',
    service: { allowsSubject: () => false }, readBody: forbidden, admit: forbidden });
  assert.equal(unlisted.status, 403);
  const unavailable = await storeReferenceRoute({ req: request(), url: new URL(path, 'http://local'), verifySubject: async () => { throw new Error('PRIVATE'); },
    service: {}, readBody: forbidden, admit: forbidden });
  assert.equal(unavailable.status, 503); assert.ok(!JSON.stringify(unavailable).includes('PRIVATE'));
});
