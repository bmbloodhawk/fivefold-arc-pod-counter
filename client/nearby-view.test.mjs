import assert from 'node:assert/strict';
import test from 'node:test';
import { mountNearbyView } from './nearby-view.mjs';
import { mountNearbyPublication } from './nearby-publication-view.mjs';

function createRoot() {
  const docListeners = new Map();
  const doc = {
    hidden: false,
    addEventListener(event, listener) { docListeners.set(event, listener); },
    removeEventListener(event, listener) { if (docListeners.get(event) === listener) docListeners.delete(event); },
    setHidden(hidden) { this.hidden = hidden; docListeners.get('visibilitychange')?.(); },
    createElement(tagName) {
      const listeners = new Map(), attributes = new Map();
      return {
        tagName: tagName.toUpperCase(), ownerDocument: doc, textContent: '', hidden: false, children: [], dataset: {}, style: {}, scrollTop: 0,
        append(...nodes) { for (const child of nodes) { child.parentNode = this; this.children.push(child); } },
        replaceChildren(...nodes) { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...nodes); },
        remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; },
        setAttribute(name, value) { attributes.set(name, value); },
        getAttribute(name) { return attributes.get(name) ?? null; },
        removeAttribute(name) { attributes.delete(name); },
        get options() { return this.children; },
        focus() { doc.activeElement = this; },
        closest() { return null; },
        contains(node) { return this === node || this.children.some(child => child.contains?.(node)); },
        querySelectorAll(selector) {
          const tags = selector.toUpperCase().split(',');
          return this.children.flatMap(child => [...(tags.includes(child.tagName) ? [child] : []), ...(child.querySelectorAll?.(selector) ?? [])]);
        },
        querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
        addEventListener(event, listener) { listeners.set(event, listener); },
        removeEventListener(event, listener) { if (listeners.get(event) === listener) listeners.delete(event); },
        dispatchEvent(event) { listeners.get(event.type)?.(event); },
        click() { listeners.get('click')?.(); },
        change() { listeners.get('change')?.(); }
      };
    },
    createTextNode: textContent => ({ textContent })
  };
  return doc.createElement('div');
}

function listingRoot(t, pod) {
  if (pod) {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'Option');
    globalThis.Option = class { constructor(text, value) { this.textContent = text; this.value = value; } };
    t.after(() => { if (original) Object.defineProperty(globalThis, 'Option', original); else delete globalThis.Option; });
  }
  return createRoot();
}

for (const pod of [false, true]) for (const action of ['switch', 'button', 'retry', 'hidden retry', 'conflict']) {
  test('Withdrawing a ' + (pod ? 'Pod' : 'player') + ' listing preserves private edits Â· ' + action, async t => {
    const root = listingRoot(t, pod), requests = [], saved = [];
    const retry = action.endsWith('retry');
    const base = { revision: 2, discoverable: true, acceptChallenges: action !== 'hidden retry', areaId: 'fixture-salem',
      displayName: 'Published', introduction: 'Hi', deckExpectations: ['precon'], availability: [] };
    const withdrawn = { ...base, revision: 3, discoverable: false };
    const read = async () => ({ profile: base });
    const write = async value => {
      requests.push(structuredClone(value));
      if (action === 'conflict') throw Object.assign(new Error('Details changed.'), { code: 'NEARBY_CONFLICT' });
      if (retry && requests.length === 1) throw Object.assign(new Error('Uncertain'), { code: 'NEARBY_UNKNOWN' });
      const { expectedRevision, ...fields } = value;
      return { profile: { ...fields, revision: expectedRevision + 1 } };
    };
    const handle = { opened: Promise.resolve({ enabled: true }), isCurrent: () => true,
      ...(pod ? { podCapability: async () => ({ enabled: true }), ownPod: read, savePodProfile: (_, value) => write(value) }
        : { profile: read, saveProfile: write }),
      retry: async () => ({ profile: withdrawn }) };
    const view = mountNearbyPublication({ root, handle, podId: pod ? 'pod_friday' : undefined, onSaved: value => saved.push(value) });
    t.after(() => view.close());
    await view.ready;
    const button = label => root.querySelectorAll('button').find(el => el.textContent === label);
    const name = () => root.querySelectorAll('input').find(el => el.id?.startsWith('nearby-public-'));
    const schedule = () => root.querySelectorAll('input').find(el => el.value === 'sun-evening');
    const toggle = () => root.querySelectorAll('input').find(el => el.type === 'checkbox');
    const flush = () => new Promise(resolve => setImmediate(resolve));
    name().value = 'New private draft'; name().dispatchEvent({ type: 'input' });
    schedule().checked = true; schedule().change();
    if (action !== 'button') { toggle().checked = false; toggle().change(); }
    else button('Withdraw listing').click();
    await flush();
    if (action === 'conflict' || retry) {
      assert.equal(toggle().checked, true);
      assert.equal(toggle().disabled, true);
      assert.ok(!root.querySelectorAll('p').some(node => /Hidden from Nearby|Currently visible|at the last check/.test(node.textContent)));
      assert.ok(root.querySelectorAll('p').some(node => node.textContent.includes('may still be visible')));
      assert.equal(name().value, 'New private draft');
      assert.equal(schedule().checked, true);
      assert.deepEqual(saved, []);
      if (action === 'conflict') {
        button('Reload saved listing').click();
        assert.ok(button('Discard draft and reload'));
        assert.equal(view.canClose(), false);
        return;
      }
      button('Retry same change').click(); await flush();
    }
    const { revision, ...fields } = base;
    assert.deepEqual(requests, [{ expectedRevision: revision, ...fields, discoverable: false }]);
    assert.deepEqual(saved, [withdrawn]);
    assert.equal(toggle().checked, false);
    assert.equal(toggle().disabled, false);
    assert.equal(name().value, 'New private draft');
    assert.equal(schedule().checked, true);
    assert.ok(view.isDirty());
    assert.equal(view.canClose(), false);
    root.querySelector('form').dispatchEvent({ type: 'submit', preventDefault() {} });
    button('Save private settings').click(); await flush();
    assert.deepEqual(requests[1], { ...fields, expectedRevision: 3, discoverable: false,
      displayName: 'New private draft', availability: ['sun-evening'] });
    assert.equal(view.isDirty(), false);
  });
}

for (const pod of [false, true]) test('A stale ' + (pod ? 'Pod' : 'player') + ' preview keeps its warning, draft and reload across Back', async t => {
  const root = listingRoot(t, pod), base = { revision: 0, discoverable: false, acceptChallenges: false, areaId: null,
    displayName: '', introduction: '', deckExpectations: [], availability: [] };
  let reads = 0, writes = 0;
  const read = async () => {
    if (++reads === 1) return { profile: base };
    if (reads === 2) throw new Error('Reload failed');
    return { profile: { ...base, revision: 1, discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'New public name' } };
  };
  const conflict = async () => { writes++; throw Object.assign(new Error('Details changed.'), { code: 'NEARBY_CONFLICT' }); };
  const handle = { opened: Promise.resolve({ enabled: true }), isCurrent: () => true,
    ...(pod ? { podCapability: async () => ({ enabled: true }), ownPod: read, savePodProfile: conflict }
      : { profile: read, saveProfile: conflict }) };
  const view = mountNearbyPublication({ root, handle, podId: pod ? 'pod_friday' : undefined });
  t.after(() => view.close());
  await view.ready;
  const button = label => root.querySelectorAll('button').find(el => el.textContent === label);
  const name = () => root.querySelectorAll('input').find(el => el.id?.startsWith('nearby-public-'));
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const check = () => {
    const status = root.querySelectorAll('p').map(el => el.textContent).join(' ');
    assert.match(status, /may still be visible/);
    assert.doesNotMatch(status, /Currently private|These settings stay private|You remain private|at the last check/);
    assert.ok(button('Reload saved listing'));
    const toggle = root.querySelectorAll('input').find(el => el.type === 'checkbox');
    if (toggle) assert.equal(toggle.disabled, true);
    assert.equal(button('Save private settings'), undefined);
  };
  name().value = 'Unsent edit'; name().dispatchEvent({ type: 'input' });
  const preview = () => root.querySelector('form').dispatchEvent({ type: 'submit', preventDefault() {} });
  preview(); button('Save private settings').click(); await flush(); check();
  button('Back to edit').click(); check();
  assert.equal(name().value, 'Unsent edit');
  preview(); check(); view.back(); check();
  button('Reload saved listing').click(); button('Reload saved listing').click();
  assert.equal(reads, 1);
  assert.equal(root.querySelectorAll('button').filter(el => el.textContent === 'Discard draft and reload').length, 1);
  button('Discard draft and reload').click(); await flush();
  check(); assert.equal(name().value, 'Unsent edit'); assert.equal(view.isDirty(), true);
  button('Discard draft and reload').click(); await flush();
  assert.equal(button('Reload saved listing'), undefined);
  assert.equal(name().value, 'New public name'); assert.equal(view.isDirty(), false);
  assert.ok(root.querySelectorAll('p').some(el => el.textContent === 'Your listing was visible in Nearby at the last check.'));
  assert.equal(writes, 1);
});

for (const pod of [false, true]) test('An unconfirmed ' + (pod ? 'Pod publication' : 'private save') + ' keeps the original retry without a visibility claim', async t => {
  const root = listingRoot(t, pod), base = { revision: 0, discoverable: false, acceptChallenges: pod, areaId: pod ? 'fixture-salem' : null,
    displayName: 'Local name', introduction: '', deckExpectations: [], availability: [] };
  let writes = 0, retries = 0;
  const read = async () => ({ profile: base });
  const write = async () => { writes++; throw Object.assign(new Error('Try again.'), { code: 'NEARBY_UNKNOWN' }); };
  const handle = { opened: Promise.resolve({ enabled: true }), isCurrent: () => true,
    ...(pod ? { podCapability: async () => ({ enabled: true }), ownPod: read, savePodProfile: write }
      : { profile: read, saveProfile: write }),
    retry: async () => { retries++; return { profile: { ...base, revision: 1, discoverable: pod } }; } };
  const view = mountNearbyPublication({ root, handle, podId: pod ? 'pod_friday' : undefined });
  t.after(() => view.close());
  await view.ready;
  const button = label => root.querySelectorAll('button').find(el => el.textContent === label);
  const action = pod ? 'Publish listing' : 'Save private settings';
  if (pod) {
    const toggle = root.querySelectorAll('input').find(el => el.type === 'checkbox');
    toggle.checked = true; toggle.change();
  }
  root.querySelector('form').dispatchEvent({ type: 'submit', preventDefault() {} });
  button(action).click(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(button(action), undefined);
  assert.equal(button('Reload saved listing'), undefined);
  assert.equal(button('Retry same change').hidden, false);
  const status = root.querySelectorAll('p').map(el => el.textContent).join(' ');
  assert.match(status, /awaiting confirmation/);
  assert.doesNotMatch(status, /These settings stay private|at the last check|this public listing/);
  button('Retry same change').click(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(button('Retry same change').hidden, true);
  assert.equal(writes, 1); assert.equal(retries, 1);
  assert.ok(root.querySelectorAll('p').some(el => el.textContent === (pod
    ? 'Your listing was visible in Nearby at the last check.' : 'Your listing was private at the last check.')));
});

test('Nearby visit opens Requests while Players is loading and drops obsolete results or closes on account loss', async () => {
  for (const stale of [false, true]) {
    const root = createRoot(), held = Promise.withResolvers(), calls = [];
    const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [] };
    const controls = { requests: true, pods: true, playerReports: true, podReports: true, podFollows: true };
    let active = true;
    const view = mountNearbyView({ root, onUnavailable: code => calls.push(code), handle: {
      opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile, controls } }),
      isCurrent: () => active, close() { active = false; },
      browse() { calls.push('browse'); return held.promise; },
      async pending() { calls.push('pending'); return { requests: [] }; },
      async podCapability() { calls.push('pods'); },
    } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['browse']);
    assert.equal(root.querySelector('nav').hidden, false);
    const tab = text => root.querySelectorAll('button').find(el => el.textContent === text);
    assert.equal(tab('Pods').hidden, false);
    tab('Requests').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(tab('Refresh requests'));
    if (stale) {
      active = false;
      held.reject(Object.assign(new Error(), { code: 'NEARBY_STALE' }));
    } else held.resolve({ players: [], hasMore: false });
    await view.ready;
    if (stale) {
      assert.deepEqual(calls, ['browse', 'pending', 'NEARBY_STALE']);
      assert.equal(root.children.length, 0);
    } else {
      assert.deepEqual(calls, ['browse', 'pending']);
      assert.ok(tab('Refresh requests'));
      assert.equal(root.querySelector('h3').textContent, 'Requests');
    }
    view.close();
  }
});

