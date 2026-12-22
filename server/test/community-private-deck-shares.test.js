import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial, socialAccountData } from '../src/community-social-http.js';
import { watchPendingRead } from '../src/pending-read.js';

const conflict = { status: 409 };
const text = '1 Sol Ring\n36 Island';
async function setup() {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const ids = {}, accounts = [];
  for (const providerSubject of ['alice', 'bob', 'carol']) {
    const accountId = await history.ensureAccount(providerSubject);
    ids[providerSubject] = accountId;
    accounts.push({ providerSubject, accountId });
  }
  const areaId = 'fixture-salem', preferences = { availability: [], deckExpectations: [] };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { accounts, areas: [areaId] } });
  const social = createCommunitySocial(discovery), { friends, deckShares, deckLists } = social;
  for (const [name, id] of Object.entries(ids)) await discovery.save(name, id, { expectedRevision: 0, areaId, discoverable: true,
    acceptChallenges: true, matching: { bracket: 0, pace: 0, consistency: 'unknown' }, displayName: name, introduction: '', ...preferences });
  const { deckId } = await history.createDeck(ids.alice, { name: 'Only me', commanderName: 'Private commander' });
  const edit = (revision, value) => deckLists['set-deck-list']('alice', ids.alice, { deckId, revision,
    ...(value ? { action: 'save', text: value } : { action: 'clear' }) });
  await edit(0, text);
  const card = async (name, peer) => {
    const { data } = await discovery.browse(name, ids[name], { areaId, preferences });
    const { listingId, publicationRevision, choice } = data.players.find(row => row.displayName === peer);
    return { target: { kind: 'player', areaId, listingId, publicationRevision }, choice };
  };
  const choose = async (name, peer, interested = true) => {
    const { target, choice: { revision, choiceVersion } } = await card(name, peer);
    await discovery.interest(name, ids[name], { target, revision, choiceVersion, interested });
  };
  const mutual = async () => { await choose('alice', 'bob'); await choose('bob', 'alice'); };
  const ref = (name, peer) => friends.friendId(ids[name], ids[peer]);
  const open = async (name, peer, watch) => (await deckShares['deck-shares'](name, ids[name], { friendId: ref(name, peer) }, watch)).data;
  const manage = async () => (await deckShares['shared-decks']('alice', ids.alice, {})).data.shares;
  const save = async input => (await deckShares['share-deck']('alice', ids.alice, input)).data;
  const grant = async () => ({ action: 'share', deckId, revision: 1, requestId: 'share_001',
    friendId: ref('alice', 'bob'), shareToken: (await open('alice', 'bob')).shareToken });
  const revoke = shareId => save({ action: 'revoke', friendId: ref('alice', 'bob'), shareId });
  const connect = async () => {
    const { target, choice } = await card('alice', 'bob');
    await friends.change('alice', ids.alice, { action: 'offer', requestId: 'friend_offer', target, choiceToken: choice.choiceVersion });
    await friends.change('bob', ids.bob, { action: 'accept', requestId: 'friend_accept', revision: 1, friendId: ref('bob', 'alice') });
  };
  return { ids, deckId, history, store, discovery, social, deckShares, deckLists, choose, mutual, open, manage, edit, grant, save, revoke, connect };
}

test('one current match receives only the exact list, independent of message settings; revocation prevents replay', async () => {
  const f = await setup();
  await f.choose('alice', 'bob');
  assert.equal((await f.open('alice', 'bob')).canShare, false);
  await f.choose('bob', 'alice');
  await f.social.messages.receive('bob', f.ids.bob, { receive: 'off', revision: 0 });
  const input = await f.grant();
  await assert.rejects(f.save({ ...input, revision: 2 }), conflict);
  await assert.rejects(f.save({ ...input, text }), { status: 400 });
  await assert.rejects(f.save({ ...input, friendId: (await f.open('alice', 'carol')).friendId }), conflict);
  assert.deepEqual(await f.save(input), { saved: true });
  await f.save(input);
  const [{ shareId }] = await f.manage();
  const guards = [];
  const bob = await f.open('bob', 'alice', (store, keys) => guards.push(watchPendingRead(store, keys)));
  assert.deepEqual(bob.incoming, { shareId, text });
  assert.equal(bob.outgoing, null);
  assert.deepEqual((await f.social.messages.inbox('bob', f.ids.bob, {})).data.conversations, []);
  assert.ok(!JSON.stringify(bob).includes(f.deckId));
  assert.equal((await f.open('carol', 'alice')).incoming, null);
  const offline = socialAccountData(f.store);
  assert.deepEqual((await offline.export(f.ids.alice)).personalDeckShares, await f.manage());
  assert.equal((await offline.export(f.ids.bob)).personalDeckShares, undefined);
  const shares = [...f.store.values].filter(([path]) => path.includes('private-deck-shares'));
  assert.ok(shares.length && !JSON.stringify(shares).includes('Sol Ring'));
  await f.revoke(shareId);
  assert.ok(guards.map(finish => finish()).some(Boolean));
  await f.revoke(shareId);
  await assert.rejects(f.save(input), conflict);
  assert.equal((await f.open('bob', 'alice')).incoming, null);
  await f.save(await f.grant());
  await assert.rejects(f.revoke(shareId), conflict);
});

