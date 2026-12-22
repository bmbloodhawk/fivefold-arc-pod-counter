import { watchPendingRead } from '../src/pending-read.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodScopedChallengeAccess } from '../src/pod-scoped-challenge-access.js';
import { PodFriendlyChallenges } from '../src/pod-friendly-challenge-service.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { PodGroupOwnedExportService } from '../src/pod-group-owned-export-service.js';
import { CommunityInboxStore } from '../src/community-inbox-store.js';
import { CommunityInboxService } from '../src/community-inbox-service.js';
import { CommunityInvitationDelivery } from '../src/community-invitation-delivery.js';
import { CommunityInboxOwnedExportService } from '../src/community-inbox-owned-export-service.js';
import { communityInboxRoute } from '../src/community-inbox-http.js';
import { communityInboxExportRoute } from '../src/community-inbox-export-http.js';
import { createExternalAttendance } from '../src/external-attendance.js';

class Store extends MemoryAccountHistoryStore {
  async read(path) {
    if (this.values.has(path)) return structuredClone(await super.read(path));
    // Match Firebase's nested metadata reads without synthesizing authority.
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
  async update(path, change) { const value = structuredClone(this.values.get(path) ?? null); change(structuredClone(value)); const next = change(value); this.values.set(path, structuredClone(next)); return structuredClone(next); }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    const prefix = path.slice(0, -5) + '/';
    const source = path.endsWith('/refs.json') ? Object.entries(this.values.get(path.slice(0, -10) + '.json')?.refs || {})
      : [...this.values].filter(([key, value]) => key.startsWith(prefix) && value !== null).map(([key, value]) => [key.slice(prefix.length, -5), value]);
    const rows = source.sort(([a], [b]) => (direction === 'asc' ? 1 : -1) * (a < b ? -1 : a > b ? 1 : 0)).filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })), nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const meeting = { title: 'Friday plan', startsAt: 1900000000000, timeZone: 'America/Los_Angeles', place: { kind: 'public-venue', label: 'Shop' }, status: 'scheduled' };
const denied = error => error?.status === 403 && error.code === 'COMPETITION_ACCESS';
async function fixture({ store = new Store(), identityStore = null, invitations = false, podOwnershipEnabled = false } = {}) {
  let ids = 0;
  const history = new AccountHistory({ store, createId: () => `challenge_account${++ids}` }), accounts = {};
  for (const subject of ['alice', 'bob', 'carol', 'outsider']) accounts[subject] = await history.ensureAccount(subject);
  const competitions = new Competitions({ store, identityStore, podOwnershipEnabled, now: () => 1000, createId: () => `challenge_group${++ids}` });
  const pod = await competitions.createPod(accounts.alice, { name: 'Challenge Pod', displayName: 'Alice' }), invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  for (const subject of ['bob', 'carol']) await competitions.joinPod(accounts[subject], invite.token, { displayName: subject });
  const registry = new PodGroupRegistry({ store, now: () => 1000 });
  const inbox = invitations ? new CommunityInboxStore({ store, now: () => 1000 }) : undefined;
  const invitationBlocks = new MeetupInvitationBlocks(history.store);
  const invitationDelivery = invitations ? new CommunityInvitationDelivery({ registry, inbox, invitationBlocks, accountHistory: history, competitions, now: () => 1000 }) : undefined;
  const service = new PodGroupService({ accountHistory: history, competitions, registry, invitationDelivery, invitationBlocks });
  const updates = invitations ? new CommunityInboxService({ accountHistory: history, inbox, groups: service, competitions, invitationDelivery }) : undefined;
  const plan = (await service.create('alice', accounts.alice, { podId: pod.id, kind: 'meetup', createRequestId: 'challenge_plan_01', content: meeting })).data.entry;
  const identity = {}; for (const subject of ['alice', 'bob', 'carol']) identity[subject] = await competitions.identity(accounts[subject]);
  const member = async subject => Object.values((await competitions.readScope('pod', pod.id)).members).find(row => row.identityId === identity[subject]);
  const state = (subject, extra = {}) => service.challengeState(subject, accounts[subject], { podId: pod.id, planId: plan.id, planRevision: 1, ...extra });
  const change = (subject, operation, expectedVersion, extra = {}) => service.changeChallenge(subject, accounts[subject], { podId: pod.id, planId: plan.id, planRevision: 1, operation, expectedVersion, requestId: `challenge_${operation}_${expectedVersion}`, ...extra });
  return { store, history, accounts, competitions, pod, invite, registry, service, plan, member, identity, state, change, inbox, updates, invitationBlocks, invitationDelivery };
}

test('challenge consent does not grant access to a plan before admission for either participant', async () => {
  const f = await fixture({ podOwnershipEnabled: true });
  const { competitions, registry, history, accounts, invitationBlocks, plan, service } = f;
  const podId = f.pod.id;
  const access = new PodScopedChallengeAccess({ competitions, registry, accountHistory: history });
  const challenges = new PodFriendlyChallenges({ access, registry, invitationBlocks });
  await competitions.podMemberAction(accounts.alice, podId, { action: 'history', historyPolicy: 'since-joining' });
  const admitted = await competitions.joinPod(accounts.outsider, f.invite.token, { displayName: 'New member' });
  const allow = async (recipient, memberId) => {
    const input = { podId, memberId };
    const { data } = await access.contact(recipient, accounts[recipient], input);
    await access.contact(recipient, accounts[recipient], { ...input, enabled: true, expectedRevision: data.revision });
  };
  await allow('outsider', f.pod.me);
  const send = (memberId, planId, requestId) => challenges.create('alice', accounts.alice, { podId, planId, planRevision: 1, memberId, requestId });
  const unavailable = { code: 'GROUP_CONTENT_UNAVAILABLE' };
  await assert.rejects(send(admitted.me, plan.id, 'challenge_before_join'), unavailable);
  const recent = (await service.create('alice', accounts.alice, { podId, kind: 'meetup', createRequestId: 'challenge_plan_after', content: meeting })).data.entry;
  const { data } = await send(admitted.me, recent.id, 'challenge_after_join');
  const open = () => challenges.open('outsider', accounts.outsider, { podId, id: data.id });
  assert.equal((await open()).data.plan.content.title, meeting.title);
  await competitions.podMemberAction(accounts.alice, podId, { action: 'admin', targetId: admitted.me, enabled: true });
  await competitions.podMemberAction(accounts.alice, podId, { action: 'leave' });
  const newInvite = await competitions.invite(accounts.outsider, 'pod', podId);
  await competitions.joinPod(accounts.alice, newInvite.token, { displayName: 'Alice' });
  await assert.rejects(open(), unavailable);
  await allow('bob', f.pod.me);
  await assert.rejects(send((await f.member('bob')).id, recent.id, 'challenge_sender_rejoined'), unavailable);
});

function attendance(f) {
  const base = { podId: f.pod.id, planId: f.plan.id };
  let requests = 0;
  return {
    state: async subject => (await f.service.attendanceState(subject, f.accounts[subject], base)).data,
    change: async (subject, operation, termsRevision, expectedVersion, extra = {}) =>
      (await f.service.changeAttendance(subject, f.accounts[subject], { ...base, operation, termsRevision,
        expectedVersion, requestId: 'attendance_case_' + ++requests, ...extra })).data,
    edit: async (revision, change) => (await f.service.reviseOwnById('alice', f.accounts.alice, { podId: f.pod.id,
      id: f.plan.id, requestId: 'attendance_edit_' + revision, expectedRevision: revision, content: { ...meeting, ...change } })).data.entry,
  };
}

