import assert from 'node:assert/strict';
import test from 'node:test';
import { mountNearbyView } from './nearby-view.mjs';

function createRoot() {
  const doc = {
    createElement(tagName) {
      const listeners = new Map();
      return {
        tagName: tagName.toUpperCase(), ownerDocument: doc, textContent: '', hidden: false, children: [], dataset: {}, scrollTop: 0,
        append(...nodes) { for (const child of nodes) { child.parentNode = this; this.children.push(child); } },
        replaceChildren(...nodes) { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...nodes); },
        remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; },
        setAttribute() {}, removeAttribute() {},
        focus() { doc.activeElement = this; },
        closest() { return null; },
        querySelectorAll(selector) {
          const tags = selector.toUpperCase().split(',');
          return this.children.flatMap(child => [...(tags.includes(child.tagName) ? [child] : []), ...(child.querySelectorAll?.(selector) ?? [])]);
        },
        querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
        addEventListener(event, listener) { listeners.set(event, listener); },
        click() { listeners.get('click')?.(); },
        change() { listeners.get('change')?.(); }
      };
    },
    createTextNode: textContent => ({ textContent })
  };
  return doc.createElement('div');
}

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
