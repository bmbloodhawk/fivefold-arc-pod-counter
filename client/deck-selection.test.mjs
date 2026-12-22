import assert from 'node:assert/strict';
import test from 'node:test';
import { clearDeckSelection, mountDeckSelection, readPlannedDeckChoices } from './deck-selection.mjs';

const decks = [
  { deckId: 'deck_a', updatedAt: 100, name: 'Private One', commanderName: 'Blue', notes: 'Secret' },
  { deckId: 'deck_b', updatedAt: 110, name: 'Private Two', commanderName: 'Green', list: 'Commander list' },
  { deckId: 'deck_c', updatedAt: 100, archived: true, commanderName: 'Archived' },
];
function storage() {
  const data = new Map();
  return { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key), dump: () => JSON.stringify([...data]) };
}
const stores = () => ({ localStorage: storage(), sessionStorage: storage() });
function mount(t, win = stores(), accountId = 'acct_1', snapshot = decks, watch) {
  let current = true, changes = 0;
  const listeners = {};
  const doc = {
    defaultView: win,
    addEventListener(event, fn) { listeners[event] = fn; },
    removeEventListener(event) { delete listeners[event]; },
    createTextNode(text) { return this.createElement('text', text); },
    createElement(tag, textContent = '') {
      return { tag, textContent, children: [], ownerDocument: doc,
        append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } },
        replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
        remove() { this.parent.children = this.parent.children.filter(row => row !== this); },
        setAttribute() {}, addEventListener(event, fn) { this[event] = fn; },
        tree() { return [this, ...this.children.flatMap(el => el.tree())]; },
        contains(node) { return this.tree().includes(node); },
      };
    },
  };
  const root = doc.createElement('main');
  const tool = mountDeckSelection({ root, accountId, watch, decks: snapshot, isCurrent: () => current, onChange: () => changes++ });
  t.after(tool.close);
  const get = text => root.tree().find(el => el.textContent === text);
  function check(name, checked) {
    const input = root.tree().find(el => el.tag === 'text' && el.textContent === name).parent.children[0];
    input.checked = checked;
    input.change();
  }
  function select(name, value) { const field = get(name).children[0]; field.value = String(value); field.change(); return field; }
  return { ...tool, check, select, get, click: name => get(name).click(), retire() { current = false; },
    text: () => root.tree().map(el => el.textContent).join(' '), changes: () => changes, listeners };
}

const first = 'Private One / Blue', second = 'Private Two / Green';
test('select all snapshots the current active decks, keeps prior estimates and permits exclusions', t => {
  const win = stores(), view = mount(t, win);
  view.check(second, true);
  view.select('Commander bracket', 4);
  const stale = view.get('Select all active decks');
  stale.click();
  assert.deepEqual(view.selected().map(row => [row.label, row.matching.bracket]), [[second, 4], [first, 0]]);
  assert.equal(view.get('Select all active decks'), undefined);
  view.check(first, false);
  stale.click();
  assert.deepEqual(view.selected().map(row => row.label), [second]);
  view.close();
  const later = mount(t, win, 'acct_1', [...decks, { ...decks[0], deckId: 'deck_new' }]);
  assert.deepEqual(later.selected().map(row => row.label), [second]);
  assert.doesNotMatch(win.localStorage.dump(), /Private|Blue|Green|Secret|Commander list|deck_new|deck_c/);
});

test('deselecting all tonight pauses every suggestion without clearing saved decks or their estimates', t => {
  const win = stores(), view = mount(t, win);
  view.click('Select all active decks');
  view.select('Usual win threat (turn)', 8);
  const saved = win.localStorage.dump(), before = view.selected();
  view.click('Choose for tonight');
  assert.equal(view.get('Select all active decks'), undefined);
  assert.equal(view.get('Clear deck choices'), undefined);
  view.click('Deselect all tonight');
  assert.equal(view.get('Deselect all tonight').disabled, true);
  assert.deepEqual(view.selected(), []);
  assert.deepEqual(view.deckChoices(), []);
  const planned = () => readPlannedDeckChoices({ accountId: 'acct_1', decks, isCurrent: () => true }, win);
  assert.deepEqual(planned(), []);
  view.check(first, true);
  assert.equal(planned().length, 1);
  assert.equal(planned()[0].matching.pace, 8);
  view.click('End tonight');
  assert.deepEqual(view.selected(), before);
  assert.equal(win.localStorage.dump(), saved);
  assert.equal(win.sessionStorage.dump(), '[]');
});

