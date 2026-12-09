import assert from 'node:assert/strict';
import test from 'node:test';
import { Competitions, competitionStoreForEnvironment, scopePath } from '../src/competitions.js';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { CompetitionIdentityStore } from '../src/competition-identity-store.js';
import { CompetitionScopeStore } from '../src/competition-scope-store.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

async function fixture(t, mode, options = {}) {
  let store, identityStore, scopeStore, database, replay = false, callbackRuns = 0;
  if (mode === 'partitioned') {
    database = await startCompetitionRestFixture(options); t.after(() => database.close());
    const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    ledger.accessToken = async () => 'local-fixture-only';
    store = competitionStoreForEnvironment(ledger, 'qa');
    identityStore = new CompetitionIdentityStore({ store }); scopeStore = new CompetitionScopeStore({ identities: identityStore });
  } else store = new MemoryAccountHistoryStore();
  const adapter = mode === 'partitioned' ? store : { read: path => store.read(path), update: async (path, change) => {
    if (replay && path.startsWith('competitions/pods/')) { change(structuredClone(await store.read(path))); callbackRuns++; }
    return store.update(path, change);
  } };
  let sequence = 0;
  const domain = new Competitions({ store: adapter, identityStore, scopeStore, podOwnershipEnabled: true,
    now: () => 1000, createId: () => `representation${++sequence}` });
  const pod = await domain.createPod('source', { name: 'Original name', displayName: 'Source' });
  const actorIdentityId = await domain.identity('source');
  return { store, domain, pod, database, read: () => domain.readScope('pod', pod.id),
    rename: name => domain.podMemberAction('source', pod.id, { action: 'rename', name }),
    change: change => domain.changeScope('pod', pod.id, change, { actorIdentityId }),
    replay() { replay = true; }, callbackRuns: () => callbackRuns };
}
const revision = scope => Object.hasOwn(scope, 'representationRevision') ? scope.representationRevision : 0;

for (const mode of ['legacy', 'partitioned']) {
  test(`${mode}: new Pod starts with representation revision zero`, async t => {
    const f = await fixture(t, mode); assert.equal((await f.read()).representationRevision, 0);
  });
  test(`${mode}: rename away and back does not restore an old representation witness`, async t => {
    const f = await fixture(t, mode), before = await f.read();
    await f.rename('Changed name'); const changed = await f.read(); await f.rename('Original name'); const restored = await f.read();
    assert.equal(changed.name, 'Changed name'); assert.equal(restored.name, before.name);
    assert.equal(changed.representationRevision, 1); assert.equal(restored.representationRevision, 2);
    assert.equal(restored.version, before.version + 2);
  });
  test(`${mode}: equal cleaned name retains witness and existing audit/version behavior`, async t => {
    const f = await fixture(t, mode), before = await f.read(); await f.rename('  Original   name  '); const after = await f.read();
    assert.equal(after.name, before.name); assert.equal(revision(after), revision(before));
    assert.equal(after.version, before.version + 1); assert.equal(after.audit.length, before.audit.length + 1);
  });
  test(`${mode}: unrelated canonical control edits do not advance representation`, async t => {
    const f = await fixture(t, mode), before = await f.read(); await f.domain.invite('source', 'pod', f.pod.id); const after = await f.read();
    assert.equal(revision(after), revision(before)); assert.ok(after.version > before.version);
  });
  test(`${mode}: absent legacy witness starts at zero on the first effective rename`, async t => {
    const f = await fixture(t, mode); await f.change(scope => { delete scope.representationRevision; });
    await f.rename('Changed name'); assert.equal((await f.read()).representationRevision, 1);
  });
  for (const bad of [null, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) test(`${mode}: corrupt representation ${JSON.stringify(bad)} is not repaired by rename`, async t => {
    const f = await fixture(t, mode); await f.change(scope => { scope.representationRevision = bad; }); const before = await f.read();
    await assert.rejects(f.rename('Changed name'), { status: 503, code: 'POD_REPRESENTATION_UNAVAILABLE' });
    assert.deepEqual(await f.read(), before);
  });
  test(`${mode}: maximum witness cannot wrap on an effective rename`, async t => {
    const f = await fixture(t, mode); await f.change(scope => { scope.representationRevision = Number.MAX_SAFE_INTEGER; }); const before = await f.read();
    await assert.rejects(f.rename('Changed name'), { status: 503, code: 'POD_REPRESENTATION_UNAVAILABLE' });
    assert.deepEqual(await f.read(), before);
    await f.rename('Original name'); assert.equal((await f.read()).representationRevision, Number.MAX_SAFE_INTEGER);
  });
}

test('legacy conditional callback replay increments one accepted rename once', async t => {
  const f = await fixture(t, 'legacy'); f.replay(); await f.rename('Changed name');
  assert.ok(f.callbackRuns() > 0); assert.equal((await f.read()).representationRevision, 1);
  assert.equal((await f.store.read(scopePath('pod', f.pod.id))).name, 'Changed name');
});

test('partitioned real ETag conflict retries one rename without losing the stored witness', async t => {
  let armed = false, f, other, conflicts = 0;
  f = await fixture(t, 'partitioned', { beforeConditionalPut: async ({ path }) => {
    if (!armed || path !== `/qa/competitions-v2/groups/${f.pod.id}/head.json`) return;
    armed = false; conflicts++;
    await other.invite('source', 'pod', f.pod.id);
  } });
  const ledger = new FirebasePlaytestLedger({ databaseUrl: f.database.url, clientEmail: 'fixture', privateKey: 'fixture' });
  ledger.accessToken = async () => 'local-fixture-only';
  const store = competitionStoreForEnvironment(ledger, 'qa'), identities = new CompetitionIdentityStore({ store });
  other = new Competitions({ store, identityStore: identities, scopeStore: new CompetitionScopeStore({ identities }) });
  const metadata = () => JSON.parse(f.database.read(`/qa/competitions-v2/groups/${f.pod.id}/rows/metadata/group.json`).json);
  assert.equal(metadata().representationRevision, 0);
  await other.invite('source', 'pod', f.pod.id); assert.equal(metadata().representationRevision, 0);
  const initialConflicts = f.database.conflicts; armed = true; await f.rename('Changed name');
  assert.equal(conflicts, 1); assert.ok(f.database.conflicts > initialConflicts);
  assert.equal(metadata().name, 'Changed name'); assert.equal(metadata().representationRevision, 1);
  assert.equal((await f.read()).representationRevision, 1);
});