test('Nearby visit on older servers closes private content on a retired follow check and preserves focus across a slow return', async () => {
  const root = createRoot(), follow = Promise.withResolvers(), held = Promise.withResolvers(), unavailable = [];
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [] };
  let active = true, loads = 0;
  const view = mountNearbyView({ root, onUnavailable: code => unavailable.push(code), handle: {
    opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile } }),
    isCurrent: () => active, close() { active = false; },
    requestCapability: async () => ({ enabled: true }), podCapability: async () => ({ enabled: true }),
    podFollowCapability: () => follow.promise,
    browse: async () => ++loads === 1 ? { players: [], hasMore: false } : held.promise,
    pending: async () => ({ requests: [] }),
  } });
  await view.ready;
  const tab = text => root.querySelectorAll('button').find(el => el.textContent === text);
  tab('My public listing').click();
  view.back();
  assert.equal(loads, 2);
  tab('Requests').click();
  held.resolve({ players: [], hasMore: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(tab('Refresh requests'));
  assert.equal(root.ownerDocument.activeElement, root.querySelector('h3'));
  active = false;
  follow.reject(Object.assign(new Error(), { code: 'NEARBY_AUTH' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unavailable, ['NEARBY_AUTH']);
  assert.equal(root.children.length, 0);
});

test('changing match preferences supersedes an in-flight expansion and resets the result count', async () => {
  const root = createRoot();
  const rows = Array.from({ length: 15 }, (_, index) => ({
    listingId: 'nl_row_' + index, publicationRevision: 1, displayName: 'Row ' + index, introduction: '', reasons: [],
  }));
  const held = Promise.withResolvers(), calls = [];
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, syntheticOnly: true }),
    isCurrent: () => true,
    profile: async () => ({ profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] } }),
    requestCapability: async () => null,
    podCapability: async () => null,
    async browse(type, area, preferences, limit) {
      calls.push({ preferences, limit });
      if (limit === 24) return held.promise;
      if (preferences.deckExpectations.length) return { players: [rows[0]], hasMore: false };
      return { players: rows.slice(0, 12), hasMore: true };
    },
  } });
  await view.ready;
  const showMore = root.querySelectorAll('button').find(node => node.textContent === 'Show more');
  assert.equal(showMore.hidden, false);
  showMore.click();
  assert.equal(showMore.disabled, true);
  const precon = root.querySelectorAll('input').find(node => node.value === 'precon');
  precon.checked = true; precon.change();
  await new Promise(setImmediate);
  held.resolve({ players: rows, hasMore: false });
  await new Promise(setImmediate);
  assert.equal(root.querySelectorAll('article').length, 1);
  assert.equal(showMore.hidden, true);
  assert.equal(showMore.disabled, false);
  assert.deepEqual(calls.map(call => call.limit), [12, 24, 12]);
});

test('returning to Players or Pods rechecks the same results and supersedes a held expansion', async () => {
  const enabled = { enabled: true, syntheticOnly: true };
  const preferences = { deckExpectations: ['precon'], availability: ['sat-afternoon'] };
  const row = displayName => ({ listingId: 'nl_' + displayName, publicationRevision: 1, displayName, introduction: '', reasons: [] });
  const settle = () => new Promise(setImmediate);
  for (const kind of ['player', 'pod']) {
    const root = createRoot(), doc = root.ownerDocument, calls = [];
    const expansion = Promise.withResolvers(), refresh = Promise.withResolvers();
    const field = kind === 'pod' ? 'pods' : 'players';
    const view = mountNearbyView({ root,
      probePodReport: () => ({ opened: Promise.resolve(enabled), close() {} }),
      mountPodReport: ({ onBack }) => ({ back: onBack, close() {} }),
      handle: {
        opened: Promise.resolve(enabled), isCurrent: () => true, close() {},
        profile: async () => ({ profile: { areaId: 'fixture-salem', ...preferences } }),
        requestCapability: async () => null, podCapability: async () => enabled,
        browse(type, area, filters, limit) {
          calls.push({ type, area, filters, limit });
          if (type !== kind) return Promise.resolve({ players: [], hasMore: false });
          if (limit === 36) return expansion.promise;
          if (limit === 24 && calls.filter(call => call.type === kind && call.limit === 24).length > 1) return refresh.promise;
          return Promise.resolve({ [field]: [row('Retained')], hasMore: true });
        },
      },
    });
    try {
      await view.ready;
      const button = label => root.querySelectorAll('button').find(node => node.textContent === label);
      const cards = () => root.querySelectorAll('h4').map(node => node.textContent);
      if (kind === 'pod') { button('Pods').click(); await settle(); }
      button('Show more').click(); await settle(); // Keep 24 as the current result limit.
      button('Show more').click();
      assert.deepEqual(cards(), ['Retained']);
      const filters = root.querySelectorAll('input').find(node => node.value === 'precon');
      root.scrollTop = 73;
      if (kind === 'pod') button('Report').click();

      doc.setHidden(true);
      doc.setHidden(false);
      if (kind === 'pod') {
        assert.equal(calls.at(-1).limit, 36, 'wait for the open report to close');
        view.back();
      }
      assert.deepEqual(cards(), [], 'remove the old cards while the foreground read waits');
      assert.deepEqual(calls.at(-1), { type: kind, area: 'fixture-salem', filters: preferences, limit: 24 });
      assert.equal(root.querySelectorAll('input').includes(filters), true, 'retain the displayed filter controls');

      expansion.resolve({ [field]: [row('Stale')], hasMore: true }); await settle();
      assert.deepEqual(cards(), [], 'the earlier expansion must not publish after return');
      if (kind === 'pod') {
        refresh.reject(new Error('Fixture browse unavailable')); await settle();
        assert.deepEqual(cards(), []);
        assert.ok(root.querySelectorAll('p').some(node => node.textContent === 'Fixture browse unavailable'));
      } else {
        refresh.resolve({ [field]: [row('Current')], hasMore: false }); await settle();
        assert.deepEqual(cards(), ['Current']);
        assert.equal(root.scrollTop, 73);
      }
      assert.deepEqual(calls.filter(call => call.type === kind).map(call => call.limit), [12, 24, 36, 24]);
    } finally { view.close(); }
  }
});

test('the planned-game picker retires stale Pod choices and reads when changed or cleared', async t => {
  const root = createRoot();
  const option = Object.getOwnPropertyDescriptor(globalThis, 'Option');
  Object.defineProperty(globalThis, 'Option', { configurable: true, value: function (label, value) {
    const element = root.ownerDocument.createElement('option');
    element.textContent = label;
    element.value = value;
    return element;
  } });
  t.after(() => {
    if (option) Object.defineProperty(globalThis, 'Option', option);
    else delete globalThis.Option;
  });
  const enabled = { enabled: true, syntheticOnly: true }, readers = [], closed = [];
  const view = mountNearbyView({ root, createId: () => 'plan_picker_check',
    createPlanReader(podId) {
      const response = Promise.withResolvers();
      const read = { podId, ...response };
      readers.push(read);
      return { opened: response.promise, close() { closed.push(read); } };
    },
    handle: {
      opened: Promise.resolve(enabled), isCurrent: () => true, close() {},
      profile: async () => ({ profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] } }),
      requestCapability: async () => enabled, podCapability: async () => null,
      browse: async () => ({ players: [{ listingId: 'nl_player', publicationRevision: 1, displayName: 'Fixture player', introduction: '', reasons: [] }] }),
      memberships: async () => ({ pods: [{ id: 'pod_first', name: 'First Pod' }, { id: 'pod_second', name: 'Second Pod' }] }),
    },
  });
  t.after(() => view.close());
  await view.ready;
  const button = name => root.querySelectorAll('button').find(node => node.textContent === name);
  const nodeText = name => root.querySelectorAll('p').find(node => node.textContent === name);
  const settle = () => new Promise(setImmediate);
  const page = (id, title) => ({ data: { entries: [{ id, revision: 1, kind: 'meetup', isMine: true,
    content: { status: 'scheduled', title, startsAt: 1900000000000, timeZone: 'UTC' } }], nextCursor: null } });
  button('Challenge').click();
  button('Invite to a planned game').click();
  await settle();
  const select = root.querySelector('select');
  function choose(id) { select.value = id; select.change(); }

  choose('pod_first');
  readers[0].resolve(page('plan_first', 'Earlier Pod plan'));
  await settle();
  const stale = button('Earlier Pod plan');
  assert.ok(stale);
  const plans = stale.parentNode.parentNode;
  choose('pod_second');
  assert.equal(Boolean(button('Earlier Pod plan')), false, 'the old Pod plan must disappear before the new read resolves');
  assert.deepEqual(closed, [readers[0]]);
  stale.click();
  assert.equal(root.querySelector('select'), select);
  assert.equal(plans.getAttribute('aria-busy'), 'true');

  choose('');
  assert.deepEqual(closed, readers);
  assert.equal(plans.getAttribute('aria-busy'), null);
  choose('pod_second');
  readers[1].resolve(page('plan_stale', 'Cleared Pod plan'));
  await settle();
  assert.equal(Boolean(button('Cleared Pod plan')), false, 'the response from a cleared Pod must remain retired');
  assert.equal(plans.getAttribute('aria-busy'), 'true');

  readers[2].resolve(page('plan_current', 'Current Pod plan'));
  await settle();
  assert.equal(plans.getAttribute('aria-busy'), null);
  button('Current Pod plan').click();
  assert.ok(nodeText('Selected game: Current Pod plan'));
  assert.deepEqual(readers.map(reader => reader.podId), ['pod_first', 'pod_second', 'pod_second']);
  assert.deepEqual(closed, readers);
});

test('report Back retains its trigger when an expansion settles while the report is open', async () => {
  const root = createRoot();
  const rows = Array.from({ length: 14 }, (_, index) => ({
    listingId: 'nl_report_' + index, publicationRevision: 1, displayName: 'Fixture ' + index, introduction: '', reasons: [],
  }));
  const held = Promise.withResolvers();
  const view = mountNearbyView({ root, probePlayerReport: () => ({ opened: Promise.resolve({ enabled: true }), close() {} }),
    mountPlayerReport: ({ onBack }) => ({ back: onBack, close() {} }), handle: {
      opened: Promise.resolve({ enabled: true, syntheticOnly: true }),
      isCurrent: () => true,
      profile: async () => ({ profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] } }),
      requestCapability: async () => null,
      podCapability: async () => null,
      async browse(type, area, preferences, limit) {
        if (limit === 24) return held.promise;
        await new Promise(setImmediate);
        return { players: rows.slice(0, 12), hasMore: true };
      },
    },
  });
  await view.ready;
  const buttons = () => root.querySelectorAll('button');
  const more = buttons().find(node => node.textContent === 'Show more');
  const report = buttons().find(node => node.textContent === 'Report');
  assert.equal(report.hidden, false);
  more.click(); report.click();
  held.resolve({ players: rows, hasMore: false });
  await new Promise(setImmediate);
  view.back();
  assert.equal(buttons().includes(report), true);
  assert.equal(root.ownerDocument.activeElement, report);
  assert.equal(more.disabled, false);
});

test('Nearby shows Players while an independent Pods capability is pending, disabled or unavailable', async () => {
  for (const reject of [false, true]) {
    const root = createRoot();
    const capability = Promise.withResolvers();
    const browses = [];
    let checks = 0;
    const view = mountNearbyView({ root, handle: {
      opened: Promise.resolve({ enabled: true, syntheticOnly: true }),
      isCurrent: () => true,
      profile: async () => ({ profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] } }),
      requestCapability: async () => null,
      podCapability() { checks++; return capability.promise; },
      async browse(kind) { browses.push(kind); return { players: [], pods: [] }; }
    } });
    await view.ready;
    const [nav, status] = root.children[0].children;
    const pods = nav.children.find(button => button.textContent === 'Pods');
    assert.equal(nav.hidden, false);
    assert.equal(pods.hidden, true);
    assert.equal(checks, 1);
    pods.click();
    assert.deepEqual(browses, ['player']);
    if (reject) capability.reject(new Error('Pods capability failed'));
    else capability.resolve(null);
    await new Promise(setImmediate);
    assert.equal(pods.hidden, true);
    assert.equal(status.textContent, '');
    assert.deepEqual(browses, ['player']);
  }
});

