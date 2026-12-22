import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { CommunityPlannedDecks, PlannedDeckStore } from '../src/community-planned-decks.js';
import { digest } from '../src/competition-values.js';
import { watchPendingRead, invalidatePendingRead } from '../src/pending-read.js';

const conflict = { status: 409 };
const plan = { podId: 'pod_fixture', postId: 'plan_' + 'b'.repeat(64) };
const deck = { commander: 'Veyran, Voice of Duality', bracket: 3, pace: 8, consistency: 'medium',
  earliest: 6, combo: 'incidental', disruption: [] };
async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {}, names = ['host', 'guest', 'other', 'held'];
  for (const name of names) ids[name] = await accountHistory.ensureAccount(name);
  const manifest = { accounts: names.map(providerSubject => ({ providerSubject, accountId: ids[providerSubject] })), areas: ['fixture-salem'] };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  const members = new Map([ids.host, ids.guest, ids.other].map(id => [id, 1]));
  let open = true, occupied = 8;
  // The actual attendance resolver owns membership and block checks. This
  // fixture independently rotates its proofs to test the declaration boundary.
  const pods = {
    async meetupDeckEligibility(viewer, pod, id, { track, watchAccess, accounts }) {
      if (!open || !members.has(viewer)) return null;
      track(watchPendingRead(store, [id]));
      watchAccess?.(store, [id]);
      const token = account => digest([account, pod, id, members.get(account)]);
      const seats = [];
      if (accounts) for (const accountId of members.keys()) {
        if (!accounts.has(accountId)) continue;
        if (viewer !== accountId) {
          track(discovery.blocks.watchBetween(viewer, accountId));
          if (await discovery.blocks.between(viewer, accountId)) continue;
          watchAccess?.(store, [digest(viewer + ':' + accountId), digest(accountId + ':' + viewer)]);
        }
        seats.push({ accountId, token: token(accountId) });
      }
      return { token: token(viewer), occupied, seats };
    },
  };
  const service = new CommunityPlannedDecks(discovery, pods);
  const call = async (name, body = plan, watch) => (await service['planned-decks'](name, ids[name], body, watch)).data;
  const set = async (name, input) => (await service['planned-deck'](name, ids[name], input)).data;
  const input = async (name, value = deck, target = plan) => {
    const { token, revision } = await call(name, target);
    return { ...target, token, revision, deck: value };
  };
  const streams = [], watch = (s, keys) => streams.push(watchPendingRead(s, keys));
  const retired = () => streams.splice(0).map(finish => finish()).some(Boolean);
  const update = (who, revision) => {
    if (revision) members.set(ids[who], revision);
    else members.delete(ids[who]);
    invalidatePendingRead(store, plan.postId);
  };
  return { service, discovery, ids, store, call, set, input, watch, retired, update,
    close() { open = false; invalidatePendingRead(store, plan.postId); },
    capacity(value) { occupied = value; } };
}

test('only voluntary anonymous summaries are projected and unknown counts include larger meetups and blocked participants', async () => {
  const f = await fixture();
  await assert.rejects(f.call('held'), conflict);
  const empty = await f.call('host', plan, f.watch);
  assert.deepEqual(empty, { token: empty.token, revision: 0, own: null, others: [], unknown: 8 });
  const guest = await f.input('guest');
  assert.deepEqual(await f.set('guest', guest), { saved: true });
  assert.equal(f.retired(), true);
  assert.deepEqual(await f.set('guest', guest), { saved: true });
  assert.equal((await f.call('guest')).revision, 1);
  const second = { ...deck, commander: 'Alela', disruption: ['control'] };
  await f.set('host', await f.input('host', second));
  const seen = await f.call('other', plan, f.watch);
  assert.deepEqual(seen, { token: seen.token, revision: 0, own: null, others: [second, deck], unknown: 6 });
  assert.equal(JSON.stringify(seen).includes(guest.token), false);
  await f.discovery.blocks.block(f.ids.guest, f.ids.other, 'Other');
  assert.equal(f.retired(), true);
  assert.deepEqual(await f.call('other'), { ...seen, others: [second], unknown: 7 });
  assert.deepEqual((await f.call('guest')).own, deck);
  f.capacity(32);
  assert.equal((await f.call('host')).unknown, 31);
});