test('matching uses only opted-in active decks, keeps unknown estimates and never stores labels, notes or lists', t => {
  const win = stores(), view = mount(t, win);
  assert.equal(view.selected(), null);
  assert.doesNotMatch(view.text(), /Archived|Secret|Commander list/);
  view.check(first, true);
  assert.deepEqual(view.selected(), [{ label: first, matching: { bracket: 0, pace: 0, consistency: 'unknown',
    earliest: 0, combo: 'unknown', disruption: [] } }]);
  view.select('Commander bracket', 3);
  view.select('Usual win threat (turn)', 8);
  assert.equal(view.select('Earliest win threat (turn)', 9).value, '0');
  assert.match(view.text(), /cannot be later/);
  view.select('Earliest win threat (turn)', 3);
  view.select('Consistency', 'medium');
  view.select('Infinite combo plan', 'incidental');
  view.check('Chaos', true);
  const expected = { bracket: 3, pace: 8, earliest: 3, consistency: 'medium', combo: 'incidental', disruption: ['chaos'] };
  assert.deepEqual(view.selected()[0].matching, expected);
  const choices = view.deckChoices();
  assert.deepEqual(choices, [{ commander: 'Blue', matching: expected }]);
  choices[0].matching.disruption.push('control');
  view.selected()[0].matching.disruption.push('control');
  assert.deepEqual(view.selected()[0].matching, expected);
  assert.doesNotMatch(win.localStorage.dump(), /Private|Blue|Green|Secret|Commander list/);
  view.close();
  assert.equal(mount(t, win, 'acct_2').selected(), null);
  const restored = mount(t, win);
  assert.deepEqual(restored.selected()[0].matching, expected);
  restored.check(first, false);
  assert.deepEqual(restored.selected(), []);
  restored.click('Clear deck choices');
  assert.equal(restored.selected(), null);
  assert.equal(win.localStorage.dump(), '[]');
});

test('private combo guidance updates with declared intent without setting intent or speed or copying evidence', t => {
  const win = stores(), deck = { ...decks[0], listRevision: 8, hasList: true,
    pairHints: { loops: 2, finishes: 1, tutors: 3 } };
  const view = mount(t, win, 'acct_1', [deck]);
  assert.doesNotMatch(view.text(), /possible infinite/);
  view.check(first, true);
  assert.match(view.text(), /2 possible infinite loops · 1 other possible win pair \(may be finite\) · 3 flexible tutors/);
  assert.match(view.text(), /No plan or speed is inferred/);
  assert.equal(view.selected()[0].matching.combo, 'unknown');
  view.select('Infinite combo plan', 'none');
  assert.match(view.text(), /Review “none”/);
  assert.equal(view.selected()[0].matching.combo, 'none');
  view.select('Infinite combo plan', 'incidental');
  assert.doesNotMatch(view.text(), /Review “none”/);
  assert.match(view.text(), /Incidental fits/);
  view.select('Infinite combo plan', 'supported');
  assert.match(view.text(), /review “incidental”/);
  const expected = { bracket: 0, pace: 0, earliest: 0, consistency: 'unknown', combo: 'supported', disruption: [] };
  assert.deepEqual(view.selected(), [{ label: first, matching: expected }]);
  const copy = [{ commander: 'Blue', matching: expected }];
  assert.deepEqual(view.deckChoices(), copy);
  const publication = view.publicationChoices();
  assert.deepEqual(publication.deckChoices, copy);
  assert.deepEqual(publication.sources.get(publication.deckChoices[0]), { deckId: 'deck_a', updatedAt: 100, listRevision: 8 });
  assert.deepEqual(readPlannedDeckChoices({ accountId: 'acct_1', decks: [deck], isCurrent: () => true }, win),
    [{ ...copy[0], listSource: { deckId: 'deck_a', revision: 8 } }]);
  view.click('Choose for tonight');
  assert.doesNotMatch(view.text(), /possible infinite/);
  assert.doesNotMatch(win.localStorage.dump() + win.sessionStorage.dump(), /pairHints|loops|finishes|tutors|reviewCombo|Private list check/);
});

