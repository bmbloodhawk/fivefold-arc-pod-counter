import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { AccountDeletion } from '../src/account-deletion.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { Competitions } from '../src/competitions.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const journal = subject => `account-history/deletions/${hash(subject)}.json`;
const mapping = subject => `account-history/subjects/${hash(subject)}.json`;
const path = (kind, id) => `account-history/${kind}/${id}.json`;
const unavailable = { code: 'ACCOUNT_DELETION_UNAVAILABLE' };
async function fixture(store = new MemoryAccountHistoryStore()) {
  const history = new AccountHistory({ store }), subject = 'synthetic-private-subject';
  const a = await history.ensureAccount(subject), intent = { deletionId: randomUUID(), targetAccountId: a }, erased = [];
  const eraser = { async eraseAccount(id) { erased.push(id); return { erased: true }; } };
  const open = (competitionEraser = eraser) => new AccountDeletion({ accountHistory: new AccountHistory({ store }), competitionEraser });
  return { store, history, subject, a, intent, erased, eraser, open };
}
async function freshB(f) {
  const b = await f.history.ensureAccount(f.subject); assert.notEqual(b, f.a);
  await f.history.savePreferences(b, { preferredName: 'Synthetic B' });
  const deck = await f.history.createDeck(b, { commanderName: 'Synthetic B' });
  await f.history.saveGame(b, { tableSize: 4, won: true, deckId: deck.deckId });
  return { b, rows: await Promise.all(['accounts', 'decks', 'games'].map(kind => f.store.read(path(kind, b)))) };
}
async function preserved(f, b) {
  assert.equal(await f.history.existingAccount(f.subject), b.b);
  assert.deepEqual(await Promise.all(['accounts', 'decks', 'games'].map(kind => f.store.read(path(kind, b.b)))), b.rows);
}

test('durable original binding is confirmed before any destructive effect', async () => {
  const f = await fixture(), service = f.open();
  for (const [method, step] of [['closeDeletionTarget', 0], ['purgeDeletionTarget', 2], ['detachDeletionTarget', 3]]) {
    const original = service.history[method].bind(service.history);
    service.history[method] = async (...args) => {
      const row = (await f.store.read(journal(f.subject)))?.operations[f.intent.deletionId];
      assert.equal(row?.targetAccountId, f.a); assert.equal(row?.step, step);
      return original(...args);
    };
  }
  await service.delete(f.subject, f.intent);
  assert.equal((await service.inspect(f.subject, f.intent)).status, 'complete');
});

test('partial purge resumes original A after mapping loss, preserving all B data', async () => {
  const f = await fixture(); await f.history.createDeck(f.a, { commanderName: 'A' });
  const update = f.store.update.bind(f.store); let failed = false;
  f.store.update = async (key, change) => update(key, current => {
    const next = change(current);
    if (!failed && key === path('decks', f.a) && next === null) { failed = true; throw new Error('Synthetic purge failure'); }
    return next;
  });
  await assert.rejects(f.open().delete(f.subject, f.intent), unavailable);
  assert.equal(failed, true);
  await f.history.detachDeletionTarget(f.subject, f.a); const b = await freshB(f);
  assert.equal((await f.open().delete(f.subject, f.intent)).status, 'complete');
  await preserved(f, b); assert.equal(await f.store.read(path('decks', f.a)), null);
  assert.ok(f.erased.every(id => id === f.a));
});

test('partial progression closure is resumable and never skips enrollment closure', async () => {
  const f = await fixture(), update = f.store.update.bind(f.store); let failed = false;
  f.store.update = async (key, change) => { if (!failed && key === path('exploration-enrollments', f.a)) { failed = true; throw new Error('Synthetic close failure'); } return update(key, change); };
  await assert.rejects(f.open().delete(f.subject, f.intent), unavailable);
  assert.deepEqual(await f.store.read(path('verified-progress', f.a)), { closed: true }); assert.equal(f.erased.length, 0);
  assert.equal((await f.open().delete(f.subject, f.intent)).status, 'complete');
  assert.deepEqual(await f.store.read(path('exploration-enrollments', f.a)), { closed: true });
});

for (const step of [0, 1, 2, 3, 4, 5]) test(`lost journal acknowledgement at step ${step} resumes without rebinding`, async () => {
  const f = await fixture(), update = f.store.update.bind(f.store); let failed = false;
  f.store.update = async (key, change) => {
    const value = await update(key, change);
    if (!failed && key === journal(f.subject) && value.operations[f.intent.deletionId].step === step) { failed = true; throw new Error('Committed acknowledgement lost'); }
    return value;
  };
  await assert.rejects(f.open().delete(f.subject, f.intent), unavailable);
  if (step === 0) { assert.equal(await f.history.isAccountAvailable(f.a), true); assert.equal(f.erased.length, 0); }
  await f.history.detachDeletionTarget(f.subject, f.a); const b = await freshB(f);
  assert.equal((await f.open().delete(f.subject, f.intent)).status, 'complete'); await preserved(f, b);
  assert.ok(f.erased.every(id => id === f.a));
});

for (const mode of ['id', 'target', 'step']) test(`valid-shaped wrong ${mode} journal acknowledgement fails before effects`, async () => {
  const f = await fixture(), update = f.store.update.bind(f.store);
  f.store.update = async (key, change) => {
    const value = await update(key, change);
    if (key !== journal(f.subject)) return value;
    const result = structuredClone(value), row = result.operations[f.intent.deletionId];
    if (mode === 'id') row.deletionId = randomUUID();
    if (mode === 'target') row.targetAccountId = 'acct_wrong';
    if (mode === 'step') row.step = 2;
    return result;
  };
  await assert.rejects(f.open().delete(f.subject, f.intent), unavailable);
  assert.equal(await f.history.isAccountAvailable(f.a), true); assert.equal(f.erased.length, 0);
});

for (const step of [1, 2, 3, 4, 5]) test(`a valid but wrong step acknowledgement at ${step} cannot authorize the next effect`, async () => {
  const f = await fixture(), update = f.store.update.bind(f.store); let injected = false;
  f.store.update = async (key, change) => {
    const value = await update(key, change);
    if (key !== journal(f.subject) || injected || value.operations[f.intent.deletionId].step !== step) return value;
    injected = true; const wrong = structuredClone(value), row = wrong.operations[f.intent.deletionId];
    row.step--; delete row.completedAt; return wrong;
  };
  await assert.rejects(f.open().delete(f.subject, f.intent), unavailable); assert.equal(injected, true);
  if (step < 3) assert.ok(await f.store.read(path('accounts', f.a)), 'purge cannot run after a wrong prior acknowledgement');
  if (step < 4) assert.equal(await f.history.existingAccount(f.subject), f.a, 'unlink cannot run after a wrong prior acknowledgement');
  if (step === 1) assert.equal(f.erased.length, 0);
  await f.history.detachDeletionTarget(f.subject, f.a); const b = await freshB(f);
  await f.open().delete(f.subject, f.intent); await preserved(f, b);
});

for (const [method, result] of [['closeDeletionTarget', 'closed'], ['purgeDeletionTarget', 'purged'], ['detachDeletionTarget', 'detached']]) test(`wrong target in ${method} receipt cannot advance the journal`, async () => {
  const f = await fixture(), service = f.open();
  service.history[method] = async () => ({ targetAccountId: 'acct_wrong', [result]: true });
  await assert.rejects(service.delete(f.subject, f.intent), unavailable);
  assert.equal((await f.open().inspect(f.subject, f.intent)).step, result === 'closed' ? 0 : result === 'purged' ? 2 : 3);
  assert.equal(await f.history.existingAccount(f.subject), f.a);
});

