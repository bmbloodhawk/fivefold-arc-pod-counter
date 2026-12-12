import assert from 'node:assert/strict';
import test from 'node:test';
import { rankNearbyPlayers } from '../src/community-nearby-ranking.js';

const viewer = { deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const candidate = (listingId, deckExpectations = [], availability = []) => ({
  listingId, displayName: listingId.slice(3), deckExpectations, availability,
});
const request = (candidates = [], extra = {}) => ({ viewer, candidates, rotationDay: 0, ...extra });
const ids = rows => rows.map(row => row.listingId);
const invalid = { name: 'TypeError', message: 'Invalid nearby ranking input.' };

test('shared deck and time rank above deck only, time only and no agreement', () => {
  const rows = rankNearbyPlayers(request([
    candidate('nl_a_none'), candidate('nl_b_time', [], ['sat-afternoon']),
    candidate('nl_c_deck', ['precon']), candidate('nl_d_both', ['precon'], ['sat-afternoon']),
  ]));
  assert.deepEqual(ids(rows), ['nl_d_both', 'nl_c_deck', 'nl_b_time', 'nl_a_none']);
  assert.deepEqual(rows.map(row => row.reasons), [
    ['Both open to precon games', 'Both usually free Saturday afternoon'],
    ['Both open to precon games'], ['Both usually free Saturday afternoon'], [],
  ]);
});

test('additional matching tags do not outweigh a single agreement in the same category', () => {
  const broadViewer = {
    deckExpectations: ['high-power', 'upgraded', 'precon'],
    availability: ['sun-afternoon', 'sat-afternoon', 'fri-evening'],
  };
  assert.deepEqual(ids(rankNearbyPlayers(request([
    candidate('nl_b_many', broadViewer.deckExpectations), candidate('nl_a_one', ['precon']),
  ], { viewer: broadViewer }))), ['nl_a_one', 'nl_b_many']);
  assert.deepEqual(ids(rankNearbyPlayers(request([
    candidate('nl_b_many', [], broadViewer.availability), candidate('nl_a_one', [], ['sat-afternoon']),
  ], { viewer: broadViewer }))), ['nl_a_one', 'nl_b_many']);
});

test('reasons name only actual intersections in canonical tag order', () => {
  const rows = rankNearbyPlayers(request([
    candidate('nl_shared', ['high-power', 'upgraded', 'precon'], ['sun-afternoon', 'sat-afternoon', 'fri-evening']),
  ], { viewer: {
    deckExpectations: ['upgraded', 'precon'], availability: ['sun-afternoon', 'fri-evening'],
  } }));
  assert.deepEqual(rows[0].reasons, [
    'Both open to precon games, upgraded decks',
    'Both usually free Friday evening, Sunday afternoon',
  ]);
});

test('empty preferences preserve candidates without inventing a match reason', () => {
  const rows = rankNearbyPlayers(request([
    candidate('nl_b', ['precon'], ['sat-afternoon']), candidate('nl_a'),
  ], { viewer: { deckExpectations: [], availability: [] } }));
  assert.deepEqual(ids(rows), ['nl_a', 'nl_b']);
  assert.deepEqual(rows.map(row => row.reasons), [[], []]);
  assert.deepEqual(rankNearbyPlayers(request()), []);
});

test('ties rotate predictably within their score group and ignore candidate input order', () => {
  const candidates = [
    candidate('nl_c', ['precon']), candidate('nl_a', ['precon']), candidate('nl_b', ['precon']),
    candidate('nl_d_none'), candidate('nl_e_both', ['precon'], ['sat-afternoon']),
  ];
  const day0 = rankNearbyPlayers(request(candidates));
  const day1 = rankNearbyPlayers(request(candidates, { rotationDay: 1 }));
  assert.deepEqual(ids(day0), ['nl_e_both', 'nl_a', 'nl_b', 'nl_c', 'nl_d_none']);
  assert.deepEqual(ids(day1), ['nl_e_both', 'nl_b', 'nl_c', 'nl_a', 'nl_d_none']);
  assert.deepEqual(rankNearbyPlayers(request([...candidates].reverse(), { rotationDay: 1 })), day1);
  assert.deepEqual(rankNearbyPlayers(request(candidates, { rotationDay: 1 })), day1);
  assert.deepEqual(rankNearbyPlayers(request(candidates, { rotationDay: 3 })), day0);
});

test('limits apply after ranking and the bounded window accepts 50 candidates', () => {
  const candidates = Array.from({ length: 50 }, (_, i) => candidate(`nl_${String(i).padStart(2, '0')}`));
  candidates[49] = candidate('nl_best', ['precon'], ['sat-afternoon']);
  assert.equal(rankNearbyPlayers(request(candidates)).length, 12);
  assert.deepEqual(ids(rankNearbyPlayers(request(candidates, { limit: 1 }))), ['nl_best']);
  assert.equal(rankNearbyPlayers(request(candidates, { limit: 12 })).length, 12);
  assert.equal(rankNearbyPlayers(request(candidates, { limit: 50 })).length, 50);
  assert.throws(() => rankNearbyPlayers(request([...candidates, candidate('nl_extra')])), invalid);
});

test('returns detached public fields without changing frozen inputs or reading the clock', () => {
  const input = request([{ ...candidate('nl_public', ['precon'], ['sat-afternoon']), introduction: 'Precons welcome.' }]);
  const before = structuredClone(input);
  for (const value of [input.viewer.deckExpectations, input.viewer.availability, input.viewer,
    input.candidates[0].deckExpectations, input.candidates[0].availability, input.candidates[0], input.candidates, input]) Object.freeze(value);
  const now = Date.now;
  let rows;
  try {
    Date.now = () => assert.fail('Ranking read a clock instead of the explicit rotation day.');
    rows = rankNearbyPlayers(input);
  } finally { Date.now = now; }
  assert.deepEqual(rows, [{
    listingId: 'nl_public', displayName: 'public', introduction: 'Precons welcome.',
    reasons: ['Both open to precon games', 'Both usually free Saturday afternoon'],
  }]);
  rows[0].displayName = 'Changed'; rows[0].reasons.push('Changed');
  assert.deepEqual(input, before);
  assert.deepEqual(rankNearbyPlayers(input)[0].reasons, ['Both open to precon games', 'Both usually free Saturday afternoon']);
});

test('rejects private or unknown fields instead of treating eligibility as authorization', () => {
  for (const extra of [
    { accountId: 'acct_private' }, { providerSubject: 'PRIVATE' }, { eligible: true },
    { latitude: 44 }, { longitude: -123 }, { podId: 'PRIVATE' }, { score: 100 },
  ]) assert.throws(() => rankNearbyPlayers(request([{ ...candidate('nl_valid'), ...extra }])), invalid);
  assert.throws(() => rankNearbyPlayers(request([], { accountId: 'acct_private' })), invalid);
  assert.throws(() => rankNearbyPlayers(request([], { viewer: { ...viewer, accountId: 'acct_private' } })), invalid);
  assert.throws(() => rankNearbyPlayers(request([candidate('acct_private')])), invalid);
  assert.throws(() => rankNearbyPlayers(request([{ ...candidate('nl_valid'), [Symbol('private')]: true }])), invalid);
});

test('rejects duplicate identities and invalid or oversized public text', () => {
  assert.throws(() => rankNearbyPlayers(request([candidate('nl_same'), candidate('nl_same')])), invalid);
  for (const listingId of ['', 'nl_', 'nl_' + 'a'.repeat(65), 'nl_../private', 'nl_bad space']) {
    assert.throws(() => rankNearbyPlayers(request([candidate(listingId)])), invalid);
  }
  for (const displayName of ['', ' ', ' leading', 'trailing ', 'a'.repeat(65), 'line\nbreak', null, 1]) {
    assert.throws(() => rankNearbyPlayers(request([{ ...candidate('nl_valid'), displayName }])), invalid);
  }
  for (const introduction of [null, 1, 'a'.repeat(161), ' leading', 'trailing ', 'private\u0000']) {
    assert.throws(() => rankNearbyPlayers(request([{ ...candidate('nl_valid'), introduction }])), invalid);
  }
  assert.equal(rankNearbyPlayers(request([{
    ...candidate('nl_' + 'a'.repeat(64)), displayName: 'n'.repeat(64), introduction: 'i'.repeat(160),
  }]))[0].introduction.length, 160);
  assert.equal(rankNearbyPlayers(request([{ ...candidate('nl_valid'), introduction: '' }]))[0].introduction, '');
});

test('rejects malformed arguments, missing preferences and non-record objects', () => {
  for (const input of [undefined, null, [], new Date(), 'PRIVATE', {},
    request(null), request({}), request(Array(1)), request([], { viewer: null }), request([], { viewer: [] }),
    request([null]), request([[]]), request([new Date()]), request([{}]),
    request([], { viewer: { deckExpectations: [] } }),
    request([{ listingId: 'nl_missing', displayName: 'Missing', deckExpectations: [] }]),
  ]) assert.throws(() => rankNearbyPlayers(input), invalid);
  const inherited = Object.create(candidate('nl_inherited'));
  assert.throws(() => rankNearbyPlayers(request([inherited])), invalid);
});

test('rejects invalid, duplicate and sparse matching tags in viewer and candidate inputs', () => {
  for (const [field, values] of [
    ['deckExpectations', [null, 'precon', ['unknown'], ['precon', 'precon'], ['precon', 'upgraded', 'high-power', 'precon'], Array(1)]],
    ['availability', [null, 'sat-afternoon', ['unknown'], ['sat-afternoon', 'sat-afternoon'], ['fri-evening', 'sat-afternoon', 'sun-afternoon', 'fri-evening'], Array(1)]],
  ]) for (const value of values) {
    assert.throws(() => rankNearbyPlayers(request([], { viewer: { ...viewer, [field]: value } })), invalid);
    assert.throws(() => rankNearbyPlayers(request([{ ...candidate('nl_valid'), [field]: value }])), invalid);
  }
});

test('requires a nonnegative safe rotation day and a result limit within the bounded window', () => {
  for (const rotationDay of [undefined, null, -1, 0.5, NaN, Infinity, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => rankNearbyPlayers(request([], { rotationDay })), invalid);
  }
  for (const limit of [null, 0, -1, 1.5, 51, NaN, Infinity, '1']) {
    assert.throws(() => rankNearbyPlayers(request([], { limit })), invalid);
  }
  assert.deepEqual(rankNearbyPlayers(request([], { rotationDay: Number.MAX_SAFE_INTEGER })), []);
});

test('the full week is accepted in a stable order with short shared reasons', () => {
  const availability = ['mon','tue','wed','thu','fri','sat','sun'].flatMap(day => ['morning','afternoon','evening'].map(p => day + '-' + p));
  const [match] = rankNearbyPlayers(request([candidate('nl_week', ['precon'], availability.toReversed())], { viewer: { ...viewer, availability } }));
  assert.deepEqual(match.reasons, ['Both open to precon games', 'Both usually free Monday morning, Monday afternoon, Monday evening and 18 more times']);
  for (const times of [['tue-morning', 'tue-morning'], ['wed-midday'], [...availability, 'mon-evening']]) {
    assert.throws(() => rankNearbyPlayers(request([candidate('nl_bad', [], times)])), invalid);
  }
});
