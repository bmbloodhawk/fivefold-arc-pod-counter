import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeckReviewReceipts, clearDeckReviewReceipts } from './deck-review-receipts.mjs';

const first = { deckId: 'deck_1', updatedAt: 5, listRevision: 0 };
const second = { deckId: 'deck_2', updatedAt: 8, listRevision: 17 };
const snapshot = {
  accountId: 'acct_A', isCurrent: () => true, decks: [
    { deckId: first.deckId, updatedAt: 5, name: 'Private deck', commanderName: 'Talrand' },
    { ...second, minimum: 4, notes: 'Private note', text: '1 Ancient Tomb' },
    { ...second, deckId: 'deck_3', archived: true },
  ],
};
function device() {
  const data = new Map();
  return { data, localStorage: {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key),
  } };
}

test('receipts bind ordered slots to one account, device, publication revision and exact size', () => {
  const win = device(), receipts = createDeckReviewReceipts(snapshot, win);
  const other = createDeckReviewReceipts({ ...snapshot, accountId: 'acct_B' }, win);
  const rows = [null, first, second, null, second, null];
  assert.equal(receipts.write(7, rows), true);
  assert.deepEqual(JSON.parse([...win.data.values()][0]), { revision: 7, sources: rows });
  receipts.read(7, 6)[1].updatedAt++;
  assert.deepEqual(receipts.read(7, 6), rows);
  assert.deepEqual(receipts.read(7, 5), Array(5).fill(null));
  assert.deepEqual(receipts.read(6, 6), Array(6).fill(null));
  assert.deepEqual(receipts.read(8, 6), Array(6).fill(null));
  assert.deepEqual(other.read(7, 6), Array(6).fill(null));
  assert.deepEqual(createDeckReviewReceipts(snapshot, device()).read(7, 6), Array(6).fill(null));
  assert.equal(other.write(7, [second]), true);
  assert.equal(clearDeckReviewReceipts(snapshot.accountId, win), true);
  assert.equal(win.data.size, 1);
  assert.deepEqual(other.read(7, 1), [second]);
  assert.deepEqual(receipts.read(7, 6), Array(6).fill(null));
});

test('status checks exact private identity and both versions, ignoring archived and missing decks', () => {
  const receipts = createDeckReviewReceipts(snapshot, device());
  assert.equal(receipts.status(first), 'current');
  assert.equal(receipts.status(second), 'current');
  assert.equal(receipts.status({ ...second, updatedAt: 7 }), 'changed');
  assert.equal(receipts.status({ ...second, listRevision: 16 }), 'changed');
  assert.equal(receipts.status({ ...second, deckId: 'deck_3' }), 'missing');
  assert.equal(receipts.status({ ...second, deckId: 'deck_4' }), 'missing');
  assert.equal(receipts.status(null), 'missing');
});

test('empty saves skip storage until opt-in and delayed saves cannot replace newer receipts or a newer clear', () => {
  const win = device(), a = createDeckReviewReceipts(snapshot, win), b = createDeckReviewReceipts(snapshot, win);
  assert.equal(a.write(1, [null]), true);
  assert.equal(win.data.size, 0);
  assert.equal(a.write(2, [first]), true);
  assert.equal(b.write(3, [second]), true);
  assert.equal(a.write(2, [null]), false);
  assert.deepEqual(a.read(3, 1), [second]);
  assert.equal(a.write(4, [null, null]), true);
  assert.deepEqual(JSON.parse([...win.data.values()][0]), { revision: 4, sources: [] });
  assert.equal(b.write(3, [first]), false);
  assert.deepEqual(a.read(3, 1), [null]);
  assert.equal(a.write(4, [second]), true);
  assert.equal(a.write(5, []), true);
  assert.deepEqual(b.read(4, 1), [null]);
});

test('invalid sources and untrusted storage never leak card data or create partial associations', () => {
  const win = device(), receipts = createDeckReviewReceipts(snapshot, win);
  assert.equal(receipts.write(3, [first]), true);
  const [[key, raw]] = win.data;
  for (const row of ['private', undefined, snapshot.decks[1], { ...first, name: 'Secret' },
    { ...first, deckId: 'deck_a/b' }, { ...second, listRevision: '17' }, { ...first, updatedAt: -1 },
    { ...second, listRevision: 1.2 }, { ...second, listRevision: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal(receipts.write(4, [second, row]), false);
  }
  for (const rows of [null, Array(2), Array(7).fill(first), { first }]) assert.equal(receipts.write(4, rows), false);
  for (const revision of [0, -1, '5', Infinity, 1.5]) assert.equal(receipts.write(revision, [second]), false);
  assert.equal(win.data.get(key), raw);
  let reads = 0;
  const mutable = { ...first, get deckId() { return ++reads === 1 ? first.deckId : 'Private text'; } };
  assert.equal(receipts.write(3, [mutable]), true);
  assert.equal(win.data.get(key), raw);
  for (const corrupt of ['{', JSON.stringify({ revision: 3, sources: [first, snapshot.decks[1]] }),
    JSON.stringify({ revision: 3, sources: [first, second], text: 'Secret' })]) {
    win.data.set(key, corrupt);
    assert.deepEqual(receipts.read(3, 2), [null, null]);
  }
});

test('a retired lease cannot read, inspect or overwrite prior receipts', () => {
  let live = true;
  const win = device(), options = { ...snapshot, isCurrent: () => live };
  const receipts = createDeckReviewReceipts(options, win);
  assert.equal(receipts.write(3, [first]), true);
  live = false;
  assert.deepEqual(receipts.read(3, 1), [null]);
  assert.equal(receipts.status(first), 'missing');
  assert.equal(receipts.write(4, []), false);
  assert.deepEqual(createDeckReviewReceipts(snapshot, win).read(3, 1), [first]);
  assert.throws(() => createDeckReviewReceipts(options, win), TypeError);
  assert.throws(() => createDeckReviewReceipts({ ...snapshot, accountId: 'bad' }, win), TypeError);
});

test('unavailable storage and quota errors are nonfatal', () => {
  function denied() { throw new Error('Storage unavailable'); }
  const win = { get localStorage() { return denied(); } };
  const receipts = createDeckReviewReceipts(snapshot, win);
  assert.equal(receipts.write(2, [first]), false);
  assert.deepEqual(receipts.read(2, 1), [null]);
  assert.equal(clearDeckReviewReceipts(snapshot.accountId, win), false);
  const full = device();
  full.localStorage.setItem = denied;
  assert.equal(createDeckReviewReceipts(snapshot, full).write(3, [second]), false);
});