test('journal admission checks the actual raced binding and performs no erasure', async () => {
  const f = await fixture(), update = f.store.update.bind(f.store);
  f.store.update = async (key, change) => {
    if (key === journal(f.subject) && !await f.store.read(key)) await f.store.write(key, { schemaVersion: 1, operations: {
      [f.intent.deletionId]: { ...f.intent, targetAccountId: 'acct_other', step: 0, createdAt: 1 },
    } });
    return update(key, change);
  };
  await assert.rejects(f.open().delete(f.subject, f.intent), { code: 'ACCOUNT_DELETION_CONFLICT' });
  assert.equal(await f.history.isAccountAvailable(f.a), true); assert.equal(f.erased.length, 0);
});

test('repeated journal CAS callbacks do not mutate input or duplicate external effects', async () => {
  const f = await fixture(), update = f.store.update.bind(f.store); let callbacks = 0;
  f.store.update = async (key, change) => {
    if (key === journal(f.subject)) {
      const current = structuredClone(await f.store.read(key)), before = structuredClone(current);
      change(current); change(current); callbacks += 2;
      assert.deepEqual(current, before, 'conditional callbacks must not mutate their input');
    }
    return update(key, change);
  };
  await f.open().delete(f.subject, f.intent); assert.equal(f.erased.length, 1); assert.equal(callbacks, 12);
  const value = JSON.stringify(await f.store.read(journal(f.subject)));
  assert.equal(value.includes(f.subject), false); assert.equal(value.includes('Synthetic'), false);
});

for (const result of [undefined, {}, { erased: false }, { erased: 'true' }, { erased: true, pending: true }]) test(`unknown eraser acknowledgement ${JSON.stringify(result)} cannot advance`, async () => {
  const f = await fixture(), erase = { eraseAccount: async () => result };
  await assert.rejects(f.open(erase).delete(f.subject, f.intent), unavailable);
  assert.ok(await f.store.read(path('accounts', f.a))); assert.equal(await f.history.existingAccount(f.subject), f.a);
  assert.equal((await f.open().inspect(f.subject, f.intent)).step, 1);
});

test('missing or pending eraser cannot be counted complete; exact retry always erases A', async () => {
  const f = await fixture();
  await assert.rejects(f.open(null).delete(f.subject, f.intent), unavailable);
  assert.equal(await f.history.isAccountAvailable(f.a), true);
  await assert.rejects(f.open({ eraseAccount: async () => { throw Object.assign(new Error('Pending'), { code: 'ERASURE_PENDING', status: 503 }); } }).delete(f.subject, f.intent), unavailable);
  assert.equal((await f.open().inspect(f.subject, f.intent)).step, 1);
  await f.open().delete(f.subject, f.intent); assert.deepEqual(f.erased, [f.a]);
});

test('completed replay protects B, rejects target reuse, and keeps a distinct new B intent', async () => {
  const f = await fixture(); await f.open().delete(f.subject, f.intent); const b = await freshB(f), before = structuredClone(await f.store.read(journal(f.subject)));
  await f.open(null).delete(f.subject, f.intent); await preserved(f, b);
  await assert.rejects(f.open().delete(f.subject, { ...f.intent, targetAccountId: b.b }), { code: 'ACCOUNT_DELETION_CONFLICT' });
  const next = { deletionId: randomUUID(), targetAccountId: b.b }; await f.open().delete(f.subject, next);
  assert.deepEqual((await f.store.read(journal(f.subject))).operations[f.intent.deletionId], before.operations[f.intent.deletionId]);
  assert.deepEqual(f.erased, [f.a, b.b]);
});

test('wrong subject, stale target and malformed intent do no destructive work', async () => {
  const f = await fixture(), before = structuredClone(f.store.values);
  for (const input of [undefined, {}, { ...f.intent, deletionId: '__proto__' }, { ...f.intent, extra: true }]) await assert.rejects(f.open().delete(f.subject, input), { code: 'ACCOUNT_DELETION_INPUT' });
  await assert.rejects(f.open().delete('different-subject', f.intent), { code: 'ACCOUNT_DELETION_TARGET_CHANGED' });
  await assert.rejects(f.open().delete(f.subject, { ...f.intent, targetAccountId: 'acct_stale' }), { code: 'ACCOUNT_DELETION_TARGET_CHANGED' });
  assert.deepEqual(f.store.values, before); assert.equal(f.erased.length, 0);
});

test('context and intent inspection are read-only, isolate subjects, and preserve pending A beside B', async () => {
  const f = await fixture(); await assert.rejects(f.open(null).delete(f.subject, f.intent), unavailable);
  await f.history.detachDeletionTarget(f.subject, f.a); const b = await freshB(f), before = structuredClone(f.store.values);
  const service = f.open(); f.store.update = f.store.write = () => assert.fail('Read-only inspection wrote');
  service.history.ensureAccount = () => assert.fail('Read-only inspection ensured');
  const context = await service.context(f.subject);
  assert.equal(context.targetAccountId, b.b); assert.deepEqual(context.pendingDeletions.map(row => row.deletionId), [f.intent.deletionId]);
  assert.equal((await service.inspect(f.subject, f.intent)).targetAccountId, f.a);
  assert.equal(await service.inspect('different-subject', f.intent), null); assert.equal((await service.context('different-subject')).targetAccountId, null);
  assert.deepEqual(f.store.values, before); assert.equal(f.erased.length, 0);
});

test('read-only inspection fails closed on storage failure or invalid step state without repair', async () => {
  const f = await fixture(), before = structuredClone(f.store.values), read = f.store.read.bind(f.store);
  f.store.read = async key => { if (key === journal(f.subject)) throw new Error('Private storage error'); return read(key); };
  await assert.rejects(f.open().context(f.subject), unavailable); await assert.rejects(f.open().inspect(f.subject, f.intent), unavailable);
  assert.deepEqual(f.store.values, before); f.store.read = read;
  await f.store.write(journal(f.subject), { schemaVersion: 1, operations: { [f.intent.deletionId]: { ...f.intent, step: 5, createdAt: 1 } } });
  const invalid = structuredClone(f.store.values);
  await assert.rejects(f.open().context(f.subject), unavailable); await assert.rejects(f.open().delete(f.subject, f.intent), unavailable);
  assert.deepEqual(f.store.values, invalid); assert.equal(f.erased.length, 0);
});

function restStore(database) {
  const writer = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' }); writer.accessToken = async () => 'local-fixture-only'; return writer;
}

test('native unlink 412 preserves replacement B and completed concurrent journal state', { timeout: 10000 }, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); let armed = false, held = false;
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path: key }) => {
    if (armed && !held && key.includes('/account-history/subjects/')) { held = true; entered.resolve(); await release.promise; }
  } });
  t.after(async () => { release.resolve(); await database.close(); });
  const f = await fixture(restStore(database)); armed = true;
  const first = f.open().delete(f.subject, f.intent); await entered.promise;
  await f.open().delete(f.subject, f.intent); const b = await freshB(f);
  release.resolve(); await first; await preserved(f, b);
  assert.ok(database.conflicts > 0); assert.equal((await f.open().inspect(f.subject, f.intent)).status, 'complete');
});

