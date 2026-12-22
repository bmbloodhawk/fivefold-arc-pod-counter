import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlannedDecksRequest, mountPlannedDecks } from './pod-planned-decks.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const target = { podId: 'pod_local', postId: 'plan_' + 'a'.repeat(64) };
const proof = { token: 'b'.repeat(64), revision: 4 };
const deck = { commander: 'Krenko', bracket: 3, pace: 8, earliest: 6, consistency: 'medium', combo: 'none', disruption: [] };
const second = { ...deck, commander: 'Tatyova' };
const snapshot = { ...proof, own: null, others: [deck, second], unknown: 1 };
const saved = { ...target, ...proof, deck };
const alternatives = [{ commander: 'Private option', deckId: 'deck_hidden', matching: { ...deck, minimum: 1, skill: 5, text: 'private' } }];

function harness(t) {
  const state = { receipts: [], streams: [], response: snapshot };
  const lease = { status: 'authorized', targetAccountId: 'acct_owner', sessionKey: {}, uid: 'self', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  const handle = createPlannedDecksRequest({
    getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'test',
    async fetchImpl(url, options) {
      assert.equal(options.cache, 'no-store');
      assert.equal(options.headers['x-account-target'], lease.targetAccountId);
      if (url.endsWith('/capability')) return Response.json({ enabled: true, syntheticOnly: true });
      const request = JSON.parse(options.body);
      const envelope = data => ({ targetAccountId: lease.targetAccountId, data });
      if (url.endsWith('/planned-decks')) {
        state.read = request;
        assert.equal(options.headers.accept, 'text/event-stream');
        if (state.plain) return Response.json(envelope(state.response));
        const stream = new ReadableStream({ start(controller) {
          state.streams.push({ controller, signal: options.signal });
          controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(envelope(state.response)) + '\n\n'));
        } });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      assert.ok(url.endsWith('/planned-deck'));
      state.receipts.push(request);
      if (state.lost) throw new Error('Lost acknowledgement');
      return Response.json(envelope({ saved: true }));
    },
  }).open();
  t.after(handle.close);
  return { state, handle, watch: { signal: new AbortController().signal, retire() {} } };
}

