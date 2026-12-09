import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from '../src/competition-values.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupOwnedExportService } from '../src/pod-group-owned-export-service.js';
import { podToPlayerContactId, podToPlayerConsentReferences, podToPlayerHandoffId } from '../src/pod-to-player-contact-values.js';

const identity = () => ({ source: { kind: 'pod-to-player-handoff', podId: 'pod_source', memberId: 'member_host',
  identityId: 'identity_host', subjectKey: digest('acct_source'), direction: 'pod-to-player', hostIncarnation: 'a'.repeat(64),
  planId: 'plan_' + 'b'.repeat(64), planRevision: 1 }, recipient: { kind: 'account', accountId: 'acct_recipient', subjectKey: digest('acct_recipient') } });
const attempt = (changes = {}) => ({ privateLabel: 'Friday group', enabled: true, authority: 'c'.repeat(64), generation: 'd'.repeat(64),
  expectedVersion: 0, expectedGeneration: null, ...changes });
const pointPath = value => `pod-to-player-contacts-v1/${value.source.podId}/${podToPlayerContactId(value)}.json`;
const policyRoot = owner => `author_${digest({ challengePolicy: digest(owner) })}`;
const headPath = key => `pod-group-registry-v1/${key}/head.json`;
class Store {
  values = new Map(); reads = []; writes = []; beforeRead = null; beforeUpdate = null; afterUpdate = null;
  async read(path) {
    this.reads.push(path); if (this.beforeRead) await this.beforeRead(path);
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
    const raw = await this.read(path), once = change(structuredClone(raw)), twice = change(structuredClone(raw));
    assert.deepEqual(once, twice, 'CAS callbacks must be deterministic');
    this.writes.push(path); this.values.set(path, structuredClone(twice));
    if (this.afterUpdate) await this.afterUpdate(path, twice);
    return structuredClone(twice);
  }
  async page(path, { cursor = null, limit, direction }) {
    assert.equal(direction, 'asc');
    const rows = Object.entries(await this.read(path) ?? {}).sort(([a], [b]) => a.localeCompare(b)).filter(([key]) => cursor === null || key > cursor);
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value })), nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const fixture = () => { const store = new Store(); return { store, registry: new PodGroupRegistry({ store }), value: identity() }; };
const save = (registry, value, changes = {}, confirm = async () => true) => registry.savePodToPlayerConsent(value, attempt(changes), confirm);