test('meetup attendance holds changed seats, refreshes stale requests and keeps restricted logistics out of public views', async () => {
  const f = await fixture(), a = attendance(f);
  const bob = (await f.member('bob')).id, carol = (await f.member('carol')).id;
  assert.equal((await a.state('bob')).status, 'unconfigured');
  await assert.rejects(a.change('bob', 'configure', 0, 0, { capacity: 2, logistics: '' }), denied);
  const settings = { capacity: 1, logistics: 'Private address example', requestId: 'attendance_exact_save' };
  const configured = await a.change('alice', 'configure', 0, 0, settings);
  assert.deepEqual(await a.change('alice', 'configure', 0, 0, settings), configured);
  assert.equal((await a.state('bob')).logistics, null);
  assert.equal((await a.change('bob', 'request', 1, 0)).occupied, 0);
  await a.change('carol', 'request', 1, 0);
  await a.edit(1, { title: 'A different title' });
  const approved = await a.change('alice', 'confirm', 1, 1, { memberId: bob });
  assert.equal(approved.occupied, 1);
  await assert.rejects(a.change('alice', 'confirm', 1, 1, { memberId: carol }), { code: 'GROUP_CONTENT_ATTENDANCE_FULL' });
  assert.equal((await a.state('bob')).logistics, settings.logistics);
  assert.equal((await a.state('carol')).logistics, null);
  const history = await f.service.openDiscussions('carol', { podId: f.pod.id });
  assert.ok(!JSON.stringify(history).includes(settings.logistics));
  const notice = await f.service.liveEntry('carol', f.accounts.carol, { podId: f.pod.id, surface: 'discussions', kind: 'meetup', id: f.plan.id });
  assert.ok(!JSON.stringify(notice).includes(settings.logistics));
  await a.edit(2, { title: 'A different title', startsAt: meeting.startsAt + 1000 });
  const held = await a.state('bob');
  assert.equal(held.mySeat.state, 'held');
  assert.equal(held.occupied, 1);
  assert.equal(held.logistics, null);
  assert.equal((await a.state('carol')).mySeat.state, 'stale');
  await assert.rejects(a.change('alice', 'confirm', 2, 1, { memberId: carol }), { code: 'GROUP_CONTENT_CONFLICT' });
  const fresh = await a.change('carol', 'request', 2, 1);
  assert.equal(fresh.mySeat.state, 'requested');
  const reconfirmed = await a.change('bob', 'reconfirm', 2, held.mySeat.version);
  assert.equal(reconfirmed.logistics, settings.logistics);
  const withdrawn = await a.change('bob', 'withdraw', 2, reconfirmed.mySeat.version);
  assert.equal(withdrawn.logistics, null);
  assert.equal(withdrawn.occupied, 0);
  assert.equal((await a.change('alice', 'confirm', 2, fresh.mySeat.version, { memberId: carol })).occupied, 1);
});

test('attendance reconciles departures and owner export, and a returning host cannot reopen an old plan', async () => {
  const f = await fixture(), a = attendance(f);
  const bob = (await f.member('bob')).id, carol = (await f.member('carol')).id;
  await a.change('alice', 'configure', 0, 0, { capacity: 2, logistics: 'https://example.test/private-access' });
  await a.change('bob', 'request', 1, 0);
  await a.change('carol', 'request', 1, 0);
  await a.change('alice', 'confirm', 1, 1, { memberId: bob });
  await a.change('alice', 'confirm', 1, 1, { memberId: carol });
  await assert.rejects(a.change('alice', 'configure', 1, 1, { capacity: 1, logistics: '' }), { code: 'GROUP_CONTENT_ATTENDANCE_FULL' });
  const exporter = new PodGroupOwnedExportService({ accountHistory: f.history, registry: f.registry });
  async function exportOwned(subject) {
    const page = await exporter.exportPage(subject, f.accounts[subject]);
    return page.data.entries;
  }
  assert.equal((await exportOwned('alice')).find(entry => entry.kind === 'meetup').attendance.capacity, 2);
  const exported = (await exportOwned('bob')).find(entry => entry.kind === 'plan-participation');
  assert.equal(exported.attendance.state, 'confirmed');
  assert.ok(!JSON.stringify(exported).includes('private-access'));
  await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' });
  await assert.rejects(a.state('bob'), denied);
  assert.equal((await a.state('alice')).occupied, 1);
  await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'Bob' });
  assert.equal((await a.state('bob')).mySeat.state, 'none');
  assert.equal((await a.state('bob')).logistics, null);
  let erased = false;
  for (let page = 0; !erased && page < 260; page++) erased = (await f.registry.eraseAuthor(f.accounts.carol)).erased;
  assert.equal(erased, true);
  assert.equal((await a.state('alice')).occupied, 0);
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: bob, enabled: true });
  const returnInvite = await f.competitions.invite(f.accounts.bob, 'pod', f.pod.id);
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'leave' });
  await f.competitions.joinPod(f.accounts.alice, returnInvite.token, { displayName: 'Alice' });
  assert.equal((await a.state('bob')).status, 'closed');
  assert.equal((await a.state('alice')).logistics, null);
  await assert.rejects(a.change('alice', 'configure', 1, 1, { capacity: 2, logistics: '' }), { code: 'GROUP_CONTENT_ATTENDANCE_ACCESS' });
});

