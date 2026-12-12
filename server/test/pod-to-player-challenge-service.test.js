import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions, scopePath } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { digest } from '../src/competition-values.js';
import { podToPlayerContactId, podToPlayerHandoffId } from '../src/pod-to-player-contact-values.js';
import { PodToPlayerChallenges } from '../src/pod-to-player-challenge-service.js';
import { PodToPlayerActionEnvelope } from '../src/pod-to-player-action-envelope.js';
import { friendlyChallengeRef } from '../src/pod-friendly-challenge-values.js';
import { PodGroupOwnedExportService } from '../src/pod-group-owned-export-service.js';
import { podToPlayerRoute } from '../src/pod-to-player-http.js';

class Store extends MemoryAccountHistoryStore {
  writes = []; pages = [];
  async read(path) {
    await this.beforeRead?.(path);
    if (this.values.has(path)) return structuredClone(this.values.get(path));
    const parts = path.replace(/\.json$/, '').split('/');
    for (let end = parts.length - 1; end > 0; end--) {
      const parent = parts.slice(0, end).join('/') + '.json';
      if (!this.values.has(parent)) continue;
      let value = this.values.get(parent);
      for (const key of parts.slice(end)) value = value?.[key];
      return structuredClone(value ?? null);
    }
    return null;
  }
  async update(path, change) {
    this.writes.push(path);
    const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current)); // Repeat a conditional callback.
    const next = change(current);
    this.values.set(path, structuredClone(next));
    await this.afterWrite?.(path);
    return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    this.pages.push(path);
    const rows = Object.entries(await this.read(path) ?? {}).sort(([a], [b]) => (direction === 'asc' ? 1 : -1) * (a < b ? -1 : a > b ? 1 : 0))
      .filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value })), nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const meeting = { title: 'Friday game', startsAt: 1900000000000, timeZone: 'America/Los_Angeles',
  place: { kind: 'public-venue', label: 'Private fixture venue' }, status: 'scheduled' };
