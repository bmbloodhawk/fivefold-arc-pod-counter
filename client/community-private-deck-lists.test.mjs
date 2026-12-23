import { createDeckGameNotes } from './deck-game-notes.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deckCsvBytes } from './community-deck-csv.mjs';
import { normalizePrivateDeckList } from './community-private-deck-values.mjs';
import { createPrivateDeckListsRequest, mountPrivateDeckLists, ratingSummary } from './community-private-deck-lists.mjs';

const deckId = 'deck_one', original = '1 Sol Ring', replacement = '1 Ponder\n36 Island';
const settle = () => new Promise(resolve => setImmediate(resolve));

test('canonical text preserves quantities, Commander and Deck while rejecting unsupported or malformed whole imports', () => {
  const canonical = 'Commander\n1 Norin the Wary\nDeck\n36 Mountain\n1 Fire // Ice';
  assert.equal(normalizePrivateDeckList(' commander:\r\n1x Norin   the Wary\r\nDeck\n36 Mountain\n1 Fire // Ice\n'), canonical);
  assert.equal(normalizePrivateDeckList(canonical), canonical);
  for (const bad of [' ', 'Deck', '1 Card\nDeck', '1 Card\nSideboard\n2 Forest', '1 Sol Ring\n0 Mountain',
    'https://archidekt.com/decks/1', '1 www.example.org', '1 card\u0000', '1 card\uFFFD', '1 <tag>',
    '1 Island\n1 Forest\nnot a card line', '999 Mountain\n2 Island', '1 A\n'.repeat(501),
    '1 ' + 'A'.repeat(161), ('1 ' + 'é'.repeat(100) + '\n').repeat(81)]) assert.throws(() => normalizePrivateDeckList(bad));
});

