import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

// Test-only native-shape adapter: production MemoryAccountHistoryStore has no
// page method. Each page reads at most the requested physical rows, not a fill.
class MemoryStore extends MemoryAccountHistoryStore {
  pages = [];
  async read(path) { return structuredClone(await super.read(path)); }
  async write(path, value) { return super.write(path, structuredClone(value)); }
  async update(path, change) {
    const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current)); // A conditional adapter can retry callbacks.
    const next = change(current);
    this.values.set(path, structuredClone(next));
    return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    this.pages.push({ path, limit, cursor, direction });
    let entries;
    if (path.endsWith('/refs.json')) {
      const bucket = this.values.get(path.slice(0, -10) + '.json');
      entries = Object.entries(bucket?.refs || {});
    } else {
      const prefix = path.slice(0, -5) + '/';
      entries = [...this.values].filter(([key, value]) => key.startsWith(prefix) && value !== null)
        .map(([key, value]) => [key.slice(prefix.length, -5), value]);
    }
    const sign = direction === 'asc' ? 1 : -1;
    const rows = entries.sort(([a], [b]) => sign * (a < b ? -1 : a > b ? 1 : 0))
      .filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })),
      nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const meetup = (title = 'Friday Commander') => ({ title, startsAt: 1_900_000_000_000,
  timeZone: 'America/Los_Angeles', place: { kind: 'public-venue', label: 'Local game shop' }, status: 'scheduled' });
const input = (podId, request = 'create_0001', text = 'Hello Pod') => ({ podId, kind: 'message', createRequestId: request, content: { text } });
const keys = ['content', 'createdAt', 'id', 'isMine', 'kind', 'revision', 'updatedAt'];
const unavailable = error => error?.status === 503 && error.code === 'GROUP_SERVICE_UNAVAILABLE'
  && !String(error.message).includes('PRIVATE');
const denied = error => error?.status === 403 && error.code === 'COMPETITION_ACCESS';
const changed = error => error?.status === 409 && error.code === 'ACCOUNT_TARGET_CHANGED';
const privateFree = value => assert.ok(!JSON.stringify(value).includes('PRIVATE'));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function holdOnce(object, method, matches = () => true, after = false) {
  const original = object[method].bind(object), entered = deferred(), released = deferred(); let held = false;
  object[method] = async (...args) => {
    if (held || !matches(...args)) return original(...args);
    held = true;
    const result = after ? await original(...args) : undefined;
    entered.resolve(); await released.promise;
    return after ? result : original(...args);
  };
  return { entered: entered.promise, release: () => released.resolve(), restore: () => { object[method] = original; } };
}
async function fixture() {
  const { PodGroupService } = await import('../src/pod-group-service.js');
  const store = new MemoryStore(); let accountSequence = 0, competitionSequence = 0, time = 1000;
  const accountHistory = new AccountHistory({ store, createId: () => `account${++accountSequence}` });
  const accounts = {};
  for (const subject of ['alice', 'bob', 'carol', 'stranger']) accounts[subject] = await accountHistory.ensureAccount(subject);
  const competitions = new Competitions({ store, now: () => time, createId: () => `group${++competitionSequence}` });
  const pod = await competitions.createPod(accounts.alice, { name: 'Friday Pod', displayName: 'Alice' });
  const invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  await competitions.joinPod(accounts.bob, invite.token, { displayName: 'Bob' });
  await competitions.joinPod(accounts.carol, invite.token, { displayName: 'Carol' });
  const registry = new PodGroupRegistry({ store, now: () => time });
  const point = new PodGroupStore({ store, now: () => time });
  const service = new PodGroupService({ accountHistory, competitions, registry });
  const scope = (subject, request = 'create_0001', kind = 'message', podId = pod.id) => ({ podId,
    ownerId: accounts[subject], createRequestId: request, kind });
  return { store, accountHistory, accounts, competitions, pod, invite, registry, point, service, scope,
    tick: () => ++time,
    create: (subject, request = 'create_0001', text = 'Hello Pod') => service.create(subject, accounts[subject], input(pod.id, request, text)),
    history: (subject = 'alice', options = {}) => service.history(subject, accounts[subject], { podId: pod.id, ...options }),
    leave: subject => competitions.podMemberAction(accounts[subject], pod.id, { action: 'leave' }) };
}

