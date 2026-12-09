import assert from 'node:assert/strict';
import test from 'node:test';
import { CompetitionControlStore } from '../src/competition-control-store.js';
import { CompetitionScopeStore } from '../src/competition-scope-store.js';
import { CompetitionIdentityStore } from '../src/competition-identity-store.js';
import { Competitions, scopePath } from '../src/competitions.js';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { digest } from '../src/competition-values.js';

class Store extends MemoryAccountHistoryStore {
  reads = []; writes = [];
  async read(path) { this.reads.push(path); await this.beforeRead?.(path); return structuredClone(await super.read(path)); }
  async update(path, change) { this.writes.push(path); return super.update(path, change); }
}
const id = 'pod_observation', headPath = `competitions-v2/groups/${id}/head.json`;
const metadataPath = `competitions-v2/groups/${id}/rows/metadata/group.json`;
const memberPath = `competitions-v2/groups/${id}/rows/members/member_host.json`;
const metadata = { id, kind: 'pod', name: 'Observed Pod', createdAt: 1 };
const member = { id: 'member_host', identityId: 'identity_host', kind: 'member', role: 'admin', status: 'active', joinedAt: 1 };
const unavailable = { status: 404, code: 'COMPETITION_NOT_FOUND' };
const corrupt = { status: 503, code: 'CONTROL_STORAGE_CONFLICT' };
const settling = () => ({ type: 'account', accountKey: digest('source'), identityId: 'identity_host', admissionRevision: 0, abortAfter: 30000,
  kind: 'pod', id, operationId: 'control_seed', version: 1, requestHash: 'a'.repeat(64), payloadHash: 'b'.repeat(64) });
async function fixture() {
  const store = new Store(), control = new CompetitionControlStore({ store });
  await control.begin('pod', id, { operationId: 'control_seed', baseVersion: 0, changes: [
    { section: 'metadata', key: 'group', value: metadata }, { section: 'members', key: member.id, value: member },
    { section: 'work', key: 'unrelated', value: { state: 'pending' } },
  ] });
  await control.resume('pod', id);
  const pending = async () => { await control.begin('pod', id, { operationId: 'control_pending', baseVersion: 1,
    changes: [{ section: 'metadata', key: 'group', value: { ...metadata, name: 'Pending Pod' } }] }); };
  return { store, control, pending, poison() {
    for (const method of ['resume', 'recover', 'register', 'begin', 'resolveAuthorization', 'finishAuthorization'])
      control[method] = () => { throw new Error(`Observation called ${method}`); };
    store.reads = []; store.writes = [];
  } };
}
async function unchanged(f, operation) {
  const before = structuredClone(f.store.values); f.poison();
  const result = await operation(); assert.equal(f.store.writes.length, 0); assert.deepEqual(f.store.values, before); return result;
}

