import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { createRealtimeServer } from '../src/app.js';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { PodGroupOwnedExportService } from '../src/pod-group-owned-export-service.js';
import { podGroupExportRoute } from '../src/pod-group-export-http.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';

class PrivacyStore extends MemoryAccountHistoryStore {
  async read(path) {
    if (this.values.has(path)) return structuredClone(this.values.get(path));
    const base = [...this.values.keys()].filter(key => path.startsWith(key.slice(0, -5) + '/')).sort((a, b) => b.length - a.length)[0];
    if (!base) return null;
    const parts = path.slice(base.length - 4, -5).split('/');
    return structuredClone(parts.reduce((value, key) => value?.[key], this.values.get(base)) ?? null);
  }
  async update(path, change) {
    const current = structuredClone(await this.read(path)); change(structuredClone(current));
    const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    let rows;
    if (path.endsWith('/refs.json')) rows = Object.entries((await this.read(path.slice(0, -10) + '.json'))?.refs || {});
    else { const prefix = path.slice(0, -5) + '/'; rows = [...this.values].filter(([key, value]) => key.startsWith(prefix) && value !== null).map(([key, value]) => [key.slice(prefix.length, -5), value]); }
    const sign = direction === 'asc' ? 1 : -1;
    rows.sort(([a], [b]) => sign * (a < b ? -1 : a > b ? 1 : 0));
    rows = rows.filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })), nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const safe = status => error => error?.status === status && !String(error.message).includes('PRIVATE');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function holdOnce(object, method, matches = () => true, after = false) {
  const original = object[method], entered = deferred(), released = deferred(); let held = false;
  object[method] = async function (...args) {
    if (held || !matches(...args)) return original.apply(this, args);
    held = true; const result = after ? await original.apply(this, args) : undefined;
    entered.resolve(); await released.promise; return after ? result : original.apply(this, args);
  };
  return { entered: entered.promise, release: () => released.resolve(), restore: () => { object[method] = original; } };
}
async function fixture() {
  const store = new PrivacyStore(); let sequence = 0;
  const history = new AccountHistory({ store, createId: () => `privacy_account${++sequence}` }), accounts = {};
  for (const subject of ['alice', 'bob', 'carol']) accounts[subject] = await history.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store, now: () => 1000 });
  const competitions = new Competitions({ store, createId: () => `privacy_record${++sequence}`, now: () => 1000, podOwnershipEnabled: true, podContentEraser: registry });
  const pod = await competitions.createPod(accounts.alice, { name: 'Participation privacy', displayName: 'Alice' });
  const invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  for (const subject of ['bob', 'carol']) await competitions.joinPod(accounts[subject], invite.token, { displayName: subject });
  const service = new PodGroupService({ accountHistory: history, competitions, registry }), point = new PodGroupStore({ store, now: () => 1000 });
  const plan = (await service.create('alice', accounts.alice, { podId: pod.id, kind: 'meetup', createRequestId: 'privacy_plan_0001', content: {
    title: 'PRIVATE_OWN_MEETUP', startsAt: 2000, timeZone: 'UTC', status: 'scheduled', place: { kind: 'remote', label: 'Remote service' },
  } })).data.entry;
  const found = await registry.resolvePublished(pod.id, plan.id), scope = await competitions.readScope('pod', pod.id), members = {};
  for (const subject of ['alice', 'bob', 'carol']) members[subject] = competitions.member(scope, await competitions.identity(accounts[subject]));
  const input = (subject = 'bob') => ({ podId: pod.id, planId: plan.id, memberId: members[subject].id, planRevision: plan.revision,
    hostEpoch: members.alice.membershipRevision ?? 0, memberEpoch: members[subject].membershipRevision ?? 0 });
  const owned = new PodGroupOwnedExportService({ accountHistory: history, registry });
  const change = (operation, expectedVersion = 0, subject = 'bob') => registry.changePlanParticipant({ ...input(subject), operation, expectedVersion,
    requestId: `privacy_${subject}_${operation}_${expectedVersion}` }, found.placement, operation === 'allow' ? accounts[subject] : undefined);
  const exported = async subject => {
    const entries = []; let cursor = null;
    do { const page = await owned.exportPage(subject, accounts[subject], { limit: 20, cursor }); entries.push(...page.data.entries); cursor = page.data.nextCursor; } while (cursor);
    return entries;
  };
  return { store, history, registry, competitions, service, point, pod, plan, found, accounts, members, input, change, owned, exported, invite };
}