test('invited attendance shares member capacity and deduplicates a later member, preserving owned recovery', async () => {
  const f = await fixture(), a = attendance(f), inviteId = 'meetup_invite_' + 'a'.repeat(64), guest = f.accounts.outsider;
  const external = createExternalAttendance({ appEnv: 'test', enabled: true, accountHistory: f.history, competitions: f.competitions,
    registry: f.registry, manifest: { accounts: [{ providerSubject: 'outsider', accountId: guest }] } });
  const groups = new PodGroupService({ accountHistory: f.history, competitions: f.competitions, registry: f.registry, externalAttendanceEnabled: true });
  const invitation = { accountId: guest, hostAccountId: f.accounts.alice, podId: f.pod.id, planId: f.plan.id, active: true };
  const invitePath = 'external-attendance-invites-v1/' + inviteId + '.json', logistics = 'Fictional room code';
  await f.store.write(invitePath, invitation);
  await a.change('alice', 'configure', 0, 0, { capacity: 1, logistics });
  const request = { inviteId, operation: 'request', termsRevision: 1, expectedVersion: 0, requestId: 'external_seat_request' };
  const own = async (input = { inviteId }, mutation = false) => (await external.handle('outsider', guest, input, mutation)).data;
  assert.equal((await own()).logistics, null);
  assert.deepEqual((await own(request, true)).seat, { state: 'requested', version: 1 });
  assert.deepEqual((await own(request, true)).seat, { state: 'requested', version: 1 });
  await f.competitions.joinPod(guest, f.invite.token, { displayName: 'Guest became a member' });
  assert.deepEqual((await a.state('outsider')).mySeat, { state: 'requested', version: 1 });
  await assert.rejects(a.change('outsider', 'request', 1, 0), { code: 'GROUP_CONTENT_CONFLICT' });
  await a.change('bob', 'request', 1, 0);
  const host = { podId: f.pod.id, planId: f.plan.id, externalAttendance: true };
  const review = (await groups.attendanceState('alice', f.accounts.alice, host)).data;
  const externalRow = review.requests.find(row => row.externalId);
  assert.equal(review.requests.length, 2);
  assert.deepEqual(Object.keys(externalRow).sort(), ['externalId', 'version']);
  const approve = { ...host, operation: 'confirm', termsRevision: 1, expectedVersion: externalRow.version,
    requestId: 'approve_external_seat', externalId: externalRow.externalId };
  const read = f.store.read.bind(f.store);
  let grantReads = 0;
  f.store.read = async path => {
    if (path === invitePath) grantReads++;
    return read(path);
  };
  await assert.rejects(groups.changeAttendance('alice', f.accounts.alice, { ...approve, expectedVersion: externalRow.version + 1 }),
    { status: 409 });
  assert.equal(grantReads, 0, 'A different seat revision must not receive this slot’s invitation proof.');
  await f.store.write(invitePath, { ...invitation, active: false });
  await assert.rejects(groups.changeAttendance('alice', f.accounts.alice, approve), error => [403, 409].includes(error.status));
  await assert.rejects(own(), { code: 'EXTERNAL_ATTENDANCE_UNAVAILABLE' });
  assert.equal((await a.state('alice')).occupied, 0);
  await f.store.write(invitePath, { ...invitation, planId: 'plan_' + 'b'.repeat(64) });
  await assert.rejects(groups.changeAttendance('alice', f.accounts.alice, approve), error => [403, 409].includes(error.status));
  await f.store.write(invitePath, invitation);
  const approved = (await groups.changeAttendance('alice', f.accounts.alice, approve)).data;
  assert.equal(approved.occupied, 1);
  // Joining the Pod does not convert an external invitation into a member seat.
  assert.equal(await tableEligibility(f, 'outsider'), null);
  assert.equal((await tableEligibility(f, 'alice')).seats.length, 1);
  await assert.rejects(a.change('alice', 'confirm', 1, 1, { memberId: (await f.member('bob')).id }), { code: 'GROUP_CONTENT_ATTENDANCE_FULL' });
  await f.store.write(invitePath, { ...invitation, active: false });
  assert.deepEqual((await groups.changeAttendance('alice', f.accounts.alice, approve)).data, approved);
  await assert.rejects(groups.changeAttendance('alice', f.accounts.alice, { ...approve, expectedVersion: externalRow.version + 1 }), { status: 409 });
  assert.equal((await own()).logistics, logistics);
  await a.edit(1, { startsAt: meeting.startsAt + 1000 });
  const held = await own();
  assert.equal(held.seat.state, 'held');
  assert.equal(held.logistics, null);
  assert.equal((await own({ inviteId, operation: 'reconfirm', expectedVersion: held.seat.version, termsRevision: held.termsRevision,
    requestId: 'reconfirm_external_seat' }, true)).logistics, logistics);
  const exporter = new PodGroupOwnedExportService({ accountHistory: f.history, registry: f.registry });
  const owned = (await exporter.exportPage('outsider', guest)).data.entries;
  assert.deepEqual(owned, [{ kind: 'plan-participation', podId: f.pod.id, planId: f.plan.id, externalId: externalRow.externalId,
    attendance: { state: 'confirmed', version: 4, termsRevision: 2 } }]);
  const withdraw = { inviteId, operation: 'withdraw', expectedVersion: 4, termsRevision: 2, requestId: 'withdraw_external_seat' };
  const withdrawn = await own(withdraw, true);
  assert.deepEqual(withdrawn.seat, { state: 'withdrawn', version: 5 });
  assert.deepEqual(await own(withdraw, true), withdrawn);
  await assert.rejects(own({ ...withdraw, requestId: 'new_external_withdrawal', expectedVersion: 5 }, true), { code: 'GROUP_CONTENT_CONFLICT' });
  let erased = false;
  for (let step = 0; step < 32 && !erased; step++) erased = (await f.registry.eraseAuthor(guest)).erased;
  assert.equal(erased, true);
  assert.equal((await a.state('alice')).occupied, 0);
});

test('withdrawal reflects an invitation closed during the final attendance check', async () => {
  const f = await fixture(), a = attendance(f), guest = f.accounts.outsider;
  const inviteId = 'meetup_invite_' + 'c'.repeat(64), path = 'external-attendance-invites-v1/' + inviteId + '.json';
  const invitation = { accountId: guest, hostAccountId: f.accounts.alice, podId: f.pod.id, planId: f.plan.id, active: true };
  const external = createExternalAttendance({ appEnv: 'test', enabled: true, accountHistory: f.history, competitions: f.competitions,
    registry: f.registry, manifest: { accounts: [{ providerSubject: 'outsider', accountId: guest }] } });
  const change = async (operation, expectedVersion) => (await external.handle('outsider', guest, {
    inviteId, operation, expectedVersion, termsRevision: 1, requestId: 'late_invitation_' + operation }, true)).data;
  await f.store.write(path, invitation);
  await a.change('alice', 'configure', 0, 0, { capacity: 1, logistics: 'Private room' });
  const groups = new PodGroupService({ accountHistory: f.history, competitions: f.competitions, registry: f.registry, externalAttendanceEnabled: true });
  const host = { podId: f.pod.id, planId: f.plan.id, externalAttendance: true };
  await change('request', 0);
  const [row] = (await groups.attendanceState('alice', f.accounts.alice, host)).data.requests;
  await groups.changeAttendance('alice', f.accounts.alice, { ...host, operation: 'confirm', termsRevision: 1,
    expectedVersion: row.version, externalId: row.externalId, requestId: 'late_invitation_confirm' });
  const confirm = f.registry.confirmPlanAttendance.bind(f.registry);
  f.registry.confirmPlanAttendance = async (...args) => {
    await f.store.write(path, { ...invitation, active: false });
    return confirm(...args);
  };
  const withdrawn = await change('withdraw', 2);
  assert.deepEqual(withdrawn, { status: 'withdraw-only', meetup: null, logistics: null, termsRevision: 1,
    seat: { state: 'withdrawn', version: 3 } });
  assert.deepEqual(await change('withdraw', 2), withdrawn);
});

test('a new meetup remembers its first host enrollment before seat settings exist', async () => {
  const f = await fixture(), a = attendance(f), bob = (await f.member('bob')).id;
  assert.equal((await a.state('bob')).status, 'unconfigured');
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: bob, enabled: true });
  const invite = await f.competitions.invite(f.accounts.bob, 'pod', f.pod.id);
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'leave' });
  await f.competitions.joinPod(f.accounts.alice, invite.token, { displayName: 'Alice' });
  assert.equal((await a.state('bob')).status, 'closed');
  await assert.rejects(a.change('alice', 'configure', 0, 0, { capacity: 4, logistics: '' }), { code: 'GROUP_CONTENT_ATTENDANCE_ACCESS' });
  assert.equal((await f.service.openDiscussions('bob', { podId: f.pod.id })).data.entries[0].id, f.plan.id);
});

for (const variant of ['terms change', 'account closure']) {
  test('a held attendance read observes a late ' + variant + ' before returning details', async () => {
    const f = await fixture(), a = attendance(f), bob = (await f.member('bob')).id;
    await a.change('alice', 'configure', 0, 0, { capacity: 1, logistics: 'Private access example' });
    await a.change('bob', 'request', 1, 0);
    await a.change('alice', 'confirm', 1, 1, { memberId: bob });
    const confirm = f.registry.confirmPlanAttendance.bind(f.registry);
    let enter, release, armed = true;
    const entered = new Promise(resolve => { enter = resolve; }), gate = new Promise(resolve => { release = resolve; });
    f.registry.confirmPlanAttendance = (found, observation, recheck) => confirm(found, observation, async () => {
      if (armed) { armed = false; enter(); await gate; }
      return recheck();
    });
    const reading = a.state('bob');
    const result = variant === 'account closure' ? assert.rejects(reading, { code: 'ACCOUNT_TARGET_CHANGED' }) : reading;
    await entered;
    try {
      if (variant === 'account closure') await f.history.closeDeletionTarget(f.accounts.bob);
      else await a.edit(1, { startsAt: meeting.startsAt + 2000 });
    } finally { release(); }
    const saved = await result;
    if (variant === 'terms change') {
      assert.equal(saved.mySeat.state, 'held');
      assert.equal(saved.logistics, null);
      assert.equal(saved.planRevision, 2);
    }
  });
}