test('guarded planned deck responses and submissions reject unscoped, oversized or private data', async t => {
  const { state, handle, watch } = harness(t);
  assert.throws(() => handle.read(target));
  assert.throws(() => handle.read({ ...target, mine: true }, watch));
  assert.throws(() => handle.read({ ...target, postId: 'plan_bad' }, watch));
  assert.deepEqual(await handle.read(target, watch), snapshot);
  for (const patch of [{ unknown: 31 }, { revision: -1 }, { own: { ...deck, skill: 4 } },
    { others: [{ ...deck, disruptionLevel: 'high' }] },
    { others: [{ ...deck, playstyle: 'invalid' }] },
    { others: [{ ...deck, cardList: 'private' }] }, { author: 'private' }, { token: null }]) {
    state.response = { ...snapshot, ...patch };
    await assert.rejects(handle.read(target, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  for (const declarations of [[saved, saved], [{ ...saved, revision: 0 }], [{ ...saved, memberId: 'hidden' }]]) {
    state.response = { declarations };
    await assert.rejects(handle.read({ mine: true }, watch));
  }
  state.plain = true;
  state.response = snapshot;
  await assert.rejects(handle.read(target, watch));
  for (const patch of [{ deck: { ...deck, name: 'bad' } }, { deck: { ...deck, earliest: 12 } },
    { deck: { ...deck, disruptionLevel: 3 } },
    { deck: { ...deck, playstyle: ['aggro'] } },
    { token: null }, { memberId: 'member_other' }]) assert.throws(() => handle.update({ ...saved, ...patch }));
  assert.deepEqual(state.receipts, []);
});

async function screen(t, response = snapshot, options = {}) {
  const { handle, state } = harness(t);
  state.response = response;
  const doc = { createElement(tag) {
    const listeners = {};
    return { ownerDocument: doc, tag, children: [], value: '', textContent: '', focus() {}, setAttribute() {},
      append(...rows) { for (const row of rows) { row.parent = this; this.children.push(row); } },
      replaceChildren(...rows) { this.children = []; this.append(...rows); },
      remove() { this.parent.children = this.parent.children.filter(el => el !== this); },
      addEventListener(type, fn) { listeners[type] = fn; },
      fire(type = 'click') { listeners[type]({ preventDefault() {} }); },
      tree() { return [this, ...this.children.flatMap(el => el.tree())]; },
      contains(el) { return this.tree().includes(el); },
      text() { return this.tree().map(el => el.textContent).join(' '); },
      button(name) { return this.tree().find(el => el.tag === 'button' && el.textContent === name); },
      field(name) { return this.tree().find(el => el.tag === 'label' && el.textContent === name).children[0]; },
      set(name, value) { const input = this.field(name); input.value = value; input.fire(input.tag === 'input' ? 'input' : 'change'); },
      submit() { this.tree().find(el => el.tag === 'form').fire('submit'); },
    };
  } };
  const root = doc.createElement('div');
  root.append(doc.createElement('aside'));
  const view = mountPlannedDecks({ root, handle, ...target, ...options });
  t.after(view.close);
  await view.ready;
  return { state, view, root };
}

test('the full meetup counts every pair, including unknowns, and only suggests a private alternative to its owner', async t => {
  const { root, state } = await screen(t, { ...snapshot, own: { ...deck, bracket: 5 } }, { deckChoices: alternatives });
  assert.match(root.text(), /Likely power gap/);
  assert.match(root.text(), /Plans not shared · 1/);
  assert.match(root.text(), /3 pairings need missing plans/);
  assert.match(root.text(), /Deck comparisons · 3/);
  assert.match(root.text(), /Consider Private option/);
  assert.doesNotMatch(root.text(), /deck_hidden|skill|minimum/);
  const pairs = root.tree().filter(el => el.tag === 'details' && el.children[0].textContent !== 'Opponent preferences');
  assert.equal(pairs.length, 3);
  pairs[2].open = true; pairs[2].fire('toggle');
  assert.match(pairs[2].text(), /Deck 1 3, Deck 2 3/);
  assert.deepEqual(state.receipts, []);
  root.field('Copy a summary').value = '0'; root.button('Copy to draft').fire();
  root.submit();
  assert.match(root.text(), /confirmed Pod members/);
  assert.equal(state.receipts.length, 0);
  root.button('Share my plan').fire(); await settle();
  assert.deepEqual(state.receipts, [{ ...saved, deck: { ...deck, commander: 'Private option' } }]);
  assert.equal(state.streams[0].signal.aborted, true);
});

test('private opponent preferences flag known decks without a viewer plan, never hide seats or send a change', async t => {
  const others = [{ ...deck, earliest: 3, disruptionLevel: 'heavy', combo: 'supported', disruption: ['stax'] },
    { ...second, combo: 'incidental', disruption: ['resource-denial'] }];
  const { root, state, view } = await screen(t, { ...snapshot, others });
  const field = root.field('Earlier threats');
  assert.equal(root.field('Earliest acceptable threat').value, '4');
  assert.match(root.text(), /Earlier threats · Deck 1 · Krenko \(turn 3\)/);
  assert.doesNotMatch(root.text(), /Outside your preferences|Categories you enjoy|Deck range|Player experience/);
  root.set('Earlier threats', 'avoid');
  assert.match(root.text(), /Outside your preferences · Deck 1 · Krenko/);
  root.set('Earliest acceptable threat', '3');
  assert.doesNotMatch(root.text(), /Outside your preferences/);
  root.set('Maximum disruption', 'moderate');
  assert.match(root.text(), /Outside your preferences · Deck 1 · Krenko/);
  root.set('Maximum disruption', 'any');
  root.set('Infinite combos', 'avoid-easy');
  assert.match(root.text(), /Outside your preferences · Deck 1 · Krenko/);
  assert.doesNotMatch(root.text(), /Krenko, Deck 2/);
  root.set('Infinite combos', 'avoid-all');
  assert.match(root.text(), /Krenko, Deck 2 · Tatyova/);
  root.set('Infinite combos', 'allow');
  root.set('Resource denial', 'avoid');
  assert.match(root.text(), /Outside your preferences · Deck 2 · Tatyova/);
  assert.match(root.text(), /Deck comparisons · 1/);
  assert.match(root.text(), /Plans not shared · 2/);
  assert.equal(field, root.field('Earlier threats'));
  assert.equal(state.streams.length, 1);
  assert.deepEqual(state.receipts, []);
  assert.equal(view.hasDrafts(), false);
  view.close();
  field.fire('change');
  assert.equal(root.text().trim(), '');
  const fresh = await screen(t, { ...snapshot, others });
  assert.equal(fresh.root.field('Resource denial').value, 'tolerate');
  assert.equal(fresh.root.field('Earlier threats').value, 'warn');
});

test('meetup Enjoy highlights only declared categories before choosing a deck and never overrides Avoid', async t => {
  const others = [{ ...deck, disruption: ['chaos', 'control', 'stax'] }, second];
  const { root, state, view } = await screen(t, { ...snapshot, others });
  for (const title of ['Chaos', 'Control', 'Stax', 'Resource denial']) {
    assert.deepEqual(root.field(title).children.map(option => option.value), ['tolerate', 'enjoy', 'avoid']);
    assert.equal(root.field(title).value, 'tolerate');
  }
  root.set('Chaos', 'enjoy');
  root.set('Control', 'enjoy');
  const highlights = root.tree().find(el => el.textContent.startsWith('Categories you enjoy'));
  assert.equal(highlights.textContent, 'Categories you enjoy · Deck 1 · Krenko (Chaos, Control)');
  assert.match(root.text(), /Ask about missing details · Deck 2 · Tatyova \(disruption categories\)/);
  assert.match(root.text(), /Plans not shared · 2/);
  assert.doesNotMatch(root.text(), /Outside your preferences/);
  root.set('Stax', 'avoid');
  assert.match(root.text(), /Outside your preferences · Deck 1 · Krenko/);
  assert.doesNotMatch(root.text(), /disruption categories, disruption categories/);
  assert.equal(highlights.textContent, 'Categories you enjoy · Deck 1 · Krenko (Chaos, Control)');
  root.set('Chaos', 'tolerate');
  root.set('Control', 'tolerate');
  assert.equal(highlights.hidden, true);
  assert.equal(highlights.textContent, '');
  assert.equal(view.hasDrafts(), false);
  assert.equal(state.streams.length, 1);
  assert.deepEqual(state.receipts, []);
});

test('meetup Enjoy stays private in pair details and candidate previews and clears on a new visit', async t => {
  const table = { ...snapshot, own: deck, others: [{ ...second, disruption: ['resource-denial'] }], unknown: 0 };
  const { root, state, view } = await screen(t, table, { deckChoices: alternatives });
  const pair = root.tree().find(el => el.tag === 'details' && el.children[0].textContent.includes(' and '));
  pair.open = true; pair.fire('toggle');
  root.set('Copy a summary', '0');
  const initial = pair.children[0].textContent;
  root.set('Resource denial', 'enjoy');
  assert.equal(pair.children[0].textContent, initial);
  assert.match(root.text(), /Categories you enjoy · Deck 1 · Tatyova \(Resource denial\)/);
  assert.equal(root.text().match(/You enjoy this\./g)?.length, 2);
  assert.doesNotMatch(root.text(), /The other player enjoys this|Outside your preferences/);
  assert.deepEqual(state.receipts, []);
  root.button('Edit my plan').fire(); root.submit();
  root.button('Share my plan').fire(); await settle();
  assert.deepEqual(state.receipts, [saved]);
  view.close();
  const fresh = await screen(t, table);
  assert.equal(fresh.root.field('Resource denial').value, 'tolerate');
  assert.doesNotMatch(fresh.root.text(), /Categories you enjoy/);
});

test('missing opponent details prompt a question before sharing a plan, without implying a conflict', async t => {
  const others = [deck, { ...second, disruptionLevel: 'light', disruption: ['control'] }];
  const { root, state } = await screen(t, { ...snapshot, others });
  const field = root.field('Stax');
  assert.doesNotMatch(root.text(), /Ask about missing details/);
  root.set('Stax', 'avoid');
  root.set('Maximum disruption', 'light');
  const notice = root.tree().find(el => el.textContent.startsWith('Ask about missing details'));
  assert.match(notice.textContent, /Deck 1 · Krenko \(overall disruption, disruption categories\)/);
  assert.doesNotMatch(notice.textContent, /Deck 2|Tatyova/);
  assert.doesNotMatch(root.text(), /Outside your preferences/);
  root.set('Stax', 'tolerate');
  assert.match(notice.textContent, /Krenko \(overall disruption\)/);
  root.set('Maximum disruption', 'any');
  assert.equal(notice.hidden, true);
  assert.equal(notice.textContent, '');
  assert.equal(root.field('Stax'), field);
  assert.equal(state.streams.length, 1);
  assert.deepEqual(state.receipts, []);
});

test('unknown timing and combo details remain distinct from confirmed conflicts at a planned table', async t => {
  const others = [{ ...deck, earliest: 0, combo: 'unknown' }, { ...second, combo: 'supported' }];
  const { root, state } = await screen(t, { ...snapshot, own: deck, others });
  assert.match(root.text(), /Ask about missing details · Deck 1 · Krenko \(earliest threat\)/);
  root.set('Infinite combos', 'avoid-all');
  assert.match(root.text(), /Deck 1 · Krenko \(earliest threat, infinite combos\)/);
  assert.match(root.text(), /Outside your preferences · Deck 2 · Tatyova/);
  assert.deepEqual(state.receipts, []);
});

test('viewer-only updates preserve expanded comparisons and private selection and distinguish power gaps', async t => {
  const others = [{ ...deck, disruption: ['control'] }, second];
  const { root, state } = await screen(t, { ...snapshot, own: { ...deck, bracket: 5 }, others, unknown: 0 }, { deckChoices: alternatives });
  const copy = root.field('Copy a summary');
  root.set('Copy a summary', '0');
  const pairs = root.tree().filter(el => el.tag === 'details' && el.children[0].textContent.includes(' and '));
  for (const pair of pairs) { pair.open = true; pair.fire('toggle'); }
  const peerText = pairs[2].text();
  assert.doesNotMatch(root.text(), /Outside your preferences/);
  root.set('Control', 'avoid');
  assert.match(root.text(), /Outside your preferences · Deck 1 · Krenko/);
  assert.match(pairs[0].text(), /Deck 1 uses control, which is on the avoid list/);
  assert.equal(pairs[2].text(), peerText);
  assert.match(root.text(), /Consider Private option · Talk first/);
  root.set('Control', 'tolerate');
  assert.doesNotMatch(root.text(), /Outside your preferences|on the avoid list/);
  assert.match(root.text(), /Consider Private option · Good fit/);
  assert.ok(pairs.every(pair => root.contains(pair) && pair.open));
  assert.equal(root.field('Copy a summary'), copy);
  assert.equal(copy.value, '0');
  assert.deepEqual(state.receipts, []);
  assert.equal(state.streams.length, 1);
});

test('manual plan validates timing, keeps editing separate from consent, retries exactly and confirms withdrawal', async t => {
  const { root, state, view } = await screen(t, snapshot, { loadChoices: async () => { throw new Error('unavailable'); } });
  root.button('Add my plan').fire();
  assert.equal(root.field('Overall disruption').value, '');
  assert.equal(root.field('Playstyle').value, '');
  assert.equal(view.canClose(), false);
  root.set('Commander', ' Krenko ');
  root.set('Usual win threat', '8');
  root.set('Earliest possible threat', '9');
  root.submit();
  assert.match(root.text(), /cannot follow/);
  root.set('Earliest possible threat', '6');
  root.set('Commander bracket', '3');
  root.set('Consistency', 'medium'); root.set('Infinite combo plan', 'none');
  root.submit();
  const stale = root.button('Share my plan');
  view.back();
  stale.fire();
  assert.equal(root.field('Commander').value, 'Krenko');
  assert.deepEqual(state.receipts, []);
  root.submit();
  state.lost = true;
  root.button('Share my plan').fire(); await settle();
  assert.equal(view.canClose(), false);
  state.lost = false;
  state.response = { ...snapshot, own: deck, revision: 5 };
  root.button('Retry same change').fire(); await settle();
  assert.deepEqual(state.receipts, [saved, saved]);
  root.button('Withdraw my plan').fire();
  assert.equal(state.receipts.length, 2);
  root.button('Confirm withdrawal').fire(); await settle();
  assert.deepEqual(state.receipts[2], { ...saved, revision: 5, deck: null });
});

test('library retirement removes copied suggestions independently, meetup retirement removes the entire private panel', async t => {
  let local;
  const { root, view, state } = await screen(t, snapshot, { loadChoices: async watch => { local = watch; return alternatives; } });
  await settle();
  root.field('Copy a summary').value = '0'; root.button('Copy to draft').fire();
  root.submit();
  const stale = root.button('Share my plan');
  local.retire();
  assert.doesNotMatch(root.text(), /Private option/);
  assert.match(root.text(), /Tatyova/);
  stale.fire();
  root.button('Add my plan').fire();
  root.set('Commander', 'Draft');
  view.back(); root.button('Keep editing').fire();
  assert.equal(root.field('Commander').value, 'Draft');
  root.submit();
  const confirm = root.button('Share my plan');
  state.streams.at(-1).controller.close(); await settle();
  confirm.fire();
  assert.deepEqual(state.receipts, []);
  assert.doesNotMatch(root.text(), /Draft|Krenko|Tatyova/);
  assert.equal(view.hasDrafts(), false);
  view.close();
  assert.equal(root.children.length, 1);
});

test('owner can withdraw a prior declaration using only its saved proof without loading the meetup or library', async t => {
  let loaded = false;
  const { root, state, view } = await screen(t, { declarations: [saved] }, { mine: true, loadChoices: () => { loaded = true; } });
  assert.deepEqual(state.read, { mine: true });
  assert.equal(loaded, false);
  assert.match(root.text(), /Krenko.*AAAA-AAAA-AAAA/);
  assert.doesNotMatch(root.text(), /pod_local|plan_|Share my plan/);
  root.button('Withdraw plan').fire();
  view.back();
  assert.equal(state.receipts.length, 0);
  root.button('Withdraw plan').fire();
  state.response = { declarations: [] };
  root.button('Confirm withdrawal').fire(); await settle();
  assert.deepEqual(state.receipts, [{ ...saved, deck: null }]);
  assert.match(root.text(), /no saved plans/);
});
const listSource = { deckId: 'deck_secret', revision: 7 };

test('same-commander choices identify the exact suggested option and preview it without creating a draft', async t => {
  const table = { ...snapshot, own: { ...deck, bracket: 5 }, unknown: 0 };
  const deckChoices = [
    { commander: 'Blue', matching: { ...deck, bracket: 5, pace: 5, earliest: 3 } },
    { commander: 'Blue', matching: deck, listSource },
    { commander: 'Blue', matching: { ...deck, bracket: 5, pace: 0, earliest: 0 } },
  ];
  const { root, state, view } = await screen(t, table, { deckChoices });
  const picker = root.field('Copy a summary');
  const labels = picker.children.slice(1).map(el => el.textContent);
  assert.deepEqual(labels, [
    '1. Blue · Bracket 5 · Usual threat Turn 5 · Earliest Turn 3',
    '2. Blue · Bracket 3 · Usual threat Turn 8 · Earliest Turn 6',
    '3. Blue · Bracket 5 · Usual threat Unknown · Earliest Unknown',
  ]);
  assert.ok(root.text().includes('Consider ' + labels[1] + ' · Good fit'));
  assert.equal(picker.value, '');
  root.button('Preview suggested deck').fire();
  assert.equal(picker.value, '1');
  assert.match(root.text(), /Sharing this summary links it.*With this deck · Good fit/);
  assert.doesNotMatch(root.text(), /deck_secret|Share my plan/);
  assert.equal(view.hasDrafts(), false);
  assert.equal(view.canClose(), true);
  assert.deepEqual(state.receipts, []);
  root.button('Copy to draft').fire();
  assert.equal(view.hasDrafts(), true);
  assert.equal(root.field('Commander bracket').value, '3');
  assert.deepEqual(state.receipts, []);
});

test('stale suggestion controls cannot replace manual previews after preference or library changes', async t => {
  const table = { ...snapshot, own: { ...deck, bracket: 5 }, others: [{ ...deck, disruption: ['control'] }, second], unknown: 0 };
  let local;
  const { root, state, view } = await screen(t, table, { loadChoices: async watch => {
    local = watch;
    return [{ commander: 'Blue', matching: table.own }, { commander: 'Blue', matching: deck }];
  } });
  const first = root.button('Preview suggested deck');
  root.set('Copy a summary', '0');
  root.set('Control', 'avoid');
  first.fire();
  assert.equal(root.field('Copy a summary').value, '0');
  const fresh = root.button('Preview suggested deck'), copy = root.button('Copy to draft');
  fresh.fire();
  assert.equal(root.field('Copy a summary').value, '1');
  assert.match(root.text(), /With this deck · Talk first/);
  local.retire(); fresh.fire(); copy.fire();
  assert.doesNotMatch(root.text(), /Blue|With this deck|Preview suggested deck/);
  assert.equal(view.hasDrafts(), false);
  assert.deepEqual(state.receipts, []);
});

test('a linked private bracket hint lowers local fit without changing the declaration or exposing the hint', async t => {
  const linked = { ...alternatives[0], minimum: 5, listSource };
  const table = { ...snapshot, own: { ...deck, bracket: 5 }, unknown: 0 };
  const { root, state } = await screen(t, table, { deckChoices: [linked] });
  assert.match(root.text(), /Consider Private option · Talk first.*Only you · Your private list suggests bracket 5 or higher/);
  root.set('Copy a summary', '0');
  assert.match(root.text(), /suggests bracket 5[^·]+Sharing this summary links it/);
  root.button('Copy to draft').fire();
  assert.match(root.text(), /Only you · Your private list suggests bracket 5/);
  assert.equal(root.field('Commander bracket').value, '3');
  root.submit();
  assert.match(root.text(), /Only you · Your private list suggests bracket 5/);
  assert.match(root.text(), /Bracket 3 · Usual threat/);
  root.button('Share my plan').fire(); await settle();
  assert.deepEqual(state.receipts, [{ ...saved, deck: { ...deck, commander: linked.commander }, listSource }]);
  const other = { ...alternatives[0], commander: 'Closer plan' };
  const ranked = await screen(t, table, { deckChoices: [linked, other] });
  assert.match(ranked.root.text(), /Consider Closer plan · Good fit/);
  assert.doesNotMatch(ranked.root.text(), /suggests bracket/);
});

test('only a linked choice with a recognized numeric hint gets a private estimate, never a same-commander plan', async t => {
  const linked = { ...alternatives[0], commander: deck.commander, listSource, matching: { ...deck, minimum: 5 } };
  const deckChoices = [3, 4, 2, 6, '4', undefined].map(minimum => ({ ...linked, minimum }));
  deckChoices.push({ commander: deck.commander, matching: deck, minimum: 5 });
  const { root } = await screen(t, { ...snapshot, own: deck, ownLinked: true }, { deckChoices });
  for (const [index, choice] of deckChoices.entries()) {
    root.set('Copy a summary', String(index));
    if (index < 2) assert.match(root.text(), new RegExp('suggests bracket ' + choice.minimum));
    else assert.doesNotMatch(root.text(), /suggests bracket/);
  }
  root.set('Copy a summary', '0');
  root.button('Edit my plan').fire();
  assert.doesNotMatch(root.text(), /suggests bracket/);
});

test('an optional disruption estimate can be changed or cleared independently of categories', async t => {
  const own = { ...deck, disruptionLevel: 'moderate', disruption: ['control'] };
  const { root, state } = await screen(t, { ...snapshot, own, others: [{ ...second, disruptionLevel: 'heavy' }] });
  assert.match(root.text(), /Overall disruption Moderate/);
  assert.match(root.text(), /Overall disruption Heavy/);
  root.button('Edit my plan').fire();
  assert.equal(root.field('Overall disruption').value, 'moderate');
  root.set('Overall disruption', 'light');
  root.submit();
  assert.match(root.text(), /Overall disruption Light/);
  root.button('Keep editing').fire();
  root.set('Overall disruption', '');
  root.submit();
  root.button('Share my plan').fire(); await settle();
  assert.deepEqual(state.receipts, [{ ...saved, deck: { ...deck, disruption: ['control'] } }]);
});

test('playstyle can be edited and cleared while retaining disruption and an existing private link', async t => {
  const own = { ...deck, playstyle: 'midrange', disruptionLevel: 'moderate' };
  const { root, state } = await screen(t, { ...snapshot, own, ownLinked: true, others: [{ ...second, playstyle: 'aggro' }] });
  assert.match(root.text(), /Playstyle Aggro/);
  root.button('Edit my plan').fire();
  assert.equal(root.field('Playstyle').value, 'midrange');
  root.set('Playstyle', 'aggro');
  root.submit();
  assert.match(root.text(), /Playstyle Aggro/);
  root.button('Keep editing').fire();
  root.set('Playstyle', '');
  root.submit();
  assert.match(root.text(), /Playstyle unspecified/);
  root.button('Share my plan').fire(); await settle();
  assert.deepEqual(state.receipts, [{ ...saved, deck: { ...deck, disruptionLevel: 'moderate' } }]);
});

test('only explicit saved-list copies submit the exact private reference separately from the reviewed deck', async t => {
  const traits = { disruptionLevel: 'light', playstyle: 'midrange' };
  const choice = { ...alternatives[0], matching: { ...alternatives[0].matching, ...traits }, listSource: { ...listSource } };
  const { root, state } = await screen(t, snapshot, { loadChoices: async () => [choice] });
  await settle();
  root.set('Copy a summary', '0');
  assert.match(root.text(), /Changing or clearing.*removes this plan from comparisons/);
  root.button('Copy to draft').fire();
  assert.doesNotMatch(root.text(), /deck_secret|deck_hidden/);
  choice.listSource.revision++;
  assert.equal(root.field('Overall disruption').value, 'light');
  assert.equal(root.field('Playstyle').value, 'midrange');
  root.submit();
  assert.match(root.text(), /Playstyle Midrange/);
  assert.match(root.text(), /Overall disruption Light/);
  assert.match(root.text(), /selected saved list.*other card names stay private/);
  assert.deepEqual(state.receipts, []);
  state.lost = true;
  root.button('Share my plan').fire(); await settle();
  state.lost = false;
  root.button('Retry same change').fire(); await settle();
  const expected = { ...saved, deck: { ...deck, commander: 'Private option', ...traits }, listSource };
  assert.deepEqual(state.receipts, [expected, expected]);
});

test('an existing linked plan keeps the server-held reference on edit, and withdrawal never submits it', async t => {
  const { root, state } = await screen(t, { ...snapshot, own: deck, ownLinked: true });
  assert.match(root.text(), /Editing keeps the existing saved list link/);
  root.button('Edit my plan').fire();
  root.set('Commander bracket', '4');
  root.submit();
  assert.match(root.text(), /Editing keeps the existing saved list link/);
  root.button('Share my plan').fire(); await settle();
  assert.deepEqual(state.receipts[0], { ...saved, deck: { ...deck, bracket: 4 } });
  root.button('Withdraw my plan').fire();
  root.button('Confirm withdrawal').fire(); await settle();
  assert.deepEqual(state.receipts[1], { ...saved, deck: null });
});

test('list link checks reject source leakage, malformed consent and stale drafts', async t => {
  const f = harness(t);
  for (const patch of [{ ownLinked: true }, { own: deck, ownLinked: false }, { own: deck, listSource }, { others: [{ ...deck, listSource }] }]) {
    f.state.response = { ...snapshot, ...patch };
    await assert.rejects(f.handle.read(target, f.watch));
  }
  for (const patch of [{ deck: null, listSource }, { listSource: { ...listSource, text: 'secret' } },
    { minimum: 4 }, { deck: { ...deck, minimum: 4 } }, { listSource: { ...listSource, minimum: 4 } },
    { listSource: { ...listSource, revision: 0 } }, { listSource: { ...listSource, deckId: 'acct_bad' } },
    { deck: { ...deck, listSource } }]) assert.throws(() => f.handle.update({ ...saved, ...patch }));
  let local;
  const { root, state } = await screen(t, snapshot, { loadChoices: async watch => {
    local = watch;
    return [{ ...alternatives[0], listSource, minimum: 4 }, { ...alternatives[0], commander: 'Invalid', listSource: null }];
  } });
  await settle();
  assert.doesNotMatch(root.text(), /Invalid/);
  root.set('Copy a summary', '0');
  root.button('Copy to draft').fire();
  root.submit();
  const stale = root.button('Share my plan');
  local.retire(); stale.fire();
  assert.doesNotMatch(root.text(), /Private option|deck_secret|suggests bracket/);
  assert.deepEqual(state.receipts, []);
});

test('reopened owner plan uses the private estimate only on the linked seat and never sends it', async t => {
  const table = { ...snapshot, own: deck, ownLinked: true, ownMinimum: 4, unknown: 0, others: [second] };
  const { root, state } = await screen(t, table);
  assert.deepEqual(state.read, { ...target, ownEstimate: true });
  assert.match(root.text(), /Table estimate · Talk first/);
  assert.match(root.text(), /Only you · Your private list suggests bracket 4/);
  root.button('Edit my plan').fire();
  assert.match(root.text(), /suggests bracket 4/);
  assert.equal(root.field('Commander bracket').value, '3');
  root.submit();
  assert.match(root.text(), /suggests bracket 4/);
  root.button('Share my plan').fire(); await settle();
  assert.deepEqual(state.receipts, [saved]);
  const peer = await screen(t, { ...snapshot, own: second, others: [deck], unknown: 0 });
  assert.match(peer.root.text(), /Table estimate · Good fit/);
  assert.doesNotMatch(peer.root.text(), /private list suggests/);
});

test('only a linked owner receipt may include a recognized private estimate', async t => {
  const f = harness(t);
  for (const patch of [{ ownMinimum: 4 }, { own: { ...deck, ownMinimum: 5 } }, { others: [{ ...deck, minimum: 3 }] },
    ...[2, 6, '4', null, false].map(ownMinimum => ({ ownLinked: true, ownMinimum }))]) {
    f.state.response = { ...snapshot, own: deck, ...patch };
    await assert.rejects(f.handle.read(target, f.watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  assert.throws(() => f.handle.update({ ...saved, ownMinimum: 4 }));
});

test('a copied independent alternative replaces the link only after explicit review and retries the same instruction', async t => {
  const table = { ...snapshot, own: deck, ownLinked: true, ownMinimum: 4 };
  const { root, state } = await screen(t, table, { deckChoices: alternatives });
  root.set('Copy a summary', '0');
  assert.match(root.text(), /new summary stands alone/);
  root.button('Copy to draft').fire();
  assert.doesNotMatch(root.text(), /private list suggests|Editing keeps/);
  root.submit();
  assert.match(root.text(), /Changes to your old list won’t remove it/);
  assert.deepEqual(state.receipts, []);
  state.lost = true;
  root.button('Replace linked plan').fire(); await settle();
  state.lost = false;
  root.button('Retry same change').fire(); await settle();
  const expected = { ...saved, deck: { ...deck, commander: 'Private option' }, replaceLinked: true };
  assert.deepEqual(state.receipts, [expected, expected]);
});

test('a fresh independent plan starts blank and cannot replace a linked deck on cancellation', async t => {
  const { root, state, view } = await screen(t, { ...snapshot, own: deck, ownLinked: true, ownMinimum: 5 });
  root.button('Plan a different deck').fire();
  assert.equal(root.field('Commander').value, '');
  assert.doesNotMatch(root.text(), /private list suggests/);
  root.set('Commander', 'Azusa');
  root.submit();
  const stale = root.button('Replace linked plan');
  view.back(); stale.fire();
  assert.deepEqual(state.receipts, []);
  root.submit();
  root.button('Replace linked plan').fire(); await settle();
  assert.equal(state.receipts[0].deck.commander, 'Azusa');
  assert.equal(state.receipts[0].replaceLinked, true);
  assert.equal(state.receipts[0].deck.bracket, 0);
});

test('independent replacement rejects ambiguous writes before dispatch', t => {
  const { state, handle } = harness(t);
  for (const patch of [{ replaceLinked: false }, { replaceLinked: 1 }, { replaceLinked: true, listSource },
    { replaceLinked: true, deck: null }]) assert.throws(() => handle.update({ ...saved, ...patch }));
  assert.deepEqual(state.receipts, []);
});

test('private candidate preview counts all peers and unknown seats and tracks preference changes without a write', async t => {
  const others = [{ ...deck, disruption: ['control'] }, second];
  const { root, state } = await screen(t, { ...snapshot, others }, { deckChoices: alternatives });
  root.set('Copy a summary', '0');
  assert.match(root.text(), /With this deck · Unrated/);
  assert.match(root.text(), /1 other plan[s]? unknown/);
  assert.match(root.text(), /Deck 1 · Krenko · Good fit/);
  assert.match(root.text(), /Deck 2 · Tatyova · Good fit/);
  root.set('Control', 'avoid');
  assert.match(root.text(), /Deck 1 · Krenko · Talk first · Outside your preferences/);
  root.set('Copy a summary', '');
  assert.doesNotMatch(root.text(), /With this deck/);
  assert.deepEqual(state.receipts, []);
});

test('private candidate preview preserves peer gaps and recalculates on manual draft edits', async t => {
  const others = [deck, { ...second, pace: 12 }];
  const { root, state } = await screen(t, { ...snapshot, others, unknown: 0 });
  root.button('Add my plan').fire();
  root.set('Commander', 'Blue');
  root.set('Usual win threat', '10');
  root.submit();
  assert.match(root.text(), /With this deck · Likely power gap/);
  assert.match(root.text(), /A power gap remains between other decks/);
  assert.doesNotMatch(root.text(), /Krenko · Likely power gap/);
  root.button('Keep editing').fire();
  root.set('Usual win threat', '12');
  root.submit();
  assert.match(root.text(), /Krenko · Likely power gap/);
  assert.deepEqual(state.receipts, []);
});
