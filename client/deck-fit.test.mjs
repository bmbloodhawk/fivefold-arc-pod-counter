import assert from 'node:assert/strict';
import test from 'node:test';
import { deckFit } from './deck-fit.mjs';

const mine = { bracket: 3, pace: 8, consistency: 'medium' };
test('similar complete pilot estimates fit within one turn', () => {
  const { label, reasons } = deckFit(mine, { ...mine, pace: 9 });
  assert.equal(label, 'Good fit');
  assert.deepEqual(reasons, ['Declared bracket • you 3, them 3', 'Estimated win threat • you turn 8, them turn 9', 'Self-reported consistency • you medium, them medium']);
});

test('major differences in either direction outweigh similar signals', () => {
  for (const change of [{ bracket: 1 }, { bracket: 5 }, { pace: 5 }, { pace: 11 }, { pace: 20, bracket: 0 }]) {
    const other = { ...mine, ...change };
    assert.equal(deckFit(mine, other).label, 'Likely power gap');
    assert.equal(deckFit(other, mine).label, 'Likely power gap');
  }
});

test('smaller differences and missing estimates prompt conversation', () => {
  for (const change of [{ bracket: 2 }, { pace: 6 }, { pace: 0 }, { bracket: 0 }, { consistency: 'unknown' }, { consistency: 'low' }]) {
    assert.equal(deckFit(mine, { ...mine, ...change }).label, 'Talk first');
  }
});

test('no comparable timing or bracket stays unrated even when consistency matches', () => {
  for (const other of [null, undefined, {}, { bracket: 0, pace: 0, consistency: 'medium' }, { bracket: 6, pace: 21 }, { bracket: '3', pace: 8.5 }]) {
    assert.equal(deckFit(mine, other).label, 'Unrated');
  }
  assert.equal(deckFit({ bracket: 3 }, { pace: 8 }).label, 'Unrated');
});
