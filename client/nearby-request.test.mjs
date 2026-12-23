import assert from 'node:assert/strict';
import test from 'node:test';
import { createNearbyRequest } from './nearby-request.mjs';
import { createNearbyPodReportRequest } from './public-introduction-report-request.mjs';

const lease = () => ({ status: 'authorized', uid: 'fixture', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 });
const target = { kind: 'player', areaId: 'fixture-salem', listingId: 'nl_peer', publicationRevision: 1 };
const input = () => ({ requestId: 'frozen_request_1', sender: { kind: 'self' }, target, mode: 'arrange', privateLabel: 'Alex', text: 'Play a game?' });
const row = { id: 'nearby_request_' + 'a'.repeat(64), revision: 1, role: 'sender', status: 'pending', mode: 'arrange', senderLabel: 'Alex', recipientLabel: 'Nico',
  initial: { id: 'initial_' + 'a'.repeat(64), text: 'Play a game?', createdAt: 1000, isMine: true }, replies: [], plan: null,
  canAccept: false, canDecline: false, canReply: false, canBlock: true, replyLimitReached: false };
function fixture(create = createNearbyRequest) {
  let current = lease(), respond = () => new Response(JSON.stringify({ enabled: true, syntheticOnly: true })); const calls = [];
  const requests = create({ getAccountAccess: () => current, isAccountAccessCurrent: value => value === current,
    getAccountToken: async () => 'fixture-token', fetchImpl: async (path, init) => { calls.push({ path, init }); return respond(path, init); } });
  return { requests, calls, retire() { current = lease(); }, respond(fn) { respond = fn; } };
}
test('Nearby Pod report Context sends only the exact Pod report ID', async () => {
  const f = fixture(createNearbyPodReportRequest), handle = f.requests.open();
  await handle.opened;
  const data = { card: { displayName: 'Fixture Pod', introduction: 'A public listing.' }, publicationRevision: 2 };
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  const digest = 'a'.repeat(64), reportId = 'nearby_pod_report_' + digest;
  assert.deepEqual(await handle.context(reportId), data);
  assert.equal(f.calls[1].path, '/api/community/nearby/pod-reports/context');
  assert.deepEqual(JSON.parse(f.calls[1].init.body), { reportId });
  assert.throws(() => handle.context('nearby_player_report_' + digest), { code: 'NEARBY_POD_REPORT_INPUT' });
  assert.equal(f.calls.length, 2);
});
test('Nearby pins the actual lease, sends captured target header, and retirement aborts its handle', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  assert.equal(f.calls[0].init.headers['x-account-target'], 'acct_viewer');
  assert.equal(f.calls[0].init.cache, 'no-store'); assert.equal(f.calls[0].init.credentials, 'omit');
  f.retire(); await assert.rejects(handle.profile(), { code: 'NEARBY_STALE' });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].init.signal.aborted, true);
});
test('uncertain Send freezes its exact ID/body and retries without regenerating or retargeting', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened; let lose = true;
  f.respond(() => { if (lose) { lose = false; throw new Error('lost ACK'); } return new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { request: row } })); });
  const body = input(); await assert.rejects(handle.send(body), { code: 'NEARBY_UNKNOWN' }); body.text = 'Changed';
  assert.equal(handle.hasUncertain(), true); assert.equal((await handle.retry()).request.status, 'pending');
  assert.equal(f.calls[1].init.body, f.calls[2].init.body); assert.equal(JSON.parse(f.calls[2].init.body).text, 'Play a game?');
});
test('public rows reject private fields, missing revision and over-limit responses', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  for (const players of [[{ listingId: 'nl_peer', displayName: 'Nico', introduction: '', reasons: [] }],
    [{ listingId: 'nl_peer', publicationRevision: 1, displayName: 'Nico', introduction: '', reasons: [], accountId: 'acct_PRIVATE' }], Array(13).fill({})]) {
    f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { players } })));
    await assert.rejects(handle.browse('player', 'fixture-salem', { deckExpectations: [], availability: [] }), { code: 'NEARBY_UNAVAILABLE' });
  }
});