test('Nearby offers personal block only on eligible player cards and restores focus after cancel and success', async () => {
  const enabled = { enabled: true, syntheticOnly: true };
  const player = { listingId: 'nl_player', publicationRevision: 2, displayName: 'Player fixture', introduction: '', reasons: [] };
  const pod = { ...player, listingId: 'nl_pod', displayName: 'Pod fixture' };
  const button = (root, label) => root.querySelectorAll('button').find(node => node.textContent === label);
  for (const requestCapability of [null, enabled]) {
    const root = createRoot(), sends = [];
    const view = mountNearbyView({ root, handle: {
      opened: Promise.resolve(enabled),
      isCurrent: () => true,
      profile: async () => ({ profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] } }),
      requestCapability: async () => requestCapability,
      podCapability: async () => enabled,
      browse: async kind => kind === 'pod' ? { pods: [pod] } : { players: sends.length ? [] : [player] },
      blockPlayer: async target => { sends.push(target); return { blocked: true, id: target.listingId }; }
    } });
    await view.ready;
    assert.equal(Boolean(button(root, 'Block player')), Boolean(requestCapability));
    if (!requestCapability) continue;
    button(root, 'Pods').click();
    await new Promise(setImmediate);
    assert.ok(button(root, 'Challenge'));
    assert.equal(button(root, 'Block player'), undefined);
    button(root, 'Players').click();
    await new Promise(setImmediate);

    root.scrollTop = 31;
    button(root, 'Block player').click();
    assert.equal(root.ownerDocument.activeElement.textContent, 'Block Player fixture?');
    button(root, 'Cancel').click();
    await new Promise(setImmediate);
    assert.deepEqual(sends, []);
    assert.equal(root.ownerDocument.activeElement, button(root, 'Block player'));
    assert.equal(root.scrollTop, 31);

    button(root, 'Block player').click();
    button(root, 'Block').click();
    await new Promise(setImmediate);
    assert.deepEqual(sends, [{ kind: 'player', areaId: 'fixture-salem', listingId: 'nl_player', publicationRevision: 2 }]);
    assert.equal(button(root, 'Block player'), undefined);
    assert.equal(root.ownerDocument.activeElement.textContent, 'Players nearby');
    assert.equal(root.scrollTop, 0);
    assert.equal(Boolean(view.hasDrafts()), false);
  }
});

test('settled reply conflict keeps a draft and requires a successful authorized refresh before posting', async t => {
  const enabled = { enabled: true, syntheticOnly: true }, root = createRoot(), sent = [];
  const unavailable = new Error('The request could not be refreshed.');
  const recover = Promise.withResolvers();
  const request = { id: 'nearby_request_fixture', role: 'sender', status: 'accepted', mode: 'arrange',
    recipientLabel: 'Fixture player', revision: 2, replies: [], canReply: true, canBlock: true };
  const latest = { ...request, revision: 3, replies: [{ isMine: false, text: 'Their concurrent reply.' }] };
  let reads = 0, generated = 0;
  const view = mountNearbyView({ root, createId: () => 'reply_fixture_' + ++generated, handle: {
    opened: Promise.resolve(enabled), isCurrent: () => true, close() {},
    profile: async () => ({ profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] } }),
    requestCapability: async () => enabled, podCapability: async () => null, browse: async () => ({ players: [] }),
    pending: async () => ({ requests: [latest] }),
    openRequest: async id => {
      assert.equal(id, request.id);
      reads++;
      if (reads === 1) return { request };
      if (reads === 2) throw unavailable;
      if (reads === 3) return recover.promise;
      return { request: latest };
    },
    reply: async body => {
      sent.push(body);
      if (sent.length === 1) throw Object.assign(new Error('Delivery unknown'), { code: 'NEARBY_UNKNOWN' });
      return { request: { ...latest, revision: 4 } };
    },
    retry: async () => { throw Object.assign(new Error('Refresh the request before replying.'), { code: 'NEARBY_REPLY_CONFLICT' }); },
  } });
  t.after(() => view.close());
  const settle = () => new Promise(setImmediate);
  const button = label => root.querySelectorAll('button').find(node => node.textContent === label);
  const field = () => root.querySelector('textarea');
  const submit = () => root.querySelector('form').dispatchEvent({ type: 'submit', preventDefault() {} });
  const draft = 'My unsent reply.';

  await view.ready;
  button('Requests').click(); await settle();
  button('Open request').click(); await settle();
  field().value = draft;
  field().dispatchEvent({ type: 'input' });
  button('Block').click();
  assert.ok(button('Confirm block'));
  button('Cancel block').click();
  assert.equal(root.ownerDocument.activeElement, button('Block'));
  assert.equal(field().value, draft);
  submit(); await settle();
  const retry = button('Retry same request');
  assert.equal(retry.hidden, false);
  assert.equal(button('Refresh request').disabled, true);
  root.ownerDocument.body = root.ownerDocument.createElement('body');
  retry.focus(); retry.click();
  root.ownerDocument.body.focus(); // Chromium blurs Retry when it is disabled during the write.
  await settle();
  assert.equal(retry.hidden, true);
  assert.equal(root.ownerDocument.activeElement, button('Refresh request'));
  assert.equal(button('Refresh request').disabled, false);
  assert.equal(button('Reply').disabled, true);
  assert.equal(field().value, draft);
  assert.equal(field().readOnly, false);
  submit(); await settle();
  assert.equal(sent.length, 1);

  button('Refresh request').click(); await settle();
  assert.equal(button('Reply').disabled, true);
  assert.equal(field().value, draft);
  button('Refresh request').click(); await settle();
  assert.equal(button('Reply').disabled, true);
  recover.resolve({ request: latest });
  await settle();
  assert.equal(button('Reply').disabled, false);
  assert.equal(field().value, draft);
  assert.ok(root.querySelectorAll('p').some(node => node.textContent === 'Their concurrent reply.'));
  assert.equal(sent.length, 1, 'refresh never automatically posts the draft');
  view.back(); await settle();
  button('Open request').click(); await settle();
  assert.equal(field().value, draft);
  submit(); await settle();
  assert.deepEqual(sent.map(({ expectedRevision, operationId, text }) => ({ expectedRevision, operationId, text })), [
    { expectedRevision: 2, operationId: 'reply_fixture_1', text: draft },
    { expectedRevision: 3, operationId: 'reply_fixture_2', text: draft },
  ]);
  assert.equal(field().value, '');
});

test('rapid weekly selections use one ranking request for the final choices', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = createRoot(), calls = [], enabled = { enabled: true, syntheticOnly: true };
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve(enabled), isCurrent: () => true, close() {},
    profile: async () => ({ profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] } }),
    requestCapability: async () => null, podCapability: async () => null,
    async browse(type, area, prefs) { calls.push(prefs.availability); return { players: [], hasMore: false }; },
  } });
  await view.ready;
  const toggle = id => {
    const input = root.querySelectorAll('input').find(node => node.value === id);
    input.checked = !input.checked; input.change();
  };
  toggle('thu-evening'); toggle('tue-morning'); toggle('wed-afternoon'); toggle('wed-afternoon');
  assert.deepEqual(calls, [[]]);
  t.mock.timers.tick(400);
  assert.deepEqual(calls, [[], ['tue-morning','thu-evening']]);
  toggle('fri-evening'); view.close(); t.mock.timers.tick(400);
  assert.equal(calls.length, 2);
});

test('matching cards support pass, undo, mutual arrangement and withdrawal by button', async () => {
  const root = createRoot(), calls = [], matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
  const row = { displayName: 'Robin', introduction: '', matching, direct: false, reasons: [], listingId: 'nl_card', publicationRevision: 1 };
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: { requests: true } } }), isCurrent: () => true, close() {},
    async browse() { return { players: [{ ...row, choice: { revision: 1, choiceVersion: String(calls.length).repeat(64), state: calls.at(-1)?.interested ? 'matched' : 'available' } }] }; },
    async interest(input) { calls.push(input); return { saved: true }; }
  } });
  await view.ready;
  const button = text => root.querySelectorAll('button').find(el => el.textContent === text);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  assert.equal(button('Challenge'), undefined);
  assert.ok(root.querySelectorAll('strong').some(node => node.textContent === 'Good fit'));
  root.querySelector('textarea').value = '1 Ancient Tomb';
  button('Check cards').click();
  await import('./deck-match-index.mjs?v=1'); await flush();
  assert.ok(root.querySelectorAll('strong').some(node => node.textContent === 'Talk first'));
  assert.equal(calls.length, 0);
  button('Clear list').click();
  assert.ok(root.querySelectorAll('strong').some(node => node.textContent === 'Good fit'));
  button('Pass').click();
  assert.equal(button('Interested'), undefined);
  button('Show passed players').click(); await flush();
  assert.equal(calls.length, 0, 'passing and undoing a pass never change interest');
  assert.equal(button('Arrange a game'), undefined);
  button('Interested').click(); await flush();
  assert.equal(calls[0].choiceVersion, '0'.repeat(64));
  button('Arrange a game').click();
  assert.ok(button('Set up a game'));
  view.back(); await flush();
  button('Withdraw interest').click(); await flush();
  assert.equal(button('Arrange a game'), undefined);
  assert.deepEqual(calls.map(change => change.interested), [true, false]);
  view.close();
});

test('public listing previews optional estimates and leaves unsolicited requests off', async () => {
  const root = createRoot(), saved = [];
  const profile = { revision: 1, discoverable: true, acceptChallenges: false, areaId: 'fixture-salem',
    displayName: 'Pilot', introduction: '', deckExpectations: [], availability: [] };
  const view = mountNearbyPublication({ root, handle: { matchingEnabled: true,
    opened: Promise.resolve({ enabled: true }), isCurrent: () => true,
    profile: async () => ({ profile }),
    saveProfile: async body => { saved.push(body); return { profile: { ...profile, revision: 2, matching: body.matching } }; },
  } });
  await view.ready;
  const toggle = root.querySelectorAll('label').find(label => label.children.some(child => child.textContent === 'Allow mutual matching')).children[0];
  assert.equal(toggle.checked, false);
  toggle.checked = true; toggle.change();
  const [bracket, pace, consistency] = root.querySelectorAll('select');
  bracket.value = '3'; bracket.change(); pace.value = '8'; pace.change(); consistency.value = 'medium'; consistency.change();
  root.querySelector('form').dispatchEvent({ type: 'submit', preventDefault() {} });
  assert.equal(saved.length, 0);
  assert.ok(root.querySelectorAll('p').some(el => el.textContent.includes('Only mutual matches')));
  root.querySelectorAll('button').find(el => el.textContent === 'Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[0].matching, { bracket: 3, pace: 8, consistency: 'medium' });
  assert.equal(saved[0].acceptChallenges, false);
  assert.equal(view.isDirty(), false);
  view.close();
});

test('Nearby keeps server order for missing and explicitly unrated summaries with the same evidence', async t => {
  const unknown = { bracket: 0, pace: 0, consistency: 'unknown' };
  const rated = { bracket: 3, pace: 8, consistency: 'medium', earliest: 6, combo: 'none', disruption: [] };
  for (const matching of [rated, { ...rated, roster: [{ ...unknown, commander: 'Example', earliest: 0, combo: 'unknown', disruption: [] }] }]) {
    const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
    const root = createRoot();
    const players = [{ matching: unknown }, {}, { matching: { ...unknown, earliest: 0, combo: 'unknown', disruption: [] } }, {}]
      .map((row, i) => ({ ...row, reasons: [], introduction: '', displayName: 'Player ' + i, listingId: 'nl_' + i }));
    const view = mountNearbyView({ root, openSocial() {}, handle: {
      opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
      async browse() { return { players }; },
    } });
    t.after(view.close);
    await view.ready;
    const visible = () => root.querySelectorAll('article').filter(card => !card.hidden).map(card => card.dataset.listingId);
    const original = players.map(row => row.listingId);
    assert.deepEqual(visible(), original);
    for (const [label, value] of [['Player experience', '5'], ['Stax', 'avoid'], ['Earlier threats', 'avoid'], ['Deck range', 'wide']]) {
      const field = root.querySelectorAll('select').find(el => el.getAttribute('aria-label') === label);
      field.value = value;
      field.dispatchEvent({ type: 'change' });
      assert.deepEqual(visible(), original);
    }
  }
});

test('ranking keeps matches first and unrated players ahead of a likely power gap', async () => {
  const root = createRoot(), matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
  const players = [{ matching: { ...matching, pace: 5 } }, {}, { matching }, { matching, choice: { state: 'matched' } }]
    .map((row, i) => ({ ...row, reasons: [], introduction: '', displayName: 'Player ' + i, listingId: 'nl_' + i }));
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {},
    async browse() { return { players }; }
  } });
  await view.ready;
  assert.deepEqual(root.querySelectorAll('article').map(card => card.dataset.listingId), ['nl_3', 'nl_2', 'nl_1', 'nl_0']);
  view.close();
});


