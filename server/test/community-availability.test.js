import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createNearbyRequestService } from '../src/community-nearby-request-service.js';
import { nearbyRoute } from '../src/community-nearby-http.js';
import { createCommunitySocial, socialAccountData } from '../src/community-social-http.js';

const conflict = { status: 409 };
async function setup() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {}, accounts = [];
  for (const providerSubject of ['alice', 'bob']) {
    const accountId = await accountHistory.ensureAccount(providerSubject);
    ids[providerSubject] = accountId;
    accounts.push({ providerSubject, accountId });
  }
  const areaId = 'fixture-salem', preferences = { availability: [], deckExpectations: [] };
  const manifest = { accounts, areas: [areaId] };
  let clock = 1000;
  const now = () => clock;
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest, now });
  const registry = new PodGroupRegistry({ store }), competitions = new Competitions({ store, podContentEraser: registry });
  const requests = createNearbyRequestService({ appEnv: 'test', accountHistory, manifest: { ...manifest, pods: [], plans: [] },
    podPrivacyReady: true, registry, competitions, now });
  const { availability } = createCommunitySocial(discovery, now);
  discovery.availability = requests.players.availability = availability;
  for (const name of ['alice', 'bob']) await discovery.save(name, ids[name], { expectedRevision: 0, areaId, discoverable: true,
    acceptChallenges: true, matching: { bracket: 0, pace: 0, consistency: 'unknown' }, displayName: name, introduction: '', ...preferences });
  async function browse(name, header = '1', matching = true) {
    const url = new URL('http://local/api/community/nearby/browse');
    const req = { url: url.pathname, method: 'POST', headers: { 'content-type': 'application/json', 'x-account-target': ids[name],
      ...(matching ? { 'x-nearby-matching': '1' } : {}), ...(header ? { 'x-community-availability': header } : {}) } };
    const result = await nearbyRoute({ req, url, service: discovery, admit: () => true,
      readBody: async () => ({ areaId, preferences }), verifySubject: async () => name });
    assert.equal(result.status, 200);
    return result.data.data.players;
  }
  async function select(name) {
    const [{ listingId, publicationRevision, choice: { revision, choiceVersion } }] = await browse(name);
    const target = { kind: 'player', areaId, listingId, publicationRevision };
    const interest = (interested = true) => discovery.interest(name, ids[name], { target, revision, choiceVersion, interested });
    const invitation = { target, requestId: 'invite_001', sender: { kind: 'self' }, mode: 'arrange', privateLabel: 'Player', text: 'Friday?' };
    return { interest, invitation };
  }
  const set = async (mode, revision, durationMinutes = 60, name = 'bob') =>
    (await availability['set-availability'](name, ids[name], { mode, revision, durationMinutes })).data;
  const current = async () => (await availability.availability('bob', ids.bob, {})).data;
  return { store, ids, now, advance: time => { clock += time; }, discovery, availability, browse, select, set, current, requests };
}

test('coarse opt-in modes expire by server clock without extending on retries or changing the public profile', async () => {
  const f = await setup();
  assert.deepEqual(await f.current(), { mode: 'normal', revision: 0, expiresAt: null, now: 1000 });
  const [original] = await f.browse('alice');
  const saved = await f.set('ready', 0, 120);
  assert.deepEqual(saved, { mode: 'ready', revision: 1, expiresAt: 7201000, now: 1000 });
  assert.deepEqual(await f.browse('alice'), [{ ...original, availabilityMode: 'ready' }]);
  assert.deepEqual(await f.browse('alice', null), [original]);
  f.advance(7200000);
  assert.deepEqual(await f.set('ready', 0, 120), { mode: 'normal', revision: 1, expiresAt: null, now: 7201000 });
  assert.deepEqual(await f.browse('alice'), [original]);
  await assert.rejects(f.set('planning', 0), conflict);
  await assert.rejects(f.set('ready', 1, 121), { status: 400 });
  await assert.rejects(f.set('normal', 1), { status: 400 });
  await f.set('connections', 1);
  assert.deepEqual((await socialAccountData(f.store).export(f.ids.bob)).personalAvailability,
    { mode: 'connections', durationMinutes: 60, expiresAt: 10801000, revision: 2 });
  assert.equal((await socialAccountData(f.store).export(f.ids.alice)).personalAvailability, undefined);
  assert.equal((await f.set('normal', 2, 0)).expiresAt, null);
  await f.availability.erase(f.ids.bob);
  assert.equal(await f.availability.pending(f.ids.bob), false);
  await assert.rejects(f.set('ready', 3), conflict);
});

