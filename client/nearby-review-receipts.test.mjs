import assert from 'node:assert/strict';
import test from 'node:test';
import { mountNearbyPublication } from './nearby-publication-view.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const deck = { commander: 'Tatyova', bracket: 3, pace: 0, consistency: 'unknown', earliest: 0, combo: 'unknown', disruption: [] };
const receipt = { deckId: 'deck_private', listRevision: 4, updatedAt: 15 };
function createRoot() {
  const doc = { createTextNode: textContent => ({ textContent }), createElement(tagName) {
    const listeners = {};
    return {
      ownerDocument: doc, tagName: tagName.toUpperCase(), children: [], textContent: '', focus() {}, setAttribute() {},
      addEventListener(type, handler) { listeners[type] = handler; },
      fire(type = 'click') { listeners[type]({ preventDefault() {} }); },
      append(...nodes) { for (const n of nodes) { this.children.push(n); n.parent = this; } },
      remove() { this.parent.children = this.parent.children.filter(n => n !== this); },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      contains(n) { return n === this || this.children.some(child => child.contains?.(n)); },
      querySelectorAll(tags) {
        return this.children.flatMap(child => [
          ...(tags.toUpperCase().split(',').includes(child.tagName) ? [child] : []),
          ...(child.querySelectorAll?.(tags) ?? []),
        ]);
      },
      querySelector(tag) { return this.querySelectorAll(tag)[0]; },
    };
  } };
  return doc.createElement('main');
}

async function editor(t, { initial = [], choices = true, commander = deck.commander, retry = false, fail = false } = {}) {
  const root = createRoot(), writes = [], saves = [], checks = [], reads = [];
  const profile = { revision: 1, discoverable: true, acceptChallenges: false, areaId: 'fixture-salem',
    displayName: 'Pilot', introduction: '', deckExpectations: [], availability: [],
    matching: { bracket: 0, pace: 0, consistency: 'unknown',
      ...(initial.length ? { roster: initial.map((_, i) => ({ ...deck, commander: 'Deck ' + i })) } : {}) } };
  const choice = { commander, matching: { bracket: 3 }, ...receipt };
  const reviewReceipts = {
    read(revision, size) { reads.push([revision, size]); return initial; },
    write(revision, slots) { writes.push([revision, slots]); return !fail; },
    source(value) { return value === choice ? receipt : null; },
    status(value) { checks.push(value); return value.status ?? 'current'; },
  };
  function result() {
    const { expectedRevision, ...value } = saves.at(-1);
    return { profile: { ...value, revision: expectedRevision + 1 } };
  }
  const view = mountNearbyPublication({ root, deckChoices: choices ? [choice] : [], reviewReceipts, rosterEnabled: true, handle: { matchingEnabled: true,
    opened: Promise.resolve({ enabled: true, syntheticOnly: true }), isCurrent: () => true,
    profile: async () => ({ profile }), retry: async () => result(),
    async saveProfile(input) {
      saves.push(input);
      if (retry) throw Object.assign(Error('Uncertain'), { code: 'NEARBY_UNKNOWN' });
      return result();
    },
  } });
  t.after(view.close);
  await view.ready;
  const button = name => root.querySelectorAll('button').find(el => el.textContent === name);
  const field = name => root.querySelectorAll('label').find(el => el.textContent === name
    || el.children.some(child => child.textContent === name))?.children[0];
  const flag = () => field('Flag later changes on this device');
  function copy(enabled) {
    const picker = field('Copy from My Decks');
    picker.value = '0'; picker.fire('change');
    assert.equal(flag().checked, false);
    flag().checked = enabled;
    button('Copy to draft').fire();
  }
  function submit() { root.querySelector('form').fire('submit'); }
  async function publish() { submit(); button('Publish listing').fire(); await settle(); }
  return { view, copy, submit, publish, field, flag, button, writes, saves, reads, checks,
    text: () => root.querySelectorAll('p').map(el => el.textContent).join(' ') };
}

test('reminders are opt-in per copy, follow row moves, and stay out of the public payload even on retry', async t => {
  const f = await editor(t, { retry: true });
  f.copy(true);
  assert.equal(f.flag().checked, false);
  f.copy(false);
  f.button('Move deck 1 down').fire();
  assert.match(f.text(), /Private reminder · Deck 2/);
  await f.publish();
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.saves[0].matching.roster, [deck, deck]);
  assert.doesNotMatch(JSON.stringify(f.saves), /deck_private|listRevision|updatedAt/);
  f.view.retireDeckChoices();
  f.button('Retry same change').fire();
  await settle();
  assert.deepEqual(f.writes, [[2, [null, receipt]]]);
  assert.equal(f.saves.length, 1);
  assert.equal(f.view.isDirty(), false);
});