test('Nearby negotiates a bounded expanded prefix without changing the legacy browse body', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  const request = { areaId: 'fixture-salem', preferences: { deckExpectations: [], availability: [] } };
  const rows = Array.from({ length: 14 }, (_, index) => ({
    listingId: 'nl_fixture_' + index, publicationRevision: 1, displayName: 'Fixture ' + index, introduction: '', reasons: [],
  }));
  const respond = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  respond({ players: rows.slice(0, 12) });
  assert.deepEqual(await handle.browse('player', request.areaId, request.preferences), { players: rows.slice(0, 12) });
  assert.equal(f.calls.at(-1).init.headers['x-nearby-browse-limit'], '12');
  assert.equal(f.calls.at(-1).init.headers['x-nearby-matching'], '1');
  respond({ pods: rows, hasMore: false });
  assert.deepEqual(await handle.browse('pod', request.areaId, request.preferences, 24), { pods: rows, hasMore: false });
  assert.equal(f.calls.at(-1).init.headers['x-nearby-browse-limit'], '24');
  assert.equal(f.calls.at(-1).init.headers['x-nearby-matching'], undefined);
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), request);
  respond({ pods: rows, hasMore: true });
  await assert.rejects(handle.browse('pod', request.areaId, request.preferences, 24), { code: 'NEARBY_UNAVAILABLE' });
});

test('a full block list is distinct from a stale Nearby listing or a lost response', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  const full = () => Response.json({ error: { code: 'GROUP_CONTENT_LIMIT', message: 'Hidden detail' } }, { status: 409 });
  f.respond(full);
  for (const block of [() => handle.blockPlayer(target), () => handle.block(row.id)]) {
    await assert.rejects(block(), { code: 'NEARBY_BLOCK_FULL', message: /block list is full.*Blocked players and game hosts/i });
    assert.equal(handle.hasUncertain(), false);
  }
  f.respond(() => { throw Error('lost response'); });
  await assert.rejects(handle.block(row.id), { code: 'NEARBY_UNKNOWN' });
  f.respond(full);
  await assert.rejects(handle.retry(), { code: 'NEARBY_UNKNOWN' });
  assert.equal(handle.hasUncertain(), true);
});

test('personal block from a player card retries the original exact public target', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  const player = { ...target };
  f.respond(() => { throw new Error('lost block ACK'); });
  await assert.rejects(async () => handle.blockPlayer(player), { code: 'NEARBY_UNKNOWN' });
  player.publicationRevision++;
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { blocked: true, id: target.listingId } })));
  assert.deepEqual(await handle.retry(), { blocked: true, id: target.listingId });
  assert.equal(f.calls[1].path, '/api/community/nearby/requests/block');
  assert.equal(f.calls[1].init.body, f.calls[2].init.body);
  assert.deepEqual(JSON.parse(f.calls[2].init.body), { target });
});
test('wrong account envelope and late response after account change cannot expose a request', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_other', data: { request: row } })));
  await assert.rejects(handle.openRequest(row.id));
  f.respond(() => { f.retire(); return new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { request: row } })); });
  await assert.rejects(handle.openRequest(row.id), { code: 'NEARBY_STALE' });
});
test('fresh and already-sent mounted preview shapes accept safe planned context and frozen input', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  const body = { ...input(), mode: 'planned', plan: { podId: 'pod_host', planId: 'plan_' + 'b'.repeat(64), planRevision: 1 } };
  const plan = { planId: body.plan.planId, planRevision: 1, title: 'Saturday Commander', startsAt: 1000, timeZone: 'America/Los_Angeles', status: 'scheduled' };
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { preview: { id: row.id, mode: 'planned', privateLabel: 'Alex', representationLabel: null,
    recipientLabel: 'Nico', text: 'Play a game?', plan, alreadySent: false } } })));
  const pending = handle.preview(body); body.text = 'Changed after dispatch';
  assert.equal((await pending).preview.plan.title, 'Saturday Commander');
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { preview: { mode: 'arrange', alreadySent: true }, request: row } })));
  assert.equal((await handle.preview(input())).request.id, row.id);
});
test('a refused permission reduction preserves the exact earlier uncertain attempt', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  f.respond(() => { throw new Error('lost send ACK'); });
  await assert.rejects(handle.send(input()), { code: 'NEARBY_UNKNOWN' });
  f.respond(() => new Response(JSON.stringify({ error: { code: 'NEARBY_REQUEST_CONFLICT', message: 'Changed' } }), { status: 409 }));
  await assert.rejects(handle.decline({ id: row.id, expectedRevision: 1, operationId: 'decline_request_1' }), { code: 'NEARBY_CONFLICT' });
  assert.equal(handle.hasUncertain(), true);
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { request: row } })));
  await handle.retry();
  assert.equal(f.calls.at(-1).path, '/api/community/nearby/requests/send');
  assert.equal(f.calls.at(-1).init.body, f.calls[1].init.body);
});