test('participation self opt-in enrolls literal recipient witnesses before a private point slot write', async t => {
  const f = await fixture(), original = PodGroupStore.prototype.changePlanParticipant; let observed = false;
  PodGroupStore.prototype.changePlanParticipant = async function (input, placement, binding) {
    const refs = [...f.store.values.values()].flatMap(value => Object.values(value?.refs || {})).filter(value => value.kind === 'plan-participation');
    assert.equal(refs.length, 2); assert.ok(refs.every(value => value.ownerId === f.accounts.bob && value.memberId === f.members.bob.id));
    assert.deepEqual(Object.keys(binding).sort(), ['actorKey', 'referenceId']); observed = true;
    return original.call(this, input, placement, binding);
  };
  t.after(() => { PodGroupStore.prototype.changePlanParticipant = original; });
  assert.deepEqual(await f.change('allow'), { state: 'available', version: 1 }); assert.equal(observed, true);
  const rows = (await f.service.history('alice', f.accounts.alice, { podId: f.pod.id })).data.entries;
  assert.equal(JSON.stringify(rows).includes('actorKey'), false); assert.equal(JSON.stringify(rows).includes(f.accounts.bob), false);
  const bodies = [...f.store.values].filter(([path]) => path.includes('/entries/')).map(([, value]) => JSON.stringify(value)).join();
  assert.equal(bodies.includes(f.accounts.bob), false);
});

test('host invite cannot allocate an unenrolled recipient slot or private reference', async () => {
  const f = await fixture(), before = structuredClone(f.store.values);
  await assert.rejects(f.change('invite'), error => [404, 409].includes(error?.status));
  assert.deepEqual(f.store.values, before);
});

test('owned participation export contains only the recipients own latest decision and organizer exports only explicit invitations', async () => {
  const f = await fixture(); await f.change('allow'); await f.change('invite', 1);
  assert.deepEqual(await f.exported('bob'), [{ kind: 'plan-participation', podId: f.pod.id, planId: f.plan.id, memberId: f.members.bob.id,
    state: 'available', version: 1, planRevision: 1 }]);
  let organizer = await f.exported('alice');
  assert.deepEqual(organizer[0].invitations, [{ memberId: f.members.bob.id, planRevision: 1 }]);
  assert.equal(JSON.stringify(organizer).includes('available'), false);
  await f.change('interested', 2);
  assert.equal((await f.exported('bob'))[0].state, 'interested'); organizer = await f.exported('alice');
  assert.equal(JSON.stringify(organizer).includes('interested'), false);
  assert.deepEqual(organizer[0].invitations, [{ memberId: f.members.bob.id, planRevision: 1 }]);
});

test('recipient erasure scrubs only that participants slot and outgoing invite without erasing another actors plan or response', async () => {
  const f = await fixture(); await f.change('allow'); await f.change('invite', 1); await f.change('allow', 0, 'carol'); await f.change('invite', 1, 'carol');
  let done = false; for (let page = 0; !done && page < 260; page++) done = (await f.registry.eraseAuthor(f.accounts.bob, { limit: 5 })).erased;
  assert.equal(done, true); assert.equal((await f.registry.resolvePublished(f.pod.id, f.plan.id)).entry.id, f.plan.id);
  assert.deepEqual((await f.exported('alice'))[0].invitations, [{ memberId: f.members.carol.id, planRevision: 1 }]);
  assert.equal((await f.exported('carol'))[0].state, 'available'); await assert.rejects(f.exported('bob'), safe(409));
});

