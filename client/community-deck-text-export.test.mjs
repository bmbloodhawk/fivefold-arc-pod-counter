import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeckTextExport as parse } from './community-deck-text-export.mjs';

test('ordinary lists stay on the normal private text path', () => {
  for (const text of ['', '1 B.F.M.\r1 Island', '1 Sol Ring', '1x Fire // Ice\n1x Island', 'Commander:\r\n1 Krenko, Mob Boss\r\nDeck:\r\n99 Mountain']) {
    assert.equal(parse(text), null);
  }
});

test('annotated deck exports preserve all quantities, card names and order within each section', () => {
  const input = '\uFEFF1x Sol Ring (cmm) 410 [Ramp] ^Have,#12AbEF^\r\n'
    + '1x Krenko, Mob Boss (m13) 138 [Commander{top}]\r\n\r\n98x Mountain (abc) 123 [Land]\r\n';
  assert.deepEqual(parse(input), {
    text: 'Commander\n1 Krenko, Mob Boss\nDeck\n1 Sol Ring\n98 Mountain', cardCount: 100, annotatedRows: 3,
  });
  assert.deepEqual(parse('1 Sol Ring (CMM) 410 *F*\n1 Fire // Ice [Removal]\n2x Island\n1 Aether (abc) 16b'), {
    text: '1 Sol Ring\n1 Fire // Ice\n2 Island\n1 Aether', cardCount: 5, annotatedRows: 3,
  });
  assert.deepEqual(parse('1 A [Commander]\n1 B [Commander]\n1 Island ^Have,#ff0000^'), {
    text: 'Commander\n1 A\n1 B\nDeck\n1 Island', cardCount: 3, annotatedRows: 3,
  });
});

test('explicit headings survive mixed plain and annotated rows', () => {
  assert.deepEqual(parse("Commander:\n1   Krenko, Mob Boss\nDeck:\n1x Sol Ring (CMM) 410\n1 Lim-D\u00fbl's Vault"), {
    text: "Commander\n1 Krenko, Mob Boss\nDeck\n1 Sol Ring\n1 Lim-D\u00fbl's Vault", cardCount: 3, annotatedRows: 1,
  });
  assert.equal(parse('Deck\n1x Island [Land]').text, 'Deck\n1 Island');
  assert.equal(parse('1 A [Commander]').text, 'Commander\n1 A');
});

test('section ambiguity cannot silently move a card to the main deck', () => {
  for (const text of ['Commander\n1 A [Commander]\nDeck\n1 B', '1 A [Commander]\nDeck\n1 B',
    'Deck\n1 A [Commander]', '1 A [Land]\nCommander\n1 B', 'Commander\nDeck\n1 B [Land]',
    'Commander\n1 B [Creature]\nDeck', 'Deck\n1 A [Ramp]\nDeck\n1 B', '2 A [Commander]',
    '1 A [Commander]\n1 B [Commander]\n1 C [Commander]']) assert.throws(() => parse(text));
  for (const board of ['Sideboard', 'Maybeboard:', 'Considering', 'Companion', 'Tokens', 'SB: 1 A', '[Sideboard]']) {
    assert.throws(() => parse('1 Sol Ring (CMM) 410\n' + board + '\n1 Other'));
  }
});

test('any unsupported tag, note or malformed print rejects the entire export without quoting its contents', () => {
  for (const tail of ['[Sideboard]', '[Maybe]', '[Commander{bottom}]', '[Ramp,Removal]', '[Draw] [Land]',
    '[Secret]', '[Land] Secret', '^Want,#FFFFFF^', '^Have,#zzzzzz^', '^Have,#123^', '^Have,#abcdef^ Secret',
    '(M13)', '(M13) 410 Secret', '(M13) -1', '*foil*', '# Secret', '-- Secret', '// Note Secret', 'Notes: Secret']) {
    assert.throws(() => parse('1 Island [Land]\n1 A ' + tail), error => /line 2/.test(error.message) && !/Secret/.test(error.message));
  }
});

test('unsafe syntax, links, invalid Unicode and byte or card overflows fail closed', () => {
  for (const name of ['=CODE', '@A', 'https://example.org', 'www.example.org', 'example.org/secret', '//example',
    'A\u0000', 'B\u202E', 'C\uFFFD', 'D\uD800', 'E\tA', 'F\rOther', '<Secret>', 'G'.repeat(161)]) {
    assert.throws(() => parse('1 Island [Land]\n1 ' + name));
  }
  assert.throws(() => parse('1 Island [Land]\n' + '\u00e9'.repeat(8200)), /16 KB/);
  assert.throws(() => parse('999 Island [Land]\n2 Mountain'), /1,000/);
  assert.throws(() => parse('1 A [Ramp]\n'.repeat(501)), /500/);
  assert.throws(() => parse(null));
});
