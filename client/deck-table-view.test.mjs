import test from 'node:test';
import assert from 'node:assert/strict';
import { mountDeckTable } from './deck-table-view.mjs';

function mount(options = {}) {
  const doc = { createElement(tag) {
    return { tag, ownerDocument: doc, children: [], textContent: '',
      append(...nodes) { for (const child of nodes) { child.parent = this; this.children.push(child); } },
      remove() { this.parent.children = this.parent.children.filter(node => node !== this); },
      replaceChildren(...nodes) { this.children = []; this.textContent = ''; this.append(...nodes); },
      setAttribute(name, value) { this[name] = value; },
      addEventListener(name, fn) { this[name] = fn; }, focus() { doc.focus = this; } };
  } };
  const root = doc.createElement('section');
  let exits = 0;
  const tool = mountDeckTable({ root, ...options, onBack: () => { exits++; } });
  const all = (node = root) => [node, ...node.children.flatMap(all)];
  const get = (tag, text, index = 0) => {
    const result = all().filter(node => node.tag === tag && node.textContent === text)[index];
    assert.ok(result, 'Missing ' + tag + ' ' + text);
    return result;
  };
  const click = text => get('button', text).click();
  function select(label, value, index = 0) {
    const field = get('label', label, index).children[0];
    assert.ok(field.children.some(option => option.value === String(value)), 'Missing option ' + value);
    field.value = String(value);
    field.change();
  }
  function deck(pace, index = 0) {
    select('Declared bracket', 3, index);
    select('Usual win threat', pace, index);
    select('Consistency', 'medium', index);
  }
  const text = () => all().map(el => el.textContent).join(' ');
  return { tool, click, select, deck, get, text, all, doc, exits: () => exits };
}

test('four unknown seats compare every pair, and back clears a local session without closing the parent twice', () => {
  const view = mount();
  view.get('button', 'Seat 4');
  view.click('Compare all seats');
  view.get('h3', 'Table fit · Unrated');
  assert.equal(view.all().filter(node => node.tag === 'summary').length, 6);
  assert.match(view.text(), /No shared bracket/);
  assert.equal(view.tool.back(), true);
  assert.equal(view.exits(), 0);
  view.click('Back to Community');
  assert.equal(view.exits(), 1);
  assert.equal(view.tool.back(), false);
  assert.equal(view.all().length, 1);
  view.tool.close();
  assert.equal(view.exits(), 1);
});

test('a backup can improve a seat without changing the original, and reducing the table excludes hidden seats', () => {
  const view = mount();
  view.select('Players', 3);
  view.click('Seat 1');
  view.deck(7);
  view.click('Next seat');
  view.deck(8);
  view.click('Next seat');
  view.deck(11);
  view.click('Add a backup');
  view.deck(8, 1);
  view.click('Compare all seats');
  assert.match(view.text(), /Seat 3 could try the backup/);
  assert.match(view.text(), /Table after that swap · Good fit/);
  assert.match(view.text(), /Seat 1 turn 7, Seat 3 turn 11/);
  assert.doesNotMatch(view.text(), /you turn|them turn/);
  view.click('Review seats');
  view.click('Seat 3');
  assert.equal(view.get('label', 'Usual win threat').children[0].value, '11');
  view.click('Remove backup');
  view.click('Compare all seats');
  assert.doesNotMatch(view.text(), /Optional swaps/);
  view.click('Review seats');
  view.select('Players', 2);
  view.click('Compare all seats');
  view.get('h3', 'Table fit · Good fit');
  assert.doesNotMatch(view.text(), /Seat 3/);
});