test('real competition erasure closes only original A and preserves B identity', async () => {
  const f = await fixture(), competitionStore = new MemoryAccountHistoryStore();
  const domain = new Competitions({ store: competitionStore });
  await domain.identity(f.a, 'Synthetic A');
  const update = f.store.update.bind(f.store); let failed = false;
  f.store.update = async (key, change) => update(key, current => {
    const next = change(current);
    if (!failed && key === path('decks', f.a) && next === null) { failed = true; throw new Error('Synthetic failure'); }
    return next;
  });
  await assert.rejects(f.open(domain).delete(f.subject, f.intent), unavailable);
  assert.equal(failed, true);
  await f.history.detachDeletionTarget(f.subject, f.a); const b = await freshB(f), identityB = await domain.identity(b.b, 'Synthetic B');
  await f.open(domain).delete(f.subject, f.intent); await preserved(f, b);
  const directory = await domain.directory(); assert.equal(directory.closed[hash(f.a)], true);
  assert.equal(directory.closed[hash(b.b)], undefined); assert.equal(directory.accounts[hash(b.b)], identityB);
});

test('native journal 412 retry retains a concurrent different intent and its completed state', { timeout: 10000 }, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); let armed = false, held = false;
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path: key }) => {
    if (armed && !held && key.includes('/account-history/deletions/')) { held = true; entered.resolve(); await release.promise; }
  } });
  t.after(async () => { release.resolve(); await database.close(); });
  const f = await fixture(restStore(database)); armed = true;
  const first = f.open().delete(f.subject, f.intent); await entered.promise;
  const second = { ...f.intent, deletionId: randomUUID() }; await f.open().delete(f.subject, second);
  const completed = await f.open().inspect(f.subject, second), b = await freshB(f);
  release.resolve(); await first; await preserved(f, b);
  assert.ok(database.conflicts > 0); assert.deepEqual(await f.open().inspect(f.subject, second), completed);
  assert.equal((await f.open().inspect(f.subject, f.intent)).status, 'complete');
});

test('actual process death after unlink commit resumes the durable original intent in a fresh process', { timeout: 15000 }, async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const f = await fixture(restStore(database));
  const imports = Object.fromEntries(['account-deletion', 'account-history', 'playtest-ledger'].map(name => [name, new URL(`../src/${name}.js`, import.meta.url).href]));
  const childSource = `
    import { AccountDeletion } from ${JSON.stringify(imports['account-deletion'])};
    import { AccountHistory } from ${JSON.stringify(imports['account-history'])};
    import { FirebasePlaytestLedger } from ${JSON.stringify(imports['playtest-ledger'])};
    const [origin, subject, intentJson, mode] = process.argv.slice(1), intent = JSON.parse(intentJson);
    if (!/^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(origin)) throw new Error('Local fixture only');
    const writer = new FirebasePlaytestLedger({ databaseUrl: origin, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl: async (url, options) => {
      if (new URL(url).origin !== origin) throw new Error('Unexpected fixture origin');
      const response = await fetch(url, options);
      if (mode === 'interrupt' && options.method === 'PUT' && url.includes('/account-history/subjects/') && options.body === 'null' && response.ok) {
        process.send({ unlinked: true }); await new Promise(() => {});
      }
      return response;
    } });
    writer.accessToken = async () => 'local-fixture-only';
    const service = new AccountDeletion({ accountHistory: new AccountHistory({ store: writer }), competitionEraser: { eraseAccount: async () => ({ erased: true }) } });
    const result = await service.delete(subject, intent); process.send({ result }); process.disconnect();
  `;
  const workers = [];
  t.after(async () => { for (const child of workers) if (child.exitCode === null && child.signalCode === null) { const done = once(child, 'exit'); child.kill('SIGKILL'); await done; } });
  function open(mode) {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', childSource, database.url, f.subject, JSON.stringify(f.intent), mode], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP },
    });
    workers.push(child); let errors = ''; child.stderr.on('data', data => { errors += data; });
    const message = new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); child.once('exit', code => reject(new Error(`Child exited ${code}: ${errors}`))); });
    return { child, message };
  }
  const first = open('interrupt'); assert.equal((await first.message).unlinked, true);
  const died = once(first.child, 'exit'); first.child.kill('SIGKILL'); await died;
  assert.equal(await f.history.existingAccount(f.subject), null);
  assert.equal((await f.open().inspect(f.subject, f.intent)).step, 3, 'unlink applied before its checkpoint acknowledgement');
  const b = await freshB(f), replacement = open('resume'), done = once(replacement.child, 'exit');
  assert.equal((await replacement.message).result.status, 'complete'); assert.equal((await done)[0], 0); await preserved(f, b);
  assert.equal((await f.open().inspect(f.subject, f.intent)).targetAccountId, f.a);
});