test('blocking a Nearby request clears private content without reopening the blocked conversation', async () => {
  const root = createRoot(), button = label => root.querySelectorAll('button').find(node => node.textContent === label);
  const request = { id: 'nearby_request_fixture', role: 'sender', status: 'accepted', mode: 'arrange',
    recipientLabel: 'Fixture player', revision: 2, replies: [{ text: 'Private reply', isMine: false }], canReply: true, canBlock: true };
  let reads = 0;
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true }), isCurrent: () => true, close() {},
    profile: async () => ({ profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] } }),
    requestCapability: async () => ({ enabled: true }), podCapability: async () => null, browse: async () => ({ players: [] }),
    pending: async () => ({ requests: [request] }), openRequest: async () => { reads++; return { request }; },
    block: async () => ({ blocked: true }),
  } });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await view.ready;
  button('Requests').click(); await settle();
  button('Open request').click(); await settle();
  assert.ok(root.querySelectorAll('p').some(node => node.textContent === 'Private reply'));
  button('Block').click(); button('Confirm block').click(); await settle();
  assert.ok(button('Back to requests'));
  assert.ok(!root.querySelectorAll('p').some(node => node.textContent === 'Private reply'));
  assert.equal(reads, 1);
  view.close();
});

test('a public Pod post requires preview and separate consent, and retries the same change', async t => {
  const root = listingRoot(t, true), calls = [];
  const profile = { revision: 3, discoverable: true, acceptChallenges: true, areaId: 'fixture-salem',
    displayName: 'Friday Spells', introduction: 'Weekly games', deckExpectations: [], availability: [] };
  const handle = { opened: Promise.resolve({ enabled: true }), isCurrent: () => true,
    podCapability: async () => ({ enabled: true }), ownPod: async () => ({ profile }),
    createPublicPodPost: async value => { calls.push(value); throw Object.assign(new Error(), { code: 'NEARBY_UNKNOWN' }); },
    retry: async () => { calls.push('retry'); return { published: true }; } };
  const button = label => root.querySelectorAll('button').find(el => el.textContent === label);
  const options = { root, handle, podId: 'pod_friday' };
  const privateView = mountNearbyPublication(options);
  await privateView.ready;
  assert.equal(button('New public post'), undefined);
  privateView.close();
  const view = mountNearbyPublication({ ...options, publicFromVersion: 9 });
  t.after(() => view.close());
  await view.ready;
  button('New public post').click();
  const text = root.querySelector('textarea');
  assert.equal(text.value, '');
  text.value = 'Bring a precon!';
  text.dispatchEvent({ type: 'input' });
  assert.equal(view.canClose(), false);
  button('Preview public post').click();
  assert.deepEqual(calls, []);
  button('Edit post').click();
  assert.equal(root.querySelector('textarea').value, 'Bring a precon!');
  button('Preview public post').click();
  button('Publish public post').click();
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, 'Bring a precon!');
  assert.equal(calls[0].publicationRevision, 3);
  assert.equal(calls[0].publicFromVersion, 9);
  assert.equal(button('Retry same change').hidden, false);
  button('Retry same change').click();
  await new Promise(setImmediate);
  assert.equal(calls[1], 'retry');
  assert.equal(view.canClose(), true);
  assert.ok(button('New public post'));
});

test('Public Pod reports select the exact post and close on withdrawal', async () => {
  const root = createRoot();
  let watch, selected, quote, closed = 0;
  const view = mountNearbyView({ root, mountPodReport({ source, postText }) {
    quote = postText;
    selected = source;
    return { close() { closed++; } };
  }, handle: {
    opened: Promise.resolve({ enabled: true, initial: {
      profile: { areaId: 'fixture-salem', deckExpectations: [], availability: [] },
      controls: { pods: true, podReports: true },
    } }),
    isCurrent: () => true, close() {},
    browse: async () => ({ players: [], pods: [{ listingId: 'nl_group', publicationRevision: 2,
      displayName: 'Friday games', introduction: '', reasons: [] }] }),
    matchingEnabled: true,
    async publicPodPosts(target, access, enabled) {
      assert.equal(enabled, true);
      watch = access;
      return { posts: ['a', 'b'].map(id => ({ text: 'Same text', createdAt: 1, postRef: id.repeat(64) })) };
    },
  } });
  await view.ready;
  const buttons = text => root.querySelectorAll('button').filter(b => b.textContent === text);
  for (const label of ['Pods', 'Public posts']) {
    buttons(label)[0].click();
    await new Promise(setImmediate);
  }
  const reports = () => buttons('Report').filter(b => b.getAttribute('aria-label') === 'Report post');
  const report = reports()[1];
  report.click();
  assert.equal(quote, 'Same text');
  assert.deepEqual(selected, { areaId: 'fixture-salem', listingId: 'nl_group', publicationRevision: 2, postRef: 'b'.repeat(64) });
  watch.retire();
  assert.equal(closed, 1);
  assert.equal(reports().length, 0);
  selected = null;
  report.click();
  assert.equal(selected, null);
  view.close();
});

test('extra deck estimates need separate consent, coherent turns and a current preview, and can be removed independently', async () => {
  const root = createRoot(), saved = [];
  const matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { revision: 1, discoverable: true, acceptChallenges: false, areaId: 'fixture-salem',
    displayName: 'Pilot', introduction: '', deckExpectations: [], availability: [], matching };
  const view = mountNearbyPublication({ root, handle: { matchingEnabled: true,
    opened: Promise.resolve({ enabled: true }), isCurrent: () => true,
    profile: async () => ({ profile }),
    saveProfile: async body => { saved.push(body); return { profile: { ...profile, revision: saved.length + 1, matching: body.matching } }; },
  } });
  await view.ready;
  const checkbox = text => root.querySelectorAll('label').find(el => el.children.some(child => child.textContent === text))?.children[0];
  const details = () => checkbox('Share extra deck details on my listing');
  const check = (input, value) => { input.checked = value; input.change(); };
  const button = text => root.querySelectorAll('button').find(el => el.textContent === text);
  const paragraphs = () => root.querySelectorAll('p').map(el => el.textContent).join(' ');
  const preview = () => root.querySelector('form').dispatchEvent({ type: 'submit', preventDefault() {} });
  assert.equal(details().checked, false);
  assert.equal(checkbox('Chaos'), undefined);
  check(details(), true);
  const [, , , earliest, combo] = root.querySelectorAll('select');
  assert.equal(earliest.value, '0');
  assert.equal(combo.value, 'unknown');
  earliest.value = '9'; earliest.change();
  preview();
  assert.match(paragraphs(), /cannot be later/);
  assert.equal(button('Publish listing'), undefined);
  earliest.value = '3'; earliest.change();
  combo.value = 'supported'; combo.change();
  check(checkbox('Control'), true); check(checkbox('Resource denial'), true);
  preview();
  assert.match(paragraphs(), /turn 3.*Built to find it.*Control, Resource denial/);
  assert.deepEqual(saved, []);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[0].matching, { ...matching, earliest: 3, combo: 'supported', disruption: ['control', 'resource-denial'] });
  assert.equal(details().checked, true);
  preview();
  const stale = button('Publish listing');
  button('Back to edit').click();
  check(details(), false);
  stale.click();
  assert.equal(saved.length, 1);
  preview();
  assert.doesNotMatch(paragraphs(), /Earliest win threat|Infinite combo|Resource denial/);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[1].matching, matching);
  assert.equal(details().checked, false);
  view.close();
});

test('private deck preferences hide known conflicts without losing matches or disclosing choices', async () => {
  const root = createRoot(), matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
  const players = [{ pace: 5 }, { earliest: 3 }, { disruption: ['stax'] }, { combo: 'supported' }, { pace: 4 }, {}]
    .map((extra, i) => ({ matching: { ...matching, ...extra }, reasons: [], introduction: '', displayName: 'Player ' + i,
      listingId: 'nl_' + i, choice: { state: i === 4 ? 'matched' : 'available' } }));
  let reads = 0;
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { reads++; return { players }; }
  } });
  await view.ready;
  const visible = () => root.querySelectorAll('article').filter(card => !card.hidden).map(card => card.dataset.listingId).sort();
  const select = (name, value) => {
    const el = root.querySelectorAll('select').find(node => node.getAttribute('aria-label') === name);
    el.value = value;
    el.dispatchEvent({ type: 'change' });
  };
  assert.deepEqual(visible(), ['nl_1', 'nl_2', 'nl_3', 'nl_4', 'nl_5']);
  const threshold = root.querySelectorAll('select').find(node => node.getAttribute('aria-label') === 'Earliest acceptable threat');
  assert.equal(threshold.value, '4');
  select('Earlier threats', 'avoid');
  assert.ok(!visible().includes('nl_1'));
  select('Earliest acceptable threat', '3');
  assert.ok(visible().includes('nl_1'));
  select('Earliest acceptable threat', '9');
  assert.deepEqual(visible(), ['nl_4']);
  select('Earliest acceptable threat', '4');
  select('Stax', 'avoid');
  select('Infinite combos', 'avoid-easy');
  assert.deepEqual(visible(), ['nl_4', 'nl_5']);
  select('Deck range', 'wide');
  assert.deepEqual(visible(), ['nl_0', 'nl_4', 'nl_5']);
  assert.equal(reads, 1);
  view.close();
});

test('a failed My Decks check cannot widen the search or remove a current match', async () => {
  const root = createRoot(), matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
  const players = ['available', 'matched'].map((state, i) => ({ matching, reasons: [], introduction: '',
    displayName: 'Player ' + i, listingId: 'nl_' + i, choice: { state } }));
  const view = mountNearbyView({ root, async loadMatchingDecks() { throw new Error('offline'); }, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { return { players }; }
  } });
  await view.ready;
  assert.deepEqual(root.querySelectorAll('article').filter(card => !card.hidden).map(card => card.dataset.listingId), ['nl_1']);
  assert.ok(root.querySelectorAll('button').some(button => button.textContent === 'Retry My Decks'));
  view.close();
});

test('deck preferences edited during a held library read rerank without a second browse', async () => {
  const root = createRoot(), matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
  const players = [{ matching, reasons: [], introduction: '', displayName: 'Player', listingId: 'nl_1', choice: { state: 'available' } }];
  const held = Promise.withResolvers();
  const storage = { getItem() { return null; }, removeItem() {} };
  root.ownerDocument.defaultView = { localStorage: storage, sessionStorage: storage };
  let reads = 0;
  const view = mountNearbyView({ root, loadMatchingDecks: () => held.promise, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { reads++; return { players }; }
  } });
  await new Promise(setImmediate);
  const input = root.querySelectorAll('input').find(el => el.getAttribute('aria-label') === 'Precons');
  input.checked = true;
  input.change();
  await new Promise(setImmediate);
  assert.equal(root.querySelector('article').hidden, true);
  held.resolve({ accountId: 'acct_1', decks: [], isCurrent: () => true });
  await view.ready;
  assert.equal(root.querySelector('article').hidden, false);
  assert.equal(reads, 1);
  view.close();
});