const missing = { status: 404, code: 'GROUP_CONTENT_UNAVAILABLE' };
const conflict = { status: 409, code: 'GROUP_CONTENT_CONFLICT' };
async function fixture() {
  const store = new Store(); let n = 0;
  const history = new AccountHistory({ store, createId: () => 'b2_account' + ++n });
  const accounts = {};
  for (const subject of ['host', 'recipient', 'other']) accounts[subject] = await history.ensureAccount(subject);
  const competitions = new Competitions({ store, now: () => 1000, createId: () => 'b2_group' + ++n });
  const pod = await competitions.createPod(accounts.host, { name: 'Friday Pod', displayName: 'Host' });
  const registry = new PodGroupRegistry({ store, now: () => 1000 });
  const groups = new PodGroupService({ accountHistory: history, competitions, registry });
  const plan = (await groups.create('host', accounts.host, { podId: pod.id, kind: 'meetup',
    createRequestId: 'b2_meetup_fixture', content: meeting })).data.entry;
  const blocks = new MeetupInvitationBlocks(store);
  const fresh = () => new PodToPlayerChallenges({ accountHistory: history, competitions, registry, invitationBlocks: blocks });
  const context = { sourcePodId: pod.id, planId: plan.id, planRevision: 1 };
  const f = { store, history, accounts, competitions, pod, registry, groups, plan, blocks, fresh, context, service: fresh() };
  f.request = async () => {
    const prepared = await f.service.prepareRequest('host', accounts.host, context);
    return (await f.service.commitRequest('host', accounts.host, prepared.action)).data.requestCode;
  };
  f.approve = async requestCode => {
    const prepared = await f.service.prepareApproval('recipient', accounts.recipient, { requestCode, privateLabel: 'Table friend', enabled: true });
    return { prepared, receipt: await f.service.commitApproval('recipient', accounts.recipient, prepared.action) };
  };
  store.writes = [];
  return f;
}
test('B2 complete private approval and own disable do not create a recipient identity or Send', async () => {
  const f = await fixture();
  const directory = structuredClone(f.store.values.get('competitions/directory.json'));
  const before = structuredClone(f.store.values);
  const prepared = await f.service.prepareRequest('host', f.accounts.host, f.context);
  assert.equal(f.store.writes.length, 0);
  assert.deepEqual(f.store.values, before);
  const requestCode = (await f.service.commitRequest('host', f.accounts.host, prepared.action)).data.requestCode;
  const requestReview = await f.service.reviewRequest('recipient', f.accounts.recipient, { requestCode });
  assert.deepEqual(requestReview.data, { preview: { source: { name: 'Friday Pod' },
    meetup: { title: meeting.title, startsAt: meeting.startsAt, timeZone: meeting.timeZone, status: 'scheduled' } } });
  const { prepared: approval, receipt } = await f.approve(requestCode);
  const sourceReview = await f.service.reviewApproval('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode });
  assert.deepEqual(sourceReview.data, { preview: requestReview.data.preview, privateLabel: 'Table friend' });
  assert.deepEqual(f.store.values.get('competitions/directory.json'), directory);
  assert.ok(f.store.writes.every(path => /^(?:pod-group-registry-v1|pod-to-player-handoffs-v1|pod-to-player-contacts-v1)\//.test(path)), f.store.writes.join('\n'));
  const own = { sourcePodId: f.pod.id, contactId: podToPlayerContactId(approval.action.identity) };
  const disable = await f.service.prepareDisable('recipient', f.accounts.recipient, own);
  f.store.writes = [];
  assert.deepEqual((await f.service.commitDisable('recipient', f.accounts.recipient, disable.action)).data, { disabled: true });
  assert.deepEqual(f.store.writes, [`pod-to-player-contacts-v1/${f.pod.id}/${own.contactId}.json`]);
  await assert.rejects(f.service.reviewApproval('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode }), missing);
});
test('B2 freezes the exact V3 authority tuple and host incarnation', async () => {
  const f = await fixture(), scope = await f.competitions.observeScope('pod', f.pod.id);
  const member = Object.values(scope.members)[0], subjectKey = digest(f.accounts.host);
  const sourceBinding = [f.pod.id, member.id, member.identityId, subjectKey];
  const incarnation = digest(['pod-to-player-host-incarnation-v1', sourceBinding, 0]);
  const sourceIdentity = ['pod-to-player-handoff', ...sourceBinding, 'pod-to-player', incarnation, f.plan.id, 1];
  const authority = digest(['pod-to-player-source-authority-v1', sourceIdentity,
    [member.id, 0, 1000], 'Friday Pod', 0, null, [f.plan.id, 1, 'scheduled', member.id, 0]]);
  const { action } = await f.service.prepareRequest('host', f.accounts.host, f.context);
  assert.equal(action.source.hostIncarnation, incarnation);
  assert.equal(action.attempt.authority, authority);
});
test('B2 serializable actions retry through a fresh service after successful writes lose ACK', async () => {
  const f = await fixture(), request = await f.service.prepareRequest('host', f.accounts.host, f.context);
  let lost = true;
  f.store.afterWrite = async path => { if (lost && path.startsWith('pod-to-player-handoffs-v1/')) { lost = false; throw new Error('lost ACK'); } };
  await assert.rejects(f.service.commitRequest('host', f.accounts.host, request.action), { status: 503 });
  f.store.afterWrite = null;
  const requestCode = (await f.fresh().commitRequest('host', f.accounts.host, JSON.parse(JSON.stringify(request.action)))).data.requestCode;
  const approval = await f.service.prepareApproval('recipient', f.accounts.recipient, { requestCode, privateLabel: 'Friend', enabled: true });
  lost = true;
  f.store.afterWrite = async path => { if (lost && path.startsWith('pod-to-player-contacts-v1/')) { lost = false; throw new Error('lost ACK'); } };
  await assert.rejects(f.service.commitApproval('recipient', f.accounts.recipient, approval.action), { status: 503 });
  f.store.afterWrite = null;
  const replay = await f.fresh().commitApproval('recipient', f.accounts.recipient, JSON.parse(JSON.stringify(approval.action)));
  assert.match(replay.data.approvalCode, /^ta1\.[a-f0-9]{64}\.[a-f0-9]{64}$/);
});
test('B2 rejects self, other actors, crossed code families and implicit approval', async () => {
  const f = await fixture(), requestCode = await f.request();
  await assert.rejects(f.service.reviewRequest('host', f.accounts.host, { requestCode }), missing);
  const prepared = await f.service.prepareRequest('host', f.accounts.host, f.context);
  await assert.rejects(f.service.commitRequest('other', f.accounts.other, prepared.action), missing);
  for (const code of [requestCode + '.extra', ' ' + requestCode, requestCode.replace('tc1', 'ta1')])
    await assert.rejects(f.service.reviewRequest('recipient', f.accounts.recipient, { requestCode: code }), missing);
  await assert.rejects(f.service.prepareApproval('recipient', f.accounts.recipient, { requestCode, privateLabel: 'Friend', enabled: false }), { status: 400 });
});
test('B2 rename away and back invalidates old request and consent without reviving it', async () => {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  for (const name of ['Different Pod', 'Friday Pod']) await f.competitions.podMemberAction(f.accounts.host, f.pod.id, { action: 'rename', name });
  await assert.rejects(f.service.reviewRequest('recipient', f.accounts.recipient, { requestCode }), missing);
  await assert.rejects(f.service.reviewApproval('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode }), missing);
});
test('B2 own disable still works after a source block and cancellation without returning a preview', async () => {
  const f = await fixture(), requestCode = await f.request(), { prepared } = await f.approve(requestCode);
  await f.blocks.block(f.accounts.recipient, f.accounts.host, 'Host');
  await f.groups.reviseOwnById('host', f.accounts.host, { podId: f.pod.id, id: f.plan.id,
    requestId: 'b2_cancel_fixture', expectedRevision: 1, content: { ...meeting, status: 'cancelled' } });
  const own = { sourcePodId: f.pod.id, contactId: podToPlayerContactId(prepared.action.identity) };
  await assert.rejects(f.service.prepareDisable('other', f.accounts.other, own), missing);
  const disable = await f.service.prepareDisable('recipient', f.accounts.recipient, own);
  assert.deepEqual(disable.data, {});
  const receipt = await f.service.commitDisable('recipient', f.accounts.recipient, disable.action);
  assert.deepEqual(receipt.data, { disabled: true });
  assert.deepEqual(await f.fresh().commitDisable('recipient', f.accounts.recipient, JSON.parse(JSON.stringify(disable.action))), receipt);
});

test('B2 reviews are zero-write observations and never create or inspect a recipient competition identity', async () => {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  const before = structuredClone(f.store.values); f.store.writes = [];
  f.history.ensureAccount = () => assert.fail('Review created an account');
  f.competitions.readScope = () => assert.fail('Review used a helping source read');
  const identity = f.competitions.identity.bind(f.competitions);
  f.competitions.identity = actual => { assert.equal(actual, f.accounts.host); return identity(actual); };
  await f.service.reviewRequest('recipient', f.accounts.recipient, { requestCode });
  await f.service.reviewApproval('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode });
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
for (const condition of ['absent', 'stale']) test(`B2 source approval review denies ${condition} current handoff`, async () => {
  const f = await fixture(), requestCode = await f.request(), { prepared, receipt } = await f.approve(requestCode);
  const path = `pod-to-player-handoffs-v1/${podToPlayerHandoffId(prepared.action.identity.source)}.json`;
  if (condition === 'absent') f.store.values.delete(path); else f.store.values.get(path).authority = 'f'.repeat(64);
  f.store.writes = []; const before = structuredClone(f.store.values);
  await assert.rejects(f.service.reviewApproval('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode }), missing);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
test('B2 current source eligibility never gates a retained own disable', async () => {
  const f = await fixture(), requestCode = await f.request(), { prepared } = await f.approve(requestCode);
  const raw = f.store.values.get(scopePath('pod', f.pod.id));
  Object.values(raw.members)[0].scopedChallenge = { generation: 'a'.repeat(32), restricted: true }; raw.version++;
  const own = { sourcePodId: f.pod.id, contactId: podToPlayerContactId(prepared.action.identity) };
  f.competitions.observeScope = () => assert.fail('Own disable tried to authorize current source');
  f.registry.resolvePublished = () => assert.fail('Own disable tried to read a plan');
  f.blocks.blocks = () => assert.fail('Own disable tried to require contact permission');
  const disable = await f.service.prepareDisable('recipient', f.accounts.recipient, own);
  assert.deepEqual((await f.service.commitDisable('recipient', f.accounts.recipient, disable.action)).data, { disabled: true });
});
for (const corrupted of [false, [], { generation: 'a'.repeat(32), restricted: 'true' }])
test(`B2 rejects malformed source policy ${JSON.stringify(corrupted)}`, async () => {
  const f = await fixture(), raw = f.store.values.get(scopePath('pod', f.pod.id));
  Object.values(raw.members)[0].scopedChallenge = corrupted;
  await assert.rejects(f.service.prepareRequest('host', f.accounts.host, f.context), { status: 503 });
});
for (const binding of ['wrong', 'missing-key', 'null', 'number', 'missing-row'])
test(`B2 legacy identity mapping must agree in both directions: ${binding}`, async () => {
  const f = await fixture();
  const identity = await f.competitions.identity(f.accounts.host);
  const identities = f.store.values.get('competitions/directory.json').identities;
  if (binding === 'missing-row') delete identities[identity];
  else if (binding === 'missing-key') delete identities[identity].accountKey;
  else identities[identity].accountKey = binding === 'wrong' ? digest(f.accounts.other) : binding === 'null' ? null : 4;
  await assert.rejects(f.service.preflight('host', f.accounts.host, f.context), missing);
});
test('B2 frozen old actions and changed bytes cannot overwrite a newer deliberate approval', async () => {
  const f = await fixture(), requestCode = await f.request(), { prepared } = await f.approve(requestCode);
  const newer = await f.service.prepareApproval('recipient', f.accounts.recipient, { requestCode, privateLabel: 'New name', enabled: true });
  await f.service.commitApproval('recipient', f.accounts.recipient, newer.action);
  await assert.rejects(f.fresh().commitApproval('recipient', f.accounts.recipient, prepared.action), conflict);
  const changed = structuredClone(newer.action); changed.attempt.privateLabel = 'Changed';
  await assert.rejects(f.service.commitApproval('recipient', f.accounts.recipient, changed), conflict);
  const own = { sourcePodId: f.pod.id, contactId: podToPlayerContactId(newer.action.identity) };
  const disable = await f.service.prepareDisable('recipient', f.accounts.recipient, own);
  await f.service.commitDisable('recipient', f.accounts.recipient, disable.action);
  const latest = await f.service.prepareApproval('recipient', f.accounts.recipient, { requestCode, privateLabel: 'New name', enabled: true });
  await f.service.commitApproval('recipient', f.accounts.recipient, latest.action);
  await assert.rejects(f.service.commitDisable('recipient', f.accounts.recipient, disable.action), conflict);
});
for (const root of ['recipient', 'source-policy', 'pod']) test(`B2 own disable denies closed ${root} without repairing storage`, async () => {
  const f = await fixture(), requestCode = await f.request(), { prepared } = await f.approve(requestCode);
  const own = { sourcePodId: f.pod.id, contactId: podToPlayerContactId(prepared.action.identity) };
  const disable = await f.service.prepareDisable('recipient', f.accounts.recipient, own);
  if (root === 'recipient') await f.registry.closeAuthor(f.accounts.recipient);
  else if (root === 'pod') await f.registry.closePod(f.pod.id);
  else f.store.values.set(`pod-group-registry-v1/author_${digest({ challengePolicy: digest(f.accounts.host) })}/head.json`, { schemaVersion: 1, state: 'closed' });
  const before = structuredClone(f.store.values); f.store.writes = [];
  await assert.rejects(f.service.commitDisable('recipient', f.accounts.recipient, disable.action), missing);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
test('B2 corrupt stored source identity is storage failure rather than caller input failure', async () => {
  const f = await fixture(), raw = f.store.values.get(scopePath('pod', f.pod.id));
  const member = Object.values(raw.members)[0], directory = f.store.values.get('competitions/directory.json');
  const previous = member.identityId; member.identityId = 'malformed';
  directory.accounts[digest(f.accounts.host)] = member.identityId;
  directory.identities[member.identityId] = directory.identities[previous]; delete directory.identities[previous];
  await assert.rejects(f.service.preflight('host', f.accounts.host, f.context), { status: 503, code: 'GROUP_CONTENT_STORAGE' });
});
test('B2 corrupt own point exposes only unavailable and cannot be repaired', async () => {
  const f = await fixture(), requestCode = await f.request(), { prepared } = await f.approve(requestCode);
  const own = { sourcePodId: f.pod.id, contactId: podToPlayerContactId(prepared.action.identity) };
  f.store.values.get(`pod-to-player-contacts-v1/${own.sourcePodId}/${own.contactId}.json`).privateLabel = null;
  f.store.writes = []; const before = structuredClone(f.store.values);
  await assert.rejects(f.service.prepareDisable('recipient', f.accounts.recipient, own), missing);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
for (const reason of [undefined, null, false, 0, '']) for (const final of ['healthy', 'changed', 'io'])
test(`B2 falsy source failure ${String(reason)} preserves final actor ${final}`, async () => {
  const f = await fixture(), lookup = f.history.existingAccount.bind(f.history); let calls = 0;
  f.registry.resolvePublished = async () => { throw reason; };
  f.history.existingAccount = async subject => {
    if (++calls === 3) { if (final === 'changed') return f.accounts.other; if (final === 'io') throw new Error('PRIVATE provider error'); }
    return lookup(subject);
  };
  await assert.rejects(f.service.preflight('host', f.accounts.host, f.context), final === 'healthy'
    ? { status: 503, code: 'GROUP_CONTENT_STORAGE' }
    : { status: final === 'changed' ? 409 : 503, code: final === 'changed' ? 'ACCOUNT_TARGET_CHANGED' : 'ACCOUNT_UNAVAILABLE' });
});
const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
for (const change of ['rename', 'block', 'host block', 'consent', 'handoff'])
test(`B2 held final actor wait cannot release stale recipient preview after ${change}`, { timeout: 5000 }, async t => {
  const f = await fixture(), requestCode = await f.request(), approved = await f.approve(requestCode);
  const entered = deferred(), gate = deferred(), lookup = f.history.existingAccount.bind(f.history); let calls = 0;
  t.after(() => gate.release());
  f.history.existingAccount = async subject => {
    if (subject === 'recipient' && ++calls === 3) { entered.release(); await gate.promise; }
    return lookup(subject);
  };
  const pending = f.service.reviewRequest('recipient', f.accounts.recipient, { requestCode });
  const rejected = assert.rejects(pending, missing);
  await entered.promise;
  try {
    if (change === 'rename') await f.competitions.podMemberAction(f.accounts.host, f.pod.id, { action: 'rename', name: 'Changed Pod' });
    else if (change === 'block') await f.blocks.block(f.accounts.recipient, f.accounts.host, 'Host');
    else if (change === 'host block') await f.blocks.block(f.accounts.host, f.accounts.recipient, 'Recipient');
    else if (change === 'consent') {
      const id = podToPlayerContactId(approved.prepared.action.identity);
      f.store.values.get(`pod-to-player-contacts-v1/${f.pod.id}/${id}.json`).generation = 'e'.repeat(64);
    } else f.store.values.delete(`pod-to-player-handoffs-v1/${podToPlayerHandoffId(approved.prepared.action.identity.source)}.json`);
  } finally { gate.release(); }
  await rejected;
});
test('B2 captures request input and prepared action before the initial actor wait', { timeout: 5000 }, async t => {
  const f = await fixture(), lookup = f.history.existingAccount.bind(f.history);
  const captured = structuredClone(f.context), entered = deferred(), gate = deferred(); let first = true;
  t.after(() => gate.release());
  f.history.existingAccount = async subject => { if (first) { first = false; entered.release(); await gate.promise; } return lookup(subject); };
  const running = f.service.prepareRequest('host', f.accounts.host, captured);
  await entered.promise; captured.sourcePodId = 'pod_other'; gate.release();
  const prepared = await running;
  assert.equal(prepared.action.source.podId, f.pod.id);
  const secondEntered = deferred(), secondGate = deferred(); first = true; t.after(() => secondGate.release());
  f.history.existingAccount = async subject => { if (first) { first = false; secondEntered.release(); await secondGate.promise; } return lookup(subject); };
  const commit = f.service.commitRequest('host', f.accounts.host, prepared.action);
  await secondEntered.promise; prepared.action.source.podId = 'pod_mutated'; prepared.action.attempt.secret = 'f'.repeat(32); secondGate.release();
  const receipt = await commit; assert.match(receipt.data.requestCode, /^tc1\./);
  await f.service.reviewRequest('recipient', f.accounts.recipient, { requestCode: receipt.data.requestCode });
});
test('B2 a deleted legacy source cannot invoke ordinary cleanup during review', async () => {
  const f = await fixture(), requestCode = await f.request();
  f.store.values.set(scopePath('pod', f.pod.id), { schemaVersion: 1, id: f.pod.id, kind: 'pod', deleted: true, deletedAt: 1000 });
  f.competitions.podContentEraser = { erasePod: () => assert.fail('Review helped deletion') };
  const before = structuredClone(f.store.values); f.store.writes = [];
  await assert.rejects(f.service.reviewRequest('recipient', f.accounts.recipient, { requestCode }), missing);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
for (const condition of ['epoch', 'nonowner', 'restricted', 'erased', 'absent-host', 'other-host', 'cancelled-plan', 'review-owner'])
test(`B2 denies ineligible source ${condition}`, async () => {
  const f = await fixture(), raw = f.store.values.get(scopePath('pod', f.pod.id)), member = Object.values(raw.members)[0];
  if (condition === 'epoch') member.membershipRevision = 1;
  else if (condition === 'nonowner') raw.ownerId = 'member_missing';
  else if (condition === 'restricted') member.scopedChallenge = { generation: 'a'.repeat(32), restricted: true };
  else if (condition === 'erased') member.scopedChallengeErased = true;
  else if (condition === 'review-owner') raw.members.member_ambiguous = { ...member, id: 'member_ambiguous' };
  else {
    const resolve = f.registry.resolvePublished.bind(f.registry);
    f.registry.resolvePublished = async (...args) => {
      const plan = await resolve(...args);
      if (condition === 'absent-host') delete plan.attendanceHost;
      else if (condition === 'other-host') plan.attendanceHost.id = 'member_other';
      else plan.entry.content.status = 'cancelled';
      return plan;
    };
  }
  await assert.rejects(f.service.preflight('host', f.accounts.host, f.context), missing);
});
test('B2 same-name rename and unrelated Pod activity do not revoke a completed approval', async () => {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  await f.competitions.podMemberAction(f.accounts.host, f.pod.id, { action: 'rename', name: ' Friday   Pod ' });
  const raw = f.store.values.get(scopePath('pod', f.pod.id)); raw.version++; raw.unrelatedFixtureCounter = 3;
  await f.service.reviewApproval('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode });
  assert.equal(raw.representationRevision, 0);
});
test('B2 recipient with an unrelated Pod still approves as an account without sharing its name', async () => {
  const f = await fixture();
  await f.competitions.createPod(f.accounts.recipient, { name: 'Unrelated private Pod', displayName: 'PRIVATE RECIPIENT NAME' });
  const directory = structuredClone(f.store.values.get('competitions/directory.json'));
  const requestCode = await f.request(), { prepared, receipt } = await f.approve(requestCode);
  assert.deepEqual(prepared.action.identity.recipient, { kind: 'account', accountId: f.accounts.recipient, subjectKey: digest(f.accounts.recipient) });
  const review = await f.service.reviewApproval('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode });
  assert.equal(review.data.privateLabel, 'Table friend'); assert.ok(!JSON.stringify(review).includes('PRIVATE'));
  assert.deepEqual(f.store.values.get('competitions/directory.json'), directory);
});
test('B3 deliberate Send creates exactly one private challenge after approval, with the fixed consent witness', async () => {
  const f = await fixture(), requestCode = await f.request(), { prepared: approval, receipt } = await f.approve(requestCode);
  assert.equal([...f.store.values.keys()].filter(path => path.startsWith('pod-friendly-challenges-v1/')).length, 0);
  f.store.writes = []; const before = structuredClone(f.store.values);
  const send = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode, requestId: 'b3_send_fixture_01' });
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
  assert.deepEqual(send.data, { preview: receipt.data.preview, privateLabel: 'Table friend' });
  const contactId = podToPlayerContactId(approval.action.identity);
  assert.equal(send.action.identity.witness, digest(['pod-to-player-thread-authority-v1', approval.action.attempt.authority,
    contactId, approval.action.attempt.generation, 'Table friend']));
  const deniedBefore = structuredClone(f.store.values);
  await assert.rejects(f.registry.createFriendlyChallenge(send.action.identity), missing);
  assert.deepEqual(f.store.values, deniedBefore); assert.deepEqual(f.store.writes, []);
  const sent = await f.service.commitSend('host', f.accounts.host, send.action);
  assert.deepEqual(sent.data, { sourcePodId: f.pod.id, id: send.action.identity.id });
  const path = `pod-friendly-challenges-v1/${f.pod.id}/${sent.data.id}.json`, point = f.store.values.get(path);
  assert.equal(point.state, 'open'); assert.equal(point.friendlyUpdate, undefined);
  assert.deepEqual(point.admission.recipient, { kind: 'account', accountId: f.accounts.recipient,
    subjectKey: digest(f.accounts.recipient), privateLabel: 'Table friend' });
  const replay = await f.fresh().commitSend('host', f.accounts.host, JSON.parse(JSON.stringify(send.action)));
  assert.deepEqual(replay, sent);
  assert.equal([...f.store.values.keys()].filter(key => key.startsWith('pod-friendly-challenges-v1/')).length, 1);
  assert.ok(f.store.writes.every(key => /^(?:pod-group-registry-v1|pod-friendly-challenges-v1)\//.test(key)));
});
test('B3 same opaque Send survives successful publication with a lost ACK and a fresh server', async () => {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  const send = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode, requestId: 'b3_send_lost_ack' });
  const options = { enabled: true, key: Buffer.alloc(32, 17), keyId: 'b3_fixture_only' };
  const token = new PodToPlayerActionEnvelope(options).seal(send.action, 'send', f.accounts.host);
  let lost = true;
  f.store.afterWrite = async path => {
    if (lost && path.startsWith('pod-friendly-challenges-v1/') && f.store.values.get(path)?.state === 'open') { lost = false; throw new Error('lost ACK'); }
  };
  await assert.rejects(f.service.commitSend('host', f.accounts.host, new PodToPlayerActionEnvelope(options).open(token, 'send', f.accounts.host)), { status: 503 });
  f.store.afterWrite = null;
  const replay = await f.fresh().commitSend('host', f.accounts.host, new PodToPlayerActionEnvelope(options).open(token, 'send', f.accounts.host));
  assert.equal(replay.data.id, send.action.identity.id);
});
test('B3 disabled or renewed permission fences an older prepared Send before challenge enrollment', async () => {
  for (const change of ['disable', 'renew']) {
    const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
    const send = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode, requestId: 'b3_send_fenced_01' });
    if (change === 'renew') await f.approve(requestCode);
    else {
      const disable = await f.service.prepareDisable('recipient', f.accounts.recipient, receipt.data.ownReference);
      await f.service.commitDisable('recipient', f.accounts.recipient, disable.action);
    }
    const before = structuredClone(f.store.values); f.store.writes = [];
    await assert.rejects(f.service.commitSend('host', f.accounts.host, send.action), missing);
    assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
  }
});
test('B3 approved producer requires strict successful confirmation before publishing', async () => {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  const send = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode, requestId: 'b3_send_unconfirmed' });
  await assert.rejects(f.registry.createApprovedPodToPlayerChallenge(send.action.identity, async () => undefined), { status: 503 });
  assert.equal(f.store.values.get(`pod-friendly-challenges-v1/${f.pod.id}/${send.action.identity.id}.json`).state, 'reserved');
});
test('B3 a reserved sender request cannot enroll a substituted approved recipient', async () => {
  const f = await fixture(), requestCode = await f.request(), first = await f.approve(requestCode);
  const other = await f.service.prepareApproval('other', f.accounts.other, { requestCode, privateLabel: 'Other friend', enabled: true });
  const otherReceipt = await f.service.commitApproval('other', f.accounts.other, other.action);
  const requestId = 'b3_same_sender_request';
  const firstSend = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: first.receipt.data.approvalCode, requestId });
  const otherSend = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: otherReceipt.data.approvalCode, requestId });
  await f.service.commitSend('host', f.accounts.host, firstSend.action);
  const before = structuredClone(f.store.values);
  await assert.rejects(f.service.commitSend('host', f.accounts.host, otherSend.action), conflict);
  assert.deepEqual(f.store.values, before);
});
test('B3 private producer preserves observed recipient closure over later source I/O failure', async () => {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  const send = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode, requestId: 'b3_closure_precedence' });
  const root = actual => `pod-group-registry-v1/author_${digest({ challengePolicy: digest(actual) })}/head.json`;
  let closedObserved = false;
  f.store.beforeRead = async path => { if (closedObserved && path === root(f.accounts.host)) throw new Error('late source I/O'); };
  await assert.rejects(f.registry.createApprovedPodToPlayerChallenge(send.action.identity, async () => {
    f.store.values.get(root(f.accounts.recipient)).state = 'closing';
    try { await f.registry.assertFriendlyChallengeReference(send.action.identity, 'recipient'); }
    catch (error) { closedObserved = error?.code === 'GROUP_REGISTRY_CLOSED'; throw error; }
    assert.fail('Closing recipient was admitted');
  }), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.equal(closedObserved, true);
});
test('B3 registration closure survives a failed awaited reserved-point cleanup', async () => {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  const send = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode, requestId: 'b3_registration_closed' });
  const pointPath = `pod-friendly-challenges-v1/${f.pod.id}/${send.action.identity.id}.json`;
  const recipientRoot = `pod-group-registry-v1/author_${digest({ challengePolicy: digest(f.accounts.recipient) })}/head.json`;
  let failCleanup = false, cleanupAttempted = false;
  f.store.afterWrite = async path => {
    if (path === pointPath && f.store.values.get(path)?.state === 'reserved') {
      f.store.values.get(recipientRoot).state = 'closing'; failCleanup = true;
    }
  };
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change) => {
    if (failCleanup && path === pointPath) { cleanupAttempted = true; throw new Error('cleanup source I/O failure'); }
    return update(path, change);
  };
  await assert.rejects(f.registry.createApprovedPodToPlayerChallenge(send.action.identity, async () => assert.fail('Closed registration reached publication')), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.equal(cleanupAttempted, true);
  assert.equal(f.store.values.get(pointPath).state, 'reserved');
});
async function sentFixture() {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  const send = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode, requestId: 'b3_thread_fixture_send' });
  const sent = await f.service.commitSend('host', f.accounts.host, send.action);
  return { ...f, thread: sent.data, send };
}
for (const [operation, change] of [['open', 'disable'], ['open', 'label'], ['open', 'source'], ['read-replay', 'generation'],
  ['reply', 'disable'], ['reply', 'handoff'], ['pending', 'reference'], ['decline', 'generation']])
test(`B3 shared audience phase denies ${operation} after ${change} during participant I/O before thread-body access`, { timeout: 5000 }, async t => {
  const f = await sentFixture(), entered = deferred(), gate = deferred(), checkBlocks = f.blocks.blocks.bind(f.blocks);
  const body = { ...f.thread, requestId: 'b3_participant_reply', text: 'Own retained reply' };
  if (operation === 'read-replay') await f.service.addReply('recipient', f.accounts.recipient, body);
  const pointPath = `pod-friendly-challenges-v1/${f.pod.id}/${f.thread.id}.json`, beforePoint = structuredClone(f.store.values.get(pointPath));
  let held = false, bodyReads = 0;
  t.after(() => gate.release()); f.store.writes = [];
  f.store.beforeRead = async path => { if (path === pointPath) bodyReads++; };
  f.blocks.blocks = async (...args) => {
    if (!held) { held = true; entered.release(); await gate.promise; }
    return checkBlocks(...args);
  };
  const pageCount = f.store.pages.length;
  const running = operation === 'pending' ? f.service.pending('recipient', f.accounts.recipient, { limit: 8, cursor: null })
    : operation === 'decline' ? f.service.decline('recipient', f.accounts.recipient, { ...f.thread, requestId: 'b3_participant_decline' })
    : operation === 'open' ? f.service.open('recipient', f.accounts.recipient, f.thread)
    : f.service.addReply('recipient', f.accounts.recipient, body, { allowNew: operation !== 'read-replay' });
  const observed = running.then(value => ({ value }), error => ({ error }));
  await entered.promise;
  try {
    const contactId = f.send.action.approvalCode.split('.')[1];
    const consent = f.store.values.get(`pod-to-player-contacts-v1/${f.pod.id}/${contactId}.json`);
    if (change === 'disable') { consent.enabled = false; consent.version++; }
    else if (change === 'generation') { consent.generation = 'e'.repeat(64); consent.version++; }
    else if (change === 'label') { consent.privateLabel = 'Renewed name'; consent.version++; }
    else if (change === 'source') await f.competitions.podMemberAction(f.accounts.host, f.pod.id, { action: 'rename', name: 'Changed Pod' });
    else if (change === 'handoff') {
      const row = f.store.values.get(`pod-to-player-handoffs-v1/${podToPlayerHandoffId(f.send.action.source)}.json`);
      row.secret = 'e'.repeat(32); row.version++;
    } else {
      const namespace = `author_${digest({ challengePolicy: digest(f.accounts.recipient) })}`, peer = f.pod.id;
      let erased = false;
      for (const [path, row] of f.store.values) if (path.startsWith(`pod-group-registry-v1/${namespace}/buckets/`))
        for (const [id, ref] of Object.entries(row.refs ?? {})) if (ref.kind === 'pod-to-player-contact' && ref.contactId === contactId) {
          row.refs[id] = { state: 'erased', peer, binding: digest({ namespace, id, peer }) }; erased = true;
        }
      assert.equal(erased, true); assert.equal(f.store.values.get(`pod-group-registry-v1/${namespace}/head.json`).state, 'active');
    }
  } finally { gate.release(); }
  const result = await observed;
  if (operation === 'pending') {
    assert.equal(result.error, undefined); assert.deepEqual(result.value.data.items, []);
    assert.ok(f.store.pages.length - pageCount <= 12);
  } else { assert.equal(result.error?.status, missing.status); assert.equal(result.error?.code, missing.code); }
  assert.equal(bodyReads, 0); assert.equal(f.store.writes.includes(pointPath), false);
  assert.deepEqual(f.store.values.get(pointPath), beforePoint);
});
for (const [operation, bodyFailure, final, retire] of [['open', 'io', 'healthy', false], ['read-replay', 'malformed', 'healthy', false],
  ['open', 'falsy', 'healthy', false], ['open', 'io', 'healthy', true], ['read-replay', 'malformed', 'healthy', true],
  ['open', 'success', 'healthy', true], ['read-replay', 'success', 'healthy', true], ['open', 'io', 'changed', true],
  ['open', 'io', 'actor-io', true], ['open', 'missing', 'source-io', false], ['open', 'identity', 'source-io', false],
  ['read-replay', 'conflict', 'healthy', false], ['read-replay', 'conflict', 'healthy', true]])
test(`B3 admitted read completion ${operation}/${bodyFailure}/${final}/${retire ? 'retired' : 'current'}`, { timeout: 5000 }, async t => {
  const f = await sentFixture(), entered = deferred(), gate = deferred(), lookup = f.history.existingAccount.bind(f.history);
  const body = { ...f.thread, requestId: 'b3_completion_reply', text: 'Own exact reply' };
  if (operation === 'read-replay') await f.service.addReply('recipient', f.accounts.recipient, body);
  const pointPath = `pod-friendly-challenges-v1/${f.pod.id}/${f.thread.id}.json`, resolve = f.registry.resolvePublished.bind(f.registry);
  let calls = 0, bodySeen = false, laterSourceReads = 0;
  t.after(() => gate.release()); f.store.writes = [];
  f.history.existingAccount = async subject => {
    if (subject === 'recipient' && ++calls === 3) {
      entered.release(); await gate.promise;
      if (final === 'changed') return f.accounts.other;
      if (final === 'actor-io') throw new Error('PRIVATE actor failure');
    }
    return lookup(subject);
  };
  f.registry.resolvePublished = async (...args) => {
    if (bodySeen && final === 'source-io') { laterSourceReads++; throw new Error('PRIVATE later source failure'); }
    return resolve(...args);
  };
  f.store.beforeRead = async path => {
    if (path !== pointPath || bodySeen) return; bodySeen = true;
    if (bodyFailure === 'io') throw null;
    if (bodyFailure === 'malformed') f.store.values.get(path).extra = 'PRIVATE';
    if (bodyFailure === 'missing') f.store.values.delete(path);
    if (bodyFailure === 'identity') f.store.values.get(path).admission.recipient =
      { kind: 'account', accountId: f.accounts.other, subjectKey: digest(f.accounts.other), privateLabel: 'Table friend' };
  };
  if (bodyFailure === 'falsy') {
    const fail = async () => { bodySeen = true; throw false; };
    f.registry.readFriendlyChallenge = fail; f.registry.readAdmittedPodToPlayerChallenge = fail;
  }
  const running = operation === 'open' ? f.service.open('recipient', f.accounts.recipient, f.thread)
    : f.service.addReply('recipient', f.accounts.recipient, { ...body, ...(bodyFailure === 'conflict' ? { text: 'Changed text' } : {}) }, { allowNew: false });
  const observed = running.then(value => ({ value }), error => ({ error }));
  await entered.promise;
  try {
    if (retire) {
      const namespace = `author_${digest({ challengePolicy: digest(f.accounts.recipient) })}`, peer = f.pod.id;
      let erased = false;
      for (const [path, row] of f.store.values) if (path.startsWith(`pod-group-registry-v1/${namespace}/buckets/`))
        for (const [id, ref] of Object.entries(row.refs ?? {})) if (ref.kind === 'pod-to-player-challenge') {
          row.refs[id] = { state: 'erased', peer, binding: digest({ namespace, id, peer }) }; erased = true;
        }
      assert.equal(erased, true); assert.equal(f.store.values.get(`pod-group-registry-v1/${namespace}/head.json`).state, 'active');
    }
  } finally { gate.release(); }
  const result = await observed;
  const expected = final === 'changed' ? { status: 409, code: 'ACCOUNT_TARGET_CHANGED' }
    : final === 'actor-io' ? { status: 503, code: 'ACCOUNT_UNAVAILABLE' }
    : retire || ['missing', 'identity'].includes(bodyFailure) ? missing : bodyFailure === 'conflict' ? conflict : { status: 503, code: 'GROUP_CONTENT_STORAGE' };
  assert.equal(result.error?.status, expected.status); assert.equal(result.error?.code, expected.code);
  assert.equal(bodySeen, true); assert.equal(result.value, undefined); assert.equal(laterSourceReads, 0); assert.deepEqual(f.store.writes, []);
  if (operation === 'open' && bodyFailure === 'success' && retire)
    await assert.rejects(f.registry.readFriendlyChallenge(f.pod.id, f.thread.id), { code: 'GROUP_REGISTRY_CLOSED' });
});
async function fullThreadFixture() {
  const f = await sentFixture(); let finalInput, finalReply;
  for (let index = 0; index < 40; index++) {
    finalInput = { ...f.thread, requestId: 'private_limit_reply_' + index, text: 'Retained reply ' + index + '\n' };
    finalReply = await f.service.addReply('recipient', f.accounts.recipient, finalInput);
  }
  return { ...f, finalInput, finalReply, overflow: { ...f.thread, requestId: 'private_limit_overflow', text: 'Own unsent draft\n' } };
}
test('B3 full thread denies a new reply explicitly while exact admitted on/read retries still acknowledge', async () => {
  const f = await fullThreadFixture(), before = structuredClone(f.store.values);
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, f.overflow), { status: 409, code: 'GROUP_CONTENT_LIMIT' });
  const denied = await privateHttp(f, '/thread/reply', 'recipient', f.overflow);
  assert.equal(denied.status, 409); assert.equal(denied.data.error.code, 'GROUP_CONTENT_LIMIT');
  assert.deepEqual(await f.fresh().addReply('recipient', f.accounts.recipient, f.finalInput), f.finalReply);
  f.store.writes = [];
  assert.deepEqual(await f.fresh().addReply('recipient', f.accounts.recipient, f.finalInput, { allowNew: false }), f.finalReply);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, { ...f.finalInput, text: 'Changed replay' }), conflict);
});
test('B3 full-thread outcome repeats thread/source guards after the final actor wait', async t => {
  const f = await fullThreadFixture(), entered = deferred(), gate = deferred(), lookup = f.history.existingAccount.bind(f.history); let calls = 0;
  t.after(() => gate.release());
  f.history.existingAccount = async subject => {
    if (subject === 'recipient' && ++calls === 3) { entered.release(); await gate.promise; }
    return lookup(subject);
  };
  const denied = f.service.addReply('recipient', f.accounts.recipient, f.overflow);
  await entered.promise;
  try { await f.blocks.block(f.accounts.recipient, f.accounts.host, 'Host'); } finally { gate.release(); }
  await assert.rejects(denied, missing);
});
async function ownRows(f, subject) {
  const exporter = new PodGroupOwnedExportService({ accountHistory: f.history, registry: f.registry });
  let cursor = null, rows = [];
  for (let page = 0; page < 30; page++) {
    const result = await exporter.exportPage(subject, f.accounts[subject], { limit: 20, cursor });
    rows.push(...result.data.entries); cursor = result.data.nextCursor; if (!cursor) return rows;
  }
  assert.fail('Owned export exceeded its fixture bound');
}
test('B3 zero-Pod account pending opens the exact private thread, replies and quietly declines', async () => {
  const f = await sentFixture(), before = structuredClone(f.store.values); f.store.writes = [];
  const pending = await f.service.pending('recipient', f.accounts.recipient, { limit: 8, cursor: null });
  assert.equal(pending.data.items.length, 1);
  assert.deepEqual(pending.data.items[0], { ...f.thread, role: 'recipient', preview: { source: { name: 'Friday Pod' },
    meetup: { title: meeting.title, startsAt: meeting.startsAt, timeZone: meeting.timeZone, status: 'scheduled' } } });
  const opened = await f.service.open('recipient', f.accounts.recipient, f.thread);
  assert.deepEqual(opened.data, { ...pending.data.items[0], replies: [] });
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
  await assert.rejects(f.service.open('other', f.accounts.other, f.thread), missing);
  const body = { ...f.thread, requestId: 'b3_thread_reply_recipient', text: 'Can play Friday' };
  const posted = await f.service.addReply('recipient', f.accounts.recipient, body);
  assert.deepEqual(await f.fresh().addReply('recipient', f.accounts.recipient, body), posted);
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, { ...body, text: 'Changed retry' }), conflict);
  const source = await f.service.open('host', f.accounts.host, f.thread);
  assert.equal(source.data.privateLabel, 'Table friend'); assert.equal(source.data.replies[0].isMine, false);
  assert.equal((await f.service.open('recipient', f.accounts.recipient, f.thread)).data.replies[0].isMine, true);
  await assert.rejects(f.service.decline('host', f.accounts.host, { ...f.thread, requestId: 'b3_decline_wrong_role' }), missing);
  const decline = { ...f.thread, requestId: 'b3_thread_quiet_decline' };
  const declined = await f.service.decline('recipient', f.accounts.recipient, decline);
  assert.deepEqual(declined.data, { ...f.thread, declined: true });
  assert.deepEqual(await f.fresh().decline('recipient', f.accounts.recipient, decline), declined);
  await assert.rejects(f.service.open('host', f.accounts.host, f.thread), missing);
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, { ...body, requestId: 'b3_after_decline_reply' }), missing);
  assert.deepEqual((await f.service.pending('host', f.accounts.host, { limit: 8, cursor: null })).data.items, []);
});
for (const change of ['block', 'rename', 'disable', 'reference', 'decline'])
test(`B3 pending finalizes cached rows after the actor final mapping wait: ${change}`, { timeout: 5000 }, async t => {
  const f = await sentFixture(), entered = deferred(), gate = deferred(), lookup = f.history.existingAccount.bind(f.history); let calls = 0;
  t.after(() => gate.release());
  f.history.existingAccount = async subject => {
    if (subject === 'recipient' && ++calls === 3) { entered.release(); await gate.promise; }
    return lookup(subject);
  };
  const pending = f.service.pending('recipient', f.accounts.recipient, { limit: 8, cursor: null });
  await entered.promise;
  try {
    if (change === 'block') await f.blocks.block(f.accounts.recipient, f.accounts.host, 'Host');
    else if (change === 'rename') await f.competitions.podMemberAction(f.accounts.host, f.pod.id, { action: 'rename', name: 'Renamed Pod' });
    else if (change === 'decline') await f.service.decline('recipient', f.accounts.recipient, { ...f.thread, requestId: 'b3_final_wait_decline' });
    else if (change === 'disable') {
      const ref = { sourcePodId: f.pod.id, contactId: f.send.action.approvalCode.split('.')[1] };
      const prepared = await f.service.prepareDisable('recipient', f.accounts.recipient, ref);
      await f.service.commitDisable('recipient', f.accounts.recipient, prepared.action);
    } else {
      const root = `pod-group-registry-v1/author_${digest({ challengePolicy: digest(f.accounts.recipient) })}/`;
      let removed = false;
      for (const [path, row] of f.store.values) if (path.startsWith(root) && path.includes('/buckets/'))
        for (const [id, ref] of Object.entries(row.refs ?? {})) if (ref.kind === 'pod-to-player-challenge') {
          delete row.refs[id]; if (Object.keys(row.refs).length === 0) f.store.values.delete(path); removed = true;
        }
      assert.equal(removed, true);
    }
  } finally { gate.release(); }
  assert.deepEqual((await pending).data.items, []);
});
test('B3 pending canonical actor failure denies the page instead of releasing cached data', async () => {
  const f = await sentFixture(), lookup = f.history.existingAccount.bind(f.history); let calls = 0;
  f.history.existingAccount = async subject => subject === 'recipient' && ++calls === 3 ? f.accounts.other : lookup(subject);
  await assert.rejects(f.service.pending('recipient', f.accounts.recipient, { limit: 8, cursor: null }), { code: 'ACCOUNT_TARGET_CHANGED' });
});
for (const operation of ['open', 'reply']) for (const change of ['disable', 'decline', 'reference', 'actor'])
test(`B3 ${operation} final phase denies ${change} observed during the final actor wait`, { timeout: 5000 }, async t => {
  const f = await sentFixture(), entered = deferred(), gate = deferred(), lookup = f.history.existingAccount.bind(f.history);
  let calls = 0, replaceActor = false;
  t.after(() => gate.release());
  f.history.existingAccount = async subject => {
    const final = subject === 'recipient' && ++calls === 3;
    if (final) { entered.release(); await gate.promise; if (replaceActor) return f.accounts.other; }
    return lookup(subject);
  };
  const text = 'Own admitted contribution', input = { ...f.thread, requestId: 'private_final_phase_' + change, text };
  const running = operation === 'open' ? f.service.open('recipient', f.accounts.recipient, f.thread)
    : f.service.addReply('recipient', f.accounts.recipient, input);
  await entered.promise;
  try {
    if (change === 'actor') replaceActor = true;
    else if (change === 'disable') {
      const prepared = await f.service.prepareDisable('recipient', f.accounts.recipient,
        { sourcePodId: f.pod.id, contactId: f.send.action.approvalCode.split('.')[1] });
      await f.service.commitDisable('recipient', f.accounts.recipient, prepared.action);
    } else if (change === 'decline') {
      await f.service.decline('recipient', f.accounts.recipient, { ...f.thread, requestId: 'private_final_phase_decline' });
    } else {
      const root = `pod-group-registry-v1/author_${digest({ challengePolicy: digest(f.accounts.recipient) })}/`;
      let removed = false;
      for (const [path, row] of f.store.values) if (path.startsWith(root) && path.includes('/buckets/'))
        for (const [id, ref] of Object.entries(row.refs ?? {})) if (ref.kind === 'pod-to-player-challenge') {
          delete row.refs[id]; if (!Object.keys(row.refs).length) f.store.values.delete(path); removed = true;
        }
      assert.equal(removed, true);
    }
  } finally { gate.release(); }
  await assert.rejects(running, change === 'actor' ? { status: 409, code: 'ACCOUNT_TARGET_CHANGED' } : missing);
  if (operation === 'reply' && ['disable', 'decline'].includes(change)) {
    const owned = (await ownRows(f, 'recipient')).find(row => row.kind === 'pod-to-player-challenge');
    assert.ok(owned.replies.some(reply => reply.text === text));
  }
});
test('B3 pending physical paging stays bounded and account cursors cannot cross accounts', async () => {
  const f = await sentFixture();
  for (let n = 0; n < 100; n++) await f.registry.registerChallengePolicy({ podId: `pod_noise_${n}`, memberId: `member_noise_${n}`,
    identityId: `identity_noise_${n}`, subjectKey: digest(f.accounts.recipient) });
  let cursor = null, firstCursor, found = [];
  for (let count = 0; count < 30; count++) {
    const pagesBefore = f.store.pages.length;
    const result = await f.service.pending('recipient', f.accounts.recipient, { limit: 8, cursor });
    assert.ok(f.store.pages.length - pagesBefore <= 12);
    assert.ok(result.data.items.length <= 8); found.push(...result.data.items);
    if (result.data.nextCursor && !firstCursor) firstCursor = result.data.nextCursor;
    cursor = result.data.nextCursor; if (!cursor) break;
    assert.ok(count < 29, 'Bounded pages made progress');
  }
  assert.ok(firstCursor); assert.deepEqual(found.map(row => row.id), [f.thread.id]);
  const before = structuredClone(f.store.values); f.store.writes = [];
  await assert.rejects(f.service.pending('other', f.accounts.other, { limit: 8, cursor: firstCursor }));
  assert.deepEqual(f.store.values, before); assert.deepEqual(f.store.writes, []);
});
test('B3 admission prevents outsider body reads and rejects a changed body identity before projection', async () => {
  const f = await sentFixture(), path = `pod-friendly-challenges-v1/${f.thread.sourcePodId}/${f.thread.id}.json`;
  let bodyReads = 0;
  f.store.beforeRead = async value => { if (value === path) bodyReads++; };
  await assert.rejects(f.service.open('other', f.accounts.other, f.thread), missing);
  assert.equal(bodyReads, 0);
  const changed = structuredClone(f.store.values.get(path).admission);
  changed.recipient = { kind: 'account', accountId: f.accounts.other, subjectKey: digest(f.accounts.other), privateLabel: 'Table friend' };
  await f.registry.register(friendlyChallengeRef(changed, 'recipient'));
  let swapped = false;
  f.store.beforeRead = async value => {
    if (value === path && !swapped) { swapped = true; f.store.values.get(path).admission = changed; }
  };
  await assert.rejects(f.service.open('recipient', f.accounts.recipient, f.thread), missing);
  assert.equal(swapped, true);
});
test('B3 private reply CAS rejects a changed complete admission identity', async () => {
  const f = await sentFixture(), path = `pod-friendly-challenges-v1/${f.thread.sourcePodId}/${f.thread.id}.json`, update = f.store.update.bind(f.store);
  let swapped = false;
  f.store.update = async (value, change) => {
    if (value === path && !swapped) { swapped = true; f.store.values.get(path).admission.witness = '0'.repeat(64); }
    return update(value, change);
  };
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, { ...f.thread, requestId: 'b3_swap_admission_reply', text: 'Private reply' }), missing);
  assert.equal(swapped, true); assert.equal(f.store.values.get(path).replies, undefined);
});
test('B3 unrelated concurrent append cannot invalidate an admitted reply acknowledgement', { timeout: 5000 }, async t => {
  const f = await sentFixture(), entered = deferred(), gate = deferred(), path = `pod-friendly-challenges-v1/${f.thread.sourcePodId}/${f.thread.id}.json`;
  t.after(() => gate.release());
  const update = f.store.update.bind(f.store); let held = false;
  f.store.update = async (value, change) => {
    if (value === path && !held) { held = true; entered.release(); await gate.promise; }
    return update(value, change);
  };
  const own = f.service.addReply('recipient', f.accounts.recipient, { ...f.thread, requestId: 'b3_concurrent_recipient', text: 'Recipient reply' });
  await entered.promise;
  try { await f.fresh().addReply('host', f.accounts.host, { ...f.thread, requestId: 'b3_concurrent_source', text: 'Source reply' }); }
  finally { gate.release(); }
  assert.equal((await own).data.reply.text, 'Recipient reply');
  assert.equal((await f.service.open('recipient', f.accounts.recipient, f.thread)).data.replies.length, 2);
});
test('B3 lost reply ACK followed by quiet decline retains the admitted own contribution in export', async () => {
  const f = await sentFixture(), path = `pod-friendly-challenges-v1/${f.thread.sourcePodId}/${f.thread.id}.json`;
  const input = { ...f.thread, requestId: 'b3_reply_lost_ack', text: 'Retained admitted reply' }; let lost = true;
  f.store.afterWrite = async value => { if (value === path && lost) { lost = false; throw new Error('lost reply ACK'); } };
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, input), { status: 503 });
  f.store.afterWrite = null;
  await f.service.decline('recipient', f.accounts.recipient, { ...f.thread, requestId: 'b3_decline_after_lost_ack' });
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, input), missing);
  const rows = await ownRows(f, 'recipient');
  const thread = rows.find(row => row.kind === 'pod-to-player-challenge');
  assert.deepEqual(thread.replies.map(row => row.text), [input.text]);
  assert.equal(thread.declined, true);
});
test('B3 pending storage failure is not disguised as an empty successful page', async () => {
  const f = await sentFixture(), path = `pod-friendly-challenges-v1/${f.thread.sourcePodId}/${f.thread.id}/admission.json`;
  f.store.beforeRead = async value => { if (value === path) throw new Error('private storage failure'); };
  await assert.rejects(f.service.pending('recipient', f.accounts.recipient, { limit: 8, cursor: null }), { status: 503, code: 'GROUP_CONTENT_STORAGE' });
});
test('B3 actual producer account erasure preserves only the other author admitted reply', async () => {
  const f = await sentFixture();
  await f.service.addReply('host', f.accounts.host, { ...f.thread, requestId: 'b3_erased_source_reply', text: 'Source private text' });
  const text = 'Recipient independent reply';
  await f.service.addReply('recipient', f.accounts.recipient, { ...f.thread, requestId: 'b3_survivor_recipient_reply', text });
  let done = false;
  for (let step = 0; step < 100 && !done; step++) done = (await f.registry.eraseAuthor(f.accounts.host, { limit: 2 })).erased;
  assert.equal(done, true);
  const rows = await ownRows(f, 'recipient'), row = rows.find(value => value.kind === 'pod-to-player-challenge');
  assert.equal(row.state, 'participant-erased'); assert.deepEqual(row.replies.map(value => value.text), [text]);
  assert.ok(!JSON.stringify(row).includes('Source private text')); assert.ok(!JSON.stringify(row).includes('Table friend'));
  await assert.rejects(f.service.open('recipient', f.accounts.recipient, f.thread), missing);
});
async function anotherThread(f) {
  const pod = await f.competitions.createPod(f.accounts.host, { name: 'Second Pod', displayName: 'Host' });
  const plan = (await f.groups.create('host', f.accounts.host, { podId: pod.id, kind: 'meetup', createRequestId: 'b3_second_plan_fixture', content: meeting })).data.entry;
  const context = { sourcePodId: pod.id, planId: plan.id, planRevision: 1 };
  const request = await f.service.prepareRequest('host', f.accounts.host, context);
  const requestCode = (await f.service.commitRequest('host', f.accounts.host, request.action)).data.requestCode;
  const approval = await f.approve(requestCode);
  const send = await f.service.prepareSend('host', f.accounts.host, { ...context, approvalCode: approval.receipt.data.approvalCode, requestId: 'b3_second_send_fixture' });
  return (await f.service.commitSend('host', f.accounts.host, send.action)).data;
}
test('B3 pending omits one deleted canonical source while keeping another eligible row', async () => {
  const f = await sentFixture(), second = await anotherThread(f);
  f.store.values.set(scopePath('pod', second.sourcePodId), { schemaVersion: 1, kind: 'pod', id: second.sourcePodId, deleted: true, deletedAt: 1000 });
  f.store.writes = []; const before = structuredClone(f.store.values);
  const page = await f.service.pending('recipient', f.accounts.recipient, { limit: 8, cursor: null });
  assert.deepEqual(page.data.items.map(row => row.id), [f.thread.id]);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
test('B3 observed actor root retirement during a later final row denies the entire pending page', async () => {
  const f = await sentFixture(); await anotherThread(f);
  const lookup = f.history.existingAccount.bind(f.history), inspect = f.registry.inspectFriendlyChallenge.bind(f.registry);
  let mappings = 0, finalPhase = false, firstId, retired = false;
  f.history.existingAccount = async subject => {
    const result = await lookup(subject);
    if (subject === 'recipient' && ++mappings === 4) finalPhase = true;
    return result;
  };
  f.registry.inspectFriendlyChallenge = async (podId, id) => {
    if (finalPhase) {
      if (firstId === undefined) firstId = id;
      else if (id !== firstId && !retired) { retired = true; await f.registry.closeAuthor(f.accounts.recipient); }
    }
    return inspect(podId, id);
  };
  await assert.rejects(f.service.pending('recipient', f.accounts.recipient, { limit: 8, cursor: null }), missing);
  assert.equal(retired, true);
});
test('B3 paused admission request replay returns only the existing code without writes or rotation', async () => {
  const f = await fixture(), prepared = await f.service.prepareRequest('host', f.accounts.host, f.context);
  f.store.writes = [];
  await assert.rejects(f.service.commitRequest('host', f.accounts.host, prepared.action, { allowNew: false }), missing);
  assert.deepEqual(f.store.writes, []);
  const receipt = await f.service.commitRequest('host', f.accounts.host, prepared.action);
  const noop = await f.service.prepareRequest('host', f.accounts.host, f.context), before = structuredClone(f.store.values); f.store.writes = [];
  assert.deepEqual(await f.fresh().commitRequest('host', f.accounts.host, prepared.action, { allowNew: false }), receipt);
  assert.deepEqual(await f.service.commitRequest('host', f.accounts.host, noop.action, { allowNew: false }), receipt);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
test('B3 paused admission approval replay requires an exactly completed frozen generation', async () => {
  const f = await fixture(), requestCode = await f.request();
  const prepared = await f.service.prepareApproval('recipient', f.accounts.recipient, { requestCode, privateLabel: 'Table friend', enabled: true });
  f.store.writes = [];
  await assert.rejects(f.service.commitApproval('recipient', f.accounts.recipient, prepared.action, { allowNew: false }), missing);
  assert.deepEqual(f.store.writes, []);
  const receipt = await f.service.commitApproval('recipient', f.accounts.recipient, prepared.action);
  const newer = await f.service.prepareApproval('recipient', f.accounts.recipient, { requestCode, privateLabel: 'Another label', enabled: true });
  const before = structuredClone(f.store.values); f.store.writes = [];
  assert.deepEqual(await f.fresh().commitApproval('recipient', f.accounts.recipient, prepared.action, { allowNew: false }), receipt);
  await assert.rejects(f.service.commitApproval('recipient', f.accounts.recipient, newer.action, { allowNew: false }), missing);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
test('B3 paused Send replay never enrolls or publishes absent/reserved points', async () => {
  const f = await fixture(), requestCode = await f.request(), { receipt } = await f.approve(requestCode);
  const prepared = await f.service.prepareSend('host', f.accounts.host, { ...f.context, approvalCode: receipt.data.approvalCode, requestId: 'b3_read_send_fixture' });
  f.store.writes = [];
  await assert.rejects(f.service.commitSend('host', f.accounts.host, prepared.action, { allowNew: false }), missing);
  assert.deepEqual(f.store.writes, []);
  await assert.rejects(f.registry.createApprovedPodToPlayerChallenge(prepared.action.identity, async () => undefined), { status: 503 });
  const reserved = structuredClone(f.store.values); f.store.writes = [];
  await assert.rejects(f.service.commitSend('host', f.accounts.host, prepared.action, { allowNew: false }), missing);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, reserved);
  const sent = await f.service.commitSend('host', f.accounts.host, prepared.action), before = structuredClone(f.store.values); f.store.writes = [];
  assert.deepEqual(await f.fresh().commitSend('host', f.accounts.host, prepared.action, { allowNew: false }), sent);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
test('B3 paused reply replay cannot append or replace a different body', async () => {
  const f = await sentFixture(), input = { ...f.thread, requestId: 'b3_read_reply_fixture', text: 'Already admitted reply' };
  f.store.writes = [];
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, input, { allowNew: false }), missing);
  assert.deepEqual(f.store.writes, []);
  const posted = await f.service.addReply('recipient', f.accounts.recipient, input), before = structuredClone(f.store.values); f.store.writes = [];
  assert.deepEqual(await f.fresh().addReply('recipient', f.accounts.recipient, input, { allowNew: false }), posted);
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, { ...input, text: 'Changed replay' }, { allowNew: false }), conflict);
  await assert.rejects(f.service.addReply('recipient', f.accounts.recipient, { ...input, requestId: 'b3_read_new_reply_denied' }, { allowNew: false }), missing);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
test('B3 trusted admission option is captured before the first actor wait', { timeout: 5000 }, async t => {
  const f = await fixture(), prepared = await f.service.prepareRequest('host', f.accounts.host, f.context);
  const entered = deferred(), gate = deferred(), lookup = f.history.existingAccount.bind(f.history); let first = true;
  t.after(() => gate.release());
  f.history.existingAccount = async subject => {
    if (first) { first = false; entered.release(); await gate.promise; }
    return lookup(subject);
  };
  const options = { allowNew: false }; f.store.writes = [];
  const running = f.service.commitRequest('host', f.accounts.host, prepared.action, options), rejected = assert.rejects(running, missing);
  await entered.promise; options.allowNew = true; gate.release();
  await rejected; assert.deepEqual(f.store.writes, []);
});
for (const field of ['schemaVersion', 'version', 'createdAt']) test(`B3 paused Send replay rejects corrupt completed ${field}`, async () => {
  const f = await sentFixture(), path = `pod-friendly-challenges-v1/${f.thread.sourcePodId}/${f.thread.id}.json`;
  if (field === 'schemaVersion') delete f.store.values.get(path)[field]; else f.store.values.get(path)[field] = 'invalid';
  const before = structuredClone(f.store.values); f.store.writes = [];
  await assert.rejects(f.service.commitSend('host', f.accounts.host, f.send.action, { allowNew: false }), { status: 503, code: 'GROUP_CONTENT_STORAGE' });
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
function privateHttp(f, path, subject, input = {}, { mode = 'on', fresh = false } = {}) {
  const url = new URL('/api/community/private-challenges' + path, 'http://localhost');
  let service = f.service;
  if (fresh) {
    const accountHistory = new AccountHistory({ store: f.store, createId: () => assert.fail('Private HTTP created an account') });
    service = new PodToPlayerChallenges({ accountHistory, competitions: new Competitions({ store: f.store }),
      registry: new PodGroupRegistry({ store: f.store, now: () => 1000 }), invitationBlocks: new MeetupInvitationBlocks(f.store) });
  }
  return podToPlayerRoute({ req: { method: path === '/capability' ? 'GET' : 'POST', url: url.pathname, headers: { 'content-type': 'application/json' } }, url,
    mode, service, envelope: new PodToPlayerActionEnvelope({ enabled: true, key: Buffer.alloc(32, 23), keyId: 'core_http_fixture' }),
    verifySubject: async () => subject, admit: async () => true, readBody: async () => ({ targetAccountId: f.accounts[subject], ...input }) });
}
const httpData = result => { assert.equal(result.status, 200, JSON.stringify(result)); return result.data.data; };
async function httpThreadFixture() {
  const f = await fixture(), directory = structuredClone(f.store.values.get('competitions/directory.json'));
  const preparedRequest = httpData(await privateHttp(f, '/request/prepare', 'host', f.context));
  const requestBody = { preparedAction: preparedRequest.preparedAction };
  const request = httpData(await privateHttp(f, '/request/commit', 'host', requestBody));
  const reviewed = httpData(await privateHttp(f, '/request/review', 'recipient', { requestCode: request.requestCode }));
  assert.deepEqual(reviewed.preview, request.preview);
  const preparedApproval = httpData(await privateHttp(f, '/approval/prepare', 'recipient', { requestCode: request.requestCode, privateLabel: 'Friday friends', enabled: true }));
  assert.deepEqual(Object.keys(preparedApproval).sort(), ['ownReference', 'preparedAction', 'preview']);
  const approvalBody = { preparedAction: preparedApproval.preparedAction };
  const approval = httpData(await privateHttp(f, '/approval/commit', 'recipient', approvalBody));
  assert.deepEqual(approval.ownReference, preparedApproval.ownReference);
  const sourceReview = httpData(await privateHttp(f, '/approval/review', 'host', { ...f.context, approvalCode: approval.approvalCode }));
  assert.equal(sourceReview.privateLabel, 'Friday friends');
  const preparedSend = httpData(await privateHttp(f, '/send/prepare', 'host', { ...f.context, approvalCode: approval.approvalCode, requestId: 'b3_http_send_fixture' }));
  const sendBody = { preparedAction: preparedSend.preparedAction };
  const thread = httpData(await privateHttp(f, '/send/commit', 'host', sendBody));
  assert.deepEqual(f.store.values.get('competitions/directory.json'), directory);
  for (const data of [preparedRequest, preparedApproval, preparedSend, request, approval, sourceReview, thread])
    for (const forbidden of [f.accounts.host, f.accounts.recipient, 'identity_b2_', 'member_b2_', 'hostIncarnation', 'subjectKey', 'expectedVersion', 'fingerprint'])
      assert.equal(JSON.stringify(data).includes(forbidden), false);
  return { ...f, thread, requestBody, request, approvalBody, approval, sendBody, preparedApproval };
}
test('B3 real-core HTTP flow works for an account with no Pod and releases only safe thread data', async () => {
  const f = await httpThreadFixture(), before = structuredClone(f.store.values); f.store.writes = [];
  assert.deepEqual((await privateHttp(f, '/capability', 'recipient')).data, { enabled: true, newInvitesEnabled: true });
  const page = httpData(await privateHttp(f, '/pending', 'recipient', { limit: 8, cursor: null }));
  assert.equal(page.items.length, 1);
  const open = httpData(await privateHttp(f, '/thread/open', 'recipient', f.thread));
  assert.equal(open.role, 'recipient'); assert.deepEqual(open.replies, []); assert.equal(Object.hasOwn(open, 'privateLabel'), false);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
  const replyBody = { ...f.thread, requestId: 'b3_http_recipient_reply', text: 'Can play Friday' };
  const reply = httpData(await privateHttp(f, '/thread/reply', 'recipient', replyBody));
  assert.equal(reply.reply.isMine, true);
  const source = httpData(await privateHttp(f, '/thread/open', 'host', f.thread));
  assert.equal(source.privateLabel, 'Friday friends'); assert.equal(source.replies[0].isMine, false);
  const declined = httpData(await privateHttp(f, '/thread/decline', 'recipient', { ...f.thread, requestId: 'b3_http_quiet_decline' }));
  assert.equal(declined.declined, true);
  assert.equal((await privateHttp(f, '/thread/open', 'host', f.thread)).status, 404);
});
test('B3 real-core HTTP read recovery repeats completed actions through fresh same-key components with zero writes', async () => {
  const f = await httpThreadFixture(), replyBody = { ...f.thread, requestId: 'b3_http_read_reply', text: 'Saved before pause' };
  const reply = httpData(await privateHttp(f, '/thread/reply', 'recipient', replyBody));
  const before = structuredClone(f.store.values); f.store.writes = [];
  for (const [path, subject, body, expected] of [
    ['/request/commit', 'host', f.requestBody, f.request], ['/approval/commit', 'recipient', f.approvalBody, f.approval],
    ['/send/commit', 'host', f.sendBody, f.thread], ['/thread/reply', 'recipient', replyBody, reply],
  ]) assert.deepEqual(httpData(await privateHttp(f, path, subject, body, { mode: 'read', fresh: true })), expected);
  assert.equal(httpData(await privateHttp(f, '/pending', 'recipient', { limit: 8, cursor: null }, { mode: 'read', fresh: true })).items.length, 1);
  assert.equal((await privateHttp(f, '/thread/reply', 'recipient', { ...replyBody, requestId: 'b3_http_unadmitted_read' }, { mode: 'read', fresh: true })).status, 404);
  assert.deepEqual(f.store.writes, []); assert.deepEqual(f.store.values, before);
});
test('B3 real-core HTTP approval recovery handle permits a reduction after source cancellation', async () => {
  const f = await httpThreadFixture();
  await f.groups.reviseOwnById('host', f.accounts.host, { podId: f.pod.id, id: f.plan.id, requestId: 'b3_http_cancel_fixture', expectedRevision: 1,
    content: { ...meeting, status: 'cancelled' } });
  const before = structuredClone(f.store.values); f.store.writes = [];
  const prepared = httpData(await privateHttp(f, '/disable/prepare', 'recipient', f.preparedApproval.ownReference, { mode: 'read', fresh: true }));
  assert.deepEqual(Object.keys(prepared), ['preparedAction']); assert.deepEqual(f.store.values, before); assert.deepEqual(f.store.writes, []);
  const disabled = httpData(await privateHttp(f, '/disable/commit', 'recipient', prepared, { mode: 'read', fresh: true }));
  assert.deepEqual(disabled, { disabled: true }); assert.equal(f.store.writes.length, 1);
});
test('B3 real-core HTTP malformed stored source binding remains storage503, while a changed actor remains canonical409', async () => {
  const f = await fixture();
  const body = { ...f.context, targetAccountId: f.accounts.host };
  const changed = await privateHttp(f, '/request/preflight', 'recipient', body);
  assert.equal(changed.status, 409); assert.equal(changed.data.error.code, 'ACCOUNT_TARGET_CHANGED');
  const raw = f.store.values.get(scopePath('pod', f.pod.id)), member = Object.values(raw.members)[0], directory = f.store.values.get('competitions/directory.json');
  const previous = member.identityId; member.identityId = 'malformed';
  directory.accounts[digest(f.accounts.host)] = member.identityId;
  directory.identities[member.identityId] = directory.identities[previous]; delete directory.identities[previous];
  f.store.writes = [];
  const result = await privateHttp(f, '/request/preflight', 'host', f.context);
  assert.equal(result.status, 503); assert.equal(result.data.error.code, 'GROUP_CONTENT_STORAGE'); assert.deepEqual(f.store.writes, []);
});
