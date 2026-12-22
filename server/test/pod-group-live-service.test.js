import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions, digest } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { PodGroupService } from '../src/pod-group-service.js';

class LiveStore extends MemoryAccountHistoryStore {
  reads = [];
  async read(path) { this.reads.push(path); return structuredClone(await super.read(path)); }
  async write(path, value) { return super.write(path, structuredClone(value)); }
  async update(path, change) {
    const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current));
    const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next);
  }
  async page() { assert.fail('Live authorization and exact entry projection must not scan history.'); }
}
const safe = status => error => error?.status === status && !String(error.message).includes('PRIVATE');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function holdOnce(object, method, matches = () => true, after = false) {
  const original = object[method].bind(object), entered = deferred(), released = deferred(); let held = false;
  object[method] = async (...args) => {
    if (held || !matches(...args)) return original(...args);
    held = true; const result = after ? await original(...args) : undefined;
    entered.resolve(); await released.promise; return after ? result : original(...args);
  };
  return { entered: entered.promise, release: () => released.resolve(), restore: () => { object[method] = original; } };
}
async function fixture() {
  const store = new LiveStore(); let accountSequence = 0, podSequence = 0;
  const history = new AccountHistory({ store, createId: () => `live_account${++accountSequence}` }), accounts = {};
  for (const subject of ['alice', 'bob', 'carol', 'stranger']) accounts[subject] = await history.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store, now: () => 1000 });
  const competitions = new Competitions({ store, now: () => 1000, createId: () => `live_pod${++podSequence}`, podContentEraser: registry });
  const pod = await competitions.createPod(accounts.alice, { name: 'Live Pod', displayName: 'Alice' });
  const invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  for (const subject of ['bob', 'carol']) await competitions.joinPod(accounts[subject], invite.token, { displayName: subject });
  const point = new PodGroupStore({ store, now: () => 1000 }), service = new PodGroupService({ accountHistory: history, competitions, registry });
  const scope = (subject, request, kind = 'message', parentId) => ({ podId: pod.id, ownerId: accounts[subject], createRequestId: request, kind,
    ...(parentId === undefined ? {} : { parentId }) });
  const create = async (kind = 'message', subject = 'alice', parentId) => {
    const content = kind === 'meetup' ? { title: 'Meetup', startsAt: 2000, timeZone: 'UTC', status: 'scheduled', place: { kind: 'remote', label: 'Remote' } } : { text: `PRIVATE_${kind}` };
    return (await service[kind === 'post' || kind === 'comment' ? 'createFeed' : 'create'](subject, accounts[subject], {
      podId: pod.id, kind, createRequestId: `live_create_${kind}`, content, ...(parentId === undefined ? {} : { parentId }),
    })).data.entry;
  };
  return { store, history, accounts, competitions, registry, point, service, pod, invite, scope, create,
    authorization: (subject = 'bob', surface = 'conversation', parentId) => service.authorizeLive(subject, accounts[subject], {
      podId: pod.id, surface, ...(parentId === undefined ? {} : { parentId }),
    }),
    live: (entry, subject = 'bob', extra = {}) => service.liveEntry(subject, accounts[subject], {
      podId: pod.id, surface: ['post', 'comment'].includes(entry.kind) ? 'feed' : 'conversation', kind: entry.kind, id: entry.id,
      ...(entry.parentId === undefined ? {} : { parentId: entry.parentId }), ...extra,
    }),
    leave: subject => competitions.podMemberAction(accounts[subject], pod.id, { action: 'leave' }) };
}

