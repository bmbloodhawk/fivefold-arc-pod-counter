import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';

const changed = { status: 409, code: 'ACCOUNT_TARGET_CHANGED' };
const unavailable = error => error.status === 503 && error.code === 'ACCOUNT_UNAVAILABLE'
  && !JSON.stringify(error).includes('PRIVATE') && !error.message.includes('PRIVATE');
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const Authority = async history => new (await import('../src/existing-account-authority.js')).ExistingAccountAuthority({ accountHistory: history });

async function fixture() {
  const backing = new MemoryAccountHistoryStore();
  let serial = 0, beforeReturn = null;
  const store = {
    async read(path) { const value = structuredClone(await backing.read(path)); await beforeReturn?.(path, value); return value; },
    write: (...args) => backing.write(...args), update: (...args) => backing.update(...args),
  };
  const history = new AccountHistory({ store, createId: () => `authority_${++serial}` });
  const accountId = await history.ensureAccount('provider');
  const accountPath = `account-history/accounts/${accountId}.json`;
  const progressPath = `account-history/verified-progress/${accountId}.json`;
  return { backing, store, history, accountId, accountPath, progressPath, hold: callback => { beforeReturn = callback; } };
}

test('existing account lookup and validation never create, repair or migrate a profile', async () => {
  const f = await fixture(), before = structuredClone(f.backing.values);
  const deny = () => assert.fail('Read-only authority attempted creation or a write.');
  f.history.ensureAccount = deny; f.history.createId = deny; f.history.now = deny;
  f.store.write = deny; f.store.update = deny;
  assert.equal(await f.history.existingAccount('provider'), f.accountId);
  assert.equal(await f.history.existingAccount('missing'), null);
  assert.equal(await f.history.isAccountAvailable(f.accountId), true);
  const authority = await Authority(f.history);
  assert.deepEqual(await authority.run('provider', undefined, { capture: true }, id => ({ id })),
    { accountId: f.accountId, data: { id: f.accountId } });
  await assert.rejects(authority.run('missing', undefined, { capture: true }, deny), changed);
  assert.deepEqual(f.backing.values, before);
});

test('final confirmation requires the original account and rechecks its mapping after availability', async () => {
  const f = await fixture(), authority = await Authority(f.history);
  await assert.rejects(authority.confirm('provider'), { code: 'ACCOUNT_INPUT' });
  assert.equal(await authority.confirm('provider', f.accountId), f.accountId);
  let changedDuringRead = false;
  f.hold(async path => {
    if (path !== f.progressPath || changedDuringRead) return;
    changedDuringRead = true;
    await f.history.deleteAccount('provider');
  });
  await assert.rejects(authority.confirm('provider', f.accountId), changed);
  assert.equal(changedDuringRead, true);
});

test('availability accepts a new or native-pruned live profile and denies malformed or closed records', async () => {
  const f = await fixture();
  for (const account of [{ accountId: f.accountId }, { accountId: f.accountId, consentVersion: null }]) {
    await f.backing.write(f.accountPath, account);
    for (const progress of [null, {}, { closed: false }, { awards: { earned: { at: 1 } } }]) {
      await f.backing.write(f.progressPath, progress);
      assert.equal(await f.history.isAccountAvailable(f.accountId), true);
    }
  }
  for (const account of [null, [], 'PRIVATE_PROFILE', 1, { accountId: 'acct_other' }, {}]) {
    await f.backing.write(f.accountPath, account);
    assert.equal(await f.history.isAccountAvailable(f.accountId), false);
  }
  await f.backing.write(f.accountPath, { accountId: f.accountId });
  for (const progress of [[], 'PRIVATE_PROGRESS', 0, { closed: true }, { closed: null }, { closed: 0 }, { closed: 'false' }]) {
    await f.backing.write(f.progressPath, progress);
    assert.equal(await f.history.isAccountAvailable(f.accountId), false);
  }
  f.store.read = () => assert.fail('Invalid IDs must not reach storage.');
  for (const id of [null, '', 'other', 'acct_', 'acct_../private', 'acct_' + 'x'.repeat(101)]) {
    assert.equal(await f.history.isAccountAvailable(id), false);
  }
});