for (const waitAt of ['mapping', 'availability']) test(`same-intent admission racing ${waitAt} failure replays its newly bound original target`, async () => {
  const f = await fixture(), original = f.open(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  const method = waitAt === 'mapping' ? 'existingAccount' : 'isAccountAvailable', lookup = original.history[method].bind(original.history);
  original.history[method] = async (...args) => { entered.resolve(); await release.promise; return lookup(...args); };
  const outcome = original.delete(f.subject, f.intent).then(value => ({ value }), error => ({ error }));
  await entered.promise;
  try {
    await f.open().delete(f.subject, f.intent); const b = await freshB(f);
    release.resolve(); const result = await outcome;
    assert.equal(result.error?.code, undefined); assert.deepEqual(result.value, { ...f.intent, step: 5, status: 'complete' });
    await preserved(f, b); assert.deepEqual(f.erased, [f.a], 'completed replay must not restart effects');
  } finally { release.resolve(); await outcome; }
});

for (const mismatch of ['missing ID', 'different target', 'foreign subject']) test(`failed admission never creates a binding after a raced ${mismatch}`, async () => {
  const f = await fixture(), original = f.open(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  const stale = mismatch === 'missing ID' ? { ...f.intent, deletionId: randomUUID() }
    : mismatch === 'different target' ? { ...f.intent, targetAccountId: 'acct_foreign' } : f.intent;
  const subject = mismatch === 'foreign subject' ? 'foreign-subject' : f.subject;
  const lookup = original.history.existingAccount.bind(original.history);
  original.history.existingAccount = async (...args) => { entered.resolve(); await release.promise; return lookup(...args); };
  const outcome = original.delete(subject, stale).then(value => ({ value }), error => ({ error })); await entered.promise;
  try {
    await f.open().delete(f.subject, f.intent); const b = await freshB(f), before = structuredClone(f.store.values);
    release.resolve(); const result = await outcome;
    assert.equal(result.error?.code, mismatch === 'different target' ? 'ACCOUNT_DELETION_CONFLICT' : 'ACCOUNT_DELETION_TARGET_CHANGED');
    assert.deepEqual(f.store.values, before, 'failed authority may only inspect the new journal, never bind another intent');
    await preserved(f, b); assert.deepEqual(f.erased, [f.a]);
  } finally { release.resolve(); await outcome; }
});

const participantsReceipt = (participant, intent) => ({ participant, ...intent, erased: true });
const participantsRow = (intent, step, extra = {}) => ({ ...intent, step, createdAt: 11, ...(step === 5 ? { completedAt: 29 } : {}), ...extra });
const participantsOpen = (f, cleanupParticipants, options = {}) => new AccountDeletion({
  accountHistory: new AccountHistory({ store: f.store }), competitionEraser: f.eraser,
  requireCleanupParticipants: true, cleanupParticipants, now: () => 100, ...options,
});

function readinessWatch(f) {
  const key = journal(f.subject), initial = f.store.values.get(key), hadRoot = f.store.values.has(key);
  const bytes = JSON.stringify([...f.store.values]), writes = [], set = f.store.values.set.bind(f.store.values);
  f.store.values.set = (path, value) => { writes.push(path); return set(path, value); };
  return () => {
    assert.deepEqual(writes, [], 'Unavailable adapters must refuse before any actual storage mutation');
    assert.equal(f.store.values.has(key), hadRoot); assert.equal(f.store.values.get(key), initial, 'Journal persistence identity must be retained');
    assert.equal(JSON.stringify([...f.store.values]), bytes, 'Every original row and field must remain byte-identical');
  };
}

for (const seed of ['missing-root', 'unrelated-v1']) for (const missing of ['authorContent', 'trackerAccount', 'communityInbox', 'competition']) {
  if (seed === 'missing-root' && missing === 'competition') continue; // Existing outstanding-competition control covers this case.
  test(`readiness ${missing} with ${seed} cannot persist a new operation or promote unrelated rows`, async () => {
    const f = await fixture(), calls = [];
    if (seed === 'unrelated-v1') {
      const other = { deletionId: randomUUID(), targetAccountId: 'acct_other' };
      await f.store.write(journal(f.subject), { schemaVersion: 1, operations: { [other.deletionId]: participantsRow(other, 5) } });
    }
    const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].filter(name => name !== missing)
      .map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
    const service = participantsOpen(f, cleanup, missing === 'competition' ? { competitionEraser: null } : {}), unchanged = readinessWatch(f);
    for (const method of ['closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget']) service.history[method] = () => assert.fail('Unready construction reached ' + method);
    await assert.rejects(service.delete(f.subject, f.intent), unavailable);
    assert.deepEqual(calls, []); assert.deepEqual(f.erased, []); unchanged();
  });
}

for (const step of [0, 1]) test(`readiness outstanding competition at bound v1 phase ${step} cannot promote journal`, async () => {
  const f = await fixture(), other = { deletionId: randomUUID(), targetAccountId: 'acct_other' }, calls = [];
  await f.store.write(journal(f.subject), { schemaVersion: 1, operations: {
    [f.intent.deletionId]: participantsRow(f.intent, step), [other.deletionId]: participantsRow(other, 5),
  } });
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
  const service = participantsOpen(f, cleanup, { competitionEraser: null }), unchanged = readinessWatch(f);
  for (const method of ['closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget']) service.history[method] = () => assert.fail('Missing competition reached ' + method);
  await assert.rejects(service.delete(f.subject, f.intent), unavailable);
  assert.deepEqual(calls, []); assert.deepEqual(f.erased, []); unchanged();
});

test('readiness exact completed v3 replay and read-only projections need no adapters or journal mutation', async () => {
  const f = await fixture(), pending = { deletionId: randomUUID(), targetAccountId: 'acct_other' };
  await f.store.write(journal(f.subject), { schemaVersion: 3, operations: {
    [f.intent.deletionId]: participantsRow(f.intent, 5, { participants: {
      authorContent: participantsReceipt('authorContent', f.intent), trackerAccount: participantsReceipt('trackerAccount', f.intent),
      communityInbox: participantsReceipt('communityInbox', f.intent),
    } }), [pending.deletionId]: participantsRow(pending, 5),
  } });
  const service = participantsOpen(f, undefined, { competitionEraser: null }), unchanged = readinessWatch(f);
  assert.deepEqual(await service.inspect(f.subject, f.intent), { ...f.intent, step: 5, status: 'complete' });
  const context = await service.context(f.subject);
  assert.equal(context.targetAccountId, f.a); assert.equal(context.available, true);
  assert.deepEqual(context.pendingDeletions, [{ ...pending, step: 4, status: 'pending' }]);
  for (const method of ['existingAccount', 'isAccountAvailable', 'closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget']) service.history[method] = () => assert.fail('Complete replay used ' + method);
  assert.deepEqual(await service.delete(f.subject, f.intent), { ...f.intent, step: 5, status: 'complete' }); unchanged();
});

for (const at of ['mapping reread', 'binding CAS']) test(`readiness ${at} accepts a raced complete binding without adapters or recapturing B`, async () => {
  const f = await fixture(), entered = Promise.withResolvers(), release = Promise.withResolvers(), calls = [];
  const service = participantsOpen(f, undefined, { competitionEraser: null });
  if (at === 'mapping reread') {
    const lookup = service.history.existingAccount.bind(service.history);
    service.history.existingAccount = async subject => { entered.resolve(); await release.promise; return lookup(subject); };
  } else {
    const available = service.history.isAccountAvailable.bind(service.history);
    service.history.isAccountAvailable = async accountId => {
      const original = await available(accountId);
      entered.resolve(); await release.promise; return original;
    };
  }
  const outcome = service.delete(f.subject, f.intent).then(value => ({ value }), error => ({ error }));
  assert.equal(await Promise.race([entered.promise.then(() => true), outcome.then(() => false)]), true);
  try {
    const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push({ name, ...intent }); return participantsReceipt(name, intent); }]));
    await participantsOpen(f, cleanup).delete(f.subject, f.intent); const b = await freshB(f), unchanged = readinessWatch(f);
    release.resolve(); const result = await outcome;
    assert.equal(result.error, undefined); assert.deepEqual(result.value, { ...f.intent, step: 5, status: 'complete' });
    assert.deepEqual(calls.map(item => item.name), ['authorContent', 'trackerAccount', 'communityInbox']);
    assert.ok(calls.every(item => item.targetAccountId === f.a)); unchanged(); await preserved(f, b);
  } finally { release.resolve(); await outcome; }
});

test('participants opted legacy step5 inspection projects pending without writing or consulting current mapping', async () => {
  const f = await fixture(), legacy = { schemaVersion: 1, operations: { [f.intent.deletionId]: participantsRow(f.intent, 5) } };
  await f.store.write(journal(f.subject), legacy);
  const before = structuredClone(f.store.values), service = participantsOpen(f, {});
  service.history.existingAccount = service.history.isAccountAvailable = () => assert.fail('Exact inspection consulted current identity');
  f.store.write = f.store.update = () => assert.fail('Inspection wrote or promoted journal');
  assert.deepEqual(await service.inspect(f.subject, f.intent), { ...f.intent, step: 4, status: 'pending' });
  assert.deepEqual(f.store.values, before);
});

test('participants explicit legacy completed replay checkpoints all cleanup receipts without rerunning old phases', async () => {
  const f = await fixture(), original = participantsRow(f.intent, 5), calls = [];
  await f.store.write(journal(f.subject), { schemaVersion: 1, operations: { [f.intent.deletionId]: original } });
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => {
    calls.push(name); assert.deepEqual(intent, f.intent);
    return participantsReceipt(name, intent);
  }]));
  const service = participantsOpen(f, cleanup);
  for (const method of ['existingAccount', 'isAccountAvailable', 'closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget']) service.history[method] = () => assert.fail('Completed binding replayed ' + method);
  service.eraser = null;
  assert.deepEqual(await service.delete(f.subject, f.intent), { ...f.intent, step: 5, status: 'complete' });
  assert.deepEqual(calls, ['authorContent', 'trackerAccount', 'communityInbox']);
  const saved = await f.store.read(journal(f.subject));
  assert.equal(saved.schemaVersion, 3);
  assert.deepEqual(saved.operations[f.intent.deletionId], { ...original, participants: {
    authorContent: participantsReceipt('authorContent', f.intent), trackerAccount: participantsReceipt('trackerAccount', f.intent),
    communityInbox: participantsReceipt('communityInbox', f.intent),
  } });
});