test('joining Discussions reads only this viewer’s directory rows and still denies a closed binding', async () => {
  const f = await fixture();
  const key = digest(f.accounts.bob);
  const paths = ['accounts', 'closed'].map(field => 'competitions/directory/' + field + '/' + key + '.json');
  f.store.reads = [];
  assert.equal((await f.authorization('bob', 'discussions')).data.podId, f.pod.id);
  const reads = f.store.reads.filter(path => path.startsWith('competitions/directory'));
  assert.deepEqual(reads, Array(5).fill(paths).flat());
  // A stale binding alone never overrides the closure marker.
  await f.store.write(paths[1], true);
  await assert.rejects(f.authorization('bob', 'discussions'), safe(403));
});

test('a closure racing a Discussions viewer lookup overrides a previously read identity', async () => {
  const f = await fixture();
  const key = digest(f.accounts.bob);
  const path = 'competitions/directory/closed/' + key + '.json';
  const read = f.store.read.bind(f.store);
  f.store.read = async key => {
    if (key === path) await f.competitions.eraseAccount(f.accounts.bob);
    return read(key);
  };
  await assert.rejects(f.authorization('bob', 'discussions'), safe(403));
});

test('live authorization checks only current metadata without history body or alias acquisition', async () => {
  const f = await fixture(), parent = await f.create('post'); await f.create('message');
  const before = structuredClone(f.store.values); f.store.reads = [];
  f.competitions.name = () => assert.fail('Authorization acquired a name.');
  f.competitions.participantDirectory = () => assert.fail('Authorization acquired aliases.');
  for (const [surface, parentId] of [['conversation'], ['feed'], ['feed', parent.id]]) {
    assert.deepEqual(await f.authorization('bob', surface, parentId), { targetAccountId: f.accounts.bob, data: { podId: f.pod.id } });
  }
  assert.equal(f.store.reads.some(path => /\/(entries|bodies)\/|\/(entries|posts|comments)\.json$/.test(path)), false);
  assert.deepEqual(f.store.values, before);
});

test('live exact entries use ordinary per-viewer labels and actions for all four committed kinds', async () => {
  const f = await fixture(), parent = await f.create('post');
  for (const entry of [await f.create('message'), await f.create('meetup'), parent, await f.create('comment', 'carol', parent.id)]) {
    const result = await f.live(entry), mine = await f.live(entry, entry.kind === 'comment' ? 'carol' : 'alice');
    assert.equal(result.data.entry.id, entry.id); assert.equal(result.data.entry.kind, entry.kind);
    assert.deepEqual(result.data.entry.author, { label: entry.kind === 'comment' ? 'carol' : 'Alice' });
    assert.deepEqual(result.data.entry.actions, { edit: false, cancel: false, remove: false });
    assert.equal(mine.data.entry.isMine, true); assert.equal(mine.data.entry.actions.edit, true);
    assert.deepEqual(Object.keys(result.data).sort(), entry.kind === 'comment' ? ['entry', 'parentId', 'podId'] : ['entry', 'podId']);
    assert.equal(JSON.stringify(result).includes('ownerId'), false); assert.equal(JSON.stringify(result).includes('createRequestId'), false);
  }
  assert.equal((await f.live(await f.create('comment', 'carol', parent.id), 'alice')).data.entry.actions.remove, true);
});

test('live known ID projection excludes staged unknown removed foreign and mismatched-parent entries without scans', async () => {
  const f = await fixture(), parent = await f.create('post'), child = await f.create('comment', 'carol', parent.id);
  const staged = await f.registry.stage(f.scope('alice', 'live_staged'), { text: 'PRIVATE_STAGED' });
  await assert.rejects(f.live({ ...staged, kind: 'message' }), safe(404));
  await assert.rejects(f.live({ kind: 'message', id: 'message_' + '0'.repeat(64) }), safe(404));
  await assert.rejects(f.live(child, 'bob', { parentId: 'post_' + '0'.repeat(64) }), safe(503));
  await assert.rejects(f.live(parent, 'bob', { podId: 'pod_foreign' }), safe(404));
  await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, id: parent.id });
  await assert.rejects(f.live(parent), safe(404));
  assert.equal((await f.live(child)).data.entry.id, child.id);
  assert.deepEqual(await f.authorization('bob', 'feed', parent.id), { targetAccountId: f.accounts.bob, data: { podId: f.pod.id } });
});

