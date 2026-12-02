import assert from 'node:assert/strict';
import test from 'node:test';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { PodGroupStore } from '../src/pod-group-store.js';

const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const scope = (request = 'create_0001', extra = {}) => ({ podId: 'pod_native', ownerId: 'acct_A', createRequestId: request, kind: 'message', ...extra });
const meetup = title => ({ title, startsAt: 1_900_000_000_000, timeZone: 'UTC', place: { kind: 'private-area', label: 'Westside' }, status: 'scheduled' });
async function fixture(t, options) {
  const database = await startCompetitionRestFixture(options); t.after(() => database.close());
  const writer = (fetchImpl = fetch) => {
    const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl });
    ledger.accessToken = async () => 'local-fixture-only';
    return ledger;
  };
  return { database, writer, store: (fetchImpl, now = () => 1000) => new PodGroupStore({ store: writer(fetchImpl), now }) };
}

test('independent native creates and concurrent corrections retain one canonical plan and one revision winner', { timeout: 10000 }, async t => {
  let armed = false, count = 0;
  const gate = deferred(); t.after(() => gate.release());
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (armed && path.includes('/entries/') && ++count <= 2) { if (count === 2) gate.release(); await gate.promise; }
  } });
  const left = f.store(), right = f.store(undefined, () => 2000), target = scope('plan_0001', { kind: 'meetup' });
  const [a, b] = await Promise.all([left.stage(target, meetup('Friday')), right.stage(target, meetup('Friday'))]);
  assert.deepEqual(a, b); await left.publish(target, 1);
  armed = true;
  const results = await Promise.allSettled([
    left.revise(target, { requestId: 'change_left', expectedRevision: 1, content: meetup('Saturday') }),
    right.revise(target, { requestId: 'change_right', expectedRevision: 1, content: meetup('Sunday') }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'GROUP_CONTENT_CONFLICT');
  assert.ok(f.database.conflicts > 0);
  const history = await right.history(target.podId);
  assert.equal(history.entries.length, 1); assert.equal(history.entries[0].id, a.id); assert.equal(history.entries[0].revision, 2);
});

for (const action of ['stage', 'publish', 'revise']) {
  test(`a held native ${action} PUT loses to point erasure and cannot resurrect content`, { timeout: 10000 }, async t => {
    const entered = deferred(), gate = deferred(); t.after(() => gate.release());
    let armed = false, held = false;
    const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
      if (armed && !held && path.includes('/entries/')) { held = true; entered.release(); await gate.promise; }
    } });
    const left = f.store(), right = f.store(), target = scope('plan_0001', { kind: 'meetup' });
    if (action !== 'stage') { await left.stage(target, meetup('Friday')); if (action === 'revise') await left.publish(target, 1); }
    armed = true;
    const running = action === 'stage' ? left.stage(target, meetup('Friday')) : action === 'publish' ? left.publish(target, 1)
      : left.revise(target, { requestId: 'change_0001', expectedRevision: 1, content: meetup('Saturday') });
    const rejected = assert.rejects(running, { code: 'GROUP_CONTENT_ERASED' });
    await entered.promise;
    try { await right.erase(target); } finally { gate.release(); }
    await rejected; assert.ok(f.database.conflicts > 0);
    assert.equal(await left.readPublished(target), null); assert.equal((await right.history(target.podId)).entries.length, 0);
    const all = f.database.read('pod-group-v1/pod_native.json');
    assert.ok(!JSON.stringify(all).includes('Friday')); assert.ok(!JSON.stringify(all).includes('Saturday'));
    assert.ok(!JSON.stringify(all).includes('bodyDigest'));
    await assert.rejects(left.stage(target, meetup('Friday')), { code: 'GROUP_CONTENT_ERASED' });
  });
}