test('private combo guidance separates possible finishes from loops and ignores unsupported evidence', t => {
  const hints = { loops: 0, finishes: 2, tutors: 1 };
  const view = mount(t, stores(), 'acct_1', [{ ...decks[0], pairHints: hints }]);
  view.check(first, true);
  view.select('Infinite combo plan', 'none');
  assert.match(view.text(), /2 possible win pairs \(may be finite\) · 1 flexible tutor/);
  assert.doesNotMatch(view.text(), /Review “none”|possible infinite/);
  for (const pairHints of [undefined, { ...hints, finishes: 0 }, { ...hints, loops: 5 },
    { ...hints, finishes: 3 }, { ...hints, tutors: 5 }, { ...hints, loops: -1 }, { ...hints, tutors: '1' },
    { ...hints, tutors: 1.5 }, { ...hints, notes: 'Private text' }]) {
    const other = mount(t, stores(), 'acct_1', [{ ...decks[0], pairHints }]);
    other.check(first, true);
    assert.doesNotMatch(other.text(), /Private list check|Private text/);
  }
});

test('Tonight narrows the eligible pool in this tab and expires while mounted', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const win = stores(), view = mount(t, win);
  view.check(first, true); view.check(second, true);
  const previous = win.localStorage.dump();
  view.click('Choose for tonight');
  view.check(first, false);
  assert.deepEqual(view.selected().map(el => el.label), [second]);
  assert.equal(win.localStorage.dump(), previous);
  assert.doesNotMatch(win.sessionStorage.dump(), /Private|Blue|Green|Secret|Commander list/);
  view.close();
  assert.equal(mount(t, { ...win, sessionStorage: storage() }).selected().length, 2);
  const restored = mount(t, win);
  assert.equal(restored.selected().length, 1);
  t.mock.timers.tick(8 * 60 * 60 * 1000);
  assert.equal(restored.changes(), 1);
  assert.equal(restored.selected().length, 2);
  assert.equal(win.sessionStorage.dump(), '[]');
  restored.click('Choose for tonight');
  restored.check(second, false);
  restored.click('End tonight');
  assert.equal(restored.selected().length, 2);
});

test('deck updates reset estimates, withdrawn decks drop out, and stale controls cannot change storage', t => {
  const win = stores(), view = mount(t, win);
  view.check(first, true);
  view.select('Commander bracket', 5);
  view.check(second, true);
  const stale = view.get('Choose for tonight');
  view.retire();
  const before = win.localStorage.dump();
  stale.click(); view.check(first, false);
  assert.equal(win.localStorage.dump(), before);
  assert.equal(win.sessionStorage.dump(), '[]');
  assert.deepEqual(view.selected(), []);
  view.close();
  assert.equal(view.text(), '');
  assert.equal(view.listeners.visibilitychange, undefined);
  const changed = mount(t, win, 'acct_1', [{ ...decks[0], updatedAt: 120 }]);
  assert.equal(changed.selected().length, 1);
  assert.equal(changed.selected()[0].matching.bracket, 0);
  assert.match(changed.text(), /cleared older estimates/);
  assert.doesNotMatch(win.localStorage.dump(), /deck_b|"bracket":5/);
  changed.close();
  const reopened = mount(t, win);
  assert.equal(reopened.selected()[0].matching.bracket, 0);
});

