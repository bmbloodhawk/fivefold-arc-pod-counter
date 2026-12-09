import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from '../src/competition-values.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupOwnedExportService } from '../src/pod-group-owned-export-service.js';
import { capturePodToPlayerHandoff, podToPlayerHandoffId, captureOwnedPodToPlayerHandoff } from '../src/pod-to-player-contact-values.js';
import { capturePlayerToPodHandoffScope, captureOwnedPlayerToPodHandoff } from '../src/pod-friendly-challenge-values.js';

const binding = { podId: 'pod_source', memberId: 'member_host', identityId: 'identity_host', subjectKey: digest('acct_source') };
const handoff = () => ({ kind: 'pod-to-player-handoff', ...binding, direction: 'pod-to-player',
  hostIncarnation: 'a'.repeat(64), planId: 'plan_' + 'b'.repeat(64), planRevision: 1 });

class Store {
  values = new Map(); reads = []; beforeUpdate = null; afterUpdate = null;
  async read(path) {
    this.reads.push(path);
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
    const before = await this.read(path);
    const once = change(structuredClone(before)), twice = change(structuredClone(before));
    assert.deepEqual(once, twice, 'Conditional callback must be deterministic');
    this.values.set(path, structuredClone(twice));
    if (this.afterUpdate) await this.afterUpdate(path, twice);
    return structuredClone(twice);
  }
  async page(path, { cursor = null, limit, direction }) {
    assert.equal(direction, 'asc');
    const rows = Object.entries(await this.read(path) ?? {}).sort(([a], [b]) => a.localeCompare(b))
      .filter(([key]) => cursor === null || key > cursor);
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value })), nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}

test('new source-only handoff ref enrolls in actual policy-author and source-Pod roots and erases without a point', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  const saved = await registry.register(source);
  assert.match(saved.referenceId, /^ref_[a-f0-9]{64}$/);
  assert.equal([...store.values.keys()].filter(path => path.endsWith('/head.json')).length, 2);
  assert.equal((await registry.listPod(binding.podId, { limit: 20 })).items[0].kind, source.kind);
  for (let step = 0; step < 600; step++) {
    if ((await registry.eraseAuthor('acct_source', { limit: 1 })).erased) break;
    assert.ok(step < 599, 'Bounded cleanup must finish');
  }
  assert.deepEqual([...store.values].filter(([path]) => path.startsWith('pod-to-player-handoffs-v1/')).map(([, row]) => row),
    [{ schemaVersion: 1, state: 'closed' }]);
  await assert.rejects(registry.register(source), { code: 'GROUP_REGISTRY_CLOSED' });
});

const authority = 'c'.repeat(64), secret = 'd'.repeat(32);
const keyFor = source => digest([source.kind, source.direction, binding, source.hostIncarnation, source.planId, source.planRevision]);
const pointPath = source => `pod-to-player-handoffs-v1/${keyFor(source)}.json`;
const mint = (registry, source = handoff(), witness = authority, codeSecret = secret, confirm = async () => {}, expectedVersion = 0) =>
  registry.mintPodToPlayerHandoff(source, { authority: witness, secret: codeSecret, expectedVersion }, confirm);
const parts = code => code.split('.').slice(1);
async function drain(registry, method, target) {
  for (let step = 0; step < 600; step++) if ((await registry[method](target, { limit: 1 })).erased) return;
  assert.fail('Bounded cleanup must finish');
}
async function rows(registry) {
  const all = []; let cursor = null;
  do {
    const batch = await registry.prepareOwnedExport('acct_source', { limit: 20, cursor });
    const page = await registry.finalizeOwnedExport('acct_source', batch);
    all.push(...page.entries); cursor = page.nextCursor;
  } while (cursor !== null);
  return all;
}

