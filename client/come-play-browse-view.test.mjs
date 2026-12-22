import test from 'node:test';
import assert from 'node:assert/strict';
import { mountComePlayBrowse } from './come-play-browse-view.mjs';

const event = (title, utc, timeZone = 'UTC') => ({ title, id: title, startsAt: Date.parse(utc), timeZone });
async function setup(t, cards, venueFavorites) {
  const doc = { createElement(tag) {
    const events = {};
    return { tag, children: [], ownerDocument: doc, hidden: false, textContent: '',
      setAttribute(key, value) { this[key] = value; },
      addEventListener(type, handler) { events[type] = handler; },
      fire(type) { events[type]({ preventDefault() {} }); },
      append(...items) { for (const el of items) { el.parent = this; this.children.push(el); } },
      replaceChildren(...items) { this.children = []; this.append(...items); },
      remove() { this.parent.children = this.parent.children.filter(el => el !== this); },
      get nextElementSibling() { return this.parent.children[this.parent.children.indexOf(this) + 1]; },
      get previousElementSibling() { return this.parent.children[this.parent.children.indexOf(this) - 1]; },
      focus() { doc.active = this; }, closest() { return null; },
      tree() { return [this, ...this.children.flatMap(el => el.tree())]; },
      querySelector(name) { return this.tree().find(el => el.tag === name); },
    };
  } };
  const root = doc.createElement('div'), requests = [];
  let child;
  const view = mountComePlayBrowse({ root, venueFavorites, handle: {
    opened: Promise.resolve({ areas: [{ id: 'area', label: 'Area' }] }), isCurrent: () => true,
    async list(...args) { requests.push(args); return { cards }; }, close() {},
  }, mountCard(options) { child = options; return { close() {} }; } });
  t.after(view.close);
  await view.ready;
  const find = id => root.tree().find(el => el.id === 'comePlayBrowse' + id);
  const set = (id, value) => { const select = find(id); select.value = value; select.fire('change'); };
  const articles = () => root.tree().filter(el => el.tag === 'article');
  const matches = () => articles().filter(card => card.children.some(el => !el.hidden && el.textContent === 'Matches your time'))
    .map(card => card.querySelector('h4').textContent);
  const browse = async () => { root.querySelector('form').fire('submit'); await new Promise(resolve => setImmediate(resolve)); };
  set('Area', 'area'); await browse();
  return { root, find, set, requests, articles, matches, browse, view, child: () => child,
    count: () => root.tree().find(el => el.role === 'status').textContent };
}

test('comparison uses the weekday and clock at each event, preserving all cards and the area-only request', async t => {
  // After the spring daylight-saving change, 01:00 UTC Monday is 18:00 Sunday in Los Angeles.
  const instant = '2027-03-15T01:00:00Z';
  const f = await setup(t, [event('Sunday event', instant, 'America/Los_Angeles'),
    { ...event('Monday tournament', instant, 'Asia/Tokyo'), kind: 'tournament' }]);
  const cards = f.articles();
  assert.match(cards[0].querySelector('time').textContent, /America\/Los_Angeles/);
  assert.match(cards[1].querySelector('time').textContent, /Asia\/Tokyo/);
  assert.deepEqual(f.root.querySelector('form').tree().filter(el => el.tag === 'select'), [f.find('Area')]);
  assert.equal(f.count(), '');
  assert.deepEqual(f.matches(), []);
  f.set('Day', 'Sunday');
  f.set('Time', 'Evening · 18:00–23:59');
  assert.deepEqual(f.matches(), ['Sunday event']);
  assert.equal(f.count(), 'Events matching your time · 1 of 2');
  f.set('Day', 'Monday');
  assert.equal(f.count(), 'Events matching your time · 0 of 2');
  f.set('Time', 'Morning · 06:00–11:59');
  assert.deepEqual(f.matches(), ['Monday tournament']);
  assert.ok(cards.every((card, i) => f.articles()[i] === card && !card.hidden));
  assert.deepEqual(f.requests, [['area']]);
  f.set('Day', ''); f.set('Time', '');
  assert.equal(f.count(), '');
  assert.ok(f.articles().every(card => card.children.every(el => el.hidden || !el.textContent.includes('your time'))));
});

test('time windows cover midnight and both endpoints without overlap', async t => {
  const clocks = ['00:00', '05:59', '06:00', '11:59', '12:00', '17:59', '18:00', '23:59'];
  const f = await setup(t, clocks.map(clock => event(clock, '2027-05-01T' + clock + ':00Z')));
  const windows = f.find('Time').children.slice(1);
  assert.equal(windows.length, 4);
  windows.forEach((option, index) => {
    f.set('Time', option.value);
    assert.deepEqual(f.matches(), clocks.slice(index * 2, index * 2 + 2));
  });
  assert.equal(f.requests.length, 1);
});

