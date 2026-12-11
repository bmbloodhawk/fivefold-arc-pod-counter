import assert from 'node:assert/strict';
import test from 'node:test';
import { mountNearbyView } from './nearby-view.mjs';

function createRoot() {
  const doc = {
    createElement(tagName) {
      const listeners = new Map();
      return {
        tagName, ownerDocument: doc, textContent: '', hidden: false, children: [],
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = nodes; },
        setAttribute() {}, removeAttribute() {}, focus() {},
        addEventListener(event, listener) { listeners.set(event, listener); },
        click() { listeners.get('click')?.(); }
      };
    },
    createTextNode: textContent => ({ textContent })
  };
  return doc.createElement('div');
}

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
