import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { NearbyProfiles, nearbyProfilePath } from '../src/community-nearby-profiles.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';

const profile = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Rowan', introduction: 'Precons welcome.', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const preferences = { deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const browse = { areaId: 'fixture-salem', preferences };
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
async function fixture() {
  const store = new MemoryAccountHistoryStore(); let serial = 0;
  const history = new AccountHistory({ store, createId: () => 'nearby_fixture_' + ++serial }), accounts = {};
  for (const subject of ['viewer', 'player', 'unlisted']) accounts[subject] = await history.ensureAccount(subject);
  const manifest = { accounts: ['viewer', 'player'].map(providerSubject => ({ providerSubject, accountId: accounts[providerSubject] })), areas: ['fixture-salem', 'fixture-other'] };
  const profiles = new NearbyProfiles({ store }), blocks = new MeetupInvitationBlocks(store);
  const service = createNearbyDiscovery({ appEnv: 'test', manifest, accountHistory: history, now: () => 0 });
  const createAccount = history.ensureAccount.bind(history);
  history.ensureAccount = () => assert.fail('Nearby created an account.');
  return { store, history, accounts, manifest, profiles, blocks, service, createAccount };
}

test('a private existing viewer browses another eligible account without a Pod or a new account/profile', async () => {
  const f = await fixture();
  const saved = await f.service.save('player', f.accounts.player, { expectedRevision: 0, ...profile });
  const before = structuredClone(f.store.values);
  const found = await f.service.browse('viewer', f.accounts.viewer, browse);
  assert.equal(found.accountId, f.accounts.viewer);
  assert.deepEqual(found.data.players, [{ listingId: saved.data.profile.listingId, publicationRevision: 1, displayName: 'Rowan', introduction: 'Precons welcome.',
    reasons: ['Both open to precon games', 'Both usually free Saturday afternoon'] }]);
  assert.equal(JSON.stringify(found.data).includes('acct_'), false);
  assert.deepEqual(f.store.values, before); assert.equal(f.store.values.has(nearbyProfilePath(f.accounts.viewer)), false);
  await f.service.save('player', f.accounts.player, { expectedRevision: 1, ...profile, discoverable: false });
  assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
});

test('publication and accepting challenges remain separate opt-ins and the viewer is excluded', async () => {
  const f = await fixture();
  await f.profiles.save(f.accounts.viewer, { expectedRevision: 0, ...profile, displayName: 'Viewer' });
  await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile, acceptChallenges: false });
  assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
  await f.profiles.save(f.accounts.player, { expectedRevision: 1, ...profile, areaId: 'fixture-other' });
  assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
});

test('both-direction existing invitation blocks and unlisted candidates are honored', async () => {
  for (const direction of ['viewer', 'player']) {
    const f = await fixture();
    await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
    await f.profiles.save(f.accounts.unlisted, { expectedRevision: 0, ...profile, displayName: 'Unlisted' });
    await f.blocks.block(f.accounts[direction], f.accounts[direction === 'viewer' ? 'player' : 'viewer'], 'Fixture player');
    assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
  }
});

test('invalid/default/staging/production configurations stay disabled before dependencies are inspected', () => {
  const poisoned = new Proxy({}, { get: () => assert.fail('Disabled configuration inspected account storage.') });
  for (const options of [ {}, { appEnv: 'production', manifest: {} }, { appEnv: 'staging', manifest: {} }, { appEnv: 'test', manifest: null },
    { appEnv: 'test', manifest: { accounts: [], areas: ['fixture-salem'] } }, { appEnv: 'test', manifest: { accounts: [], areas: ['salem'] } } ]) {
    assert.equal(createNearbyDiscovery({ ...options, accountHistory: poisoned }), null);
  }
});