const desired = () => ({ expectedRevision: 0, discoverable: true, acceptChallenges: false, areaId: 'fixture-salem', displayName: 'Mira', introduction: 'Precons welcome', deckExpectations: ['precon'], availability: ['sat-afternoon'] });
const owned = body => { const { expectedRevision, ...fields } = body; return { revision: expectedRevision + 1, listingId: 'nl_own', ...fields }; };
test('Nearby visit validates one profile, controls and area contract and refreshes the editor independently', async () => {
  const f = fixture(), profile = owned(desired());
  const controls = { requests: true, pods: true, playerReports: false, podReports: true, podFollows: false };
  const discovery = { enabled: true, syntheticOnly: true };
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { profile, discovery, controls } }));
  const handle = f.requests.open({ visit: true, matchingEnabled: true });
  assert.deepEqual(await handle.opened, { ...discovery, initial: { profile, controls } });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, '/api/community/nearby/profile');
  assert.equal(f.calls[0].init.headers['x-nearby-visit'], '1');
  assert.equal(f.calls[0].init.headers['x-nearby-matching'], '1');
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { profile } }));
  assert.deepEqual(await handle.profile(), { profile });
  assert.equal(f.calls[1].init.headers['x-nearby-visit'], undefined);
  const configured = { ...discovery, areas: [{ id: 'fixture-salem', label: 'Salem (Fixture North)', zip: '00001' }] };
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { profile, discovery: configured, controls } },
    { headers: { 'x-nearby-native-location': '1' } }));
  assert.deepEqual(await f.requests.open({ visit: true }).opened, { ...configured, nativeLocation: true, initial: { profile, controls } });
  for (const item of [{ controls: { ...controls, pods: false } }, { controls: { ...controls, requests: 1 } },
    { discovery: { ...discovery, syntheticOnly: false } }, { discovery: { ...configured, syntheticOnly: 'yes' } },
    { controls: { ...controls, extra: true } }, { discovery: { ...discovery, nativeLocation: true } }, { discovery: null }]) {
    f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { profile, discovery, controls, ...item } }));
    await assert.rejects(f.requests.open({ visit: true }).opened, { code: 'NEARBY_UNAVAILABLE' });
  }
});

test('Nearby visit accepts the older profile shape and rejects a late reply for a retired account', async () => {
  const f = fixture(), profile = owned(desired()), discovery = { enabled: true, syntheticOnly: true };
  f.respond(path => Response.json(path.endsWith('/profile') ? { targetAccountId: 'acct_viewer', data: { profile } } : discovery));
  assert.deepEqual(await f.requests.open({ visit: true }).opened, { ...discovery, initial: { profile } });
  assert.equal(f.calls.length, 2);
  const sent = Promise.withResolvers(), response = Promise.withResolvers();
  f.respond(() => { sent.resolve(); return response.promise; });
  const handle = f.requests.open({ visit: true });
  await sent.promise; f.retire(); response.resolve(Response.json({ targetAccountId: 'acct_viewer', data: { profile } }));
  await assert.rejects(handle.opened, { code: 'NEARBY_STALE' });
  assert.equal(f.calls.length, 3);
});

test('publication PUT uses exact captured fields and lost response retries the same revision/body', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  const body = desired(), result = owned(body); let lose = true;
  f.respond(() => { if (lose) { lose = false; throw new Error('lost'); } return new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { profile: result } })); });
  await assert.rejects(handle.saveProfile(body), { code: 'NEARBY_UNKNOWN' }); body.displayName = 'Changed';
  assert.equal((await handle.retry()).profile.displayName, 'Mira');
  assert.equal(f.calls[1].init.method, 'PUT'); assert.equal(f.calls[1].init.body, f.calls[2].init.body);
  await assert.rejects(handle.saveProfile({ ...desired(), latitude: 10.5 }), { code: 'NEARBY_INPUT' });
});
test('Pod own and PUT keep actual Pod ID and exact account envelope; conflict stays definitive', async () => {
  const f = fixture(), handle = f.requests.open(); await handle.opened;
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { profile: owned(desired()) } })));
  await handle.ownPod('pod_own'); assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { podId: 'pod_own' });
  await handle.savePodProfile('pod_own', desired());
  assert.equal(f.calls.at(-1).path, '/api/community/nearby/pods/profile'); assert.equal(f.calls.at(-1).init.method, 'PUT');
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { podId: 'pod_own', ...desired() });
  f.respond(() => new Response(JSON.stringify({ error: { code: 'NEARBY_CONFLICT', message: 'Changed' } }), { status: 409 }));
  await assert.rejects(handle.saveProfile(desired()), { code: 'NEARBY_CONFLICT' }); assert.equal(handle.hasUncertain(), false);
});