test('Unavailable suppresses discovery and stale interests, preserving existing mutual matches and safety controls', async () => {
  const f = await setup();
  const a = await f.select('alice'), b = await f.select('bob');
  await f.set('unavailable', 0);
  assert.deepEqual(await f.browse('alice'), []);
  assert.deepEqual(await f.browse('alice', null, false), []);
  assert.deepEqual(await f.browse('bob'), []);
  await assert.rejects(a.interest(), conflict);
  await assert.rejects(b.interest(), conflict);
  await f.set('normal', 1, 0);
  await a.interest();
  await b.interest();
  const [matched] = await f.browse('alice');
  assert.equal(matched.choice.state, 'matched');
  await f.set('unavailable', 2);
  assert.deepEqual(await f.browse('alice'), [{ ...matched, availabilityMode: 'unavailable' }]);
  assert.deepEqual(await f.browse('alice', null), [matched]);
  const remove = await f.select('alice');
  await remove.interest(false);
  assert.deepEqual(await f.browse('alice'), []);
  await f.requests.block('alice', f.ids.alice, { target: a.invitation.target });
  assert.equal(await f.discovery.blocks.blocks(f.ids.alice, f.ids.bob), true);
});

test('separate invitation resolver rechecks paused participants without withdrawing previously sent requests', async () => {
  const f = await setup();
  const { invitation } = await f.select('alice');
  const preview = () => f.requests.preview('alice', f.ids.alice, invitation);
  const send = () => f.requests.send('alice', f.ids.alice, invitation);
  assert.equal((await preview()).data.preview.alreadySent, false);
  await f.set('unavailable', 0);
  await assert.rejects(preview(), conflict);
  await assert.rejects(send(), conflict);
  f.advance(3600000);
  const sent = await send();
  await f.set('unavailable', 0, 60, 'alice');
  assert.deepEqual((await send()).data, sent.data);
  await assert.rejects(f.requests.send('alice', f.ids.alice, { ...invitation, requestId: 'invite_002' }), conflict);
});

test('pause during final browse authorization retires a previously loaded player', async () => {
  const f = await setup();
  const authority = f.discovery.authority, run = authority.run.bind(authority);
  authority.run = async (...args) => {
    const result = await run(...args);
    authority.run = run;
    await f.set('unavailable', 0);
    return result;
  };
  assert.deepEqual(await f.browse('alice'), []);
});

test('a pause after selection but before the interest or invite commit still wins', async () => {
  for (const event of ['interest', 'send']) {
    const f = await setup();
    const { invitation, interest } = await f.select('alice');
    if (event === 'interest') {
      const profiles = f.discovery.profiles, choose = profiles.choose.bind(profiles);
      profiles.choose = async (...args) => {
        await f.set('unavailable', 0);
        return choose(...args);
      };
      await assert.rejects(interest(), conflict);
      assert.deepEqual((await profiles.read(f.ids.alice, true)).interests, []);
    } else {
      const registry = f.requests.registry, save = registry.saveNearbyRequest.bind(registry);
      registry.saveNearbyRequest = async (...args) => {
        await f.set('unavailable', 0);
        return save(...args);
      };
      await assert.rejects(f.requests.send('alice', f.ids.alice, invitation), conflict);
      assert.ok(!JSON.stringify([...f.store.values]).includes(invitation.text));
    }
  }
});

test('paused viewers may withdraw outgoing interest without exposing unavailable peers or incoming interests', async () => {
  const f = await setup();
  await (await f.select('alice')).interest();
  await f.set('unavailable', 0, 60, 'alice');
  const [own] = await f.browse('alice');
  assert.equal(own.choice.state, 'interested');
  assert.deepEqual(await f.browse('bob'), []);
  await f.set('unavailable', 0);
  assert.deepEqual(await f.browse('alice'), []);
  assert.deepEqual(await f.browse('bob'), []);
  await f.set('normal', 1, 0);
  const current = await f.select('alice');
  await assert.rejects(current.interest(), conflict);
  await current.interest(false);
  assert.deepEqual(await f.browse('alice'), []);
  await f.set('normal', 1, 0, 'alice');
  const [visible] = await f.browse('alice');
  assert.equal(visible.choice.state, 'available');
});