test('pre-enrolled opt-in held before point mutation cannot resurrect after recipient cleanup', { timeout: 5000 }, async t => {
  const f = await fixture(), held = holdOnce(PodGroupStore.prototype, 'changePlanParticipant'); t.after(() => { held.release(); held.restore(); });
  const running = f.change('allow'), rejected = assert.rejects(running, error => [404, 409].includes(error?.status)); await held.entered;
  let done = false; for (let page = 0; !done && page < 260; page++) done = (await f.registry.eraseAuthor(f.accounts.bob, { limit: 5 })).erased;
  assert.equal(done, true); held.release(); await rejected;
  assert.equal(Object.hasOwn((await f.exported('alice'))[0], 'invitations'), false);
});

for (const loss of ['recipient', 'plan', 'plan-author']) {
  test(`owned participation export suppresses ${loss} loss during final account waits using metadata only`, { timeout: 5000 }, async t => {
    const f = await fixture(); await f.change('allow'); let count = 0;
    const held = holdOnce(f.history, 'isAccountAvailable', () => ++count === 2, true); t.after(() => { held.release(); held.restore(); });
    const running = f.exported('bob'), rejected = loss === 'recipient' ? assert.rejects(running, safe(409)) : null; await held.entered;
    if (loss === 'recipient') await f.registry.closeAuthor(f.accounts.bob);
    if (loss === 'plan-author') await f.registry.closeAuthor(f.accounts.alice);
    if (loss === 'plan') await f.point.erase(f.found.scope);
    const read = f.store.read.bind(f.store); f.store.read = async path => {
      assert.equal(/^pod-group-v1\/[^/]+\/entries\/[^/]+\.json$/.test(path), false, 'Final export fetched a full plan body.'); return read(path);
    };
    held.release(); if (rejected) await rejected; else assert.deepEqual(await running, []);
  });
}

test('owned export HTTP admits literal self participation and rejects response or opaque binding enrichment', async () => {
  const f = await fixture(); await f.change('allow');
  const invoke = service => podGroupExportRoute({ req: { method: 'POST', url: '/api/account/export/pod-content', headers: { 'content-type': 'application/json' } },
    url: new URL('http://local.test/api/account/export/pod-content'), verifySubject: async () => 'bob',
    readBody: async () => ({ targetAccountId: f.accounts.bob }), service });
  assert.equal((await invoke(f.owned)).status, 200);
  const data = await f.owned.exportPage('bob', f.accounts.bob);
  for (const field of ['response', 'actorKey', 'ownerId']) {
    const changed = structuredClone(data); changed.data.entries[0][field] = 'PRIVATE_EXTRA';
    assert.equal((await invoke({ exportPage: async () => changed })).status, 503);
  }
});

for (const drain of [false, true]) {
  test(`held organizer export redacts a recipient invitation after author closure${drain ? ' and slot drain' : ' before slot drain'}`, { timeout: 5000 }, async t => {
    const f = await fixture(); await f.change('allow'); await f.change('invite', 1); let count = 0;
    const held = holdOnce(f.history, 'isAccountAvailable', () => ++count === 2, true); t.after(() => { held.release(); held.restore(); });
    const running = f.exported('alice'); await held.entered; await f.registry.closeAuthor(f.accounts.bob);
    if (drain) { let done = false; for (let page = 0; !done && page < 260; page++) done = (await f.registry.eraseAuthor(f.accounts.bob, { limit: 5 })).erased; assert.equal(done, true); }
    const read = f.store.read.bind(f.store); f.store.read = async path => {
      assert.equal(/^pod-group-v1\/[^/]+\/entries\/[^/]+\.json$/.test(path), false, 'Final invitation filter fetched a full plan body.'); return read(path);
    };
    held.release(); const entries = await running; assert.equal(entries.length, 1); assert.equal(Object.hasOwn(entries[0], 'invitations'), false);
    assert.equal(entries[0].content.title, 'PRIVATE_OWN_MEETUP');
  });
}