test('a reply requires refresh only for its exact documented revision conflict', async () => {
  const f = fixture(), handle = f.requests.open();
  await handle.opened;
  const reply = { id: row.id, expectedRevision: 2, operationId: 'reply_fixture_1', text: 'Keep this draft.' };
  const conflict = () => Response.json({ error: { code: 'NEARBY_REQUEST_CONFLICT', message: 'Changed' } }, { status: 409 });
  f.respond(conflict);
  await assert.rejects(handle.reply(reply), { code: 'NEARBY_REPLY_CONFLICT' });
  assert.equal(handle.hasUncertain(), false);

  f.respond(() => { throw new Error('lost reply ACK'); });
  await assert.rejects(handle.reply(reply), { code: 'NEARBY_UNKNOWN' });
  const frozen = f.calls.at(-1).init.body;
  for (const [status, code, message] of [
    [429, 'NEARBY_REQUEST_RATE_LIMIT', 'Try later'],
    [409, 'NEARBY_REQUEST_LIMIT', 'Full'],
    [409, 'NEARBY_REQUEST_CONFLICT', null],
    [503, 'NEARBY_REQUEST_CONFLICT', 'Changed'],
  ]) {
    f.respond(() => Response.json({ error: { code, message } }, { status }));
    await assert.rejects(handle.retry(), { code: 'NEARBY_UNKNOWN' });
    assert.equal(handle.hasUncertain(), true);
    assert.equal(f.calls.at(-1).init.body, frozen);
  }
  f.respond(conflict);
  await assert.rejects(handle.retry(), { code: 'NEARBY_REPLY_CONFLICT' });
  assert.equal(handle.hasUncertain(), false);
  assert.equal(f.calls.at(-1).init.body, frozen);
  assert.equal(f.calls.at(-1).path, '/api/community/nearby/requests/reply');
  assert.throws(() => handle.retry(), { code: 'NEARBY_INPUT' });

  f.respond(() => { throw new Error('lost request ACK'); });
  await assert.rejects(handle.send(input()), { code: 'NEARBY_UNKNOWN' });
  f.respond(conflict);
  await assert.rejects(handle.retry(), { code: 'NEARBY_UNKNOWN' });
  assert.equal(handle.hasUncertain(), true);
});

test('a Pod follow sends only the selected public target and retries the same private choice', async () => {
  const f = fixture(), h = f.requests.open();
  await h.opened; await h.podFollowCapability();
  assert.equal(f.calls.at(-1).path, '/api/community/follows/pod-capability');
  const target = { kind: 'pod', areaId: 'fixture-salem', listingId: 'nl_Pod', publicationRevision: 1 };
  const state = { introductionId: 'pod_intro_' + 'a'.repeat(64), revision: 0, following: false };
  const answer = () => Response.json({ targetAccountId: 'acct_viewer', data: { state } });
  f.respond(answer);
  assert.deepEqual(await h.podFollow(target), { state });
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { target });
  const change = { requestId: 'follow_this_pod', expectedRevision: 0 };
  f.respond(async () => { throw Error('lost'); });
  await assert.rejects(h.podFollow(target, change), { code: 'NEARBY_UNKNOWN' });
  const first = f.calls.at(-1).init.body; target.listingId = 'nl_unrelated';
  state.following = true; state.revision = 1; f.respond(answer);
  assert.deepEqual(await h.retry(), { state });
  assert.equal(f.calls.at(-1).init.body, first);
  assert.equal(f.calls.at(-1).path, '/api/community/follows/pod-follow');
  assert.equal(JSON.parse(first).target.listingId, 'nl_Pod');
});

