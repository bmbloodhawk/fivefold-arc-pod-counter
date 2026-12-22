import assert from 'node:assert/strict';
import test from 'node:test';
import { appendReferencePairs, compileReferencePairs, referencePairs } from './deck-reference-pairs.mjs';
import { inspectDeckList } from './deck-match.mjs';

const source = { version: 1, asOf: '2026-12-22', pairs: [
  ['Mira’s Orb', 'Mirror', '10-12', 'loop'], ['Mirror', 'Star', '12-15', 'win'],
  ['Mirror', 'Mira’s Orb', '10-12', 'loop'], ['Moon', 'Cloud', '4-8', 'other'],
] };
const cards = { "mira's orb": [1, 0], mirror: [2, 0], star: [3, 0], moon: [4, 0], swamp: [-1, 0] };
const text = "Commander\nMira's Orb\nDeck\nMirror\nStar\n97 Swamp\nSideboard\nMoon\nCloud";

test('reference pairs use recognized deck names, exclude sideboards and leave every draw and bracket result intact', () => {
  const basic = inspectDeckList(text, cards);
  const { references, ...enhanced } = inspectDeckList(text, cards, source);
  assert.deepEqual(enhanced, basic);
  assert.equal(references.total, 2);
  assert.deepEqual(references.matches.map(row => [row.id, row.outcome]), [['12-15', 'win'], ['10-12', 'loop']]);
  assert.equal(inspectDeckList('Moon\nCloud', cards, source).references.total, 0);
  assert.equal(inspectDeckList('Mirror\nStar', cards, source).references.total, 1);
  assert.equal(inspectDeckList('Mirror', cards, source).references.total, 0);
});

test('bad or missing catalog never disables the built-in estimate or accepts unknown outcome fields', () => {
  for (const row of [['A', 'B', 'href', 'win'], ['A', 'B', '1-2', 'power'], ['X', 'X', '1-2', 'other', 'extra'], ['A', '<tag>', '1-2', 'win']]) {
    const invalid = { ...source, pairs: [row] };
    assert.throws(() => compileReferencePairs(invalid));
    assert.deepEqual(inspectDeckList(text, cards, invalid), inspectDeckList(text, cards));
  }
  assert.equal(referencePairs(null, new Set()), undefined);
});

test('large reference lists cap display and give only a generic source link', () => {
  const pairs = Array.from({ length: 67 }, (_, i) => ['Piece ' + i, 'Moon', i + '-99', 'other']);
  const names = new Set(['moon', ...pairs.map(row => row[0].toLowerCase())]);
  const report = referencePairs({ ...source, pairs }, names);
  assert.equal(report.total, 67);
  assert.equal(report.matches.length, 20);
  const nodes = [];
  const node = (tag, text) => { const el = { tag, text, append() {} }; nodes.push(el); return el; };
  appendReferencePairs(node('div'), node, report);
  assert.deepEqual(nodes.filter(el => el.tag === 'a').map(el => el.href), ['https://commanderspellbook.com/']);
  assert.equal(nodes.find(el => el.tag === 'a').rel, 'noopener noreferrer');
});