test('Show more focuses a visible suggestion when the first new player is outside the deck range', async () => {
  const root = createRoot(), matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
  const players = [3, 5, 3].map((bracket, i) => ({ matching: { ...matching, bracket }, reasons: [], introduction: '',
    displayName: 'Player ' + i, listingId: 'nl_' + i, choice: { state: 'available' } }));
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse(type, area, filters, limit) { return { players: limit === 12 ? players.slice(0, 1) : players, hasMore: limit === 12 }; }
  } });
  await view.ready;
  root.querySelectorAll('button').find(el => el.textContent === 'Show more').click();
  await new Promise(setImmediate);
  assert.equal(root.ownerDocument.activeElement.dataset.listingId, 'nl_2');
  view.close();
});

test('Message uses only the current mutual listing and choice without requiring an invitation', async () => {
  const root = createRoot(), matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
  const players = ['available', 'interested', 'matched'].map((state, i) => ({
    matching, reasons: [], introduction: '', displayName: 'Player ' + i, listingId: 'nl_' + i, publicationRevision: 8,
    choice: { state, choiceVersion: String(i).repeat(64) },
  }));
  const opened = [];
  const view = mountNearbyView({ root, openSocial() {}, onMessage: input => opened.push(input), handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { return { players }; }
  } });
  await view.ready;
  const buttons = root.querySelectorAll('button').filter(el => el.textContent === 'Message');
  assert.equal(buttons.length, 1);
  buttons[0].click();
  view.close();
  buttons[0].click();
  assert.deepEqual(opened, [{ target: { kind: 'player', areaId: 'fixture-salem', listingId: 'nl_2', publicationRevision: 8 },
    choiceToken: '2'.repeat(64) }]);
});

async function rosterEditor(t, deckChoices = [], syntheticOnly = true, rosterEnabled = true, hooks = {}) {
  const root = createRoot(), saved = [];
  if (!syntheticOnly) {
    supportAreaCredit(root);
  }
  const matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { revision: 1, discoverable: true, acceptChallenges: false, areaId: 'fixture-salem',
    displayName: 'Pilot', introduction: '', deckExpectations: [], availability: [], matching };
  const view = mountNearbyPublication({ root, deckChoices, rosterEnabled, handle: { matchingEnabled: true,
    opened: Promise.resolve({ enabled: true, syntheticOnly }), isCurrent: () => true,
    profile: async () => ({ profile }),
    saveProfile: async body => {
      saved.push(body);
      await hooks.write?.(body);
      return { profile: { ...profile, revision: saved.length + 1, discoverable: body.discoverable, matching: body.matching } };
    },
    retry: () => hooks.retry(profile, saved.at(-1)),
  } });
  t.after(view.close);
  hooks.beforeReady?.(view);
  await view.ready;
  return { view, saved, matching,
    shareDetails(value) {
      const label = root.querySelectorAll('label').find(el => el.children.some(child => child.textContent === 'Share extra deck details on my listing'));
      const input = label.children[0];
      input.checked = value;
      input.change();
    },
    styles: () => root.querySelectorAll('label').filter(el => el.textContent === 'Playstyle').map(el => el.children[0]),
    levels: () => root.querySelectorAll('label').filter(el => el.textContent === 'Overall disruption').map(el => el.children[0]),
    button: text => root.querySelectorAll('button').find(el => el.textContent === text),
    field: text => root.querySelectorAll('label').find(el => el.textContent === text)?.children[0],
    text: () => root.querySelectorAll('h4,p').map(el => el.textContent).join(' '),
    submit: () => root.querySelector('form').dispatchEvent({ type: 'submit', preventDefault() {} }),
  };
}

test('public deck summaries require intentional copying and review and project only the public snapshot', async t => {
  const deck = { commander: 'Tatyova', matching: { bracket: 4, pace: 6, consistency: 'high', earliest: 3, combo: 'supported', disruption: ['control'] } };
  const choices = [{ ...deck, deckId: 'deck_private', name: 'Private build', minimum: 4,
    matching: { ...deck.matching, text: 'Private list', notes: 'Private notes', minimum: 3 } }];
  const { view, matching, saved, button, field, text, submit } = await rosterEditor(t, choices);
  assert.equal(view.isDirty(), false);
  submit();
  assert.doesNotMatch(text(), /Tatyova|Private build/);
  button('Back to edit').click();
  button('Copy to draft').click();
  assert.equal(view.isDirty(), false);
  const select = field('Copy from My Decks');
  select.value = '0'; select.change();
  assert.equal(view.isDirty(), false);
  button('Copy to draft').click();
  assert.equal(view.isDirty(), true);
  submit();
  assert.match(text(), /Tatyova.*turn 3.*Built to find it.*Control/);
  assert.doesNotMatch(text(), /Private build|Private list|Private notes|deck_private/);
  assert.equal(saved.length, 0);
  choices[0].matching.disruption.push('stax');
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[0].matching, { ...matching, roster: [{ commander: 'Tatyova', ...deck.matching, disruption: ['control'] }] });
  button('Remove deck 1').click();
  submit();
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[1].matching, matching);
});

test('public deck summaries enforce six decks, coherent estimates, intentional order and stale preview guards', async t => {
  const { view, field, saved, submit, button, text } = await rosterEditor(t);
  const edit = (index, value) => {
    const input = field('Commander ' + index);
    input.value = value; input.dispatchEvent({ type: 'input' });
  };
  button('Add deck summary').click();
  assert.equal(view.canClose(), false);
  edit(1, 'https://example.com');
  submit();
  assert.equal(button('Publish listing'), undefined);
  edit(1, ' Krenko ');
  const pace = field('Usual threat · deck 1'), early = field('Earliest threat · deck 1');
  pace.value = '5'; pace.change();
  early.value = '6'; early.change();
  submit();
  assert.equal(button('Publish listing'), undefined);
  early.value = '3'; early.change();
  for (let i = 2; i <= 6; i++) { button('Add deck summary').click(); edit(i, 'Deck ' + i); }
  assert.equal(button('Add deck summary'), undefined);
  button('Move deck 2 up').click();
  submit();
  assert.match(text(), /Deck 2.*Krenko/);
  const stale = button('Publish listing');
  button('Back to edit').click();
  stale.click();
  assert.equal(saved.length, 0);
  button('Move deck 1 down').click();
  submit();
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[0].matching.roster.map(row => row.commander), ['Krenko', 'Deck 2', 'Deck 3', 'Deck 4', 'Deck 5', 'Deck 6']);
  assert.equal(saved[0].matching.roster[0].earliest, 3);
});

test('public deck summaries stay unavailable outside the synthetic pilot', async t => {
  for (const [synthetic, enabled] of [[false, true], [true, false]]) {
    const { button } = await rosterEditor(t, [], synthetic, enabled);
    assert.ok(button('Preview listing'));
    assert.equal(button('Add deck summary'), undefined);
  }
});

test('multi-deck cards compare both rosters, skip excluded pairs and keep mutual matches visible', async () => {
  const root = createRoot();
  const general = { bracket: 3, pace: 8, consistency: 'medium' };
  const deck = (commander, bracket, pace) => ({ ...general, commander, bracket, pace, earliest: pace, combo: 'none', disruption: [] });
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], discoverable: true,
    matching: { ...general, roster: [deck('Mine A', 1, 14), deck('Mine B', 3, 8)] } };
  const players = ['available', 'available', 'matched'].map((state, i) => ({
    matching: { ...general, roster: [deck('Fast', 5, 4), ...(i ? [] : [deck('Mid', 3, 9), deck('Closest', 3, 8)])] },
    reasons: [], introduction: '', displayName: 'Player ' + i, listingId: 'nl_' + i, choice: { state },
  }));
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { return { players }; },
  } });
  await view.ready;
  const visible = root.querySelectorAll('article').filter(row => !row.hidden);
  assert.deepEqual(visible.map(row => row.dataset.listingId).sort(), ['nl_0', 'nl_2']);
  const card = visible.find(row => row.dataset.listingId === 'nl_0');
  const text = card.querySelectorAll('p').map(row => row.textContent).join(' ');
  assert.match(text, /Your best fit · Mine B vs Closest/);
  assert.match(text, /Mine B vs Mid/);
  assert.doesNotMatch(text, /vs Fast|Mine A/);
  view.close();
});

test('Nearby names unrated decks without claiming a best fit when one or both players share a roster', async t => {
  const unknown = { bracket: 0, pace: 0, consistency: 'unknown' };
  const roster = commander => ({ ...unknown, roster: [{ commander, ...unknown, earliest: 0, combo: 'unknown', disruption: [] }] });
  for (const [mine, theirs, expected] of [
    [undefined, roster('Tatyova'), 'Their deck · Tatyova'],
    [roster('Zada'), unknown, 'Your deck · Zada'],
    [roster('Zada'), roster('Tatyova'), 'Available pairing · Zada vs Tatyova'],
  ]) {
    const root = createRoot();
    const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], ...(mine ? { discoverable: true, matching: mine } : {}) };
    const player = { matching: theirs, reasons: [], introduction: '', displayName: 'Pilot', listingId: 'nl_a' };
    const view = mountNearbyView({ root, handle: {
      opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
      async browse() { return { players: [player] }; },
    } });
    t.after(view.close);
    await view.ready;
    const card = root.querySelector('article');
    assert.ok(!card.hidden);
    assert.equal(card.querySelector('strong').textContent, 'Unrated');
    const details = card.querySelectorAll('p').map(p => p.textContent);
    assert.ok(details.includes(expected));
    assert.doesNotMatch(details.join(' '), /best fit/i);
  }
});

test('Nearby keeps compact unrated cards unrated when a pasted list raises a bracket warning', async t => {
  const root = createRoot(), matching = { bracket: 0, pace: 0, consistency: 'unknown' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], discoverable: true, matching };
  const player = { matching: { ...matching, bracket: 2 }, reasons: [], introduction: '', displayName: 'Pilot', listingId: 'nl_a' };
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { return { players: [player] }; },
  } });
  t.after(view.close);
  await view.ready;
  const card = root.querySelector('article');
  assert.equal(card.querySelector('strong').textContent, 'Unrated');
  await import('./deck-match-index.mjs?v=1');
  root.querySelector('textarea').value = 'Demonic Tutor';
  root.querySelectorAll('button').find(el => el.textContent === 'Check cards').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(card.querySelectorAll('p').some(p => !p.hidden && p.textContent.includes('Your private list suggests bracket 3')));
  assert.equal(card.querySelector('strong').textContent, 'Unrated');
  assert.doesNotMatch(card.querySelectorAll('p').map(p => p.textContent).join(' '), /best fit|Available pairing|Your deck ·|Their deck ·/);
});

test('closer pairings rank ahead of the same fit label, with server order retained for ties', async () => {
  const root = createRoot(), matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching, discoverable: true };
  const players = [9, 8, 8].map((pace, i) => ({ matching: { ...matching, pace }, reasons: [], introduction: '',
    displayName: 'Player ' + i, listingId: 'nl_' + i, choice: { state: 'available' } }));
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { return { players }; },
  } });
  await view.ready;
  assert.deepEqual(root.querySelectorAll('article').map(card => card.dataset.listingId), ['nl_1', 'nl_2', 'nl_0']);
  view.close();
});

test('public player experience is optional, self-declared and removable without losing deck summaries', async t => {
  const matching = { bracket: 3, pace: 6, earliest: 3, consistency: 'high', combo: 'supported', disruption: [] };
  const choices = [{ commander: 'Krenko', matching: { ...matching, skill: 5 }, similarSkill: true }];
  const { field, text, saved, submit, button, view } = await rosterEditor(t, choices);
  const skill = () => field('Public player experience');
  assert.equal(skill().value, '');
  assert.equal(view.isDirty(), false);
  const select = field('Copy from My Decks');
  select.value = '0'; select.change();
  button('Copy to draft').click();
  assert.equal(skill().value, '');
  submit();
  assert.doesNotMatch(text(), /Player experience|Expert/);
  button('Back to edit').click();
  skill().value = '4'; skill().change();
  submit();
  assert.match(text(), /Player experience.*Experienced/);
  assert.equal(saved.length, 0);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved[0].matching.skill, 4);
  assert.deepEqual(saved[0].matching.roster, [{ commander: 'Krenko', ...matching }]);
  assert.ok(!JSON.stringify(saved).includes('similarSkill'));
  assert.equal(skill().value, '4');
  skill().value = ''; skill().change();
  submit();
  assert.match(text(), /Player experience removed/);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(Object.hasOwn(saved[1].matching, 'skill'), false);
  assert.deepEqual(saved[1].matching.roster, saved[0].matching.roster);
});