test('stale declarations stay private after seat loss or closure, with exact owner withdrawal independent of permission', async () => {
  const f = await fixture(), first = await f.input('guest');
  await f.set('guest', first);
  await f.call('host', plan, f.watch);
  f.update('guest');
  assert.equal(f.retired(), true);
  await assert.rejects(f.call('guest'), conflict);
  assert.deepEqual((await f.call('host')).others, []);
  f.update('guest', 2);
  const second = await f.input('guest');
  assert.equal(second.revision, 1);
  assert.notEqual(first.token, second.token);
  assert.equal((await f.call('guest')).own, null);
  assert.deepEqual((await f.call('host')).others, []);
  await assert.rejects(f.set('guest', first), conflict);
  await f.set('guest', second);
  await assert.rejects(f.set('guest', { ...first, revision: 2, deck: null }), conflict);
  f.close();
  await assert.rejects(f.call('host'), conflict);
  const mine = await f.call('guest', { mine: true }, f.watch);
  assert.deepEqual(mine, { declarations: [{ ...second, revision: 2 }] });
  assert.deepEqual(await f.call('host', { mine: true }), { declarations: [] });
  const withdrawal = { ...mine.declarations[0], deck: null };
  await assert.rejects(f.set('other', withdrawal), conflict);
  await f.set('guest', withdrawal);
  assert.equal(f.retired(), true);
  await f.set('guest', withdrawal);
  assert.deepEqual(await f.call('guest', { mine: true }), { declarations: [] });
  assert.equal(JSON.stringify([...f.store.values]).includes(deck.commander), false);
});

test('wire rejects private fields, scores, stale revisions, missing fields and injected identifiers', async () => {
  const f = await fixture(), body = await f.input('guest');
  for (const extra of [{ deckId: 'private' }, { token: 'forged' }, { notes: 'comment' }, { postId: 'invalid' }, { revision: -1 }]) {
    await assert.rejects(f.set('guest', { ...body, ...extra }), { status: 400 });
  }
  for (const extra of [{ disruption: undefined }, { deckId: 'private' }, { text: '1 Card' }, { skill: 2 }, { power: 4 },
    { commander: 'https://example.com' }, { commander: 'Two\nlines' }, { earliest: 19 }, { combo: 'always' }]) {
    await assert.rejects(f.set('guest', { ...body, deck: { ...deck, ...extra } }), { status: 400 });
  }
  await assert.rejects(f.set('host', body), conflict);
  await f.set('guest', body);
  await assert.rejects(f.set('guest', { ...body, deck: { ...deck, bracket: 4 } }), conflict);
  await f.set('guest', { ...body, revision: 1, deck: null });
  await assert.rejects(f.set('guest', body), conflict);
});

test('owner export restores RTDB-empty arrays, excludes proof, and erasure retires current decks without a pilot', async () => {
  const f = await fixture(), body = await f.input('guest');
  await f.set('guest', body);
  const path = [...f.store.values.keys()].find(key => key.includes('/planned-decks-v1/'));
  const raw = structuredClone(await f.store.read(path));
  delete Object.values(raw.plans)[0].deck.disruption;
  await f.store.write(path, raw);
  const offline = new PlannedDeckStore(f.store);
  assert.deepEqual(await offline.export(f.ids.guest), [{ ...plan, revision: 1, deck }]);
  assert.deepEqual(await offline.export(f.ids.host), []);
  assert.deepEqual((await f.call('host', plan, f.watch)).others, [deck]);
  await f.set('guest', await f.input('guest', deck, { ...plan, postId: 'plan_' + '3'.repeat(64) }));
  assert.equal(f.retired(), false);
  await f.call('host', plan, f.watch);
  assert.equal(await offline.pending(f.ids.guest), true);
  await offline.erase(f.ids.guest);
  assert.equal(f.retired(), true);
  assert.equal(await offline.pending(f.ids.guest), false);
  assert.deepEqual(await offline.export(f.ids.guest), []);
  await assert.rejects(f.set('guest', body), conflict);
});

test('seat withdrawal and account erasure fence delayed writes', async () => {
  for (const event of ['seat', 'erase']) {
    const f = await fixture(), body = await f.input('guest');
    const update = f.store.update.bind(f.store);
    f.store.update = async (path, change, options) => {
      if (path.includes('/planned-decks-v1/')) {
        f.store.update = update;
        if (event === 'seat') f.update('guest');
        else await new PlannedDeckStore(f.store).erase(f.ids.guest);
      }
      return update(path, change, options);
    };
    await assert.rejects(f.set('guest', body), conflict);
    assert.deepEqual(await new PlannedDeckStore(f.store).export(f.ids.guest), []);
  }
});