test('challenge membership incarnation changes only on canonical reactivation and stays private', async () => {
  const f = await fixture(), initial = await f.member('bob');
  await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'bob' }); assert.equal((await f.member('bob')).membershipRevision ?? 0, initial.membershipRevision ?? 0);
  await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' }); const before = await f.competitions.readScope('pod', f.pod.id);
  const returned = await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'bob' }), current = await f.member('bob');
  assert.equal(current.id, initial.id); assert.equal(current.membershipRevision, before.version + 1); assert.equal(current.joinedAt, initial.joinedAt);
  assert.equal(returned.members.some(row => Object.hasOwn(row, 'membershipRevision')), false);
});

test('challenge consent and invite use actual current participants and exact private-free DTOs', async () => {
  const f = await fixture(), bob = await f.member('bob');
  assert.deepEqual(await f.state('bob'), { targetAccountId: f.accounts.bob, data: { podId: f.pod.id, planId: f.plan.id, planRevision: 1, memberId: bob.id, state: 'none', version: 0 } });
  const allowed = await f.change('bob', 'allow', 0); assert.equal(allowed.data.state, 'available'); assert.equal(allowed.data.version, 1);
  const observed = await f.state('alice', { memberId: bob.id }); assert.equal(observed.data.state, 'available');
  const invited = await f.change('alice', 'invite', 1, { memberId: bob.id }); assert.equal(invited.data.state, 'invited'); assert.equal(invited.data.version, 2);
  for (const result of [allowed, observed, invited]) { assert.deepEqual(Object.keys(result.data).sort(), ['memberId', 'planId', 'planRevision', 'podId', 'state', 'version']); assert.doesNotMatch(JSON.stringify(result.data), /ownerId|identityId|Epoch|PRIVATE|Alice/); }
});

test('challenge actor paths deny admin bypass self-invite explicit recipient probing and outsiders', async () => {
  const f = await fixture(), bob = await f.member('bob'), carol = await f.member('carol');
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: carol.id, enabled: true });
  await assert.rejects(f.state('alice'), denied);
  await assert.rejects(f.state('bob', { memberId: bob.id }), denied);
  await assert.rejects(f.state('carol', { memberId: bob.id }), denied);
  await assert.rejects(f.change('carol', 'invite', 0, { memberId: bob.id }), denied);
  await assert.rejects(f.change('bob', 'invite', 0), denied);
  await assert.rejects(f.change('alice', 'allow', 0, { memberId: bob.id }), denied);
  await assert.rejects(f.state('outsider'), denied);
});

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function hold(object, method, after = false, matches = () => true) {
  const original = object[method].bind(object), entered = deferred(), gate = deferred(); let armed = true;
  object[method] = async (...args) => { if (!armed || !matches(...args)) return original(...args); armed = false; const value = after ? await original(...args) : undefined; entered.resolve(); await gate.promise; return after ? value : original(...args); };
  return { entered: entered.promise, release: () => gate.resolve(), restore: () => { object[method] = original; } };
}

test('challenge consent is per plan and organizer concealment does not expose declines or withdrawals', async () => {
  const f = await fixture(), bob = await f.member('bob'), target = { memberId: bob.id };
  await f.change('bob', 'allow', 0); await assert.rejects(f.change('bob', 'interested', 1), { status: 409 });
  await f.change('alice', 'invite', 1, target); const interested = await f.change('bob', 'interested', 2); assert.equal(interested.data.state, 'interested');
  const declined = await f.change('bob', 'decline', 3); assert.equal(declined.data.state, 'declined');
  const hidden = await f.state('alice', target); assert.equal(hidden.data.state, 'none'); assert.equal(hidden.data.version, 0);
  await assert.rejects(f.change('alice', 'invite', 4, target), { status: 409 });
  const allowed = await f.change('bob', 'allow', 4); await f.change('alice', 'invite', allowed.data.version, target);
  const withdrawn = await f.change('bob', 'withdraw', 6); assert.equal(withdrawn.data.state, 'withdrawn'); assert.equal((await f.state('alice', target)).data.version, 0);
  const second = (await f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind: 'meetup', createRequestId: 'challenge_plan_02', content: meeting })).data.entry;
  assert.equal((await f.state('bob', { planId: second.id })).data.state, 'none');
});

test('challenge exact latest retries converge and superseded retries never regress consent', async () => {
  const f = await fixture(), bob = await f.member('bob'), allowed = await f.change('bob', 'allow', 0);
  assert.deepEqual(await f.change('bob', 'allow', 0), allowed);
  await f.change('alice', 'invite', 1, { memberId: bob.id }); await assert.rejects(f.change('bob', 'allow', 0), { status: 409 });
  assert.equal((await f.state('bob')).data.state, 'invited');
});

for (const who of ['bob', 'alice']) test(`challenge ${who} leave and rejoin invalidates previous consent and exact old retry`, async () => {
  const f = await fixture(), carol = await f.member('carol');
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: carol.id, enabled: true });
  const returnInvite = await f.competitions.invite(f.accounts.carol, 'pod', f.pod.id); await f.change('bob', 'allow', 0);
  await f.competitions.podMemberAction(f.accounts[who], f.pod.id, { action: 'leave' }); await f.competitions.joinPod(f.accounts[who], returnInvite.token, { displayName: who });
  const current = await f.state('bob'); assert.equal(current.data.state, 'none'); assert.equal(current.data.version, 1);
  await assert.rejects(f.change('bob', 'allow', 0), { status: 409 });
  const renewed = await f.change('bob', 'allow', 1, { requestId: 'challenge_new_incarnation' }); assert.equal(renewed.data.state, 'available'); assert.equal(renewed.data.version, 2);
});

test('challenge ordinary literal organizer retains authority after admin demotion while other admins gain none', async () => {
  const f = await fixture(), bob = await f.member('bob'), carol = await f.member('carol');
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: carol.id, enabled: true });
  await f.competitions.podMemberAction(f.accounts.carol, f.pod.id, { action: 'admin', targetId: f.pod.me, enabled: false });
  await f.change('bob', 'allow', 0); assert.equal((await f.change('alice', 'invite', 1, { memberId: bob.id })).data.state, 'invited');
  await assert.rejects(f.state('carol', { memberId: bob.id }), denied);
});

test('challenge plan revision cancellation unknown ID and foreign Pod remain canonical gates', async () => {
  const f = await fixture(); await f.change('bob', 'allow', 0);
  await f.service.cancelOwnById('alice', f.accounts.alice, { podId: f.pod.id, id: f.plan.id, requestId: 'challenge_cancel_plan', expectedRevision: 1 });
  await assert.rejects(f.state('bob'), { status: 409 }); await assert.rejects(f.state('bob', { planRevision: 2 }), { status: 409 });
  await assert.rejects(f.state('bob', { planId: 'plan_' + 'f'.repeat(64) }), { status: 404 });
  const other = await f.competitions.createPod(f.accounts.bob, { name: 'Other Pod', displayName: 'bob' }); await assert.rejects(f.state('bob', { podId: other.id }), { status: 404 });
});

