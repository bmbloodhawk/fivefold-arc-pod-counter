import assert from 'node:assert/strict';
import test from 'node:test';
import { mountRequestActivity, forgetRequestActivity } from './community-request-activity.mjs';

function events() {
  const map = new Map();
  return {
    addEventListener(type, fn) { map.set(type, fn); },
    removeEventListener(type, fn) { if (map.get(type) === fn) map.delete(type); },
    fire(type = 'click', value) { return map.get(type)?.(value); },
    listeners: () => map.size,
  };
}
function fixture(t, time = new Date(2026, 7, 1, 12)) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: time.valueOf() });
  const data = new Map();
  const win = { ...events(), localStorage: {
    getItem: key => data.get(key), removeItem: key => data.delete(key), setItem: (key, value) => data.set(key, value),
  } };
  const doc = { ...events(), defaultView: win, createElement(tag) {
    return { ...events(), tag, ownerDocument: doc, children: [], textContent: '', setAttribute() {},
      append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
      tree() { return [this, ...this.children.flatMap(el => el.tree())]; },
      contains(el) { return this.tree().includes(el); },
    };
  } };
  const state = { current: true, allowed: true, calls: [], closed: 0, opened: [], active: true };
  function mount(accountId = 'acct_test') {
    const root = doc.createElement('div');
    const view = mountRequestActivity({ root, accountId, canShow: () => state.allowed, isCurrent: () => state.current,
      onOpen: kind => state.opened.push(kind), openSocial: () => ({
        close() { state.closed++; }, isCurrent: () => state.active,
        async pending(input, signal) {
          state.calls.push({ input, signal });
          return state.gate?.promise ?? { counts: Object.fromEntries(input.kinds.map(name => [name, 3])) };
        },
      }),
    });
    t.after(view.close);
    const find = title => root.tree().find(el => el.textContent === title);
    const panel = root.children[0];
    function toggle(open) { panel.open = open; panel.fire('toggle'); }
    function set(title, value) {
      const input = find(title).parent.children[0];
      if (input.type === 'checkbox') input.checked = value;
      else input.value = value;
      input.fire('change');
    }
    return { ...view, panel, find, toggle, set, read: () => find('Check activity').fire(),
      text: () => root.tree().map(el => el.textContent).join(' ') };
  }
  return { doc, win, data, state, mount, ...mount() };
}

test('collapsed and muted by default, checks only selected counts on demand and opens a single category', async t => {
  const f = fixture(t);
  assert.ok(!f.panel.open);
  await f.read();
  f.toggle(true);
  await f.read();
  assert.equal(f.data.size, 0);
  assert.equal(f.state.calls.length, 0);
  f.set('Chat invitations', true);
  f.set('Friend requests', true);
  f.set('Pod message requests', true);
  f.set('Pod message requests', false);
  assert.equal(f.state.calls.length, 0);
  await f.read();
  assert.deepEqual(f.state.calls[0].input, { kinds: ['friends', 'permissions'] });
  assert.equal(f.state.closed, 1);
  assert.deepEqual(JSON.parse([...f.data.values()][0]), { kinds: ['friends', 'permissions'], hours: null });
  assert.ok(f.find('Friend requests · 3'));
  assert.equal(f.find('Pod message requests · 3'), undefined);
  const action = f.find('Chat invitations · 3');
  action.fire(); action.fire();
  assert.deepEqual(f.state.opened, ['permissions']);
  assert.doesNotMatch(f.text(), /· 3/);
  f.close();
  assert.equal(f.win.listeners() + f.doc.listeners(), 0);
  assert.equal(f.text(), '');
});