test('two current members share canonical messages and meetups through a minimal private DTO', async () => {
  const f = await fixture();
  const opened = await f.service.open('alice', { podId: f.pod.id });
  assert.deepEqual(opened, { targetAccountId: f.accounts.alice, data: { podId: f.pod.id, entries: [], nextCursor: null } });
  const message = await f.create('alice');
  const plan = await f.service.create('bob', f.accounts.bob, { podId: f.pod.id, kind: 'meetup', createRequestId: 'meetup_0001', content: meetup() });
  assert.match(message.data.entry.id, /^message_[a-f0-9]{64}$/);
  assert.match(plan.data.entry.id, /^plan_[a-f0-9]{64}$/);
  assert.equal(message.targetAccountId, f.accounts.alice);
  assert.deepEqual(Object.keys(message.data.entry).sort(), keys);
  const page = await f.history('bob');
  assert.equal(page.data.entries.length, 2);
  assert.deepEqual(page.data.entries.map(row => row.id).sort(), [message.data.entry.id, plan.data.entry.id].sort());
  assert.equal(page.data.entries.find(row => row.kind === 'message').isMine, false);
  assert.equal(page.data.entries.find(row => row.kind === 'meetup').isMine, true);
  for (const row of page.data.entries) assert.deepEqual(Object.keys(row).sort(), keys);
  const encoded = JSON.stringify(page.data);
  for (const secret of [f.accounts.alice, f.accounts.bob, 'createRequestId', 'ownerId', 'identityId', 'bodyDigest', 'lastRequestId', 'requests']) assert.ok(!encoded.includes(secret));
  page.data.entries[0].content.text = 'local mutation';
  assert.ok(!(await f.history()).data.entries.some(row => row.content.text === 'local mutation'));
});

test('strangers, guests and former members cannot read or send; denial creates no profile or identity', async () => {
  const f = await fixture(); await f.create('alice');
  const before = structuredClone([...f.store.values]);
  await assert.rejects(f.service.open('stranger', { podId: f.pod.id }), denied);
  await assert.rejects(f.service.open('unknown-subject', { podId: f.pod.id }), changed);
  await assert.rejects(f.service.open('', { podId: f.pod.id }), error => error.status === 400);
  assert.deepEqual([...f.store.values], before);
  await f.leave('bob');
  for (const action of [() => f.history('bob'), () => f.create('bob')]) await assert.rejects(action(), denied);
  const carol = (await f.competitions.getPod(f.accounts.alice, f.pod.id)).members.find(row => row.name === 'Carol');
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'remove', targetId: carol.id });
  for (const action of [() => f.history('carol'), () => f.create('carol')]) await assert.rejects(action(), denied);
});

test('continuations require the captured target and a recreated profile never inherits an old draft', async () => {
  const f = await fixture();
  await assert.rejects(f.service.create('alice', undefined, input(f.pod.id)), { code: 'ACCOUNT_TARGET_REQUIRED' });
  await assert.rejects(f.service.history('alice', undefined, { podId: f.pod.id }), { code: 'ACCOUNT_TARGET_REQUIRED' });
  const old = f.accounts.alice;
  await f.accountHistory.deleteAccount('alice'); const replacement = await f.accountHistory.ensureAccount('alice');
  assert.notEqual(replacement, old);
  const before = structuredClone([...f.store.values]);
  await assert.rejects(f.service.create('alice', old, input(f.pod.id)), changed);
  await assert.rejects(f.service.history('alice', old, { podId: f.pod.id }), changed);
  assert.deepEqual([...f.store.values], before);
  await assert.rejects(f.service.open('alice', { podId: f.pod.id }), denied);
});

test('create and own revision detach the full input before the first account await', { timeout: 5000 }, async () => {
  const f = await fixture(), body = { podId: f.pod.id, kind: 'meetup', createRequestId: 'meetup_0001', content: meetup() };
  const first = holdOnce(f.accountHistory, 'existingAccount');
  const creating = f.service.create('alice', f.accounts.alice, body);
  await first.entered;
  body.podId = 'pod_changed'; body.createRequestId = 'changed_0001'; body.content.title = 'changed'; body.content.place.label = 'changed';
  first.release(); const created = await creating; first.restore();
  assert.equal(created.data.entry.content.title, 'Friday Commander');
  assert.equal(created.data.entry.content.place.label, 'Local game shop');
  const edit = { podId: f.pod.id, kind: 'meetup', createRequestId: 'meetup_0001', requestId: 'revise_0001', expectedRevision: 1, content: meetup('Saturday') };
  const second = holdOnce(f.accountHistory, 'existingAccount');
  const revising = f.service.reviseOwn('alice', f.accounts.alice, edit);
  await second.entered; edit.requestId = 'changed_0002'; edit.expectedRevision = 3; edit.content.title = 'changed';
  second.release(); const revised = await revising; second.restore();
  assert.equal(revised.data.entry.content.title, 'Saturday'); assert.equal(revised.data.entry.revision, 2);
});