test('B2 trusted registry preparation observes absence without enrolling either account', async () => {
  const { store, registry, value } = fixture();
  assert.deepEqual(await registry.preparePodToPlayerHandoff(value.source), { source: value.source, expectedVersion: 0, current: null });
  assert.deepEqual(await registry.preparePodToPlayerConsent(value), { identity: value, expectedVersion: 0, expectedGeneration: null, current: null });
  assert.equal(await registry.assertAccountLifetimesAvailable(value.recipient.accountId), true);
  assert.equal(store.writes.length, 0); assert.equal(store.values.size, 0);
});
test('B2 trusted registry preparation reads retained handoff and disabled consent without changing bytes', async () => {
  const { store, registry, value } = fixture();
  await registry.mintPodToPlayerHandoff(value.source, { authority: 'c'.repeat(64), secret: 'a'.repeat(32), expectedVersion: 0 }, async () => {});
  await save(registry, value, { enabled: false }); store.writes = []; const before = structuredClone(store.values);
  const handoff = await registry.preparePodToPlayerHandoff(value.source), consent = await registry.preparePodToPlayerConsent(value);
  assert.equal(handoff.expectedVersion, 1); assert.equal(handoff.current.source.podId, value.source.podId);
  assert.equal(consent.expectedVersion, 1); assert.equal(consent.expectedGeneration, 'd'.repeat(64)); assert.equal(consent.current.enabled, false);
  const own = await registry.readOwnPodToPlayerConsent({ sourcePodId: value.source.podId, contactId: podToPlayerContactId(value) }, value.recipient.accountId);
  assert.deepEqual(own, consent.current); assert.equal(store.writes.length, 0); assert.deepEqual(store.values, before);
  await assert.rejects(registry.readOwnPodToPlayerConsent({ sourcePodId: value.source.podId, contactId: podToPlayerContactId(value) }, 'acct_other'), { code: 'GROUP_CONTENT_UNAVAILABLE' });
});
for (const type of ['ordinary', 'policy']) test(`B2 trusted registry account check denies ${type} closure without enrollment`, async () => {
  const { store, registry, value } = fixture(), account = value.recipient.accountId;
  const key = type === 'ordinary' ? `author_${digest(JSON.stringify(account))}` : policyRoot(account);
  store.values.set(headPath(key), { schemaVersion: 1, state: 'closed' }); const before = structuredClone(store.values);
  await assert.rejects(registry.assertAccountLifetimesAvailable(account), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.equal(store.writes.length, 0); assert.deepEqual(store.values, before);
});
for (let missing = 0; missing < 4; missing++) test(`B2 trusted registry preparation requires retained reference copy ${missing + 1}`, async () => {
  const { store, registry, value } = fixture(); await save(registry, value); const slots = [];
  for (const [path, row] of store.values) if (path.includes('/buckets/')) for (const [id, ref] of Object.entries(row.refs))
    if (ref.kind === 'pod-to-player-contact') slots.push({ path, row, id, ref });
  assert.equal(slots.length, 4);
  const slot = slots[missing], namespace = slot.path.split('/')[1];
  const peer = namespace.startsWith('author_') ? value.source.podId : policyRoot(slot.ref.role === 'sender' ? 'acct_source' : 'acct_recipient');
  slot.row.refs[slot.id] = { state: 'erased', peer, binding: digest({ namespace, id: slot.id, peer }) };
  const before = structuredClone(store.values); store.writes = [];
  await assert.rejects(registry.preparePodToPlayerConsent(value), { code: 'GROUP_REGISTRY_CLOSED' });
  await assert.rejects(registry.readOwnPodToPlayerConsent({ sourcePodId: value.source.podId, contactId: podToPlayerContactId(value) }, value.recipient.accountId), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.equal(store.writes.length, 0); assert.deepEqual(store.values, before);
});
test('B2 retained consent terminal checks catch sender reference erasure during recipient I/O with active heads', async () => {
  const { store, registry, value } = fixture(); await save(registry, value); store.writes = [];
  const slots = [...store.values].flatMap(([path, row]) => Object.entries(row.refs ?? {}).map(([id, ref]) => ({ path, row, id, ref })));
  const sender = slots.find(slot => slot.path.includes(`/${policyRoot('acct_source')}/`) && slot.ref.kind === 'pod-to-player-contact');
  const recipient = slots.find(slot => slot.path.includes(`/${policyRoot('acct_recipient')}/`) && slot.ref.kind === 'pod-to-player-contact');
  assert.ok(sender); assert.ok(recipient); let changed = false;
  store.beforeRead = async path => {
    if (path !== recipient.path || changed) return;
    changed = true;
    const namespace = policyRoot('acct_source'), peer = value.source.podId;
    sender.row.refs[sender.id] = { state: 'erased', peer, binding: digest({ namespace, id: sender.id, peer }) };
  };
  await assert.rejects(registry.preparePodToPlayerConsent(value), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.equal(changed, true); assert.equal(store.values.get(headPath(policyRoot('acct_source'))).state, 'active');
  assert.equal(store.values.get(headPath(policyRoot('acct_recipient'))).state, 'active'); assert.equal(store.writes.length, 0);
});
test('B2 retained consent terminal checks preserve recipient reference closure over later sender I/O failure', async () => {
  const { store, registry, value } = fixture(); await save(registry, value); store.writes = [];
  const recipient = [...store.values].flatMap(([path, row]) => Object.entries(row.refs ?? {}).map(([id, ref]) => ({ path, row, id, ref })))
    .find(slot => slot.path.includes(`/${policyRoot('acct_recipient')}/`) && slot.ref.kind === 'pod-to-player-contact');
  assert.ok(recipient); let observed = false, sourceFailed = false;
  store.beforeRead = async path => {
    if (path === recipient.path && !observed) {
      const namespace = policyRoot('acct_recipient'), peer = value.source.podId;
      recipient.row.refs[recipient.id] = { state: 'erased', peer, binding: digest({ namespace, id: recipient.id, peer }) };
      observed = true;
    } else if (observed && path === headPath(policyRoot('acct_source'))) { sourceFailed = true; throw new Error('Late source I/O failure'); }
  };
  await assert.rejects(registry.preparePodToPlayerConsent(value), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.equal(observed, true); assert.equal(sourceFailed, true); assert.equal(store.writes.length, 0);
});
test('B2 trusted registry preparation preserves observed recipient closure over later source read failure', async () => {
  const { store, registry, value } = fixture(); await save(registry, value); store.writes = [];
  let pointFailed = false, recipientObserved = false;
  store.beforeRead = async path => {
    if (path === pointPath(value)) { pointFailed = true; store.values.set(headPath(policyRoot('acct_recipient')), { schemaVersion: 1, state: 'closed' }); throw undefined; }
    if (pointFailed && path === headPath(policyRoot('acct_recipient'))) recipientObserved = true;
    if (recipientObserved && path === headPath(policyRoot('acct_source'))) throw new Error('Late source I/O failure');
  };
  await assert.rejects(registry.preparePodToPlayerConsent(value), { code: 'GROUP_REGISTRY_CLOSED' }); assert.equal(store.writes.length, 0);
});
test('B2 trusted registry preparation freezes copied identity before root observations', async () => {
  const { store, registry, value } = fixture(), expected = structuredClone(value);
  store.beforeRead = async () => { store.beforeRead = null; value.source.podId = 'pod_changed'; value.recipient.accountId = 'acct_changed'; };
  assert.deepEqual((await registry.preparePodToPlayerConsent(value)).identity, expected); assert.equal(store.writes.length, 0);
});
test('B2 trusted handoff preparation preserves point closure over a later root I/O failure', async () => {
  const { store, registry, value } = fixture();
  const path = `pod-to-player-handoffs-v1/${podToPlayerHandoffId(value.source)}.json`;
  store.values.set(path, { schemaVersion: 1, state: 'closed' }); let pointRead = false;
  store.beforeRead = async target => {
    if (target === path) pointRead = true;
    if (pointRead && target === headPath(policyRoot('acct_source'))) throw new Error('Late source read failure');
  };
  await assert.rejects(registry.preparePodToPlayerHandoff(value.source), { code: 'GROUP_REGISTRY_CLOSED' }); assert.equal(store.writes.length, 0);
});
async function drain(registry, method, target) {
  for (let step = 0; step < 600; step++) if ((await registry[method](target, { limit: 1 })).erased) return;
  assert.fail('Bounded cleanup must finish');
}
async function allRows(registry, owner) {
  const rows = []; let cursor = null;
  do { const page = await registry.finalizeOwnedExport(owner, await registry.prepareOwnedExport(owner, { limit: 20, cursor }));
    rows.push(...page.entries); cursor = page.nextCursor; } while (cursor !== null);
  return rows;
}
async function podRows(registry, podId) {
  const rows = []; let cursor = null;
  do { const page = await registry.listPod(podId, { limit: 20, cursor }); rows.push(...page.items); cursor = page.nextCursor; } while (cursor !== null);
  return rows;
}
async function consentBatch(registry, owner = 'acct_recipient') {
  const first = await registry.finalizeOwnedExport(owner, await registry.prepareOwnedExport(owner, { limit: 20 }));
  assert.equal(first.entries.length, 0); assert.ok(first.nextCursor);
  return registry.prepareOwnedExport(owner, { limit: 20, cursor: first.nextCursor });
}

test('consent enrolls both actual accounts and both same-source Pod roles before publication without recipient Pod identity', async () => {
  const { store, registry, value } = fixture(); let confirmations = 0;
  await save(registry, value, {}, async () => {
    confirmations++;
    assert.equal(store.values.has(pointPath(value)), false);
    assert.deepEqual([...store.values.keys()].filter(path => path.endsWith('/head.json')).sort(),
      [policyRoot('acct_source'), policyRoot('acct_recipient'), 'pod_source'].map(headPath).sort());
    assert.deepEqual((await podRows(registry, 'pod_source')).map(row => row.role).sort(), ['recipient', 'sender']);
    return true;
  });
  assert.equal(confirmations, 1);
  assert.ok(store.writes.every(path => path.startsWith('pod-group-registry-v1/') || path === pointPath(value)));
  const keys = [...store.values.keys()].sort();
  await save(registry, value, { expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'e'.repeat(64), enabled: false });
  await save(registry, value, { expectedVersion: 2, expectedGeneration: 'e'.repeat(64), generation: 'f'.repeat(64), privateLabel: 'New label' });
  assert.deepEqual([...store.values.keys()].sort(), keys);
  assert.equal((await podRows(registry, 'pod_source')).length, 2);
});

test('registry captures before first await and invalid/missing callback has zero I/O', async () => {
  const { store, registry, value } = fixture();
  await assert.rejects(registry.savePodToPlayerConsent(value, attempt()), { code: 'GROUP_REGISTRY_INPUT' });
  await assert.rejects(save(registry, value, { expectedVersion: 1 }), { code: 'GROUP_REGISTRY_INPUT' });
  assert.deepEqual([store.reads.length, store.writes.length], [0, 0]);
  const frozen = attempt();
  store.beforeRead = async () => { store.beforeRead = null; value.source.podId = 'pod_changed'; frozen.privateLabel = 'Changed'; };
  await registry.savePodToPlayerConsent(value, frozen, async () => true);
  assert.equal(store.values.get(pointPath(identity())).privateLabel, 'Friday group');
  assert.equal(store.values.has(headPath('pod_changed')), false);
});

test('callback and unknown-ACK failures still recheck lifetimes; observed closure supersedes either outcome', async () => {
  for (const phase of ['callback', 'unknown-ack']) {
    const { store, registry, value } = fixture();
    if (phase === 'unknown-ack') store.afterUpdate = async path => {
      if (path !== pointPath(value)) return;
      store.values.set(headPath(policyRoot('acct_recipient')), { schemaVersion: 1, state: 'closed' });
      throw new Error('Synthetic lost ACK');
    };
    await assert.rejects(save(registry, value, {}, async () => {
      if (phase === 'callback') {
        store.values.set(headPath(policyRoot('acct_recipient')), { schemaVersion: 1, state: 'closed' });
        throw undefined;
      }
      return true;
    }), { code: 'GROUP_REGISTRY_CLOSED' });
    if (phase === 'callback') assert.equal(store.values.has(pointPath(value)), false);
  }
});

test('fresh registry retries exact lost ACK but cannot resurrect old consent after a newer commit', async () => {
  const { store, registry, value } = fixture(); let lost = false;
  store.afterUpdate = async path => { if (path === pointPath(value) && !lost) { lost = true; throw new Error('Lost ACK'); } };
  await assert.rejects(save(registry, value), { code: 'GROUP_CONTENT_STORAGE' });
  const fresh = new PodGroupRegistry({ store }); assert.equal((await save(fresh, value)).version, 1);
  await save(fresh, value, { expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'e'.repeat(64), enabled: false });
  const bytes = JSON.stringify(store.values.get(pointPath(value)));
  await assert.rejects(save(new PodGroupRegistry({ store }), value), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(JSON.stringify(store.values.get(pointPath(value))), bytes);
  await assert.rejects(fresh.readPodToPlayerConsent('pod_source', podToPlayerContactId(value), 'e'.repeat(64)), { code: 'GROUP_CONTENT_UNAVAILABLE' });
});

test('only recipient exports chosen disabled label; source skips payload and service finalization is metadata only', async () => {
  const { store, registry, value } = fixture(); await save(registry, value, { enabled: false });
  store.reads = []; assert.deepEqual(await allRows(registry, 'acct_source'), []);
  assert.equal(store.reads.includes(pointPath(value)), false);
  const expected = { kind: 'pod-to-player-contact', sourcePodId: 'pod_source', planId: value.source.planId, planRevision: 1,
    enabled: false, privateLabel: 'Friday group' };
  assert.deepEqual((await allRows(registry, 'acct_recipient')).map(({ id, ...row }) => row), [expected]);
  const first = await registry.finalizeOwnedExport('acct_recipient', await registry.prepareOwnedExport('acct_recipient', { limit: 20 }));
  let observations = 0, afterAuthority = false;
  const accounts = { async existingAccount(subject) { observations++; if (observations === 4) afterAuthority = true; return subject; }, async isAccountAvailable() { return true; } };
  store.beforeRead = async path => { if (afterAuthority && path === pointPath(value)) assert.fail('Private payload reread after account authority'); };
  const service = new PodGroupOwnedExportService({ accountHistory: accounts, registry });
  const own = await service.exportPage('acct_recipient', 'acct_recipient', { limit: 20, cursor: first.nextCursor });
  assert.deepEqual(own.data.entries.map(({ id, ...row }) => row), [expected]);
  assert.equal(/acct_|generation|authority|hostIncarnation|member_host/.test(JSON.stringify(own.data)), false);
  store.beforeRead = null;
  const batch = await consentBatch(registry); await registry.finalizeOwnedExport('acct_recipient', batch);
  await assert.rejects(registry.finalizeOwnedExport('acct_recipient', batch), { code: 'GROUP_REGISTRY_INPUT' });
});

for (const root of ['sender', 'recipient', 'pod']) test(`held final export omits whole cached entry after ${root} lifetime closes`, async () => {
  const { store, registry, value } = fixture(); await save(registry, value);
  const batch = await consentBatch(registry), target = root === 'pod' ? 'pod_source' : policyRoot(root === 'sender' ? 'acct_source' : 'acct_recipient');
  let held = false; const payloadReads = store.reads.filter(path => path === pointPath(value)).length;
  store.beforeRead = async path => {
    if (!held && path.endsWith('/version.json')) { held = true; store.values.set(headPath(target), { schemaVersion: 1, state: 'closed' }); }
  };
  assert.deepEqual((await registry.finalizeOwnedExport('acct_recipient', batch)).entries, []);
  assert.equal(held, true); assert.equal(store.reads.filter(path => path === pointPath(value)).length, payloadReads);
});

test('observed generation changes omit and trailing-ref rotation may retain the earlier own snapshot', async () => {
  const { store, registry, value } = fixture(); await save(registry, value);
  const stale = await consentBatch(registry);
  await save(registry, value, { expectedVersion: 1, expectedGeneration: 'd'.repeat(64), generation: 'e'.repeat(64), privateLabel: 'New label' });
  assert.deepEqual((await registry.finalizeOwnedExport('acct_recipient', stale)).entries, []);
  const snapshot = await consentBatch(registry); let trailing = false;
  store.beforeRead = async path => {
    if (path.endsWith('/authority.json')) trailing = true;
    if (trailing && path === headPath(policyRoot('acct_recipient'))) {
      store.beforeRead = null;
      await save(registry, value, { expectedVersion: 2, expectedGeneration: 'e'.repeat(64), generation: 'f'.repeat(64), privateLabel: 'Newest label' });
    }
  };
  assert.equal((await registry.finalizeOwnedExport('acct_recipient', snapshot)).entries[0].privateLabel, 'New label');
});

test('metadata failure followed by observed peer closure omits; active corruption otherwise fails safely', async () => {
  const { store, registry, value } = fixture(); await save(registry, value);
  let batch = await consentBatch(registry);
  store.beforeRead = async path => {
    if (path.endsWith('/version.json')) {
      store.values.set(headPath(policyRoot('acct_source')), { schemaVersion: 1, state: 'closed' });
      throw new Error('Synthetic metadata failure');
    }
  };
  assert.deepEqual((await registry.finalizeOwnedExport('acct_recipient', batch)).entries, []);
  store.beforeRead = null; store.values.set(headPath(policyRoot('acct_source')), { schemaVersion: 1, state: 'active', buckets: Object.fromEntries(
    [...store.values.keys()].filter(path => path.startsWith(`pod-group-registry-v1/${policyRoot('acct_source')}/buckets/`)).map(path => [path.split('/').at(-1).slice(0, -5), true])) });
  batch = await consentBatch(registry); store.values.get(pointPath(value)).generation = null;
  await assert.rejects(registry.finalizeOwnedExport('acct_recipient', batch), { code: 'GROUP_CONTENT_STORAGE' });
});

test('observed recipient closure wins over later sender trailing I/O failure', async () => {
  const { store, registry, value } = fixture(); await save(registry, value);
  const batch = await consentBatch(registry); let stateReads = 0, trailing = false, observedRecipient = false;
  store.beforeRead = async path => {
    if (path.endsWith('/state.json') && ++stateReads === 2) trailing = true;
    if (trailing && path === headPath(policyRoot('acct_recipient'))) {
      store.values.set(path, { schemaVersion: 1, state: 'closed' }); observedRecipient = true;
    }
    if (observedRecipient && path === headPath(policyRoot('acct_source'))) throw new Error('Synthetic later sender failure');
  };
  assert.deepEqual((await registry.finalizeOwnedExport('acct_recipient', batch)).entries, []);
  assert.equal(observedRecipient, true);
});

test('unrelated recipient Pods remain byte-identical and callback falsy failures never select success', async () => {
  const { store, registry, value } = fixture();
  const unrelatedPath = 'competitions/pod/pod_unrelated.json', unrelated = { account: 'acct_recipient', private: 'Unrelated fixture' };
  store.values.set(unrelatedPath, structuredClone(unrelated));
  for (const reason of [undefined, null, false, 0, '']) {
    let caught = false, confirmations = 0;
    try { await save(registry, value, {}, async () => { confirmations++; throw reason; }); }
    catch (error) { caught = true; assert.equal(error, reason); }
    assert.equal(caught, true); assert.equal(confirmations, 1); assert.equal(store.values.has(pointPath(value)), false);
  }
  await save(registry, value);
  assert.deepEqual(store.values.get(unrelatedPath), unrelated);
  assert.equal(store.reads.includes(unrelatedPath), false);
});

for (const first of ['acct_source', 'acct_recipient']) test(`${first} first erasure closes point and own Pod counterpart; peer drain remains independent`, async () => {
  const { store, registry, value } = fixture(); await save(registry, value);
  await drain(registry, 'eraseAuthor', first);
  assert.deepEqual(store.values.get(pointPath(value)), { schemaVersion: 1, state: 'closed' });
  const other = first === 'acct_source' ? 'acct_recipient' : 'acct_source';
  assert.deepEqual(await allRows(new PodGroupRegistry({ store }), other), []);
  await assert.rejects(save(new PodGroupRegistry({ store }), value), { code: 'GROUP_REGISTRY_CLOSED' });
  await drain(new PodGroupRegistry({ store }), 'eraseAuthor', other);
  await drain(new PodGroupRegistry({ store }), 'erasePod', 'pod_source');
});

for (const target of ['acct_source', 'acct_recipient', 'pod_source']) test(`${target} drain resumes lost point/peer ACK and handles absent/corrupt points`, async () => {
  for (const phase of ['point', 'peer', 'absent', 'corrupt']) {
    const { store, registry, value } = fixture(); await save(registry, value); let lost = false;
    if (phase === 'absent') store.values.delete(pointPath(value));
    if (phase === 'corrupt') store.values.set(pointPath(value), { privateMalformed: 'Erase me' });
    store.afterUpdate = async (path, row) => {
      const match = phase === 'point' ? path === pointPath(value) && row.state === 'closed'
        : phase === 'peer' && path.startsWith('pod-group-registry-v1/') && Object.values(row.refs ?? {}).some(ref => ref.state === 'erased');
      if (match && !lost) { lost = true; throw new Error('Synthetic lost cleanup ACK'); }
    };
    const method = target.startsWith('pod_') ? 'erasePod' : 'eraseAuthor';
    if (['point', 'peer'].includes(phase)) { await assert.rejects(registry[method](target, { limit: 1 })); assert.equal(lost, true); }
    await drain(new PodGroupRegistry({ store }), method, target);
    assert.deepEqual(store.values.get(pointPath(value)), { schemaVersion: 1, state: 'closed' });
    if (method === 'erasePod') {
      assert.deepEqual(await allRows(new PodGroupRegistry({ store }), 'acct_recipient'), []);
      assert.equal((await registry.listPod('pod_source', { limit: 20 })).items.length, 0);
    }
  }
});
