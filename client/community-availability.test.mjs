import assert from 'node:assert/strict';
import test from 'node:test';
import { createCommunityAvailabilityRequest, mountCommunityAvailability, clearCommunityAvailability } from './community-availability.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const normal = { mode: 'normal', revision: 0, now: 1000, expiresAt: null };
const active = { mode: 'ready', revision: 1, now: 1000, expiresAt: 7201000 };
const change = { mode: 'ready', revision: 0, durationMinutes: 120 };

function transport(t) {
  const lease = { status: 'authorized', targetAccountId: 'acct_a', sessionKey: {}, uid: 'a', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  const calls = [], results = { availability: normal, 'set-availability': active };
  const handle = createCommunityAvailabilityRequest({
    getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'token',
    async fetchImpl(path, init) {
      const operation = path.split('/').at(-1);
      assert.equal(path, '/api/community/social/' + operation);
      assert.equal(init.headers['x-account-target'], lease.targetAccountId);
      if (operation === 'capability') return Response.json({ enabled: true, syntheticOnly: true });
      calls.push({ operation, body: JSON.parse(init.body) });
      if (!results[operation]) throw new Error('Lost response');
      return Response.json({ targetAccountId: lease.targetAccountId, data: results[operation] });
    },
  }).open();
  t.after(handle.close);
  return { handle, lease, calls, results };
}
test('the status endpoint accepts only a mode, bounded duration and observed revision', async t => {
  const { handle, lease, calls, results } = transport(t);
  assert.deepEqual(await handle.availability(), normal);
  for (const bad of [{ mode: 'other' }, { mode: 'normal' }, { revision: -1 }, { durationMinutes: 0 },
    { durationMinutes: 999 }, { availability: ['sun-evening'] }, { location: 'private' }]) {
    assert.throws(() => handle.setAvailability({ ...change, ...bad }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  assert.deepEqual(await handle.setAvailability(change), active);
  assert.deepEqual(calls, [{ operation: 'availability', body: {} }, { operation: 'set-availability', body: change }]);
  for (const bad of [{ ...active, expiresAt: 1000 }, { ...active, expiresAt: null }, { ...active, availability: [] }, { ...normal, mode: 'other' }]) {
    results.availability = bad;
    await assert.rejects(handle.availability(), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  lease.profileEpoch++;
  await assert.rejects(handle.availability(), { code: 'COMMUNITY_SOCIAL_STALE' });
});

test('a lost receipt replays the exact duration and accepts the original expired override', async t => {
  const { handle, calls, results } = transport(t);
  delete results['set-availability'];
  const request = { ...change };
  await assert.rejects(handle.setAvailability(request), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  request.durationMinutes = 1440;
  results['set-availability'] = { ...normal, revision: 1, now: 9000000 };
  assert.equal((await handle.retry()).mode, 'normal');
  assert.deepEqual(calls[0], calls[1]);
});

function storage() {
  const data = new Map();
  return { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key), dump: () => JSON.stringify([...data]) };
}
function mount(t, localStorage = storage(), accountId = 'acct_a', starting = normal, scheduleHandle, publication = {}, win = { localStorage }) {
  const state = { active: true, changes: [], writes: [], result: starting, reads: 0 };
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
        setAttribute(name, value) { this[name] = value; }, addEventListener(event, fn) { this[event] = fn; },
        tree() { return [this, ...this.children.flatMap(el => el.tree())]; },
        contains(node) { return this.tree().includes(node); },
      };
    },
  };
  const root = doc.createElement('main');
  const handle = {
    isCurrent: () => !state.closed, close() { state.closed = true; }, hasUncertain: () => !!state.pending,
    async availability(input) { state.reads++; state.input = input; return state.result; },
    async setAvailability(input) { state.writes.push(input); if (state.pending) throw Error('Lost'); return state.result; },
    async retry() { state.retried = true; return state.result; },
  };
  const view = mountCommunityAvailability({ root, handle, scheduleHandle, accountId, ...publication, listingAvailability: ['sun-evening'],
    isCurrent: () => state.active, onChange: value => state.changes.push(value) });
  t.after(view.close);
  const get = text => root.tree().find(el => el.textContent === text);
  const slot = key => root.tree().find(el => el.tag === 'input' && el.value === key);
  function check(key, value) { const input = slot(key); input.checked = value; input.change(); }
  function select(label, value) { get(label).children[0].value = String(value); }
  return { ...view, get ready() { return view.ready; }, check, select, slot, get, click: label => get(label).click(), state, root,
    text: () => root.tree().map(el => el.textContent).join(' '), listeners };
}

const publication = { publicRoster: [{ commander: 'Rin' }, { commander: 'Jax' }, { commander: 'Rin' }], publicationRevision: 12 };
const subset = { publicationRevision: 12, positions: [0, 2] };
const opt = 'Choose published decks for this status';
const toggle = (view, text, checked) => {
  const box = view.get(text).parent.children[0];
  box.checked = checked;
  box.change();
};

test('published status windows require opt-in, exact sorted positions and a matching active receipt', async t => {
  const { handle, calls, results } = transport(t);
  const request = { deckWindow: true };
  results.availability = { ...active, deckWindow: subset };
  await assert.rejects(handle.availability(), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  assert.deepEqual(await handle.availability(request), results.availability);
  assert.deepEqual(calls.at(-1).body, request);
  for (const invalid of [{ deckWindow: false }, { ...request, positions: [] }]) assert.throws(() => handle.availability(invalid));
  for (const deckWindow of [{ ...subset, publicationRevision: 0 }, { ...subset, commander: 'Rin' },
    ...[[], [1, 0], [1, 1], [-1], [6], [1.5], ['1'], Array(1)].map(positions => ({ ...subset, positions }))]) {
    assert.throws(() => handle.setAvailability({ ...change, deckWindow }), { code: 'COMMUNITY_SOCIAL_INPUT' });
    results.availability = { ...active, deckWindow };
    await assert.rejects(handle.availability(request), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  for (const state of [{ ...normal, deckWindow: subset }, { ...active, deckWindow: null },
    { ...active, mode: 'unavailable', deckWindow: subset }]) {
    results.availability = state;
    await assert.rejects(handle.availability(request), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  assert.throws(() => handle.setAvailability({ ...change, mode: 'unavailable', deckWindow: subset }));
  await handle.setAvailability({ ...change, deckWindow: null });
  assert.equal(calls.at(-1).body.deckWindow, null);
  results['set-availability'] = { ...active, deckWindow: { ...subset, positions: [1] } };
  const payload = structuredClone({ ...change, deckWindow: subset });
  await assert.rejects(handle.setAvailability(payload), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  payload.deckWindow.positions.pop();
  results['set-availability'] = { ...active, deckWindow: subset };
  assert.deepEqual((await handle.retry()).deckWindow, subset);
  assert.deepEqual(calls.at(-1), calls.at(-2));
});

test('published choices are explicit, ordered and separate from private Tonight and weekly settings', async t => {
  const local = storage(), view = mount(t, local, 'acct_a', normal, undefined, publication);
  await view.ready;
  assert.deepEqual(view.state.input, { deckWindow: true });
  assert.match(view.text(), /private Tonight/);
  assert.equal(view.get(opt).parent.children[0].checked, false);
  toggle(view, opt, true);
  view.click('Set temporary status');
  assert.equal(view.state.writes.length, 0);
  toggle(view, '3. Rin', true);
  toggle(view, '1. Rin', true);
  view.state.result = { ...active, deckWindow: subset };
  view.click('Set temporary status'); await settle();
  assert.deepEqual(view.state.writes.pop(), { ...change, deckWindow: subset });
  assert.deepEqual(view.current().deckWindow, subset);
  assert.equal(view.get('3. Rin').parent.children[0].checked, true);
  view.current().deckWindow.positions.pop();
  assert.deepEqual(view.current().deckWindow, subset);
  toggle(view, opt, false);
  view.state.result = { ...active, revision: 2, mode: 'connections' };
  view.select('Status', 'connections');
  view.click('Set temporary status'); await settle();
  assert.deepEqual(view.state.writes.pop(), { ...change, revision: 1, mode: 'connections', deckWindow: null });
  assert.equal(view.current().deckWindow, undefined);
  toggle(view, opt, true);
  view.select('Status', 'unavailable');
  view.get('Status').children[0].change();
  view.state.result = { ...active, revision: 3, mode: 'unavailable' };
  view.click('Set temporary status'); await settle();
  assert.deepEqual(view.state.writes.pop(), { ...change, revision: 2, mode: 'unavailable' });
  assert.equal(local.dump(), '[]');
});

test('same-mode updates and expiry retire published choices, stale listings never reuse positions', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 9000000000 });
  const view = mount(t, storage(), 'acct_a', active, undefined, publication);
  await view.ready;
  for (const deckWindow of [subset, { ...subset, publicationRevision: 13 }, { ...subset, positions: [3] }, subset]) {
    view.state.result = { ...active, deckWindow };
    view.listeners.visibilitychange(); await settle();
    assert.deepEqual(view.current().deckWindow, deckWindow === subset ? subset : undefined);
    assert.equal(view.current().listingMismatch, deckWindow === subset ? undefined : true);
    if (deckWindow !== subset) {
      assert.match(view.text(), /Reopen Nearby/);
      assert.equal(view.get('Set temporary status'), undefined);
      assert.ok(view.get('Clear status'));
    }
  }
  assert.deepEqual(view.state.changes[0].deckWindow, subset);
  view.state.result = normal;
  t.mock.timers.tick(7200000);
  assert.equal(view.current().deckWindow, undefined);
  await settle();
  assert.deepEqual(view.state.changes.at(-1), { availability: null, mode: null });
  assert.deepEqual(view.state.writes, []);
  const legacy = mount(t); await legacy.ready;
  assert.equal(legacy.state.input, undefined);
  assert.equal(legacy.get(opt), undefined);
});

test('the shared 21-slot weekly grid stays separate from status, listing and other accounts', async t => {
  const local = storage(), view = mount(t, local);
  await view.ready;
  assert.equal(view.root.tree().filter(el => el.tag === 'input').length, 21);
  assert.match(view.text(), /Search uses local times/);
  assert.equal(view.slot('sun-evening').checked, true);
  assert.deepEqual(view.current(), { availability: null, mode: null });
  view.check('sun-evening', false);
  assert.deepEqual(view.current().availability, []);
  view.check('sat-afternoon', true); view.check('mon-morning', true);
  assert.deepEqual(view.state.changes.at(-1), { availability: ['mon-morning', 'sat-afternoon'], mode: null });
  assert.equal(view.state.writes.length, 0);
  view.close();
  const other = mount(t, local, 'acct_b'); await other.ready;
  assert.equal(other.current().availability, null);
  other.check('wed-afternoon', true);
  const restored = mount(t, local); await restored.ready;
  assert.deepEqual(restored.current().availability, ['mon-morning', 'sat-afternoon']);
  restored.click('Use listing times');
  assert.equal(restored.current().availability, null);
  restored.check('sun-evening', false);
  const empty = mount(t, local); await empty.ready;
  assert.deepEqual(empty.current().availability, []);
  clearCommunityAvailability('acct_a', { localStorage: local });
  assert.doesNotMatch(local.dump(), /acct_a/);
  assert.match(local.dump(), /acct_b/);
});

test('all four intents require explicit application and clearing preserves the private weekly grid', async t => {
  const local = storage(), view = mount(t, local); await view.ready;
  view.check('mon-evening', true);
  const saved = local.dump();
  for (const mode of ['ready', 'planning', 'connections', 'unavailable']) {
    view.select('Status', mode);
    assert.equal(view.state.writes.length, 0);
    view.state.result = { ...active, mode };
    view.click('Set temporary status'); await settle();
    assert.deepEqual(view.state.writes.pop(), { ...change, mode });
    assert.equal(view.current().mode, mode);
    view.state.result = normal;
    view.click('Clear status'); await settle();
    assert.deepEqual(view.state.writes.pop(), { revision: 1, durationMinutes: 0, mode: 'normal' });
    assert.equal(view.current().mode, null);
    assert.equal(local.dump(), saved);
  }
});

test('expiry is based on server time and a foreground recheck picks up another session', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 9000000000 });
  const view = mount(t, storage(), 'acct_a', active);
  await view.ready;
  view.state.result = normal;
  t.mock.timers.tick(7200000); await settle();
  assert.equal(view.state.reads, 2);
  assert.equal(view.state.changes.at(-1).mode, null);
  view.state.result = { ...active, mode: 'planning' };
  view.listeners.visibilitychange(); await settle();
  assert.equal(view.state.changes.at(-1).mode, 'planning');
  view.close();
  assert.equal(view.listeners.visibilitychange, undefined);
});

test('stale controls cannot write, lost changes require an explicit retry and retired views ignore late reads', async t => {
  const view = mount(t); await view.ready;
  const stale = view.get('Set temporary status');
  view.state.pending = true;
  stale.click(); await settle();
  view.listeners.visibilitychange(); stale.click();
  assert.equal(view.state.writes.length, 1);
  assert.equal(view.state.reads, 1);
  assert.equal(view.current().mode, 'unavailable');
  view.state.result = active;
  view.click('Retry same change'); await settle();
  assert.equal(view.state.retried, true);
  assert.equal(view.current().mode, 'ready');
  view.state.active = false;
  view.check('sun-evening', false);
  assert.equal(view.text(), '');
  const gate = Promise.withResolvers(), late = mount(t, storage(), 'acct_a', gate.promise);
  late.close(); gate.resolve(active); await late.ready;
  assert.deepEqual(late.state.changes, []);
  assert.equal(late.text(), '');
});

test('reading never traps navigation, pending writes do and failures preserve weekly preferences', async t => {
  const gate = Promise.withResolvers(), view = mount(t, storage(), 'acct_a', gate.promise);
  assert.equal(view.canClose(), true);
  gate.resolve(normal); await view.ready;
  view.check('sun-evening', false);
  const write = Promise.withResolvers();
  view.state.result = write.promise;
  view.click('Set temporary status');
  assert.equal(view.canClose(), false);
  write.reject(new Error('Private detail')); await settle();
  assert.equal(view.canClose(), true);
  assert.doesNotMatch(view.text(), /Private detail/);
  assert.deepEqual(view.current(), { mode: 'unavailable', availability: [] });
  view.state.result = normal;
  view.click('Refresh status'); await settle();
  assert.deepEqual(view.current(), { mode: null, availability: [] });
});

test('invalid or inaccessible storage cannot insert arbitrary slots into a search', async t => {
  for (const local of [{}, { getItem: () => '["sun-evening","secret"]' }]) {
    const view = mount(t, local);
    await view.ready;
    assert.deepEqual(view.current().availability, []);
    assert.equal(view.current().scheduleUnavailable, true);
    assert.doesNotMatch(view.text(), /secret/);
    view.check('mon-morning', true);
    assert.deepEqual(view.current().availability, ['mon-morning']);
    assert.match(view.text(), /only last on this screen/);
    assert.deepEqual(view.state.writes, []);
  }
});

function accountWeek(slots, revision = 1) {
  const state = { row: { slots, revision }, writes: [], reads: 0, retries: 0 };
  return {
    state, isCurrent: () => !state.closed, close() { state.closed = true; },
    hasUncertain: () => !!state.lost,
    async week() {
      state.reads++;
      if (state.fail) throw Error('Cannot read');
      return structuredClone(state.row);
    },
    async setWeek(change) {
      state.writes.push(structuredClone(change));
      if (change.revision !== state.row.revision) throw Object.assign(Error(), { code: 'COMMUNITY_SOCIAL_CONFLICT' });
      state.row = { revision: change.revision + 1, slots: change.slots };
      if (state.lost) throw Error('Lost');
      return structuredClone(state.row);
    },
    async retry() { state.retries++; state.lost = false; return structuredClone(state.row); },
  };
}

test('a private account week fills a fresh grid in memory and explicit device choices take priority', async t => {
  const local = storage(), account = accountWeek(['mon-morning']);
  const view = mount(t, local, 'acct_a', normal, account);
  assert.equal(view.current().scheduleUnavailable, true);
  await view.ready;
  assert.deepEqual(view.current(), { availability: ['mon-morning'], mode: null });
  assert.equal(view.slot('mon-morning').checked, true);
  assert.equal(view.slot('sun-evening').checked, false);
  assert.equal(local.dump(), '[]');
  view.click('Use any time');
  view.check('wed-afternoon', true);
  assert.deepEqual(account.state.writes, []);
  view.close();
  assert.equal(account.state.closed, true);
  const second = accountWeek(['mon-morning']);
  const restored = mount(t, local, 'acct_a', normal, second);
  await restored.ready;
  assert.deepEqual(restored.current().availability, ['wed-afternoon']);
  restored.click('Use account schedule');
  assert.deepEqual(restored.current().availability, ['mon-morning']);
  assert.equal(local.dump(), '[]');
  restored.click('Use listing times');
  assert.equal(restored.slot('sun-evening').checked, true);
  assert.equal(restored.current().availability, null);
  assert.deepEqual(second.state.writes, []);
});

test('saving any time is distinct from confirmed account clearing and neither changes status', async t => {
  const account = accountWeek(null, 0);
  const view = mount(t, storage(), 'acct_a', active, account);
  await view.ready;
  assert.equal(view.current().availability, null);
  view.click('Use any time');
  assert.deepEqual(account.state.writes, []);
  view.click('Save to account');
  assert.equal(view.canClose(), false);
  await settle();
  assert.deepEqual(account.state.writes, [{ revision: 0, slots: [] }]);
  view.click('Use account schedule');
  assert.deepEqual(view.current(), { availability: [], mode: 'ready' });
  view.click('Clear account copy');
  const stale = view.get('Confirm clear');
  view.click('Cancel');
  stale.click();
  assert.equal(account.state.writes.length, 1);
  view.click('Clear account copy');
  view.click('Confirm clear');
  await settle();
  assert.deepEqual(account.state.writes[1], { revision: 1, slots: null });
  assert.deepEqual(view.current(), { availability: null, mode: 'ready' });
  assert.equal(view.slot('sun-evening').checked, true);
  assert.deepEqual(view.state.writes, []);
});

test('failed reads pause suggestions until recovery or an explicit local choice', async t => {
  const account = accountWeek(['mon-morning']);
  account.state.fail = true;
  const view = mount(t, storage(), 'acct_a', normal, account);
  await view.ready;
  assert.deepEqual(view.current(), { availability: [], scheduleUnavailable: true, mode: null });
  assert.equal(view.slot('sun-evening').checked, false);
  assert.equal(view.get('Save to account'), undefined);
  account.state.fail = false;
  view.listeners.visibilitychange();
  await settle();
  assert.deepEqual(view.state.changes.at(-1), { availability: ['mon-morning'], mode: null });
  account.state.fail = true;
  view.click('Refresh account schedule');
  await settle();
  assert.equal(view.current().scheduleUnavailable, true);
  view.click('Use any time');
  view.listeners.visibilitychange();
  await settle();
  assert.deepEqual(view.current(), { availability: [], mode: null });
  assert.deepEqual(account.state.writes, []);
});

test('conflicts require refresh and uncertain retries preserve edits made on this device', async t => {
  const account = accountWeek(null, 0);
  const view = mount(t, storage(), 'acct_a', normal, account);
  await view.ready;
  view.check('mon-morning', true);
  account.state.row = { revision: 1, slots: ['wed-afternoon'] };
  view.click('Save to account');
  await settle();
  assert.match(view.text(), /changed elsewhere/);
  assert.equal(view.get('Save to account'), undefined);
  view.click('Refresh account schedule');
  await settle();
  assert.deepEqual(view.current().availability, ['mon-morning', 'sun-evening']);
  account.state.lost = true;
  view.click('Save to account');
  view.check('sun-evening', false);
  await settle();
  view.listeners.visibilitychange();
  await settle();
  assert.equal(account.state.reads, 2);
  view.click('Retry schedule change');
  await settle();
  assert.equal(account.state.retries, 1);
  assert.equal(account.state.writes.length, 2);
  assert.deepEqual(account.state.row, { revision: 2, slots: ['mon-morning', 'sun-evening'] });
  assert.deepEqual(view.current().availability, ['mon-morning']);
  assert.equal(view.canClose(), true);
});

test('weekly clock preview is local only, tracks selected days and clears when hidden', async t => {
  const local = storage(), view = mount(t, local);
  await view.ready;
  const clocks = view.get('Compare with device time').parent;
  clocks.open = true;
  clocks.toggle();
  const select = view.get('Playing area time zone').children[0];
  const saved = local.dump(), changes = view.state.changes.length;
  select.value = 'America/New_York'; select.change();
  assert.match(view.text(), /Area · Sun, .*18:00–Mon, .*00:00/);
  assert.match(view.text(), /Device · [A-Z][a-z]{2}, /);
  assert.equal(local.dump(), saved);
  assert.equal(view.state.changes.length, changes);
  assert.deepEqual(view.state.writes, []);
  view.check('sun-evening', false);
  assert.match(view.text(), /Any time selected/);
  view.check('mon-morning', true);
  assert.match(view.text(), /Area · Mon, .*06:00–12:00/);
  view.root.ownerDocument.hidden = true;
  view.listeners.visibilitychange();
  assert.doesNotMatch(view.text(), /Area · Mon,/);
});

test('same commander summaries show their published estimates and keep the original positions', async t => {
  const view = mount(t, storage(), 'acct_a', normal, undefined, { publicationRevision: 12,
    publicRoster: [{ commander: 'Rin', bracket: 2, pace: 9 }, { commander: 'Rin', bracket: 4, pace: 5 }] });
  await view.ready;
  toggle(view, opt, true);
  toggle(view, '2. Rin · bracket 4 · turn 5', true);
  view.state.result = { ...active, deckWindow: { publicationRevision: 12, positions: [1] } };
  view.click('Set temporary status'); await settle();
  assert.deepEqual(view.current().deckWindow.positions, [1]);
});


test('foreground searches wait for both the current status and account week in either order', async t => {
  for (const last of ['week', 'status']) {
    const account = accountWeek(['sat-evening']);
    const view = mount(t, storage(), 'acct_a', normal, account, publication);
    await view.ready;
    const week = Promise.withResolvers(), status = Promise.withResolvers();
    account.week = () => week.promise;
    view.state.result = status.promise;
    view.listeners.visibilitychange();
    let resumed;
    const read = view.ready.then(() => { resumed = view.current(); });
    const finishWeek = () => week.resolve({ revision: 2, slots: ['mon-morning'] });
    const finishStatus = () => status.resolve({ ...active, deckWindow: subset });
    if (last === 'week') finishStatus(); else finishWeek();
    await settle();
    assert.equal(resumed, undefined);
    if (last === 'week') finishWeek(); else finishStatus();
    await read;
    assert.deepEqual(resumed, { mode: 'ready', availability: ['mon-morning'], deckWindow: subset });
    view.close();
  }
});

test('foreground checks do not reuse the answer from a pre-background read', async t => {
  const initial = Promise.withResolvers(), pending = Promise.withResolvers();
  const view = mount(t, storage(), 'acct_a', initial.promise);
  view.root.ownerDocument.hidden = true;
  view.listeners.visibilitychange();
  view.root.ownerDocument.hidden = false;
  view.state.result = pending.promise;
  view.listeners.visibilitychange();
  let resumed;
  const read = view.ready.then(() => { resumed = view.current(); });
  initial.resolve(normal);
  await new Promise(setImmediate);
  assert.equal(view.state.reads, 2);
  assert.equal(resumed, undefined);
  pending.resolve({ ...active, mode: 'unavailable' });
  await read;
  assert.equal(resumed.mode, 'unavailable');
});


test('failed weekly changes cannot restore broader device or account times on return', async t => {
  const local = storage(), sessionStorage = storage();
  const win = { localStorage: local, sessionStorage };
  const open = (browser, id = 'acct_a') => mount(t, local, id, normal, accountWeek(['sat-evening']), {}, browser);
  const view = open(win);
  await view.ready;
  view.click('Use any time');
  const set = local.setItem;
  local.setItem = () => { throw Error('Full'); };
  view.check('mon-morning', true);
  assert.deepEqual(view.current().availability, ['mon-morning']);
  assert.doesNotMatch(sessionStorage.dump(), /morning|evening/);
  view.close();
  const reload = open({ ...win });
  await reload.ready;
  assert.equal(reload.current().scheduleUnavailable, true);
  assert.equal(reload.get('Save to account'), undefined);
  assert.match(reload.text(), /paused/i);
  const other = open(win, 'acct_b');
  await other.ready;
  assert.deepEqual(other.current().availability, ['sat-evening']);
  local.setItem = set;
  reload.check('mon-morning', true);
  assert.equal(reload.current().scheduleUnavailable, undefined);
  assert.equal(sessionStorage.dump(), '[]');
  const recovered = open({ ...win });
  await recovered.ready;
  assert.deepEqual(recovered.current().availability, ['mon-morning']);
});

test('failed device schedule removal stays paused in memory until an explicit choice', async t => {
  const local = storage(), win = { localStorage: local };
  const open = () => mount(t, local, 'acct_a', normal, accountWeek(['sat-evening']), {}, win);
  const first = open();
  await first.ready;
  first.click('Use any time');
  local.removeItem = () => { throw Error('Unavailable'); };
  first.click('Use account schedule');
  first.close();
  const second = open();
  await second.ready;
  assert.equal(second.current().scheduleUnavailable, true);
  second.click('Use account schedule');
  assert.deepEqual(second.current().availability, ['sat-evening']);
  assert.equal(second.current().scheduleUnavailable, undefined);
});


test('device week follows the latest same-account tab change and rejects stale grid edits', async t => {
  const local = storage(), account = accountWeek(['mon-morning']);
  const listeners = new Map();
  const win = { localStorage: local, addEventListener: (k, fn) => listeners.set(k, fn),
    removeEventListener: (k, fn) => { if (listeners.get(k) === fn) listeners.delete(k); } };
  const view = mount(t, local, 'acct_a', normal, account, {}, win);
  await view.ready;
  const key = 'fivefold-arc:nearby-week:v1:acct_a';
  const notify = listeners.get('storage');
  const stale = view.slot('mon-morning');
  local.setItem(key, '["sat-evening"]');
  notify({ key: key + 'other' });
  assert.equal(view.state.changes.length, 0);
  notify({ key, newValue: '["tue-morning"]' });
  assert.deepEqual(view.current().availability, ['sat-evening']);
  stale.checked = false;
  stale.change();
  assert.equal(local.getItem(key), '["sat-evening"]');
  assert.equal(view.state.changes.length, 1);
  assert.equal(account.state.reads, 1);
  local.setItem(key, 'invalid');
  notify({ key });
  assert.equal(view.current().scheduleUnavailable, true);
  assert.equal(view.get('Save to account'), undefined);
  account.state.row = { revision: 2, slots: ['tue-evening'] };
  local.removeItem(key);
  notify({ key: null });
  assert.equal(view.current().scheduleUnavailable, true);
  await view.ready;
  assert.deepEqual(view.current().availability, ['tue-evening']);
  assert.equal(account.state.reads, 2);
  assert.equal(account.state.writes.length, 0);
  view.close();
  assert.equal(listeners.size, 0);
});
