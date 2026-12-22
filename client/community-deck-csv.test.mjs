import test from 'node:test';
import assert from 'node:assert/strict';
import { deckCsvBytes, parseDeckCsv } from './community-deck-csv.mjs';

test('BOM, CRLF, escaped quotes and commas round trip without leaking metadata', () => {
  const csv = '\uFEFF"Card Name",Qty,Commander,Board,Notes,Price\r\n'
    + 'Island,32,NO,Mainboard,"secret\r\nprivate",12\r\n'
    + '"Krenko, Mob Boss",1,Yes,Commander,"rare, red",99\r\n'
    + '"A ""quoted"" card",2,false,Deck,,\r\n'
    + 'Fire // Ice,1,0,Main Board,,\r\n';
  assert.deepEqual(parseDeckCsv(csv), {
    text: 'Commander\n1 Krenko, Mob Boss\nDeck\n32 Island\n2 A "quoted" card\n1 Fire // Ice',
    cardCount: 36, ignoredColumns: 2,
  });
});

test('supported header aliases and section markers preserve all rows within each group', () => {
  assert.deepEqual(parseDeckCsv(' Quantity , NAME \n 1 , Sol  Ring \n2,Island\n3,Island'),
    { text: '1 Sol Ring\n2 Island\n3 Island', cardCount: 6, ignoredColumns: 0 });
  assert.equal(parseDeckCsv('count,name,section\n2,Island,main\n1,A,command zone').text, 'Commander\n1 A\nDeck\n2 Island');
  assert.equal(parseDeckCsv('name,qty,commander\nA,1,true\nB,1,1').text, 'Commander\n1 A\n1 B');
  assert.equal(parseDeckCsv('Name,Qty,Commander\nSol Ring,1,no').text, '1 Sol Ring');
});

test('missing, duplicate, ambiguous or unsupported section headers reject the entire file', () => {
  for (const csv of ['', 'Quantity,Name\n', 'Quantity,Price\n1,23', 'Set,Notes\nA,B', 'Name\nSol Ring',
    'qty,name,\n1,A,B', 'name,qty,price,Price\nA,1,2,3', 'qty,Name,Board,Section\n1,A,Deck,Deck']) {
    assert.throws(() => parseDeckCsv(csv));
  }
  for (const header of ['Name', 'Card Name', 'qty', 'Count', 'Board Type', 'Sideboard', 'Maybeboard',
    'Category', 'Categories', 'Is Commander', 'CardName', 'Companion', 'Deck Section', 'Copies', 'CommandZone', 'Card Quantity', 'IsMainDeck']) {
    assert.throws(() => parseDeckCsv('Quantity,Name,' + header + '\n1,Sol Ring,1'));
  }
});

test('conflicting, missing or unsupported section choices never silently become main deck cards', () => {
  for (const pair of ['yes,Deck', 'false,Commander', '1,Main', '0,Command Zone', 'unknown,Deck',
    ',Main', 'no,', 'no,Sideboard', 'no,Considering', 'no,Tokens', 'no,Companion']) {
    assert.throws(() => parseDeckCsv('Qty,Name,Commander,Board\n1,Island,no,Main\n1,A,' + pair));
  }
});

test('a single malformed or truncated record rejects the file without exposing column contents', () => {
  for (const bad of ['1', '1,Secret', '1,Secret,Notes,Extra', '1,,Notes', '1,"Secret,Notes', '1,Se"cret,Notes',
    '1,"Secret"x,Notes', '1,Secret,"Notes" ', '1,Secret,"Notes', '1,"Secret\n2 Island",Notes', '1,Secret\r,Notes',
    '0,Secret,Notes', '1x,Secret,Notes', '1.2,Secret,Notes', '-1,Secret,Notes', '\n1,Secret,Notes']) {
    assert.throws(() => parseDeckCsv('Qty,Name,Notes\n1,A,\n' + bad),
      error => !/Secret|Notes/.test(error.message));
  }
});

test('formula-like names, links and invalid characters are rejected before saving', () => {
  for (const name of ['=SUM(A1)', ' +cmd', '-cmd', '@A', '\t=cmd', 'https://example.org', 'www.example.org', '//example',
    'example.org/x', 'A\u0000', 'A\uFFFD', 'A\u202e', 'A [private]', 'A'.repeat(161)]) {
    assert.throws(() => parseDeckCsv('Quantity,Name\n1,"' + name + '"'));
  }
});

test('byte cap includes ignored fields and the normalized private deck limits still apply', () => {
  assert.equal(deckCsvBytes, 131072);
  const start = 'qty,name,notes\n1,A,';
  const exact = start + 'a'.repeat(deckCsvBytes - start.length);
  assert.equal(parseDeckCsv(exact).text, '1 A');
  assert.throws(() => parseDeckCsv(exact.slice(1) + '\u00e9'), /128 KB/);
  assert.throws(() => parseDeckCsv('qty,name\n999,A\n2,B'));
  assert.throws(() => parseDeckCsv('qty,name\n' + '1,A\n'.repeat(501)));
  assert.throws(() => parseDeckCsv('qty,name\n' + ('1,' + 'a'.repeat(160) + '\n').repeat(105)));
});