test('participants opted context exposes every old pending phase beside B without promoting or exposing internal receipts', async () => {
  const f = await fixture(); await f.history.detachDeletionTarget(f.subject, f.a); const b = await freshB(f);
  const operations = Object.fromEntries(Array.from({ length: 6 }, (_, step) => {
    const intent = { deletionId: randomUUID(), targetAccountId: f.a }; return [intent.deletionId, participantsRow(intent, step)];
  }));
  await f.store.write(journal(f.subject), { schemaVersion: 1, operations });
  const service = participantsOpen(f, {}), before = structuredClone(f.store.values);
  f.store.write = f.store.update = () => assert.fail('Participants read mutated journal');
  const context = await service.context(f.subject);
  assert.equal(context.targetAccountId, b.b); assert.equal(context.available, true); assert.equal(context.pendingDeletions.length, 6);
  for (const row of Object.values(operations)) {
    const expected = { deletionId: row.deletionId, targetAccountId: row.targetAccountId, step: Math.min(row.step, 4), status: 'pending' };
    assert.deepEqual(await service.inspect(f.subject, { deletionId: row.deletionId, targetAccountId: row.targetAccountId }), expected);
    assert.deepEqual(context.pendingDeletions.find(item => item.deletionId === row.deletionId), expected);
  }
  assert.deepEqual(f.store.values, before); await preserved(f, b);
});

test('participants sparse v2 read projection remains pending without inbox receipt and default callers reject v2', async () => {
  const f = await fixture(), author = participantsReceipt('authorContent', f.intent), tracker = participantsReceipt('trackerAccount', f.intent);
  for (const receipts of [undefined, {}, { authorContent: author }, { authorContent: author, trackerAccount: tracker }]) {
    const row = participantsRow(f.intent, 5, receipts === undefined ? {} : { participants: receipts });
    await f.store.write(journal(f.subject), { schemaVersion: 2, operations: { [f.intent.deletionId]: row } });
    const before = structuredClone(f.store.values), opted = participantsOpen(f, {}), normal = f.open();
    assert.deepEqual(await opted.inspect(f.subject, f.intent), { ...f.intent, step: 4, status: 'pending' });
    assert.equal((await opted.context(f.subject)).pendingDeletions.length, 1);
    for (const operation of [() => normal.context(f.subject), () => normal.inspect(f.subject, f.intent), () => normal.delete(f.subject, f.intent)]) await assert.rejects(operation(), unavailable);
    assert.deepEqual(f.store.values, before); assert.deepEqual(f.erased, []);
  }
});

test('participants new binding closes leases then checkpoints ordered exact immutable cleanup receipts before legacy effects', async () => {
  const f = await fixture(), calls = [];
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => {
    calls.push(name); assert.deepEqual(intent, f.intent); assert.equal(Object.isFrozen(intent), true);
    const row = (await f.store.read(journal(f.subject))).operations[f.intent.deletionId];
    assert.equal(row.step, 1); assert.equal(row.createdAt, 100);
    assert.deepEqual(await f.store.read(path('verified-progress', f.a)), { closed: true });
    assert.deepEqual(await f.store.read(path('exploration-enrollments', f.a)), { closed: true });
    if (name === 'authorContent') assert.equal(Object.hasOwn(row, 'participants'), false);
    else assert.deepEqual(row.participants, { authorContent: participantsReceipt('authorContent', f.intent),
      ...(name === 'communityInbox' ? { trackerAccount: participantsReceipt('trackerAccount', f.intent) } : {}) });
    return { erased: true, targetAccountId: intent.targetAccountId, deletionId: intent.deletionId, participant: name };
  }]));
  const service = participantsOpen(f, cleanup, { competitionEraser: { async eraseAccount(id) {
    calls.push('competition'); assert.equal(id, f.a);
    const row = (await f.store.read(journal(f.subject))).operations[f.intent.deletionId];
    assert.equal(row.step, 1); assert.deepEqual(Object.keys(row.participants).sort(), ['authorContent', 'communityInbox', 'trackerAccount']); return { erased: true };
  } } });
  for (const [method, name, expectedStep] of [['closeDeletionTarget', 'close', 0], ['purgeDeletionTarget', 'purge', 2], ['detachDeletionTarget', 'detach', 3]]) {
    const original = service.history[method].bind(service.history);
    service.history[method] = async (...args) => {
      calls.push(name); const root = await f.store.read(journal(f.subject)), row = root.operations[f.intent.deletionId];
      assert.equal(root.schemaVersion, 3); assert.equal(row.step, expectedStep); assert.equal(row.targetAccountId, f.a);
      return original(...args);
    };
  }
  assert.deepEqual(await service.delete(f.subject, f.intent), { ...f.intent, step: 5, status: 'complete' });
  assert.deepEqual(calls, ['close', 'authorContent', 'trackerAccount', 'communityInbox', 'competition', 'purge', 'detach']);
});

for (const step of [1, 2, 3, 4, 5]) test(`participants old advanced phase ${step} backfills on original A without identity lookup or repeated old effects`, async () => {
  const f = await fixture(), original = participantsRow(f.intent, step), otherIntent = { deletionId: randomUUID(), targetAccountId: 'acct_other' }, other = participantsRow(otherIntent, 5);
  await f.history.detachDeletionTarget(f.subject, f.a); const b = await freshB(f);
  await f.store.write(journal(f.subject), { schemaVersion: 1, operations: { [f.intent.deletionId]: original, [otherIntent.deletionId]: other } });
  const calls = [], cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => {
    calls.push(name); assert.deepEqual(intent, f.intent);
    const row = (await f.store.read(journal(f.subject))).operations[f.intent.deletionId];
    for (const key of Object.keys(original)) assert.deepEqual(row[key], original[key]);
    return participantsReceipt(name, intent);
  }]));
  const service = participantsOpen(f, cleanup, { competitionEraser: step < 2 ? { async eraseAccount(id) { calls.push('competition'); assert.equal(id, f.a); return { erased: true }; } } : null });
  service.history.existingAccount = service.history.isAccountAvailable = () => assert.fail('Bound replay consulted current identity');
  for (const [method, name, attained] of [['closeDeletionTarget', 'close', 1], ['purgeDeletionTarget', 'purge', 3], ['detachDeletionTarget', 'detach', 4]]) {
    const originalMethod = service.history[method].bind(service.history);
    service.history[method] = async (...args) => { assert.ok(step < attained, 'Old phase repeated: ' + name); calls.push(name); return originalMethod(...args); };
  }
  assert.equal((await service.delete(f.subject, f.intent)).status, 'complete');
  assert.deepEqual(calls, ['authorContent', 'trackerAccount', 'communityInbox', ...(step < 2 ? ['competition'] : []), ...(step < 3 ? ['purge'] : []), ...(step < 4 ? ['detach'] : [])]);
  const saved = await f.store.read(journal(f.subject)); assert.equal(saved.schemaVersion, 3);
  assert.equal(saved.operations[f.intent.deletionId].createdAt, original.createdAt);
  if (step === 5) assert.equal(saved.operations[f.intent.deletionId].completedAt, original.completedAt);
  assert.deepEqual(saved.operations[otherIntent.deletionId], other); await preserved(f, b);
});

test('participants no client fields wrong subject or reused target can grant cleanup authority', async () => {
  const f = await fixture(), calls = [], cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
  const service = participantsOpen(f, cleanup), before = structuredClone(f.store.values);
  for (const extra of [{ participants: {} }, { requireCleanupParticipants: true }, { step: 5 }, { schemaVersion: 2 }, { cleanupParticipants: {} }]) {
    await assert.rejects(service.delete(f.subject, { ...f.intent, ...extra }), { code: 'ACCOUNT_DELETION_INPUT' });
  }
  await assert.rejects(service.delete('foreign-subject', f.intent), { code: 'ACCOUNT_DELETION_TARGET_CHANGED' });
  await assert.rejects(service.delete(f.subject, { ...f.intent, targetAccountId: 'acct_other' }), { code: 'ACCOUNT_DELETION_TARGET_CHANGED' });
  assert.deepEqual(f.store.values, before); assert.deepEqual(calls, []);
  await f.store.write(journal(f.subject), { schemaVersion: 1, operations: { [f.intent.deletionId]: participantsRow(f.intent, 5) } });
  const bound = structuredClone(f.store.values);
  await assert.rejects(service.delete(f.subject, { ...f.intent, targetAccountId: 'acct_other' }), { code: 'ACCOUNT_DELETION_CONFLICT' });
  assert.deepEqual(f.store.values, bound); assert.deepEqual(calls, []);
});