test('device quiet hours hide counts at the boundary and never fetch automatically after midnight or expiry', async t => {
  const f = fixture(t, new Date(2026, 7, 1, 21, 59, 48));
  f.toggle(true);
  f.set('Quiet hours', true);
  f.set('Pod message requests', true);
  await f.read();
  t.mock.timers.tick(11999);
  assert.ok(f.find('Pod message requests · 3'));
  t.mock.timers.tick(1);
  assert.doesNotMatch(f.text(), /· 3/);
  await f.read();
  assert.match(f.text(), /paused during quiet hours/);
  t.mock.timers.tick(9 * 3600000);
  await f.read();
  assert.equal(f.state.calls.length, 1);
  t.mock.timers.tick(3600000);
  assert.equal(f.state.calls.length, 1);
  await f.read();
  assert.equal(f.state.calls.length, 2);
  t.mock.timers.tick(29999);
  assert.ok(f.find('Pod message requests · 3'));
  t.mock.timers.tick(1);
  assert.doesNotMatch(f.text(), /· 3/);
  f.set('Start', '08:00');
  await f.read();
  assert.equal(f.state.calls.length, 2);
  f.set('Start', '07:00'); f.set('End', '09:00');
  await f.read();
  assert.equal(f.state.calls.length, 2);
});

test('each lifecycle event aborts pending reads, ignores late results and removes stale count buttons', async t => {
  const f = fixture(t);
  f.toggle(true); f.set('Friend requests', true);
  const key = [...f.data.keys()][0];
  for (const stop of [f.clear, () => f.toggle(false), () => f.win.fire('pagehide'), () => f.win.fire('storage', { key }),
    () => { f.doc.hidden = true; f.doc.fire('visibilitychange'); }, () => t.mock.timers.tick(30000)]) {
    f.state.gate = undefined;
    f.doc.hidden = false; f.toggle(true);
    await f.read();
    const stale = f.find('Friend requests · 3');
    stop(); stale.fire();
    assert.doesNotMatch(f.text(), /· 3/);
    f.doc.hidden = false; f.toggle(true);
    f.state.gate = Promise.withResolvers();
    const held = f.read(), count = f.state.calls.length;
    await f.read();
    assert.equal(f.state.calls.length, count);
    stop();
    assert.equal(f.state.calls.at(-1).signal.aborted, true);
    f.state.gate.resolve({ counts: { friends: 3 } });
    await held;
    assert.doesNotMatch(f.text(), /· 3/);
    assert.equal(f.state.closed, count);
  }
  assert.deepEqual(f.state.opened, []);
});

test('playing, retired handles, lost account access and failed reads suppress results', async t => {
  const f = fixture(t);
  f.toggle(true); f.set('Friend requests', true);
  f.state.allowed = false;
  await f.read();
  assert.equal(f.state.calls.length, 0);
  f.state.allowed = true;
  await f.read();
  f.state.allowed = false;
  f.find('Friend requests · 3').fire();
  assert.deepEqual(f.state.opened, []);
  for (const key of ['allowed', 'active', 'current']) {
    f.state.allowed = true;
    f.state.gate = Promise.withResolvers();
    const held = f.read();
    f.state[key] = false;
    f.state.gate.resolve({ counts: { friends: 3 } });
    await held;
    assert.doesNotMatch(f.text(), /· 3/);
    f.state[key] = true;
  }
  f.state.gate = Promise.withResolvers();
  const failed = f.read();
  f.state.gate.reject(Error('Private info'));
  await failed;
  assert.match(f.text(), /Could not check/);
  assert.doesNotMatch(f.text(), /Private info/);
});

test('settings are isolated per account and clearing preferences removes counts without another read', async t => {
  const f = fixture(t);
  f.toggle(true); f.set('Friend requests', true);
  f.close();
  const other = f.mount('acct_other');
  other.toggle(true);
  await other.read();
  assert.equal(f.state.calls.length, 0);
  other.set('Chat invitations', true);
  other.close();
  const same = f.mount();
  same.toggle(true);
  await same.read();
  assert.ok(same.find('Friend requests · 3'));
  assert.equal(forgetRequestActivity(f.win, 'acct_test'), true);
  f.win.fire('storage', { key: null });
  assert.doesNotMatch(same.text(), /· 3/);
  await same.read();
  assert.equal(f.state.calls.length, 1);
  assert.equal(f.data.size, 1);
  assert.equal(forgetRequestActivity(f.win, 'bad'), false);
});