test('public player experience uses the pilot gate and validates independent declarations without a roster', async t => {
  for (const [synthetic, enabled] of [[false, true], [true, false]]) {
    const { field } = await rosterEditor(t, [], synthetic, enabled);
    assert.equal(field('Public player experience'), undefined);
  }
  const { field, text, submit, button, matching, saved } = await rosterEditor(t);
  const select = field('Public player experience');
  assert.deepEqual(select.options.map(row => row.textContent), ['Do not share', 'New', 'Learning', 'Comfortable', 'Experienced', 'Expert']);
  select.value = '6'; select.change(); submit();
  assert.equal(button('Publish listing'), undefined);
  select.value = '1'; select.change(); submit();
  assert.match(text(), /Player experience.*New/);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[0].matching, { ...matching, skill: 1 });
});

test('private experience choice applies to people after comparing decks and keeps unrated players and existing contacts', async () => {
  const root = createRoot(), deck = { bracket: 3, pace: 8, consistency: 'medium', earliest: 6, combo: 'none', disruption: [] };
  const matching = { ...deck, roster: [{ ...deck, commander: 'Example' }] };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching: { ...matching, skill: 5 }, discoverable: true };
  const players = [1, 2, 3, undefined, 5, 4].map((skill, i) => ({ matching: { ...matching, ...(skill ? { skill } : {}) },
    reasons: [], introduction: '', displayName: 'Player ' + i, listingId: 'nl_' + i,
    choice: { state: i === 4 ? 'matched' : i === 5 ? 'interested' : 'available' } }));
  let reads = 0;
  const view = mountNearbyView({ root, openSocial() {}, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { reads++; return { players }; },
  } });
  await view.ready;
  const visible = () => root.querySelectorAll('article').filter(card => !card.hidden).map(card => card.dataset.listingId);
  const initial = visible();
  assert.equal(initial.length, 6);
  const select = root.querySelectorAll('select').find(el => el.getAttribute('aria-label') === 'Player experience');
  select.value = '1'; select.dispatchEvent({ type: 'change' });
  assert.deepEqual(visible(), initial.filter(id => id !== 'nl_2'));
  assert.equal(root.querySelectorAll('p').filter(el => el.textContent === 'Outside your selected experience range.').length, 2);
  select.value = ''; select.dispatchEvent({ type: 'change' });
  assert.deepEqual(visible(), initial);
  assert.equal(reads, 1);
  assert.equal(profile.matching.skill, 5);
  view.close();
});

test('public play mode is omitted until chosen, previewed, and independently removed alongside experience', async t => {
  const { field, submit, button, saved, matching, text, view } = await rosterEditor(t);
  const mode = () => field('Public play mode');
  assert.equal(mode().value, '');
  assert.deepEqual(mode().options.map(option => option.textContent), ['Do not share', 'In person', 'Remote', 'In person or remote']);
  assert.equal(view.isDirty(), false);
  submit();
  assert.doesNotMatch(text(), /Play mode/);
  button('Back to edit').click();
  const skill = field('Public player experience');
  skill.value = '3'; skill.change();
  mode().value = 'invalid'; mode().change(); submit();
  assert.equal(button('Publish listing'), undefined);
  mode().value = 'both'; mode().change(); submit();
  assert.match(text(), /Play mode · In person or remote/);
  assert.match(text(), /Player experience · Comfortable/);
  assert.deepEqual(saved, []);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[0].matching, { ...matching, skill: 3, playMode: 'both' });
  assert.equal(saved[0].areaId, 'fixture-salem');
  assert.equal(mode().value, 'both');
  mode().value = ''; mode().change(); submit();
  assert.match(text(), /Play mode removed/);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[1].matching, { ...matching, skill: 3 });
});

test('public play mode requires both social access and a synthetic player listing', async t => {
  for (const [synthetic, enabled] of [[false, true], [true, false]]) {
    const { field } = await rosterEditor(t, [], synthetic, enabled);
    assert.equal(field('Public play mode'), undefined);
  }
});

test('private play mode stays local, keeps both and existing contacts, and never widens to unknowns', async () => {
  const root = createRoot(), matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], matching: { ...matching, playMode: 'remote' }, discoverable: true };
  const players = ['in-person', 'remote', 'both', undefined, undefined, 'in-person', undefined].map((playMode, i) => ({
    ...(i === 4 ? {} : { matching: { ...matching, ...(playMode ? { playMode } : {}) } }), reasons: [], introduction: '',
    displayName: 'Player ' + i, listingId: 'nl_' + i, choice: { state: i === 5 ? 'matched' : i === 6 ? 'interested' : 'available' },
  }));
  const queries = [];
  const view = mountNearbyView({ root, openSocial() {}, handle: {
    opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile, controls: {} } }),
    isCurrent: () => true, close() {}, interest() {},
    async browse(type, area, query) { queries.push({ area, query }); return { players }; },
  } });
  await view.ready;
  const visible = () => root.querySelectorAll('article').filter(card => !card.hidden).map(card => card.dataset.listingId).sort();
  const select = root.querySelectorAll('select').find(el => el.getAttribute('aria-label') === 'Play mode');
  assert.deepEqual(select.options.map(option => option.textContent), ['Any', 'In person', 'Remote']);
  assert.equal(select.value, '');
  const all = visible();
  assert.equal(all.length, 7);
  select.value = 'remote'; select.change();
  assert.deepEqual(visible(), ['nl_1', 'nl_2', 'nl_5', 'nl_6']);
  const notices = root.querySelectorAll('p').map(row => row.textContent).join(' ');
  assert.match(notices, /New suggestions exclude players who haven’t shared/);
  assert.match(notices, /Outside your selected play mode/);
  assert.match(notices, /Play mode not shared/);
  assert.match(notices, /Play mode · In person or remote/);
  select.value = 'in-person'; select.change();
  assert.deepEqual(visible(), ['nl_0', 'nl_2', 'nl_5', 'nl_6']);
  select.value = ''; select.change();
  assert.deepEqual(visible(), all);
  assert.deepEqual(queries, [{ area: 'fixture-salem', query: { deckExpectations: [], availability: [] } }]);
  assert.equal(profile.matching.playMode, 'remote');
  view.close();
});

test('a private week read failure pauses Nearby without a broader search using listing times', async () => {
  const root = createRoot(), queries = [];
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: ['sat-evening'], discoverable: true };
  const view = mountNearbyView({ root, openSocial() {}, openAvailability() {
    return { ready: Promise.resolve(), close() {}, canClose: () => true,
      current: () => ({ scheduleUnavailable: true, availability: [], mode: null }) };
  }, handle: {
    opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile, controls: {} } }),
    isCurrent: () => true, close() {}, interest() {},
    async browse(type, area, query) { queries.push(query); return { players: [] }; },
  } });
  await view.ready;
  assert.deepEqual(queries, []);
  assert.ok(root.querySelectorAll('p').some(row => row.textContent.includes('Search paused')));
  view.close();
});

test('overall disruption is optional, separately reviewed for general and copied decks, and removable', async t => {
  const choice = { commander: 'Tatyova', matching: { bracket: 3, pace: 8, consistency: 'medium',
    earliest: 4, combo: 'none', disruption: ['control'], disruptionLevel: 'heavy' } };
  const { levels, shareDetails, submit, text, button, field, saved, matching } = await rosterEditor(t, [choice]);
  assert.deepEqual(levels(), []);
  shareDetails(true);
  assert.equal(levels()[0].value, '');
  assert.deepEqual(levels()[0].options.map(option => option.textContent), ['Do not share', 'Light', 'Moderate', 'Heavy']);
  assert.match(text(), /how often.*separate from deck power/);
  submit();
  assert.doesNotMatch(text(), /Overall disruption/);
  button('Back to edit').click();
  const choose = (el, value) => { el.value = value; el.change(); };
  choose(levels()[0], 'invalid');
  submit();
  assert.equal(button('Publish listing'), undefined);
  choose(levels()[0], 'moderate');
  choose(field('Copy from My Decks'), '0');
  assert.equal(levels().length, 1);
  button('Copy to draft').click();
  assert.deepEqual(levels().map(el => el.value), ['moderate', 'heavy']);
  choose(levels()[1], 'light');
  assert.equal(choice.matching.disruptionLevel, 'heavy');
  submit();
  assert.match(text(), /Overall disruption · Moderate.*Tatyova.*Control.*Overall disruption · Light/);
  assert.deepEqual(saved, []);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[0].matching, { ...matching, earliest: 0, combo: 'unknown', disruption: [], disruptionLevel: 'moderate',
    roster: [{ commander: choice.commander, ...choice.matching, disruptionLevel: 'light' }] });
  const stale = levels()[0];
  shareDetails(false);
  choose(stale, 'heavy');
  assert.deepEqual(levels().map(el => el.value), ['light']);
  choose(levels()[0], '');
  submit();
  assert.doesNotMatch(text(), /Overall disruption/);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  const { disruptionLevel, ...summary } = choice.matching;
  assert.deepEqual(saved[1].matching, { ...matching, roster: [{ commander: choice.commander, ...summary }] });
});

test('overall disruption and playstyle are hidden outside the synthetic social pilot even with shared details', async t => {
  for (const [synthetic, enabled] of [[false, true], [true, false]]) {
    const { shareDetails, levels, styles, text } = await rosterEditor(t, [], synthetic, enabled);
    shareDetails(true);
    assert.deepEqual(levels(), []);
    assert.deepEqual(styles(), []);
    assert.doesNotMatch(text(), /separate from deck power/);
  }
});

test('public playstyle starts omitted and survives review only on explicitly chosen summaries', async t => {
  const summary = { bracket: 3, pace: 8, consistency: 'medium', earliest: 4, combo: 'none', disruption: [], disruptionLevel: 'light' };
  const choice = { commander: 'Tatyova', matching: { ...summary, playstyle: 'midrange' } };
  const { styles, shareDetails, submit, text, button, field, saved, matching } = await rosterEditor(t, [choice]);
  const choose = (el, value) => { el.value = value; el.change(); };
  assert.deepEqual(styles(), []);
  shareDetails(true);
  assert.equal(styles()[0].value, '');
  submit();
  assert.doesNotMatch(text(), /Playstyle/);
  button('Back to edit').click();
  choose(styles()[0], 'invalid');
  submit();
  assert.equal(button('Publish listing'), undefined);
  choose(styles()[0], 'aggro');
  choose(field('Copy from My Decks'), '0');
  assert.equal(styles().length, 1);
  button('Copy to draft').click();
  assert.deepEqual(styles().map(el => el.value), ['aggro', 'midrange']);
  submit();
  assert.match(text(), /Playstyle · Aggro.*Tatyova.*Playstyle · Midrange.*Overall disruption · Light/);
  assert.deepEqual(saved, []);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  const deck = { commander: choice.commander, ...summary };
  assert.deepEqual(saved[0].matching, { ...matching, earliest: 0, combo: 'unknown', disruption: [], playstyle: 'aggro',
    roster: [{ ...deck, playstyle: 'midrange' }] });
  shareDetails(false);
  assert.deepEqual(styles().map(el => el.value), ['midrange']);
  choose(styles()[0], '');
  assert.equal(choice.matching.playstyle, 'midrange');
  submit();
  assert.doesNotMatch(text(), /Playstyle/);
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[1].matching, { ...matching, roster: [deck] });
});

const liveDecks = [{ commander: 'Tatyova', matching: { bracket: 3 } }, { commander: 'Unselected' }];
function copyFirstDeck({ field, button }) {
  const picker = field('Copy from My Decks');
  picker.value = '0';
  button('Copy to draft').click();
}