for (const step of [0, 2, 5]) for (const missing of ['authorContent', 'trackerAccount', 'communityInbox']) test(`participants missing ${missing} at old phase ${step} blocks every pending effect`, async () => {
  const f = await fixture(), calls = [], original = participantsRow(f.intent, step);
  const other = { deletionId: randomUUID(), targetAccountId: 'acct_other' };
  await f.store.write(journal(f.subject), { schemaVersion: 1, operations: { [f.intent.deletionId]: original, [other.deletionId]: participantsRow(other, 5) } });
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].filter(name => name !== missing).map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
  const service = participantsOpen(f, cleanup), personal = structuredClone([...f.store.values].filter(([key]) => key !== journal(f.subject)));
  const unchanged = readinessWatch(f);
  for (const method of ['closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget']) service.history[method] = () => assert.fail('Missing participant allowed ' + method);
  await assert.rejects(service.delete(f.subject, f.intent), unavailable);
  assert.deepEqual(calls, []); assert.deepEqual(f.erased, []);
  assert.deepEqual([...f.store.values].filter(([key]) => key !== journal(f.subject)), personal);
  const row = (await f.store.read(journal(f.subject))).operations[f.intent.deletionId];
  for (const key of Object.keys(original)) assert.deepEqual(row[key], original[key]);
  unchanged();
});

test('participants outstanding competition adapter is required before either cleanup effect', async () => {
  const f = await fixture(), calls = [];
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
  const service = participantsOpen(f, cleanup, { competitionEraser: null });
  const unchanged = readinessWatch(f);
  service.history.closeDeletionTarget = () => assert.fail('Missing outstanding legacy adapter allowed lease closure');
  await assert.rejects(service.delete(f.subject, f.intent), unavailable);
  assert.deepEqual(calls, []); assert.equal(await f.history.isAccountAvailable(f.a), true);
  unchanged();
});

for (const participant of ['authorContent', 'trackerAccount', 'communityInbox']) test(`participants ${participant} rejects every incomplete foreign falsy or extra receipt before advancing`, async () => {
  const f = await fixture(), exact = participantsReceipt(participant, f.intent);
  const invalid = [undefined, null, false, {}, { erased: true }, { ...exact, erased: false }, { ...exact, erased: 'true' },
    { ...exact, participant: participant === 'authorContent' ? 'trackerAccount' : 'authorContent' }, { ...exact, deletionId: randomUUID() },
    { ...exact, targetAccountId: 'acct_other' }, { ...exact, extra: true }];
  for (const result of invalid) {
    const original = participantsRow(f.intent, 1, participant !== 'authorContent' ? { participants: {
      authorContent: participantsReceipt('authorContent', f.intent),
      ...(participant === 'communityInbox' ? { trackerAccount: participantsReceipt('trackerAccount', f.intent) } : {}),
    } } : {});
    await f.store.write(journal(f.subject), { schemaVersion: 3, operations: { [f.intent.deletionId]: original } });
    const calls = [], cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push(name); return name === participant ? result : participantsReceipt(name, intent); }]));
    const before = structuredClone(f.store.values);
    await assert.rejects(participantsOpen(f, cleanup).delete(f.subject, f.intent), unavailable);
    assert.deepEqual(calls, [participant]); assert.deepEqual(f.store.values, before); assert.deepEqual(f.erased, []);
  }
});

test('participants malformed roots receipts and ordering never repair or run effects', async () => {
  const f = await fixture(), receipt = participantsReceipt('authorContent', f.intent), tracker = participantsReceipt('trackerAccount', f.intent), calls = [];
  const rows = [participantsRow(f.intent, 0, { participants: { authorContent: receipt } }),
    participantsRow(f.intent, 1, { participants: { trackerAccount: tracker } }),
    ...[null, false, [], { authorContent: null }, { authorContent: false }, { authorContent: receipt, unknown: receipt }, { authorContent: { ...receipt, extra: true } }]
      .map(participants => participantsRow(f.intent, 1, { participants }))];
  const roots = rows.map(row => ({ schemaVersion: 2, operations: { [f.intent.deletionId]: row } }));
  roots.push({ schemaVersion: 1, operations: { [f.intent.deletionId]: participantsRow(f.intent, 1, { participants: { authorContent: receipt } }) } },
    { schemaVersion: 4, operations: {} }, { schemaVersion: 2, operations: null }, { schemaVersion: 2, operations: {}, extra: true });
  for (const version of [2, 3]) roots.push({ schemaVersion: version, operations: { [f.intent.deletionId]: participantsRow(f.intent, 1, {
    participants: { communityInbox: participantsReceipt('communityInbox', f.intent) },
  }) } });
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
  for (const root of roots) {
    await f.store.write(journal(f.subject), root); const before = structuredClone(f.store.values), service = participantsOpen(f, cleanup);
    for (const operation of [() => service.context(f.subject), () => service.inspect(f.subject, f.intent), () => service.delete(f.subject, f.intent)]) await assert.rejects(operation(), unavailable);
    assert.deepEqual(f.store.values, before); assert.deepEqual(calls, []); assert.deepEqual(f.erased, []);
  }
});

for (const ack of ['undefined', 'null', 'false', 'stale', 'missing-receipt', 'wrong-receipt', 'wrong-target', 'wrong-time', 'wrong-unrelated', 'missing-unrelated']) {
  test(`participants exact full checkpoint ${ack} ACK cannot authorize the next cleanup effect`, async () => {
    const f = await fixture(), otherIntent = { deletionId: randomUUID(), targetAccountId: 'acct_other' };
    const initial = { schemaVersion: 2, operations: { [f.intent.deletionId]: participantsRow(f.intent, 1), [otherIntent.deletionId]: participantsRow(otherIntent, 5) } };
    await f.store.write(journal(f.subject), initial);
    const update = f.store.update.bind(f.store), calls = []; let reached = false;
    f.store.update = async (key, change) => {
      const value = await update(key, change);
      if (key !== journal(f.subject) || reached || !value.operations[f.intent.deletionId].participants?.authorContent) return value;
      reached = true;
      if (ack === 'undefined') return undefined; if (ack === 'null') return null; if (ack === 'false') return false; if (ack === 'stale') return initial;
      const wrong = structuredClone(value), row = wrong.operations[f.intent.deletionId];
      if (ack === 'missing-receipt') delete row.participants.authorContent;
      if (ack === 'wrong-receipt') row.participants.authorContent.targetAccountId = 'acct_other';
      if (ack === 'wrong-target') row.targetAccountId = 'acct_other';
      if (ack === 'wrong-time') row.createdAt++;
      if (ack === 'wrong-unrelated') wrong.operations[otherIntent.deletionId].createdAt++;
      if (ack === 'missing-unrelated') delete wrong.operations[otherIntent.deletionId];
      return wrong;
    };
    const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
    await assert.rejects(participantsOpen(f, cleanup).delete(f.subject, f.intent), unavailable);
    assert.equal(reached, true); assert.deepEqual(calls, ['authorContent']); assert.deepEqual(f.erased, []);
    assert.equal((await f.store.read(journal(f.subject))).operations[f.intent.deletionId].step, 1);
  });
}