test('optional limits distinguish warnings from exclusions, with no private power numbers on the results page', () => {
  const view = mount();
  view.select('Players', 2);
  view.click('Seat 1');
  view.deck(8);
  const power = view.get('label', 'Optional power estimate (1–100)').children[0];
  power.value = '101'; power.input();
  assert.match(view.text(), /won’t count/);
  power.value = '52'; power.input();
  view.click('Next seat');
  view.deck(8);
  view.select('Earliest possible win threat', 3);
  const stax = view.get('span', 'Stax').parent.children[0];
  stax.checked = true;
  stax.change();
  assert.ok(view.all().every(node => !node.name && (node.tag !== 'button' || node.type === 'button')));
  view.click('Compare all seats');
  assert.match(view.text(), /Seat 2 could threaten a win on turn 3/);
  assert.equal(view.get('summary', 'Seat 1 and Seat 2 · Talk first').parent.open, true);
  assert.doesNotMatch(view.text(), /Outside preferences|52/);
  view.click('Review seats');
  view.click('Seat 1');
  view.select('Earlier threats', 'avoid');
  view.select('Stax', 'avoid');
  view.click('Done');
  view.click('Compare all seats');
  assert.match(view.text(), /Outside preferences/);
  assert.match(view.text(), /Seat 2 uses stax, which is on the avoid list/);
  assert.match(view.text(), /earlier than allowed/);
});

test('planned deck management preserves the local table and retires the previous child', () => {
  let child, closes = 0;
  const view = mount({ openDeclarations(options) {
    child = options;
    return { close() { closes++; } };
  } });
  view.select('Players', 3);
  view.click('Manage planned decks');
  assert.ok(child.isCurrent());
  child.onBack();
  assert.equal(child.isCurrent(), false);
  assert.equal(view.get('label', 'Players').children[0].value, '3');
  const first = child;
  view.click('Manage planned decks');
  first.onUnavailable();
  assert.ok(child.isCurrent());
  view.tool.close();
  assert.equal(closes, 2);
  assert.equal(child.isCurrent(), false);
});

test('overall disruption for one seat can exceed a different seat’s private limit', () => {
  const view = mount();
  view.select('Players', 2);
  view.click('Seat 1');
  view.deck(7);
  view.select('Maximum disruption', 'light');
  view.click('Next seat');
  view.deck(7);
  view.select('Overall disruption', 'heavy');
  view.click('Compare all seats');
  assert.match(view.text(), /heavy disruption, above the selected limit/);
  assert.match(view.text(), /Outside preferences/);
  assert.doesNotMatch(view.text(), /Likely power gap/);
  view.tool.close();
});

test('playstyle is a seat description independent of comparison results', () => {
  const view = mount();
  view.select('Players', 2);
  view.click('Seat 1');
  view.deck(7);
  view.select('Playstyle', 'control');
  view.click('Next seat');
  view.deck(7);
  view.select('Playstyle', 'aggro');
  view.click('Compare all seats');
  assert.match(view.text(), /Good fit/);
  view.click('Review seats');
  assert.match(view.text(), /Control ·/);
  assert.match(view.text(), /Aggro ·/);
  view.tool.close();
});

test('private table distinguishes None from unspecified disruption types after editing', () => {
  const view = mount();
  view.select('Players', 2);
  view.click('Seat 1');
  view.deck(7);
  view.select('Stax', 'avoid');
  view.click('Next seat');
  view.deck(7);
  view.click('Compare all seats');
  assert.match(view.text(), /Seat 2 has no disruption details/);
  view.click('Review seats');
  view.click('Seat 2');
  const none = () => view.get('span', 'None').parent.children[0];
  none().checked = true;
  none().change();
  view.click('Compare all seats');
  assert.doesNotMatch(view.text(), /no disruption details/);
  assert.match(view.text(), /Good fit/);
  view.click('Review seats');
  view.click('Seat 2');
  assert.equal(none().checked, true);
  none().checked = false;
  none().change();
  view.click('Compare all seats');
  assert.match(view.text(), /Seat 2 has no disruption details/);
  view.tool.close();
});