test('retiring My Decks during listing load or editing removes choices without discarding manual work', async t => {
  const early = await rosterEditor(t, liveDecks, true, true, { beforeReady: view => view.retireDeckChoices() });
  assert.equal(early.field('Copy from My Decks'), undefined);
  assert.equal(early.button('Copy to draft'), undefined);
  const { view, field, saved, submit, button, text } = await rosterEditor(t, liveDecks);
  button('Add deck summary').click();
  const manual = field('Commander 1');
  manual.value = 'Krenko'; manual.dispatchEvent({ type: 'input' });
  const stale = button('Copy to draft'), picker = field('Copy from My Decks');
  picker.value = '0';
  view.retireDeckChoices();
  assert.equal(picker.options.length, 0);
  assert.equal(field('Copy from My Decks'), undefined);
  assert.equal(field('Commander 1'), manual);
  stale.click();
  assert.equal(field('Commander 2'), undefined);
  submit();
  assert.match(text(), /Krenko/);
  assert.doesNotMatch(text(), /Tatyova|Unselected|out of date/);
  assert.deepEqual(saved, []);
});

test('retiring My Decks invalidates a copied preview until a deliberate fresh review', async t => {
  const editor = await rosterEditor(t, liveDecks);
  const { view, field, saved, submit, button, text } = editor;
  copyFirstDeck(editor);
  const name = field('Short introduction');
  name.value = 'Keep this'; name.dispatchEvent({ type: 'input' });
  submit();
  const stale = button('Publish listing');
  view.retireDeckChoices();
  stale.click();
  assert.deepEqual(saved, []);
  assert.equal(button('Publish listing'), undefined);
  assert.equal(field('Copy from My Decks'), undefined);
  assert.equal(field('Short introduction').value, 'Keep this');
  assert.equal(field('Commander 1').value, 'Tatyova');
  submit();
  assert.match(text(), /snapshots.*out of date.*Keep this.*Tatyova/);
  assert.doesNotMatch(text(), /Unselected/);
  view.retireDeckChoices();
  button('Publish listing').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].matching.roster, [{ commander: 'Tatyova', bracket: 3, pace: 0, consistency: 'unknown',
    earliest: 0, combo: 'unknown', disruption: [] }]);
  assert.doesNotMatch(text(), /out of date/);
  assert.equal(field('Copy from My Decks'), undefined);
});

for (const outcome of ['withdraw', 'conflict', 'retry', 'failure']) {
  test('retiring My Decks preserves pending listing changes · ' + outcome, async t => {
    const pending = Promise.withResolvers();
    let retries = 0;
    const editor = await rosterEditor(t, liveDecks, true, true, {
      write: () => pending.promise,
      retry: (profile, change) => {
        retries++;
        return { profile: { ...profile, revision: 2, matching: change.matching } };
      },
    });
    const { view, field, saved, submit, button, text } = editor;
    copyFirstDeck(editor);
    const withdrawing = outcome === 'withdraw';
    if (!withdrawing) submit();
    const old = button(withdrawing ? 'Withdraw listing' : 'Publish listing');
    old.click();
    view.retireDeckChoices();
    old.click();
    assert.equal(saved.length, 1);
    if (withdrawing) pending.resolve();
    else pending.reject(Object.assign(Error('Save failed'), { code: outcome === 'retry' ? 'NEARBY_UNKNOWN'
      : outcome === 'conflict' ? 'NEARBY_CONFLICT' : 'NEARBY_UNAVAILABLE' }));
    await new Promise(resolve => setImmediate(resolve));
    old.click();
    assert.equal(saved.length, 1);
    assert.equal(field('Copy from My Decks'), undefined);
    assert.match(text(), /out of date/);
    if (withdrawing) {
      assert.equal(saved[0].discoverable, false);
      assert.equal(saved[0].matching.roster, undefined);
      assert.equal(field('Commander 1').value, 'Tatyova');
      button('Remove deck 1').click();
      assert.doesNotMatch(text(), /out of date/);
    } else if (outcome === 'retry') {
      assert.equal(button('Retry same change').hidden, false);
      button('Retry same change').click();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(retries, 1);
      assert.equal(view.isDirty(), false);
    } else if (outcome === 'conflict') {
      assert.ok(button('Reload saved listing'));
      assert.equal(button('Publish listing'), undefined);
    } else {
      assert.ok(button('Preview listing'));
      assert.equal(button('Publish listing'), undefined);
    }
  });
}

test('Nearby passes the current library watch to publication and releases it on retirement or return', async t => {
  const root = createRoot(), watches = [];
  const deck = { deckId: 'deck_example', commanderName: 'Tatyova', updatedAt: 90 };
  const matching = { bracket: 3, pace: 8, consistency: 'medium', earliest: 6, combo: 'none', disruption: [] };
  const profile = { revision: 1, discoverable: true, acceptChallenges: false, areaId: 'fixture-salem',
    displayName: 'Pilot', introduction: '', deckExpectations: [], availability: [], matching };
  root.ownerDocument.defaultView = {
    localStorage: { getItem: () => JSON.stringify([{ deckId: deck.deckId, updatedAt: deck.updatedAt, matching }]) },
    sessionStorage: { getItem: () => null, removeItem() {} },
  };
  const view = mountNearbyView({ root, openSocial() {}, async loadMatchingDecks(watch) {
    watches.push(watch);
    return { accountId: 'acct_1', decks: [deck], isCurrent: () => !watch.signal.aborted };
  }, handle: { matchingEnabled: true,
    opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile, controls: {} } }),
    isCurrent: () => true, close() {}, interest() {}, profile: async () => ({ profile }),
    browse: async () => ({ players: [] }),
  } });
  t.after(view.close);
  await view.ready;
  const open = async () => {
    root.querySelectorAll('button').find(node => node.textContent === 'My public listing').click();
    await new Promise(setImmediate);
  };
  const picker = () => root.querySelectorAll('label').find(node => node.textContent === 'Copy from My Decks');
  await open();
  assert.ok(picker());
  assert.equal(watches.length, 1);
  assert.equal(watches[0].signal.aborted, false);
  watches[0].retire();
  assert.equal(watches[0].signal.aborted, true);
  assert.ok(!picker());
  view.back();
  await new Promise(setImmediate);
  await open();
  assert.equal(watches.length, 2);
  watches[0].retire();
  assert.ok(picker());
  assert.equal(watches[1].signal.aborted, false);
  view.back();
  await new Promise(setImmediate);
  assert.equal(watches[1].signal.aborted, true);
  assert.equal(watches.length, 3);
  view.close();
  assert.equal(watches[2].signal.aborted, true);
});

function supportAreaCredit(root) {
  // The town attribution mixes native text strings with links.
  const doc = root.ownerDocument, create = doc.createElement;
  doc.createElement = tag => {
    const el = create(tag), append = el.append.bind(el);
    if (tag === 'small') el.append = (...items) => append(...items.map(item => typeof item === 'string' ? doc.createTextNode(item) : item));
    return el;
  };
}

async function areaPickerFixture(t, areaId, savedIds = [], enabled = true, areas) {
  const root = createRoot(), saved = new Set(savedIds);
  if (areas) supportAreaCredit(root);
  const state = { current: true, calls: [], writes: [], checks: [] };
  const profile = Object.freeze({ areaId, discoverable: true, deckExpectations: [], availability: ['sat-evening'] });
  const areaFavorites = {
    has(id) { state.checks.push(id); return saved.has(id); },
    set(id, value) {
      state.writes.push([id, value]);
      if (state.fail) return false;
      if (value) saved.add(id);
      else saved.delete(id);
      return true;
    },
  };
  const view = mountNearbyView({ root, areaFavorites: enabled ? areaFavorites : undefined, handle: {
    opened: Promise.resolve({ enabled: true, syntheticOnly: !areas, areas, initial: { profile, controls: {} } }),
    isCurrent: () => state.current, close() {},
    async browse(type, id, query) { state.calls.push({ type, id, query }); return { players: [] }; },
    async saveProfile() { assert.fail('Browsing must not edit the listing'); },
  } });
  t.after(view.close);
  await view.ready;
  const picker = () => root.querySelector('details');
  const button = name => picker().querySelectorAll('button').find(el => el.textContent === name);
  return { state, saved, picker, button, view };
}

test('saved areas switch private browsing by known ID without sending saved choices or changing the listing', async t => {
  const north = 'fixture-salem', south = 'fixture-salem-south';
  const { state, picker, button, saved } = await areaPickerFixture(t, north, ['fixture-unknown']);
  assert.deepEqual(new Set(state.checks), new Set([north, south]));
  assert.equal(picker().querySelectorAll('button').some(el => el.textContent.startsWith('Browse ')), false);
  const staleSave = button('Save this area');
  staleSave.click();
  staleSave.click();
  assert.deepEqual(state.writes, [[north, true]]);
  assert.equal(state.calls.length, 1);
  const remove = button('Remove saved area');
  picker().querySelector('input').value = '00002';
  button('Find area').click();
  button('Salem (Fixture South)').click();
  await new Promise(setImmediate);
  remove.click();
  assert.ok(saved.has(north));
  const shortcut = button('Browse Salem (Fixture North)');
  shortcut.click();
  await new Promise(setImmediate);
  shortcut.click();
  button('Remove saved area').click();
  assert.deepEqual(state.writes, [[north, true], [north, false]]);
  assert.deepEqual([...saved], ['fixture-unknown']);
  assert.deepEqual(state.calls, [north, south, north].map(id => ({ type: 'player', id,
    query: { deckExpectations: [], availability: ['sat-evening'] } })));
});

test('saved areas support an unselected profile and reject storage failures and stale shortcuts', async t => {
  const { state, saved, picker, button, view } = await areaPickerFixture(t, null, ['fixture-salem', 'fixture-salem-south']);
  assert.equal(picker().open, true);
  assert.equal(button('Save this area'), undefined);
  assert.deepEqual(state.calls, []);
  saved.delete('fixture-salem-south');
  button('Browse Salem (Fixture South)').click();
  assert.equal(button('Browse Salem (Fixture South)'), undefined);
  assert.deepEqual(state.calls, []);
  button('Browse Salem (Fixture North)').click();
  await new Promise(setImmediate);
  const remove = button('Remove saved area');
  state.fail = true;
  remove.click();
  assert.equal(button('Remove saved area'), remove);
  assert.match(picker().querySelectorAll('p').find(el => el.getAttribute('role') === 'status').textContent, /Could not update/);
  state.current = false;
  remove.click();
  assert.equal(button('Remove saved area'), undefined);
  view.close();
  remove.click();
  assert.deepEqual(state.writes, [['fixture-salem', false]]);
  assert.deepEqual(state.calls.map(call => call.id), ['fixture-salem']);
});

test('saved areas add no controls or reads without the private device adapter', async t => {
  const { state, picker, button } = await areaPickerFixture(t, 'fixture-salem', ['fixture-salem-south'], false);
  assert.equal(button('Save this area'), undefined);
  assert.equal(button('Browse Salem (Fixture South)'), undefined);
  assert.ok(picker().querySelector('input'));
  assert.deepEqual(state.checks, []);
});

test('travel radius uses public postal centers locally and submits only the chosen town', async t => {
  const areas = [
    { id: 'us-or-west', label: 'West, OR', points: [['12345', 45, -120]] },
    { id: 'us-or-north', label: 'North, OR', points: [['12346', 45.2, -120]] },
  ];
  const { state, picker, button } = await areaPickerFixture(t, null, [], true, areas);
  const radius = picker().querySelector('select'), input = picker().querySelector('input');
  input.value = '12345';
  radius.value = '25';
  radius.change();
  button('Find area').click();
  const stale = button('North, OR · About 14 mi');
  assert.ok(stale);
  radius.value = '10';
  radius.change();
  stale.click();
  button('Find area').click();
  assert.equal(button('North, OR · About 14 mi'), undefined);
  assert.ok(button('West, OR · Under 1 mi'));
  assert.deepEqual(state.calls, []);
  radius.value = '25';
  radius.change();
  button('Find area').click();
  button('North, OR · About 14 mi').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.calls, [{ type: 'player', id: 'us-or-north', query: { deckExpectations: [], availability: ['sat-evening'] } }]);
  assert.deepEqual(state.writes, []);
});