test('only guarded owner snapshots and exact idempotent list changes use the local social routes', async t => {
  const lease = { status: 'authorized', targetAccountId: 'acct_self', sessionKey: {}, uid: 'self', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  let snapshot = { deckId, revision: 0, text: null }, receipt;
  let enabled = false;
  const calls = [];
  const handle = createPrivateDeckListsRequest({
    getAccountAccess: () => lease, getAccountToken: async () => 'test', isAccountAccessCurrent: value => value === lease,
    async fetchImpl(url, options) {
      assert.ok(url.startsWith('/api/community/social/'));
      assert.equal(options.headers['x-account-target'], lease.targetAccountId);
      if (url.endsWith('/capability')) return Response.json({ enabled: true, syntheticOnly: true });
      calls.push(JSON.parse(options.body));
      if (url.endsWith('/deck-list')) {
        assert.equal(options.headers.accept, 'text/event-stream');
        const data = JSON.stringify({ targetAccountId: lease.targetAccountId, data: snapshot });
        return new Response(new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode('data: ' + data + '\n\n'));
        } }), { headers: { 'content-type': 'text/event-stream', ...(enabled ? { 'x-fivefold-rating': '1' } : {}) } });
      }
      assert.ok(url.endsWith('/set-deck-list'));
      if (!receipt) throw new Error('Lost');
      return Response.json({ targetAccountId: lease.targetAccountId, data: receipt });
    },
  }).open();
  t.after(handle.close);
  const watch = { signal: new AbortController().signal, retire() {} };
  assert.deepEqual(await handle.read({ deckId }, watch), snapshot);
  enabled = true;
  assert.deepEqual(await handle.read({ deckId }, watch), { ...snapshot, ratingAvailable: true });
  assert.throws(() => handle.read({ deckId }));
  assert.throws(() => handle.read({ deckId, name: 'private' }, watch));
  for (const patch of [{ deckId: 'deck_two' }, { text: original }, { revision: 1, text: '1x Sol Ring' }, { notes: 'private' }]) {
    snapshot = { deckId, revision: 0, text: null, ...patch };
    await assert.rejects(handle.read({ deckId }, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  const input = { deckId, revision: 0, action: 'save', text: '  1x Sol Ring\r\n' };
  assert.throws(() => handle.set({ ...input, action: 'clear' }));
  assert.throws(() => handle.set({ ...input, text: 'https://example.com' }));
  await assert.rejects(handle.set(input), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  input.text = replacement;
  receipt = { deckId, revision: 1 };
  await handle.retry();
  assert.deepEqual(calls.at(-2), calls.at(-1));
  assert.equal(calls.at(-1).text, original);
  receipt = { deckId, revision: 2 };
  assert.deepEqual(await handle.set({ action: 'clear', deckId, revision: 1 }), receipt);
  lease.profileEpoch++;
  await assert.rejects(handle.read({ deckId }, watch), { code: 'COMMUNITY_SOCIAL_STALE' });
});

async function fixture(t, history = {}) {
  await import('./deck-match-index.mjs?v=1');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const doc = { createElement(tag) {
    const handlers = {};
    return { ownerDocument: doc, tag, children: [], value: '', textContent: '', focus() {}, setAttribute() {},
      append(...items) { items.forEach(item => { item.parent = this; this.children.push(item); }); },
      replaceChildren(...items) { this.children = []; this.append(...items); },
      remove() { this.parent.children = this.parent.children.filter(el => el !== this); },
      addEventListener(event, handler) { handlers[event] = handler; }, fire(name = 'click') { return handlers[name](); },
      tree() { return [this, ...this.children.flatMap(el => el.tree())]; },
      text() { return this.tree().map(el => el.textContent).join(' '); },
      get(name) { return this.tree().find(el => el.tag === name); },
      button(name) { return this.tree().find(el => el.tag === 'button' && el.textContent === name); },
      contains(el) { return this.tree().includes(el); } };
  } };
  const root = doc.createElement('section');
  const state = { row: { deckId, text: original, revision: 1 }, watches: [], writes: [], exits: 0 };
  const handle = { ...history.handle, opened: Promise.resolve(true), isCurrent: () => !state.closed, close() { state.closed = true; },
    async read(input, watch) { assert.deepEqual(input, { deckId }); state.watches.push(watch); return { ...structuredClone(state.row), ratingAvailable: true }; },
    async set(input) {
      assert.ok(state.watches.at(-1).signal.aborted);
      state.writes.push(input);
      state.row = { deckId, revision: input.revision + 1, text: input.text ?? null };
      if (state.uncertain) throw new Error('Lost');
    },
    hasUncertain: () => state.uncertain, async retry() { state.retried = true; state.uncertain = false; },
  };
  const view = mountPrivateDeckLists({ root, handle, gameNotes: history.gameNotes, onBack: () => state.exits++, decks: [
    { deckId, name: 'One', commanderName: 'Norin', notes: 'private notes' }, { deckId: 'deck_hidden', name: 'Archived', archived: true },
  ] });
  await view.ready;
  assert.doesNotMatch(root.text(), /Archived|private notes/);
  assert.equal(state.watches.length, 0);
  root.button('Open list').fire();
  await settle();
  const tick = async () => { t.mock.timers.tick(250); await settle(); };
  const type = value => { const field = root.get('textarea'); field.value = value; field.fire('input'); };
  const file = async input => { const chooser = root.get('input'); chooser.files = [input]; await chooser.fire('change'); };
  t.after(view.close);
  return { root, view, state, tick, type, file };
}

test('manual checks recalculate locally, save only on request and confirm clearing the list', async t => {
  const { root, state, tick, type, view } = await fixture(t);
  await tick();
  assert.match(root.text(), /Matched 1 of 1/);
  type(replacement);
  assert.equal(root.button('Save list').disabled, true);
  await tick();
  assert.match(root.text(), /Matched 37 of 37.*36 front-face lands/);
  assert.equal(view.canClose(), false);
  assert.deepEqual(state.writes, []);
  root.button('Save list').fire();
  await settle();
  assert.deepEqual(state.writes, [{ deckId, revision: 1, action: 'save', text: replacement }]);
  assert.equal(view.canClose(), true);
  root.button('Clear saved list').fire();
  const stale = root.button('Confirm clear');
  root.button('Cancel').fire(); stale.fire();
  assert.equal(state.writes.length, 1);
  root.button('Clear saved list').fire(); root.button('Confirm clear').fire();
  await settle();
  assert.deepEqual(state.writes[1], { deckId, revision: 2, action: 'clear' });
  assert.equal(root.get('textarea').value, '');
});

test('invalid files and late reads cannot replace the last valid draft or send it', async t => {
  const { root, state, tick, type, file, view } = await fixture(t);
  await file({ name: 'cards.txt', size: 30, text: async () => replacement });
  root.button('Use imported list').fire();
  assert.equal(root.get('textarea').value, replacement);
  for (const bad of [{ name: 'list.xlsx', size: 12, text: () => assert.fail() },
    { name: 'bad.txt', size: 16385, text: () => assert.fail() },
    { name: 'bad.txt', size: 10, text: async () => '1 Missing unknown fixture card' },
    { name: 'bad.txt', size: 10, text: async () => '1 Ponder\nhttps://example.com' }]) {
    await file(bad); await tick();
    assert.equal(root.get('textarea').value, replacement);
    assert.match(root.text(), /File not loaded/);
    assert.equal(root.button('Save list').disabled, false);
  }
  const gate = Promise.withResolvers();
  const late = file({ name: 'old.txt', size: 12, text: () => gate.promise });
  type('2 Mountain');
  gate.resolve('3 Island'); await late;
  await tick();
  assert.equal(root.get('textarea').value, '2 Mountain');
  type('https://moxfield.com/decks/stub'); await tick();
  assert.equal(root.button('Save list').disabled, true);
  view.back();
  assert.equal(state.exits, 0);
  root.button('Discard edits').fire(); await settle();
  assert.equal(root.get('textarea').value, original);
  assert.deepEqual(state.writes, []);
});

test('retirement clears the list, prompts to compare a newer revision, and never replays a different edit', async t => {
  const { root, state, tick, type, view } = await fixture(t);
  type(replacement);
  const old = state.watches[0];
  old.retire();
  assert.equal(root.get('textarea'), undefined);
  assert.ok(old.signal.aborted);
  state.row = { deckId, revision: 2, text: '4 Plains' };
  root.button('Check saved version').fire(); await settle();
  old.retire();
  assert.match(root.text(), /Another version was saved/);
  root.button('Edit my draft').fire();
  await tick();
  assert.equal(root.get('textarea').value, replacement);
  state.uncertain = true;
  root.button('Save list').fire(); await settle();
  assert.equal(view.canClose(), false);
  root.button('Retry same action').fire(); await settle();
  assert.equal(state.retried, true);
  assert.deepEqual(state.writes, [{ deckId, revision: 2, action: 'save', text: replacement }]);
  assert.equal(view.canClose(), true);
  view.close();
  assert.ok(state.closed);
  assert.equal(root.text(), '');
});

test('private pair odds show one combined chance for overlapping pairs, then clear after edits and retirement', async t => {
  const { root, state, type, tick } = await fixture(t);
  const list = 'Commander\n1 Kess, Dissident Mage\nDeck\n96 Island\n1 Thassa’s Oracle\n1 Demonic Consultation\n1 Tainted Pact';
  type(list);
  await tick();
  const odds = () => root.tree().find(el => el.tag === 'details' && el.text().includes('combo pieces'));
  assert.match(root.text(), /Tainted Pact can stop early/);
  assert.ok(!odds().open);
  assert.match(odds().text(), /Counts commanders as available/);
  assert.match(odds().text(), /At least one recognized pair By turn 3 · 1.8% \/ By turn 6 · 3.0% \/ By turn 9 · 4.6%/);
  assert.match(odds().text(), /Shared cards count once.*cannot predict a win/);
  assert.equal(odds().text().match(/Draw both pieces/g).length, 2);
  type(list.replace('1 Tainted Pact', '1 Swamp'));
  await tick();
  assert.match(odds().text(), /Draw both pieces/);
  assert.doesNotMatch(root.text(), /At least one recognized pair|Tainted Pact can stop early/);
  type(list);
  await tick();
  state.watches.at(-1).retire();
  assert.doesNotMatch(root.text(), /At least one recognized pair|Demonic Consultation/);
  assert.deepEqual(state.writes, []);
});

const csvFile = (text = 'Quantity,Name,Set\r\n1,Ponder,private metadata\r\n36,Island,other detail') =>
  ({ name: 'cards.CSV', size: text.length, text: async () => text });

test('CSV previews the entire converted list and saves only after separate acceptance and save', async t => {
  const { root, state, tick, type, file, view } = await fixture(t);
  type('3 Forest'); await tick();
  const save = root.button('Save list');
  await file(csvFile());
  assert.equal(save.disabled, true);
  save.fire();
  assert.match(root.text(), /Review CSV import.*37 cards.*1 metadata column ignored.*37 added · 3 removed.*Nothing uploads until/s);
  assert.doesNotMatch(root.text(), /private metadata|other detail/);
  const [draft, preview] = root.tree().filter(el => el.tag === 'textarea');
  assert.equal(draft.value, '3 Forest');
  assert.equal(preview.readOnly, true);
  assert.equal(preview.value, replacement);
  const stale = root.button('Use imported list');
  root.button('Cancel').fire();
  stale.fire();
  await tick();
  assert.equal(draft.value, '3 Forest');
  assert.equal(root.button('Save list').disabled, false);
  await file(csvFile());
  view.back();
  assert.equal(root.button('Use imported list'), undefined);
  assert.equal(draft.value, '3 Forest');
  await file(csvFile());
  root.button('Use imported list').fire();
  assert.equal(draft.value, replacement);
  assert.equal(view.canClose(), false);
  assert.deepEqual(state.writes, []);
  root.button('Save list').fire();
  await settle();
  assert.deepEqual(state.writes, [{ deckId, revision: 1, action: 'save', text: replacement }]);
});

test('invalid or interrupted CSV imports leave edits intact and retired previews cannot be applied', async t => {
  const { root, state, type, file, tick, view } = await fixture(t);
  type('4 Forest');
  let read = false;
  for (const invalid of [
    { name: 'huge.csv', size: deckCsvBytes + 1, text: () => { read = true; } },
    csvFile('Quantity,Name\n1,Ponder\n0,Island'), csvFile('Quantity,Name\n1,https://example.invalid/'),
    csvFile('Quantity,Name\n1,An unknown test card xyz'),
  ]) {
    await file(invalid); await tick();
    assert.match(root.text(), /File not loaded/);
    assert.equal(root.get('textarea').value, '4 Forest');
    assert.equal(root.button('Save list').disabled, false);
  }
  assert.equal(read, false);
  const gate = Promise.withResolvers();
  const late = file({ ...csvFile(), text: () => gate.promise });
  view.back();
  gate.resolve(await csvFile().text()); await late;
  assert.equal(root.button('Use imported list'), undefined);
  await file(csvFile());
  const first = root.button('Use imported list');
  type('5 Mountain');
  first.fire();
  assert.equal(root.get('textarea').value, '5 Mountain');
  await file(csvFile());
  const last = root.button('Use imported list');
  state.watches[0].retire();
  last.fire();
  assert.equal(root.get('textarea'), undefined);
  root.button('Check saved version').fire(); await settle();
  assert.equal(root.get('textarea').value, '5 Mountain');
  assert.deepEqual(state.writes, []);
});

test('private cumulative land drops compare keeping and one conditional redraw only on eligible lists', async t => {
  const { root, state, tick, type } = await fixture(t);
  const { cards } = await import('./deck-match-index.mjs?v=1');
  const spells = Object.keys(cards).filter(name => cards[name][0] !== -1 && /^[a-z ]+$/i.test(name)).slice(0, 63);
  const list = 'Commander\n1 Kess, Dissident Mage\nDeck\n36 Island\n' + spells.map(name => '1 ' + name).join('\n');
  const odds = () => root.tree().find(el => el.tag === 'details' && el.text().includes('Land drops through turn six'));
  type(list);
  await tick();
  assert.ok(!odds().open);
  assert.match(odds().text(), /every land drop.*draw one before each drop.*2–4 lands.*fresh seven/);
  assert.match(odds().text(), /front-face lands only.*mana colors.*tapped lands.*acceleration.*extra draws.*power.*wins/);
  assert.deepEqual(odds().get('table').children.map(row => row.children.map(cell => cell.textContent).join(' ')), [
    'Turn Keep Redraw', '1 97.7% 99.4%', '2 90.6% 97.6%', '3 78.0% 87.0%',
    '4 62.1% 69.8%', '5 45.6% 50.5%', '6 31.1% 33.3%',
  ]);
  type(original);
  assert.equal(odds(), undefined);
  await tick();
  assert.equal(odds(), undefined);
  type(list);
  await tick();
  assert.ok(odds());
  state.watches.at(-1).retire();
  assert.equal(odds(), undefined);
  assert.deepEqual(state.writes, []);
});

test('a private tutor scenario keeps natural odds and disappears after removing the tutor', async t => {
  const { root, state, type, tick } = await fixture(t);
  const list = 'Commander\n1 Kess, Dissident Mage\nDeck\n96 Island\n1 Thassa’s Oracle\n1 Demonic Consultation\n1 Demonic Tutor';
  type(list);
  await tick();
  assert.match(root.text(), /Draw both pieces By turn 3 · 0.9%/);
  assert.match(root.text(), /What if each tutor.*By turn 3 · 2.6%.*Counted here · Demonic Tutor/);
  assert.match(root.text(), /regardless of mana or other costs/);
  type(list.replace('Demonic Tutor', 'Mystical Tutor'));
  await tick();
  assert.doesNotMatch(root.text(), /What if each tutor|Counted here/);
  assert.match(root.text(), /Draw both pieces By turn 3 · 0.9%/);
  assert.deepEqual(state.writes, []);
});

test('private combo report distinguishes drawing pieces from also hitting the land drops', async t => {
  const { root, state, tick, type } = await fixture(t);
  const { cards } = await import('./deck-match-index.mjs?v=1');
  const spells = Object.keys(cards).filter(name => cards[name][0] !== -1 && /^[a-z ]+$/i.test(name)).slice(0, 61);
  const list = 'Commander\n1 Kess, Dissident Mage\nDeck\n36 Island\n1 Thassa’s Oracle\n1 Demonic Consultation\n' + spells.map(name => '1 ' + name).join('\n');
  type(list);
  await tick();
  assert.match(root.text(), /Draw both pieces By turn 3 · 0.9%/);
  assert.match(root.text(), /Pair plus every land drop.*Redraw keeps hands with 2–4 lands.*Turn 3 · Keep 0\.58% · Redraw 0\.66%.*Turn 6 · Keep 0\.28% · Redraw 0\.31%/);
  assert.match(root.text(), /chance can drop.*whether you can cast the pair/);
  type(list.replace('Demonic Consultation', 'Mountain'));
  assert.doesNotMatch(root.text(), /Pair plus every land drop/);
  await tick();
  assert.doesNotMatch(root.text(), /Pair plus every land drop/);
  assert.deepEqual(state.writes, []);
});

test('TXT and DEC review preserves the active draft, shows section moves and compares accepted edits against saved rows', async t => {
  const { root, state, type, tick, file } = await fixture(t);
  const draft = '1 Sol Ring\n1 Norin the Wary\n3 Mountain';
  const incoming = 'Commander\n1 Norin the Wary\nDeck\n1 Sol Ring\n1 Mountain\n1 Mountain';
  type(draft); await tick();
  assert.match(root.text(), /Since last save · 4 added · 0 removed/);
  for (const name of ['list.txt', 'list.DEC']) {
    await file({ name, size: incoming.length, text: async () => incoming });
    assert.equal(root.get('textarea').value, draft);
    assert.match(root.text(), /Review text import.*4 cards.*Compared with current list · 1 added · 2 removed/);
    assert.match(root.text(), /Removed 1 Norin the Wary\n1 Mountain Added Commander · 1 Norin the Wary/);
    const use = root.button('Use imported list');
    root.button('Cancel').fire(); await tick();
    use.fire();
    assert.equal(root.get('textarea').value, draft);
  }
  await file({ name: 'new.txt', size: incoming.length, text: async () => incoming });
  root.button('Use imported list').fire();
  assert.equal(root.get('textarea').value, incoming);
  assert.match(root.text(), /Since last save · 3 added · 0 removed/);
  assert.deepEqual(state.writes, []);
});

test('text import warns on unknown names and avoids claiming a comparison against invalid rows', async t => {
  const { root, type, tick, file } = await fixture(t);
  type('unfinished'); await tick();
  await file({ name: 'new.txt', size: 30, text: async () => '1 Sol Ring\n3 UnknownFixture' });
  assert.match(root.text(), /Unrecognized cards · 3.*current draft has invalid lines/);
  type('1 sol ring'); await tick();
  assert.match(root.text(), /Same quantities and names/);
  assert.doesNotMatch(root.text(), /Unrecognized cards|Review text import/);
});

const annotated = '1x Krenko, Mob Boss (m13) 138 [Commander{top}]\n1x Sol Ring (cmm) 410 [Ramp]\n98x Mountain (abc) 123 [Land]';
const stripped = 'Commander\n1 Krenko, Mob Boss\nDeck\n1 Sol Ring\n98 Mountain';

test('pasted export needs review, local conversion and explicit save, even after cancel', async t => {
  const { root, state, tick, type, view } = await fixture(t);
  type(annotated); await tick();
  assert.equal(root.button('Save list').disabled, true);
  root.button('Review pasted export').fire();
  assert.match(root.text(), /100 cards.*Export details removed from 3 lines/);
  assert.equal(root.tree().find(el => el.readOnly).value, stripped);
  const stale = root.button('Use imported list');
  view.back(); await tick();
  stale.fire();
  assert.equal(root.get('textarea').value, annotated);
  root.button('Save list').fire();
  root.button('Review pasted export').fire();
  root.button('Use imported list').fire();
  assert.equal(root.get('textarea').value, stripped);
  assert.match(root.text(), /Matched 100 of 100/);
  assert.deepEqual(state.writes, []);
  root.button('Save list').fire(); await settle();
  assert.deepEqual(state.writes, [{ deckId, revision: 1, action: 'save', text: stripped }]);
});

test('decorated files preserve edits on failure and typing retires both kinds of export preview', async t => {
  const { root, state, tick, type, file } = await fixture(t);
  const load = content => file({ name: 'export.txt', size: content.length, text: async () => content });
  type('1 Ponder (LRW) 79 *F*'); await tick();
  const stale = root.button('Review pasted export');
  type(replacement); await tick();
  stale.fire();
  await load(annotated + '\n1 Island [Sideboard]'); await tick();
  assert.match(root.text(), /File not loaded/);
  assert.equal(root.get('textarea').value, replacement);
  await load(annotated);
  assert.equal(root.tree().find(el => el.readOnly).value, stripped);
  const use = root.button('Use imported list');
  type('1 Sol Ring (CMM) 410 *F* [Notes]'); await tick();
  use.fire();
  assert.equal(root.button('Save list').disabled, true);
  assert.equal(root.button('Review pasted export'), undefined);
  assert.deepEqual(state.writes, []);
});

test('private game history sends only deck and revision, rejects untrusted projections and stale targets', async t => {
  const lease = { status: 'authorized', targetAccountId: 'acct_self', sessionKey: {}, uid: 'self', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  const input = { deckId, revision: 2 }, game = { gameId: 'game_a', startedAt: 10, completedAt: 14, outcome: 'shared-win' };
  let data = { ...input, observedAt: 12 };
  const handle = createPrivateDeckListsRequest({
    getAccountAccess: () => lease, getAccountToken: async () => 'test', isAccountAccessCurrent: value => value === lease,
    async fetchImpl(url, options) {
      if (url.endsWith('/capability')) return Response.json({ enabled: true, syntheticOnly: true });
      assert.equal(options.headers['x-account-target'], lease.targetAccountId);
      assert.match(url, /\/(deck-observation|deck-results)$/);
      assert.deepEqual(JSON.parse(options.body), input);
      return Response.json({ targetAccountId: lease.targetAccountId, data });
    },
  }).open();
  t.after(handle.close);
  assert.deepEqual(await handle.observe(input), data);
  assert.throws(() => handle.observe({ ...input, text: original }));
  data = { ...input, games: [game], hasMore: false };
  assert.deepEqual(await handle.results(input), data);
  for (const games of [[{ ...game, opponent: 'other' }], [game, game], [{ ...game, completedAt: 3 }], [{ ...game, outcome: 'unknown' }]]) {
    data = { ...input, games, hasMore: true };
    await assert.rejects(handle.results(input), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  data = { ...input, revision: 3, observedAt: 22 };
  await assert.rejects(handle.observe(input), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  lease.profileEpoch++;
  await assert.rejects(handle.results(input), { code: 'COMMUNITY_SOCIAL_STALE' });
});

test('private game history requires a pregame mark and a player choice, preserves unknown versions and ignores stale replies', async t => {
  const storage = new Map(), now = Date.now() - 10000;
  const gameNotes = createDeckGameNotes({ accountId: 'acct_self', isCurrent: () => true }, { sessionStorage: {
    getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k),
  } });
  const games = [1, 2, 3].map(i => ({ gameId: 'game_' + i, startedAt: now + i, completedAt: now + i + 1, outcome: 'shared-win' }));
  let calls = 0, next;
  const { root, tick, type, state } = await fixture(t, { gameNotes, handle: {
    observe: async () => next ?? { observedAt: now + 2 },
    results: async () => { calls++; return { games, hasMore: true }; },
  } });
  await tick();
  assert.equal(calls, 0);
  async function use(name) { root.button(name).fire(); await settle(); }
  await use('Check recent results');
  assert.equal(root.button('I played revision 1'), undefined);
  assert.match(root.text(), /Shared win.*List version unknown.*latest|latest 20.*Shared win.*List version unknown/);
  await use('Mark before play');
  await use('Check recent results');
  assert.equal(root.tree().filter(el => el.textContent === 'I played revision 1').length, 1);
  await use('I played revision 1');
  assert.deepEqual(gameNotes.read(deckId, 1).gameIds, ['game_3']);
  assert.match(root.text(), /You confirmed revision 1/);
  await use('Undo confirmation');
  assert.deepEqual(gameNotes.read(deckId, 1).gameIds, []);
  await use('Clear notes for this deck');
  assert.equal(storage.size, 0);
  const gate = Promise.withResolvers();
  next = gate.promise;
  await use('Mark before play');
  type(replacement);
  gate.resolve({ observedAt: now });
  await tick();
  assert.equal(storage.size, 0);
  assert.doesNotMatch(root.text(), /Games with this deck/);
  assert.deepEqual(state.writes, []);
});

const sampleRating = { schema: 1, engine: '0.1.0', power: 68, interaction: 3, modeled: 2,
  by5: 6, by8: 17, confidence: 'partial' };

test('owner rating is a read for one revision with a strictly bounded response', async t => {
  const lease = { status: 'authorized', targetAccountId: 'acct_self', sessionKey: {}, uid: 'self', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  const input = { deckId, revision: 1 };
  let value;
  const handle = createPrivateDeckListsRequest({
    getAccountAccess: () => lease, getAccountToken: async () => 'test', isAccountAccessCurrent: value => value === lease,
    fetchImpl: async (url, options) => {
      if (url.endsWith('/capability')) return Response.json({ enabled: true, syntheticOnly: true });
      assert.equal(url, '/api/community/social/deck-rating');
      assert.deepEqual(JSON.parse(options.body), input);
      return Response.json({ targetAccountId: lease.targetAccountId, data: value });
    },
  }).open();
  t.after(handle.close);
  assert.throws(() => handle.rating({ ...input, text: original }));
  assert.throws(() => handle.rating({ ...input, revision: 0 }));
  for (const rating of [null, { schema: 1, reason: 'commander' }, sampleRating, explainedRating]) {
    value = { ...input, rating };
    assert.deepEqual(await handle.rating(input), value);
  }
  for (const patch of [{ deckId: 'deck_other' }, { revision: 2 }, { text: original },
    ...[{ explanation: { ...explainedRating.explanation, extra: true } }, { power: 101 }, { interaction: 0 }, { by5: 18 }, { by8: 102 }, { schema: 2 },
      { modeled: -1 }, { engine: '01.0.1' }, { confidence: 'certain' }, { text: original }]
      .map(change => ({ rating: { ...sampleRating, ...change } }))]) {
    value = { ...input, rating: sampleRating, ...patch };
    await assert.rejects(handle.rating(input), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
    assert.equal(handle.hasUncertain(), false);
  }
});

test('a slow rating cannot block saving or overwrite a newer rating, edits or retirement', async t => {
  const pending = [];
  const { root, state, type, tick } = await fixture(t, { handle: { rating: input => new Promise(resolve =>
    pending.push({ input, finish: rating => resolve({ ...input, rating }) })) } });
  assert.deepEqual(pending[0].input, { deckId, revision: 1 });
  type(replacement);
  await tick();
  root.button('Save list').fire();
  await settle();
  assert.deepEqual(pending[1].input, { deckId, revision: 2 });
  pending[1].finish(sampleRating);
  await settle();
  assert.match(root.text(), /Experimental rating.*Only you.*Power 68\/100.*Interaction 3\/5.*Partial confidence.*turn 5 in 6%.*turn 8 in 17%/);
  pending[0].finish({ ...sampleRating, power: 99 });
  await settle();
  assert.doesNotMatch(root.text(), /Power 99/);
  type(original);
  assert.doesNotMatch(root.text(), /Experimental rating/);
  await tick();
  type(replacement);
  assert.match(root.text(), /Power 68/);
  assert.equal(pending.length, 2);
  state.watches.at(-1).retire();
  assert.doesNotMatch(root.text(), /Power 68/);
});

test('no combo coverage is distinct from zero simulated casts and ratings never run on drafts', async t => {
  const { root, type, tick } = await fixture(t, { handle: { rating: async input => ({ ...input,
    rating: { ...sampleRating, modeled: 0, by5: 0, by8: 0, confidence: 'limited' } }) } });
  assert.match(root.text(), /Limited confidence.*No combos modeled/);
  assert.doesNotMatch(root.text(), /0% of simulations/);
  type(replacement);
  await tick();
  assert.doesNotMatch(root.text(), /Experimental rating/);
});

test('unrated saved lists explain both required rating headings without preventing editing', async t => {
  const { root, type, tick } = await fixture(t, { handle: { rating: async input => ({ ...input,
    rating: { schema: 1, reason: 'commander' } }) } });
  assert.match(root.text(), /Your list is saved.*Commander.*Deck/);
  assert.match(root.text(), /save without headings.*For a rating.*Commander.*Deck/);
  type(replacement);
  await tick();
  assert.doesNotMatch(root.text(), /Your list is saved/);
  assert.ok(root.button('Save list'));
});

test('an unavailable estimate leaves local checks and saves working', async t => {
  const { root, type, tick, state } = await fixture(t, { handle: { async rating() { throw new Error('offline'); } } });
  await tick();
  assert.doesNotMatch(root.text(), /Experimental rating|offline/);
  type(replacement);
  await tick();
  root.button('Save list').fire();
  await settle();
  assert.equal(state.writes.length, 1);
  assert.match(root.text(), /Change saved/);
});

test('delayed owner estimates cannot appear over a file preview or after an account change', async t => {
  const pending = [];
  const { root, state, file, tick } = await fixture(t, { handle: { rating: input => new Promise(resolve =>
    pending.push(() => resolve({ ...input, rating: sampleRating }))) } });
  await file({ name: 'other.txt', size: replacement.length, text: async () => replacement });
  pending[0]();
  await settle();
  assert.match(root.text(), /Review text import/);
  assert.doesNotMatch(root.text(), /Experimental rating/);
  root.button('Cancel').fire();
  await tick();
  assert.match(root.text(), /Power 68/);
  state.watches.at(-1).retire();
  root.button('Check saved version').fire();
  await settle();
  state.closed = true;
  pending[1]();
  await settle();
  assert.equal(root.children.length, 0);
});

const explainedRating = { ...sampleRating, explanation: {
  votes: [3, 5, 4, 4, 4], mana4: 40, support: 9, eligibleTutors: 3, disruption: [2, 5, 1, 0],
  pairs: [['Demonic Consultation', "Thassa's Oracle"], ['Tainted Pact', "Thassa's Oracle"]],
  points: [52.5, 4, 4.5, 3.75, 3.25],
} };

test('owner explanation uses native disclosure, stored evidence and no new request, then retires with its source', async t => {
  let calls = 0;
  const { root, state, type } = await fixture(t, { handle: { rating: async input => {
    calls++;
    return { ...input, rating: explainedRating };
  } } });
  const details = root.get('details');
  assert.equal(details.children[0].tag, 'summary');
  assert.equal(details.children[0].textContent, 'Why this rating?');
  assert.ok(!details.open);
  assert.equal(details.children[1].children[0].textContent, ratingSummary(explainedRating));
  details.open = true;
  assert.match(details.text(), /Strongest grade.*Mana base 5\/5.*Lowest grade.*Game Changers 3\/5/);
  assert.match(details.text(), /Deck structure 52.5\/70.*Acceleration 4\/10.*Combo access 4.5\/10.*Commander support 3.8\/5.*Strategy 3.3\/5/);
  assert.match(details.text(), /turn 4 in 40%.*turn 5 in 6%.*turn 8 in 17%.*does not guarantee a win/);
  assert.match(details.text(), /commander themes 9.*Demonic Consultation \+ Thassa's Oracle.*Tainted Pact.*Eligible tutors 3/);
  assert.match(details.text(), /Interaction is rated separately.*Counterspells 2.*Spot removal 5.*Sweepers 1.*Denial 0/);
  type(replacement);
  assert.doesNotMatch(root.text(), /Why this rating|Demonic Consultation/);
  type(original);
  assert.ok(root.get('details'));
  assert.equal(calls, 1);
  state.watches[0].retire();
  assert.doesNotMatch(root.text(), /Why this rating|Demonic Consultation/);
});

test('explained lists without modeled pairs keep mana evidence and avoid fabricated zero-speed odds', async t => {
  const rating = { ...sampleRating, modeled: 0, power: 42, by5: 0, by8: 0,
    explanation: { ...explainedRating.explanation, votes: [3, 3, 3, 3, 3], pairs: [], eligibleTutors: 0,
      points: [35, 4, 0, 2, 1] } };
  const { root } = await fixture(t, { handle: { rating: async input => ({ ...input, rating }) } });
  assert.match(root.text(), /Combo speed unknown.*All five structure grades are 3\/5.*turn 4 in 40%.*No combos modeled/);
  assert.doesNotMatch(root.text(), /turn 5 in|turn 8 in|Strongest grade/);
});

test('rating summary distinguishes grade evidence, incomplete coverage and rounded simulations', () => {
  for (const absent of [null, { schema: 1, reason: 'size' }, sampleRating]) assert.equal(ratingSummary(absent), '');
  const summary = (votes, overrides = {}, changes = {}) => ratingSummary({ ...explainedRating, ...changes,
    explanation: { ...explainedRating.explanation, votes, ...overrides } });
  assert.match(ratingSummary(explainedRating), /mana base scores well.*Three cards can search.*at least one combo/);
  assert.match(summary([1, 5, 4, 1, 5]), /mana base.*less certain about how your deck can win/);
  assert.match(summary([2, 3, 2, 3, 5]), /cost less mana.*relatively few cards that search/);
  assert.match(summary([3, 3, 3, 3, 3], {}, { modeled: 0 }), /9 cards.*themes/);
  assert.match(summary([2, 2, 2, 2, 2], { support: 0, mana4: 0, eligibleTutors: 0 }, { by8: 0 }),
    /five mana.*less than 1%.*turn 8.*less than 1%/);
  assert.doesNotMatch(summary([1, 1, 1, 1, 1], { support: 0 }, { modeled: 0 }), /strength|combo|turn 8|can search/i);
  assert.equal(summary([3, 5, 4, 3, 2], { eligibleTutors: 4 }, { modeled: 1 }),
    'Your mana base scores well, but your spells tend to cost more mana. Four cards can search for a piece of the combo we tested.');
  assert.match(summary([3, 5, 4, 3, 2], { eligibleTutors: 1 }), /One card can search/);
});