test('mint enrolls actual roots before callback/publication; exact replay and fresh same-authority no-op preserve bytes', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  let confirmations = 0;
  const confirm = async () => {
    confirmations++;
    assert.equal([...store.values.keys()].filter(path => path.endsWith('/head.json')).length, 2);
    assert.equal((await registry.listPod(binding.podId, { limit: 20 })).items.length, 1);
  };
  const code = await mint(registry, source, authority, secret, confirm);
  assert.equal(code, `tc1.${keyFor(source)}.${secret}`);
  const bytes = JSON.stringify(store.values.get(pointPath(source)));
  assert.equal(await mint(registry, source, authority, secret, confirm), code);
  assert.equal(await mint(registry, source, authority, 'e'.repeat(32), confirm, 1), code);
  assert.equal(JSON.stringify(store.values.get(pointPath(source))), bytes);
  assert.equal(confirmations, 3);
  const beforeRefs = [...store.values].filter(([path]) => path.startsWith('pod-group-registry-v1/'));
  await assert.rejects(mint(registry, source, 'f'.repeat(64), secret, confirm, 1), { code: 'GROUP_CONTENT_CONFLICT' });
  const rotated = await mint(registry, source, 'f'.repeat(64), 'e'.repeat(32), confirm, 1);
  assert.notEqual(rotated, code);
  assert.deepEqual([...store.values].filter(([path]) => path.startsWith('pod-group-registry-v1/')), beforeRefs);
  assert.equal((await registry.readPodToPlayerHandoff(...parts(rotated))).version, 2);
  await assert.rejects(registry.readPodToPlayerHandoff(...parts(code)), { code: 'GROUP_CONTENT_UNAVAILABLE' });
});

test('a delayed preliminary mint cannot overwrite a different authority saved during final callback', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store });
  await mint(registry);
  let concurrent;
  await assert.rejects(mint(registry, handoff(), '1'.repeat(64), '2'.repeat(32), async () => {
    concurrent = await mint(registry, handoff(), '3'.repeat(64), '4'.repeat(32), async () => {}, 1);
  }, 1), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal((await registry.readPodToPlayerHandoff(...parts(concurrent))).authority, '3'.repeat(64));
});

test('same-data unknown point acknowledgement replays exact bytes after rechecking authority', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store });
  let lost = false, confirmations = 0;
  store.afterUpdate = async path => {
    if (!lost && path.startsWith('pod-to-player-handoffs-v1/')) { lost = true; throw new Error('Synthetic lost acknowledgement'); }
  };
  await assert.rejects(mint(registry), { code: 'GROUP_CONTENT_STORAGE' });
  const bytes = JSON.stringify(store.values.get(pointPath(handoff())));
  const code = await mint(new PodGroupRegistry({ store }), handoff(), authority, secret, async () => { confirmations++; });
  assert.equal(code, `tc1.${keyFor(handoff())}.${secret}`);
  assert.equal(JSON.stringify(store.values.get(pointPath(handoff()))), bytes);
  assert.equal(confirmations, 1);
});

