import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const scope = (request = 'create_0001', extra = {}) => ({ podId: 'pod_native', ownerId: 'acct_A', createRequestId: request, kind: 'message', ...extra });
async function fixture(t, options) {
  const database = await startCompetitionRestFixture(options); t.after(() => database.close());
  const writer = (fetchImpl = fetch) => {
    const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl });
    ledger.accessToken = async () => 'local-fixture-only'; return ledger;
  };
  return { database, writer, registry: fetchImpl => new PodGroupRegistry({ store: writer(fetchImpl), now: () => 1000 }) };
}
async function drain(registry, method, id, limit = 2) {
  for (let step = 0; step < 600; step++) if ((await registry[method](id, { limit })).erased) return;
  assert.fail('Test cleanup did not converge.');
}

for (const phase of ['author-head', 'author-bucket']) {
  test(`first registration held at ${phase} loses to closure, including an absent pending bucket`, { timeout: 10000 }, async t => {
    const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
    const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
      if (!held && path.includes('/author_') && (phase === 'author-head' ? path.endsWith('/head.json') : path.includes('/buckets/'))) {
        held = true; entered.release(); await gate.promise;
      }
    } });
    const left = f.registry(), right = f.registry(), target = scope();
    const running = left.stage(target, { text: 'PRIVATE_LATE_BODY' });
    const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_CLOSED' });
    await entered.promise;
    try { await drain(right, 'eraseAuthor', 'acct_A', 1); } finally { gate.release(); }
    await rejected; assert.ok(f.database.conflicts > 0);
    assert.equal(f.database.read('pod-group-v1.json'), null);
    if (phase === 'author-bucket') {
      const author = Object.values(f.database.read('pod-group-registry-v1.json'))[0];
      assert.ok(Object.values(author.buckets).every(bucket => bucket.state === 'closed'));
    }
  });
}

test('a closing Pod with an absent enrolled bucket is fenced before author completion and late peer append', { timeout: 10000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (!held && path.includes('/pod_native/buckets/')) { held = true; entered.release(); await gate.promise; }
  } });
  const left = f.registry(), right = f.registry(), target = scope();
  const running = left.stage(target, { text: 'PRIVATE_LATE_BODY' });
  const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_CLOSED' });
  await entered.promise;
  try { await right.closePod('pod_native'); await drain(right, 'eraseAuthor', 'acct_A', 1); }
  finally { gate.release(); }
  await rejected;
  assert.ok(f.database.conflicts > 0);
  assert.ok(!JSON.stringify(f.database.read('pod-group-registry-v1.json')).includes('acct_A'));
  const point = new PodGroupStore({ store: f.writer() });
  await assert.rejects(point.stage(target, { text: 'still late' }), { code: 'GROUP_CONTENT_ERASED' });
  await drain(right, 'erasePod', 'pod_native', 1);
});

for (const targetKind of ['author', 'Pod']) for (const pointPhase of ['locators', 'entries']) {
  test(`both enrollments precede held point ${pointPhase} work that loses to ${targetKind} cleanup`, { timeout: 10000 }, async t => {
    const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
    const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
      if (!held && path.startsWith('/pod-group-v1/') && path.includes(`/${pointPhase}/`)) { held = true; entered.release(); await gate.promise; }
    } });
    const left = f.registry(), right = f.registry(), target = scope();
    const running = left.stage(target, { text: 'PRIVATE_BODY' });
    const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_CLOSED' });
    await entered.promise;
    assert.equal((await right.listAuthor('acct_A')).items.length, 1);
    assert.equal((await right.listPod('pod_native')).items.length, 1);
    try { await drain(right, targetKind === 'author' ? 'eraseAuthor' : 'erasePod', targetKind === 'author' ? 'acct_A' : 'pod_native', 1); }
    finally { gate.release(); }
    await rejected; assert.ok(f.database.conflicts > 0);
    assert.ok(!JSON.stringify(f.database.read('pod-group-v1.json')).includes('PRIVATE_BODY'));
    assert.ok(!JSON.stringify(f.database.read('pod-group-registry-v1.json')).includes('acct_A'));
  });
}