for (const loss of ['account', 'recipient-rejoin']) test(`challenge held plan lookup observes ${loss} before dispatch`, { timeout: 5000 }, async t => {
  const f = await fixture(), gate = hold(f.registry, 'resolvePublished', true); t.after(() => { gate.release(); gate.restore(); });
  let writes = 0; const original = f.registry.changePlanParticipant.bind(f.registry); f.registry.changePlanParticipant = (...args) => { writes++; return original(...args); };
  const running = f.change('bob', 'allow', 0); await gate.entered;
  if (loss === 'account') { await f.history.deleteAccount('bob'); await f.history.ensureAccount('bob'); }
  else { await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' }); await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'bob' }); }
  gate.release(); await assert.rejects(running, loss === 'account' ? { code: 'ACCOUNT_TARGET_CHANGED' } : denied); assert.equal(writes, 0);
});

for (const when of ['write', 'final-account']) test(`challenge ${when} held consent commit cannot return through a recipient rejoin`, { timeout: 5000 }, async t => {
  const f = await fixture(); let committed = false; const change = f.registry.changePlanParticipant.bind(f.registry);
  f.registry.changePlanParticipant = async (...args) => { const result = await change(...args); committed = true; return result; };
  const gate = when === 'write' ? hold(f.registry, 'changePlanParticipant', true) : hold(f.history, 'isAccountAvailable', false, () => committed); t.after(() => { gate.release(); gate.restore(); });
  const running = f.change('bob', 'allow', 0); await gate.entered;
  await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' }); await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'bob' });
  gate.release(); await assert.rejects(running, denied); assert.equal(committed, true);
  const current = await f.state('bob'); assert.equal(current.data.state, 'none'); assert.equal(current.data.version, 1);
});

test('challenge source falsy failure is safely unknown and exact authorized retry recovers actual committed consent', async () => {
  const f = await fixture(), original = f.registry.changePlanParticipant.bind(f.registry); let fail = true;
  f.registry.changePlanParticipant = async (...args) => { const saved = await original(...args); if (fail) { fail = false; throw undefined; } return saved; };
  await assert.rejects(f.change('bob', 'allow', 0), error => error?.status === 503 && !String(error.message).includes('PRIVATE'));
  const recovered = await f.change('bob', 'allow', 0); assert.equal(recovered.data.state, 'available'); assert.equal(recovered.data.version, 1);
});

test('challenge enrollment never acquires aliases and remains absent from public meetup history and live rows', async () => {
  const f = await fixture(), names = f.competitions.name, directory = f.competitions.participantDirectory;
  f.competitions.name = () => assert.fail('Challenge selected an alias.'); f.competitions.participantDirectory = () => assert.fail('Challenge acquired private names.');
  await f.change('bob', 'allow', 0); f.competitions.name = names; f.competitions.participantDirectory = directory;
  f.registry.readPlanParticipant = () => assert.fail('History/live read private consent.');
  const history = await f.service.history('bob', f.accounts.bob, { podId: f.pod.id });
  const live = await f.service.liveEntry('bob', f.accounts.bob, { podId: f.pod.id, surface: 'conversation', kind: 'meetup', id: f.plan.id });
  for (const row of [history.data.entries[0], live.data.entry]) { assert.deepEqual(row.content, meeting); assert.doesNotMatch(JSON.stringify(row), /memberEpoch|hostEpoch|available|participant|requestId/); }
});

test('challenge strict public input cannot supply private epochs owners or arbitrary target members', async () => {
  const f = await fixture();
  for (const extra of [{ hostEpoch: 0 }, { memberEpoch: 0 }, { ownerId: f.accounts.bob }, { memberId: undefined }, { planRevision: 0 }, { planRevision: 1.5 }, { memberId: 'identity_private' }, { memberId: 'member_' + 'a'.repeat(94) }]) {
    await assert.rejects(f.state('bob', extra), { status: 400 });
  }
  await assert.rejects(f.service.challengeState('bob', undefined, { podId: f.pod.id, planId: f.plan.id, planRevision: 1 }), { code: 'ACCOUNT_TARGET_REQUIRED' });
});

test('challenge captured input cannot retarget a held request to another Pod recipient or plan revision', { timeout: 5000 }, async t => {
  const f = await fixture(), gate = hold(f.registry, 'resolvePublished', true); t.after(() => { gate.release(); gate.restore(); });
  const input = { podId: f.pod.id, planId: f.plan.id, planRevision: 1, operation: 'allow', expectedVersion: 0, requestId: 'challenge_capture_input' };
  const running = f.service.changeChallenge('bob', f.accounts.bob, input); await gate.entered;
  input.podId = 'pod_private_other'; input.planRevision = 128; input.memberId = f.pod.me; gate.release();
  const result = await running; assert.equal(result.data.podId, f.pod.id); assert.equal(result.data.memberId, (await f.member('bob')).id); assert.equal(result.data.planRevision, 1);
});

test('challenge final receipt observes plan cancellation after account waits using metadata only', { timeout: 5000 }, async t => {
  const f = await fixture(), placement = (await f.registry.resolvePublished(f.pod.id, f.plan.id)).placement;
  let prepared = false; const read = f.registry.readPlanParticipant.bind(f.registry); f.registry.readPlanParticipant = async (...args) => { const result = await read(...args); prepared = true; return result; };
  const gate = hold(f.history, 'isAccountAvailable', false, () => prepared); t.after(() => { gate.release(); gate.restore(); });
  const running = f.state('bob'); await gate.entered;
  await f.service.cancelOwnById('alice', f.accounts.alice, { podId: f.pod.id, id: f.plan.id, expectedRevision: 1, requestId: 'challenge_late_cancel' });
  f.registry.resolvePublished = () => assert.fail('Finalization resolved another body.'); const storeRead = f.store.read.bind(f.store);
  f.store.read = path => { assert.equal(path.endsWith('/' + placement.key + '.json'), false, 'Finalization fetched a whole body after account waits.'); return storeRead(path); };
  gate.release(); await assert.rejects(running, { status: 409 });
});

test('challenge native scoped identity checks never acquire aliases and requester loss during foreign lookup denies dispatch', { timeout: 40000 }, async t => {
  const { FirebasePlaytestLedger } = await import('../src/playtest-ledger.js'), { CompetitionIdentityStore } = await import('../src/competition-identity-store.js');
  const { startCompetitionRestFixture } = await import('../../qa/competition-rest-fixture.mjs'); const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only'; let ids = 0;
  const identities = new CompetitionIdentityStore({ store, createId: () => `challenge_identity${++ids}` }); const f = await fixture({ store, identityStore: identities }); database.calls.splice(0);
  const allowed = await f.change('bob', 'allow', 0); assert.equal(allowed.data.state, 'available');
  assert.equal(database.calls.some(call => call.path.endsWith('/competitions/directory.json') || call.path.includes('/aliases/')), false);
  const closing = hold(identities, 'freezeOwnedValue', false, (_key, identity) => identity === f.identity.carol);
  t.after(() => { closing.release(); closing.restore(); }); const erasing = identities.eraseAccount(f.accounts.carol); await closing.entered;
  assert.equal(await identities.profile(f.identity.carol), null, 'A canonical closing account must not expose an active profile.');
  await assert.rejects(f.state('alice', { memberId: (await f.member('carol')).id }), denied);
  closing.release(); await erasing; closing.restore();
  const gate = hold(identities, 'profile', true, identity => identity === f.identity.bob); t.after(() => { gate.release(); gate.restore(); });
  let writes = 0; const change = f.registry.changePlanParticipant.bind(f.registry); f.registry.changePlanParticipant = (...args) => { writes++; return change(...args); };
  const running = f.change('alice', 'invite', 1, { memberId: (await f.member('bob')).id }); await gate.entered;
  await f.competitions.eraseAccount(f.accounts.alice); gate.release(); await assert.rejects(running, denied); assert.equal(writes, 0);
});

const invitationRepresentation = { 'x-community-updates-representation': '2' };
function updatesFixture(f) {
  const privacy = new CommunityInboxOwnedExportService({ accountHistory: f.history, inbox: f.inbox });
  return async (subject, operation, body = {}, modern = true) => {
    const exporting = operation === 'export', path = exporting ? '/api/account/export/community-inbox' : '/api/community/updates/' + operation;
    return (exporting ? communityInboxExportRoute : communityInboxRoute)({
      req: { method: 'POST', url: path, headers: { 'content-type': 'application/json', ...(modern ? invitationRepresentation : {}) } },
      url: new URL(path, 'http://localhost'), enabled: true, admit: async () => true, verifySubject: async () => subject,
      readBody: async () => ({ targetAccountId: f.accounts[subject], ...body }), service: exporting ? privacy : f.updates,
    });
  };
}

test('private invitation Updates require separate current-Pod consent and open only the canonical occurrence', async () => {
  const f = await fixture({ invitations: true }), request = updatesFixture(f), bob = await f.member('bob'), target = { memberId: bob.id };
  const history = async (subject = 'bob', modern = true) => (await request(subject, 'list', {}, modern)).data.data.items;
  const patch = change => request('bob', 'preferences/set', { change: { podId: f.pod.id, ...change } });
  await f.change('bob', 'allow', 0);
  await f.change('alice', 'invite', 1, target);
  assert.deepEqual(await history(), []);
  assert.deepEqual((await request('bob', 'preferences')).data.data.preferences.pods, {});
  assert.equal((await request('outsider', 'preferences/set', { change: { podId: f.pod.id, privateInvitations: true } })).status, 403);
  assert.equal((await patch({ privateInvitations: true })).status, 204);
  assert.deepEqual(await history(), []);
  assert.deepEqual((await request('bob', 'preferences')).data.data.preferences.pods[f.pod.id], { muted: false, epoch: 0, privateInvitations: true });
  assert.deepEqual((await request('bob', 'preferences', {}, false)).data.data.preferences.pods, {});
  assert.equal((await request('bob', 'export', { section: 'state' })).data.data.preferences.pods[f.pod.id].privateInvitations, true);
  assert.deepEqual((await f.change('alice', 'invite', 1, target)).data.state, 'invited');
  assert.deepEqual(await history(), [], 'exact replay of a prior opted-out send must not enroll');
  await f.change('bob', 'decline', 2);
  await patch({ muted: true });
  await f.change('bob', 'allow', 3);
  await f.change('alice', 'invite', 4, target);
  assert.deepEqual(await history(), []);
  await patch({ muted: false });
  await f.change('bob', 'decline', 5);
  await f.change('bob', 'allow', 6);
  const sent = await f.change('alice', 'invite', 7, target);
  assert.deepEqual(await f.change('alice', 'invite', 7, target), sent);
  const [notice] = await history();
  assert.equal(notice.kind, 'pod-invitation'); assert.equal(notice.attention, 'quiet'); assert.equal(notice.planId, f.plan.id);
  assert.equal((await history()).length, 1);
  assert.deepEqual(await history('alice'), []); assert.deepEqual(await history('carol'), []);
  assert.deepEqual(await history('bob', false), []);
  assert.deepEqual((await request('bob', 'export')).data.data.items, [notice]);
  assert.deepEqual((await request('bob', 'export', {}, false)).data.data.items, []);
  assert.equal((await request('bob', 'open', { noticeId: notice.id }, false)).status, 404);
  assert.equal((await request('carol', 'open', { noticeId: notice.id })).status, 404);
  const opened = await request('bob', 'open', { noticeId: notice.id });
  assert.equal(opened.status, 200);
  assert.equal(opened.data.data.entry.id, f.plan.id);
  assert.equal(opened.data.data.participation.state, 'invited');
  assert.equal(opened.data.data.invitationId, notice.invitationId);
  await f.change('bob', 'decline', 8);
  await f.change('bob', 'allow', 9);
  await f.change('alice', 'invite', 10, target);
  assert.equal((await request('bob', 'open', { noticeId: notice.id })).status, 404);
  const latest = (await history()).find(item => item.id !== notice.id);
  assert.equal((await request('bob', 'open', { noticeId: latest.id })).status, 200);
  await f.service.cancelOwnById('alice', f.accounts.alice, { podId: f.pod.id, id: f.plan.id, requestId: 'cancel_invitations', expectedRevision: 1 });
  assert.equal((await request('bob', 'open', { noticeId: latest.id })).status, 404);
  await f.inbox.eraseAccount(f.accounts.bob);
  assert.equal((await request('bob', 'export')).status, 409);
});

test('native lost invitation row acknowledgement recovers once after a recipient response', { timeout: 30000 }, async t => {
  const { FirebasePlaytestLedger } = await import('../src/playtest-ledger.js');
  const { startCompetitionRestFixture } = await import('../../qa/competition-rest-fixture.mjs');
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const writer = fetchImpl => {
    const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl });
    ledger.accessToken = async () => 'local-fixture-only'; return ledger;
  };
  let lost = false;
  const f = await fixture({ invitations: true, store: writer(async (url, options) => {
    const reply = await fetch(url, options);
    if (!lost && reply.ok && options?.method === 'PUT' && new URL(url).pathname.includes('/rows/')) {
      lost = true; await reply.arrayBuffer(); throw new Error('Lost invitation row acknowledgment');
    }
    return reply;
  }) });
  const request = updatesFixture(f), bob = await f.member('bob');
  await request('bob', 'preferences/set', { change: { podId: f.pod.id, privateInvitations: true } });
  await f.change('bob', 'allow', 0);
  assert.equal((await f.change('alice', 'invite', 1, { memberId: bob.id })).data.state, 'invited');
  assert.equal(lost, true);
  assert.deepEqual((await request('bob', 'list')).data.data.items, []);
  await f.change('bob', 'interested', 2);
  const store = writer(), inbox = new CommunityInboxStore({ store }), registry = new PodGroupRegistry({ store });
  const fresh = new CommunityInvitationDelivery({ registry, inbox, invitationBlocks: f.invitationBlocks, accountHistory: f.history, competitions: f.competitions });
  await fresh.sweep(); await fresh.sweep();
  const items = (await request('bob', 'list')).data.data.items;
  assert.equal(items.length, 1);
  const opened = await request('bob', 'open', { noticeId: items[0].id });
  assert.equal(opened.status, 200);
  assert.equal(opened.data.data.participation.state, 'interested');
  await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' });
  await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'bob' });
  assert.equal((await request('bob', 'open', { noticeId: items[0].id })).status, 404);
  assert.equal((await request('bob', 'preferences')).data.data.preferences.pods[f.pod.id].privateInvitations, false);
});