test('a fresh retry of an older lost-ACK attempt cannot resurrect its historical code after a newer rotation', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  const attemptA = { authority, secret, expectedVersion: 0 };
  const attemptB = { authority: 'e'.repeat(64), secret: 'f'.repeat(32), expectedVersion: 1 };
  const attempt = (owner, frozen) => mint(owner, source, frozen.authority, frozen.secret, async () => {}, frozen.expectedVersion);
  let lost = false;
  store.afterUpdate = async path => {
    if (!lost && path === pointPath(source)) { lost = true; throw new Error('Synthetic lost acknowledgement'); }
  };
  await assert.rejects(attempt(registry, attemptA), { code: 'GROUP_CONTENT_STORAGE' });
  const codeA = `tc1.${keyFor(source)}.${attemptA.secret}`;
  const codeB = await attempt(registry, attemptB), bytesB = JSON.stringify(store.values.get(pointPath(source)));
  await assert.rejects(registry.readPodToPlayerHandoff(...parts(codeA)), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  await assert.rejects(attempt(new PodGroupRegistry({ store }), attemptA), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(JSON.stringify(store.values.get(pointPath(source))), bytesB);
  assert.equal((await registry.readPodToPlayerHandoff(...parts(codeB))).version, 2);
  await assert.rejects(registry.readPodToPlayerHandoff(...parts(codeA)), { code: 'GROUP_CONTENT_UNAVAILABLE' });
});

test('completed replay requires exact authority and secret at the frozen next version', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  const code = await mint(registry), bytes = JSON.stringify(store.values.get(pointPath(source)));
  await assert.rejects(mint(registry, source, authority, 'e'.repeat(32)), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(mint(registry, source, 'f'.repeat(64), secret), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(await mint(new PodGroupRegistry({ store })), code);
  assert.equal(JSON.stringify(store.values.get(pointPath(source))), bytes);
});

test('an in-flight conditional update cannot overwrite a newer committed predecessor', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  await mint(registry);
  let newerCode;
  store.beforeUpdate = async path => {
    if (path !== pointPath(source)) return;
    store.beforeUpdate = null;
    newerCode = await mint(new PodGroupRegistry({ store }), source, 'e'.repeat(64), 'f'.repeat(32), async () => {}, 1);
  };
  await assert.rejects(mint(registry, source, '1'.repeat(64), '2'.repeat(32), async () => {}, 1), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal((await registry.readPodToPlayerHandoff(...parts(newerCode))).version, 2);
  assert.equal((await registry.readPodToPlayerHandoff(...parts(newerCode))).authority, 'e'.repeat(64));
});

test('exact completed replay still requires successful current authority confirmation', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  await mint(registry);
  const bytes = JSON.stringify(store.values.get(pointPath(source)));
  await assert.rejects(mint(new PodGroupRegistry({ store }), source, authority, secret, async () => {
    throw Object.assign(new Error('Synthetic authority changed'), { code: 'SYNTHETIC_AUTHORITY_CHANGED' });
  }), { code: 'SYNTHETIC_AUTHORITY_CHANGED' });
  assert.equal(JSON.stringify(store.values.get(pointPath(source))), bytes);
});

test('safe maximum version permits exact replay and same-authority no-op but denies overflow rotation', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  const code = await mint(registry);
  store.values.get(pointPath(source)).version = Number.MAX_SAFE_INTEGER;
  const bytes = JSON.stringify(store.values.get(pointPath(source)));
  assert.equal(await mint(registry, source, authority, secret, async () => {}, Number.MAX_SAFE_INTEGER - 1), code);
  assert.equal(await mint(registry, source, authority, 'e'.repeat(32), async () => {}, Number.MAX_SAFE_INTEGER), code);
  await assert.rejects(mint(registry, source, 'f'.repeat(64), 'e'.repeat(32), async () => {}, Number.MAX_SAFE_INTEGER), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(JSON.stringify(store.values.get(pointPath(source))), bytes);
});

test('stale same-authority retries cannot adopt a newer row even after its authority returns', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  await mint(registry);
  const noOp = { authority, secret: 'e'.repeat(32), expectedVersion: 1 };
  const attempt = owner => owner.mintPodToPlayerHandoff(source, noOp, async () => {});
  assert.equal(await attempt(registry), `tc1.${keyFor(source)}.${secret}`);
  await mint(registry, source, 'f'.repeat(64), '1'.repeat(32), async () => {}, 1);
  const code = await mint(registry, source, authority, '2'.repeat(32), async () => {}, 2);
  const bytes = JSON.stringify(store.values.get(pointPath(source)));
  await assert.rejects(attempt(new PodGroupRegistry({ store })), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(mint(new PodGroupRegistry({ store })), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(JSON.stringify(store.values.get(pointPath(source))), bytes);
  assert.equal((await registry.readPodToPlayerHandoff(...parts(code))).version, 3);
});

test('strict frozen attempt and mandatory callback deny invalid input before any storage I/O', async () => {
  const valid = { authority, secret, expectedVersion: 0 };
  const invalid = [null, undefined, authority, [], { authority, secret }, { secret, expectedVersion: 0 },
    { authority, expectedVersion: 0 }, { ...valid, extra: true }, { ...valid, authority: 'bad' }, { ...valid, secret: 'bad' },
    ...[-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '0', null].map(expectedVersion => ({ ...valid, expectedVersion })),
    Object.assign(Object.create({ inherited: true }), valid)];
  const store = new Store(), registry = new PodGroupRegistry({ store });
  for (const attempt of invalid)
    await assert.rejects(registry.mintPodToPlayerHandoff(handoff(), attempt, async () => {}), { code: 'GROUP_REGISTRY_INPUT' });
  for (const confirm of [undefined, null, true, {}])
    await assert.rejects(registry.mintPodToPlayerHandoff(handoff(), valid, confirm), { code: 'GROUP_REGISTRY_INPUT' });
  await assert.rejects(registry.mintPodToPlayerHandoff(handoff(), authority, secret, async () => {}), { code: 'GROUP_REGISTRY_INPUT' });
  assert.equal(store.values.size, 0);
  assert.deepEqual(store.reads, [], 'Invalid attempts cannot enroll or inspect storage');
});

for (const phase of ['enrollment', 'callback']) test(`attempt primitive bytes are captured before mutable caller input changes during ${phase}`, async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
  const attempt = { authority, secret, expectedVersion: 0 };
  const mutate = () => Object.assign(attempt, { authority: 'e'.repeat(64), secret: 'f'.repeat(32), expectedVersion: 9 });
  if (phase === 'enrollment') store.beforeUpdate = async () => { store.beforeUpdate = null; mutate(); };
  const code = await registry.mintPodToPlayerHandoff(source, attempt, async () => { if (phase === 'callback') mutate(); });
  assert.equal(code, `tc1.${keyFor(source)}.${secret}`);
  const saved = await registry.readPodToPlayerHandoff(...parts(code));
  assert.equal(saved.authority, authority);
  assert.equal(saved.secret, secret);
  assert.equal(saved.version, 1);
});

for (const phase of ['callback', 'commit']) test(`source root closure during ${phase} denies code and late receipt`, async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store });
  const code = await mint(registry), path = pointPath(handoff());
  if (phase === 'commit') store.afterUpdate = async changed => {
    if (changed === path) { store.afterUpdate = null; await registry.closePod(binding.podId); }
  };
  await assert.rejects(mint(registry, handoff(), 'e'.repeat(64), 'f'.repeat(32), async () => {
    if (phase === 'callback') await registry.closePod(binding.podId);
  }, 1), { code: 'GROUP_REGISTRY_CLOSED' });
  const currentCode = phase === 'commit' ? `tc1.${keyFor(handoff())}.${'f'.repeat(32)}` : code;
  await assert.rejects(registry.readPodToPlayerHandoff(...parts(currentCode)), { code: 'GROUP_REGISTRY_CLOSED' });
  await drain(registry, 'erasePod', binding.podId);
  assert.deepEqual(store.values.get(path), { schemaVersion: 1, state: 'closed' });
});