test('native unknown acknowledgements retain exact references across registration and every cleanup phase', { timeout: 30000 }, async t => {
  for (const phase of ['author-head', 'author-bucket', 'pod-head', 'pod-bucket', 'close-head', 'close-bucket', 'point-erase', 'peer-marker', 'own-retire', 'head-retire']) {
    const f = await fixture(t), target = scope(), normal = f.registry();
    const cleanup = !['author-head', 'author-bucket', 'pod-head', 'pod-bucket'].includes(phase);
    if (cleanup) await normal.stage(target, { text: 'PRIVATE_BODY' });
    let lost = false;
    const registry = f.registry(async (url, options) => {
      const response = await fetch(url, options);
      if (!lost && options?.method === 'PUT' && response.ok) {
        const path = new URL(url).pathname, value = JSON.parse(options.body);
        const author = path.includes('/author_'), pod = path.includes('/pod_native/'), head = path.endsWith('/head.json'), bucket = path.includes('/buckets/');
        const matches = phase === 'author-head' ? author && head : phase === 'author-bucket' ? author && bucket
          : phase === 'pod-head' ? pod && head : phase === 'pod-bucket' ? pod && bucket
            : phase === 'close-head' ? author && head && value.state === 'closing'
              : phase === 'close-bucket' ? author && bucket && value.state === 'closing'
                : phase === 'point-erase' ? path.startsWith('/pod-group-v1/') && value.state === 'erased'
                  : phase === 'peer-marker' ? pod && bucket && Object.values(value.refs || {}).some(ref => ref?.state === 'erased')
                    : phase === 'own-retire' ? author && bucket && value.state === 'closed' : author && head && value.state === 'closed';
        if (matches) { lost = true; await response.arrayBuffer(); throw new Error('Synthetic lost acknowledgement'); }
      }
      return response;
    });
    if (cleanup) {
      await assert.rejects(registry.eraseAuthor('acct_A', { limit: 1 }), { code: 'GROUP_REGISTRY_STORAGE' });
      await drain(f.registry(), 'eraseAuthor', 'acct_A', 1);
      assert.ok(!JSON.stringify(f.database.read('pod-group-v1.json')).includes('PRIVATE_BODY'));
      assert.ok(!JSON.stringify(f.database.read('pod-group-registry-v1.json')).includes('acct_A'));
    } else {
      await assert.rejects(registry.stage(target, { text: 'retry' }), { code: 'GROUP_REGISTRY_STORAGE' });
      assert.equal(f.database.read('pod-group-v1.json'), null);
      const saved = await f.registry().stage(target, { text: 'retry' }); assert.equal(saved.revision, 1);
    }
    assert.equal(lost, true);
  }
});

test('independent author and Pod erasers converge while unrelated owners and Pods remain usable', { timeout: 20000 }, async t => {
  const f = await fixture(t), left = f.registry(), right = f.registry();
  const targets = [scope(), scope('create_0002', { ownerId: 'acct_B' }), scope('create_0003', { podId: 'pod_other' }), scope('create_0004', { ownerId: 'acct_B', podId: 'pod_other' })];
  for (const target of targets) { await left.stage(target, { text: target.ownerId }); await left.publish(target, 1); }
  await Promise.all([drain(left, 'eraseAuthor', 'acct_A', 1), drain(right, 'erasePod', 'pod_native', 1)]);
  const point = new PodGroupStore({ store: f.writer() });
  for (const target of targets.slice(0, 3)) assert.equal(await point.readPublished(target), null);
  assert.equal((await right.readPublished(targets[3])).content.text, 'acct_B');
  await right.stage(scope('create_new', { ownerId: 'acct_B', podId: 'pod_other' }), { text: 'independent' });
  await assert.rejects(right.stage(scope('recreated_a', { ownerId: 'acct_A' }), { text: 'retired target' }), { code: 'GROUP_REGISTRY_CLOSED' });
  await right.stage(scope('recreated_b', { ownerId: 'acct_replacement', podId: 'pod_other' }), { text: 'new account target' });
});

test('native metadata corruption blocks completion until repair; corrupt body still erases using enrolled tuple', { timeout: 10000 }, async t => {
  const f = await fixture(t), registry = f.registry(), target = scope(), writer = f.writer();
  const saved = await registry.stage(target, { text: 'PRIVATE_BODY' });
  const data = f.database.read('pod-group-registry-v1.json');
  const authorKey = Object.keys(data).find(key => key.startsWith('author_'));
  const part = Object.keys(data[authorKey].buckets)[0], original = data[authorKey].buckets[part];
  const corrupted = structuredClone(original); corrupted.refs[Object.keys(corrupted.refs)[0]] = { invalid: true };
  await writer.write(`pod-group-registry-v1/${authorKey}/buckets/${part}.json`, corrupted);
  await assert.rejects(registry.eraseAuthor('acct_A'), { code: 'GROUP_REGISTRY_STORAGE' });
  assert.ok(f.database.read(`pod-group-registry-v1/${authorKey}/head.json`).buckets[part]);
  const entries = f.database.read('pod-group-v1/pod_native/entries.json'), key = Object.keys(entries).find(key => key.includes(saved.id));
  await writer.write(`pod-group-v1/pod_native/entries/${key}.json`, { malformed: 'PRIVATE_BODY' });
  await writer.write(`pod-group-registry-v1/${authorKey}/buckets/${part}.json`, original);
  await drain(registry, 'eraseAuthor', 'acct_A', 1);
  assert.deepEqual(f.database.read(`pod-group-v1/pod_native/entries/${key}.json`), { schemaVersion: 1, state: 'erased' });
});

