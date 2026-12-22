import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { CommunityPrivateDeckLists } from '../src/community-private-deck-lists.js';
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

test('pilot deck comparisons require the exact allowed Pod and plan even for previously stored declarations', async t => {
  const f = await fixture();
  const crossPod = { ...plan, podId: 'pod_other' };
  const crossPlan = { ...plan, postId: 'plan_' + 'c'.repeat(64) };
  const retiredPod = { ...plan, podId: 'pod_retired' };
  const old = [];
  for (const target of [crossPod, crossPlan, retiredPod]) {
    const input = await f.input('guest', deck, target);
    await f.set('guest', input);
    old.push({ ...input, revision: 1 });
  }
  f.discovery.socialScope = {
    allowsPod: id => id === plan.podId || id === crossPod.podId,
    allowsPlan: (pod, post) => pod === crossPod.podId ? post === crossPlan.postId : post === plan.postId,
  };
  const prove = t.mock.method(f.service.pods, 'meetupDeckEligibility');
  for (const row of old) {
    const { podId, postId } = row;
    await assert.rejects(f.call('host', { podId, postId }), conflict);
    await assert.rejects(f.call('guest', { podId, postId, ownEstimate: true }), conflict);
    await assert.rejects(f.set('guest', row), conflict);
    await assert.rejects(f.set('guest', { ...row, deck: null }), conflict);
  }
  assert.equal(prove.mock.callCount(), 0);
  assert.deepEqual(await f.call('guest', { mine: true }), { declarations: [] });
  assert.equal((await f.service.repository.export(f.ids.guest)).length, 3);
  const current = await f.input('guest');
  await f.set('guest', current);
  assert.deepEqual((await f.call('host')).others, [deck]);
  assert.deepEqual(await f.call('guest', { mine: true }), { declarations: [{ ...current, revision: 1 }] });
  f.close();
  await f.set('guest', { ...current, revision: 1, deck: null });
  assert.deepEqual(await f.call('guest', { mine: true }), { declarations: [] });
});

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

test('optional overall disruption survives private storage and anonymous comparison until explicitly cleared', async () => {
  const f = await fixture();
  for (const disruptionLevel of ['light', 'moderate', 'heavy', undefined]) {
    const summary = disruptionLevel ? { ...deck, disruptionLevel } : deck;
    await f.set('guest', await f.input('guest', summary));
    assert.deepEqual((await f.call('host')).others, [summary]);
    assert.deepEqual((await f.call('guest')).own, summary);
    assert.deepEqual((await f.call('guest', { mine: true })).declarations[0].deck, summary);
  }
});

test('optional playstyle is visible independently and alongside overall disruption until cleared', async () => {
  const f = await fixture();
  for (const traits of [{ playstyle: 'aggro' }, { playstyle: 'midrange', disruptionLevel: 'light' }, { disruptionLevel: 'light' }]) {
    const summary = { ...deck, ...traits };
    await f.set('guest', await f.input('guest', summary));
    assert.deepEqual((await f.call('host')).others, [summary]);
    assert.deepEqual((await f.call('guest')).own, summary);
    assert.deepEqual((await f.call('guest', { mine: true })).declarations[0].deck, summary);
  }
});

