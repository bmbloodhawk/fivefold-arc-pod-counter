import assert from 'node:assert/strict';
import test from 'node:test';
import { createCipheriv, randomBytes } from 'node:crypto';
import { digest } from '../src/competition-values.js';
import { PodToPlayerActionEnvelope } from '../src/pod-to-player-action-envelope.js';
import { podToPlayerContactId } from '../src/pod-to-player-contact-values.js';
import { friendlyIdFor } from '../src/pod-friendly-challenge-values.js';

const key = Buffer.alloc(32, 19), keyId = 'fixture_only';
const unavailable = { status: 404, code: 'GROUP_CONTENT_UNAVAILABLE' };
const source = { kind: 'pod-to-player-handoff', podId: 'pod_private_source', memberId: 'member_private_host',
  identityId: 'identity_private_host', subjectKey: digest('acct_private_host'), direction: 'pod-to-player',
  hostIncarnation: 'a'.repeat(64), planId: 'plan_' + 'b'.repeat(64), planRevision: 1 };
function action(kind = 'request') {
  const recipient = { kind: 'account', accountId: 'acct_private_recipient', subjectKey: digest('acct_private_recipient') };
  const actorTarget = ['request', 'send'].includes(kind) ? 'acct_private_host' : recipient.accountId;
  const body = { kind, actorTarget };
  if (kind === 'request') Object.assign(body, { source, attempt: { authority: 'c'.repeat(64), secret: 'd'.repeat(32), expectedVersion: 0 } });
  else if (kind === 'send') {
    const authority = 'c'.repeat(64), generation = 'e'.repeat(64), contactId = podToPlayerContactId({ source, recipient });
    const sender = { podId: source.podId, memberId: source.memberId, identityId: source.identityId, subjectKey: source.subjectKey };
    const privateLabel = 'Private recipient label', requestId = 'envelope_send_fixture';
    Object.assign(body, { source, approvalCode: `ta1.${contactId}.${generation}`, authority,
      identity: { podId: source.podId, id: friendlyIdFor(source.podId, sender, requestId, 'pod-to-player'), planId: source.planId, planRevision: 1,
        witness: digest(['pod-to-player-thread-authority-v1', authority, contactId, generation, privateLabel]), sender,
        recipient: { ...recipient, privateLabel }, requestId, direction: 'pod-to-player', actingSourcePodId: source.podId } });
  } else Object.assign(body, { ...(kind === 'approval' ? { requestCode: 'tc1.' + 'e'.repeat(64) + '.' + 'f'.repeat(32) } : {}),
    identity: { source, recipient }, attempt: { privateLabel: 'Private recipient label', enabled: kind === 'approval', authority: 'c'.repeat(64),
      generation: 'f'.repeat(64), expectedVersion: 1, expectedGeneration: 'e'.repeat(64) } });
  return structuredClone({ ...body, fingerprint: digest(body) });
}
const transport = (options = {}) => new PodToPlayerActionEnvelope({ enabled: true, key, keyId, ...options });
const replace = (token, index, value) => { const pieces = token.split('.'); pieces[index] = value; return pieces.join('.'); };
const flip = encoded => { const bytes = Buffer.from(encoded, 'base64url'); bytes[0] ^= 1; return bytes.toString('base64url'); };
function authenticatedBytes(plaintext) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(JSON.stringify(['fivefold-arc-pod-to-player-action-v1', keyId])));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return ['p2a1', keyId, iv.toString('base64url'), ciphertext.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}
test('private action envelopes stay off without complete explicit key readiness', () => {
  const poison = new Proxy({}, { get() { assert.fail('Disabled envelope inspected private input'); }, ownKeys() { assert.fail('Disabled envelope inspected private input'); } });
  for (const options of [{}, { enabled: false, key, keyId }, { enabled: true, keyId },
    { enabled: true, key: Buffer.alloc(31), keyId }, { enabled: true, key: Buffer.alloc(33), keyId },
    { enabled: true, key, keyId: '' }, { enabled: true, key, keyId: 'bad.id' }]) {
    const envelope = new PodToPlayerActionEnvelope(options);
    assert.equal(envelope.enabled, false);
    assert.throws(() => envelope.seal(poison, 'request', 'acct_private_host'), unavailable);
    assert.throws(() => envelope.open(poison, 'request', 'acct_private_host'), unavailable);
  }
});
for (const kind of ['request', 'approval', 'disable', 'send']) test(`private ${kind} action roundtrips through fresh same-key objects`, () => {
  const value = action(kind), envelope = transport(), token = envelope.seal(value, kind, value.actorTarget);
  assert.match(token, /^p2a1\.fixture_only\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(transport().open(token, kind, value.actorTarget), value);
  for (const text of ['acct_private_host', 'acct_private_recipient', 'member_private_host', 'identity_private_host', 'Private recipient label'])
    assert.equal(token.includes(text), false);
  const original = structuredClone(value);
  if (kind === 'send') value.authority = '0'.repeat(64); else value.attempt.authority = '0'.repeat(64);
  assert.deepEqual(transport().open(token, kind, original.actorTarget), original);
});
test('private action key bytes are copied and sealing uses a fresh IV per envelope', () => {
  const supplied = Buffer.from(key), envelope = transport({ key: supplied }), value = action();
  const first = envelope.seal(value, value.kind, value.actorTarget); supplied.fill(0);
  assert.deepEqual(envelope.open(first, value.kind, value.actorTarget), value);
  assert.deepEqual(transport().open(first, value.kind, value.actorTarget), value);
  const second = envelope.seal(value, value.kind, value.actorTarget);
  assert.notEqual(first.split('.')[2], second.split('.')[2]);
  assert.deepEqual(transport().open(second, value.kind, value.actorTarget), value);
});
test('private envelopes reject each tampered component, cross-operation and cross-account use', () => {
  const value = action(), envelope = transport(), token = envelope.seal(value, value.kind, value.actorTarget), pieces = token.split('.');
  for (const bad of [replace(token, 0, 'other'), replace(token, 1, 'other_key'), ...[2, 3, 4].map(index => replace(token, index, flip(pieces[index]))),
    token + '.extra', token + ' ', ' ' + token, replace(token, 4, Buffer.alloc(15).toString('base64url'))])
    assert.throws(() => envelope.open(bad, value.kind, value.actorTarget), unavailable);
  assert.throws(() => envelope.open(token, 'approval', value.actorTarget), unavailable);
  assert.throws(() => envelope.open(token, value.kind, 'acct_other'), unavailable);
  assert.throws(() => transport({ key: Buffer.alloc(32, 20) }).open(token, value.kind, value.actorTarget), unavailable);
  assert.throws(() => envelope.seal(value, 'approval', value.actorTarget), unavailable);
  assert.throws(() => envelope.seal(value, value.kind, 'acct_other'), unavailable);
});
test('private envelopes accept only canonical bounded base64url components', () => {
  const value = action(), envelope = transport(), token = envelope.seal(value, value.kind, value.actorTarget), pieces = token.split('.');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const tag = pieces[4], original = Buffer.from(tag, 'base64url');
  const alias = [...alphabet].map(last => tag.slice(0, -1) + last).find(text => text !== tag && Buffer.from(text, 'base64url').equals(original));
  assert.ok(alias, 'Exercise an ASCII alias accepted by the native decoder');
  for (const bad of [replace(token, 2, Buffer.alloc(12, 255).toString('base64')), replace(token, 2, pieces[2] + '='), replace(token, 4, alias),
    replace(token, 3, ''), replace(token, 3, Buffer.alloc(4097).toString('base64url')), 'p2a1.' + 'x'.repeat(8192)])
    assert.throws(() => envelope.open(bad, value.kind, value.actorTarget), unavailable);
});
test('private envelopes reject authenticated invalid UTF8, JSON and action schemas', () => {
  const value = action(), envelope = transport(), changed = { ...value, extraAuthority: true };
  const wrongFingerprint = structuredClone(value); wrongFingerprint.attempt.secret = '0'.repeat(32);
  for (const bytes of [Buffer.from([0xff, 0xfe]), Buffer.from('{'), Buffer.from('null'), Buffer.from('[]'), Buffer.from(JSON.stringify(changed)),
    Buffer.from(JSON.stringify(wrongFingerprint)), Buffer.from(JSON.stringify({ ...value, actorTarget: 'acct_other' }))]) {
    const token = authenticatedBytes(bytes);
    assert.throws(() => envelope.open(token, value.kind, value.actorTarget), unavailable);
  }
});
test('private envelope authentication requires the exact feature and key-id AAD', () => {
  const value = action(), iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from('different-purpose'));
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value))), cipher.final()]);
  const token = ['p2a1', keyId, iv.toString('base64url'), ciphertext.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
  assert.throws(() => transport().open(token, value.kind, value.actorTarget), unavailable);
});
test('private Send rejects inconsistent authenticated bindings even with a recomputed checksum', () => {
  const original = action('send');
  for (const change of [value => { value.source.memberId = 'member_other'; },
    value => { value.approvalCode = value.approvalCode.slice(0, -64) + '0'.repeat(64); },
    value => { value.identity.recipient.privateLabel = 'Changed label'; }]) {
    const value = structuredClone(original); change(value);
    const { fingerprint, ...body } = value; value.fingerprint = digest(body);
    assert.throws(() => transport().seal(value, 'send', original.actorTarget), unavailable);
    const authenticated = authenticatedBytes(Buffer.from(JSON.stringify(value)));
    assert.throws(() => transport().open(authenticated, 'send', original.actorTarget), unavailable);
  }
});