test('a missing combo plan cannot make a backup look like a fix for an avoided infinite', () => {
  const view = mount();
  view.select('Players', 2);
  view.click('Seat 1');
  view.deck(8);
  view.select('Infinite combos', 'supported');
  view.click('Add a backup');
  view.deck(8, 1);
  view.click('Next seat');
  view.deck(8);
  view.select('Infinite combos', 'avoid-all', 1);
  view.click('Compare all seats');
  assert.match(view.text(), /Outside preferences/);
  assert.doesNotMatch(view.text(), /Optional swaps/);
  view.click('Review seats');
  view.click('Seat 1');
  view.select('Infinite combos', 'none', 1);
  view.click('Done');
  view.click('Compare all seats');
  assert.match(view.text(), /Seat 1 could try the backup/);
});

test('returning to turn four preserves the original comparison and Enjoy explains the preference', () => {
  const view = mount();
  view.select('Players', 2);
  view.click('Seat 1');
  view.deck(8);
  view.select('Chaos', 'enjoy');
  view.click('Next seat');
  view.deck(8);
  const box = view.get('span', 'Chaos').parent.children[0];
  box.checked = true; box.change();
  view.click('Compare all seats');
  const original = view.text();
  assert.match(original, /Seat 2 uses chaos. The other player enjoys this/);
  view.click('Review seats');
  view.click('Seat 1');
  view.select('Earliest acceptable threat', 5);
  view.select('Earliest acceptable threat', 4);
  view.click('Done');
  view.click('Compare all seats');
  assert.equal(view.text(), original);
});

test('joint backups are an optional preview with their own comparisons, leaving every original untouched', () => {
  const view = mount();
  view.select('Players', 3);
  view.click('Seat 1');
  view.deck(5);
  view.click('Add a backup');
  view.deck(8, 1);
  view.click('Next seat');
  view.deck(8);
  view.click('Next seat');
  view.deck(11);
  view.click('Add a backup');
  view.deck(8, 1);
  view.click('Compare all seats');
  view.get('h3', 'Table fit · Likely power gap');
  assert.match(view.text(), /switch together.*Seat 1 backup.*Seat 3 backup.*Proposed table · Good fit.*Compare one swap at a time/);
  assert.match(view.text(), /Compare the proposed lineup.*Seat 1 turn 8, Seat 3 turn 8.*Original seat comparisons.*Seat 1 turn 5, Seat 3 turn 11/);
  view.click('Review seats');
  for (const [i, turn] of [5, 8, 11].entries()) {
    view.click('Seat ' + (i + 1));
    assert.equal(view.get('label', 'Usual win threat').children[0].value, String(turn));
    if (i === 0) view.click('Remove backup');
    view.click('Done');
  }
  view.click('Compare all seats');
  assert.doesNotMatch(view.text(), /switch together|Compare the proposed lineup/);
});


test('planned and backup threats reject reversed timing without changing the other estimate', () => {
  const view = mount();
  view.click('Seat 1');
  view.select('Usual win threat', 7);
  view.select('Earliest possible win threat', 9);
  assert.equal(view.get('label', 'Earliest possible win threat').children[0].value, '');
  assert.match(view.text(), /cannot be later/);
  view.select('Earliest possible win threat', 3);
  assert.doesNotMatch(view.text(), /cannot be later/);
  view.click('Add a backup');
  view.select('Earliest possible win threat', 6, 1);
  view.select('Usual win threat', 8, 1);
  view.select('Usual win threat', 5, 1);
  assert.equal(view.get('label', 'Usual win threat', 1).children[0].value, '8');
  assert.equal(view.get('label', 'Usual win threat').children[0].value, '7');
  assert.match(view.text(), /cannot be later/);
  view.select('Earliest possible win threat', '', 1);
  view.select('Usual win threat', 5, 1);
  view.select('Earliest possible win threat', 5, 1);
  assert.doesNotMatch(view.text(), /cannot be later/);
  view.click('Done');
  assert.match(view.text(), /Usually turn 7 · Earliest turn 3/);
  view.click('Seat 1');
  assert.equal(view.get('label', 'Usual win threat', 1).children[0].value, '5');
  assert.equal(view.get('label', 'Earliest possible win threat', 1).children[0].value, '5');
});
