import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupService } from '../src/pod-group-service.js';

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
async function fixture({ store = new Store(), identityStore = null } = {}) {
  let ids = 0;
  const history = new AccountHistory({ store, createId: () => `challenge_account${++ids}` }), accounts = {};
  for (const subject of ['alice', 'bob', 'carol', 'outsider']) accounts[subject] = await history.ensureAccount(subject);
  const competitions = new Competitions({ store, identityStore, now: () => 1000, createId: () => `challenge_group${++ids}` });
  const pod = await competitions.createPod(accounts.alice, { name: 'Challenge Pod', displayName: 'Alice' }), invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  for (const subject of ['bob', 'carol']) await competitions.joinPod(accounts[subject], invite.token, { displayName: subject });
  const registry = new PodGroupRegistry({ store, now: () => 1000 }), service = new PodGroupService({ accountHistory: history, competitions, registry });
  const plan = (await service.create('alice', accounts.alice, { podId: pod.id, kind: 'meetup', createRequestId: 'challenge_plan_01', content: meeting })).data.entry;
  const identity = {}; for (const subject of ['alice', 'bob', 'carol']) identity[subject] = await competitions.identity(accounts[subject]);
  const member = async subject => Object.values((await competitions.readScope('pod', pod.id)).members).find(row => row.identityId === identity[subject]);
  const state = (subject, extra = {}) => service.challengeState(subject, accounts[subject], { podId: pod.id, planId: plan.id, planRevision: 1, ...extra });
  const change = (subject, operation, expectedVersion, extra = {}) => service.changeChallenge(subject, accounts[subject], { podId: pod.id, planId: plan.id, planRevision: 1, operation, expectedVersion, requestId: `challenge_${operation}_${expectedVersion}`, ...extra });
  return { store, history, accounts, competitions, pod, invite, registry, service, plan, member, identity, state, change };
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
