import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from '../src/competition-values.js';
import { PodToPlayerContactStore } from '../src/pod-to-player-contact-store.js';
import { podToPlayerContactId, podToPlayerConsentReferences } from '../src/pod-to-player-contact-values.js';

const identity = () => ({ source: { kind: 'pod-to-player-handoff', podId: 'pod_source', memberId: 'member_host',
  identityId: 'identity_host', subjectKey: digest('acct_source'), direction: 'pod-to-player', hostIncarnation: 'a'.repeat(64),
  planId: 'plan_' + 'b'.repeat(64), planRevision: 1 }, recipient: { kind: 'account', accountId: 'acct_recipient', subjectKey: digest('acct_recipient') } });
const attempt = (changes = {}) => ({ privateLabel: 'Friday group', enabled: true, authority: 'c'.repeat(64), generation: 'd'.repeat(64),
  expectedVersion: 0, expectedGeneration: null, ...changes });
const pathFor = value => `pod-to-player-contacts-v1/${value.source.podId}/${podToPlayerContactId(value)}.json`;
class Store {
  values = new Map(); reads = []; writes = []; beforeRead = null; beforeUpdate = null; afterUpdate = null;
  async read(path) {
    this.reads.push(path);
    if (this.beforeRead) await this.beforeRead(path);
    if (this.values.has(path)) return structuredClone(this.values.get(path));
    const parts = path.replace(/\.json$/, '').split('/');
    for (let end = parts.length - 1; end > 0; end--) {
      const parent = parts.slice(0, end).join('/') + '.json';
      if (!this.values.has(parent)) continue;
      let value = this.values.get(parent);
      for (const part of parts.slice(end)) value = value?.[part];
      return structuredClone(value ?? null);
    }
    return null;
  }
  async update(path, change) {
    if (this.beforeUpdate) await this.beforeUpdate(path);
    const before = await this.read(path), once = change(structuredClone(before)), twice = change(structuredClone(before));
    assert.deepEqual(once, twice, 'CAS callbacks must be deterministic');
    this.writes.push(path); this.values.set(path, structuredClone(twice));
    if (this.afterUpdate) await this.afterUpdate(path);
    return structuredClone(twice);
  }
}
const fixture = () => { const store = new Store(); return { store, contacts: new PodToPlayerContactStore({ store }), value: identity() }; };
const save = (contacts, value, changes = {}, confirm = async () => true) => contacts.saveConsent(value, attempt(changes), confirm);