test('strict bounded manifests and unlisted subjects cannot open or write owned state', async () => {
  const f = await fixture();
  for (const manifest of [ { ...f.manifest, latitude: 1 }, { ...f.manifest, accounts: [...f.manifest.accounts, f.manifest.accounts[0]] },
    { ...f.manifest, areas: ['fixture-salem', 'fixture-salem'] }, { ...f.manifest, accounts: Array(1) },
    { ...f.manifest, areas: Array(1) }, { ...f.manifest, areas: Array.from({ length: 9 }, (_, i) => 'fixture-' + i) },
    { ...f.manifest, accounts: Array.from({ length: 51 }, (_, i) => ({ providerSubject: 'subject' + i, accountId: 'acct_' + i })) } ]) {
    assert.equal(createNearbyDiscovery({ appEnv: 'test', manifest, accountHistory: f.history }), null);
  }
  const before = structuredClone(f.store.values);
  await assert.rejects(f.service.get('unlisted', f.accounts.unlisted), { code: 'NEARBY_FORBIDDEN' });
  await assert.rejects(f.service.save('viewer', f.accounts.player, { expectedRevision: 0, ...profile }), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(f.service.browse('viewer', f.accounts.viewer, { ...browse, areaId: 'fixture-unlisted' }), { code: 'NEARBY_INPUT' });
  assert.deepEqual(f.store.values, before);
});

for (const change of ['withdraw', 'contact', 'block', 'retire']) test(`held candidate eligibility discards a ${change} change observed by final candidate checks`, async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const available = f.history.isAccountAvailable.bind(f.history); let held = false;
  f.history.isAccountAvailable = async id => {
    const result = await available(id);
    if (id === f.accounts.player && !held) { held = true; entered.release(); await gate.promise; }
    return result;
  };
  const finding = f.service.browse('viewer', f.accounts.viewer, browse); await entered.promise;
  if (change === 'withdraw') await f.profiles.save(f.accounts.player, { expectedRevision: 1, ...profile, discoverable: false });
  if (change === 'contact') await f.profiles.save(f.accounts.player, { expectedRevision: 1, ...profile, acceptChallenges: false });
  if (change === 'block') await f.blocks.block(f.accounts.player, f.accounts.viewer, 'Viewer');
  if (change === 'retire') await f.history.deleteAccount('player');
  gate.release(); assert.deepEqual((await finding).data.players, []);
});

test('viewer retirement during held browse supersedes the completed candidate result', async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const query = f.store.queryNearbyArea.bind(f.store);
  f.store.queryNearbyArea = async (...args) => { const rows = await query(...args); entered.release(); await gate.promise; return rows; };
  const finding = f.service.browse('viewer', f.accounts.viewer, browse);
  const denied = assert.rejects(finding, { code: 'ACCOUNT_TARGET_CHANGED' });
  await entered.promise; await f.history.deleteAccount('viewer'); gate.release(); await denied;
});

test('withdrawal during final viewer validation excludes the player from pending and fresh browse results', async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const available = f.history.isAccountAvailable.bind(f.history); let viewerReads = 0;
  f.history.isAccountAvailable = async id => {
    const result = await available(id);
    if (id === f.accounts.viewer && ++viewerReads === 2) { entered.release(); await gate.promise; }
    return result;
  };
  const finding = f.service.browse('viewer', f.accounts.viewer, browse); await entered.promise;
  await f.profiles.save(f.accounts.player, { expectedRevision: 1, ...profile, discoverable: false });
  gate.release(); assert.deepEqual((await finding).data.players, []);
  assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
});

test('candidate read failures and corrupt or private query rows fail closed', async () => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const query = f.store.queryNearbyArea.bind(f.store);
  f.store.queryNearbyArea = async (...args) => { const rows = await query(...args); rows[0].value.latitude = 44; return rows; };
  await assert.rejects(f.service.browse('viewer', f.accounts.viewer, browse), { code: 'NEARBY_STORAGE' });
  f.store.queryNearbyArea = query;
  const read = f.store.read.bind(f.store);
  f.store.read = async path => { if (path === nearbyProfilePath(f.accounts.player)) throw new Error('PRIVATE'); return read(path); };
  await assert.rejects(f.service.browse('viewer', f.accounts.viewer, browse), { code: 'NEARBY_STORAGE' });
});