test('private invitation opener observes account replacement during canonical lookup and a closed Pod', async t => {
  const f = await fixture({ invitations: true }), request = updatesFixture(f), bob = await f.member('bob');
  await request('bob', 'preferences/set', { change: { podId: f.pod.id, privateInvitations: true } });
  await f.change('bob', 'allow', 0);
  await f.change('alice', 'invite', 1, { memberId: bob.id });
  const [{ id }] = (await request('bob', 'list')).data.data.items;
  const gate = hold(f.registry, 'inspectPlanInvitation', true); t.after(() => { gate.release(); gate.restore(); });
  const opened = request('bob', 'open', { noticeId: id });
  await gate.entered;
  await f.history.deleteAccount('bob'); await f.history.ensureAccount('bob');
  gate.release();
  const retired = await opened;
  assert.equal(retired.status, 409); assert.equal(retired.data.error.code, 'ACCOUNT_TARGET_CHANGED');

  const other = await fixture({ invitations: true }), otherRequest = updatesFixture(other), player = await other.member('bob');
  await otherRequest('bob', 'preferences/set', { change: { podId: other.pod.id, privateInvitations: true } });
  await other.change('bob', 'allow', 0);
  await other.change('alice', 'invite', 1, { memberId: player.id });
  const [old] = (await otherRequest('bob', 'list')).data.data.items;
  await other.registry.closePod(other.pod.id);
  assert.equal((await otherRequest('bob', 'open', { noticeId: old.id })).status, 404);
});