test('committed control observation reads only metadata/members and does not help work', async () => {
  const f = await fixture(), result = await unchanged(f, () => f.control.observe('pod', id));
  assert.deepEqual(result, { kind: 'pod', id, version: 1, rows: { metadata: { group: metadata }, members: { [member.id]: member } } });
  assert.equal(f.store.reads.filter(path => path === headPath).length, 2);
  assert.deepEqual(new Set(f.store.reads), new Set([headPath, metadataPath, memberPath]));
});
for (const state of ['pending', 'settling', 'unavailable']) test(`valid ${state} control denies without any helping write`, async () => {
  const f = await fixture();
  if (state === 'pending') await f.pending(); else f.store.values.get(headPath)[state] = state === 'settling' ? settling() : true;
  await unchanged(f, () => assert.rejects(f.control.observe('pod', id), unavailable));
});
for (const state of ['pending', 'settling', 'unavailable']) test(`malformed ${state} control is corrupt rather than a recoverable absence`, async () => {
  const f = await fixture(); f.store.values.get(headPath)[state] = state === 'unavailable' ? 'yes' : { invalid: true };
  await unchanged(f, () => assert.rejects(f.control.observe('pod', id), corrupt));
});
for (const value of [null, { version: 2, json: '{}' }, { version: 1, json: 'null' }, { version: 1, json: '[]' }, { version: 1, json: 'broken' }])
test(`invalid committed member row ${JSON.stringify(value)} denies without writes`, async () => {
  const f = await fixture(); f.store.values.set(memberPath, value);
  await unchanged(f, () => assert.rejects(f.control.observe('pod', id), corrupt));
});
for (const state of ['pending', 'settling', 'unavailable', 'version', 'keys']) test(`control ${state} change at the final head cannot release an earlier view`, async () => {
  const f = await fixture(); let unstable;
  if (state === 'pending') {
    const stable = structuredClone(f.store.values.get(headPath)); await f.pending();
    unstable = structuredClone(f.store.values.get(headPath)); f.store.values.set(headPath, stable);
  } else {
    unstable = structuredClone(f.store.values.get(headPath));
    if (state === 'settling') unstable.settling = settling();
    else if (state === 'unavailable') unstable.unavailable = true;
    else if (state === 'version') unstable.version++;
    else unstable.keys.members.member_new = true;
  }
  let heads = 0; f.store.beforeRead = path => { if (path === headPath && ++heads === 2) f.store.values.set(headPath, structuredClone(unstable)); };
  f.poison(); await assert.rejects(f.control.observe('pod', id), unavailable); assert.equal(f.store.writes.length, 0);
});
test('a failed row read still settles all reads and observes the final head', async () => {
  const f = await fixture(); let heads = 0;
  f.store.beforeRead = path => { if (path === headPath) heads++; if (path === memberPath) throw new Error('fixture read failure'); };
  await unchanged(f, () => assert.rejects(f.control.observe('pod', id), corrupt)); assert.equal(heads, 2);
});
test('scope and domain observations use the committed observer without default reads', async () => {
  const f = await fixture(), scopes = new CompetitionScopeStore({ control: f.control });
  const domain = new Competitions({ store: f.store, scopeStore: scopes, identityStore: new CompetitionIdentityStore({ store: f.store }) });
  scopes.read = domain.readScope = () => { throw new Error('A helping scope read was used'); };
  const scope = await unchanged(f, () => domain.observeScope('pod', id));
  assert.equal(scope.id, id); assert.equal(scope.name, metadata.name); assert.deepEqual(scope.members, { [member.id]: member });
});
test('deleted legacy record never enters a partitioned fallback', async () => {
  const store = new Store(), deleted = { ...metadata, version: 1, deleted: { phase: 'pending' }, members: { [member.id]: member } };
  store.values.set(scopePath('pod', id), deleted);
  const domain = new Competitions({ store, identityStore: new CompetitionIdentityStore({ store }), scopeStore: { observe() { throw new Error('Deleted legacy fell through'); } } });
  const before = structuredClone(store.values);
  await assert.rejects(domain.observeScope('pod', id), { status: 404, code: 'POD_DELETED' });
  assert.deepEqual(store.values, before); assert.equal(store.writes.length, 0); assert.deepEqual(store.reads, [scopePath('pod', id)]);
});
test('default legacy observation leaves actual unfinished deletion cleanup untouched', async () => {
  const store = new Store(); let erasures = 0;
  const domain = new Competitions({ store, podContentEraser: { async erasePod() { erasures++; throw new Error('Cleanup must not run from an observation'); } } });
  const pod = await domain.createPod('source', { name: 'Deleted source', displayName: 'Source' });
  store.values.set(scopePath('pod', pod.id), { schemaVersion: 1, id: pod.id, kind: 'pod', deleted: true, deletedAt: 1000 });
  const before = structuredClone(store.values); store.writes = []; store.reads = [];
  await assert.rejects(domain.observeScope('pod', pod.id), { status: 404, code: 'POD_DELETED' });
  assert.equal(erasures, 0); assert.deepEqual(store.values, before); assert.equal(store.writes.length, 0);
  assert.deepEqual(store.reads, [scopePath('pod', pod.id)]);
  // Prove this is the configuration whose ordinary read really does help cleanup.
  await assert.rejects(domain.readScope('pod', pod.id), { code: 'POD_DELETION_UNAVAILABLE' }); assert.equal(erasures, 1);
});
test('ordinary control reads retain their existing helping behavior', async () => {
  const f = await fixture(); f.store.writes = []; assert.equal((await f.control.read('pod', id)).version, 1);
  assert.ok(f.store.writes.length > 0);
});