for (const method of ['save', 'browse']) test(`${method} captures its fixed input before awaited viewer authority`, async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const available = f.history.isAccountAvailable.bind(f.history); let held = false;
  f.history.isAccountAvailable = async id => {
    const result = await available(id);
    if (id === f.accounts.viewer && !held) { held = true; entered.release(); await gate.promise; }
    return result;
  };
  const input = method === 'save' ? { expectedRevision: 0, ...structuredClone(profile) } : structuredClone(browse);
  const running = f.service[method]('viewer', f.accounts.viewer, input); await entered.promise;
  input.areaId = 'fixture-other'; if (method === 'save') input.displayName = 'Changed after submission';
  gate.release(); const result = await running;
  if (method === 'save') { assert.equal(result.data.profile.areaId, 'fixture-salem'); assert.equal(result.data.profile.displayName, 'Rowan'); }
  else assert.equal(result.data.players.length, 1);
});

for (const method of ['get', 'save']) for (const action of ['retire', 'recreate']) test(`held own ${method} rejects viewer ${action} without reviving the old Nearby row`, async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.viewer, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const read = f.store.read.bind(f.store), update = f.store.update.bind(f.store); let held = false;
  const pause = async (path, result) => {
    if (path === nearbyProfilePath(f.accounts.viewer) && !held) { held = true; entered.release(); await gate.promise; }
    return result;
  };
  if (method === 'get') f.store.read = async path => pause(path, await read(path));
  else f.store.update = async (path, change) => pause(path, await update(path, change));
  const running = method === 'get' ? f.service.get('viewer', f.accounts.viewer)
    : f.service.save('viewer', f.accounts.viewer, { expectedRevision: 1, ...profile, introduction: 'Changed' });
  const denied = assert.rejects(running, { code: 'ACCOUNT_TARGET_CHANGED' });
  await entered.promise; await f.history.deleteAccount('viewer');
  if (action === 'recreate') assert.notEqual(await f.createAccount('viewer'), f.accounts.viewer);
  gate.release(); await denied;
  assert.deepEqual(f.store.values.get(nearbyProfilePath(f.accounts.viewer)), { state: 'closed' });
});

for (const who of ['viewer', 'player']) test('a pending match is suppressed when ' + who + ' withdraws before browse completes', async t => {
  const f = await fixture(), cards = {};
  const matching = { bracket: 0, pace: 0, consistency: 'unknown' };
  for (const name of ['viewer', 'player']) {
    const saved = await f.profiles.save(f.accounts[name], { ...profile, matching, expectedRevision: 0, acceptChallenges: false });
    cards[name] = { kind: 'player', listingId: saved.listingId, publicationRevision: 1, areaId: saved.areaId };
  }
  const choose = async (name, interested) => {
    const { choiceVersion } = (await f.service.browse(name, f.accounts[name], browse)).data.players[0].choice;
    return f.service.interest(name, f.accounts[name], { target: cards[name === 'viewer' ? 'player' : 'viewer'],
      revision: 1, choiceVersion, interested });
  };
  await choose('viewer', true); await choose('player', true);
  assert.equal((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players[0].choice.state, 'matched');
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const available = f.history.isAccountAvailable.bind(f.history); let viewerReads = 0;
  f.history.isAccountAvailable = async id => {
    const result = await available(id);
    if (id === f.accounts.viewer && ++viewerReads === 2) { entered.release(); await gate.promise; }
    return result;
  };
  const finding = f.service.browse('viewer', f.accounts.viewer, browse); await entered.promise;
  await choose(who, false); gate.release();
  assert.deepEqual((await finding).data.players, []);
  assert.notEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players[0].choice.state, 'matched');
});

async function choiceFixture() {
  const f = await fixture(), cards = {};
  const matching = { bracket: 0, pace: 0, consistency: 'unknown' };
  const service = createNearbyDiscovery({ appEnv: 'test', accountHistory: f.history, manifest: {
    ...f.manifest, accounts: [...f.manifest.accounts, { providerSubject: 'unlisted', accountId: f.accounts.unlisted }]
  } });
  const state = { ...profile, matching, acceptChallenges: false };
  for (const name of Object.keys(f.accounts)) {
    const saved = await f.profiles.save(f.accounts[name], { ...state, expectedRevision: 0 });
    cards[name] = { kind: 'player', listingId: saved.listingId, publicationRevision: 1, areaId: saved.areaId };
  }
  const choices = async () => (await service.browse('viewer', f.accounts.viewer, browse)).data.players;
  const versions = [await choices()];
  const choose = (name, index, interested = true) => service.interest('viewer', f.accounts.viewer,
    { target: cards[name], revision: 1, choiceVersion: versions[index].find(row => row.listingId === cards[name].listingId).choice.choiceVersion, interested });
  const refresh = async () => versions.push(await choices());
  const stored = () => f.profiles.read(f.accounts.viewer, true);
  return { ...f, cards, state, service, choose, stored, refresh };
}