test('B2 trusted point preparation reads absent and disabled predecessors without writes', async () => {
  const { store, contacts, value } = fixture();
  assert.deepEqual(await contacts.prepareHandoff(value.source), { source: value.source, expectedVersion: 0, current: null });
  assert.deepEqual(await contacts.prepareConsent(value), { identity: value, expectedVersion: 0, expectedGeneration: null, current: null });
  assert.equal(store.writes.length, 0); assert.equal(store.values.size, 0);
  await save(contacts, value, { enabled: false }); store.writes = []; const before = structuredClone(store.values);
  const prepared = await contacts.prepareConsent(value);
  assert.equal(prepared.current.enabled, false); assert.equal(prepared.expectedVersion, 1); assert.equal(prepared.expectedGeneration, 'd'.repeat(64));
  const own = await contacts.readOwnConsent({ sourcePodId: value.source.podId, contactId: podToPlayerContactId(value) }, value.recipient.accountId);
  assert.deepEqual(own, prepared.current); assert.deepEqual(store.values, before); assert.equal(store.writes.length, 0);
  await assert.rejects(contacts.readOwnConsent({ sourcePodId: value.source.podId, contactId: podToPlayerContactId(value) }, 'acct_other'), { code: 'GROUP_CONTENT_UNAVAILABLE' });
});
test('B2 trusted point preparation captures identities before its first storage wait', async () => {
  const { store, contacts, value } = fixture(), original = structuredClone(value);
  store.beforeRead = async () => { store.beforeRead = null; value.source.podId = 'pod_changed'; value.recipient.accountId = 'acct_changed'; };
  const prepared = await contacts.prepareConsent(value);
  assert.deepEqual(prepared.identity, original); assert.equal(prepared.expectedVersion, 0); assert.equal(store.writes.length, 0);
});
test('B2 trusted point preparation rejects closed points and malformed own references without repair', async () => {
  const { store, contacts, value } = fixture();
  store.values.set(pathFor(value), { schemaVersion: 1, state: 'closed' }); const before = structuredClone(store.values);
  await assert.rejects(contacts.prepareConsent(value), { code: 'GROUP_REGISTRY_CLOSED' });
  await assert.rejects(contacts.readOwnConsent({ sourcePodId: value.source.podId, contactId: podToPlayerContactId(value) }, value.recipient.accountId), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  store.reads = [];
  await assert.rejects(contacts.readOwnConsent({ sourcePodId: value.source.podId, contactId: podToPlayerContactId(value), enabled: true }, value.recipient.accountId), { code: 'GROUP_CONTENT_INPUT' });
  assert.equal(store.reads.length, 0); assert.equal(store.writes.length, 0); assert.deepEqual(store.values, before);
});

test('consent captures before I/O, requires exact true acknowledgement, and callbacks stay outside CAS', async () => {
  const { store, contacts, value } = fixture(); let confirmations = 0;
  const frozen = attempt();
  store.beforeRead = async () => { store.beforeRead = null; value.recipient.accountId = 'acct_changed'; frozen.privateLabel = 'Changed'; };
  const saved = await contacts.saveConsent(value, frozen, async () => { confirmations++; return true; });
  assert.equal(saved.identity.recipient.accountId, 'acct_recipient'); assert.equal(saved.privateLabel, 'Friday group');
  assert.equal(saved.version, 1); assert.equal(confirmations, 1);
  for (const ack of [false, undefined, null, 0, '', {}, 1, 'true']) {
    await assert.rejects(save(contacts, identity(), {}, async () => ack), { code: 'GROUP_CONTENT_INPUT' });
  }
  assert.equal(store.writes.length, 1);
  for (const reason of [undefined, null, false, 0, '']) {
    let caught = false;
    try { await save(contacts, identity(), {}, async () => { throw reason; }); }
    catch (error) { caught = true; assert.equal(error, reason); }
    assert.equal(caught, true);
  }
});

test('invalid identity, predecessor or missing callback has zero storage I/O', async () => {
  const { store, contacts, value } = fixture();
  await assert.rejects(contacts.saveConsent(value, attempt(), undefined), { code: 'GROUP_CONTENT_INPUT' });
  await assert.rejects(save(contacts, value, { expectedVersion: 1 }), { code: 'GROUP_CONTENT_INPUT' });
  await assert.rejects(save(contacts, value, { extra: true }), { code: 'GROUP_CONTENT_INPUT' });
  await assert.rejects(save(contacts, { ...value, recipient: { ...value.recipient, profile: 'No' } }), { code: 'GROUP_CONTENT_INPUT' });
  assert.deepEqual([store.reads.length, store.writes.length], [0, 0]);
});

test('frozen lost-ACK replay works once; a newer commit fences a fresh old retry', async () => {
  const { store, contacts, value } = fixture(); let lost = false;
  store.afterUpdate = async () => { if (!lost) { lost = true; throw new Error('Synthetic lost ACK'); } };
  await assert.rejects(save(contacts, value), { code: 'GROUP_CONTENT_STORAGE' });
  const bytes = JSON.stringify(store.values.get(pathFor(value)));
  const recovered = new PodToPlayerContactStore({ store });
  assert.equal((await save(recovered, value)).version, 1);
  assert.equal(JSON.stringify(store.values.get(pathFor(value))), bytes);
  const newer = { expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'e'.repeat(64), enabled: false };
  assert.equal((await save(recovered, value, newer)).version, 2);
  const newerBytes = JSON.stringify(store.values.get(pathFor(value)));
  await assert.rejects(save(new PodToPlayerContactStore({ store }), value), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(JSON.stringify(store.values.get(pathFor(value))), newerBytes);
});

test('same-authority deliberate changes rotate in place; matching version still needs the exact predecessor generation', async () => {
  const { store, contacts, value } = fixture(); await save(contacts, value);
  await assert.rejects(save(contacts, value, { expectedVersion: 1, expectedGeneration: 'f'.repeat(64), generation: 'e'.repeat(64) }), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(save(contacts, value, { expectedVersion: 1, expectedGeneration: 'd'.repeat(64) }), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(save(contacts, value, { generation: 'f'.repeat(64) }), { code: 'GROUP_CONTENT_CONFLICT' });
  const second = { expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'e'.repeat(64), privateLabel: 'Renamed' };
  assert.equal((await save(contacts, value, second)).version, 2);
  const third = { expectedVersion: 2, expectedGeneration: 'e'.repeat(64), generation: 'f'.repeat(64) };
  assert.equal((await save(contacts, value, third)).version, 3);
  await assert.rejects(save(contacts, value), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(store.values.size, 1);
  const row = store.values.get(pathFor(value)); row.version = Number.MAX_SAFE_INTEGER;
  await assert.rejects(save(contacts, value, { expectedVersion: row.version, expectedGeneration: row.generation, generation: '1'.repeat(64) }), { code: 'GROUP_CONTENT_CONFLICT' });
});

test('preliminary value fence rejects intervening CAS changes; closed/corrupt rows deny before callback', async () => {
  const { store, contacts, value } = fixture(); await save(contacts, value);
  store.beforeUpdate = async () => {
    store.beforeUpdate = null;
    await save(new PodToPlayerContactStore({ store }), value, { expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'e'.repeat(64) });
  };
  await assert.rejects(save(contacts, value, { expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'f'.repeat(64) }), { code: 'GROUP_CONTENT_CONFLICT' });
  let confirmations = 0;
  for (const row of [{ schemaVersion: 1, state: 'closed' }, { state: 'active' }]) {
    store.values.set(pathFor(value), row);
    await assert.rejects(save(contacts, value, {}, async () => { confirmations++; return true; }));
  }
  assert.equal(confirmations, 0);
});

test('strict read denies stale/disabled/wrong-path consent; stable reference cleanup needs no private payload', async () => {
  const { store, contacts, value } = fixture(); await save(contacts, value);
  const key = podToPlayerContactId(value), refs = podToPlayerConsentReferences(value);
  assert.equal((await contacts.readConsent('pod_source', key, 'd'.repeat(64))).version, 1);
  await assert.rejects(contacts.readConsent('pod_source', key, 'e'.repeat(64)), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  await assert.rejects(contacts.readConsent('pod_other', key, 'd'.repeat(64)), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  await save(contacts, value, { expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'e'.repeat(64), enabled: false });
  await assert.rejects(contacts.readConsent('pod_source', key, 'e'.repeat(64)), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  const owned = await contacts.prepareOwnedConsent(refs.recipient, 'ref_' + '1'.repeat(64));
  assert.equal(owned.entry.enabled, false); assert.equal(owned.entry.privateLabel, 'Friday group');
  assert.deepEqual(owned.sender, refs.sender); assert.deepEqual(owned.recipient, refs.recipient);
  await assert.rejects(contacts.prepareOwnedConsent(refs.sender, 'ref_' + '1'.repeat(64)), { code: 'GROUP_CONTENT_INPUT' });
  for (const raw of [null, { corrupt: 'private' }]) {
    store.values.set(pathFor(value), raw);
    assert.deepEqual(await contacts.eraseConsent(refs.sender), { erased: true });
    assert.deepEqual(store.values.get(pathFor(value)), { schemaVersion: 1, state: 'closed' });
  }
  await assert.rejects(save(contacts, value), { code: 'GROUP_REGISTRY_CLOSED' });
});

test('retention observes sequential metadata only and short-circuits terminal state', async () => {
  const { store, contacts, value } = fixture(); await save(contacts, value);
  const ref = podToPlayerConsentReferences(value).recipient;
  const owned = await contacts.prepareOwnedConsent(ref, 'ref_' + '1'.repeat(64)); store.reads = [];
  assert.equal(await contacts.isConsentRetained(ref, owned), true);
  const base = pathFor(value).slice(0, -5);
  assert.deepEqual(store.reads, ['state', 'version', 'generation', 'authority', 'state'].map(field => `${base}/${field}.json`));
  await contacts.eraseConsent(ref); store.reads = [];
  assert.equal(await contacts.isConsentRetained(ref, owned), false);
  assert.deepEqual(store.reads, [`${base}/state.json`]);
});

test('mixed metadata across closure omits; persistent corruption and field failure remain failures', async () => {
  const { store, contacts, value } = fixture(); await save(contacts, value);
  const ref = podToPlayerConsentReferences(value).recipient, owned = await contacts.prepareOwnedConsent(ref, 'ref_' + '1'.repeat(64));
  const good = structuredClone(store.values.get(pathFor(value)));
  store.beforeRead = async path => { if (path.endsWith('/version.json')) store.values.set(pathFor(value), { schemaVersion: 1, state: 'closed' }); };
  assert.equal(await contacts.isConsentRetained(ref, owned), false);
  store.beforeRead = null; store.values.set(pathFor(value), { ...good, generation: null });
  await assert.rejects(contacts.isConsentRetained(ref, owned), { code: 'GROUP_CONTENT_STORAGE' });
  store.values.set(pathFor(value), good);
  const failure = Object.assign(new Error('Synthetic field read'), { code: 'SYNTHETIC_FIELD' }); let stateReads = 0;
  store.beforeRead = async path => {
    if (path.endsWith('/version.json')) throw failure;
    if (path.endsWith('/state.json') && ++stateReads === 2) throw new Error('Trailing state failure');
  };
  await assert.rejects(contacts.isConsentRetained(ref, owned), error => error === failure);
});

test('mid-tuple same-authority rotation may retain the earlier owned snapshot as specified', async () => {
  const { store, contacts, value } = fixture(); await save(contacts, value);
  const ref = podToPlayerConsentReferences(value).recipient, owned = await contacts.prepareOwnedConsent(ref, 'ref_' + '1'.repeat(64));
  store.beforeRead = async path => {
    if (!path.endsWith('/authority.json')) return;
    store.beforeRead = null;
    await save(contacts, value, { privateLabel: 'New label', expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'e'.repeat(64) });
  };
  assert.equal(await contacts.isConsentRetained(ref, owned), true);
  assert.equal(owned.entry.privateLabel, 'Friday group');
});
