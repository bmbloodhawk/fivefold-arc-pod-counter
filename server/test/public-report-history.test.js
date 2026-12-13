import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { introductionIdFor } from '../src/public-introductions.js';
import { PublicIntroductionReports, reportIdFor } from '../src/public-introduction-reports.js';

const reporter = 'acct_reporter', author = 'acct_author', peer = 'acct_peer';
const refs = account => 'account-history/introduction-report-refs-v1/' + account + '.json';
const history = path => path.startsWith('account-history/introduction-report-history-v1/');
const confirm = async () => {};

function fixture() {
  const store = new MemoryAccountHistoryStore(), reports = new PublicIntroductionReports(store);
  const submit = async (revision, from = reporter, to = author, requestId = 'request_report_' + revision) => {
    const introductionId = introductionIdFor(to), id = reportIdFor(from, introductionId, revision);
    const input = { introductionId, publicationRevision: revision, reason: 'spam', requestId };
    const point = reports.submission(id, input, from, to, 1000 + revision);
    return { id, point: await reports.create(id, point, confirm) };
  };
  async function fill(settle = true) {
    const rows = [];
    for (let i = 1; i <= 24; i++) {
      const row = await submit(i);
      if (settle) row.point = await reports.transition(row.id, row.point, 'declined', 'd'.repeat(64), confirm);
      rows.push(row);
    }
    return rows;
  }
  return { store, reports, fill, submit };
}

test('settled decisions free both intake limits without losing old receipts or exporting incoming reports', async () => {
  const f = fixture(), previous = await f.fill();
  const first = await f.submit(25, reporter, peer);
  for (const { id, point } of previous) assert.equal(await f.reports.retained(id, point), true);
  await f.submit(26, peer, author);
  await assert.rejects(f.submit(27, reporter, peer, 'request_report_1'), { code: 'INTRODUCTION_REPORT_CONFLICT' });
  assert.equal((await f.reports.export(reporter)).length, 25);
  assert.deepEqual(await f.reports.export(author), []);
  assert.deepEqual((await f.reports.export(peer)).map(row => row.publicationRevision), [26]);
  assert.equal(await f.reports.retained(first.id, first.point), true);
  for (const id of [reporter, author]) assert.ok(Object.keys((await f.store.read(refs(id))).reports).length <= 24);
  for (const { id, point } of previous) assert.equal(await f.reports.retained(id, point), true);
  await f.reports.erase(author);
  for (const { id } of previous) assert.deepEqual(await f.reports.read(id), { state: 'closed' });
  assert.deepEqual((await f.reports.export(reporter)).map(row => row.reportId), [first.id]);
  assert.deepEqual(await f.reports.export(peer), []);
  assert.equal(await f.reports.pending(author), false);
});

test('full unresolved intake refuses a fresh reporter with no reservation and allows the same revision after a decision', async () => {
  const f = fixture(), [row] = await f.fill(false);
  await assert.rejects(f.submit(25, peer), { code: 'INTRODUCTION_REPORT_LIMIT' });
  assert.equal(await f.store.read(refs(peer)), null);
  assert.equal(await f.reports.read(reportIdFor(peer, introductionIdFor(author), 25)), null);
  await f.reports.transition(row.id, row.point, 'declined', 'c'.repeat(64), confirm);
  const retry = await f.submit(25, peer);
  assert.equal(await f.reports.retained(retry.id, retry.point), true);
});

test('a lost archive acknowledgement keeps the active reference and exports it exactly once through retry', async () => {
  const f = fixture(), rows = await f.fill();
  const update = f.store.update.bind(f.store);
  let dropped = false;
  f.store.update = async (path, ...args) => {
    const saved = await update(path, ...args);
    if (!dropped && history(path)) { dropped = true; throw new Error('lost history acknowledgement'); }
    return saved;
  };
  await assert.rejects(f.submit(25), /lost history acknowledgement/);
  assert.equal(dropped, true);
  assert.equal((await f.reports.export(reporter)).length, 24);
  await f.submit(25);
  assert.equal(new Set((await f.reports.export(reporter)).map(row => row.reportId)).size, 25);
  for (const { id, point } of rows) assert.equal(await f.reports.retained(id, point), true);
});

test('a changing report index cannot turn a complete export into a successful empty list', async () => {
  const f = fixture();
  await f.submit(1);
  const read = f.store.read.bind(f.store);
  let changed = false;
  f.store.read = async path => {
    const value = await read(path);
    if (!changed && path.includes('introduction-reports-v1/')) { changed = true; await f.submit(2); }
    return value;
  };
  await assert.rejects(f.reports.export(reporter), { code: 'INTRODUCTION_REPORT_STORAGE' });
  assert.equal((await f.reports.export(reporter)).length, 2);
});

test('a first history write already cleared to save cannot restore a reference after erasure', async () => {
  const f = fixture(), rows = await f.fill();
  const update = f.store.update.bind(f.store);
  let held;
  f.store.update = (path, change, options) => {
    if (held || !history(path) || !options?.beforeWrite) return update(path, change, options);
    return update(path, change, { beforeWrite: async () => {
      await options.beforeWrite();
      held = path;
      await f.reports.erase(reporter);
    } });
  };
  await assert.rejects(f.submit(25), { code: 'INTRODUCTION_REPORT_UNAVAILABLE' });
  assert.ok(held);
  assert.deepEqual(await f.store.read(held), { state: 'closed' });
  assert.equal((await f.store.read(refs(author))).reports, undefined);
  for (const { id } of rows) assert.deepEqual(await f.reports.read(id), { state: 'closed' });
});

test('the loser of a simultaneous last-slot submission can retry the same publication after space returns', async () => {
  const f = fixture();
  const first = await f.submit(1);
  for (let n = 2; n <= 23; n++) await f.submit(n);
  const update = f.store.update.bind(f.store);
  let ready = true;
  f.store.update = async (path, ...args) => {
    const saved = await update(path, ...args);
    if (ready && path === refs(peer)) {
      ready = false;
      await f.submit(24);
    }
    return saved;
  };
  await assert.rejects(f.submit(25, peer), { code: 'INTRODUCTION_REPORT_LIMIT' });
  assert.equal((await f.store.read(refs(peer)))?.reports, undefined);
  await f.reports.transition(first.id, first.point, 'declined', 'd'.repeat(64), confirm);
  const retry = await f.submit(25, peer);
  assert.equal(await f.reports.retained(retry.id, retry.point), true);
});

test('an erasing counterpart fences the history key before making its active request key available', async () => {
  const f = fixture();
  await f.fill();
  const row = await f.submit(25, reporter, peer);
  const update = f.store.update.bind(f.store);
  let sawRelease = false;
  f.store.update = async (path, ...args) => {
    const saved = await update(path, ...args);
    if (!sawRelease && path === refs(reporter) && !saved.reports?.[row.id]) {
      sawRelease = true;
      await assert.rejects(f.submit(26, reporter, 'acct_someone', 'request_report_25'), { code: 'INTRODUCTION_REPORT_CONFLICT' });
    }
    return saved;
  };
  await f.reports.erase(peer);
  assert.equal(sawRelease, true);
  assert.equal(await f.reports.pending(peer), false);
});