for (const who of ['alice', 'bob']) test(`private invitation opener rejects ${who} leaving and rejoining during its final source lookup`, async t => {
  const f = await fixture({ invitations: true }), request = updatesFixture(f), bob = await f.member('bob'), carol = await f.member('carol');
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: carol.id, enabled: true });
  const invite = await f.competitions.invite(f.accounts.carol, 'pod', f.pod.id);
  await request('bob', 'preferences/set', { change: { podId: f.pod.id, privateInvitations: true } });
  await f.change('bob', 'allow', 0);
  await f.change('alice', 'invite', 1, { memberId: bob.id });
  const [{ id }] = (await request('bob', 'list')).data.data.items;
  let calls = 0;
  const gate = hold(f.registry, 'inspectPlanInvitation', false, () => ++calls === 2);
  t.after(() => { gate.release(); gate.restore(); });
  const opened = request('bob', 'open', { noticeId: id });
  await gate.entered;
  await f.competitions.podMemberAction(f.accounts[who], f.pod.id, { action: 'leave' });
  await f.competitions.joinPod(f.accounts[who], invite.token, { displayName: who });
  gate.release();
  const retired = await opened;
  assert.equal(retired.status, 404);
  assert.equal(retired.data.error.code, 'INBOX_NOTICE_UNAVAILABLE');
});

test('a host block stops both a committed invitation awaiting delivery and a new direct invitation', async () => {
  const f = await fixture({ invitations: true }), request = updatesFixture(f);
  const target = { memberId: (await f.member('bob')).id };
  assert.equal((await request('bob', 'preferences/set', { change: { podId: f.pod.id, privateInvitations: true } })).status, 204);
  await f.change('bob', 'allow', 0);
  await f.invitationBlocks.block(f.accounts.alice, f.accounts.bob, 'Bob');
  await assert.rejects(f.change('alice', 'invite', 1, target), { code: 'GROUP_CONTENT_CONFLICT' });
  const [blocked] = await f.invitationBlocks.list(f.accounts.alice);
  await f.invitationBlocks.unblock(f.accounts.alice, blocked.id);
  const resume = f.invitationDelivery.resume.bind(f.invitationDelivery);
  f.invitationDelivery.resume = async () => {};
  await f.change('alice', 'invite', 1, { ...target, requestId: 'new_host_invitation' });
  f.invitationDelivery.resume = resume;
  await f.invitationBlocks.block(f.accounts.alice, f.accounts.bob, 'Bob');
  await f.invitationDelivery.sweep();
  await assert.rejects(f.change('bob', 'interested', 2), { code: 'GROUP_CONTENT_CONFLICT' });
  await f.change('bob', 'withdraw', 2);
  await assert.rejects(f.change('bob', 'allow', 3), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.deepEqual((await request('bob', 'list')).data.data.items, []);
  assert.ok([...f.store.values].some(([key, job]) => key.includes('/jobs/inv_') && job.state === 'closed'));
});

test('an uncommitted invite attempt leaves a fresh authorized send at the same slot version deliverable', async () => {
  const f = await fixture({ invitations: true }), request = updatesFixture(f), bob = await f.member('bob');
  const preference = enabled => request('bob', 'preferences/set', { change: { podId: f.pod.id, privateInvitations: enabled } });
  assert.equal((await preference(true)).status, 204);
  await f.change('bob', 'allow', 0);
  const update = f.store.update.bind(f.store);
  let fail = true;
  f.store.update = async (path, change) => {
    if (fail && path.includes('/entries/')) { fail = false; throw new Error('Failed invitation CAS before commit'); }
    return update(path, change);
  };
  const target = { memberId: bob.id }, replacement = { ...target, requestId: 'retry_private_invite' };
  await assert.rejects(f.change('alice', 'invite', 1, target), { code: 'GROUP_CONTENT_STORAGE' });
  assert.equal(fail, false);
  assert.deepEqual((await f.state('bob')).data.state, 'available');
  assert.equal((await preference(false)).status, 204);
  assert.equal((await preference(true)).status, 204);
  const delivery = new CommunityInvitationDelivery({ registry: f.registry, inbox: f.inbox, invitationBlocks: f.invitationBlocks, accountHistory: f.history, competitions: f.competitions });
  await delivery.sweep();
  const jobs = () => [...f.store.values].filter(([path]) => path.includes('/jobs/inv_')).map(([, job]) => job.state);
  assert.deepEqual(jobs(), ['closed']);
  assert.equal((await f.state('bob')).data.state, 'available');
  const invited = await f.change('alice', 'invite', 1, replacement);
  assert.deepEqual(await f.change('alice', 'invite', 1, replacement), invited);
  await delivery.sweep();
  assert.deepEqual(jobs(), ['closed', 'closed']);
  const items = (await request('bob', 'list')).data.data.items;
  assert.equal(items.length, 1);
  const opened = await request('bob', 'open', { noticeId: items[0].id });
  assert.equal(opened.status, 200);
  assert.equal(opened.data.data.participation.version, invited.data.version);
});

test('invitation recovery closes uncommitted work when the recipient leaves the Pod', async () => {
  const f = await fixture({ invitations: true }), request = updatesFixture(f), bob = await f.member('bob');
  await request('bob', 'preferences/set', { change: { podId: f.pod.id, privateInvitations: true } });
  await f.change('bob', 'allow', 0);
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change) => {
    if (path.includes('/entries/')) throw new Error('Failed invitation CAS before commit');
    return update(path, change);
  };
  await assert.rejects(f.change('alice', 'invite', 1, { memberId: bob.id }), { code: 'GROUP_CONTENT_STORAGE' });
  const [path] = [...f.store.values.keys()].filter(key => key.includes('/jobs/inv_'));
  assert.equal((await f.store.read(path)).state, 'pending');
  await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' });
  const delivery = new CommunityInvitationDelivery({ registry: f.registry, inbox: f.inbox, invitationBlocks: f.invitationBlocks, accountHistory: f.history, competitions: f.competitions });
  await delivery.sweep();
  assert.deepEqual(await f.store.read(path), { state: 'closed' });
  assert.deepEqual((await request('bob', 'list')).data.data.items, []);
});

for (const change of ['cancel', 'withdraw']) test(`private invitation opener observes ${change} during its post-source authority check`, async t => {
  const f = await fixture({ invitations: true }), request = updatesFixture(f), bob = await f.member('bob');
  await request('bob', 'preferences/set', { change: { podId: f.pod.id, privateInvitations: true } });
  await f.change('bob', 'allow', 0);
  await f.change('alice', 'invite', 1, { memberId: bob.id });
  const [{ id }] = (await request('bob', 'list')).data.data.items;

  let observations = 0;
  const inspect = f.registry.inspectPlanInvitation.bind(f.registry);
  f.registry.inspectPlanInvitation = async route => { const source = await inspect(route); observations++; return source; };
  const gate = hold(f.history, 'isAccountAvailable', false, () => observations === 2);
  t.after(() => { gate.release(); gate.restore(); });
  const opened = request('bob', 'open', { noticeId: id });
  await gate.entered;
  if (change === 'cancel') await f.service.cancelOwnById('alice', f.accounts.alice, {
    podId: f.pod.id, id: f.plan.id, requestId: 'cancel_held_update_open', expectedRevision: 1,
  }); else await f.change('bob', 'withdraw', 2);
  gate.release();
  const retired = await opened;
  assert.equal(retired.status, 404);
  assert.equal(retired.data.error.code, 'INBOX_NOTICE_UNAVAILABLE');
});