test('handoff values are strict, direction-separated and bind every immutable source/host/plan field', async () => {
  const source = handoff(), id = podToPlayerHandoffId(source);
  assert.equal(id, keyFor(source));
  for (const extra of [{ secret }, { authority }, { privateLabel: 'private' }, { peerAccountId: 'acct_other' }])
    assert.throws(() => capturePodToPlayerHandoff({ ...source, ...extra }));
  for (const changes of [{ kind: 'pod-to-pod-handoff' }, { direction: 'pod-to-pod' }, { hostIncarnation: 'bad' }, { planRevision: 0 }])
    assert.throws(() => capturePodToPlayerHandoff({ ...source, ...changes }));
  for (const changes of [{ podId: 'pod_other' }, { memberId: 'member_other' }, { identityId: 'identity_other' },
    { subjectKey: digest('acct_other') }, { hostIncarnation: 'e'.repeat(64) }, { planId: 'plan_' + 'e'.repeat(64) }, { planRevision: 2 }])
    assert.notEqual(podToPlayerHandoffId({ ...source, ...changes }), id);
  assert.throws(() => capturePlayerToPodHandoffScope(source));
  const owned = { kind: source.kind, id: 'ref_' + '1'.repeat(64), podId: source.podId, planId: source.planId, planRevision: 1 };
  assert.deepEqual(captureOwnedPodToPlayerHandoff(owned), owned);
  assert.throws(() => captureOwnedPlayerToPodHandoff(owned));
  assert.throws(() => captureOwnedPodToPlayerHandoff({ ...owned, secret }));
  const store = new Store(), registry = new PodGroupRegistry({ store });
  await assert.rejects(registry.mintPodToPlayerHandoff(source, { authority, secret, expectedVersion: 0 }), { code: 'GROUP_REGISTRY_INPUT' });
  assert.equal(store.values.size, 0, 'Missing mandatory callback denies before enrollment');
});