test('participation response preparation and finalization bind requester purpose context and consume recognized failures', async () => {
  const f = await fixture(); await f.change('allow');
  for (const invalidBinding of ['requester', 'purpose', 'context']) {
    const raw = await f.registry.readPlanParticipant(f.input(), f.found.placement);
    const handle = f.registry.prepareMemberPlanParticipant(f.accounts.bob, 'read', f.input(), f.found.placement, raw);
    await assert.rejects(f.registry.finalizeMemberPlanParticipant(invalidBinding === 'requester' ? f.accounts.alice : f.accounts.bob,
      invalidBinding === 'purpose' ? 'change' : 'read', invalidBinding === 'context' ? { ...f.input(), memberEpoch: f.input().memberEpoch + 1 } : f.input(), handle), safe(400));
    await assert.rejects(f.registry.finalizeMemberPlanParticipant(f.accounts.bob, 'read', f.input(), handle), safe(400));
  }
  const raw = await f.registry.readPlanParticipant(f.input(), f.found.placement); raw.state = 'interested'; raw.version = 99;
  const handle = f.registry.prepareMemberPlanParticipant(f.accounts.bob, 'read', f.input(), f.found.placement, raw);
  const read = f.store.read.bind(f.store); f.store.read = async path => {
    assert.equal(/^pod-group-v1\/[^/]+\/entries\/[^/]+\.json$/.test(path), false, 'Final response fetched a full plan body.'); return read(path);
  };
  assert.deepEqual(await f.registry.finalizeMemberPlanParticipant(f.accounts.bob, 'read', f.input(), handle), { state: 'available', version: 1 });
  await assert.rejects(f.registry.finalizeMemberPlanParticipant(f.accounts.bob, 'read', f.input(), handle), safe(400));
});

test('a newer slot change invalidates an earlier prepared participation response without a final body read', async () => {
  const f = await fixture(); await f.change('allow');
  const raw = await f.registry.readPlanParticipant(f.input(), f.found.placement);
  const handle = f.registry.prepareMemberPlanParticipant(f.accounts.bob, 'read', f.input(), f.found.placement, raw);
  await f.change('invite', 1);
  const read = f.store.read.bind(f.store); f.store.read = async path => {
    assert.equal(/^pod-group-v1\/[^/]+\/entries\/[^/]+\.json$/.test(path), false, 'Final response fetched a full plan body.'); return read(path);
  };
  await assert.rejects(f.registry.finalizeMemberPlanParticipant(f.accounts.bob, 'read', f.input(), handle), error => error.code === 'GROUP_CONTENT_CONFLICT');
});

