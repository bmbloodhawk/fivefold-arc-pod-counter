import assert from 'node:assert/strict';
import test from 'node:test';
import { digest, cleanText } from '../src/competition-values.js';
import * as values from '../src/pod-to-player-contact-values.js';

const kind = 'pod-to-player-contact';
const invalid = error => error?.status === 400 && error.code === 'GROUP_CONTENT_INPUT';
const identity = () => ({ source: { kind: 'pod-to-player-handoff', podId: 'pod_source', memberId: 'member_host', identityId: 'identity_host',
  subjectKey: digest('acct_source'), direction: 'pod-to-player', hostIncarnation: 'a'.repeat(64), planId: 'plan_' + 'b'.repeat(64), planRevision: 1 },
  recipient: { kind: 'account', accountId: 'acct_recipient', subjectKey: digest('acct_recipient') } });

test('consent identity copies the exact source and account-only recipient without profile or Pod inference', () => {
  assert.equal(values.podToPlayerContactKind, kind);
  const input = identity(), expected = structuredClone(input), saved = values.capturePodToPlayerConsentIdentity(input);
  assert.deepEqual(saved, expected); assert.notEqual(saved, input); assert.notEqual(saved.source, input.source); assert.notEqual(saved.recipient, input.recipient);
  input.source.planRevision = 2; input.recipient.accountId = 'acct_changed'; assert.deepEqual(saved, expected);
  for (const damaged of [null, [], { ...identity(), extra: true }, { ...identity(), direction: 'pod-to-player' },
    { ...identity(), recipient: { ...identity().recipient, privateLabel: 'PRIVATE_LABEL' } },
    { ...identity(), recipient: { ...identity().recipient, podId: 'pod_unrelated' } },
    { ...identity(), recipient: { ...identity().recipient, identityId: 'identity_recipient' } },
    { ...identity(), recipient: { ...identity().recipient, subjectKey: digest('acct_third') } },
    { ...identity(), recipient: { kind: 'account', accountId: 'acct_source', subjectKey: digest('acct_source') } },
    { ...identity(), source: { ...identity().source, kind: 'pod-to-pod-handoff' } },
    { ...identity(), source: { ...identity().source, hostIncarnation: 'INVALID' } }]) {
    assert.throws(() => values.capturePodToPlayerConsentIdentity(damaged), invalid);
  }
});

test('consent ID binds the complete immutable direction/source/recipient and keeps the handoff namespace disjoint', () => {
  const input = identity(), id = values.podToPlayerContactId(input);
  assert.match(id, /^[a-f0-9]{64}$/); assert.notEqual(id, values.podToPlayerHandoffId(input.source));
  assert.equal(id, 'c39e49a1a28c9ac7a1137b3470d32843a3fd8a31369c5f0d26c0076a71d16cc7');
  assert.equal(values.podToPlayerHandoffId(input.source), '95b9f6a31c56330f82f38b203943b9e54024fbda8fba668208f66a01e5decb18');
  const reordered = { recipient: Object.fromEntries(Object.entries(input.recipient).reverse()), source: Object.fromEntries(Object.entries(input.source).reverse()) };
  assert.equal(values.podToPlayerContactId(reordered), id);
  for (const changed of [
    { ...identity(), source: { ...input.source, podId: 'pod_other' } },
    { ...identity(), source: { ...input.source, memberId: 'member_other' } },
    { ...identity(), source: { ...input.source, identityId: 'identity_other' } },
    { ...identity(), source: { ...input.source, subjectKey: digest('acct_other_source') } },
    { ...identity(), source: { ...input.source, hostIncarnation: 'c'.repeat(64) } },
    { ...identity(), source: { ...input.source, planId: 'plan_' + 'c'.repeat(64) } },
    { ...identity(), source: { ...input.source, planRevision: 2 } },
    { ...identity(), recipient: { kind: 'account', accountId: 'acct_third', subjectKey: digest('acct_third') } },
  ]) assert.notEqual(values.podToPlayerContactId(changed), id);
  assert.throws(() => values.podToPlayerContactId({ ...identity(), privateLabel: 'PRIVATE_LABEL' }), invalid);
  assert.throws(() => values.podToPlayerContactId({ ...identity(), generation: 'f'.repeat(64) }), invalid);
});

