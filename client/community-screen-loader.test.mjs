import test from 'node:test';
import assert from 'node:assert/strict';
import { communityScreenLoader } from './community-screen-loader.mjs';

function fixture() {
  const gate = Promise.withResolvers();
  const state = { account: 1, active: true, mounts: 0, closes: 0 };
  const root = { ownerDocument: { hidden: false }, replaceChildren() { this.textContent = ''; } };
  const handle = { close() { state.closes++; } };
  const options = { root, handle, isCurrent: () => state.active };
  const screen = communityScreenLoader({ getAccountAccess: () => state.account,
    isAccountAccessCurrent: lease => lease === state.account });
  function mount(module, child) {
    assert.equal(module, 'code');
    assert.equal(root.textContent, '');
    state.mounts++;
    state.child = child;
    return { back: () => true, canClose: () => false, close: () => child.handle.close() };
  }
  return { gate, state, options, root, handle, open: (fn = mount) => screen(() => gate.promise, fn)(options) };
}

test('a deferred Community screen keeps back navigation and pending write guards', async () => {
  const { open, gate, state, root } = fixture();
  const view = open();
  assert.match(root.textContent, /Loading/);
  assert.equal(view.canClose(), true);
  assert.equal(view.back(), false);
  gate.resolve('code');
  await view.ready;
  assert.equal(view.canClose(), false);
  assert.equal(view.back(), true);
  assert.equal(state.child.isCurrent(), true);
  state.account++;
  assert.equal(state.child.isCurrent(), false);
  view.close();
  view.close();
  assert.equal(state.closes, 1);
});

for (const reason of ['back', 'account', 'screen', 'hidden']) {
  test('a late import cannot reopen a private screen after ' + reason, async () => {
    const { open, gate, state, root } = fixture();
    const view = open();
    if (reason === 'back') view.close();
    if (reason === 'account') state.account++;
    if (reason === 'screen') state.active = false;
    if (reason === 'hidden') root.ownerDocument.hidden = true;
    root.textContent = 'New content';
    gate.resolve('code');
    await view.ready;
    assert.equal(state.mounts, 0);
    assert.equal(state.closes, 1);
    assert.equal(root.textContent, 'New content');
  });
}

test('failed imports and failed mounts release the right handle without showing internal errors', async () => {
  for (const failedImport of [true, false]) {
    const { open, gate, state, root, options, handle } = fixture();
    if (!failedImport) delete options.handle;
    const view = open((module, child, acquire) => {
      acquire({ open: () => handle });
      throw Error('private details');
    });
    if (failedImport) gate.reject(Error('private details'));
    else gate.resolve('code');
    await view.ready;
    assert.match(root.textContent, /Go back/);
    assert.doesNotMatch(root.textContent, /private details/);
    assert.equal(state.closes, 1);
    assert.equal(view.canClose(), true);
    assert.equal(view.back(), false);
  }
});