test('a leave observed while stage is held prevents publication without erasing earlier authored content', { timeout: 5000 }, async () => {
  const f = await fixture(); await f.create('bob', 'prior_0001', 'Retained earlier post');
  const held = holdOnce(f.registry, 'stage', scope => scope.createRequestId === 'held_0001', true);
  const running = f.create('bob', 'held_0001', 'Not admitted to publication');
  const rejected = assert.rejects(running, denied);
  await held.entered;
  try { await f.leave('bob'); } finally { held.release(); }
  await rejected; held.restore();
  assert.equal(await f.point.readPublished(f.scope('bob', 'held_0001')), null);
  assert.equal((await f.history()).data.entries[0].content.text, 'Retained earlier post');
});

test('final membership loss suppresses held source success, private failure and falsy failure', { timeout: 10000 }, async () => {
  for (const outcome of ['success', new Error('PRIVATE_SOURCE'), undefined, null, false, 0, '']) {
    const f = await fixture(); await f.create('alice');
    const original = f.registry.history.bind(f.registry), entered = deferred(), release = deferred();
    f.registry.history = async (...args) => {
      const value = await original(...args); entered.resolve(); await release.promise;
      if (outcome !== 'success') throw outcome;
      return value;
    };
    const running = f.history('bob'); const rejected = assert.rejects(running, denied);
    await entered.promise;
    try { await f.leave('bob'); } finally { release.resolve(); }
    await rejected;
  }
});

test('a leave during final account observation is caught by the trailing membership check', { timeout: 5000 }, async () => {
  const f = await fixture(); await f.create('alice'); let reads = 0;
  const original = f.accountHistory.existingAccount.bind(f.accountHistory), entered = deferred(), release = deferred();
  f.accountHistory.existingAccount = async (...args) => {
    const result = await original(...args);
    if (++reads === 3) { entered.resolve(); await release.promise; }
    return result;
  };
  const running = f.history('bob'); const rejected = assert.rejects(running, denied);
  await entered.promise;
  try { await f.leave('bob'); } finally { release.resolve(); }
  await rejected;
});

test('final account loss takes precedence over source results and a later member denial', { timeout: 10000 }, async () => {
  for (const sourceFails of [false, true]) {
    const f = await fixture(); await f.create('alice');
    const original = f.registry.history.bind(f.registry), entered = deferred(), release = deferred();
    f.registry.history = async (...args) => {
      const result = await original(...args); entered.resolve(); await release.promise;
      if (sourceFails) throw new Error('PRIVATE_SOURCE');
      return result;
    };
    const running = f.history('bob'); const rejected = assert.rejects(running, changed);
    await entered.promise;
    try { await f.leave('bob'); await f.accountHistory.deleteAccount('bob'); await f.accountHistory.ensureAccount('bob'); }
    finally { release.resolve(); }
    await rejected;
  }
});

test('a closed or changed competition identity during the final scope wait suppresses every source outcome', { timeout: 10000 }, async () => {
  for (const variant of [
    { outcome: 'success', erase: true },
    { outcome: new Error('PRIVATE_SOURCE_FAILURE'), erase: true },
    { outcome: false, erase: true },
    { outcome: 'success', erase: false },
  ]) {
    const f = await fixture(); await f.create('alice', 'identity_0001', 'Retained member content');
    const source = f.registry.history.bind(f.registry);
    f.registry.history = async (...args) => {
      const result = await source(...args);
      if (variant.outcome !== 'success') throw variant.outcome;
      return result;
    };
    const canonicalIdentity = f.competitions.identity.bind(f.competitions);
    const replacement = await canonicalIdentity(f.accounts.alice); let changedIdentity = false;
    f.competitions.identity = async accountId => {
      const current = await canonicalIdentity(accountId);
      return changedIdentity && accountId === f.accounts.bob ? replacement : current;
    };
    let scopes = 0;
    const held = holdOnce(f.competitions, 'readScope', () => ++scopes === 3, true);
    const running = f.history('bob');
    const rejected = assert.rejects(running, error => { privateFree({ message: error?.message }); return denied(error); });
    await held.entered;
    try {
      if (variant.erase) {
        await f.competitions.eraseAccount(f.accounts.bob);
        await assert.rejects(canonicalIdentity(f.accounts.bob), denied);
      } else changedIdentity = true;
      assert.equal(await f.accountHistory.isAccountAvailable(f.accounts.bob), true);
    } finally { held.release(); }
    await rejected;
  }
});