test('malformed arguments and uncaptured continuation fail before account reads or action dispatch', async () => {
  const deny = () => assert.fail('Invalid authority input reached a dependency.');
  const authority = await Authority({ existingAccount: deny, isAccountAvailable: deny });
  for (const [subject, target, options, operation] of [
    ['', 'acct_A', {}, deny], [null, 'acct_A', {}, deny], ['provider', null, {}, deny],
    ['provider', 'acct_', {}, deny], ['provider', 'acct_A,acct_B', {}, deny],
    ['provider', 'acct_A', { capture: 'true' }, deny], ['provider', 'acct_A', {}, null],
    ['provider', 'acct_A', null, deny], ['provider', 'acct_A', [], deny],
  ]) await assert.rejects(authority.run(subject, target, options, operation), { status: 400, code: 'ACCOUNT_INPUT' });
  await assert.rejects(authority.run('provider', undefined, {}, deny), { status: 409, code: 'ACCOUNT_TARGET_REQUIRED' });
});

test('missing or malformed mapping and non-true availability never authorize the operation', async () => {
  const deny = () => assert.fail('Unavailable identity dispatched an action.');
  for (const mapping of [null, false, {}, 'acct_', 'acct_other']) {
    const authority = await Authority({ existingAccount: async () => mapping, isAccountAvailable: async () => true });
    await assert.rejects(authority.run('provider', 'acct_A', {}, deny), changed);
  }
  for (const available of [false, null, undefined, 'true', {}, 1]) {
    const authority = await Authority({ existingAccount: async () => 'acct_A', isAccountAvailable: async () => available });
    await assert.rejects(authority.run('provider', 'acct_A', {}, deny), changed);
  }
});

for (const phase of ['initial', 'final']) for (const outcome of ['success', 'failure']) {
  test(`held ${phase} availability rejects profile recreation after action ${outcome}`, { timeout: 5000 }, async t => {
    const f = await fixture(), entered = deferred(), gate = deferred();
    t.after(() => gate.release());
    let progressReads = 0, calls = 0;
    f.hold(async path => {
      if (path === f.progressPath && ++progressReads === (phase === 'initial' ? 1 : 2)) { entered.release(); await gate.promise; }
    });
    const authority = await Authority(f.history);
    const running = authority.run('provider', f.accountId, {}, id => {
      calls++; assert.equal(id, f.accountId);
      if (outcome === 'failure') throw new Error('PRIVATE_STALE_ACTION');
      return { privateResult: 'PRIVATE_A' };
    });
    const rejected = assert.rejects(running, error => error.status === changed.status && error.code === changed.code && !error.message.includes('PRIVATE'));
    await entered.promise;
    try {
      await f.history.deleteAccount('provider');
      const replacement = await f.history.ensureAccount('provider');
      assert.notEqual(replacement, f.accountId);
    } finally { gate.release(); }
    await rejected;
    assert.equal(calls, phase === 'initial' ? 0 : 1);
  });
}

test('a held old mapping cannot dispatch an initial capture as a recreated account', { timeout: 5000 }, async t => {
  const f = await fixture(), entered = deferred(), gate = deferred();
  t.after(() => gate.release());
  let held = false;
  f.hold(async path => {
    if (!held && path.startsWith('account-history/subjects/')) { held = true; entered.release(); await gate.promise; }
  });
  const authority = await Authority(f.history);
  const running = authority.run('provider', undefined, { capture: true }, () => assert.fail('Stale capture dispatched an action.'));
  const rejected = assert.rejects(running, changed);
  await entered.promise;
  try { await f.history.deleteAccount('provider'); await f.history.ensureAccount('provider'); }
  finally { gate.release(); }
  await rejected;
});

