import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { CommunityInvitationDelivery } from '../src/community-invitation-delivery.js';
import { CommunityMeetupAnnouncementDelivery } from '../src/community-meetup-announcement-delivery.js';

const host = 'acct_host', recipient = 'acct_guest', podId = 'pod_test', planId = 'plan_' + 'a'.repeat(64);

function fixture() {
  const store = new MemoryAccountHistoryStore(), invitationBlocks = new MeetupInvitationBlocks(store);
  const scope = { ownerId: host }, slot = { inviteUpdate: { id: 'invitation' }, hostEpoch: 0, memberEpoch: 0, memberId: recipient };
  const registry = {
    store, inspectPlanInvitation: async () => ({ slot, found: { scope }, recipientAccountId: recipient }),
    confirmPlanInvitation: async () => true,
    readMeetupAnnouncement: async () => ({ scope, status: 'scheduled', work: { publishedAt: 5 }, placement: { key: 'plan' } }),
    advanceMeetupAnnouncement: async () => {},
  };
  const competitions = {
    identity: async id => id, readScope: async () => ({ id: podId }),
    member: (_, id) => ({ id, kind: 'member', status: 'active' }),
    participantDirectory: async () => ({}), name: () => 'Organizer',
  };
  return { invitationBlocks, registry, competitions, accountHistory: { isAccountAvailable: async () => true } };
}

test('a saved invitation rechecks blocks in either direction through its last source read', async () => {
  const f = fixture(), delivery = new CommunityInvitationDelivery(f);
  const prepared = await delivery.prepareOpen(recipient, { podId, planId, planRevision: 1, invitationId: 'invitation' }, true);
  const open = () => delivery.finalizeOpen(recipient, prepared);
  const unavailable = { status: 404, code: 'INBOX_NOTICE_UNAVAILABLE' };
  for (const [owner, other] of [[host, recipient], [recipient, host]]) {
    await f.invitationBlocks.block(owner, other, 'Player');
    await assert.rejects(open, unavailable);
    const [block] = await f.invitationBlocks.list(owner);
    await f.invitationBlocks.unblock(owner, block.id);
    assert.equal((await open()).author.label, 'Organizer');
  }
  f.registry.confirmPlanInvitation = async () => {
    await new MeetupInvitationBlocks(f.registry.store).block(recipient, host, 'Player');
    return true;
  };
  await assert.rejects(open, unavailable);
});

test('an opted-in meetup announcement requires an unblocked organizer and recipient', async () => {
  for (const pair of [null, [recipient, host], [host, recipient]]) {
    const f = fixture();
    f.registry.store.page = async () => ({ items: [{ key: createHash('sha256').update(recipient).digest('hex'),
      value: { accountId: recipient, requestEpoch: 1, confirmedAt: 2 } }], nextCursor: null });
    if (pair) await f.invitationBlocks.block(...pair, 'Player');
    const visible = [];
    const inbox = {
      preferences: async () => ({ mode: 'quiet', pods: { [podId]: { announcements: {
        enabled: true, memberId: recipient, membershipRevision: 0, epoch: 1, changedAt: 1,
      } } } }),
      async deliverMeetupAnnouncement(id, input, time, member, preference, observe) {
        if (preference && await observe()) visible.push(id);
      },
    };
    assert.equal(await new CommunityMeetupAnnouncementDelivery({ ...f, inbox }).deliver(podId, planId), true);
    assert.deepEqual(visible, pair ? [] : [recipient]);
  }
});

test('a saved invitation cannot reveal a meetup from before the current admission', async () => {
  const f = fixture(), delivery = new CommunityInvitationDelivery(f);
  const notice = { podId, planId, planRevision: 1, invitationId: 'invitation' };
  const pending = await delivery.prepareOpen(recipient, notice, true);
  const member = f.competitions.member;
  f.competitions.member = (scope, id) => ({ ...member(scope, id), ...(id === recipient ? { historyFromVersion: 7 } : {}) });
  f.registry.discussionRootVersion = async (pod, root) => {
    assert.equal(pod, podId);
    assert.equal(root, planId);
    return 6;
  };
  await assert.rejects(delivery.finalizeOpen(recipient, pending), { status: 404 });
  await assert.rejects(delivery.prepareOpen(recipient, notice, true), { status: 404 });
  f.registry.discussionRootVersion = async () => 7;
  assert.equal((await delivery.prepareOpen(recipient, notice, true)).author.label, 'Organizer');
});