test('competition identity closure between stage and publication prevents publish dispatch', { timeout: 5000 }, async () => {
  const f = await fixture(); let scopes = 0, published = 0;
  const held = holdOnce(f.competitions, 'readScope', () => ++scopes === 2, true);
  const originalPublish = f.registry.publish.bind(f.registry);
  f.registry.publish = async (...args) => { published++; return originalPublish(...args); };
  const running = f.create('bob', 'identity_0001', 'Staged content stays recoverable');
  const rejected = assert.rejects(running, denied);
  await held.entered;
  const bodyPath = [...f.store.values.keys()].find(path => path.includes('/entries/'));
  const staged = structuredClone(f.store.values.get(bodyPath));
  try {
    assert.equal(staged.state, 'staged'); assert.equal(staged.revision, 1);
    await f.competitions.eraseAccount(f.accounts.bob);
    await assert.rejects(f.competitions.identity(f.accounts.bob), denied);
    assert.equal(await f.accountHistory.isAccountAvailable(f.accounts.bob), true);
  } finally { held.release(); }
  await rejected;
  assert.equal(published, 0, 'A post-scope identity check must deny before dispatching publication.');
  assert.deepEqual(f.store.values.get(bodyPath), staged, 'Competition identity loss must not publish or erase the staged record.');
  assert.equal(await f.point.readPublished(f.scope('bob', 'identity_0001')), null);
});