test('Nearby Pod post reads accept only public text and time, and creation pins audience and request', async () => {
  const f = fixture(), handle = f.requests.open();
  await handle.opened;
  const target = { kind: 'pod', areaId: 'fixture-salem', listingId: 'nl_fixture', publicationRevision: 4 };
  const data = { posts: [{ text: 'Friendly games', createdAt: 1000 }] };
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  assert.deepEqual(await handle.publicPodPosts(target), data);
  assert.equal(f.calls.at(-1).path, '/api/community/nearby/pods/posts');
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), target);
  assert.equal(f.calls.at(-1).init.headers['x-nearby-post-reports'], undefined);
  data.posts[0].postRef = 'b'.repeat(64);
  assert.deepEqual(await handle.publicPodPosts(target, undefined, true), data);
  assert.equal(f.calls.at(-1).init.headers['x-nearby-post-reports'], '1');
  await assert.rejects(handle.publicPodPosts(target), { code: 'NEARBY_UNAVAILABLE' });
  data.posts.push(data.posts[0]);
  await assert.rejects(handle.publicPodPosts(target, undefined, true), { code: 'NEARBY_UNAVAILABLE' });
  data.posts.pop();
  data.posts[0].postRef = 'internal-id';
  await assert.rejects(handle.publicPodPosts(target, undefined, true), { code: 'NEARBY_UNAVAILABLE' });
  delete data.posts[0].postRef;
  data.posts[0].memberId = 'member_alice';
  await assert.rejects(handle.publicPodPosts(target), { code: 'NEARBY_UNAVAILABLE' });
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { published: true } }));
  const input = { podId: 'pod_friday', publicationRevision: 4, publicFromVersion: 8, createRequestId: crypto.randomUUID(), text: 'Friendly games' };
  assert.throws(() => handle.createPublicPodPost({ ...input, author: 'wrong' }), { code: 'NEARBY_INPUT' });
  assert.deepEqual(await handle.createPublicPodPost(input), { published: true });
  assert.equal(f.calls.at(-1).path, '/api/community/nearby/pods/post');
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), input);
});

test('optional matching details require the exact public fields and are negotiated only for player profiles and browsing', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  const legacy = { bracket: 3, pace: 8, consistency: 'medium' };
  const matching = { ...legacy, earliest: 3, combo: 'incidental', disruption: ['stax', 'control'] };
  const profile = owned({ ...desired(), matching });
  const reply = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  const negotiated = () => {
    const headers = f.calls.at(-1).init.headers;
    assert.equal(headers['x-nearby-matching'], '1');
    assert.equal(headers['x-community-deck-details'], '1');
    assert.equal(headers['x-community-deck-roster'], '1');
    assert.equal(headers['x-community-player-skill'], '1');
  };
  reply({ profile });
  assert.deepEqual(await handle.profile(), { profile });
  negotiated();
  await handle.saveProfile({ ...desired(), matching: { earliest: 3, ...matching } });
  negotiated();
  const players = [{ listingId: 'nl_peer', publicationRevision: 1, displayName: 'Robin', introduction: '', direct: false, matching, reasons: [] }];
  const prefs = { deckExpectations: [], availability: [] };
  reply({ players });
  assert.deepEqual(await handle.browse('player', target.areaId, prefs), { players });
  negotiated();
  reply({ pods: players });
  await assert.rejects(handle.browse('pod', target.areaId, prefs), { code: 'NEARBY_UNAVAILABLE' });
  assert.equal(f.calls.at(-1).init.headers['x-community-deck-details'], undefined);
  assert.equal(f.calls.at(-1).init.headers['x-community-deck-roster'], undefined);
  assert.equal(f.calls.at(-1).init.headers['x-community-player-skill'], undefined);
  const invalid = [{ ...legacy, earliest: 3 }, ...[{ earliest: 9 }, { earliest: 2.5 }, { earliest: -1 }, { pace: 0, earliest: 21 },
    { combo: 'primary' }, { disruption: ['control', 'control'] }, { disruption: ['other'] }, { disruption: 'high' },
    { power: 73 }, { skill: 'low' }, { deckId: 'private' }].map(fields => ({ ...matching, ...fields }))];
  for (const value of invalid) {
    reply({ profile: { ...profile, matching: value } });
    await assert.rejects(handle.profile(), { code: 'NEARBY_UNAVAILABLE' });
    await assert.rejects(handle.saveProfile({ ...desired(), matching: value }), { code: 'NEARBY_INPUT' });
  }
  reply({ profile });
  await assert.rejects(handle.saveProfile({ ...desired(), matching: legacy }), { code: 'NEARBY_UNKNOWN' });
  handle.close();
});

test('Nearby accepts only requested coarse availability on player cards, never a private schedule or exact expiry', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  const prefs = { deckExpectations: [], availability: ['sat-evening'] };
  const peer = { listingId: 'nl_peer', publicationRevision: 1, displayName: 'Robin', introduction: '', reasons: [] };
  const reply = fields => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { players: [{ ...peer, ...fields }] } }));
  const browse = (opt = true) => handle.browse('player', target.areaId, prefs, 12, true, opt);
  reply({ availabilityMode: 'ready' });
  assert.equal((await browse()).players[0].availabilityMode, 'ready');
  assert.equal(f.calls.at(-1).init.headers['x-community-availability'], '1');
  await assert.rejects(browse(false), { code: 'NEARBY_UNAVAILABLE' });
  for (const fields of [{ availabilityMode: 'unknown' }, { availabilityMode: 'planning', expiresAt: 500 }, { availability: ['sat-evening'] }]) {
    reply(fields);
    await assert.rejects(browse(), { code: 'NEARBY_UNAVAILABLE' });
  }
  handle.close();
});