test('live inputs bind exact surface kind ID and parent and never create or retarget an account', async () => {
  const f = await fixture(), parent = await f.create('post'), before = structuredClone(f.store.values);
  const value = { podId: f.pod.id, surface: 'feed', kind: 'post', id: parent.id };
  for (const input of [{ ...value, surface: 'conversation' }, { ...value, kind: 'comment' }, { ...value, parentId: parent.id }, { ...value, extra: true }, { ...value, surface: undefined }]) {
    await assert.rejects(f.service.liveEntry('bob', f.accounts.bob, input), safe(400));
  }
  for (const input of [{ podId: f.pod.id, surface: 'conversation', parentId: parent.id }, { podId: f.pod.id, surface: 'feed', parentId: undefined }, { podId: f.pod.id, surface: 'feed', id: parent.id }]) {
    await assert.rejects(f.service.authorizeLive('bob', f.accounts.bob, input), safe(400));
  }
  await assert.rejects(f.service.authorizeLive('bob', undefined, { podId: f.pod.id, surface: 'feed' }), { code: 'ACCOUNT_TARGET_REQUIRED' });
  await assert.rejects(f.service.authorizeLive('bob', f.accounts.alice, { podId: f.pod.id, surface: 'feed' }), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(f.authorization('stranger'), safe(403));
  await assert.rejects(f.service.authorizeLive('unregistered', f.accounts.bob, { podId: f.pod.id, surface: 'feed' }), safe(409));
  assert.deepEqual(f.store.values, before);
});

for (const loss of ['entry', 'author', 'member', 'account']) {
  test(`live exact row rechecks ${loss} loss after the final account wait without new payload or names`, { timeout: 5000 }, async t => {
    const f = await fixture(), entry = await f.create('message'); let reads = 0;
    const held = holdOnce(f.history, 'isAccountAvailable', () => ++reads === 2, true); t.after(() => { held.release(); held.restore(); });
    const running = f.live(entry), rejected = assert.rejects(running, safe(loss === 'member' ? 403 : loss === 'account' ? 409 : 404));
    await held.entered;
    if (loss === 'entry') await f.point.erase(f.scope('alice', 'live_create_message'));
    if (loss === 'author') await f.registry.closeAuthor(f.accounts.alice);
    if (loss === 'member') await f.leave('bob');
    if (loss === 'account') { await f.history.deleteAccount('bob'); await f.history.ensureAccount('bob'); }
    const read = f.store.read.bind(f.store); f.store.read = async path => { assert.equal(/\/(entries|bodies)\//.test(path), false, 'Final live gate acquired payload.'); return read(path); };
    f.competitions.name = () => assert.fail('Final live gate acquired a name.'); f.competitions.participantDirectory = () => assert.fail('Final live gate acquired aliases.');
    held.release(); await rejected;
  });
}

test('live metadata authorization rechecks requester leave after final account waits', { timeout: 5000 }, async t => {
  const f = await fixture(); let reads = 0;
  const held = holdOnce(f.history, 'isAccountAvailable', () => ++reads === 2, true); t.after(() => { held.release(); held.restore(); });
  const running = f.authorization(), rejected = assert.rejects(running, safe(403)); await held.entered; await f.leave('bob'); held.release(); await rejected;
});

for (const boundary of ['projection', 'finalization']) {
  for (const purpose of ['authorization', 'entry']) {
    test(`live ${purpose} receipt binds its exact context at ${boundary} and consumes a rejected substitution`, async () => {
      const f = await fixture(), first = await f.create('message'), second = await f.create('post');
      const expected = { podId: f.pod.id, surface: 'conversation', ...(purpose === 'entry' ? { kind: first.kind, id: first.id } : {}) };
      const wrong = { podId: f.pod.id, surface: 'feed', ...(purpose === 'entry' ? { kind: second.kind, id: second.id } : { parentId: second.id }) };
      const operation = purpose === 'entry' ? 'prepareMemberLiveEntry' : 'prepareMemberLiveAuthorization', label = purpose === 'entry' ? 'live-entry' : 'live-authorize';
      const prepare = f.registry[operation].bind(f.registry), project = f.registry.projectMemberAuthors.bind(f.registry);
      const raw = await prepare(f.accounts.bob, wrong);
      const handle = boundary === 'projection' ? raw : await project(f.accounts.bob, f.pod.id, label, raw,
        owners => new Map(owners.map(owner => [owner, { identityId: null, participantId: null, label: null }])), wrong.parentId, JSON.stringify(wrong));
      if (boundary === 'projection') f.registry[operation] = async () => handle;
      else f.registry.projectMemberAuthors = async (...args) => { await project(...args); return handle; };
      await assert.rejects(f.service[purpose === 'entry' ? 'liveEntry' : 'authorizeLive']('bob', f.accounts.bob, expected), safe(400));
      await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, label, handle,
        boundary === 'projection' ? undefined : () => new Map(), wrong.parentId, JSON.stringify(wrong)), safe(400));
    });
  }
}

test('live row uses a freshly observed requester role after final account waits', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = await f.create('message', 'carol'); let reads = 0;
  const scope = await f.competitions.readScope('pod', f.pod.id), identity = await f.competitions.identity(f.accounts.bob);
  const member = f.competitions.member(scope, identity);
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: member.id, enabled: true });
  const held = holdOnce(f.history, 'isAccountAvailable', () => ++reads === 2, true); t.after(() => { held.release(); held.restore(); });
  const running = f.live(entry); await held.entered;
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: member.id, enabled: false });
  held.release(); assert.equal((await running).data.entry.actions.remove, false);
});

