import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { accountDeckRoute } from '../src/account-decks-http.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { communitySocialRoute, createCommunitySocial, socialAccountData } from '../src/community-social-http.js';
import { watchPendingRead } from '../src/pending-read.js';

const conflict = { status: 409 }, invalid = { status: 400 };
const simple = '1 Sol Ring\n36 Island';
async function setup() {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const ids = {}, accounts = [];
  for (const providerSubject of ['alice', 'bob']) {
    const accountId = await history.ensureAccount(providerSubject);
    ids[providerSubject] = accountId;
    accounts.push({ providerSubject, accountId });
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { accounts, areas: ['fixture-salem'] } });
  const service = createCommunitySocial(discovery), offline = socialAccountData(store);
  const create = async name => (await history.createDeck(ids[name], { name: 'Private', commanderName: 'Talrand' })).deckId;
  const deckId = await create('alice');
  const call = async (name, op, input, watch) => (await service.deckLists[op](name, ids[name], input, watch)).data;
  const read = watch => call('alice', 'deck-list', { deckId }, watch);
  const save = (revision, text = simple, id = deckId) => call('alice', 'set-deck-list', { deckId: id, action: 'save', revision, text });
  const clear = revision => call('alice', 'set-deck-list', { deckId, action: 'clear', revision });
  const versions = () => call('alice', 'deck-versions', {});
  const remove = async () => {
    await history.removeDeck(ids.alice, deckId);
    await offline.deckLists.remove(ids.alice, deckId);
  };
  return { store, history, ids, discovery, service, offline, deckId, create, call, read, save, clear, versions, remove };
}

test('private lists are owner-only, never alter My Decks metadata, and reject invalid inputs', async () => {
  const f = await setup();
  const { deckId } = f;
  assert.deepEqual(await f.read(), { deckId, revision: 0, text: null });
  const initial = await f.history.decks(f.ids.alice);
  await assert.rejects(f.call('bob', 'deck-list', { deckId }), conflict);
  await assert.rejects(f.call('bob', 'set-deck-list', { deckId, action: 'save', revision: 0, text: simple }), conflict);
  await assert.rejects(f.service.deckLists['deck-list']('alice', f.ids.bob, { deckId }), conflict);
  await assert.rejects(f.call('alice', 'deck-list', { deckId, owner: f.ids.alice }), invalid);
  for (const text of ['', '1', '0 Mox', 'Sol Ring', '1 Sol Ring\nSideboard\n1 Island', '1 <script>', '1 https://example.com',
    '1 Island\u0000', '1 ' + 'A'.repeat(161), '999 Island\n2 Swamp', '1 A\n'.repeat(501), ('1 ' + '龍'.repeat(100) + '\n').repeat(55)]) {
    await assert.rejects(f.save(0, text), invalid);
  }
  await f.save(0);
  assert.deepEqual(await f.history.decks(f.ids.alice), initial);
  assert.deepEqual(await f.call('bob', 'deck-versions', {}), { versions: [] });
  assert.equal((await f.offline.export(f.ids.bob)).personalDeckLists, undefined);
  assert.deepEqual((await f.offline.export(f.ids.alice)).personalDeckLists, [{ deckId, revision: 1, text: simple }]);
  assert.equal([...f.store.values].filter(([, value]) => JSON.stringify(value).includes('Sol Ring')).length, 1);
});

test('known punctuated names round trip privately and rejected notes preserve the saved revision', async () => {
  const f = await setup(), { deckId } = f;
  const text = '1 Summon: G.F. Ifrit\n1 Circle of Protection: Red';
  assert.deepEqual(await f.save(0, text), { deckId, revision: 1 });
  await assert.rejects(f.save(1, text + ': personal note'), invalid);
  assert.deepEqual(await f.read(), { deckId, revision: 1, text });
  assert.deepEqual((await f.offline.export(f.ids.alice)).personalDeckLists, [{ deckId, revision: 1, text }]);
  assert.equal((await f.offline.export(f.ids.bob)).personalDeckLists, undefined);
});