test('unavailable device storage keeps explicit choices local to this screen', t => {
  const view = mount(t, {});
  assert.deepEqual(view.selected(), []);
  view.check(first, true);
  assert.match(view.text(), /Storage unavailable/);
  assert.equal(view.selected().length, 1);
  view.click('Choose for tonight');
  view.check(first, false);
  assert.deepEqual(view.selected(), []);
  assert.equal(view.get('Clear deck choices'), undefined);
  view.click('End tonight');
  view.click('Clear deck choices');
  assert.equal(view.selected(), null);
});

test('malformed saved estimates and an invalid tonight expiration cannot inject extra fields or scores', t => {
  const win = stores(), view = mount(t, win);
  view.check(first, true);
  view.select('Commander bracket', 4);
  view.close();
  const [key] = JSON.parse(win.localStorage.dump())[0];
  const saved = JSON.parse(win.localStorage.getItem(key));
  saved[0].matching.power = 99;
  saved[0].matching.skill = 5;
  saved[0].matching.deckName = 'Untrusted label';
  win.localStorage.setItem(key, JSON.stringify(saved));
  win.sessionStorage.setItem(key, JSON.stringify({ ids: [], until: Date.now() + 24 * 60 * 60 * 1000 }));
  const restored = mount(t, win);
  assert.deepEqual(restored.selected(), []);
  assert.match(restored.text(), /Suggestions are paused/);
  assert.doesNotMatch(restored.text(), /Untrusted|power|skill/);
  restored.check(second, true);
  assert.deepEqual(restored.selected().map(item => item.label), [second]);
  assert.equal(win.sessionStorage.dump(), '[]');
  assert.doesNotMatch(win.localStorage.dump(), /Untrusted|power|skill/);
});

test('confirmed account removal clears only this account’s matching choices and tonight override', () => {
  const win = stores();
  for (const storage of Object.values(win)) {
    for (const id of ['acct_1', 'acct_2']) storage.setItem('fivefold-arc:deck-selection:v1:' + id, '[]');
  }
  clearDeckSelection('acct_1', win);
  for (const storage of Object.values(win)) {
    assert.doesNotMatch(storage.dump(), /acct_1/);
    assert.match(storage.dump(), /acct_2/);
  }
});


test('a failed narrowing write cannot restore a broader matching set on remount in the same tab', t => {
  for (const storage of ['localStorage', 'sessionStorage']) {
    const win = stores(), view = mount(t, win);
    view.click('Select all active decks');
    if (storage === 'sessionStorage') view.click('Choose for tonight');
    const previous = win[storage].dump(), write = win[storage].setItem;
    win[storage].setItem = () => { throw new Error('Storage full'); };
    view.check(first, false);
    assert.deepEqual(view.selected().map(row => row.label), [second]);
    assert.equal(win[storage].dump(), previous);
    view.close();
    win[storage].setItem = write;
    const planned = () => readPlannedDeckChoices({ accountId: 'acct_1', decks, isCurrent: () => true }, win);
    assert.deepEqual(planned(), [], storage);
    const resumed = mount(t, win);
    assert.deepEqual(resumed.selected(), []);
    assert.deepEqual(resumed.deckChoices(), []);
    assert.match(resumed.text(), /Suggestions are paused/);
    assert.equal(mount(t, win, 'acct_other').selected(), null);
    resumed.check(second, true);
    assert.deepEqual(planned().map(row => row.commander), ['Green']);
  }
});