test('changed and missing sources can be forgotten immediately in their original slots after moving', async t => {
  const changed = { status: 'changed' }, missing = { status: 'missing' };
  const f = await editor(t, { initial: [changed, missing], choices: false });
  assert.deepEqual(f.reads, [[1, 2]]);
  assert.match(f.text(), /My Decks changed.*original deck is unavailable/);
  f.button('Move deck 1 down').fire();
  f.button('Forget reminder').fire();
  assert.deepEqual(f.writes, [[1, [changed, null]]]);
  assert.deepEqual(f.saves, []);
  f.button('Forget reminder').fire();
  assert.deepEqual(f.writes[1], [1, [null, null]]);
  assert.equal(f.button('Forget reminder'), undefined);
});

test('withdrawal carries only saved reminders and keeps pending edits separate', async t => {
  const initial = [{ status: 'changed' }];
  const f = await editor(t, { initial });
  f.copy(true);
  f.button('Move deck 1 down').fire();
  f.button('Withdraw listing').fire();
  await settle();
  assert.deepEqual(f.writes, [[2, initial]]);
  assert.equal(f.saves[0].matching.roster.length, 1);
  assert.equal(f.field('Commander 1').value, deck.commander);
  assert.equal(f.view.isDirty(), true);
});

test('removing a row or manually replacing its commander drops its reminder on save', async t => {
  const f = await editor(t, { initial: [receipt, receipt] });
  f.button('Remove deck 1').fire();
  const commander = f.field('Commander 1');
  commander.value = 'Krenko'; commander.fire('input');
  assert.equal(f.button('Forget reminder'), undefined);
  await f.publish();
  assert.deepEqual(f.writes, [[2, [null]]]);
  assert.equal(f.saves[0].matching.roster[0].commander, 'Krenko');
});

test('retiring the library invalidates linked previews without checking stale sources', async t => {
  const f = await editor(t, { initial: [receipt] });
  f.submit();
  const stale = f.button('Publish listing'), count = f.checks.length;
  f.view.retireDeckChoices();
  stale.fire();
  assert.deepEqual(f.saves, []);
  assert.equal(f.flag(), undefined);
  assert.match(f.text(), /Cannot check My Decks/);
  await f.publish();
  assert.deepEqual(f.writes, [[2, [receipt]]]);
  assert.equal(f.checks.length, count);
});

test('unchecked copies do not write receipts and a local save failure never reports a failed publication', async t => {
  const ordinary = await editor(t);
  ordinary.copy(false); await ordinary.publish();
  assert.deepEqual(ordinary.writes, []);
  assert.deepEqual(ordinary.checks, []);
  const failed = await editor(t, { fail: true });
  failed.copy(true); await failed.publish();
  assert.match(failed.text(), /Listing published.*Could not update private reminders/);
  assert.equal(failed.view.isDirty(), false);
});

const prior = { ...receipt, status: 'changed', listRevision: 3 };

test('a linked deck refresh replaces one draft slot even at capacity without publishing private values', async t => {
  const f = await editor(t, { initial: [null, prior, null, null, null, null] });
  assert.equal(f.button('Add deck summary'), undefined);
  const stale = f.button('Replace deck 2 in draft');
  f.button('Move deck 2 up').fire();
  stale.fire();
  assert.equal(f.field('Commander 1').value, 'Deck 1');
  f.button('Replace deck 1 in draft').fire();
  assert.equal(f.field('Commander 1').value, deck.commander);
  assert.equal(f.field('Commander 2').value, 'Deck 0');
  assert.equal(f.field('Commander 6').value, 'Deck 5');
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.saves, []);
  f.submit();
  assert.match(f.text(), /clears existing interests and matches/);
  f.button('Publish listing').fire(); await settle();
  assert.deepEqual(f.saves[0].matching.roster[0], deck);
  assert.doesNotMatch(JSON.stringify(f.saves), /deck_private|listRevision|updatedAt/);
  assert.deepEqual(f.writes, [[2, [receipt, null, null, null, null, null]]]);
});

test('review of an identical summary refreshes only the local reminder', async t => {
  const f = await editor(t, { initial: [prior], commander: 'Deck 0' });
  f.button('Mark reviewed on this device').fire();
  assert.deepEqual(f.saves, []);
  assert.deepEqual(f.writes, [[1, [receipt]]]);
  assert.equal(f.view.isDirty(), false);
  assert.match(f.text(), /No changes detected/);
});

test('reviewing a changed deck cannot apply a stale or deselected source', async t => {
  for (const options of [{ choices: false }, { initial: [{ ...prior, deckId: 'deck_other' }] }]) {
    const f = await editor(t, { initial: [prior], ...options });
    assert.equal(f.button('Replace deck 1 in draft'), undefined);
  }
  const f = await editor(t, { initial: [prior] });
  const stale = f.button('Replace deck 1 in draft');
  f.view.retireDeckChoices();
  stale.fire();
  assert.equal(f.field('Commander 1').value, 'Deck 0');
  assert.doesNotMatch(f.text(), /Tatyova/);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.saves, []);
});