test('canonical list changes increment once, lost acknowledgements replay, stale clears never overwrite newer text', async () => {
  const f = await setup(), { deckId } = f;
  assert.deepEqual(await f.clear(0), { deckId, revision: 0 });
  const guards = [];
  await f.read((store, keys) => guards.push(watchPendingRead(store, keys)));
  assert.deepEqual(await f.save(0, '1x  Sol Ring\r\n36 Island\r\n'), { deckId, revision: 1 });
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.deepEqual(await f.read(), { deckId, revision: 1, text: simple });
  assert.equal((await f.save(0)).revision, 1);
  assert.equal((await f.save(1)).revision, 1);
  const replacement = 'Commander\n1 Talrand\nDeck\n1 Ancient Tomb';
  assert.equal((await f.save(1, replacement)).revision, 2);
  assert.deepEqual(await f.versions(), { versions: [{ deckId, revision: 2, hasList: true, minimum: 4 }] });
  await assert.rejects(f.save(1), conflict);
  await assert.rejects(f.clear(1), conflict);
  assert.ok(!JSON.stringify([...f.store.values]).includes('Sol Ring'));
  assert.equal((await f.clear(2)).revision, 3);
  assert.equal((await f.clear(2)).revision, 3);
  await assert.rejects(f.save(2), conflict);
  assert.deepEqual(await f.read(), { deckId, revision: 3, text: null });
  assert.deepEqual(await f.versions(), { versions: [{ deckId, revision: 3, hasList: false, minimum: 0 }] });
  assert.ok(!JSON.stringify([...f.store.values]).includes('Ancient Tomb'));
  assert.equal((await f.offline.export(f.ids.alice)).personalDeckLists, undefined);
});

test('an existing deck edit and replay read the bounded private collection just once each', async () => {
  const f = await setup(), update = f.store.update.bind(f.store);
  let reads = 0, writes = 0;
  f.store.update = (path, change, options) => update(path, raw => {
    const next = change(raw);
    if (path.includes('/private-deck-lists-v1/')) {
      reads++;
      if (next !== raw) writes++;
    }
    return next;
  }, options);
  await f.save(0);
  assert.deepEqual([reads, writes], [2, 2], 'the first save still reserves the root');
  reads = writes = 0;
  const text = '1 Summon: Bahamut\n36 Mountain';
  const receipt = await f.save(1, text);
  assert.deepEqual([reads, writes], [1, 1]);
  assert.deepEqual(await f.save(1, text), receipt);
  assert.deepEqual([reads, writes], [2, 1]);
  assert.deepEqual(await f.read(), { deckId: f.deckId, revision: 2, text });
});

test('editing a missing revision cannot create a reservation or restore a deleted list', async () => {
  const f = await setup();
  await assert.rejects(f.save(3), conflict);
  assert.equal(await f.offline.deckLists.pending(f.ids.alice), false);
  await f.save(0);
  await f.clear(1);
  await assert.rejects(f.save(1, '1 Forest'), conflict);
  assert.equal((await f.read()).text, null);
});

for (const revision of [0, 1]) test((revision ? 'a delayed edit' : 'a first save')
  + ' cannot restore a list after deletion during the conditional write', async () => {
  for (const event of ['deck', 'account']) {
    const f = await setup(), update = f.store.update.bind(f.store);
    if (revision) await f.save(0);
    let held = false;
    f.store.update = async (path, change, options) => {
      if (path.includes('/private-deck-lists-v1/') && options?.beforeWrite && !held) {
        held = true;
        return update(path, change, { beforeWrite: async () => {
          await options.beforeWrite();
          if (event === 'deck') await f.remove();
          else await f.offline.deckLists.erase(f.ids.alice);
        } });
      }
      return update(path, change, options);
    };
    await assert.rejects(f.save(revision, '1 Replacement'), conflict);
    await assert.rejects(f.read(), conflict);
    assert.ok(held);
    assert.equal(JSON.stringify([...f.store.values]).includes('Replacement'), false);
    assert.ok(!JSON.stringify([...f.store.values]).includes('Sol Ring'));
    assert.deepEqual(await f.offline.deckLists.export(f.ids.alice), []);
  }
});

