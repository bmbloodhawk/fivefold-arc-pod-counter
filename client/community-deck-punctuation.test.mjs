import test from 'node:test';
import assert from 'node:assert/strict';
import { cards } from './deck-match-index.mjs';
import { inspectDeckList } from './deck-match.mjs';
import { normalizePrivateDeckList } from './community-private-deck-values.mjs';
import { parseDeckTextExport } from './community-deck-text-export.mjs';
import { parseDeckCsv } from './community-deck-csv.mjs';

test('indexed punctuation survives private text, annotated rows, CSV and local card analysis', () => {
  for (const name of Object.keys(cards).filter(key => /[:()]|^\+2 mace$|[\p{L}\d]\.[\p{L}\d]/u.test(key))) {
    const row = '1 ' + name;
    assert.equal(normalizePrivateDeckList(row), row);
    assert.equal(parseDeckTextExport(row + ' (SET) 42 [Artifact]').text, row);
    assert.equal(parseDeckCsv('Quantity,Name\n1,"' + name.replaceAll('"', '""') + '"').text, row);
    const match = inspectDeckList(row, cards);
    assert.equal(match.matched, 1, name);
    assert.equal(match.skipped, 0);
  }
});

test('full list with punctuation keeps all cards and eligibility for opening hand calculations', () => {
  const text = 'Commander\n1 Norin the Wary\nDeck\n97 Mountain\n1 Summon: Bahamut\n1 Vault 11: Voter’s Dilemma';
  const result = inspectDeckList(normalizePrivateDeckList(text), cards);
  assert.equal(result.matched, 100);
  assert.equal(result.opening.library, 99);
});

test('the exception requires an entire recognized name and never admits notes, links or custom tags', () => {
  for (const name of ['Summon: Bahamut: private', 'Summon: Bahamut // private', 'Vault 11: private',
    'Circle of Protection: https://example.org', 'Summon: Bahamut [Secret]', 'Summon: G.F. Ifrit example.org']) {
    assert.throws(() => normalizePrivateDeckList('1 ' + name));
    assert.throws(() => parseDeckTextExport('1 ' + name + ' [Artifact]'));
    assert.throws(() => parseDeckCsv('Quantity,Name\n1,' + name));
  }
});