test('own handoff export uses metadata finalization and omits changed or erased captured rows', async () => {
  const store = new Store(), registry = new PodGroupRegistry({ store });
  await mint(registry);
  assert.deepEqual((await rows(registry)).map(({ id, ...row }) => row), [{ kind: 'pod-to-player-handoff', podId: binding.podId,
    planId: handoff().planId, planRevision: 1 }]);
  const first = await registry.finalizeOwnedExport('acct_source', await registry.prepareOwnedExport('acct_source', { limit: 20 }));
  const batch = await registry.prepareOwnedExport('acct_source', { limit: 20, cursor: first.nextCursor });
  store.reads = [];
  const page = await registry.finalizeOwnedExport('acct_source', batch);
  assert.equal(page.entries.length, 1);
  assert.equal(store.reads.includes(pointPath(handoff())), false, 'Finalization must not reread the handoff payload');
  assert.ok(store.reads.some(path => path.endsWith('/version.json')));
  const stale = await registry.prepareOwnedExport('acct_source', { limit: 20, cursor: first.nextCursor });
  await mint(registry, handoff(), 'e'.repeat(64), 'f'.repeat(32), async () => {}, 1);
  assert.deepEqual((await registry.finalizeOwnedExport('acct_source', stale)).entries, []);
  const accounts = { async existingAccount(subject) { return subject; }, async isAccountAvailable() { return true; } };
  const service = new PodGroupOwnedExportService({ accountHistory: accounts, registry });
  const own = await service.exportPage('acct_source', 'acct_source', { limit: 20, cursor: first.nextCursor });
  assert.equal(own.data.entries.length, 1);
  assert.ok(!JSON.stringify(own.data).includes(secret));
  const closed = await registry.prepareOwnedExport('acct_source', { limit: 20, cursor: first.nextCursor });
  await registry.closePod(binding.podId);
  assert.deepEqual((await registry.finalizeOwnedExport('acct_source', closed)).entries, []);
});

for (const method of ['eraseAuthor', 'erasePod']) test(`${method} resumes lost point and peer ACK and closes corrupt handoff`, async () => {
  for (const phase of ['point', 'peer']) {
    const store = new Store(), registry = new PodGroupRegistry({ store }), source = handoff();
    await mint(registry);
    let lost = false;
    store.afterUpdate = async (path, row) => {
      const point = path === pointPath(source) && row.state === 'closed';
      const peer = path.startsWith('pod-group-registry-v1/') && Object.values(row.refs ?? {}).some(ref => ref?.state === 'erased');
      if (!lost && (phase === 'point' ? point : peer)) { lost = true; throw new Error('Synthetic lost cleanup acknowledgement'); }
    };
    const target = method === 'eraseAuthor' ? 'acct_source' : binding.podId;
    await assert.rejects(registry[method](target, { limit: 1 }));
    assert.equal(lost, true);
    await drain(new PodGroupRegistry({ store }), method, target);
    assert.deepEqual(store.values.get(pointPath(source)), { schemaVersion: 1, state: 'closed' });
    await assert.rejects(mint(registry), { code: 'GROUP_REGISTRY_CLOSED' });
  }
  const store = new Store(), registry = new PodGroupRegistry({ store });
  await mint(registry); store.values.set(pointPath(handoff()), { privateMalformed: 'erase me' });
  await drain(registry, method, method === 'eraseAuthor' ? 'acct_source' : binding.podId);
  assert.deepEqual(store.values.get(pointPath(handoff())), { schemaVersion: 1, state: 'closed' });
});