const general = { bracket: 3, pace: 8, consistency: 'medium' };
const selected = { commander: 'Captain', ...general, earliest: 4, combo: 'supported', disruption: ['control', 'chaos'] };
const roster = [selected, { ...selected, commander: 'Scout', pace: 7, disruption: [] }];
const withRoster = rows => ({ ...desired(), matching: { ...general, roster: rows } });
const peerRows = matching => ({ players: [{ listingId: 'nl_peer', publicationRevision: 1, displayName: 'Robin',
  introduction: '', direct: true, matching, reasons: [] }] });
const discoveryPreferences = { availability: [], deckExpectations: [] };

test('Nearby negotiates ordered player rosters, leaving older profiles and Pod controls independent', async () => {
  const f = fixture(), profile = owned(withRoster(roster));
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { profile,
    discovery: { enabled: true, syntheticOnly: true },
    controls: { requests: true, pods: false, playerReports: false, podReports: false, podFollows: false } } }));
  const handle = f.requests.open({ visit: true, matchingEnabled: true });
  assert.deepEqual((await handle.opened).initial.profile, profile);
  assert.equal(f.calls[0].init.headers['x-community-deck-roster'], '1');
  const reply = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  reply(peerRows(profile.matching));
  assert.deepEqual(await handle.browse('player', target.areaId, discoveryPreferences), peerRows(profile.matching));
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { areaId: target.areaId, preferences: discoveryPreferences });
  reply({ profile });
  await assert.rejects(handle.ownPod('pod_friday'), { code: 'NEARBY_UNAVAILABLE' });
  assert.equal(f.calls.at(-1).init.headers['x-community-deck-roster'], undefined);
  assert.equal(f.calls.at(-1).init.headers['x-community-player-skill'], undefined);
  await assert.rejects(handle.savePodProfile('pod_friday', withRoster(roster)), { code: 'NEARBY_INPUT' });
  const legacy = { ...desired(), matching: general };
  reply({ profile: owned(legacy) });
  assert.deepEqual(await handle.profile(), { profile: owned(legacy) });
  assert.deepEqual(await handle.saveProfile(legacy), { profile: owned(legacy) });
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), legacy);
  reply({ saved: true });
  await handle.interest({ target, revision: 1, choiceVersion: 'a'.repeat(64), interested: true });
  assert.equal(f.calls.at(-1).init.headers['x-community-deck-roster'], undefined);
  assert.equal(f.calls.at(-1).init.headers['x-community-player-skill'], undefined);
  reply({ profile });
  await assert.rejects(handle.saveProfile(legacy), { code: 'NEARBY_UNKNOWN' });
  handle.close();
});

test('Nearby rejects private or malformed roster fields before publishing and on owner and peer reads', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  for (const rows of [[], Array(7).fill(selected), ...[{ deckId: 'private' }, { deckName: 'private' }, { cards: [] },
    { power: 500 }, { skill: 3 }, { commander: 'https://example.com' }, { commander: ' ' }, { earliest: 10 }]
    .map(fields => [selected, { ...selected, ...fields }])]) {
    const body = withRoster(rows), before = f.calls.length;
    await assert.rejects(handle.saveProfile(body), { code: 'NEARBY_INPUT' });
    assert.equal(f.calls.length, before);
    f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { profile: owned(body) } }));
    await assert.rejects(handle.profile(), { code: 'NEARBY_UNAVAILABLE' });
    f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: peerRows(body.matching) }));
    await assert.rejects(handle.browse('player', target.areaId, discoveryPreferences), { code: 'NEARBY_UNAVAILABLE' });
  }
  handle.close();
});

test('Nearby roster receipts ignore object key order but preserve exact selections, order and retry payload', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  const reply = body => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { profile: owned(body) } }));
  const body = structuredClone(withRoster(roster));
  reply({ ...desired(), matching: general });
  await assert.rejects(handle.saveProfile(body), { code: 'NEARBY_UNKNOWN' });
  body.matching.roster[0].commander = 'Changed after submission';
  for (const rows of [[...roster].reverse(), [selected], [{ ...selected, combo: 'none' }, roster[1]],
    [{ ...selected, disruption: ['chaos', 'control'] }, roster[1]]]) {
    reply(withRoster(rows));
    await assert.rejects(handle.retry(), { code: 'NEARBY_UNKNOWN' });
    assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), withRoster(roster));
  }
  reply(withRoster(roster.map(deck => Object.fromEntries(Object.entries(deck).reverse()))));
  assert.deepEqual((await handle.retry()).profile.matching.roster, roster);
  assert.equal(handle.hasUncertain(), false);
  handle.close();
});