test('a tiny tab marker pauses stale choices after a full reload, without replacing either saved set', t => {
  for (const store of ['localStorage', 'sessionStorage']) {
    const win = stores(), view = mount(t, win);
    mount(t, win, 'acct_other').check(first, true);
    view.click('Select all active decks');
    if (store === 'sessionStorage') view.click('Choose for tonight');
    const key = 'fivefold-arc:deck-selection:v1:acct_1';
    const before = win.localStorage.dump(), tonight = win.sessionStorage.getItem(key);
    const write = win[store].setItem;
    win[store].setItem = (id, value) => {
      if (id === key) throw new Error('Selection write refused');
      write(id, value);
    };
    view.check(first, false);
    view.close();
    win[store].setItem = write;
    assert.equal(win.localStorage.dump(), before);
    assert.equal(win.sessionStorage.getItem(key), tonight);
    const extra = JSON.parse(win.sessionStorage.dump()).filter(([id]) => id !== key);
    assert.equal(extra.length, 1);
    assert.equal(extra[0][1], '1');
    assert.doesNotMatch(JSON.stringify(extra), /deck_a|deck_b|Private|Blue|Green|matching|bracket/);
    const reloaded = { ...win };
    assert.deepEqual(readPlannedDeckChoices({ accountId: 'acct_1', decks, isCurrent: () => true }, reloaded), []);
    assert.deepEqual(mount(t, reloaded, 'acct_other').selected().map(row => row.label), [first]);
    const resumed = mount(t, reloaded);
    assert.deepEqual(resumed.selected(), []);
    assert.deepEqual(resumed.publicationChoices().deckChoices, []);
    assert.match(resumed.text(), /Suggestions are paused/);
    resumed.check(second, true);
    assert.equal(win.sessionStorage.dump(), '[]');
    assert.deepEqual(mount(t, { ...win }).selected().map(row => row.label), [second]);
  }
});

test('recovering one store keeps the other failure paused and account removal clears only its markers', t => {
  const win = stores(), write = win.localStorage.setItem;
  for (const account of ['acct_1', 'acct_other']) {
    const view = mount(t, win, account);
    view.click('Select all active decks');
    win.localStorage.setItem = () => { throw new Error('Full'); };
    view.check(first, false);
    win.localStorage.setItem = write;
    // A successful Tonight save must not clear the failed usual selection.
    view.click('Choose for tonight');
    view.click('End tonight');
    view.close();
    assert.deepEqual(mount(t, { ...win }, account).selected(), []);
  }
  clearDeckSelection('acct_1', { ...win });
  assert.equal(mount(t, { ...win }).selected(), null);
  assert.deepEqual(mount(t, { ...win }, 'acct_other').selected(), []);
  assert.doesNotMatch(win.sessionStorage.dump(), /acct_1/);
});

test('a failed reset also prevents a prior selection returning until a successful explicit reset', t => {
  const win = stores(), view = mount(t, win);
  view.check(first, true);
  const remove = win.localStorage.removeItem;
  win.localStorage.removeItem = () => { throw new Error('Read only'); };
  view.click('Clear deck choices');
  view.close();
  win.localStorage.removeItem = remove;
  const resumed = mount(t, win);
  assert.deepEqual(resumed.selected(), []);
  resumed.click('Clear deck choices');
  assert.equal(mount(t, win).selected(), null);
});

test('bad storage pauses suggestions rather than silently falling back to listing or usual decks', t => {
  const key = 'fivefold-arc:deck-selection:v1:acct_1';
  for (const storage of ['localStorage', 'sessionStorage']) {
    for (const bad of ['{', 'null', '', '{}', 'false', '[{}]', 'unavailable']) {
      const win = stores(), seed = mount(t, win);
      seed.check(first, true);
      seed.close();
      if (bad === 'unavailable') win[storage].getItem = () => { throw new Error('Blocked'); };
      else win[storage].setItem(key, bad);
      const before = win[storage].dump();
      const view = mount(t, win);
      assert.deepEqual(view.selected(), [], storage + ': ' + bad);
      assert.equal(win[storage].dump(), before);
      assert.match(view.text(), /Suggestions are paused/);
      view.click('Clear deck choices');
      assert.equal(view.selected(), null);
      assert.doesNotMatch(view.text(), /Suggestions are paused/);
      view.close();
    }
  }
});