test('removed events leave the count, area changes clear results, and a fresh visit has no preference', async t => {
  const cards = [event('First', '2027-05-01T09:00:00Z'), event('Second', '2027-05-02T09:00:00Z')];
  const f = await setup(t, cards);
  f.set('Day', 'Saturday');
  f.articles()[0].querySelector('button').fire('click');
  assert.equal(f.child().id, 'First');
  f.child().onBack(true);
  assert.equal(f.count(), 'Events matching your time · 0 of 1');
  f.set('Area', 'another');
  assert.equal(f.articles().length, 0);
  assert.equal(f.root.querySelector('details').hidden, true);
  await f.browse();
  assert.equal(f.count(), 'Events matching your time · 1 of 2');
  assert.deepEqual(f.requests, [['area'], ['another']]);
  f.view.close();
  const fresh = await setup(t, cards);
  assert.equal(fresh.find('Day').value, '');
  assert.equal(fresh.find('Time').value, '');
  assert.equal(fresh.count(), '');
  const empty = await setup(t, []);
  assert.equal(empty.root.querySelector('details').hidden, true);
  assert.equal(empty.count(), 'No upcoming events in this area.');
});

test('device time applies the same day to simultaneous events across midnight without changing their published times', async t => {
  const instant = '2027-03-15T01:00:00Z';
  const f = await setup(t, [event('West', instant, 'America/Los_Angeles'), event('East', instant, 'Asia/Tokyo')]);
  const times = () => f.articles().map(a => a.querySelector('time').textContent);
  const original = times();
  const local = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(Date.parse(instant));
  f.set('Day', local);
  assert.equal(f.matches().length, 1);
  f.set('Zone', f.find('Zone').children[1].value);
  assert.deepEqual(f.matches(), ['West', 'East']);
  assert.deepEqual(times(), original);
  const visible = () => f.articles().filter(a => a.children.some(el => !el.hidden && el.textContent.startsWith('Device time · ')));
  assert.equal(visible().length, 2);
  f.set('Zone', '');
  assert.equal(f.matches().length, 1);
  assert.equal(visible().length, 0);
  assert.deepEqual(f.requests, [['area']]);
});

test('favorite public venues track the current area, repeated cards and withdrawn events without any extra fetch', async t => {
  const venueCaption = 'Community game room', instant = '2027-03-15T01:00:00Z';
  const saved = new Set();
  let changed, released = false;
  const f = await setup(t, [{ ...event('Sunday', instant), venueCaption }, { ...event('Other', instant), venueCaption }, event('No caption', instant)], {
    identify: async (area, label) => area + label, read: () => saved,
    set(id, enabled) { if (enabled) saved.add(id); else saved.delete(id); return true; },
    clear() { saved.clear(); return true; },
    onChange(fn) { changed = fn; return () => { released = true; }; },
  });
  const button = label => f.root.tree().find(el => el.tag === 'button' && el.textContent === label && !el.hidden);
  const favorites = () => f.articles().filter(el => el.tree().some(item => item.textContent === 'Favorite venue' && !item.hidden));
  const first = button('Save venue on this device');
  first.fire('click');
  assert.equal(favorites().length, 2);
  assert.equal(saved.size, 1);
  assert.deepEqual(f.requests, [['area']]);
  f.articles()[0].querySelector('button').fire('click');
  f.child().onBack(true);
  assert.equal(favorites().length, 1);
  first.fire('click');
  assert.equal(saved.size, 1);
  f.set('Area', 'another'); await f.browse();
  assert.equal(favorites().length, 0);
  saved.add('another' + venueCaption); changed();
  assert.equal(favorites().length, 2);
  button('Remove favorite venue').fire('click');
  assert.equal(favorites().length, 0);
  const details = f.root.tree().find(el => el.tag === 'details' && el.children[0].textContent.startsWith('Favorite venues'));
  details.open = true;
  button('Forget all favorite venues').fire('click');
  button('Cancel').fire('click');
  assert.equal(saved.size, 1);
  button('Forget all favorite venues').fire('click');
  button('Confirm removal').fire('click');
  assert.equal(saved.size, 0);
  f.view.close();
  assert.equal(released, true);
});

test('favorite public venue lookup cannot restore a card after leaving its area', async t => {
  let resolve, writes = 0;
  const f = await setup(t, [{ ...event('Old', '2027-03-15T01:00:00Z'), venueCaption: 'Old venue' }], {
    identify: () => new Promise(done => { resolve = done; }), read: () => new Set(),
    set() { writes++; }, onChange() { return () => {}; },
  });
  const button = f.articles()[0].tree().filter(el => el.tag === 'button').at(-1);
  f.set('Area', 'next'); resolve('late'); await new Promise(done => setImmediate(done));
  assert.ok(button.hidden);
  button.fire('click');
  assert.equal(writes, 0);
  assert.deepEqual(f.articles(), []);
});