test('automatic visits are optional, scoped, throttled and never store the displayed count', async t => {
  const f = fixture(t);
  f.toggle(true);
  f.set('Friend requests', true);
  f.toggle(false);
  await f.checkOnOpen();
  assert.equal(f.state.calls.length, 0);
  f.toggle(true);
  f.set('Chat invitations', true);
  f.set('Check when I open Community', true);
  f.close();
  const other = f.mount('acct_other');
  await other.checkOnOpen();
  assert.equal(f.state.calls.length, 0);
  other.close();
  const visit = f.mount();
  await visit.checkOnOpen();
  assert.deepEqual(f.state.calls[0].input.kinds, ['friends', 'permissions']);
  assert.ok(visit.find('Request activity · 6 pending'));
  assert.deepEqual(JSON.parse([...f.data.values()][0]), { kinds: ['friends', 'permissions'], hours: null, auto: true });
  visit.toggle(true);
  visit.find('Friend requests · 3').fire();
  assert.deepEqual(f.state.opened, ['friends']);
  assert.ok(visit.find('Request activity'));
  visit.close();
  const next = f.mount();
  await next.checkOnOpen();
  assert.equal(f.state.calls.length, 1);
  t.mock.timers.tick(60000);
  assert.equal(f.state.calls.length, 1);
  await next.checkOnOpen();
  assert.ok(next.find('Request activity · 6 pending'));
  t.mock.timers.tick(30000);
  assert.doesNotMatch(next.text(), /pending$|· 6/);
  assert.equal(f.state.calls.length, 2);
});

test('automatic checks stay silent across quiet hours, play, recovery, late responses and revoked preferences', async t => {
  const f = fixture(t, new Date(2026, 7, 1, 23));
  f.toggle(true);
  for (const label of ['Friend requests', 'Check when I open Community', 'Quiet hours']) f.set(label, true);
  f.close();
  const visit = f.mount();
  await visit.checkOnOpen();
  f.state.allowed = false;
  t.mock.timers.tick(10 * 3600000);
  await visit.checkOnOpen();
  f.state.allowed = true;
  f.doc.hidden = true;
  await visit.checkOnOpen();
  f.doc.hidden = false;
  assert.equal(f.state.calls.length, 0);
  for (const stop of [() => { f.state.allowed = false; }, () => visit.clear(), () => {
    forgetRequestActivity(f.win, 'acct_test');
    f.win.fire('storage', { key: null });
  }]) {
    f.state.allowed = true;
    f.state.gate = Promise.withResolvers();
    const held = visit.checkOnOpen();
    stop();
    f.state.gate.resolve({ counts: { friends: 2 } });
    await held;
    assert.doesNotMatch(visit.text(), /· 2/);
    t.mock.timers.tick(61000);
  }
  await visit.checkOnOpen();
  assert.equal(f.state.calls.length, 3);
});

test('switching between two opted-in accounts does not reset the one-minute check for either', async t => {
  const f = fixture(t);
  f.close();
  for (const id of ['acct_one', 'acct_two', 'acct_one', 'acct_two']) {
    const view = f.mount(id);
    view.toggle(true);
    view.set('Friend requests', true);
    view.set('Check when I open Community', true);
    view.toggle(false);
    await view.checkOnOpen();
    view.close();
  }
  assert.equal(f.state.calls.length, 2);
  t.mock.timers.tick(60000);
  await f.mount('acct_one').checkOnOpen();
  assert.equal(f.state.calls.length, 3);
});

test('an unsaved mute cannot revive an earlier automatic check in this tab', async t => {
  const f = fixture(t);
  f.toggle(true);
  f.set('Friend requests', true);
  f.set('Check when I open Community', true);
  const original = f.win.localStorage.setItem;
  f.win.localStorage.setItem = () => { throw new Error('Storage full'); };
  f.set('Check when I open Community', false);
  assert.match(f.text(), /Could not save/);
  f.close();
  f.win.localStorage.setItem = original;
  const next = f.mount();
  await next.checkOnOpen();
  assert.equal(f.state.calls.length, 0);
  next.toggle(true);
  assert.match(next.text(), /muted/);
  next.set('Friend requests', true);
  next.set('Check when I open Community', true);
  next.close();
  await f.mount().checkOnOpen();
  assert.equal(f.state.calls.length, 1);
});