test('unrelated choices preserve grants; a friendship alone or a new match never restores old consent', async () => {
  const f = await setup();
  await f.mutual();
  await f.connect();
  const input = await f.grant();
  await f.save(input);
  await f.choose('alice', 'carol');
  const guards = [];
  const view = await f.open('bob', 'alice', (store, keys) => guards.push(watchPendingRead(store, keys)));
  assert.equal(view.incoming.text, text);
  await f.choose('alice', 'bob', false);
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.equal(await f.social.friends.accepted(f.ids.alice, f.ids.bob), true);
  assert.equal((await f.open('bob', 'alice')).canShare, false);
  await f.choose('alice', 'bob');
  assert.equal((await f.open('bob', 'alice')).incoming, null);
  await assert.rejects(f.save(input), conflict);
  await f.choose('bob', 'alice', false);
  await f.revoke(view.incoming.shareId);
  assert.deepEqual(await f.manage(), []);
});

test('editing, clearing, archiving or either participant blocking permanently retires the old list and open snapshot', async () => {
  for (const action of ['edit', 'clear', 'archive', 'sender-block', 'recipient-block']) {
    const f = await setup();
    await f.mutual();
    const input = await f.grant();
    await f.save(input);
    const guards = [];
    const { incoming } = await f.open('bob', 'alice', (store, keys) => guards.push(watchPendingRead(store, keys)));
    assert.ok(incoming);
    if (action === 'edit' || action === 'clear') {
      await f.edit(1, action === 'edit' ? '1 Forest' : null);
      await f.edit(2, text);
    } else if (action === 'archive') {
      for (const archived of [true, false]) {
        await f.deckLists.withMetadataChange(f.ids.alice, f.deckId, () => f.history.updateDeck(f.ids.alice, f.deckId, { archived }));
      }
    } else {
      const { blocks } = f.discovery;
      const [a, b] = action === 'sender-block' ? [f.ids.alice, f.ids.bob] : [f.ids.bob, f.ids.alice];
      await blocks.block(a, b, 'Player');
      assert.equal((await f.open('bob', 'alice')).incoming, null);
      await blocks.unblock(a, (await blocks.list(a))[0].id);
      await f.mutual();
    }
    assert.ok(guards.map(finish => finish()).some(Boolean), action);
    assert.equal((await f.open('bob', 'alice')).incoming, null, action);
    await assert.rejects(f.save(input), conflict);
    await f.revoke(incoming.shareId);
  }
});

test('either participant can erase registrations without an active pilot, fencing a delayed first share', async () => {
  for (const actor of ['alice', 'bob']) {
    const f = await setup();
    await f.mutual();
    const input = await f.grant(), update = f.store.update.bind(f.store);
    let writes = 0;
    f.store.update = async (path, change, options) => {
      if (path.includes('/private-deck-shares-v1/') && ++writes === 3) {
        f.store.update = update;
        await f.deckShares.erase(f.ids[actor]);
      }
      return update(path, change, options);
    };
    await assert.rejects(f.save(input), conflict);
    assert.equal(await f.deckShares.pending(f.ids[actor]), false);
    assert.deepEqual(await f.deckShares.export(f.ids.alice), []);
    const stored = JSON.stringify([...f.store.values].filter(([path]) => path.includes('/private-deck-shares-v1/')));
    assert.ok(!stored.includes(input.friendId) && !stored.includes(f.deckId));
  }
});

test('a held read cannot expose list text when the owner revokes during final authority confirmation', async () => {
  const f = await setup();
  await f.mutual();
  await f.save(await f.grant());
  const [{ shareId }] = await f.manage();
  const authority = f.discovery.authority, run = authority.run.bind(authority);
  authority.run = async (...args) => {
    const result = await run(...args);
    authority.run = run;
    await f.revoke(shareId);
    return result;
  };
  await assert.rejects(f.open('bob', 'alice'), conflict);
  assert.deepEqual(await f.manage(), []);
});

test('deleting the deck permanently withdraws it while management survives roster loss', async () => {
  const f = await setup();
  await f.mutual();
  await f.save(await f.grant());
  const [{ shareId }] = await f.manage();
  const guards = [];
  await f.open('bob', 'alice', (store, keys) => guards.push(watchPendingRead(store, keys)));
  await f.deckLists.withMetadataChange(f.ids.alice, f.deckId, async () => {
    await f.history.removeDeck(f.ids.alice, f.deckId);
    await f.deckLists.remove(f.ids.alice, f.deckId);
  });
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.equal((await f.open('bob', 'alice')).incoming, null);
  f.discovery.manifest.accounts.delete(f.ids.bob);
  await f.revoke(shareId);
  assert.deepEqual(await f.manage(), []);
});