test('Nearby skill is an optional player choice independent of the selected decks', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  const reply = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  for (const matching of [{ ...general, skill: 1 }, { ...general, skill: 5, roster }, { ...general, roster }, general]) {
    const body = { ...desired(), matching }, profile = owned(body);
    reply({ profile });
    assert.deepEqual(await handle.profile(), { profile });
    assert.deepEqual(await handle.saveProfile(body), { profile });
    assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), body);
    reply(peerRows(matching));
    assert.deepEqual(await handle.browse('player', target.areaId, discoveryPreferences), peerRows(matching));
    assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { areaId: target.areaId, preferences: discoveryPreferences });
  }
  for (const skill of [null, 0, 2.5, 6, '3', true]) {
    const matching = { ...general, skill }, body = { ...desired(), matching }, before = f.calls.length;
    await assert.rejects(handle.saveProfile(body), { code: 'NEARBY_INPUT' });
    assert.equal(f.calls.length, before);
    reply({ profile: owned(body) });
    await assert.rejects(handle.profile(), { code: 'NEARBY_UNAVAILABLE' });
    reply(peerRows(matching));
    await assert.rejects(handle.browse('player', target.areaId, discoveryPreferences), { code: 'NEARBY_UNAVAILABLE' });
  }
  const privateChoice = { ...desired(), matching: general };
  reply({ profile: owned({ ...desired(), matching: { ...general, skill: 3 } }) });
  await assert.rejects(handle.saveProfile(privateChoice), { code: 'NEARBY_UNKNOWN' });
  reply({ profile: owned(privateChoice) });
  assert.deepEqual(await handle.retry(), { profile: owned(privateChoice) });
  handle.close();
});

test('Nearby play mode accepts explicit choices only and never sends a private filter in browse', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  const reply = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  for (const playMode of ['in-person', 'remote', 'both']) {
    const matching = { ...general, skill: 2, roster, playMode };
    const body = { ...desired(), matching }, profile = owned(body);
    reply({ profile });
    assert.deepEqual(await handle.saveProfile(body), { profile });
    assert.equal(f.calls.at(-1).init.headers['x-community-play-mode'], '1');
    reply(peerRows(matching));
    assert.deepEqual(await handle.browse('player', target.areaId, discoveryPreferences), peerRows(matching));
    assert.equal(f.calls.at(-1).init.headers['x-community-play-mode'], '1');
    assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { areaId: target.areaId, preferences: discoveryPreferences });
  }
  for (const playMode of [null, 'constructor', '__proto__', 'everywhere', ['remote'], 1, { lat: 1 }]) {
    const matching = { ...general, playMode }, before = f.calls.length;
    await assert.rejects(handle.saveProfile({ ...desired(), matching }), { code: 'NEARBY_INPUT' });
    assert.equal(f.calls.length, before);
    reply(peerRows(matching));
    await assert.rejects(handle.browse('player', target.areaId, discoveryPreferences), { code: 'NEARBY_UNAVAILABLE' });
  }
  handle.close();
});

test('overall disruption is negotiated for profiles and browse only, with exact nested level receipts', async t => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  const reply = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  const matching = { ...selected, disruptionLevel: 'light', skill: 3, playMode: 'both',
    roster: [{ ...selected, disruptionLevel: 'heavy' }] };
  delete matching.commander;
  const body = { ...desired(), matching };
  reply({ profile: owned(body) });
  assert.deepEqual(await handle.saveProfile(body), { profile: owned(body) });
  assert.equal(f.calls.at(-1).init.headers['x-community-disruption-level'], '1');
  reply(peerRows(matching));
  assert.deepEqual(await handle.browse('player', target.areaId, discoveryPreferences), peerRows(matching));
  assert.equal(f.calls.at(-1).init.headers['x-community-disruption-level'], '1');
  for (const level of ['constructor', null, false, ['heavy'], 'high', 1]) {
    const invalid = { ...matching, roster: [{ ...selected, disruptionLevel: level }] };
    await assert.rejects(handle.saveProfile({ ...body, matching: invalid }), { code: 'NEARBY_INPUT' });
  }
  reply({ profile: owned({ ...body, matching: { ...matching, roster: [selected] } }) });
  await assert.rejects(handle.saveProfile(body), { code: 'NEARBY_UNKNOWN' });
  handle.close();
});