test('native bounded discovery continues after removal of its closing-scope anchor', { timeout: 30000 }, async t => {
  const f = await fixture(t), registry = f.registry(), selected = [];
  const prefix = createHash('sha256').update(JSON.stringify(scope())).digest('hex').slice(0, 2);
  for (let i = 0; i < 100000 && selected.length < 25; i++) {
    const value = scope(`discover_${String(i).padStart(8, '0')}`, { podId: `pod_${i}` });
    if (createHash('sha256').update(JSON.stringify(value)).digest('hex').startsWith(prefix)) selected.push(value);
  }
  assert.equal(selected.length, 25);
  for (const value of selected) await registry.register(value);
  const first = await registry.listAuthor('acct_A', { limit: 1 });
  await registry.closeAuthor('acct_A'); await registry.eraseAuthor('acct_A', { limit: 1 });
  const seen = [...first.items]; let cursor = first.nextCursor;
  while (cursor) { const page = await registry.listAuthor('acct_A', { limit: 7, cursor }); seen.push(...page.items); cursor = page.nextCursor; }
  assert.equal(seen.length, 25); assert.equal(new Set(seen.map(item => item.createRequestId)).size, 25);
  const queries = f.database.calls.filter(call => call.path.endsWith('/refs.json'));
  assert.ok(queries.length > 1); assert.ok(queries.every(call => call.query && call.returnedEntries <= 9));
  assert.ok(!f.database.calls.some(call => call.method === 'GET' && /\/pod-group-registry-v1\/(author_[a-f0-9]+|pod_\w+)\.json$/.test(call.path)));
});

for (const action of ['publish', 'revise', 'read']) {
  test(`a final scope observation rejects held ${action} work before payload cleanup has run`, { timeout: 10000 }, async t => {
    const entered = deferred(), gate = deferred(); t.after(() => gate.release());
    const f = await fixture(t), normal = f.registry(), target = scope();
    await normal.stage(target, { text: 'PRIVATE_BODY' }); if (action !== 'publish') await normal.publish(target, 1);
    let held = false;
    const writer = f.registry(async (url, options) => {
      const response = await fetch(url, options);
      const point = new URL(url).pathname.includes('/entries/');
      if (!held && point && (action === 'read' ? !options?.method : options?.method === 'PUT')) {
        held = true; const value = await response.json(); entered.release(); await gate.promise;
        return Response.json(value, { headers: response.headers });
      }
      return response;
    });
    const running = action === 'publish' ? writer.publish(target, 1) : action === 'revise'
      ? writer.revise(target, { requestId: 'change_0001', expectedRevision: 1, content: { text: 'PRIVATE_NEW' } }) : writer.readPublished(target);
    const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_CLOSED' });
    await entered.promise;
    try { await normal.closeAuthor('acct_A'); } finally { gate.release(); }
    await rejected;
    // Point data is deliberately still present: the facade, not completed body
    // erasure, must reject the stale successful result after scope closure.
    assert.ok(JSON.stringify(f.database.read('pod-group-v1.json')).includes('PRIVATE'));
    await drain(normal, 'eraseAuthor', 'acct_A', 1);
    assert.ok(!JSON.stringify(f.database.read('pod-group-v1.json')).includes('PRIVATE'));
  });
}

test('caller mutation during held enrollment cannot change the registered or staged tuple and body', { timeout: 10000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (!held && path.includes('/author_') && path.includes('/buckets/')) { held = true; entered.release(); await gate.promise; }
  } });
  const registry = f.registry(), target = scope(), content = { text: 'original' };
  const running = registry.stage(target, content); await entered.promise;
  target.ownerId = 'acct_B'; target.podId = 'pod_other'; content.text = 'mutated'; gate.release();
  await running; await registry.publish(scope(), 1);
  assert.equal((await registry.readPublished(scope())).content.text, 'original');
  assert.equal((await registry.listAuthor('acct_B')).items.length, 0);
  assert.equal((await registry.listPod('pod_other')).items.length, 0);
});