async function tableEligibility(f, subject, batch = true) {
  return f.service.meetupDeckEligibility(f.accounts[subject], f.pod.id, f.plan.id,
    batch ? { accounts: new Set(Object.values(f.accounts)) } : {});
}

async function observeTable(t, f, subject) {
  const guards = [];
  let closed = false;
  const result = await f.service.meetupDeckEligibility(f.accounts[subject], f.pod.id, f.plan.id, {
    accounts: new Set(Object.values(f.accounts)),
    track(finish) { guards.push(finish); },
    watchAccess(store, keys) { t.after(watchPendingRead(store, keys, () => { closed = true; })); },
  });
  assert.ok(result);
  return { result, closed: () => closed, invalidated: () => guards.map(finish => finish()).some(Boolean) };
}

test('deck comparison checks actual host and confirmed member seats, without writing or exposing private logistics', async t => {
  const f = await fixture(), a = attendance(f), memberId = (await f.member('bob')).id;
  assert.equal(await tableEligibility(f, 'alice'), null);
  await a.change('alice', 'configure', 0, 0, { capacity: 2, logistics: 'Private room' });
  const waiting = await observeTable(t, f, 'alice');
  assert.equal(waiting.result.occupied, 0);
  assert.deepEqual(waiting.result.seats.map(row => row.accountId), [f.accounts.alice]);
  await a.change('bob', 'request', 1, 0);
  assert.equal(waiting.closed(), false);
  assert.equal(await tableEligibility(f, 'bob'), null);
  assert.equal(await tableEligibility(f, 'outsider'), null);
  await a.change('alice', 'confirm', 1, 1, { memberId });
  assert.equal(waiting.closed(), true);
  assert.equal(waiting.invalidated(), true);
  const before = structuredClone(f.store.values);
  const host = await tableEligibility(f, 'alice'), bob = await tableEligibility(f, 'bob', false);
  assert.match(bob.token, /^[a-f0-9]{64}$/);
  assert.notEqual(host.token, bob.token);
  assert.equal(host.token, waiting.result.token);
  assert.deepEqual(bob, { token: bob.token, planRevision: 1, termsRevision: 1, occupied: 1, isHost: false });
  assert.deepEqual(host.seats, [{ accountId: f.accounts.alice, token: host.token }, { accountId: f.accounts.bob, token: bob.token }]);
  assert.deepEqual(f.store.values, before);
  const open = await observeTable(t, f, 'alice');
  await a.change('bob', 'withdraw', 1, 2);
  assert.equal(open.closed(), true);
  assert.equal(open.invalidated(), true);
  assert.equal(await tableEligibility(f, 'bob'), null);
  await a.change('bob', 'request', 1, 3);
  await a.change('alice', 'confirm', 1, 4, { memberId });
  assert.notEqual((await tableEligibility(f, 'bob')).token, bob.token);
});

test('deck comparison retires on revision, changed terms, leave and cancellation without repairing stale attendance', async t => {
  const f = await fixture(), a = attendance(f), memberId = (await f.member('bob')).id;
  await a.change('alice', 'configure', 0, 0, { capacity: 2, logistics: '' });
  await a.change('bob', 'request', 1, 0);
  await a.change('alice', 'confirm', 1, 1, { memberId });
  const first = await observeTable(t, f, 'bob');
  await a.edit(1, { title: 'Different title' });
  assert.ok(first.closed() && first.invalidated());
  const second = await observeTable(t, f, 'bob');
  assert.notEqual(second.result.token, first.result.token);
  await a.edit(2, { startsAt: meeting.startsAt + 1000 });
  assert.ok(second.closed() && second.invalidated());
  assert.equal(await tableEligibility(f, 'bob'), null);
  await a.change('bob', 'reconfirm', 2, 3);
  const host = await observeTable(t, f, 'alice');
  assert.equal(host.result.termsRevision, 2);
  await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' });
  assert.ok(host.closed() && host.invalidated());
  await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'Returned' });
  const before = structuredClone(f.store.values);
  assert.equal(await tableEligibility(f, 'bob'), null);
  const last = await observeTable(t, f, 'alice');
  assert.equal(last.result.occupied, 0);
  assert.deepEqual(f.store.values, before);
  await a.edit(3, { status: 'cancelled' });
  assert.ok(last.closed() && last.invalidated());
  assert.equal(await tableEligibility(f, 'alice'), null);
});

test('deck comparison respects blocks and rechecks withdrawals during final eligibility checks', async t => {
  const f = await fixture(), a = attendance(f), memberId = (await f.member('bob')).id;
  await a.change('alice', 'configure', 0, 0, { capacity: 2, logistics: '' });
  await a.change('bob', 'request', 1, 0);
  await a.change('alice', 'confirm', 1, 1, { memberId });
  const open = await observeTable(t, f, 'bob');
  await f.invitationBlocks.block(f.accounts.alice, f.accounts.bob, 'Bob');
  assert.ok(open.closed() && open.invalidated());
  assert.equal(await tableEligibility(f, 'bob'), null);
  assert.equal((await tableEligibility(f, 'alice')).seats.length, 1);
  await f.invitationBlocks.unblock(f.accounts.alice, (await f.invitationBlocks.list(f.accounts.alice))[0].id);
  const confirm = f.registry.confirmPlanAttendance.bind(f.registry);
  f.registry.confirmPlanAttendance = async (...args) => {
    f.registry.confirmPlanAttendance = confirm;
    await a.change('bob', 'withdraw', 1, 2);
    return confirm(...args);
  };
  assert.equal(await tableEligibility(f, 'bob'), null);
});

test('deck comparison drops organizer-blocked choices for other seated players without watching later private blocks', async t => {
  const f = await fixture(), a = attendance(f);
  await a.change('alice', 'configure', 0, 0, { capacity: 2, logistics: '' });
  for (const name of ['bob', 'carol']) {
    await a.change(name, 'request', 1, 0);
    await a.change('alice', 'confirm', 1, 1, { memberId: (await f.member(name)).id });
  }
  const all = await observeTable(t, f, 'carol');
  assert.equal(all.result.seats.length, 3);
  await f.invitationBlocks.block(f.accounts.bob, f.accounts.alice, 'Alice');
  assert.ok(all.closed() && all.invalidated());
  const visible = await observeTable(t, f, 'carol');
  assert.deepEqual(visible.result.seats.map(row => row.accountId), [f.accounts.alice, f.accounts.carol]);
  await f.invitationBlocks.block(f.accounts.bob, f.accounts.carol, 'Carol');
  assert.equal(visible.closed(), false);
  visible.invalidated();
});

test('deck comparison cannot reopen during a prepared withdrawal before storage acknowledgement', { timeout: 5000 }, async t => {
  const f = await fixture(), a = attendance(f), memberId = (await f.member('bob')).id;
  await a.change('alice', 'configure', 0, 0, { capacity: 1, logistics: '' });
  await a.change('bob', 'request', 1, 0);
  await a.change('alice', 'confirm', 1, 1, { memberId });
  const before = await observeTable(t, f, 'alice');
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const prepared = new Promise(resolve => { started = resolve; });
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change) => {
    if (path.includes('/entries/') && path.endsWith(f.plan.id + '.json')) {
      change(await f.store.read(path));
      started();
      await gate;
    }
    return update(path, change);
  };
  const withdrawing = a.change('bob', 'withdraw', 1, 2);
  try {
    await prepared;
    assert.ok(before.closed() && before.invalidated());
    assert.equal(await tableEligibility(f, 'bob'), null);
  } finally { release(); await withdrawing; }
});