for (const change of ['edit', 'withdraw']) test('a full private interest list reclaims ' + change + ' slots in the original area read', async () => {
  const f = await choiceFixture(), path = nearbyProfilePath(f.accounts.viewer);
  await f.choose('unlisted', 0); await f.refresh();
  const raw = f.store.values.get(path);
  for (let i = 1; i < 50; i++) raw.interests.push({ listingId: 'nl_retired_' + i, revision: 1, blockVersion: 0 });
  assert.equal((await f.stored()).interests.length, 50);
  await f.profiles.save(f.accounts.unlisted, { ...f.state, expectedRevision: 1, introduction: 'Changed', discoverable: change !== 'withdraw' });
  const query = f.store.queryNearbyArea.bind(f.store), read = f.store.read.bind(f.store);
  let queries = 0, peerReads = 0;
  f.store.queryNearbyArea = (...args) => { queries++; return query(...args); };
  f.store.read = path => { if (path === nearbyProfilePath(f.accounts.unlisted)) peerReads++; return read(path); };
  assert.deepEqual((await f.choose('player', 1)).data, { saved: true });
  assert.equal(queries, 1);
  assert.equal(peerReads, 0);
  const saved = await f.stored();
  assert.equal(saved.choiceVersion, 2);
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.interests.map(item => item.listingId), [f.cards.player.listingId]);
  assert.deepEqual((await f.profiles.export(f.accounts.viewer)).interests, [{ listingId: f.cards.player.listingId, revision: 1 }]);
  assert.equal(JSON.stringify((await f.service.browse('player', f.accounts.player, browse)).data).includes('interests'), false);
});

test('a full indexed area retains a live off-page interest and retries do not prune newer state', async () => {
  const f = await choiceFixture();
  await f.choose('unlisted', 0); await f.refresh();
  const query = f.store.queryNearbyArea.bind(f.store), read = f.store.read.bind(f.store);
  let peerReads = 0;
  f.store.read = path => { if (path === nearbyProfilePath(f.accounts.unlisted)) peerReads++; return read(path); };
  f.store.queryNearbyArea = async (...args) => {
    const rows = (await query(...args)).filter(row => row.key !== f.accounts.unlisted);
    while (rows.length < 50) rows.push({ key: 'acct_outside_' + rows.length, value: { ...rows[0].value, listingId: 'nl_outside_' + rows.length } });
    return rows;
  };
  await f.choose('player', 1);
  assert.equal(peerReads, 1);
  const saved = await f.stored();
  assert.equal(saved.interests.length, 2);
  await f.profiles.save(f.accounts.unlisted, { ...f.state, expectedRevision: 1, discoverable: false });
  await f.choose('player', 1);
  assert.deepEqual(await f.stored(), saved);
});

test('a stale cleanup cannot overwrite a concurrent choice', async t => {
  const f = await choiceFixture(), entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const query = f.store.queryNearbyArea.bind(f.store);
  let held = false;
  f.store.queryNearbyArea = async (...args) => {
    const rows = await query(...args);
    if (!held) { held = true; entered.release(); await gate.promise; }
    return rows;
  };
  const first = f.choose('player', 0);
  await entered.promise;
  await f.choose('unlisted', 0);
  gate.release();
  await assert.rejects(first, { code: 'NEARBY_CONFLICT' });
  assert.deepEqual((await f.stored()).interests.map(item => item.listingId), [f.cards.unlisted.listingId]);
});