test('native lost acknowledgements at every write phase recover without duplicates or revision replacement', { timeout: 20000 }, async t => {
  for (const phase of ['placement', 'stage', 'publish', 'revise', 'erase-locator', 'erase-body']) {
    const f = await fixture(t), target = scope(`create_${phase.replace('-', '_')}`), normal = f.store();
    if (!['placement', 'stage'].includes(phase)) { await normal.stage(target, { text: 'original' }); if (phase !== 'publish') await normal.publish(target, 1); }
    let lost = false;
    const store = f.store(async (url, options) => {
      const response = await fetch(url, options);
      const matches = ['placement', 'erase-locator'].includes(phase) ? new URL(url).pathname.includes('/locators/') : new URL(url).pathname.includes('/entries/');
      if (!lost && options?.method === 'PUT' && matches && response.ok) { lost = true; await response.arrayBuffer(); throw new Error('Synthetic lost acknowledgement'); }
      return response;
    });
    const action = () => phase.startsWith('erase') ? store.erase(target) : phase === 'publish' ? store.publish(target, 1)
      : phase === 'revise' ? store.revise(target, { requestId: 'change_0001', expectedRevision: 1, content: { text: 'corrected' } })
        : store.stage(target, { text: 'original' });
    await assert.rejects(action(), { code: 'GROUP_CONTENT_STORAGE' }); const recovered = await action();
    assert.equal(lost, true);
    const entries = f.database.read('pod-group-v1/pod_native/entries.json');
    assert.equal(Object.keys(entries).length, 1);
    if (phase.startsWith('erase')) assert.deepEqual(Object.values(entries)[0], { schemaVersion: 1, state: 'erased' });
    else assert.equal(recovered.revision, phase === 'revise' ? 2 : 1);
  }
});

test('native bounded history crosses equal-time/erased anchors without downloading a collection', { timeout: 20000 }, async t => {
  const f = await fixture(t), store = f.store(), rows = [];
  for (let i = 0; i < 26; i++) {
    const target = scope(`create_${String(i).padStart(4, '0')}`);
    const row = await store.stage(target, { text: `row ${i}` }); await store.publish(target, 1); rows.push({ target, row });
  }
  const first = await store.history('pod_native', { limit: 7 });
  const anchor = first.entries.at(-1), target = rows.find(item => item.row.id === anchor.id).target;
  await store.erase(target);
  const next = await store.history('pod_native', { limit: 7, cursor: first.nextCursor });
  assert.equal(next.entries.length, 7); assert.ok(!next.entries.some(row => first.entries.some(old => old.id === row.id)));
  const seen = [...first.entries.map(row => row.id), ...next.entries.map(row => row.id)]; let cursor = next.nextCursor;
  while (cursor) { const page = await store.history('pod_native', { limit: 7, cursor }); seen.push(...page.entries.map(row => row.id)); cursor = page.nextCursor; }
  assert.equal(seen.length, 26); assert.equal(new Set(seen).size, 26);
  const queries = f.database.calls.filter(call => call.query && call.path.endsWith('/entries.json'));
  assert.ok(queries.length >= 4); assert.ok(queries.every(call => call.returnedEntries <= 9));
  assert.ok(!f.database.calls.some(call => call.method === 'GET' && call.path.endsWith('/entries.json') && !call.query));
  const root = f.database.read('pod-group-v1/pod_native.json');
  assert.ok(Object.values(root.locators).every(locator => Object.keys(locator).sort().join() === 'key,schemaVersion,state'));
});

test('history and point reads suppress a held pre-erasure body snapshot after locator closure', { timeout: 10000 }, async t => {
  for (const action of ['history', 'read']) {
    const f = await fixture(t), target = scope(), normal = f.store();
    await normal.stage(target, { text: 'PRIVATE_BODY' }); await normal.publish(target, 1);
    const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
    const reader = f.store(async (url, options) => {
      const response = await fetch(url, options);
      if (!held && !options?.method && new URL(url).pathname.includes('/entries')) {
        held = true; const data = await response.json(); entered.release(); await gate.promise;
        return Response.json(data, { headers: response.headers });
      }
      return response;
    });
    const running = action === 'history' ? reader.history('pod_native') : reader.readPublished(target);
    await entered.promise;
    try { await normal.erase(target); } finally { gate.release(); }
    const result = await running;
    assert.ok(!JSON.stringify(result).includes('PRIVATE_BODY'));
    assert.equal(action === 'history' ? result.entries.length : result, action === 'history' ? 0 : null);
  }
});