test('live requester identity loss during a late foreign identity wait denies the prepared row', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = await f.create('message'); let reads = 0;
  const held = holdOnce(f.competitions, 'identity', owner => owner === f.accounts.alice && ++reads === 2, true);
  t.after(() => { held.release(); held.restore(); });
  const running = f.live(entry), rejected = assert.rejects(running, safe(403)); await held.entered;
  await f.competitions.eraseAccount(f.accounts.bob); held.release(); await rejected;
});

for (const sourceFailure of [null, undefined, false, 0, 'PRIVATE_SOURCE']) {
  test(`live source failure ${String(sourceFailure)} keeps later account replacement precedence`, async () => {
    const f = await fixture(), entry = await f.create('message');
    f.registry.prepareMemberLiveEntry = async () => {
      await f.leave('bob'); await f.history.deleteAccount('bob'); await f.history.ensureAccount('bob'); throw sourceFailure;
    };
    await assert.rejects(f.live(entry), error => error.code === 'ACCOUNT_TARGET_CHANGED' && safe(409)(error));
  });
}

test('live access watchers use server-observed seat, account and Pod closure keys with no additional reads', async () => {
  const f = await fixture(), podId = f.pod.id, surface = 'discussions';
  const seat = (await f.competitions.getPod(f.accounts.bob, podId)).me;
  f.store.reads = [];
  const baseline = await f.authorization('bob', surface);
  const reads = f.store.reads;
  f.store.reads = [];
  const observed = new Set();
  const result = await f.service.authorizeLive('bob', f.accounts.bob, { podId, surface }, {
    watchAccess(store, keys) {
      assert.equal(store, keys.includes(podId + '/' + seat) ? f.competitions.store : f.store);
      for (const key of keys) observed.add(key);
    },
  });
  assert.deepEqual(result, baseline);
  assert.deepEqual(observed, new Set([f.accounts.bob, podId + '/' + seat, podId]));
  assert.deepEqual(f.store.reads, reads);
});