test('participants admission requires a computed journal candidate before any effect', async () => {
  const f = await fixture(), update = f.store.update.bind(f.store), calls = [];
  f.store.update = async (key, change) => key === journal(f.subject) ? { schemaVersion: 2, operations: { [f.intent.deletionId]: participantsRow(f.intent, 0, { createdAt: 100 }) } } : update(key, change);
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
  const service = participantsOpen(f, cleanup); service.history.closeDeletionTarget = () => assert.fail('Uncomputed admission acknowledged');
  await assert.rejects(service.delete(f.subject, f.intent), unavailable);
  assert.deepEqual(calls, []); assert.deepEqual(f.erased, []); assert.equal(await f.store.read(journal(f.subject)), null);
});

for (const rollback of ['participant', 'version']) test(`participants repeated CAS rejects observed ${rollback} rollback before later effects`, async () => {
  const f = await fixture(), initial = { schemaVersion: 3, operations: {
    [f.intent.deletionId]: participantsRow(f.intent, 1, { participants: { authorContent: participantsReceipt('authorContent', f.intent) } }),
  } };
  await f.store.write(journal(f.subject), initial);
  const before = structuredClone(f.store.values), update = f.store.update.bind(f.store), calls = []; let reached = false;
  f.store.update = async (key, change) => {
    if (key !== journal(f.subject)) return update(key, change);
    const current = structuredClone(await f.store.read(key)); change(structuredClone(current));
    const stale = structuredClone(current); delete stale.operations[f.intent.deletionId].participants;
    if (rollback === 'version') stale.schemaVersion = 1;
    reached = true; return change(stale);
  };
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => { calls.push(name); return participantsReceipt(name, intent); }]));
  await assert.rejects(participantsOpen(f, cleanup).delete(f.subject, f.intent), unavailable);
  assert.equal(reached, true); assert.deepEqual(calls, ['trackerAccount']); assert.deepEqual(f.erased, []); assert.deepEqual(f.store.values, before);
});

function nativeCleanupService(store, effects, legacyCalls, onEffect = () => {}) {
  const history = new AccountHistory({ store });
  const unexpected = name => () => { legacyCalls.push(name); throw new Error('Completed legacy phase repeated: ' + name); };
  for (const name of ['closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget']) history[name] = unexpected(name);
  const erase = participant => async intent => {
    const receipt = participantsReceipt(participant, intent);
    effects.push(receipt);
    onEffect(participant, intent);
    return receipt;
  };
  return new AccountDeletion({ accountHistory: history, competitionEraser: { eraseAccount: unexpected('competition') },
    requireCleanupParticipants: true, cleanupParticipants: { authorContent: erase('authorContent'), trackerAccount: erase('trackerAccount'), communityInbox: erase('communityInbox') } });
}

test('participants native 412 preserves concurrent receipts for the original and unrelated completed intents', { timeout: 10000 }, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let holdPath;
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path: key }) => {
    if (key === holdPath) { holdPath = undefined; entered.resolve(); await release.promise; }
  } });
  t.after(async () => { release.resolve(); await database.close(); });
  const f = await fixture(restStore(database)), key = journal(f.subject);
  await f.open().delete(f.subject, f.intent);
  const other = { deletionId: randomUUID(), targetAccountId: await f.history.ensureAccount(f.subject) };
  await f.open().delete(f.subject, other);
  const before = (await f.store.read(key)).operations, b = await freshB(f);
  assert.notEqual(b.b, other.targetAccountId);
  const effects = [], legacyCalls = [];
  const first = nativeCleanupService(restStore(database), effects, legacyCalls, participant => {
    if (participant === 'authorContent') holdPath = '/' + key;
  });
  const outcome = first.delete(f.subject, f.intent).then(value => ({ value }), error => ({ error }));
  try {
    assert.equal(await Promise.race([entered.promise.then(() => true), outcome.then(() => false)]), true, 'hold the first author receipt PUT');
    const held = await f.store.read(key);
    assert.equal(held.schemaVersion, 3);
    assert.deepEqual(held.operations, before, 'author effect happened before its receipt was durable');
    const winner = nativeCleanupService(restStore(database), effects, legacyCalls);
    await winner.delete(f.subject, other);
    await winner.delete(f.subject, f.intent);
    const committed = await f.store.read(key);
    for (const intent of [f.intent, other]) {
      assert.deepEqual(committed.operations[intent.deletionId], { ...before[intent.deletionId], participants: {
        authorContent: participantsReceipt('authorContent', intent), trackerAccount: participantsReceipt('trackerAccount', intent), communityInbox: participantsReceipt('communityInbox', intent) } });
    }
    release.resolve();
    const result = await outcome;
    assert.ifError(result.error);
    assert.deepEqual(result.value, { ...f.intent, step: 5, status: 'complete' });
    assert.equal(database.conflicts, 1);
    assert.deepEqual(await f.store.read(key), committed);
    assert.deepEqual(effects, [participantsReceipt('authorContent', f.intent), participantsReceipt('authorContent', other),
      participantsReceipt('trackerAccount', other), participantsReceipt('communityInbox', other), participantsReceipt('authorContent', f.intent),
      participantsReceipt('trackerAccount', f.intent), participantsReceipt('communityInbox', f.intent)]);
    assert.deepEqual(legacyCalls, []);
    await preserved(f, b);
  } finally { release.resolve(); await outcome; }
});

for (const committed of [false, true]) test(`participants fresh instance resumes after ${committed ? 'lost native receipt ACK' : 'interrupted receipt PUT'}`, async t => {
  const database = await startCompetitionRestFixture();
  t.after(() => database.close());
  const f = await fixture(restStore(database)), key = journal(f.subject);
  await f.open().delete(f.subject, f.intent);
  const original = (await f.store.read(key)).operations[f.intent.deletionId], b = await freshB(f);
  const effects = [], legacyCalls = [], writer = restStore(database), send = writer.fetch.bind(writer);
  let interrupted = false;
  writer.fetch = async (url, options) => {
    if (!interrupted && new URL(url).pathname === '/' + key && options.method === 'PUT' && options.headers['if-match']
        && JSON.parse(options.body).operations[f.intent.deletionId]?.participants?.authorContent) {
      interrupted = true;
      if (committed) {
        const response = await send(url, options);
        assert.equal(response.status, 200);
        await response.arrayBuffer();
      }
      throw new Error('Participant checkpoint transport interrupted');
    }
    return send(url, options);
  };
  const author = participantsReceipt('authorContent', f.intent), tracker = participantsReceipt('trackerAccount', f.intent), inbox = participantsReceipt('communityInbox', f.intent);
  await assert.rejects(nativeCleanupService(writer, effects, legacyCalls).delete(f.subject, f.intent), unavailable);
  assert.equal(interrupted, true);
  assert.deepEqual(effects, [author], 'an unknown checkpoint must end the call before tracker cleanup');
  const interruptedRoot = await f.store.read(key);
  assert.equal(interruptedRoot.schemaVersion, 3);
  assert.deepEqual(interruptedRoot.operations[f.intent.deletionId], { ...original, ...(committed ? { participants: { authorContent: author } } : {}) });
  const fresh = nativeCleanupService(restStore(database), effects, legacyCalls);
  assert.deepEqual(await fresh.inspect(f.subject, f.intent), { ...f.intent, step: 4, status: 'pending' });
  const complete = { ...f.intent, step: 5, status: 'complete' };
  assert.deepEqual(await fresh.delete(f.subject, f.intent), complete);
  const final = await f.store.read(key);
  assert.deepEqual(final.operations[f.intent.deletionId], { ...original, participants: { authorContent: author, trackerAccount: tracker, communityInbox: inbox } });
  assert.deepEqual(await nativeCleanupService(restStore(database), effects, legacyCalls).delete(f.subject, f.intent), complete);
  assert.deepEqual(effects, committed ? [author, tracker, inbox] : [author, author, tracker, inbox]);
  assert.deepEqual(legacyCalls, []);
  assert.deepEqual(await f.store.read(key), final);
  await preserved(f, b);
});

