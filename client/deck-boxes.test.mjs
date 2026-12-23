import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lastPlayedDecks, renderDeckLibrary } from './deck-library-view.js';

test('last played uses completion time, excludes missing decks and keeps the latest occurrence', () => {
  const decks = [{ deckId: 'a' }, { deckId: 'b' }, { deckId: 'c' }];
  const games = Object.freeze([
    { deckId: 'a', completedAt: 1, savedAt: 99 },
    { deckId: 'deleted', savedAt: 7 },
    { deckId: 'b', savedAt: 6 },
    { deckId: 'a', completedAt: 4 },
    { deckId: 'b', savedAt: 2 },
  ]);
  assert.deepEqual(lastPlayedDecks(decks, games), [decks[1], decks[0]]);
});

test('deck boxes show both partners, use the first for artwork and keep private notes inside details', () => {
  const content = {};
  renderDeckLibrary({ content, status: {} }, {
    decks: [{ deckId: '123', commanderNames: ['A', 'B'], commanderName: 'A / B', notes: 'example note' }],
    query: '', escapeHtml: String,
  });
  assert.match(content.innerHTML, /<details class="deck-box"><summary>.*data-art="A"/);
  assert.match(content.innerHTML, /A \/ B[\s\S]+<\/summary>[\s\S]+example note/);
  assert.doesNotMatch(content.innerHTML, /<img|data-art="example note"/);
});

test('each art record has artist credit and a public Scryfall image path', async () => {
  const rows = JSON.parse(await readFile(new URL('./commander-art.json', import.meta.url), 'utf8'));
  assert.ok(rows.some(([name]) => name === 'Veyran, Voice of Duality'));
  for (const [name, colors, artist, path] of rows) {
    assert.ok(name && artist && Array.isArray(colors));
    assert.match(path, /^[0-9a-f]\/[0-9a-f]\/[0-9a-f-]{36}\.jpg\?\d+$/);
  }
});
