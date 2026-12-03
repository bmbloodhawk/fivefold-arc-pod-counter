import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Script, createContext, runInContext } from 'node:vm';
const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
const start = app.indexOf("$('#createForm').addEventListener('submit'");
const source = app.slice(start, app.indexOf("$('#joinForm').addEventListener", start));
function sourceFunction(name) {
  const match = new RegExp(`(?:async )?function ${name}\\(`).exec(app);
  assert.ok(match, `actual function ${name}`);
  for (let end = app.indexOf('}', match.index); end >= 0; end = app.indexOf('}', end + 1)) {
    const value = app.slice(match.index, end + 1);
    try { new Script(`(${value})`); return value; } catch { /* Complete function. */ }
  }
  assert.fail(`complete function ${name}`);
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function fixture({ skin = 'earned-skin', retireAfterSkin = false, blocked = false } = {}) {
  const token = deferred(), result = deferred(), entered = deferred(); let submit;
  const button = { disabled: false, textContent: '', scrollIntoView() {} };
  const groupIntent = Object.freeze({});
  const values = { gameFormat: 'casual', playerCount: '4', name: 'Host', tableSkinId: skin };
  const session = Object.freeze({ uid: 'owner', token: 'earned-token', sessionKey: Object.freeze({}) });
  const context = createContext({ pendingTableCreation: null, backgroundTableEpoch: null, createStep: 4, state: null,
    dom: { localSimulation: { checked: false }, createCommanderNames: {}, roundLimitMinutes: {} },
    $: selector => selector.includes('button') ? button : { addEventListener(type, fn) { submit = fn; } },
    FormData: class { get(key) { return values[key] || ''; } },
    commanderColorsFromFields: () => [], validateCreateStartingLife: () => 40,
    calls: 0, tokenReads: 0, configurations: [], accountHostEpoch: 0, accountViewGeneration: 0, awardProfileEpoch: 0,
    accountDeleteView: null, personalSession: session, discoveredTarget: 'acct_owner', unlockedSkinChoices: () => [{ id: 'earned-skin' }],
    accountRecovery: { currentAccess: () => blocked ? { status: 'blocked' } : { status: 'authorized', uid: session.uid, targetAccountId: 'acct_owner' } },
    isAccountSessionCurrent: value => value === session,
    async personalAccountLease() {
      context.tokenReads++;
      const lease = context.currentPersonalAccess();
      await token.promise;
      return lease;
    },
    transport: { sessionEpoch: 1, roomCode: null, seatId: 0, createRoom(config) { context.calls++; context.configurations.push(config); entered.resolve(); return result.promise; } },
    shown: 0, saved: 0, links: 0, errors: [], clearedActive: null,
    showSharedGame() { context.shown++; }, stateFromSnapshot: snapshot => ({ ...snapshot, podCode: snapshot.code }),
    saveTable() { context.saved++; }, renderSavedTables() {}, render() {},
    clearActiveTable(expected) { context.clearedActive = expected; },
    competitionHub: { captureTableCreation: () => groupIntent,
      async tableCreated(code, captured) { assert.equal(captured, groupIntent); context.links++; } }, showError: error => context.errors.push(error.message),
  });
  runInContext(['accountRecoveryError', 'currentPersonalAccess', 'isPersonalLeaseCurrent', 'requirePersonalLease', 'accountTokenForSkin'].map(sourceFunction).join('\n'), context);
  const actualSkin = context.accountTokenForSkin;
  context.accountTokenForSkin = async id => {
    const access = await actualSkin(id);
    if (retireAfterSkin) context.accountViewGeneration++;
    return access;
  };
  runInContext(source, context);
  return { context, token, result, entered, submit: () => submit({ preventDefault() {}, currentTarget: {} }),
    back() { if (context.pendingTableCreation) context.pendingTableCreation.foreground = false; },
    complete() { result.resolve({ snapshot: { code: 'ABC123' } }); } };
}
test('a delayed creation stays saved without forcing the lobby after deliberate Back', async () => {
  const f = fixture(), pending = f.submit(); f.token.resolve('earned-token'); await f.entered.promise; f.back(); f.complete(); await pending;
  assert.equal(f.context.shown, 0); assert.equal(f.context.saved, 1); assert.equal(f.context.links, 1);
  assert.equal(f.context.clearedActive?.code, 'ABC123', 'A background creation belongs in history without rearming automatic return on reload.');
});
test('Back before account token acquisition cancels creation before sending', async () => {
  const f = fixture(), pending = f.submit(); f.back(); f.token.resolve('earned-token'); f.complete(); await pending;
  assert.equal(f.context.calls, 0); assert.equal(f.context.shown, 0);
});
test('a late creation failure does not open an error over the page the player chose', async () => {
  const f = fixture(), pending = f.submit(); f.token.resolve('earned-token'); await f.entered.promise; f.back();
  f.result.reject(new Error('Old create failed')); await pending; assert.deepEqual(f.context.errors, []);
});
test('normal creation still opens the lobby and links a pending competition', async () => {
  const f = fixture(), pending = f.submit(); f.token.resolve('earned-token'); await f.entered.promise; f.complete(); await pending;
  assert.equal(f.context.calls, 1); assert.equal(f.context.shown, 1); assert.equal(f.context.links, 1);
  assert.equal(f.context.configurations[0].accountToken, 'earned-token');
});

test('earned skin creation cannot dispatch after its captured lease retires at the outer await', async () => {
  const f = fixture({ retireAfterSkin: true }), pending = f.submit();
  f.token.resolve('earned-token'); f.complete(); await pending;
  assert.equal(f.context.calls, 0);
  assert.equal(f.context.shown, 0); assert.equal(f.context.links, 0);
});

for (const blocked of [false, true]) test(`built-in creation ignores ${blocked ? 'blocked' : 'held'} personal authority`, async () => {
  const f = fixture({ skin: '', blocked }), pending = f.submit();
  f.complete(); await pending;
  assert.equal(f.context.tokenReads, 0, 'The built-in path never waits for the unreleased token.');
  assert.equal(f.context.calls, 1); assert.equal(f.context.configurations[0].accountToken, null);
  assert.equal(f.context.shown, 1); assert.equal(f.context.links, 1);
});

test('a rendering failure after confirmed creation leaves the connection error dialog closed', async () => {
  const f = fixture({ skin: '' });
  f.context.showSharedGame = () => { throw new Error('render failed after confirmation'); };
  const pending = f.submit();
  await f.entered.promise;
  f.context.transport.roomCode = 'ABC123'; f.complete();
  await assert.rejects(pending, /render failed after confirmation/);
  assert.deepEqual(f.context.errors, []);
  assert.equal(f.context.calls, 1); assert.equal(f.context.pendingTableCreation, null);
});