for (const location of ['read', 'CAS', 'ACK']) test(`participants rejects an accessor on the stored receipt map during ${location} without executing it`, async () => {
  const f = await fixture(), initial = { schemaVersion: 3, operations: { [f.intent.deletionId]: participantsRow(f.intent, 1) } };
  await f.store.write(journal(f.subject), initial);
  let getters = 0;
  function malformed(value) {
    const copy = structuredClone(value), row = copy.operations[f.intent.deletionId], receipts = row.participants ?? {};
    Object.defineProperty(row, 'participants', { enumerable: true, get() { getters++; return receipts; } });
    return copy;
  }
  const effects = [], service = participantsOpen(f, Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => {
    effects.push(name); return participantsReceipt(name, intent);
  }])));
  if (location === 'read') {
    await f.store.write(journal(f.subject), malformed(initial));
    await assert.rejects(service.inspect(f.subject, f.intent), unavailable);
  } else {
    const update = f.store.update.bind(f.store);
    f.store.update = async (key, change) => {
      if (key !== journal(f.subject)) return update(key, change);
      if (location === 'CAS') return change(malformed(await f.store.read(key)));
      return malformed(await update(key, change));
    };
    await assert.rejects(service.delete(f.subject, f.intent), unavailable);
  }
  assert.equal(getters, 0);
  assert.deepEqual(effects, location === 'read' ? [] : ['authorContent']);
  assert.deepEqual(f.erased, []);
});

for (const rollback of ['version', 'receipt']) test(`participants failed admission rejects an observed ${rollback} rollback on its binding reread`, async () => {
  const f = await fixture(), other = { ...f.intent, deletionId: randomUUID() };
  await f.history.detachDeletionTarget(f.subject, f.a);
  const b = await freshB(f), key = journal(f.subject);
  await f.store.write(key, { schemaVersion: 2, operations: { [other.deletionId]: participantsRow(other, 5, {
    participants: { authorContent: participantsReceipt('authorContent', other) },
  }) } });
  const effects = [], service = participantsOpen(f, Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async intent => {
    effects.push(name); return participantsReceipt(name, intent);
  }])));
  const raced = { schemaVersion: rollback === 'version' ? 1 : 2, operations: {
    [other.deletionId]: participantsRow(other, 5), [f.intent.deletionId]: participantsRow(f.intent, 5),
  } };
  const lookup = service.history.existingAccount.bind(service.history);
  service.history.existingAccount = async subject => {
    await f.store.write(key, raced);
    return lookup(subject);
  };
  await assert.rejects(service.delete(f.subject, f.intent), unavailable);
  assert.deepEqual(effects, []);
  assert.deepEqual(await f.store.read(key), raced);
  await preserved(f, b);
});

for (const version of [1, 2]) test(`inbox cleanup promotes completed v${version} before callbacks and preserves fixed history`, async () => {
  const f = await fixture(), calls = [], prior = version === 2 ? {
    authorContent: participantsReceipt('authorContent', f.intent), trackerAccount: participantsReceipt('trackerAccount', f.intent),
  } : undefined;
  const original = participantsRow(f.intent, 5, prior ? { participants: prior } : {});
  const other = { deletionId: randomUUID(), targetAccountId: 'acct_other' }, unrelated = participantsRow(other, 5);
  await f.store.write(journal(f.subject), { schemaVersion: version, operations: { [f.intent.deletionId]: original, [other.deletionId]: unrelated } });
  const cleanup = Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(name => [name, async fixed => {
    const saved = await f.store.read(journal(f.subject));
    assert.equal(saved.schemaVersion, 3); assert.deepEqual(fixed, f.intent); assert.equal(Object.isFrozen(fixed), true);
    calls.push(name); return participantsReceipt(name, fixed);
  }]));
  const service = participantsOpen(f, cleanup, { competitionEraser: null });
  assert.deepEqual(await service.inspect(f.subject, f.intent), { ...f.intent, step: 4, status: 'pending' });
  for (const name of ['existingAccount', 'isAccountAvailable', 'closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget']) {
    service.history[name] = () => assert.fail('Completed fixed binding replayed ' + name);
  }
  assert.deepEqual(await service.delete(f.subject, f.intent), { ...f.intent, step: 5, status: 'complete' });
  const saved = await f.store.read(journal(f.subject)), row = saved.operations[f.intent.deletionId];
  assert.equal(saved.schemaVersion, 3); assert.deepEqual(saved.operations[other.deletionId], unrelated);
  assert.deepEqual({ ...row, participants: prior }, { ...original, participants: prior });
  assert.deepEqual(calls, version === 2 ? ['communityInbox'] : ['authorContent', 'trackerAccount', 'communityInbox']);
  assert.deepEqual(row.participants.communityInbox, participantsReceipt('communityInbox', f.intent));
});

test('inbox cleanup missing callback cannot promote an old completed v2 journal', async () => {
  const f = await fixture(), original = { schemaVersion: 2, operations: { [f.intent.deletionId]: participantsRow(f.intent, 5, {
    participants: { authorContent: participantsReceipt('authorContent', f.intent), trackerAccount: participantsReceipt('trackerAccount', f.intent) },
  }) } };
  await f.store.write(journal(f.subject), original);
  const service = participantsOpen(f, { authorContent: () => assert.fail('Acknowledged author repeated'), trackerAccount: () => assert.fail('Acknowledged tracker repeated') });
  await assert.rejects(service.delete(f.subject, f.intent), unavailable);
  assert.deepEqual(await f.store.read(journal(f.subject)), original);
});

test('inbox cleanup lost promotion ACK runs no callback and fresh fixed-A recovery preserves B', async () => {
  const f = await fixture(); await f.open().delete(f.subject, f.intent);
  const original = (await f.store.read(journal(f.subject))).operations[f.intent.deletionId];
  await f.store.write(journal(f.subject), { schemaVersion: 2, operations: { [f.intent.deletionId]: { ...original, participants: {
    authorContent: participantsReceipt('authorContent', f.intent), trackerAccount: participantsReceipt('trackerAccount', f.intent),
  } } } });
  const b = await freshB(f), update = f.store.update.bind(f.store), calls = []; let lost = false;
  f.store.update = async (path, change) => {
    const saved = await update(path, change);
    if (!lost && path === journal(f.subject) && saved.schemaVersion === 3) { lost = true; throw new Error('Lost promotion ACK'); }
    return saved;
  };
  const callbacks = { authorContent: () => assert.fail('Acknowledged author repeated'), trackerAccount: () => assert.fail('Acknowledged tracker repeated'),
    communityInbox: async fixed => { calls.push(fixed); return participantsReceipt('communityInbox', fixed); } };
  await assert.rejects(participantsOpen(f, callbacks).delete(f.subject, f.intent), unavailable);
  assert.equal(lost, true); assert.deepEqual(calls, []);
  f.store.update = update;
  assert.deepEqual(await participantsOpen(f, callbacks).delete(f.subject, f.intent), { ...f.intent, step: 5, status: 'complete' });
  assert.deepEqual(calls, [f.intent]); await preserved(f, b);
  assert.equal((await f.store.read(journal(f.subject))).operations[f.intent.deletionId].completedAt, original.completedAt);
});