test('only set-deck-list receives a larger body limit; versions contain no source text or deck metadata', async () => {
  const f = await setup();
  const limits = [];
  async function route(operation, input, watchAccess) {
    const url = new URL('http://local/api/community/social/' + operation);
    const req = { method: 'POST', url: url.pathname, headers: { 'x-account-target': f.ids.alice, 'content-type': 'application/json' } };
    return communitySocialRoute({ req, url, service: f.service, verifySubject: async () => 'alice', admit: () => true,
      readBody: async limit => { limits.push(limit); return input; }, watchAccess });
  }
  const text = ('1 ' + 'A'.repeat(150) + '\n').repeat(100).trim();
  const input = { deckId: f.deckId };
  assert.equal((await route('deck-list', input)).status, 400);
  const saved = await route('set-deck-list', { ...input, revision: 0, action: 'save', text });
  assert.deepEqual(saved.data.data, { ...input, revision: 1 });
  const versions = await route('deck-versions', {}, () => {});
  assert.deepEqual(versions.data.data, { versions: [{ ...input, revision: 1, hasList: true, minimum: 0 }] });
  const guards = [];
  const current = await route('deck-list', input, (store, keys) => guards.push(watchPendingRead(store, keys)));
  assert.equal(current.data.data.text, text);
  assert.deepEqual(limits, [35 * 1024, 4096, 4096]);
  await f.remove();
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.deepEqual(await f.versions(), { versions: [] });
  await f.remove();
});

test('deck-list capacity, current ownership and archive status are checked separately from the metadata collection', async () => {
  const f = await setup();
  await f.save(0);
  for (let count = 1; count < 32; count++) await f.save(0, simple, await f.create('alice'));
  const extra = await f.create('alice');
  await assert.rejects(f.save(0, simple, extra), { code: 'COMMUNITY_SOCIAL_LIMIT' });
  assert.equal((await f.versions()).versions.length, 32);
  await f.clear(1);
  assert.equal((await f.save(0, simple, extra)).revision, 1);
  await f.history.updateDeck(f.ids.alice, extra, { archived: true });
  await assert.rejects(f.save(1, simple, extra), conflict);
  assert.equal((await f.versions()).versions.length, 32);
  assert.equal((await f.offline.deckLists.export(f.ids.alice)).length, 32);
  await f.history.removeDeck(f.ids.alice, extra);
  assert.equal((await f.versions()).versions.length, 32);
  assert.equal((await f.offline.deckLists.export(f.ids.alice)).length, 31);
  await f.offline.deckLists.remove(f.ids.alice, extra);
  await f.offline.deckLists.erase(f.ids.alice);
  assert.equal(await f.offline.deckLists.pending(f.ids.alice), false);
  assert.ok(!JSON.stringify([...f.store.values]).includes('Sol Ring'));
});

function metadata(f, body, deckId = f.deckId) {
  const url = new URL('http://local/api/account/decks/' + deckId);
  return accountDeckRoute({ req: { method: body ? 'PATCH' : 'DELETE' }, url, parts: url.pathname.slice(1).split('/'),
    readBody: async () => body, account: async () => f.ids.alice, accountHistory: f.history, deckLists: f.offline.deckLists });
}

test('stream checks cover active deck metadata even with empty versions and expose only the original response', async () => {
  const f = await setup(), { deckId } = f;
  const reads = [], read = f.store.read.bind(f.store);
  f.store.read = key => { reads.push(key); return read(key); };
  async function check(rechecking = true, versions = []) {
    reads.length = 0;
    const receipts = [];
    const response = await f.service.deckLists['deck-versions']('alice', f.ids.alice, {}, () => {}, {
      captureWitness: (...args) => receipts.push(args), rechecking,
    });
    assert.deepEqual(response, { accountId: f.ids.alice, data: { versions } });
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].length, 1);
    assert.match(receipts[0][0], /^[0-9a-f]{64}$/);
    assert.equal(reads.filter(key => key.includes('/decks/')).length, 1);
    assert.equal(reads.filter(key => key.includes('/private-deck-lists-v1/')).length, 1);
    return receipts[0][0];
  }
  assert.deepEqual(await f.versions(), { versions: [] });
  assert.equal(reads.some(key => key.includes('/decks/')), false);
  const before = await check(false);
  assert.equal(await check(), before);
  await f.create('bob');
  assert.equal(await check(), before);
  await metadata(f, { name: 'Other name' });
  const renamed = await check();
  assert.notEqual(renamed, before);
  await metadata(f, { commanderNames: ['Kess'] });
  const changed = await check();
  assert.notEqual(changed, renamed);
  await metadata(f, { archived: true });
  const empty = await check(false);
  assert.notEqual(empty, changed);
  const next = await f.create('alice');
  assert.notEqual(await check(), empty);
  await metadata(f, { archived: false });
  const restored = await check();
  await f.save(0, '1 Ancient Tomb');
  const first = await check(false, [{ deckId, revision: 1, hasList: true, minimum: 4 }]);
  assert.notEqual(first, restored);
  assert.equal(await check(), first);
  await f.save(1, '1 Ancient Tomb\n1 Sol Ring');
  const edited = await check();
  assert.notEqual(edited, first);
  await f.clear(2);
  const cleared = await check();
  assert.notEqual(cleared, edited);
  await f.history.removeDeck(f.ids.alice, next);
  assert.notEqual(await check(), cleared);
});

