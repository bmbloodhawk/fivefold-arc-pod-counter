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