test('playstyle negotiates public summaries and rejects arbitrary descriptions', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true }); await handle.opened;
  const reply = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  const matching = { ...selected, playstyle: 'control', skill: 3, playMode: 'both',
    roster: [{ ...selected, disruptionLevel: 'heavy', playstyle: 'midrange' }] };
  delete matching.commander;
  const body = { ...desired(), matching };
  reply({ profile: owned(body) });
  assert.deepEqual(await handle.saveProfile(body), { profile: owned(body) });
  assert.equal(f.calls.at(-1).init.headers['x-community-deck-traits'], '1');
  reply(peerRows(matching));
  assert.deepEqual(await handle.browse('player', target.areaId, discoveryPreferences), peerRows(matching));
  assert.equal(f.calls.at(-1).init.headers['x-community-deck-traits'], '1');
  for (const playstyle of ['constructor', null, false, ['combo'], 'My private combo', 1]) {
    const invalid = { ...matching, roster: [{ ...selected, playstyle }] };
    await assert.rejects(handle.saveProfile({ ...body, matching: invalid }), { code: 'NEARBY_INPUT' });
  }
  handle.close();
});

test('only social player browsing accepts the owner revision and older responses remain readable', async () => {
  const f = fixture(), handle = f.requests.open({ matchingEnabled: true });
  await handle.opened;
  const browse = (kind = 'player', social = true) => handle.browse(kind, 'fixture-salem',
    { availability: [], deckExpectations: [] }, 12, social);
  const reply = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  const data = { players: [], hasMore: false };
  reply(data);
  assert.deepEqual(await browse(), data);
  assert.equal(f.calls.at(-1).init.headers['x-nearby-owner-revision'], '1');
  for (const ownRevision of [0, 17]) {
    reply({ ...data, ownRevision });
    assert.equal((await browse()).ownRevision, ownRevision);
  }
  for (const ownRevision of [null, '3', -1, 2.1, Number.MAX_SAFE_INTEGER + 1]) {
    reply({ ...data, ownRevision });
    await assert.rejects(browse(), { code: 'NEARBY_UNAVAILABLE' });
  }
  reply({ ...data, ownRevision: 3, owner: 'PRIVATE' });
  await assert.rejects(browse(), { code: 'NEARBY_UNAVAILABLE' });
  for (const kind of ['player', 'pod']) {
    reply({ [kind + 's']: [], hasMore: false, ownRevision: 3 });
    await assert.rejects(browse(kind, kind === 'pod'), { code: 'NEARBY_UNAVAILABLE' });
    assert.equal(f.calls.at(-1).init.headers['x-nearby-owner-revision'], undefined);
  }
  handle.close();
});
test('default Nearby visit keeps ordinary profile and browse without matching headers, actions or extra fields', async () => {
  const f = fixture(), profile = owned(desired());
  const reply = data => f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data }));
  reply({ profile, discovery: { enabled: true, syntheticOnly: true },
    controls: { requests: true, pods: false, playerReports: false, podReports: false, podFollows: false } });
  const handle = f.requests.open({ visit: true });
  assert.deepEqual((await handle.opened).initial.profile, profile);
  assert.equal(handle.matchingEnabled, false);
  assert.equal(handle.interest, undefined);
  reply({ profile });
  assert.deepEqual(await handle.saveProfile(desired()), { profile });
  const standard = { players: [{ listingId: 'nl_peer', publicationRevision: 1, displayName: 'Robin', introduction: '', reasons: [] }] };
  reply(standard);
  assert.deepEqual(await handle.browse('player', target.areaId, discoveryPreferences, 12, true, true), standard);
  assert.equal(f.calls.length, 3);
  for (const { init } of f.calls) {
    assert.deepEqual(Object.keys(init.headers).filter(key => key === 'x-nearby-matching' || key.startsWith('x-community-')
      || key === 'x-nearby-owner-revision'), []);
  }
  await assert.rejects(handle.saveProfile({ ...desired(), matching: general }), { code: 'NEARBY_INPUT' });
  assert.equal(f.calls.length, 3);
  reply({ profile: { ...profile, matching: general } });
  await assert.rejects(handle.profile(), { code: 'NEARBY_UNAVAILABLE' });
  reply(peerRows(general));
  await assert.rejects(handle.browse('player', target.areaId, discoveryPreferences), { code: 'NEARBY_UNAVAILABLE' });
  handle.close();
});
