import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { competitionRoute } from '../src/competition-http.js';
import { Competitions, podVisibility, scopePath } from '../src/competitions.js';
import { watchPendingRead } from '../src/pending-read.js';

async function fixture(podOwnershipEnabled = true) {
  const store = new MemoryAccountHistoryStore();
  const domain = new Competitions({ store, podOwnershipEnabled });
  const pod = await domain.createPod('alice', { name: 'Friday', displayName: 'Alice', visibility: 'public' });
  const path = scopePath('pod', pod.id);
  const scope = () => domain.readScope('pod', pod.id);
  const get = actor => domain.getPod(actor, pod.id);
  const invite = await domain.invite('alice', 'pod', pod.id);
  const join = actor => domain.joinPod(actor, invite.token, { displayName: actor });
  const change = async (actor, body) => (await competitionRoute({
    req: { method: 'POST', headers: {} }, url: { pathname: '/api/competitions/pod/' + pod.id + '/members' },
    account: () => actor, readBody: () => body, domain,
  })).data;
  const set = (visibility, actor = 'alice') => change(actor, { action: 'visibility', visibility });
  const watch = () => watchPendingRead(domain.store, [pod.id + '/visibility']);
  return { store, domain, pod, path, scope, get, join, change, set, watch };
}

test('private defaults and legacy reads never enroll Pods or infer public access', async () => {
  const { pod, path, store, get, scope, set } = await fixture();
  assert.equal(pod.visibility, 'private');
  assert.equal((await scope()).visibility, 'private');
  await store.update(path, raw => { const { visibility, ...legacy } = raw; return legacy; });
  const before = await scope();
  assert.equal((await get('alice')).visibility, 'private');
  assert.equal((await set('private')).version, before.version);
  assert.deepEqual(await scope(), before);
  assert.ok([...store.values.keys()].every(key => !key.includes('nearby')));
  await assert.rejects((await fixture(false)).set('public'), { code: 'POD_OWNER_REQUIRED' });
});

test('only the active owner changes visibility, with an audit notice but no public roster', async () => {
  const { pod, get, join, set, change, scope } = await fixture();
  const member = await join('bob');
  await assert.rejects(set('public', 'bob'), { status: 403 });
  await change('alice', { action: 'moderator', targetId: member.me, enabled: true });
  await assert.rejects(set('public', 'bob'), { status: 403 });
  await change('alice', { action: 'admin', targetId: member.me, enabled: true });
  await assert.rejects(set('public', 'bob'), { code: 'POD_OWNER_REQUIRED' });
  for (const bad of [undefined, null, false, 'Public', ['public'], 'listed']) {
    await assert.rejects(set(bad), { code: 'COMPETITION_INPUT' });
  }
  const before = await scope();
  const opened = await change('alice', { action: 'visibility', visibility: 'public', publicFromVersion: 1 });
  assert.equal(opened.publicFromVersion, before.version + 1);
  const seen = await get('bob');
  assert.equal(seen.visibility, 'public');
  assert.equal(seen.audit.at(-1).action, 'visibility_public');
  assert.equal(seen.audit.at(-1).actorId, pod.me);
  assert.equal(Object.hasOwn(seen, 'publicFromVersion'), false);
  await assert.rejects(get('outsider'), { status: 403 });
  const after = await scope();
  for (const field of ['members', 'games', 'standings', 'invites', 'historyPolicy', 'representationRevision']) {
    assert.deepEqual(after[field], before[field]);
  }
});

test('reopening never reuses an old public boundary and Hidden permanently advances listing eligibility', async () => {
  const { scope, set, watch, get, join } = await fixture();
  await join('bob');
  let lastOpening = 0, lastHidden;
  for (const visibility of ['public', 'private', 'public', 'hidden', 'private', 'hidden', 'public']) {
    const finish = watch(), before = await scope();
    const changed = await set(visibility);
    assert.equal(finish(), true);
    assert.equal(changed.version, before.version + 1);
    assert.equal(changed.audit.at(-1).action, 'visibility_' + visibility);
    const saved = await scope();
    assert.equal(podVisibility(saved), visibility);
    if (visibility === 'public') {
      assert.equal(saved.publicFromVersion, changed.version);
      assert.ok(saved.publicFromVersion > lastOpening);
      lastOpening = saved.publicFromVersion;
    } else assert.equal(Object.hasOwn(saved, 'publicFromVersion'), false);
    if (visibility === 'hidden') lastHidden = saved.version;
    assert.equal(saved.hiddenSinceVersion, lastHidden);
    assert.equal(Object.hasOwn(await get('bob'), 'hiddenSinceVersion'), false);
    const unchanged = watch();
    assert.deepEqual(await set(visibility), changed);
    assert.equal(unchanged(), false);
    assert.deepEqual(await scope(), saved);
  }
});

test('a held visibility write invalidates concurrent snapshots even before its acknowledgement', async () => {
  const { store, path, watch, set, get } = await fixture();
  await set('public');
  const update = store.update.bind(store);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  store.update = async (key, ...args) => {
    const saved = await update(key, ...args);
    if (key === path) { entered.resolve(); await release.promise; }
    return saved;
  };
  const hiding = set('hidden');
  await entered.promise;
  try {
    assert.equal(watch()(), true);
    await assert.rejects(get('alice'), { code: 'COMPETITION_ACCESS' });
  } finally { release.resolve(); }
  assert.equal((await hiding).visibility, 'hidden');
  assert.equal(watch()(), false);
});

