import test from 'node:test';
import assert from 'node:assert/strict';
import { clearDeckGameNotes, createDeckGameNotes } from './deck-game-notes.mjs';

const empty = { observedAt: null, gameIds: [] };
const result = Object.freeze({ gameId: 'game_one', startedAt: 2000, completedAt: 3000, outcome: 'shared-win' });
function fixture() {
  const data = new Map();
  const win = { sessionStorage: {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key),
  } };
  let current = true;
  const open = (accountId = 'acct_alice') => createDeckGameNotes({ accountId, isCurrent: () => current }, win);
  return { data, win, open, notes: open(), retire() { current = false; } };
}

test('deck game notes retain the original observation on re-mark and only IDs and timing on reload', () => {
  const { notes, data, open } = fixture();
  assert.deepEqual(notes.read('deck_a', 1), empty);
  assert.equal(notes.confirm('deck_a', 1, result, true), false);
  assert.equal(notes.mark('deck_a', 1, 1000), true);
  assert.equal(notes.confirm('deck_a', 1, result, true), true);
  assert.equal(notes.confirm('deck_a', 1, result, true), true);
  assert.equal(notes.mark('deck_a', 1, 4000), true);
  assert.deepEqual(JSON.parse([...data.values()][0]), { deck_a: { revision: 1, observedAt: 4000, games: { game_one: 1000 } } });
  notes.read('deck_a', 1).gameIds.pop();
  assert.deepEqual(open().read('deck_a', 1), { observedAt: 4000, gameIds: ['game_one'] });
  assert.equal(notes.confirm('deck_a', 1, { ...result, gameId: 'game_other' }, true), false);
  assert.equal(notes.confirm('deck_a', 1, result, false), true);
  assert.deepEqual(notes.read('deck_a', 1), { observedAt: 4000, gameIds: [] });
  assert.equal(notes.confirm('deck_a', 1, result, true), false);
});

test('only ordered completed games starting after the mark and ending within one day qualify', () => {
  const { notes } = fixture(), end = 1000 + 86400000;
  notes.mark('deck_a', 1, 1000);
  for (const bad of [{ startedAt: 1000 }, { startedAt: 999 }, { completedAt: 1999 }, { completedAt: end + 1 },
    { startedAt: 2000.5 }, { completedAt: Infinity }, { outcome: 'unknown' }, { gameId: 'free text' }, { notes: 'ignored' }]) {
    assert.equal(notes.confirm('deck_a', 1, { ...result, ...bad }, true), false);
  }
  assert.equal(notes.confirm('deck_a', 1, result, 1), false);
  assert.equal(notes.confirm('deck_a', 2, result, true), false);
  assert.deepEqual(notes.read('deck_a', 1).gameIds, []);
  for (const outcome of ['win', 'shared-win', 'tie', 'loss']) {
    assert.equal(notes.confirm('deck_a', 1, { ...result, outcome, completedAt: end }, true), true);
    assert.equal(notes.confirm('deck_a', 1, { ...result, outcome, completedAt: end }, false), true);
  }
});

test('server timestamps permit five minutes of device skew without relaxing game order', t => {
  const now = 1000000, latest = now + 300000, { notes } = fixture();
  t.mock.timers.enable({ apis: ['Date'], now });
  assert.equal(notes.mark('deck_a', 1, latest + 1), false);
  assert.equal(notes.mark('deck_a', 1, latest), true);
  assert.equal(notes.read('deck_a', 1).observedAt, latest);
  assert.equal(notes.mark('deck_b', 1, latest - 2), true);
  const input = { ...result, startedAt: latest - 1, completedAt: latest };
  assert.equal(notes.confirm('deck_b', 1, { ...input, completedAt: latest + 1 }, true), false);
  assert.equal(notes.confirm('deck_b', 1, { ...input, startedAt: latest }, true), false);
  assert.equal(notes.confirm('deck_b', 1, { ...input, startedAt: latest - 2 }, true), false);
  assert.equal(notes.confirm('deck_b', 1, input, true), true);
});

test('a different revision resets old notes and a game can belong to only one deck per account', () => {
  const { notes } = fixture();
  notes.mark('deck_a', 1, 1000);
  notes.mark('deck_b', 1, 1000);
  notes.confirm('deck_a', 1, result, true);
  assert.equal(notes.confirm('deck_b', 1, result, true), false);
  assert.deepEqual(notes.read('deck_a', 2), empty);
  assert.equal(notes.mark('deck_a', 2, 4000), true);
  assert.equal(notes.mark('deck_a', 1, 5000), false);
  assert.deepEqual(notes.read('deck_a', 1), empty);
  assert.deepEqual(notes.read('deck_a', 2), { observedAt: 4000, gameIds: [] });
  assert.equal(notes.confirm('deck_b', 1, result, true), true);
  assert.equal(notes.clear('deck_a'), true);
  assert.deepEqual(notes.read('deck_a', 2), empty);
  assert.deepEqual(notes.read('deck_b', 1).gameIds, ['game_one']);
});

test('retired leases, other tabs and other accounts cannot read or change a private mark', () => {
  const { notes, open, retire, win, data } = fixture();
  notes.mark('deck_a', 1, 1000);
  assert.deepEqual(fixture().notes.read('deck_a', 1), empty);
  const bob = open('acct_bob');
  assert.deepEqual(bob.read('deck_a', 1), empty);
  bob.mark('deck_b', 1, 1500);
  retire();
  assert.deepEqual(notes.read('deck_a', 1), empty);
  assert.equal(notes.confirm('deck_a', 1, result, true), false);
  assert.equal(notes.mark('deck_a', 2, 1200), false);
  assert.equal(notes.clear('deck_a'), false);
  assert.equal(data.size, 2);
  assert.equal(clearDeckGameNotes('acct_alice', win), true);
  assert.equal(data.size, 1);
  assert.match([...data.values()][0], /deck_b/);
});

test('invalid IDs, oversized or malformed notes and inaccessible storage fail closed', () => {
  const { notes, win, data, open } = fixture();
  for (const args of [['free text', 1, 1000], ['deck_a', 0, 1000], ['deck_a', 1, Date.now() + 600000]]) {
    assert.equal(notes.mark(...args), false);
  }
  assert.equal(open('alice').mark('deck_a', 1, 1000), false);
  assert.equal(data.size, 0);
  notes.mark('deck_a', 1, 1000);
  const [key] = data.keys();
  for (const raw of ['{', 'x'.repeat(524289), '[]', '{"deck_a":{"revision":1,"observedAt":1000,"games":{"game_one":1001}}}',
    '{"deck_a":{"revision":1,"observedAt":1000,"games":{},"outcome":"win"}}']) {
    data.set(key, raw);
    assert.deepEqual(notes.read('deck_a', 1), empty);
    assert.equal(notes.mark('deck_a', 1, 2000), false);
    assert.equal(data.get(key), raw);
  }
  clearDeckGameNotes('acct_alice', win);
  for (let i = 0; i < 32; i++) assert.equal(notes.mark('deck_' + i, 1, 1000), true);
  assert.equal(notes.mark('deck_32', 1, 1000), false);
  win.sessionStorage.setItem = () => { throw new Error('Full'); };
  assert.equal(notes.mark('deck_0', 2, 2000), false);
  assert.deepEqual(notes.read('deck_0', 1), { observedAt: 1000, gameIds: [] });
  Object.defineProperty(win, 'sessionStorage', { get() { throw new Error('Denied'); } });
  assert.deepEqual(notes.read('deck_0', 1), empty);
  assert.equal(notes.clear('deck_0'), false);
  assert.equal(clearDeckGameNotes('acct_alice', win), false);
});
