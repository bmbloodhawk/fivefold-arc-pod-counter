import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from '../src/competition-values.js';
import { friendlyIdFor } from '../src/pod-friendly-challenge-values.js';
import { podToPlayerContactId, podToPlayerHandoffId } from '../src/pod-to-player-contact-values.js';
import { PodToPlayerActionEnvelope } from '../src/pod-to-player-action-envelope.js';
import { podToPlayerRoute } from '../src/pod-to-player-http.js';

const prefix = '/api/community/private-challenges';
const host = 'acct_route_host', recipient = 'acct_route_recipient';
const source = { kind: 'pod-to-player-handoff', podId: 'pod_route_source', memberId: 'member_route_host', identityId: 'identity_route_host',
  subjectKey: digest(host), direction: 'pod-to-player', hostIncarnation: 'a'.repeat(64), planId: 'plan_' + 'b'.repeat(64), planRevision: 1 };
const preview = { source: { name: 'Route Pod' }, meetup: { title: 'Friday game', startsAt: 1900000000000, timeZone: 'UTC', status: 'scheduled' } };
const envelope = () => new PodToPlayerActionEnvelope({ enabled: true, key: Buffer.alloc(32, 11), keyId: 'http_fixture_only' });
function action(kind) {
  const actorTarget = ['request', 'send'].includes(kind) ? host : recipient;
  const who = { kind: 'account', accountId: recipient, subjectKey: digest(recipient) };
  const identity = { source, recipient: who }, body = { kind, actorTarget };
  if (kind === 'request') Object.assign(body, { source, attempt: { authority: 'c'.repeat(64), secret: 'd'.repeat(32), expectedVersion: 0 } });
  else if (kind === 'send') {
    const authority = 'c'.repeat(64), generation = 'f'.repeat(64), privateLabel = 'Private friend', contactId = podToPlayerContactId(identity);
    const sender = { podId: source.podId, memberId: source.memberId, identityId: source.identityId, subjectKey: source.subjectKey }, requestId = 'route_send_fixture';
    Object.assign(body, { source, approvalCode: `ta1.${contactId}.${generation}`, authority,
      identity: { podId: source.podId, id: friendlyIdFor(source.podId, sender, requestId, 'pod-to-player'), planId: source.planId, planRevision: 1,
        witness: digest(['pod-to-player-thread-authority-v1', authority, contactId, generation, privateLabel]), sender,
        recipient: { ...who, privateLabel }, requestId, direction: 'pod-to-player', actingSourcePodId: source.podId } });
  } else Object.assign(body, { ...(kind === 'approval' ? { requestCode: `tc1.${podToPlayerHandoffId(source)}.${'d'.repeat(32)}` } : {}), identity,
    attempt: { privateLabel: 'Private friend', enabled: kind === 'approval', authority: 'c'.repeat(64), generation: 'f'.repeat(64),
      expectedVersion: kind === 'approval' ? 0 : 1, expectedGeneration: kind === 'approval' ? null : 'e'.repeat(64) } });
  return structuredClone({ ...body, fingerprint: digest(body) });
}
function request(suffix, body, overrides = {}) {
  const req = { method: suffix === '/capability' ? 'GET' : 'POST', url: prefix + suffix, headers: { 'content-type': 'application/json' } };
  return podToPlayerRoute({ req, url: new URL(req.url, 'http://localhost'), mode: 'on', service: {}, envelope: envelope(),
    verifySubject: async () => 'route-subject', admit: async () => true,
    readBody: async limit => { assert.equal(limit, 32 * 1024); return body; }, ...overrides });
}
const context = { sourcePodId: source.podId, planId: source.planId, planRevision: 1 };
const safe = response => { assert.equal(response.status, 200); assert.equal(response.headers['cache-control'], 'no-store'); return response.data; };
test('private HTTP off/key-unready routes deny before any verifier/body/admission/core call', async () => {
  const poison = () => assert.fail('Disabled route called a dependency');
  const service = new Proxy({}, { get: poison });
  for (const suffix of ['/capability', '/request/prepare', '/request/commit', '/thread/open']) {
    const disabled = { service, verifySubject: poison, admit: poison, readBody: poison };
    assert.equal((await request(suffix, null, { ...disabled, mode: 'off' })).status, 404);
    assert.equal((await request(suffix, null, { ...disabled, envelope: new PodToPlayerActionEnvelope() })).status, 404);
  }
});
test('private HTTP capability uses no account/source storage and exposes only two booleans', async () => {
  for (const mode of ['on', 'read']) {
    let verified = 0, admitted = 0;
    const result = await request('/capability', null, { mode, service: new Proxy({}, { get: () => assert.fail('Capability inspected the core') }),
      verifySubject: async () => { verified++; return 'route-subject'; },
      admit: async ({ operation }) => { admitted++; assert.equal(operation, 'privateChallengeCapability'); return true; },
      readBody: () => assert.fail('Bodyless capability read a body') });
    assert.deepEqual(safe(result), { enabled: true, newInvitesEnabled: mode === 'on' });
    assert.equal(verified, 1); assert.equal(admitted, 1);
  }
});
test('private HTTP paused new preparation denies without core/source/body work', async () => {
  for (const kind of ['request', 'approval', 'send']) assert.equal((await request(`/${kind}/prepare`, null, {
    mode: 'read', service: new Proxy({}, { get: () => assert.fail('Paused new intent inspected core') }), readBody: () => assert.fail('Paused new intent read body'),
  })).status, 404);
});
test('private HTTP request preparation exposes only safe data and the opaque action', async () => {
  const value = action('request'); let calls = 0;
  const result = await request('/request/prepare', { targetAccountId: host, ...context }, { service: {
    prepareRequest: async (subject, target, input) => { calls++; assert.equal(subject, 'route-subject'); assert.equal(target, host); assert.deepEqual(input, context);
      return { targetAccountId: host, data: { preview }, action: value }; },
  } });
  const resultBody = safe(result);
  assert.deepEqual(Object.keys(resultBody).sort(), ['data', 'targetAccountId']);
  assert.deepEqual(Object.keys(resultBody.data).sort(), ['preparedAction', 'preview']);
  assert.deepEqual(envelope().open(resultBody.data.preparedAction, 'request', host), value);
  assert.equal(JSON.stringify(resultBody).includes(source.memberId), false); assert.equal(calls, 1);
});
test('private HTTP deliberate approval preparation returns its exact own recovery handle', async () => {
  const value = action('approval');
  const result = await request('/approval/prepare', { targetAccountId: recipient, requestCode: value.requestCode, privateLabel: value.attempt.privateLabel, enabled: true }, {
    service: { prepareApproval: async () => ({ targetAccountId: recipient, data: { preview }, action: value }) },
  });
  const data = safe(result).data;
  assert.deepEqual(Object.keys(data).sort(), ['ownReference', 'preparedAction', 'preview']);
  assert.deepEqual(data.ownReference, { sourcePodId: source.podId, contactId: podToPlayerContactId(value.identity) });
  assert.deepEqual(envelope().open(data.preparedAction, 'approval', recipient), value);
});
test('private HTTP commits authenticate operation/target and pass only trusted admission options', async () => {
  for (const mode of ['on', 'read']) for (const kind of ['request', 'approval', 'disable', 'send']) {
    const value = action(kind), target = value.actorTarget, token = envelope().seal(value, kind, target);
    const method = 'commit' + kind[0].toUpperCase() + kind.slice(1);
    const data = kind === 'request' ? { preview, requestCode: `tc1.${podToPlayerHandoffId(source)}.${value.attempt.secret}` }
      : kind === 'approval' ? { preview, approvalCode: `ta1.${podToPlayerContactId(value.identity)}.${value.attempt.generation}`,
        ownReference: { sourcePodId: source.podId, contactId: podToPlayerContactId(value.identity) } }
      : kind === 'disable' ? { disabled: true } : { sourcePodId: source.podId, id: value.identity.id };
    let calls = 0;
    const service = { [method]: async (...args) => { calls++; assert.deepEqual(args.slice(0, 3), ['route-subject', target, value]);
      if (kind === 'disable') assert.equal(args.length, 3); else assert.deepEqual(args[3], { allowNew: mode === 'on' });
      return { targetAccountId: target, data }; } };
    assert.deepEqual(safe(await request(`/${kind}/commit`, { targetAccountId: target, preparedAction: token }, { mode, service })), { targetAccountId: target, data });
    assert.equal(calls, 1);
    assert.equal((await request(`/${kind}/commit`, { targetAccountId: target, preparedAction: token, allowNew: true }, { mode, service })).status, 400);
    assert.equal((await request(`/${kind}/commit`, { targetAccountId: 'acct_other', preparedAction: token }, { mode, service })).status, 404);
    assert.equal(calls, 1);
  }
});
test('private HTTP sanitizes identity/session errors and malformed core receipts without data leakage', async () => {
  for (const cause of [Object.assign(new Error('PRIVATE source'), { code: 'ACCOUNT_TARGET_CHANGED', status: 409 }),
    Object.assign(new Error('PRIVATE source'), { code: 'GROUP_CONTENT_STORAGE', status: 503 }), false]) {
    const result = await request('/request/preflight', { targetAccountId: host, ...context }, { service: { preflight: async () => { throw cause; } } });
    assert.equal(result.status, cause?.status ?? 503); assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
    if (cause) assert.equal(result.data.error.code, cause.code);
  }
  for (const result of [{ targetAccountId: 'acct_other', data: { preview } }, { targetAccountId: host, data: { preview, privateAccount: 'PRIVATE' } },
    { targetAccountId: host, data: { preview: { ...preview, source: { ...preview.source, memberId: 'PRIVATE' } } } }]) {
    const response = await request('/request/preflight', { targetAccountId: host, ...context }, { service: { preflight: async () => result } });
    assert.equal(response.status, 503); assert.equal(JSON.stringify(response).includes('PRIVATE'), false);
  }
});
test('private HTTP validates caller schema, cursor ownership, media, auth and rate admission before core', async () => {
  let calls = 0; const service = { pending: async () => { calls++; assert.fail('Invalid input reached pending'); } };
  for (const body of [null, [], { targetAccountId: host, limit: 8, cursor: null, recipientAccountId: recipient },
    { targetAccountId: host, limit: 9, cursor: null }, { targetAccountId: host, limit: 8, cursor: 'fc1.wrong-family' }])
    assert.equal((await request('/pending', body, { service })).status, 400);
  assert.equal(calls, 0);
  const body = { targetAccountId: host, ...context };
  assert.equal((await request('/request/preflight', body, { verifySubject: async () => { throw { status: 401 }; } })).status, 401);
  assert.equal((await request('/request/preflight', body, { admit: async () => false })).status, 429);
  assert.equal((await request('/request/preflight', body, { admit: async () => undefined })).status, 503);
  const req = { method: 'POST', url: prefix + '/request/preflight', headers: { 'content-type': 'text/plain' } };
  assert.equal((await request('/request/preflight', body, { req })).status, 415);
});
test('private HTTP freezes caller primitives before awaiting core preparation', async () => {
  const body = { targetAccountId: host, ...context }, value = action('request'); let release, entered;
  const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
  const pending = request('/request/prepare', body, { service: { prepareRequest: async (subject, target, input) => {
    entered(); await gate; assert.equal(target, host); assert.deepEqual(input, context); return { targetAccountId: host, data: { preview }, action: value };
  } } });
  await started; body.targetAccountId = 'acct_other'; body.sourcePodId = 'pod_changed'; release();
  assert.equal(safe(await pending).targetAccountId, host);
});