test('a broken Tonight selection cannot widen to all decks, even after reopening', t => {
  const win = stores(), seed = mount(t, win);
  seed.check(first, true); seed.check(second, true);
  seed.click('Choose for tonight'); seed.check(first, false);
  seed.close();
  const key = 'fivefold-arc:deck-selection:v1:acct_1';
  for (const invalid of [{ until: Date.now() + 86400000, ids: [] }, { until: Date.now() + 30000, ids: [42] }]) {
    win.sessionStorage.setItem(key, JSON.stringify(invalid));
    const view = mount(t, win);
    assert.deepEqual(view.selected(), []);
    view.close();
  }
  const recovered = mount(t, win);
  recovered.check(second, true);
  recovered.close();
  assert.deepEqual(mount(t, win).selected().map(item => item.label), [second]);
});

test('private list changes clear stale estimates while preserving selected decks and local warnings', t => {
  const win = stores(), view = mount(t, win);
  view.check(first, true);
  view.select('Commander bracket', 2);
  view.close();
  const library = [{ ...decks[0], listRevision: 1, minimum: 4 }];
  const changed = mount(t, win, 'acct_1', library);
  assert.equal(changed.selected()[0].matching.bracket, 0);
  assert.equal(changed.selected()[0].matching.minimum, 4);
  assert.match(changed.text(), /Game Changers suggest bracket 4/);
  changed.select('Commander bracket', 4);
  changed.close();
  const same = mount(t, win, 'acct_1', library);
  assert.equal(same.selected()[0].matching.bracket, 4);
  same.close();
  const cleared = mount(t, win);
  assert.equal(cleared.selected()[0].matching.bracket, 0);
  assert.equal(cleared.selected()[0].matching.minimum, undefined);
});

test('planned deck choices respect Tonight and never persist a stale snapshot or share private fields', t => {
  const win = stores(), view = mount(t, win);
  view.check(first, true);
  view.check(second, true);
  view.click('Choose for tonight');
  view.check(first, false);
  const read = (accountId, snapshot = decks) => readPlannedDeckChoices({ accountId, decks: snapshot, isCurrent: () => true }, win);
  const before = [win.localStorage.dump(), win.sessionStorage.dump()];
  assert.deepEqual(read('acct_1'), view.deckChoices());
  assert.deepEqual(read('acct_2'), []);
  assert.doesNotMatch(JSON.stringify(read('acct_1')), /Private|deck_|Secret|list|Blue/);
  const changed = read('acct_1', decks.map(deck => ({ ...deck, updatedAt: 300 })));
  assert.ok(changed.every(deck => deck.matching.bracket === 0));
  assert.deepEqual([win.localStorage.dump(), win.sessionStorage.dump()], before);
  view.close();
});

test('only the planned meetup copy references a saved list, and a new version clears old estimates', t => {
  const win = stores();
  const deck = { ...decks[0], hasList: true, listRevision: 3, minimum: 4 };
  const view = mount(t, win, 'acct_1', [deck]);
  view.check(first, true);
  view.select('Commander bracket', 4);
  const read = overrides => readPlannedDeckChoices({
    accountId: 'acct_1', decks: [{ ...deck, ...overrides }], isCurrent: () => true,
  }, win);
  const [published] = view.deckChoices();
  assert.deepEqual(read({}), [{ ...published, listSource: { deckId: 'deck_a', revision: 3 }, minimum: 4 }]);
  for (const minimum of [3, 4, 5]) {
    const [choice] = read({ listRevision: 4, minimum });
    assert.equal(choice.minimum, minimum);
    assert.equal(choice.matching.bracket, 0);
    assert.deepEqual(choice.listSource, { deckId: 'deck_a', revision: 4 });
    assert.ok(!Object.hasOwn(choice.matching, 'minimum'));
  }
  for (const minimum of [0, 2, 6, '3', null]) assert.ok(!Object.hasOwn(read({ minimum })[0], 'minimum'));
  assert.ok(!Object.hasOwn(read({ hasList: false })[0], 'minimum'));
  assert.ok(!Object.hasOwn(read({ listRevision: 0 })[0], 'minimum'));
  assert.doesNotMatch(JSON.stringify(published), /minimum|deck_a|listSource|listRevision|notes/);
  assert.equal(read({ listRevision: 4 })[0].matching.bracket, 0);
  assert.equal(read({ listRevision: 4 })[0].listSource.revision, 4);
  assert.ok(!Object.hasOwn(read({ hasList: false, listRevision: 5 })[0], 'listSource'));
  assert.deepEqual(read({ archived: true }), []);
  view.close();
});