test('consent role references belong to the two exact accounts and one actual source Pod without mutable fields', () => {
  const input = identity(), contactId = values.podToPlayerContactId(input), refs = values.podToPlayerConsentReferences(input);
  assert.deepEqual(refs, {
    sender: { kind, role: 'sender', direction: 'pod-to-player', podId: input.source.podId, memberId: input.source.memberId,
      identityId: input.source.identityId, subjectKey: input.source.subjectKey, contactId },
    recipient: { kind, role: 'recipient', direction: 'pod-to-player', sourcePodId: input.source.podId,
      accountId: input.recipient.accountId, subjectKey: input.recipient.subjectKey, contactId },
  });
  for (const ref of Object.values(refs)) {
    const copied = values.capturePodToPlayerConsentReference(ref); assert.deepEqual(copied, ref); assert.notEqual(copied, ref);
    for (const field of ['privateLabel', 'generation', 'authority', 'enabled']) assert.throws(() => values.capturePodToPlayerConsentReference({ ...ref, [field]: 'PRIVATE' }), invalid);
  }
  for (const damaged of [{ ...refs.sender, role: 'recipient' }, { ...refs.recipient, role: 'sender' },
    { ...refs.recipient, subjectKey: input.source.subjectKey }, { ...refs.recipient, podId: 'pod_recipient' },
    { ...refs.recipient, sourcePodId: 'INVALID' }, { ...refs.sender, contactId: 'INVALID' }, { ...refs.sender, direction: 'pod-to-pod' }]) {
    assert.throws(() => values.capturePodToPlayerConsentReference(damaged), invalid);
  }
});

const attempt = () => ({ privateLabel: 'Chosen private label', enabled: true, authority: 'c'.repeat(64), generation: 'd'.repeat(64),
  expectedVersion: 0, expectedGeneration: null });
test('consent attempts require an explicit canonical label and the exact frozen predecessor pair', () => {
  const input = attempt(), saved = values.capturePodToPlayerConsentAttempt(input);
  assert.deepEqual(saved, input); assert.notEqual(saved, input); input.privateLabel = 'Changed'; assert.equal(saved.privateLabel, 'Chosen private label');
  const canonical = cleanText('  Cafe\u0301   friend  ', 'Private label', 24);
  assert.equal(values.capturePodToPlayerConsentAttempt({ ...attempt(), privateLabel: canonical }).privateLabel, 'Café friend');
  const next = { ...attempt(), enabled: false, expectedVersion: 1, expectedGeneration: 'e'.repeat(64) };
  assert.deepEqual(values.capturePodToPlayerConsentAttempt(next), next);
  for (const damaged of [null, [], { ...attempt(), extra: true }, { ...attempt(), privateLabel: '  Name  ' },
    { ...attempt(), privateLabel: 'Cafe\u0301' }, { ...attempt(), privateLabel: '' }, { ...attempt(), privateLabel: 'x'.repeat(25) },
    { ...attempt(), privateLabel: '<private>' }, { ...attempt(), privateLabel: 'A\nB' },
    { ...attempt(), enabled: 1 }, { ...attempt(), authority: 'A'.repeat(64) }, { ...attempt(), generation: 'd'.repeat(32) },
    { ...attempt(), expectedVersion: -1 }, { ...attempt(), expectedVersion: Number.MAX_SAFE_INTEGER + 1 },
    { ...attempt(), expectedVersion: 1 }, { ...attempt(), expectedGeneration: 'e'.repeat(64) },
    Object.fromEntries(Object.entries(attempt()).filter(([key]) => key !== 'expectedGeneration')),
    Object.fromEntries(Object.entries(attempt()).filter(([key]) => key !== 'expectedVersion'))]) {
    assert.throws(() => values.capturePodToPlayerConsentAttempt(damaged), invalid);
  }
});

test('consent own-export values allow disabled consent but exclude code, peer and authority fields', () => {
  const input = { kind, id: 'ref_' + 'f'.repeat(64), sourcePodId: 'pod_source', planId: identity().source.planId, planRevision: 1,
    enabled: false, privateLabel: 'Chosen private label' };
  const saved = values.captureOwnedPodToPlayerConsent(input); assert.deepEqual(saved, input); assert.notEqual(saved, input);
  for (const field of ['accountId', 'subjectKey', 'providerSubject', 'email', 'generation', 'authority', 'code', 'role', 'identity']) {
    assert.throws(() => values.captureOwnedPodToPlayerConsent({ ...input, [field]: 'PRIVATE' }), invalid);
  }
  for (const damaged of [{ ...input, kind: 'pod-to-player-handoff' }, { ...input, id: 'INVALID' }, { ...input, sourcePodId: 'INVALID' },
    { ...input, planId: 'INVALID' }, { ...input, planRevision: 0 }, { ...input, planRevision: 129 }, { ...input, enabled: null },
    { ...input, privateLabel: ' Name ' }, Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'privateLabel'))]) {
    assert.throws(() => values.captureOwnedPodToPlayerConsent(damaged), invalid);
  }
});