test('wire rejects private fields, scores, stale revisions, missing fields and injected identifiers', async () => {
  const f = await fixture(), body = await f.input('guest');
  for (const extra of [{ deckId: 'private' }, { token: 'forged' }, { notes: 'comment' }, { postId: 'invalid' }, { revision: -1 }]) {
    await assert.rejects(f.set('guest', { ...body, ...extra }), { status: 400 });
  }
  for (const extra of [{ disruption: undefined }, { deckId: 'private' }, { text: '1 Card' }, { skill: 2 }, { power: 4 },
    { disruptionLevel: 'high' }, { disruptionLevel: null }, { disruptionLevel: ['light'] }, { disruptionLevel: 3 },
    { playstyle: 'invalid' }, { playstyle: null }, { playstyle: ['aggro'] }, { playstyle: 3 },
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

async function linkedFixture() {
  const f = await fixture(), history = f.discovery.history, account = f.ids.guest;
  const lists = new CommunityPrivateDeckLists(f.store, f.discovery);
  const { deckId } = await history.createDeck(account, { name: 'Private name', commanderName: 'Talrand' });
  const edit = (revision, text) => lists['set-deck-list']('guest', account, { deckId, revision,
    ...(text ? { action: 'save', text } : { action: 'clear' }) });
  await edit(0, '1 Sol Ring');
  const input = { ...await f.input('guest'), listSource: { deckId, revision: 1 } };
  const archive = archived => lists.withMetadataChange(account, deckId, () => history.updateDeck(account, deckId, { archived }));
  const remove = () => lists.withMetadataChange(account, deckId, async () => {
    await history.removeDeck(account, deckId);
    await lists.remove(account, deckId);
  });
  return { ...f, deckId, edit, archive, remove, linked: input };
}

test('only exact owned active list versions can be linked; receipts, peer views and exports contain no list source', async () => {
  const f = await linkedFixture(), { linked, deckId } = f;
  for (const listSource of [null, { deckId, revision: 0 }, { deckId, revision: 1, text: '1 Sol Ring' }, { deckId }, { revision: 1 }]) {
    await assert.rejects(f.set('guest', { ...linked, listSource }), { status: 400 });
  }
  await assert.rejects(f.set('guest', { ...linked, listSource: { deckId, revision: 2 } }), conflict);
  await assert.rejects(f.set('host', { ...await f.input('host'), listSource: linked.listSource }), conflict);
  assert.deepEqual(await f.set('guest', linked), { saved: true });
  assert.deepEqual(await f.set('guest', linked), { saved: true });
  const own = await f.call('guest'), host = await f.call('host'), mine = await f.call('guest', { mine: true });
  assert.equal(own.ownLinked, true);
  assert.deepEqual(own.own, deck);
  assert.deepEqual(host.others, [deck]);
  assert.equal(Object.hasOwn(host, 'ownLinked'), false);
  const exported = await new PlannedDeckStore(f.store).export(f.ids.guest);
  const response = JSON.stringify([own, host, mine, exported]);
  assert.doesNotMatch(response, /listSource|receipt|Sol Ring|Private name|Talrand/);
  assert.equal(response.includes(deckId), false);
  assert.doesNotMatch(JSON.stringify([...f.store.values].filter(([path]) => path.includes('planned-decks-v1'))), /Sol Ring|Private name|Talrand/);
  await assert.rejects(f.set('guest', { ...linked, deck: null, revision: 1 }), { status: 400 });
});

test('linked edits retain the original proof; list changes fence old edits but permit a fresh standalone declaration', async () => {
  const f = await linkedFixture();
  await f.set('guest', f.linked);
  const updated = { ...deck, pace: 9 };
  const edit = await f.input('guest', updated);
  await f.set('guest', edit);
  await f.set('guest', edit);
  await assert.rejects(f.set('guest', { ...edit, listSource: f.linked.listSource }), conflict);
  const previous = await f.call('guest', plan, f.watch);
  assert.equal(previous.ownLinked, true);
  assert.deepEqual(previous.own, updated);
  const delayed = await f.input('guest');
  await f.edit(1, '1 Mountain');
  assert.equal(f.retired(), true);
  await assert.rejects(f.set('guest', delayed), conflict);
  await assert.rejects(f.set('guest', edit), conflict);
  const current = await f.call('guest');
  assert.equal(current.own, null);
  assert.equal(current.revision, previous.revision);
  assert.notEqual(current.token, previous.token);
  assert.equal(Object.hasOwn(current, 'ownLinked'), false);
  const fresh = await f.input('guest', updated);
  await f.set('guest', fresh);
  await f.set('guest', fresh);
  const unlinked = await f.call('guest', plan, f.watch);
  assert.equal(Object.hasOwn(unlinked, 'ownLinked'), false);
  await f.edit(2, '1 Plains');
  assert.equal(f.retired(), false);
  assert.deepEqual((await f.call('host')).others, [updated]);
});

for (const event of ['edit', 'clear', 'archive', 'delete']) test('linked list ' + event + ' retires a peer comparison and preserves explicit owner withdrawal', async () => {
  const f = await linkedFixture();
  await f.set('guest', f.linked);
  const before = await f.call('host', plan, f.watch);
  assert.deepEqual(before.others, [deck]);
  if (event === 'edit') await f.edit(1, '1 Island');
  if (event === 'clear') await f.edit(1);
  if (event === 'archive') await f.archive(true);
  if (event === 'delete') await f.remove();
  assert.equal(f.retired(), true);
  if (event === 'archive') await f.archive(false);
  const hidden = await f.call('host');
  assert.deepEqual(hidden.others, []);
  assert.equal(hidden.unknown, before.unknown + 1);
  assert.equal((await f.call('guest')).own, null);
  await assert.rejects(f.set('guest', f.linked), conflict);
  const { declarations: [stored] } = await f.call('guest', { mine: true });
  assert.deepEqual(stored, { ...plan, token: f.linked.token, revision: 1, deck });
  await f.set('guest', { ...stored, deck: null });
  assert.deepEqual((await f.call('guest', { mine: true })).declarations, []);
});

test('a list changed before the declaration write cannot authorize the stale summary', async () => {
  const f = await linkedFixture();
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change, options) => {
    if (path.includes('planned-decks-v1')) {
      f.store.update = update;
      await f.edit(1, '1 Island');
    }
    return update(path, change, options);
  };
  await assert.rejects(f.set('guest', f.linked), conflict);
  assert.equal((await f.call('guest')).own, null);
  assert.deepEqual((await f.call('guest', { mine: true })).declarations, []);
});

test('only the linked owner can opt into a current estimate with no extra storage reads', async t => {
  const f = await linkedFixture(), input = { ...plan, ownEstimate: true };
  await f.set('guest', f.linked);
  assert.deepEqual(await f.call('guest', input), await f.call('guest')); // Sol Ring alone has no estimate.
  const reads = [], read = f.store.read.bind(f.store);
  f.store.read = key => { reads.push(key); return read(key); };
  const compare = async (body, rechecking) => {
    reads.length = 0;
    const { data } = await f.service['planned-decks']('guest', f.ids.guest, body, undefined, { rechecking });
    return { data, paths: [...reads] };
  };
  let revision = 1;
  for (const [minimum, text] of [[3, '1 Rhystic Study'], [4, '1 Mana Vault'],
    [5, '1 Mana Vault\n1 Chrome Mox\n1 Mox Diamond\n1 Ancient Tomb']]) {
    await f.edit(revision++, text);
    const stale = await f.call('guest', input);
    assert.equal(stale.own, null);
    assert.equal(Object.hasOwn(stale, 'ownMinimum'), false);
    await f.set('guest', { ...await f.input('guest'), listSource: { deckId: f.deckId, revision } });
    for (const rechecking of [false, true]) {
      const original = await compare(plan, rechecking), estimate = await compare(input, rechecking);
      assert.deepEqual(estimate.paths, original.paths);
      assert.equal(estimate.paths.filter(path => path.includes('/private-deck-lists-v1/')).length, rechecking ? 1 : 2);
      assert.equal(Object.hasOwn(original.data, 'ownMinimum'), false);
      assert.deepEqual(estimate.data, { ...original.data, ownMinimum: minimum });
      assert.deepEqual(estimate.data.own, deck);
      assert.doesNotMatch(JSON.stringify(estimate.data), /deckId|listSource|Rhystic|Vault|Mox|Tomb/);
      if (minimum === 3) t.diagnostic((rechecking ? 'Scheduled' : 'Initial') + ' reads: ' + estimate.paths.length);
    }
    const peer = await f.call('host', input);
    assert.deepEqual(peer, await f.call('host'));
    assert.deepEqual(peer.others, [deck]);
    assert.doesNotMatch(JSON.stringify([await f.call('guest', { mine: true }), await f.service.repository.export(f.ids.guest)]),
      /ownMinimum|ownEstimate|listSource|deckId/);
  }
  await f.call('guest', input, f.watch);
  await f.archive(true);
  assert.equal(f.retired(), true);
  assert.equal(Object.hasOwn(await f.call('guest', input), 'ownMinimum'), false);
});

test('estimate is read-only, requires exact true and never applies to standalone declarations', async () => {
  const f = await fixture(), body = await f.input('guest');
  for (const ownEstimate of [false, null, 1, 'true', {}]) {
    await assert.rejects(f.call('guest', { ...plan, ownEstimate }), { status: 400 });
  }
  await assert.rejects(f.call('guest', { mine: true, ownEstimate: true }), { status: 400 });
  await assert.rejects(f.call('guest', { ...plan, ownEstimate: true, deckId: 'deck_private' }), { status: 400 });
  await assert.rejects(f.set('guest', { ...body, ownEstimate: true }), { status: 400 });
  await assert.rejects(f.set('guest', { ...body, ownMinimum: 4 }), { status: 400 });
  await f.set('guest', body);
  assert.deepEqual(await f.call('guest', { ...plan, ownEstimate: true }), await f.call('guest'));
  f.update('guest');
  await assert.rejects(f.call('guest', { ...plan, ownEstimate: true }), conflict);
});

test('explicit replacement stops inheriting the linked list, persists only a receipt and retries independently', async () => {
  const f = await linkedFixture();
  await f.set('guest', f.linked);
  const before = await f.call('guest', plan, f.watch);
  assert.equal(before.ownLinked, true);
  const edit = await f.input('guest', { ...deck, commander: 'Alela' });
  const replace = { ...edit, replaceLinked: true };
  assert.deepEqual(await f.set('guest', replace), { saved: true });
  assert.equal(f.retired(), true);
  const after = await f.call('guest', { ...plan, ownEstimate: true });
  assert.deepEqual(after.own, edit.deck);
  assert.equal(after.revision, 2);
  assert.equal(Object.hasOwn(after, 'ownLinked'), false);
  const stored = await f.service.repository.read(f.ids.guest, plan);
  assert.match(stored.receipt, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(stored).sort(), ['deck', 'podId', 'postId', 'receipt', 'revision', 'token']);
  assert.doesNotMatch(JSON.stringify([after, await f.call('guest', { mine: true }), await f.call('host'),
    await f.service.repository.export(f.ids.guest)]), /receipt|replaceLinked|listSource|ownMinimum|deckId/);
  await assert.rejects(f.set('guest', edit), conflict);
  await assert.rejects(f.set('guest', { ...edit, listSource: f.linked.listSource }), conflict);
  await assert.rejects(f.set('guest', { ...replace, deck }), conflict);
  assert.deepEqual(await f.set('guest', replace), { saved: true });
  await f.call('host', plan, f.watch);
  await f.edit(1, '1 Mana Vault');
  assert.equal(f.retired(), false);
  assert.deepEqual(await f.set('guest', replace), { saved: true });
  assert.deepEqual(await f.call('guest', { ...plan, ownEstimate: true }), after);
  assert.deepEqual((await f.call('host')).others, [edit.deck]);
  await assert.rejects(f.set('guest', { ...replace, revision: 2 }), conflict);
  await f.set('guest', await f.input('guest'));
  await assert.rejects(f.set('guest', replace), conflict);
});

test('replacement cannot substitute for an independent write, inherited edit, stale link or new seat', async () => {
  const f = await linkedFixture();
  const independent = await f.input('guest');
  const replace = { ...independent, replaceLinked: true };
  await assert.rejects(f.set('guest', replace), conflict);
  await f.set('guest', independent);
  await assert.rejects(f.set('guest', replace), conflict);
  await f.set('guest', { ...await f.input('guest'), listSource: f.linked.listSource });
  const inherited = await f.input('guest');
  await f.set('guest', inherited);
  await assert.rejects(f.set('guest', { ...inherited, replaceLinked: true }), conflict);
  const linked = await f.input('guest');
  await f.edit(1, '1 Island');
  await assert.rejects(f.set('guest', linked), conflict);
  await assert.rejects(f.set('guest', { ...linked, replaceLinked: true }), conflict);
  const restart = await f.input('guest');
  await assert.rejects(f.set('guest', { ...restart, replaceLinked: true }), conflict);
  await f.set('guest', { ...restart, listSource: { deckId: f.deckId, revision: 2 } });
  const priorSeat = await f.input('guest');
  f.update('guest', 2);
  for (const body of [priorSeat, await f.input('guest')]) {
    await assert.rejects(f.set('guest', { ...body, replaceLinked: true }), conflict);
  }
});

test('replacement is exact, non-null, source-free and revalidates the prior link before commit', async () => {
  const f = await linkedFixture();
  await f.set('guest', f.linked);
  const current = await f.input('guest');
  for (const replaceLinked of [false, null, undefined, 'true', 1, {}]) {
    await assert.rejects(f.set('guest', { ...current, replaceLinked }), { status: 400 });
  }
  const replace = { ...current, replaceLinked: true };
  for (const extra of [{ deck: null }, { listSource: f.linked.listSource }, { replacing: f.linked.listSource }]) {
    await assert.rejects(f.set('guest', { ...replace, ...extra }), { status: 400 });
  }
  await assert.rejects(f.call('guest', { ...plan, replaceLinked: true }), { status: 400 });
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change, options) => {
    if (path.includes('/planned-decks-v1/')) {
      f.store.update = update;
      await f.edit(1, '1 Island');
    }
    return update(path, change, options);
  };
  await assert.rejects(f.set('guest', replace), conflict);
  const row = await f.service.repository.read(f.ids.guest, plan);
  assert.equal(row.revision, 1);
  assert.deepEqual(row.listSource, f.linked.listSource);
  assert.deepEqual((await f.call('host')).others, []);
});