test('overall disruption is private until copied and clears independently of disruption categories', t => {
  const win = stores(), view = mount(t, win);
  view.check(first, true);
  view.check('Control', true);
  view.select('Overall disruption', 'heavy');
  view.select('Commander bracket', 3);
  assert.equal(view.selected()[0].matching.disruptionLevel, 'heavy');
  view.close();
  const again = mount(t, win);
  assert.equal(again.deckChoices()[0].matching.disruptionLevel, 'heavy');
  again.select('Overall disruption', '');
  const { matching } = again.deckChoices()[0];
  assert.ok(!Object.hasOwn(matching, 'disruptionLevel'));
  assert.deepEqual(matching.disruption, ['control']);
  assert.equal(matching.bracket, 3);
});

test('playstyle survives reopening, stays separate from control tags, and can be omitted', t => {
  const win = stores(), view = mount(t, win);
  view.check(first, true);
  view.select('Playstyle', 'control');
  view.select('Overall disruption', 'light');
  view.close();
  const again = mount(t, win);
  assert.equal(again.deckChoices()[0].matching.playstyle, 'control');
  assert.deepEqual(again.selected()[0].matching.disruption, []);
  again.select('Playstyle', '');
  assert.ok(!Object.hasOwn(again.deckChoices()[0].matching, 'playstyle'));
  assert.equal(again.selected()[0].matching.disruptionLevel, 'light');
});

function storageObserver() {
  const listeners = new Set(), controller = new AbortController();
  const win = { ...stores(), addEventListener(type, fn) { assert.equal(type, 'storage'); listeners.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, 'storage'); listeners.delete(fn); } };
  let retires = 0;
  const watch = { signal: controller.signal, retire() { retires++; controller.abort(); } };
  return { win, watch, count: () => retires, listeners, controller,
    emit(key, storageArea = win.localStorage) { for (const fn of listeners) fn({ key, storageArea }); } };
}

test('private selection watch follows a copied snapshot into publication without attaching source fields', t => {
  const { win, watch, count, emit, listeners } = storageObserver();
  const view = mount(t, win, 'acct_1', decks, watch);
  view.check(first, true);
  const { deckChoices, sources } = view.publicationChoices();
  view.close();
  assert.deepEqual(Object.keys(deckChoices[0]).sort(), ['commander', 'matching']);
  assert.deepEqual(sources.get(deckChoices[0]), { deckId: 'deck_a', listRevision: 0, updatedAt: 100 });
  assert.equal(sources.get(structuredClone(deckChoices[0])), undefined);
  const key = 'fivefold-arc:deck-selection:v1:acct_1';
  emit(key + '2');
  emit(key, win.sessionStorage);
  assert.equal(count(), 0);
  emit(key);
  assert.equal(count(), 1);
  assert.equal(listeners.size, 0);
});

test('meetup and copied listing watchers retire on Tonight expiry or cleared storage and stop after abort', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  for (const mode of ['meetup', 'copy', 'clear', 'close']) {
    const { win, watch, count, emit, listeners, controller } = storageObserver();
    const view = mount(t, win, 'acct_1', decks, mode === 'copy' ? watch : undefined);
    view.check(first, true);
    view.click('Choose for tonight');
    if (mode === 'copy') view.publicationChoices();
    else readPlannedDeckChoices({ accountId: 'acct_1', decks, isCurrent: () => true, watch }, win);
    view.close();
    assert.equal(listeners.size, 1);
    if (mode === 'close') controller.abort();
    if (mode === 'clear') emit(null);
    assert.equal(count(), mode === 'clear' ? 1 : 0);
    t.mock.timers.tick(8 * 60 * 60 * 1000);
    assert.equal(count(), mode === 'close' ? 0 : 1);
    assert.equal(listeners.size, 0);
  }
});
