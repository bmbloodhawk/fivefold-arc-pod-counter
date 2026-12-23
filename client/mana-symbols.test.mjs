import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { matchesColors, renderDeckLibrary } from './deck-library-view.js';
import { manaIdentity, manaSymbol } from './mana-symbols.js';

test('mana filters distinguish exact pairs, superset matches, unknown and recorded colorless', () => {
  assert.equal(matchesColors(['U','R'], 'RU'), true);
  assert.equal(matchesColors(['R'], 'RU', true), false);
  assert.equal(matchesColors(['W','U','R'], 'RU'), false);
  assert.equal(matchesColors(['W','U','R'], 'RU', true), true);
  assert.equal(matchesColors([], 'C'), true);
  assert.equal(matchesColors(undefined, 'C'), false);
  assert.equal(matchesColors(undefined, ''), true);
  assert.equal(matchesColors(['B'], 'C', true), false);
});

test('saved deck search combines with color filtering, including partner names', () => {
  const dataset = { selected: 'UR', inclusive: 'false' };
  const content = { closest: () => ({ querySelector: () => ({ dataset }) }) };
  const status = {};
  const decks = [ ['R','U'], ['W','U','R'], [], undefined ].map((colors, i) => ({
    colors, commanderName: 'One / Two', commanderNames: ['One','Two'], deckId: String(i), name: 'Pair ' + i
  }));
  const render = query => renderDeckLibrary({ content, status }, { decks, query, escapeHtml: String });
  render('two');
  assert.equal(status.textContent, '1 of 4 saved decks');
  dataset.inclusive = 'true';
  render('two');
  assert.equal(status.textContent, '2 of 4 saved decks');
  render('other');
  assert.ok(content.hidden);
  dataset.selected = 'C';
  render('');
  assert.match(content.innerHTML, /Pair 2/);
  assert.doesNotMatch(content.innerHTML, /Pair 3/);
  dataset.selected = '';
  render('');
  assert.equal(status.textContent, '4 saved decks');
});

test('all six medallions have accessible names, local SVGs and offline entries', async () => {
  const read = file => readFile(new URL(file, import.meta.url), 'utf8');
  const shell = await read('./sw.js'), css = await read('./mana-symbols.css');
  for (const [code, name] of Object.entries({W:'White',U:'Blue',B:'Black',R:'Red',G:'Green',C:'Colorless'})) {
    const file = './icons/mana-' + code + '.svg';
    assert.ok(css.includes(file) && shell.includes(file));
    assert.ok((await read(file)).includes('aria-label="' + name + '"'));
    assert.ok(manaSymbol(code).includes('aria-label="' + name + '"'));
  }
  assert.equal(manaIdentity([]), manaSymbol('C'));
  assert.equal(manaIdentity(undefined), '');
  assert.equal(manaIdentity(['G','U','U']), manaSymbol('U') + manaSymbol('G'));
  assert.equal(manaSymbol('"><script>'), '');
});