test('corrupt visibility policies fail closed without publishing or reopening legacy content', async () => {
  const { store, path, scope, get, set } = await fixture();
  const initial = await scope();
  for (const invalid of [
    { visibility: 'unknown' }, { visibility: 'public' }, { visibility: 'public', publicFromVersion: 0 },
    { visibility: 'public', publicFromVersion: initial.version + 1 }, { visibility: 'hidden' },
    { visibility: 'private', publicFromVersion: 1 }, { visibility: 'public', publicFromVersion: 1, hiddenSinceVersion: 1 },
  ]) {
    const broken = { ...initial, ...invalid };
    await store.update(path, () => broken);
    await assert.rejects(get('alice'), { code: 'POD_VISIBILITY_UNAVAILABLE' });
    await assert.rejects(set('public'), { code: 'POD_VISIBILITY_UNAVAILABLE' });
    assert.deepEqual(await scope(), broken);
  }
});

test('visibility notices survive audit rollover, stay personal, and replace older changes', async () => {
  const { domain, pod, get, scope, set, join, change } = await fixture();
  const bob = await join('bob');
  const carol = await join('carol');
  const ack = version => change('bob', { action: 'ackVisibility', version });
  const first = await set('public');
  assert.equal(first.visibilityNotice, undefined);
  assert.ok(first.members.every(row => !Object.hasOwn(row, 'visibilityNotice')));
  assert.equal((await domain.list('alice')).pods[0].visibilityNotice, undefined);
  assert.equal((await domain.list('bob', { previewPods: 4 })).pods[0].visibilityNotice, undefined);
  assert.equal((await join('dan')).visibilityNotice, undefined);
  const latest = await set('hidden');
  const expected = { visibility: 'hidden', version: latest.version };
  for (let i = 0; i < 32; i++) await change('alice', { action: 'rename', name: 'Friday ' + i });
  const current = await get('bob');
  assert.equal(current.audit.some(item => item.action === 'visibility_hidden'), false);
  assert.deepEqual(current.visibilityNotice, expected);
  assert.deepEqual((await domain.list('bob')).pods[0].visibilityNotice, expected);
  for (const bad of [null, 0, -1, 2.5, String(latest.version)]) await assert.rejects(ack(bad), { status: 400 });
  await assert.rejects(change('bob', { action: 'ackVisibility', version: latest.version, targetId: carol.me }), { status: 400 });
  await assert.rejects(ack(first.version), { code: 'POD_VISIBILITY_NOTICE_CHANGED' });
  assert.deepEqual((await get('bob')).visibilityNotice, expected);
  const saved = await ack(latest.version);
  assert.equal(saved.visibilityNotice, undefined);
  assert.equal((await ack(latest.version)).version, saved.version);
  assert.equal((await scope()).visibilityNotices[bob.me], undefined);
  assert.deepEqual((await get('carol')).visibilityNotice, expected);
  assert.equal((await set('hidden')).version, saved.version);
  const closed = await set('private');
  assert.deepEqual((await get('bob')).visibilityNotice, { visibility: 'private', version: closed.version });
  assert.equal(closed.id, pod.id);
});

test('leaving and removal clear unread notices and rejoining never replays one', async () => {
  const { domain, pod, get, scope, set, join, change } = await fixture();
  const bob = await join('bob');
  await set('public');
  await change('bob', { action: 'leave' });
  assert.equal((await scope()).visibilityNotices, undefined);
  await set('hidden');
  assert.equal((await join('bob')).visibilityNotice, undefined);
  const changed = await set('private');
  await change('alice', { action: 'remove', targetId: bob.me });
  await assert.rejects(change('bob', { action: 'ackVisibility', version: changed.version }), { status: 403 });
  assert.equal((await scope()).visibilityNotices, undefined);
  const invite = await domain.invite('alice', 'pod', pod.id);
  await domain.joinPod('bob', invite.token, { displayName: 'Bob again' });
  assert.equal((await get('bob')).visibilityNotice, undefined);
});

test('a full membership read discards stale notices across seat loss and erasure', async () => {
  for (const erase of [false, true]) {
    const { domain, join, set, change } = await fixture();
    await join('bob');
    await set('public');
    const method = erase ? 'directory' : 'readScope';
    const read = domain[method].bind(domain);
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    domain[method] = async (...args) => {
      const result = await read(...args);
      domain[method] = read;
      entered.resolve(); await resume.promise;
      return result;
    };
    const listing = domain.list('bob');
    await entered.promise;
    try {
      if (erase) await domain.eraseAccount('bob');
      else await change('bob', { action: 'leave' });
    } finally { resume.resolve(); }
    assert.equal((await listing).pods[0].visibilityNotice, undefined);
  }
});

test('notices add no storage reads to membership lists or Pod details', async () => {
  const { domain, join, set, get, store } = await fixture();
  await join('bob');
  const read = store.read.bind(store), calls = [];
  store.read = async path => { calls.push(path); return read(path); };
  const paths = async () => {
    calls.length = 0;
    await domain.list('bob');
    await domain.list('bob', { previewPods: 4 });
    await get('bob');
    return calls.slice();
  };
  const before = await paths();
  assert.ok(before.length > 0);
  await set('public');
  assert.deepEqual(await paths(), before);
});