test('duplicate deck names stay distinct in both sides of the best pairing, alternatives and roster', async t => {
  const root = createRoot();
  const general = { bracket: 3, pace: 8, consistency: 'medium' };
  const deck = (commander, pace) => ({ ...general, commander, pace, earliest: pace, combo: 'none', disruption: [] });
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], discoverable: true,
    matching: { ...general, roster: [deck('Mine', 8), deck('Mine', 10)] } };
  const players = [{ matching: { ...general, roster: [deck('Blue', 9), deck('blue', 8)] },
    reasons: [], introduction: '', displayName: 'Pilot', listingId: 'nl_a', choice: { state: 'available' } }];
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { return { players }; },
  } });
  t.after(view.close);
  await view.ready;
  const card = root.querySelector('article');
  assert.deepEqual(card.querySelector('select').options.map(option => option.textContent),
    ['1. Mine vs 1. Blue', '2. Mine vs 1. Blue', '2. Mine vs 2. blue']);
  assert.ok(card.querySelectorAll('p').some(p => p.textContent === 'Your best fit · 1. Mine vs 2. blue'));
  const headings = card.querySelectorAll('strong').map(el => el.textContent);
  assert.ok(headings.includes('1. Blue') && headings.includes('2. blue'));
});

test('alternate pairing explanations stay private and a scratch list never changes roster estimates', async t => {
  const root = createRoot();
  const general = { bracket: 3, pace: 8, consistency: 'medium' };
  const deck = (commander, pace) => ({ ...general, commander, pace, earliest: pace, combo: 'none', disruption: [] });
  const profile = { areaId: 'fixture-salem', deckExpectations: [], availability: [], discoverable: true,
    matching: { ...general, roster: [deck('Mine', 8)] } };
  const players = [{ matching: { ...general, roster: [deck('Fast', 4), deck('First', 8), deck('Second', 9), deck('Third', 10)] },
    reasons: [], introduction: '', displayName: 'Pilot', listingId: 'nl_a', choice: { state: 'available' } }];
  let searches = 0;
  const view = mountNearbyView({ root, handle: {
    opened: Promise.resolve({ enabled: true, initial: { profile, controls: {} } }), isCurrent: () => true, close() {}, interest() {},
    async browse() { searches++; return { players }; },
  } });
  t.after(view.close);
  await view.ready;
  const card = root.querySelector('article');
  const picker = card.querySelector('select');
  assert.deepEqual(picker.options.map(option => option.textContent), ['Mine vs Second', 'Mine vs Third']);
  const text = () => card.querySelectorAll('p,strong').map(row => row.textContent).join(' ');
  assert.match(text(), /Mine vs Second · Good fit/);
  picker.value = '1'; picker.change();
  assert.match(text(), /Mine vs Third · Talk first.*them turn 10/);
  assert.match(text(), /Your best fit · Mine vs First/);
  assert.doesNotMatch(text(), /vs Fast/);
  await import('./deck-match-index.mjs?v=1');
  root.querySelector('textarea').value = 'Demonic Tutor\nGamble\nForce of Will\nFarewell';
  root.querySelectorAll('button').find(el => el.textContent === 'Check cards').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(root.querySelectorAll('strong').some(el => el.textContent.includes('Game Changers suggest bracket 4')));
  assert.ok(root.querySelectorAll('p').some(el => !el.hidden && el.textContent.includes('This pasted list is separate')));
  assert.doesNotMatch(text(), /Your private list suggests bracket 4/);
  assert.equal(card.querySelector('strong').textContent, 'Good fit');
  assert.equal(searches, 1);
});

test('owner matching follows active published deck positions when private selections are disabled', async t => {
  const root = createRoot();
  const general = { bracket: 3, pace: 8, consistency: 'medium' };
  const deck = (commander, pace) => ({ ...general, commander, pace, earliest: pace, combo: 'none', disruption: [] });
  const profile = { areaId: 'fixture-salem', revision: 2, deckExpectations: [], availability: [], discoverable: true,
    matching: { ...general, roster: [deck('Best normally', 8), deck('Available today', 9)] } };
  const players = [{ matching: { ...general, roster: [deck('Peer', 8)] }, reasons: [], introduction: '',
    displayName: 'Opponent', listingId: 'nl_peer', choice: { state: 'available' } }];
  let deckWindow = { publicationRevision: 2, positions: [1] }, refresh;
  const reloaded = Promise.withResolvers();
  const view = mountNearbyView({ root, openSocial() {}, openAvailability(options) {
    assert.equal(options.publicationRevision, profile.revision);
    assert.deepEqual(options.publicRoster, profile.matching.roster);
    refresh = options.onChange;
    return { ready: Promise.resolve(), close() {}, canClose: () => true,
      current: () => ({ availability: [], mode: 'ready', deckWindow }) };
  }, handle: {
    opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile, controls: {} } }),
    isCurrent: () => true, close() {}, interest() {},
    async browse() { if (!deckWindow) reloaded.resolve(); return { players }; },
  } });
  t.after(view.close);
  await view.ready;
  const text = () => root.querySelectorAll('article')[0].querySelectorAll('p').map(row => row.textContent).join(' ');
  assert.match(text(), /Available today vs Peer/);
  assert.doesNotMatch(text(), /Best normally/);
  deckWindow = undefined;
  refresh({ mode: 'ready' });
  await reloaded.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text(), /Best normally vs Peer/);
});

test('a published window mismatch pauses listing fallback after clearing status but still allows private deck fits', async t => {
  const root = createRoot();
  const matching = { bracket: 3, pace: 8, consistency: 'medium', earliest: 6, combo: 'none', disruption: [] };
  const profile = { areaId: 'fixture-salem', revision: 2, deckExpectations: [], availability: [], discoverable: true,
    matching: { ...matching, roster: [{ ...matching, commander: 'Cached commander' }] } };
  const deck = { deckId: 'deck_example', commanderName: 'Private commander', updatedAt: 90 };
  const storage = { getItem: () => null, removeItem() {}, setItem() {} };
  root.ownerDocument.defaultView = { localStorage: storage, sessionStorage: storage };
  const players = ['available', 'matched', 'interested', 'unrated'].map(state => ({
    displayName: state, listingId: 'nl_' + state, introduction: '', reasons: [],
    ...(state === 'unrated' ? {} : { matching, choice: { state } }),
  }));
  let schedule = { mode: 'ready', listingMismatch: true }, refresh, reads = 0;
  const reloaded = Promise.withResolvers();
  const view = mountNearbyView({ root, openSocial() {}, openAvailability(options) {
    refresh = options.onChange;
    return { ready: Promise.resolve(), close() {}, canClose: () => true, current: () => schedule };
  }, loadMatchingDecks: async () => ({ accountId: 'acct_one', decks: [deck], isCurrent: () => true }),
  handle: {
    opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile, controls: {} } }),
    isCurrent: () => true, close() {}, interest() {},
    async browse() { if (++reads === 2) reloaded.resolve(); return { players }; },
  } });
  t.after(view.close);
  await view.ready;
  const visible = () => root.querySelectorAll('article').filter(card => !card.hidden).map(card => card.dataset.listingId).sort();
  const text = () => root.querySelectorAll('p,strong').map(row => row.textContent).join(' ');
  assert.deepEqual(visible(), ['nl_interested', 'nl_matched']);
  assert.match(text(), /Reopen Nearby/);
  assert.match(text(), /Mutual match · Deck comparison paused/);
  assert.doesNotMatch(text(), /Cached commander/);
  schedule = { mode: null };
  refresh(schedule);
  await reloaded.promise;
  await new Promise(setImmediate);
  assert.deepEqual(visible(), ['nl_interested', 'nl_matched']);
  const checkbox = root.querySelectorAll('label').find(el => el.children.some(child => child.textContent === deck.commanderName)).children[0];
  checkbox.checked = true;
  checkbox.change();
  assert.deepEqual(visible(), ['nl_available', 'nl_interested', 'nl_matched', 'nl_unrated']);
  assert.match(text(), /Private commander/);
  assert.doesNotMatch(text(), /Cached commander|Deck comparison paused/);
  root.querySelectorAll('button').find(node => node.textContent === 'Clear deck choices').click();
  assert.deepEqual(visible(), ['nl_interested', 'nl_matched']);
  assert.doesNotMatch(text(), /Cached commander|Private commander/);
  assert.equal(reads, 2);
});

test('returning without an active status detects a remote publication change in the next browse', async t => {
  const root = createRoot(), doc = root.ownerDocument;
  const general = { bracket: 3, pace: 8, consistency: 'medium' };
  const profile = { revision: 2, areaId: 'fixture-salem', deckExpectations: [], availability: [], discoverable: true,
    matching: { ...general, roster: [{ ...general, commander: 'Old deck', earliest: 7, combo: 'none', disruption: [] }] } };
  const players = [{ matching: general, reasons: [], introduction: '', displayName: 'Pilot', listingId: 'nl_a', choice: { state: 'available' } }];
  let reads = 0, refreshes = 0;
  const view = mountNearbyView({ root, openSocial() {}, handle: {
    opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile, controls: {} } }),
    isCurrent: () => true, close() {}, interest() {},
    async browse() { return { players, ownRevision: ++reads === 1 ? 2 : 3 }; },
    async profile() {
      if (++refreshes === 1) throw new Error('Check again.');
      return { profile: { ...profile, revision: 3, matching: { ...general, roster: [
        { ...profile.matching.roster[0], commander: 'Updated deck' },
      ] } } };
    },
  } });
  t.after(view.close);
  await view.ready;
  const text = () => root.querySelectorAll('p,strong').map(row => row.textContent).join(' ');
  assert.match(text(), /Your best fit · Old deck/);
  doc.setHidden(true); doc.setHidden(false);
  await new Promise(setImmediate);
  assert.equal(reads, 2);
  assert.doesNotMatch(text(), /Old deck/);
  assert.match(text(), /Refresh Nearby/);
  assert.equal(root.querySelector('article').hidden, true);
  const refresh = root.querySelectorAll('button').find(button => button.textContent === 'Refresh Nearby');
  assert.equal(refresh.hidden, false);
  refresh.click();
  await new Promise(setImmediate);
  assert.equal(root.querySelector('article').hidden, true);
  assert.match(text(), /Check again/);
  refresh.click();
  await new Promise(setImmediate);
  assert.match(text(), /Your best fit · Updated deck/);
  assert.equal(root.querySelector('article').hidden, false);
  refresh.click();
  assert.equal(refreshes, 2);
});

test('Nearby without matching keeps profile editing, challenge and block without deck selection or interest actions', async t => {
  const root = createRoot(), profile = { revision: 1, discoverable: true, acceptChallenges: true, areaId: 'fixture-salem',
    displayName: 'Pilot', introduction: '', deckExpectations: [], availability: [] };
  const view = mountNearbyView({ root, handle: { matchingEnabled: false,
    opened: Promise.resolve({ enabled: true, syntheticOnly: true, initial: { profile, controls: { requests: true, pods: true } } }),
    isCurrent: () => true, profile: async () => ({ profile }), close() {},
    publicPodPosts() { assert.fail('No public post calls'); },
    browse: async () => ({ pods: [{ displayName: 'Friday', introduction: '', reasons: [], listingId: 'nl_pod', publicationRevision: 2 }], players: [{ displayName: 'Robin', introduction: '', reasons: [], listingId: 'nl_peer', publicationRevision: 1 }] }),
  } });
  t.after(view.close);
  await view.ready;
  const button = text => root.querySelectorAll('button').find(node => node.textContent === text);
  assert.ok(button('Challenge'));
  assert.ok(button('Block player'));
  for (const label of ['Interested', 'Pass', 'Check cards']) assert.equal(button(label), undefined);
  assert.ok(!root.querySelectorAll('p').some(node => /mutual matching/.test(node.textContent)));
  button('Pods').click();
  await new Promise(setImmediate);
  assert.ok(button('Challenge'));
  assert.equal(button('Public posts'), undefined);
  button('Players').click();
  await new Promise(setImmediate);
  button('My public listing').click();
  await new Promise(setImmediate);
  const labels = root.querySelectorAll('label').flatMap(el => el.children.map(child => child.textContent));
  assert.ok(labels.includes('Receive new challenges'));
  assert.ok(!labels.includes('Allow mutual matching'));
});