test('a capacity-rejected 33rd opt-in still completes recipient account cleanup without changing the full plan or earlier owned data', { timeout: 10000 }, async t => {
  const f = await fixture(); await f.change('allow'); await f.change('invite', 1); await f.change('allow', 0, 'carol');
  const extra = [];
  for (let index = 0; index < 31; index++) {
    const subject = `capacity_person_${index}`, account = await f.history.ensureAccount(subject);
    await f.competitions.joinPod(account, f.invite.token, { displayName: `Capacity person ${index}` });
    const scope = await f.competitions.readScope('pod', f.pod.id), member = f.competitions.member(scope, await f.competitions.identity(account));
    const input = { podId: f.pod.id, planId: f.plan.id, memberId: member.id, planRevision: 1,
      hostEpoch: f.input().hostEpoch, memberEpoch: member.membershipRevision ?? 0, operation: 'allow', expectedVersion: 0, requestId: `capacity_allow_${index}` };
    extra.push({ subject, account, input });
    if (index < 30) await f.registry.changePlanParticipant(input, f.found.placement, account);
  }
  const bodyPath = [...f.store.values.keys()].find(path => /^pod-group-v1\/[^/]+\/entries\/[^/]+\.json$/.test(path));
  const before = structuredClone(f.store.values.get(bodyPath)), rejected = extra.at(-1);
  await assert.rejects(f.registry.changePlanParticipant(rejected.input, f.found.placement, rejected.account), error => error.code === 'GROUP_CONTENT_LIMIT');
  assert.deepEqual(f.store.values.get(bodyPath), before);
  const { server } = createRealtimeServer({ appEnv: 'staging', autoRecoverRooms: false, accountHistory: f.history,
    competitionStore: f.store, competitions: f.competitions, competitionEraser: f.competitions,
    podContentPrivacy: { registry: f.registry, setups: new TrackerSetupStore({ store: f.store, authorize: () => false }) },
    accountVerifier: { verify: async token => ({ providerSubject: token }) } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/account`, { method: 'DELETE', headers: {
    authorization: `Bearer ${rejected.subject}`, 'content-type': 'application/json' },
    body: JSON.stringify({ deletionId: randomUUID(), targetAccountId: rejected.account }) });
  assert.equal(response.status, 204, await response.text());
  assert.equal(await f.history.existingAccount(rejected.subject), null); assert.deepEqual(f.store.values.get(bodyPath), before);
  assert.equal((await f.exported('bob'))[0].state, 'available');
  assert.deepEqual((await f.exported('alice'))[0].invitations, [{ memberId: f.members.bob.id, planRevision: 1 }]);
  assert.equal((await f.registry.resolvePublished(f.pod.id, f.plan.id)).entry.revision, 1);
  await assert.rejects(f.owned.exportPage(rejected.subject, rejected.account), safe(409));
});

test('organizer export filters a canonical plan removed during its final recipient invitation observation', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.change('allow'); await f.change('invite', 1);
  const held = holdOnce(PodGroupStore.prototype, 'isPlanParticipantRetained', () => true, true); t.after(() => { held.release(); held.restore(); });
  const running = f.exported('alice'); await held.entered;
  await f.service.remove('alice', f.accounts.alice, { podId: f.pod.id, id: f.plan.id });
  const read = f.store.read.bind(f.store); f.store.read = async path => {
    assert.equal(/^pod-group-v1\/[^/]+\/entries\/[^/]+\.json$/.test(path), false, 'Late plan filter fetched a full body.'); return read(path);
  };
  held.release(); assert.deepEqual(await running, []);
});

test('participation final receipt observes a plan edit during its final recipient enrollment-head observation', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.change('allow');
  const raw = await f.registry.readPlanParticipant(f.input(), f.found.placement);
  const handle = f.registry.prepareMemberPlanParticipant(f.accounts.bob, 'read', f.input(), f.found.placement, raw);
  const recipientHead = `pod-group-registry-v1/author_${createHash('sha256').update(JSON.stringify(f.accounts.bob)).digest('hex')}/head.json`;
  const held = holdOnce(f.store, 'read', path => path === recipientHead, true);
  t.after(() => { held.release(); held.restore(); });
  const running = f.registry.finalizeMemberPlanParticipant(f.accounts.bob, 'read', f.input(), handle);
  const rejected = assert.rejects(running, error => error.code === 'GROUP_CONTENT_CONFLICT'); await held.entered;
  await f.service.reviseOwnById('alice', f.accounts.alice, { podId: f.pod.id, id: f.plan.id, requestId: 'privacy_late_revision', expectedRevision: 1,
    content: { ...f.plan.content, title: 'Corrected plan after enrollment wait' } });
  const read = f.store.read.bind(f.store); f.store.read = async path => {
    assert.equal(/^pod-group-v1\/[^/]+\/entries\/[^/]+\.json$/.test(path), false, 'Final receipt fetched a full body.'); return read(path);
  };
  held.release(); await rejected;
});