test('actual deletion closes authority while the original provider mapping is still present', { timeout: 5000 }, async t => {
  const f = await fixture(), entered = deferred(), gate = deferred();
  t.after(() => gate.release());
  const update = f.store.update;
  f.store.update = async (path, change) => {
    const result = await update(path, change);
    if (path === f.progressPath && result?.closed) { entered.release(); await gate.promise; }
    return result;
  };
  const deleting = f.history.deleteAccount('provider');
  await entered.promise;
  try {
    assert.equal(await f.history.existingAccount('provider'), f.accountId);
    const authority = await Authority(f.history);
    await assert.rejects(authority.run('provider', f.accountId, {}, () => assert.fail('Retiring account dispatched an action.')), changed);
  } finally { gate.release(); }
  await deleting;
  assert.equal(await f.history.existingAccount('provider'), null);
});

test('final retirement or recreation supersedes both successful and failed private actions', async () => {
  for (const retirement of ['closed', 'deleted', 'recreated']) for (const outcome of ['success', 'failure']) {
    const f = await fixture(), authority = await Authority(f.history), observed = [];
    await assert.rejects(authority.run('provider', f.accountId, {}, async id => {
      observed.push(id);
      if (retirement === 'closed') await f.backing.write(f.progressPath, { closed: true });
      else { await f.history.deleteAccount('provider'); if (retirement === 'recreated') await f.history.ensureAccount('provider'); }
      if (outcome === 'failure') throw new Error('PRIVATE_ACTION_FAILURE');
      return { privateResult: 'PRIVATE_A' };
    }), error => error.status === changed.status && error.code === changed.code && !error.message.includes('PRIVATE'));
    assert.deepEqual(observed, [f.accountId]);
  }
});

test('every falsy action rejection survives final observation while fulfilled falsy data stays successful', async () => {
  for (const value of [undefined, null, false, 0, '']) {
    const f = await fixture(), authority = await Authority(f.history);
    let caught = false;
    try { await authority.run('provider', f.accountId, {}, () => { throw value; }); }
    catch (error) { caught = true; assert.equal(error, value); }
    assert.equal(caught, true, 'Falsy rejection was swallowed.');
    assert.deepEqual(await authority.run('provider', f.accountId, {}, () => value), { accountId: f.accountId, data: value });
    await assert.rejects(authority.run('provider', f.accountId, {}, async () => {
      await f.backing.write(f.progressPath, { closed: true }); throw value;
    }), changed);
  }
});

test('authority read failures are generic at every initial/final observation and override private outcomes', async () => {
  for (const method of ['existingAccount', 'isAccountAvailable']) {
    for (const failAt of method === 'existingAccount' ? [1, 2, 3, 4] : [1, 2]) {
      for (const reason of [undefined, null, false, 0, '', 'PRIVATE_STORE_FAILURE']) for (const outcome of ['success', 'failure']) {
        let count = 0;
        const history = { existingAccount: async () => 'acct_A', isAccountAvailable: async () => true };
        history[method] = async () => { if (++count === failAt) throw reason; return method === 'existingAccount' ? 'acct_A' : true; };
        const authority = await Authority(history);
        await assert.rejects(authority.run('provider', 'acct_A', {}, () => {
          if (outcome === 'failure') throw new Error('PRIVATE_ACTION_FAILURE');
          return { privateResult: 'PRIVATE_A' };
        }), unavailable);
      }
    }
  }
});

test('unchanged authority preserves the original action error without returning profile records', async () => {
  const f = await fixture(), authority = await Authority(f.history), original = new Error('Action failed');
  await assert.rejects(authority.run('provider', f.accountId, {}, () => { throw original; }), error => error === original);
  assert.deepEqual(await authority.run('provider', f.accountId, {}, id => ({ allowed: id })),
    { accountId: f.accountId, data: { allowed: f.accountId } });
});