test('nearby choice authorization survives an unrelated unblock but not a delayed pre-block submission', async () => {
  const f = await choiceFixture(), { viewer, player, unlisted } = f.accounts;
  const browseCard = async name => (await f.service.browse(name, f.accounts[name], browse)).data.players
    .find(row => row.listingId === f.cards[name === 'viewer' ? 'player' : 'viewer'].listingId);
  const choose = (name, card) => f.service.interest(name, f.accounts[name], {
    target: f.cards[name === 'viewer' ? 'player' : 'viewer'], revision: 1, choiceVersion: card.choice.choiceVersion, interested: true });
  const before = await browseCard('viewer');
  await f.blocks.block(viewer, player, 'Other pilot');
  assert.equal(await browseCard('player'), undefined);
  await assert.rejects(choose('viewer', before), { code: 'NEARBY_REQUEST_CONFLICT' });
  await f.blocks.unblock(viewer, (await f.blocks.list(viewer))[0].id);
  await assert.rejects(choose('viewer', before), { code: 'NEARBY_CONFLICT' });
  await choose('viewer', await browseCard('viewer'));
  await choose('player', await browseCard('player'));
  const match = await browseCard('viewer');
  assert.equal(match.choice.state, 'matched');
  await f.blocks.block(viewer, unlisted, 'Unrelated');
  await f.blocks.unblock(viewer, (await f.blocks.list(viewer))[0].id);
  assert.deepEqual(await browseCard('viewer'), match);
  assert.equal((await browseCard('player')).choice.state, 'matched');
  assert.doesNotMatch(JSON.stringify(match), /peerVersion|blockVersion|acct_/);
});

test('legacy unblock counters migrate atomically, bounded marker rollover never revives consent, and erasure is terminal', async () => {
  const f = await fixture(), { viewer, player } = f.accounts, path = 'account-history/meetup-invitation-blocks/' + viewer + '.json';
  f.store.values.set(path, { state: 'active', blockVersion: 7 });
  assert.equal(await f.blocks.matchingVersion(viewer, player), 7);
  async function cycle(peer) {
    await f.blocks.block(viewer, peer, 'Private label');
    const [{ id }] = await f.blocks.list(viewer);
    assert.equal(await f.blocks.matchingVersion(viewer, peer), null);
    await f.blocks.unblock(viewer, id);
    await f.blocks.unblock(viewer, id);
    assert.doesNotMatch(JSON.stringify(f.store.values.get(path)), /Private label|block_|acct_/);
  }
  await cycle(player);
  assert.equal(await f.blocks.matchingVersion(viewer, player), 8);
  for (let i = 1; i < 64; i++) await cycle('acct_extra_' + i);
  assert.equal(await f.blocks.matchingVersion(viewer, player), 8);
  assert.equal(Object.keys(f.store.values.get(path).matchingVersions).length, 65);
  await cycle('acct_rollover');
  assert.deepEqual(f.store.values.get(path), { state: 'active', blockVersion: 72 });
  assert.equal(await f.blocks.matchingVersion(viewer, player), 72);
  await cycle('acct_later');
  assert.equal(await f.blocks.matchingVersion(viewer, player), 72);
  assert.deepEqual(await f.blocks.publicVersion(viewer), { blockVersion: 73 });
  // Simulate a legacy-only representation retaining the latest global version.
  // Falling back must never recover pre-block interest.
  f.store.values.set(path, { state: 'active', blockVersion: 73 });
  assert.equal(await f.blocks.matchingVersion(viewer, player), 73);
  await cycle(player);
  await f.blocks.erase(viewer);
  assert.deepEqual(f.store.values.get(path), { state: 'closed' });
  await assert.rejects(f.blocks.block(viewer, player, 'Private label'), { code: 'ACCOUNT_TARGET_CHANGED' });
  assert.equal(await f.blocks.matchingVersion(viewer, player), null);
});


test('partial or rolled-back matching markers cannot authorize contact', async () => {
  const { accounts: { viewer, player }, store, blocks } = await fixture();
  const path = 'account-history/meetup-invitation-blocks/' + viewer + '.json';
  for (const matchingVersions of [{ base: 0 }, { base: 0, ['a'.repeat(64)]: 2 },
    { base: 0, ['b'.repeat(64)]: 4 }, { base: 0, label: 3 }, { base: 3, ['c'.repeat(64)]: 3 }]) {
    store.values.set(path, { state: 'active', blockVersion: 3, matchingVersions });
    await assert.rejects(blocks.matchingVersion(viewer, player), { code: 'GROUP_CONTENT_STORAGE' });
    await assert.rejects(blocks.blocks(viewer, player), { code: 'GROUP_CONTENT_STORAGE' });
  }
});
