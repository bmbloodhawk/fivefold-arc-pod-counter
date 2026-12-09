import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { blankMatchMoment, tableMatchMomentDecisions } from '../src/match-moments.js';
import { personalMomentValue, preservePersonalMoment } from '../src/personal-moment-values.js';

const earned = {
  kind: 'accolade', id: 'commander-magnet', category: 'Commander Magnet', title: 'A Familiar Foe', variant: 1,
  line: 'One commander kept finding you.', fact: '12 from PRIVATE OPPONENT', art: 'Commander Magnet',
};
const expected = { schemaVersion: 1, id: earned.id, category: earned.category, title: earned.title, variant: 1,
  line: earned.line, fact: '12 commander damage from one commander', art: 'commander-magnet' };

test('preservation keeps the actual title and filtered title variant, deriving named facts from owned numbers', () => {
  assert.deepEqual(preservePersonalMoment(earned, { achievementFacts: { largestCommanderDamage: 12 } }), expected);
  for (const damage of [undefined, '12', 9, -12, Infinity, 12.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(preservePersonalMoment(earned, { achievementFacts: { largestCommanderDamage: damage } }), null);
  }
  assert.equal(earned.fact, '12 from PRIVATE OPPONENT');
});

test('stored snapshots require exact bounded safe values and approved artwork, returning independent copies', () => {
  assert.deepEqual(personalMomentValue(expected), expected);
  const copy = personalMomentValue(expected); copy.title = 'Changed';
  assert.equal(expected.title, 'A Familiar Foe');
  for (const patch of [
    { schemaVersion: 2 }, { variant: 3 }, { variant: 1.1 }, { id: 'unknown' }, { category: 'Different' },
    { art: 'table-victor' }, { art: '../commander-magnet' }, { art: 'https://example.com/image.png' },
    { title: '' }, { title: 'x'.repeat(81) }, { line: 'x'.repeat(201) }, { fact: '12 from PRIVATE OPPONENT' },
    { fact: '9007199254740992 commander damage from one commander' }, { title: 'hidden\u202ename' },
    { accountId: 'acct_private' }, { sourceGameId: 'private' }, { body: 'private' },
  ]) assert.equal(personalMomentValue({ ...expected, ...patch }), null, JSON.stringify(patch));
  assert.equal(personalMomentValue(null), null);
  assert.equal(personalMomentValue({ ...expected, title: ['A Familiar Foe'] }), null);
  assert.equal(preservePersonalMoment({ ...earned, kind: 'other' }, {}), null);
  assert.equal(preservePersonalMoment({ ...earned, art: null }, {}), null);
});

test('completion snapshots omit seat identifiers while retaining actual recorded completion statistics', () => {
  const base = { kind: 'accolade', variant: 0, completion: true };
  for (const [id, category, fact, safe] of [
    ['arc-complete', 'Arc Complete', 'Seat 2 · Game finished', 'Game finished'],
    ['pod-company', 'Pod Company', '4-player game · Seat 2', '4-player game'],
    ['format-finish', 'Format Finish', 'Commander · Seat 2', 'Commander'],
    ['clock-record', 'Clock Record', 'Less than 1 min recorded · Seat 2', 'Less than 1 min recorded'],
    ['starting-line', 'Starting Line', 'Table started at 40 life · Seat 2', 'Table started at 40 life'],
    ['result-recorded', 'Result Recorded', 'Participating seat · Seat 2', 'Participating seat'],
    ['closing-total', 'Closing Total', '-2 life at the finish · Seat 2', '-2 life at the finish'],
  ]) {
    const card = preservePersonalMoment({ ...base, id, category, title: category, line: 'Recorded completion.', fact, art: id }, {});
    assert.ok(card, id); assert.equal(card.fact, safe); assert.equal(card.fact.includes('Seat 2'), false);
  }
});

test('actual earned and completion options keep approved existing art and exclude name sentinels', () => {
  const seen = new Set();
  for (let scenario = 0; scenario < 256; scenario++) {
    const seats = Array.from({ length: 8 }, (_, seatId) => ({ seatId, name: 'PRIVATE PLAYER SENTINEL',
      commanderNames: ['PRIVATE COMMANDER SENTINEL'], counters: { life: 40 }, matchMoment: blankMatchMoment(40) }));
    Object.assign(seats[0].matchMoment, {
      lowestLife: scenario % 3 === 0 ? 1 : 3, lifeGained: 50, lifeGainedAfterLow: 30, actionsAfterLow: 8,
      lifeLostOnOwnTurn: 20, reclaimedDuringGame: true, turnsAfterReclaim: 3, actionsAfterReclaim: 6,
      commanderDamageBySource: Object.fromEntries(seats.slice(1).map(s => ['seat-' + s.seatId + '-commander-a', 20])),
      commanderDamageReceived: 140, poisonGained: 9, peakPoison: 9, energyGained: 35, radiationGained: 20,
      playerCountAtStart: 8, turnCount: 8, totalTurnMs: 120_000, tableGameNumber: scenario % 2 ? 3 : 5,
      lostHalfLifeInOneTurn: true, lostAllLifeInOneTurn: true, continuedAfterAllLifeLoss: true,
      largestLifeLossInTurn: 40, usedLocalD20: true,
    });
    if (scenario > 0) Object.assign(seats[0].matchMoment, {
      lifeGained: scenario % 51, lifeGainedAfterLow: scenario % 31, actionsAfterLow: scenario % 9,
      lowestLife: [1, 3, 8, 40][scenario % 4], turnCount: scenario % 9, totalTurnMs: (scenario % 9) * 45_000,
      energyGained: scenario % 36, radiationGained: scenario % 21, poisonGained: scenario % 10,
      peakPoison: scenario % 10, lifeLostOnOwnTurn: scenario % 21,
      reclaimedDuringGame: scenario % 2 === 0, turnsAfterReclaim: scenario % 4, actionsAfterReclaim: scenario % 7,
      commanderDamageBySource: Object.fromEntries(seats.slice(1, 1 + scenario % 8).map(s => ['seat-' + s.seatId + '-commander-a', scenario % 21])),
      commanderDamageReceived: scenario % 41, playerCountAtStart: 2 + scenario % 7,
      lostHalfLifeInOneTurn: scenario % 5 === 0, lostAllLifeInOneTurn: scenario % 7 === 0,
      continuedAfterAllLifeLoss: scenario % 7 === 0, usedLocalD20: scenario % 3 === 0,
    });
    const decisions = tableMatchMomentDecisions({ seats, winnerSeatId: 0, seed: String(scenario), context: {
      finishReason: scenario % 2 ? 'declared_winner' : 'last_player_standing', durationMs: 4_000_000,
      everyStarterTwoTurns: true, gameFormat: 'commander', startingSeatId: 0, finishingOrder: seats.map(s => s.seatId),
    } });
    for (const decision of decisions.values()) for (const moment of [decision.moment, ...decision.alternatives]) {
      const snapshot = preservePersonalMoment(moment, { achievementFacts: { largestCommanderDamage: 20 } });
      assert.ok(snapshot, JSON.stringify(moment)); seen.add(moment.id);
      assert.ok(existsSync(new URL('../../client/assets/accolades/' + snapshot.art + '.png', import.meta.url)), snapshot.art);
      assert.equal(JSON.stringify(snapshot).includes('SENTINEL'), false);
      assert.equal(/Seat \d/.test(snapshot.fact), false);
      assert.deepEqual(personalMomentValue(JSON.parse(JSON.stringify(snapshot))), snapshot);
    }
  }
  assert.ok(seen.size >= 35, 'Exercise diverse actual generator choices: ' + seen.size);
});

test('current real shared-win and agreed-tie forms retain their exact approved fact/art pair', () => {
  const seen = new Set();
  for (const winnerSeatIds of [[], [0, 1]]) {
    const seats = [0, 1].map(seatId => ({ seatId, name: 'PRIVATE_NAME', counters: { life: 40 }, matchMoment: blankMatchMoment(40) }));
    const decisions = tableMatchMomentDecisions({ seats, winnerSeatId: null, winnerSeatIds, seed: 'current-tie', context: {
      finishReason: 'agreed_tie', gameFormat: 'commander', durationMs: 60_000, finishingOrder: [0, 1], startingSeatId: 0,
    } });
    for (const decision of decisions.values()) for (const moment of [decision.moment, ...decision.alternatives]) {
      const saved = preservePersonalMoment(moment, {}); assert.ok(saved, JSON.stringify(moment)); seen.add(saved.fact);
      assert.doesNotMatch(JSON.stringify(saved), /PRIVATE_NAME|Seat [1-8]/);
      if (saved.fact === 'Shared win') { assert.equal(saved.art, 'arc-victor'); assert.equal(personalMomentValue({ ...saved, art: 'arc-arc-victor-v2' }), null); }
    }
  }
  for (const fact of ['Shared win', 'Tie recorded', 'Agreed tie']) assert.ok(seen.has(fact), fact);
  const brink = { schemaVersion: 1, id: 'arc-victor', category: 'Arc Victor', title: 'Arc Victor', variant: 0,
    line: 'You won after fighting from the brink.', fact: 'Lowest life: 1', art: 'arc-arc-victor-v2' };
  assert.deepEqual(personalMomentValue(brink), brink); assert.equal(personalMomentValue({ ...brink, art: 'arc-victor' }), null);
});