test('archive and restore retire grants without losing list text or changing unrelated lists, unlike ordinary metadata edits', async () => {
  const f = await setup(), second = await f.create('alice');
  await f.save(0);
  await f.save(0, '1 Plains', second);
  await metadata(f, { favorite: true });
  await metadata(f, { name: 'Renamed' });
  assert.deepEqual(await f.read(), { deckId: f.deckId, revision: 1, text: simple });
  const editor = [], versions = [];
  await f.read((store, keys) => editor.push(watchPendingRead(store, keys)));
  await f.call('alice', 'deck-versions', {}, (store, keys) => versions.push(watchPendingRead(store, keys)));
  await metadata(f, { archived: true });
  assert.ok(editor.map(finish => finish()).some(Boolean));
  assert.ok(versions.map(finish => finish()).some(Boolean));
  await assert.rejects(f.read(), conflict);
  assert.deepEqual((await f.versions()).versions, [{ deckId: second, revision: 1, hasList: true, minimum: 0 }]);
  await metadata(f, { archived: false });
  assert.deepEqual(await f.read(), { deckId: f.deckId, revision: 3, text: simple });
  await assert.rejects(f.clear(1), conflict);
  await metadata(f);
  await metadata(f);
  assert.deepEqual(await f.offline.deckLists.export(f.ids.alice), [{ deckId: second, revision: 1, text: '1 Plains' }]);
});

test('the archive guard spans metadata failure and advances consent before the archive write begins', async () => {
  const f = await setup();
  await f.save(0);
  f.history.updateDeck = async () => {
    const [, raw] = [...f.store.values].find(([key]) => key.includes('private-deck-lists-v1/'));
    assert.equal(raw.lists[f.deckId].revision, 2);
    await assert.rejects(f.read(), conflict);
    await assert.rejects(f.versions(), conflict);
    await assert.rejects(f.save(2, '1 Forest'), conflict);
    throw new Error('Archive interrupted');
  };
  await assert.rejects(metadata(f, { archived: true }), /Archive interrupted/);
  assert.deepEqual(await f.read(), { deckId: f.deckId, revision: 2, text: simple });
  assert.deepEqual((await f.versions()).versions, [{ deckId: f.deckId, revision: 2, hasList: true, minimum: 0 }]);
});

test('metadata changes never create list rows for decks with missing or cleared text', async () => {
  const f = await setup();
  await metadata(f, { archived: true });
  await metadata(f, { archived: false });
  assert.equal(await f.offline.deckLists.pending(f.ids.alice), false);
  await f.save(0);
  await f.clear(1);
  await metadata(f, { archived: true });
  await metadata(f, { archived: false });
  assert.deepEqual(await f.read(), { deckId: f.deckId, revision: 2, text: null });
});

