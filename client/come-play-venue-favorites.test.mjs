import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createVenueFavorites, forgetVenueFavorites } from './come-play-venue-favorites.mjs';

function device() {
  const listeners = new Set(), data = new Map();
  return {
    crypto: webcrypto, data,
    localStorage: {
      getItem(key) { return data.get(key) ?? null; },
      setItem(key, value) { data.set(key, value); },
      removeItem(key) { data.delete(key); },
    },
    addEventListener(type, fn) { assert.equal(type, 'storage'); listeners.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, 'storage'); listeners.delete(fn); },
    fire(key, storageArea = this.localStorage) { listeners.forEach(fn => fn({ key, storageArea })); },
  };
}
const open = (win, account = 'acct_one') => createVenueFavorites(win, account, () => true);
const area = 'fixture-salem', venue = 'Café North';

test('only opaque account, area and exact caption scoped identifiers persist on this device', async () => {
  const win = device(), a = open(win), b = open(win, 'acct_two');
  const id = await a.identify(area, venue);
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(await open(win).identify(area, venue), id);
  assert.notEqual(await a.identify('fixture-salem-south', venue), id);
  assert.notEqual(await a.identify(area, venue.toLowerCase()), id);
  const other = await b.identify(area, venue);
  assert.notEqual(id, other);
  assert.equal(win.data.size, 0);
  assert.equal(a.set(id, true), true);
  assert.deepEqual([...win.data.values()], [JSON.stringify([id])]);
  assert.doesNotMatch(JSON.stringify([...win.data]), /Café North|fixture-salem/);
  a.read().clear();
  assert.deepEqual(open(win).read(), new Set([id]));
  assert.equal(open(device()).read().size, 0);
  assert.equal(b.read().size, 0);
  assert.equal(b.set(other, true), true);
  assert.equal(forgetVenueFavorites(win, 'acct_one'), true);
  assert.equal(a.read().size, 0);
  assert.deepEqual(b.read(), new Set([other]));
  assert.equal(b.set(other, false), true);
  assert.equal(win.data.size, 0);
});

test('capacity is 64 distinct venues, repeated settings are safe, and no favorites are silently evicted', async () => {
  const win = device(), a = open(win);
  const ids = await Promise.all(Array.from({ length: 65 }, (_, i) => a.identify(area, 'Room ' + i)));
  for (const id of ids.slice(0, 64)) assert.equal(a.set(id, true), true);
  assert.equal(a.read().size, 64);
  assert.equal(a.set(ids[0], true), true);
  assert.equal(a.set(ids[64], true), false);
  assert.deepEqual(a.read(), new Set(ids.slice(0, 64)));
  assert.equal(a.set(ids[0], false), true);
  assert.equal(a.set(ids[64], true), true);
  assert.deepEqual(a.read(), new Set(ids.slice(1)));
  assert.equal(a.clear(), true);
  assert.equal(win.data.size, 0);
});

test('invalid identifiers and noncanonical venue fields fail safely', async () => {
  const win = device(), a = open(win);
  for (const caption of [undefined, '', '  ', 'Café  North', 'Café\nNorth', 'Café North ', 'Cafe\u0301 North',
    'A'.repeat(81), '<bad>', '\u200e', '\ud800', { title: venue }]) assert.equal(await a.identify(area, caption), null);
  assert.match(await a.identify('us-or-salem', '🎲'.repeat(80)), /^[a-f0-9]{64}$/);
  assert.equal(await a.identify('Salem', venue), null);
  for (const id of [null, venue, 'A'.repeat(64), 'b'.repeat(63), 'come_play_' + 'a'.repeat(64)]) {
    assert.equal(a.set(id, true), false);
  }
  assert.equal(a.set('a'.repeat(64), 1), false);
  assert.equal(await open(win, 'unknown').identify(area, venue), null);
  assert.equal(open(win, 'unknown').set('a'.repeat(64), true), false);
  assert.equal(forgetVenueFavorites(win, null), false);
  assert.equal(win.data.size, 0);
});

test('cross-tab updates and clears re-read only this account and stop after cancellation or retirement', async () => {
  const win = device(), a = open(win), seen = [];
  const id = await a.identify(area, venue);
  const stop = a.onChange(ids => seen.push([...ids]));
  assert.equal(open(win).set(id, true), true);
  const [key] = win.data.keys();
  win.fire('other');
  win.fire(key, {});
  assert.deepEqual(seen, []);
  win.fire(key);
  win.data.clear();
  win.fire(null);
  stop(); win.fire(key);
  assert.deepEqual(seen, [[id], []]);
  let current = true;
  const lease = createVenueFavorites(win, 'acct_one', () => current);
  const unsubscribe = lease.onChange(() => assert.fail('retired listener'));
  assert.equal(lease.set(id, true), true);
  const pending = lease.identify(area, venue);
  current = false;
  assert.equal(await pending, null);
  assert.equal(lease.read().size, 0);
  assert.equal(lease.set(id, false), false);
  assert.equal(lease.clear(), false);
  assert.equal(a.read().has(id), true);
  win.fire(key); unsubscribe();
});

test('unsupported crypto, inaccessible or corrupt storage and quota errors never save fallback text', async () => {
  const id = 'a'.repeat(64), win = device(), a = open(win);
  assert.equal(await open({}).identify(area, venue), null);
  const fail = () => { throw new Error('unavailable'); };
  const broken = open({ crypto: { subtle: { digest: fail } }, get localStorage() { return fail(); } });
  assert.equal(await broken.identify(area, venue), null);
  assert.deepEqual(broken.read(), new Set());
  assert.equal(broken.set(id, true), false);
  assert.equal(broken.clear(), false);
  broken.onChange(fail)();
  a.set(id, true);
  const [key] = win.data.keys();
  for (const raw of ['{', '{}', JSON.stringify([id, id]), JSON.stringify([venue]), JSON.stringify(Array(65).fill(id))]) {
    win.data.set(key, raw);
    assert.equal(a.read().size, 0);
    assert.equal(a.set(id, true), false);
    assert.equal(win.data.get(key), raw);
  }
  assert.equal(a.clear(), true);
  win.localStorage.setItem = fail;
  assert.equal(a.set(id, true), false);
  assert.equal(win.data.size, 0);
});