test('lost publication ACK and exact retries recover one plan; edits and cancellation keep its identity', async () => {
  const f = await fixture(), create = { podId: f.pod.id, kind: 'meetup', createRequestId: 'meetup_0001', content: meetup() };
  const original = f.registry.publish.bind(f.registry); let lost = false;
  f.registry.publish = async (...args) => { const row = await original(...args); if (!lost) { lost = true; throw new Error('PRIVATE_LOST_ACK'); } return row; };
  await assert.rejects(f.service.create('alice', f.accounts.alice, create), unavailable);
  const first = await f.service.create('alice', f.accounts.alice, create);
  assert.deepEqual(await f.service.create('alice', f.accounts.alice, create), first);
  await assert.rejects(f.service.create('alice', f.accounts.alice, { ...create, content: meetup('Conflicting retry') }), { code: 'GROUP_CONTENT_CONFLICT' });
  const edit = { podId: f.pod.id, kind: 'meetup', createRequestId: create.createRequestId,
    requestId: 'revise_0001', expectedRevision: 1, content: meetup('Saturday') };
  const second = await f.service.reviseOwn('alice', f.accounts.alice, edit);
  assert.deepEqual(await f.service.reviseOwn('alice', f.accounts.alice, edit), second);
  const third = await f.service.reviseOwn('alice', f.accounts.alice, { ...edit, requestId: 'cancel_0001', expectedRevision: 2, content: { ...meetup('Saturday'), status: 'cancelled' } });
  assert.equal(third.data.entry.id, first.data.entry.id); assert.equal(third.data.entry.createdAt, first.data.entry.createdAt);
  assert.equal(third.data.entry.revision, 3); assert.equal(third.data.entry.content.status, 'cancelled');
  await assert.rejects(f.service.reviseOwn('alice', f.accounts.alice, edit), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal((await f.history('bob')).data.entries.length, 1);
});

test('an unpublished record cannot be revised after a lost stage ACK and exact create retry recovers it', async () => {
  const f = await fixture(), create = { podId: f.pod.id, kind: 'meetup', createRequestId: 'staged_0001', content: meetup() };
  const original = f.registry.stage.bind(f.registry); let lost = false, stagedId;
  f.registry.stage = async (...args) => {
    const staged = await original(...args); stagedId = staged.id;
    if (!lost) { lost = true; throw new Error('PRIVATE_LOST_STAGE_ACK'); }
    return staged;
  };
  await assert.rejects(f.service.create('alice', f.accounts.alice, create), unavailable);
  const bodyPath = [...f.store.values.keys()].find(path => path.includes('/entries/') && path.includes(stagedId));
  const staged = structuredClone(f.store.values.get(bodyPath));
  assert.equal(staged.state, 'staged'); assert.equal(staged.revision, 1);
  const edit = { podId: f.pod.id, kind: 'meetup', createRequestId: create.createRequestId,
    requestId: 'staged_edit_0001', expectedRevision: 1, content: meetup('Saturday') };
  await assert.rejects(f.service.reviseOwn('alice', f.accounts.alice, edit), { status: 404, code: 'GROUP_CONTENT_UNAVAILABLE' });
  assert.deepEqual(f.store.values.get(bodyPath), staged, 'Rejected unpublished revision must not change the staged record.');
  const published = await f.service.create('alice', f.accounts.alice, create);
  assert.equal(published.data.entry.id, stagedId); assert.equal(published.data.entry.revision, 1);
  assert.equal((await f.history('bob')).data.entries[0].id, stagedId);
  const revised = await f.service.reviseOwn('alice', f.accounts.alice, edit);
  assert.equal(revised.data.entry.id, stagedId); assert.equal(revised.data.entry.revision, 2);
  assert.equal(revised.data.entry.content.title, 'Saturday');
});

test('own revision denies access changes during the published guard on success and failure paths', { timeout: 10000 }, async () => {
  for (const change of ['leave', 'leave-private-failure', 'leave-falsy-failure', 'author-close', 'pod-close']) {
    const f = await fixture(); const created = await f.create('bob');
    const bodyPath = [...f.store.values.keys()].find(path => path.includes('/entries/') && path.includes(created.data.entry.id));
    const before = structuredClone(f.store.values.get(bodyPath));
    assert.equal(before.state, 'published'); assert.equal(before.revision, 1);
    const original = f.registry.readPublished.bind(f.registry), entered = deferred(), release = deferred(); let held = false;
    f.registry.readPublished = async (...args) => {
      const result = await original(...args);
      if (!held) {
        held = true; entered.resolve(); await release.promise;
        if (change === 'leave-private-failure') throw new Error('PRIVATE_PUBLISHED_GUARD');
        if (change === 'leave-falsy-failure') throw false;
      }
      return result;
    };
    const running = f.service.reviseOwn('bob', f.accounts.bob, { ...input(f.pod.id),
      requestId: 'guard_edit_0001', expectedRevision: 1, content: { text: 'Denied correction' } });
    const rejected = assert.rejects(running, change.startsWith('leave') ? denied
      : error => error.status === 409 && error.code === 'GROUP_REGISTRY_CLOSED');
    await entered.promise;
    try {
      if (change.startsWith('leave')) await f.leave('bob');
      else if (change === 'author-close') await f.registry.closeAuthor(f.accounts.bob);
      else await f.registry.closePod(f.pod.id);
    } finally { release.resolve(); }
    await rejected;
    assert.deepEqual(f.store.values.get(bodyPath), before, `${change} must preserve the published revision and retry evidence.`);
  }
});

test('own scope always derives author from captured account and rejects caller owner or permission fields', async () => {
  const f = await fixture(); const alice = await f.create('alice');
  await assert.rejects(f.service.reviseOwn('bob', f.accounts.bob, { ...input(f.pod.id), requestId: 'revise_0001', expectedRevision: 1, content: { text: 'Stolen edit' } }), error => [404, 409].includes(error.status));
  assert.equal((await f.history()).data.entries[0].id, alice.data.entry.id);
  assert.equal((await f.history()).data.entries[0].content.text, 'Hello Pod');
  const before = structuredClone([...f.store.values]);
  for (const extra of [{ ownerId: f.accounts.alice }, { memberId: f.pod.me }, { role: 'admin' }, { capture: true }]) {
    await assert.rejects(f.service.create('bob', f.accounts.bob, { ...input(f.pod.id, 'extra_0001'), ...extra }), error => error.status === 400);
  }
  assert.deepEqual([...f.store.values], before);
  const bob = await f.create('bob'); assert.notEqual(bob.data.entry.id, alice.data.entry.id);
});

test('bounded equal-time history traverses staged, erased and closed-author rows in both directions', async () => {
  const f = await fixture(), expected = [];
  for (let i = 0; i < 47; i++) {
    const subject = i % 11 === 0 ? 'bob' : 'alice', request = `history_${String(i).padStart(4, '0')}`, scope = f.scope(subject, request);
    const row = await f.registry.stage(scope, { text: `Row ${i}` });
    if (i % 7 !== 0) { await f.registry.publish(scope, 1); if (subject !== 'bob' && i !== 4) expected.push(row.id); }
    if (i === 4) await f.point.erase(scope);
  }
  await f.registry.closeAuthor(f.accounts.bob);
  for (const direction of ['asc', 'desc']) {
    const seen = []; let cursor = null, calls = 0;
    do {
      const before = f.store.pages.length;
      const result = await f.history('carol', { limit: 6, direction, cursor }); calls++;
      assert.equal(f.store.pages.length - before, 1, 'A member page must not refill after filtering.');
      assert.ok(result.data.entries.length <= 6); seen.push(...result.data.entries.map(row => row.id)); cursor = result.data.nextCursor;
      if (cursor) assert.match(cursor, /^pg1\./);
    } while (cursor);
    assert.equal(calls, 8); assert.deepEqual(seen, expected.sort().slice().sort((a, b) => direction === 'asc' ? a.localeCompare(b) : b.localeCompare(a)));
    assert.equal(new Set(seen).size, seen.length);
  }
  assert.ok(f.store.pages.every(page => page.limit <= 20));
});

test('an empty filtered page retains the physical cursor and rejects wrong Pod or direction reuse', async () => {
  const f = await fixture();
  for (let i = 0; i < 4; i++) {
    f.tick(); const scope = f.scope(i < 2 ? 'bob' : 'alice', `cursor_${String(i).padStart(4, '0')}`);
    await f.registry.stage(scope, { text: `Row ${i}` }); await f.registry.publish(scope, 1);
  }
  await f.registry.closeAuthor(f.accounts.bob);
  const first = await f.history('carol', { limit: 2 });
  assert.deepEqual(first.data.entries, []); assert.match(first.data.nextCursor, /^pg1\./);
  const second = await f.history('carol', { limit: 2, cursor: first.data.nextCursor });
  assert.deepEqual(second.data.entries.map(row => row.content.text), ['Row 2', 'Row 3']);
  assert.equal(second.data.nextCursor, null);
  await assert.rejects(f.history('carol', { cursor: first.data.nextCursor, direction: 'desc' }), { code: 'GROUP_CONTENT_INPUT' });
  const other = await f.competitions.createPod(f.accounts.carol, { name: 'Other Pod', displayName: 'Carol' });
  await assert.rejects(f.service.history('carol', f.accounts.carol, { podId: other.id, cursor: first.data.nextCursor }), { code: 'GROUP_CONTENT_INPUT' });
});

test('final candidate revalidation drops A when B payload waits across A closure and preserves C', { timeout: 5000 }, async () => {
  const f = await fixture();
  for (const [subject, text] of [['alice', 'A'], ['bob', 'B'], ['carol', 'C']]) { f.tick(); await f.create(subject, `race_${subject}_0001`, text); }
  const held = holdOnce(f.registry, 'readPublished', scope => scope.ownerId === f.accounts.bob, true);
  const running = f.history('carol'); await held.entered;
  try { await f.registry.closeAuthor(f.accounts.alice); } finally { held.release(); }
  const page = await running; held.restore();
  assert.deepEqual(page.data.entries.map(row => row.content.text), ['B', 'C']);
});

test('Pod closure rejects the entire composed page on held success and failure paths', { timeout: 10000 }, async () => {
  for (const fail of [false, true]) {
    const f = await fixture(); await f.create('alice');
    // Keep the actual registry/point page intact; hold physical page delivery.
    const page = f.store.page.bind(f.store), entered = deferred(), release = deferred(); let held = false;
    f.store.page = async (...args) => {
      const result = await page(...args);
      if (!held && args[0].endsWith('/entries.json')) { held = true; entered.resolve(); await release.promise; if (fail) throw new Error('PRIVATE_PAGE'); }
      return result;
    };
    const running = f.history('bob'); const rejected = assert.rejects(running, error => error.code === 'GROUP_REGISTRY_CLOSED');
    await entered.promise;
    try { await f.registry.closePod(f.pod.id); } finally { release.resolve(); }
    await rejected;
  }
});

test('malformed content or enrollment and dependency outages fail safely instead of returning empty history', async () => {
  for (const damage of ['body', 'registry', 'outage', 'falsy']) {
    const f = await fixture(); await f.create('alice');
    if (damage === 'body') {
      const path = [...f.store.values.keys()].find(path => path.includes('/entries/'));
      f.store.values.get(path).content.text = 'PRIVATE_TAMPER';
    } else if (damage === 'registry') {
      const path = [...f.store.values.keys()].find(path => path.includes('/author_') && path.endsWith('/head.json'));
      f.store.values.set(path, { corrupt: 'PRIVATE_REGISTRY' });
    } else f.registry.history = async () => { throw damage === 'outage' ? new Error('PRIVATE_OUTAGE') : false; };
    await assert.rejects(f.history('bob'), error => { assert.equal(error.status, 503); privateFree({ message: error.message }); return true; });
  }
});

test('new current members read retained contributions after their author leaves, while deleted Pods deny access', async () => {
  const f = await fixture(); await f.create('bob', 'retained_0001', 'Retained history'); await f.leave('bob');
  await f.competitions.joinPod(f.accounts.stranger, f.invite.token, { displayName: 'New member' });
  assert.equal((await f.history('stranger')).data.entries[0].content.text, 'Retained history');
  await f.competitions.deletePod(f.accounts.alice, f.pod.id, { confirmationName: f.pod.name });
  await assert.rejects(f.history('stranger'), { code: 'POD_DELETED' });
  await assert.rejects(f.create('alice', 'deleted_0001'), { code: 'POD_DELETED' });
});

test('independent localhost REST adapters share a canonical plan and observe source membership revocation', { timeout: 15000 }, async t => {
  const { PodGroupService } = await import('../src/pod-group-service.js');
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const writer = () => {
    const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    store.accessToken = async () => 'local-fixture-only'; return store;
  };
  const leftStore = writer(), rightStore = writer(); let sequence = 0;
  const leftHistory = new AccountHistory({ store: leftStore, createId: () => `native${++sequence}` });
  const rightHistory = new AccountHistory({ store: rightStore });
  const alice = await leftHistory.ensureAccount('alice'), bob = await rightHistory.ensureAccount('bob');
  const leftDomain = new Competitions({ store: leftStore, createId: () => `native${++sequence}` });
  const rightDomain = new Competitions({ store: rightStore, createId: () => `native${++sequence}` });
  const pod = await leftDomain.createPod(alice, { name: 'Native Pod', displayName: 'Alice' });
  const invite = await leftDomain.invite(alice, 'pod', pod.id);
  await rightDomain.joinPod(bob, invite.token, { displayName: 'Bob' });
  const left = new PodGroupService({ accountHistory: leftHistory, competitions: leftDomain, registry: new PodGroupRegistry({ store: leftStore, now: () => 1000 }) });
  const right = new PodGroupService({ accountHistory: rightHistory, competitions: rightDomain, registry: new PodGroupRegistry({ store: rightStore, now: () => 2000 }) });
  const create = { podId: pod.id, kind: 'meetup', createRequestId: 'native_0001', content: meetup() };
  const saved = await left.create('alice', alice, create);
  assert.deepEqual(await right.create('alice', alice, create), saved);
  const result = await right.history('bob', bob, { podId: pod.id, limit: 1 });
  assert.equal(result.data.entries.length, 1); assert.equal(result.data.entries[0].id, saved.data.entry.id);
  assert.equal(result.data.entries[0].isMine, false);
  assert.deepEqual(Object.keys(result.data.entries[0]).sort(), keys);
  const pages = database.calls.filter(call => call.path.endsWith('/entries.json'));
  assert.ok(pages.length > 0 && pages.every(call => call.query && call.returnedEntries <= 2));
  await rightDomain.podMemberAction(bob, pod.id, { action: 'leave' });
  await assert.rejects(left.history('bob', bob, { podId: pod.id }), denied);
  assert.equal((await left.history('alice', alice, { podId: pod.id })).data.entries.length, 1);
});