test('deck evidence routes require active owner, bound revision and read admission without persisting observations', async () => {
  const f = await setup(), point = { deckId: f.deckId, revision: 1 };
  const route = (operation, input = point, allowed = true) => {
    const url = new URL('http://local/api/community/social/' + operation);
    const req = { method: 'POST', url: url.pathname, headers: { 'x-account-target': f.ids.alice, 'content-type': 'application/json' } };
    return communitySocialRoute({ req, url, service: f.service, verifySubject: async () => 'alice',
      admit: request => allowed && request.operation === 'open', readBody: async () => input });
  };
  await f.save(0);
  const before = structuredClone(f.store.values);
  f.discovery.now = () => 123456789;
  for (const op of ['deck-observation', 'deck-results']) {
    const result = await route(op);
    assert.equal(result.status, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.deepEqual(result.data, { targetAccountId: f.ids.alice, data: { ...point,
      ...(op === 'deck-observation' ? { observedAt: 123456789 } : { games: [], hasMore: false }) } });
    assert.equal((await route(op, point, false)).status, 429);
    for (const bad of [{ ...point, observedAt: 1 }, { ...point, revision: 0 }, { deckId: f.deckId }]) {
      assert.equal((await route(op, bad)).status, 400);
    }
    await assert.rejects(f.call('bob', op, point), conflict);
    await assert.rejects(f.call('alice', op, { ...point, revision: 2 }), conflict);
  }
  assert.deepEqual(f.store.values, before);
  await f.clear(1);
  for (const op of ['deck-observation', 'deck-results']) {
    assert.equal((await route(op, { ...point, revision: 2 })).status, 409);
  }
});

test('deck evidence results use only newest 20 physical verified history candidates and disclose no list or game details', async () => {
  const f = await setup(), point = { deckId: f.deckId, revision: 1 };
  await f.save(0);
  const games = {}, add = (n, extra = {}) => {
    games['row' + n] = { gameId: 'game_' + n, deckId: f.deckId, completionVerified: true, startedAt: 100, completedAt: 200 + n,
      tableRef: 'private', won: false, ...extra };
  };
  add(0); // Below the physical boundary.
  add(1); add(2, { won: true }); add(3, { tied: true }); add(4, { tied: true, won: true });
  add(5, { completionVerified: false }); add(6, { startedAt: 0 }); add(7, { startedAt: 207 });
  add(8, { won: 'yes' }); add(9, { tied: 1 }); add(10, { gameId: 'game_duplicate' }); add(11, { gameId: 'game_duplicate' });
  add(12); // Removed below.
  for (let n = 13; n <= 20; n++) add(n, { deckId: 'deck_other' });
  await f.store.write('account-history/verified-progress/' + f.ids.alice + '.json', { games, removed: { row12: true } });
  const before = structuredClone(f.store.values);
  assert.deepEqual(await f.call('alice', 'deck-results', point), { ...point, hasMore: true, games:
    ['shared-win', 'tie', 'win', 'loss'].map((outcome, index) => ({
      gameId: 'game_' + (4 - index), startedAt: 100, completedAt: 204 - index, outcome,
    })) });
  assert.deepEqual(f.store.values, before);
});

test('deck evidence rejects a list revision changed on another worker during results lookup', async () => {
  const f = await setup(), point = { deckId: f.deckId, revision: 1 };
  await f.save(0);
  const page = f.history.ownedVerifiedGamePage.bind(f.history);
  f.history.ownedVerifiedGamePage = async (...args) => {
    const result = await page(...args);
    const key = [...f.store.values.keys()].find(key => key.includes('/private-deck-lists-v1/'));
    const row = structuredClone(f.store.values.get(key));
    row.generation++;
    row.lists[f.deckId].revision++;
    await f.store.write(key, row);
    return result;
  };
  await assert.rejects(f.call('alice', 'deck-results', point), conflict);
});

test('private deck versions expose curated pair counts only by exact owner opt-in and preserve the stream witness', async () => {
  const f = await setup(), input = { pairHints: true }, op = 'deck-versions';
  for (const bad of [{ pairHints: false }, { pairHints: 1 }, { ...input, deckId: f.deckId }]) {
    await assert.rejects(f.call('alice', op, bad), invalid);
  }
  await f.save(0, "1 Thassa's Oracle\n1 Demonic Consultation\n1 Walking Ballista\n1 Heliod, Sun-Crowned\n1 Demonic Tutor");
  const legacy = await f.versions();
  assert.equal(Object.hasOwn(legacy.versions[0], 'pairHints'), false);
  const before = structuredClone(f.store.values);
  assert.deepEqual(await f.call('bob', op, input), { versions: [] });
  await assert.rejects(f.service.deckLists[op]('bob', f.ids.alice, input), conflict);
  const url = new URL('http://local/api/community/social/deck-versions');
  const req = { method: 'POST', url: url.pathname, headers: { 'x-account-target': f.ids.alice, 'content-type': 'application/json' } };
  let check;
  const response = await communitySocialRoute({ req, url, service: f.service, verifySubject: async () => 'alice',
    admit: () => true, readBody: async () => input, watchAccess: () => {}, onRecheck: handler => { check = handler; } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { targetAccountId: f.ids.alice, data: {
    versions: [{ ...legacy.versions[0], pairHints: { loops: 1, finishes: 1, tutors: 1 } }],
  } });
  assert.equal(await check(), true);
  assert.deepEqual(f.store.values, before);
  await f.save(1, '1 Demonic Tutor');
  assert.equal(await check(), false);
  assert.deepEqual(await f.call('alice', op, input), await f.versions());
  await f.clear(2);
  assert.deepEqual(await f.call('alice', op, input), await f.versions());
});