test('held native peer registration loses to a saturated immutable-cap bucket after author cleanup', { timeout: 15000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (!held && path.includes('/pod_native/buckets/')) { held = true; entered.release(); await gate.promise; }
  } });
  const registry = f.registry(), target = scope();
  const running = registry.stage(target, { text: 'not created' });
  const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_LIMIT' }); await entered.promise;
  try {
    const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const part = `b_${digest(target).slice(0, 2)}`, matches = [];
    for (let i = 0; i < 200000 && matches.length < 128; i++) {
      const candidate = scope(`fill_${String(i).padStart(8, '0')}`, { ownerId: 'acct_B' });
      if (`b_${digest(candidate).slice(0, 2)}` === part) matches.push(candidate);
    }
    assert.equal(matches.length, 128); await registry.register(matches[0]);
    const refs = Object.fromEntries(matches.map(value => [`ref_${digest(value)}`, value]));
    // Preload a valid, reachable 128-slot fixture state instead of performing
    // 127 redundant HTTP enrollments. Both indexes contain the same real tuples.
    const writer = f.writer(), authorKey = `author_${digest('acct_B')}`;
    for (const key of ['pod_native', authorKey]) {
      await writer.write(`pod-group-registry-v1/${key}/buckets/${part}.json`, { schemaVersion: 1, state: 'active', refs });
    }
    await drain(registry, 'eraseAuthor', 'acct_A', 1);
    assert.equal(Object.keys(f.database.read(`pod-group-registry-v1/pod_native/buckets/${part}.json`).refs).length, 128);
  } finally { gate.release(); }
  await rejected; assert.ok(f.database.conflicts > 0);
  assert.ok(!JSON.stringify(f.database.read('pod-group-registry-v1.json')).includes('acct_A'));
  const point = new PodGroupStore({ store: f.writer() });
  await assert.rejects(point.stage(target, { text: 'late' }), { code: 'GROUP_CONTENT_ERASED' });
});

test('concurrent author cleanup helps a peer marker whose originating Pod eraser lost its acknowledgement', { timeout: 15000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const f = await fixture(t), normal = f.registry(), target = scope();
  await normal.stage(target, { text: 'PRIVATE_BODY' }); await normal.publish(target, 1);
  let held = false;
  const podEraser = f.registry(async (url, options) => {
    const response = await fetch(url, options);
    if (!held && options?.method === 'PUT' && response.ok && new URL(url).pathname.includes('/author_')
      && new URL(url).pathname.includes('/buckets/') && Object.values(JSON.parse(options.body).refs || {}).some(ref => ref?.state === 'erased')) {
      held = true; await response.arrayBuffer(); entered.release(); await gate.promise; throw new Error('Lost peer marker acknowledgement');
    }
    return response;
  });
  const running = podEraser.erasePod('pod_native', { limit: 1 });
  const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_STORAGE' });
  await entered.promise;
  try {
    await drain(normal, 'eraseAuthor', 'acct_A', 1);
    assert.ok(!JSON.stringify(f.database.read('pod-group-registry-v1.json')).includes('acct_A'), 'Author completed with a raw counterpart tuple remaining.');
  } finally { gate.release(); }
  await rejected; await drain(f.registry(), 'erasePod', 'pod_native', 1);
  assert.ok(!JSON.stringify(f.database.read('pod-group-v1.json')).includes('PRIVATE_BODY'));
});

test('late native registration stays fenced when cleanup shrinks its closing bucket', { timeout: 15000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let armed = false, held = false;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (armed && !held && path.includes('/pod_native/buckets/')) { held = true; entered.release(); await gate.promise; }
  } });
  const registry = f.registry(), target = scope(), digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const prefix = digest(target).slice(0, 2), peers = [];
  for (let i = 0; i < 100000 && peers.length < 2; i++) {
    const value = scope(`existing_${String(i).padStart(6, '0')}`, { ownerId: 'acct_B' });
    if (digest(value).startsWith(prefix)) peers.push(value);
  }
  assert.equal(peers.length, 2); for (const value of peers) await registry.register(value);
  armed = true;
  const running = registry.stage(target, { text: 'PRIVATE_LATE' });
  const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_CLOSED' }); await entered.promise;
  try {
    assert.deepEqual(await registry.erasePod('pod_native', { limit: 1 }), { erased: false });
    const bucket = f.database.read(`pod-group-registry-v1/pod_native/buckets/b_${prefix}.json`);
    assert.equal(bucket.state, 'closing'); assert.equal(Object.keys(bucket.refs).length, 1);
  } finally { gate.release(); }
  await rejected; assert.ok(f.database.conflicts > 0);
  await drain(registry, 'erasePod', 'pod_native', 1);
  await assert.rejects(registry.publish(target, 1), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.ok(!JSON.stringify(f.database.read('pod-group-registry-v1/pod_native.json')).includes('acct_A'));
  assert.ok(!JSON.stringify(f.database.read('pod-group-v1.json')).includes('PRIVATE_LATE'));
});
