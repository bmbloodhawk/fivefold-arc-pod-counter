import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { createRealtimeServer } from '../server/src/app.js';
import { MemoryPlaytestLedger } from '../server/src/playtest-ledger.js';

const app = (await readFile(new URL('./app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const page = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const start = app.includes('function currentJoinAttempt(') ? app.indexOf('function currentJoinAttempt(') : app.indexOf('function renderJoinSeatClaim()');
const joinSource = app.slice(start, app.indexOf('function renderCommanderTaxDialog()'));
const submitSource = app.match(/^\$\('#joinForm'\).*$/m)[0];
const nextSource = app.match(/^\$\('#joinStepTwoNext'\).*$/m)[0];
const retrySource = app.match(/^\$\('#joinSeatRetryButton'\).*$/m)?.[0] || '';
const helperSource = app.split('\n').filter(line => /^function commander(NamesFromForm|ColorsFromFields)\(/.test(line)).join('\n');
const viewStart = app.indexOf('function showView(view)');
const viewSource = app.slice(viewStart, app.indexOf('\n}', viewStart) + 2);
const accountSource = app.slice(app.indexOf('function currentPersonalAccess()'), app.indexOf('function retireAccountView('))
  + app.slice(app.indexOf('async function personalAccountToken('), app.indexOf('async function personalFetch('))
  + app.slice(app.indexOf('function renderAccountRecovery()'), app.indexOf('function showAccountRecoveryError('))
  + app.slice(app.indexOf('const SEAT_ASSOCIATION_NOTICE'), app.indexOf('// End account recovery host.'));
const retryAssociationSource = app.match(/^\$\('#retryAccountAssociationButton'\).*$/m)?.[0] || '';
const deferred = () => Promise.withResolvers();

async function fixture(t, capacity = 3) {
  const instance = createRealtimeServer({ appEnv: 'test', ledger: new MemoryPlaytestLedger(), durableRecoveryEnabled: false });
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { instance.server.closeAllConnections(); await new Promise(resolve => instance.server.close(resolve)); });
  const origin = `http://127.0.0.1:${instance.server.address().port}`, requests = [];
  const call = async (path, { connectionId, body, method = body ? 'POST' : 'GET' } = {}) => {
    const response = await fetch(origin + path, { method, headers: { ...(connectionId ? { 'x-connection-id': connectionId } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json(); requests.push({ method, path, status: response.status });
    if (!response.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code, status: response.status });
    return result;
  };
  const host = (await call('/api/connections', { body: {} })).connectionId;
  const made = await call('/api/rooms', { connectionId: host, body: { playerCount: capacity, startingLife: 40, name: 'Host' } });
  return { ...instance, call, requests, host, made, code: made.snapshot.code };
}

function joiner(f, name, tokens = new Map()) {
  const fields = { name, joinCommanderCount: '2', commanderName0: `${name || 'Player'} Alpha`, commanderName1: `${name || 'Player'} Beta` };
  const errors = [], shown = [], nodes = new Map(), colors = ['R', 'G'];
  const stats = { step: 2, claimCalls: 0, inspectCalls: 0, deckLoads: 0, focused: null };
  let submit, accessStatus = 'guest';
  const pairedSession = Object.freeze({ uid: 'fixture-player', token: 'fixture-paired-token', sessionKey: Object.freeze({}) });
  const node = key => {
    if (!nodes.has(key)) nodes.set(key, { value: '', hidden: true, disabled: false, textContent: '',
      addEventListener(type, handler) { this[type] = handler; }, focus() { stats.focused = key; }, replaceChildren() {}, append() {},
      requestSubmit() { return submit({ preventDefault() {}, currentTarget: { fields } }); },
    });
    return nodes.get(key);
  };
  const seat = node('#joinSeat');
  Object.defineProperty(seat, 'innerHTML', { set(html) { this.html = html; this.value = [...html.matchAll(/<option value="([^"]*)"/g)][0]?.[1] || ''; } });
  node('#podCode').value = f.code;
  node('#joinForm').addEventListener = (type, handler) => { submit = handler; };
  const transport = {
    sessionEpoch: 0, inspectRoom: () => { stats.inspectCalls++; return f.call(`/api/rooms/${node('#podCode').value}`); },
    hasStoredReclaimToken: (code, seatId) => tokens.has(seatId),
    async claimRoom(input) {
      const connectionId = (await f.call('/api/connections', { body: {} })).connectionId;
      const { code, accountTokenAtClaim, newSeatOnly, ...details } = input;
      transport.sessionEpoch++; accountTokenAtClaim?.(); stats.claimCalls++;
      const body = !newSeatOnly && tokens.has(details.seatId) ? { seatId: details.seatId, reclaimToken: tokens.get(details.seatId) } : details;
      const result = await f.call(`/api/rooms/${code}/claim`, { connectionId, body });
      if (result.snapshot) { transport.roomCode = code; transport.seatId = details.seatId; }
      return result;
    },
  };
  const dom = { joinSeat: seat, joinName: node('#joinName'), joinDeck: node('#joinDeck'), joinSeatClaim: node('#joinSeatClaim'), joinCodeStatus: node('#joinCodeStatus'),
    joinSeatView: { hidden: false }, join: {}, landing: {}, game: {}, lobby: {}, intermission: {},
    joinCommanderNames: { querySelector(selector) { return { dataset: { commanderColors: colors[Number(/commanderName(\d+)/.exec(selector)[1])] } }; } },
  };
  dom.views = [dom.joinSeatView, dom.join, dom.landing, dom.game, dom.lobby, dom.intermission];
  const context = createContext({ $: node, $$: () => [], dom, transport, joinGameFormat: 'commander', joinSeatRecovery: null, joinSubmitAttempt: null, joinSetupRevision: 0, uncertainJoinTables: new Map(),
    selectedDeckId: '', state: null, pendingTableCreation: null, backgroundTableEpoch: null, activeTableRecoveryEpoch: null,
    competitionHub: { clearPending() { stats.groupBinding = false; }, seatBindingIntent: () => stats.groupBinding ? { pending: 'fixture-group', scopeId: 'pod_fixture', guest: false } : null,
      retrySeatAssociation(association, lease) {
        assert.equal(association, context.currentSeatAssociation()); assert.ok(context.isPersonalLeaseCurrent(lease));
        stats.associationRetries = (stats.associationRetries || 0) + 1;
      } }, window: { scrollTo() {} }, dialLayout: { update() {} }, syncGameWakeLock() {}, clearActiveTable() {}, cancelActiveTableRecovery() {},
    FormData: class { constructor(form) { this.fields = form.fields; } get(key) { return this.fields[key]; } }, normaliseIdentity: values => values,
    updateFormatSetup() {}, loadSetupDecks() { stats.deckLoads++; dom.joinDeck.value = ''; }, showJoinStep(step) { stats.step = step; },
    personalSession: pairedSession, discoveredTarget: 'acct_fixture', accountDeleteView: null, awardProfileEpoch: 0, accountHostEpoch: 0, accountViewGeneration: 0, pendingSeatAssociation: null,
    accountRecovery: { currentAccess: () => ({ status: accessStatus, uid: pairedSession.uid, targetAccountId: 'acct_fixture' }),
      state: () => ({ phase: accessStatus === 'guest' ? 'guest' : 'ready', available: accessStatus === 'authorized', targetAccountId: 'acct_fixture', operations: [] }) },
    isAccountSessionCurrent: session => session?.uid === pairedSession.uid && session.sessionKey === pairedSession.sessionKey,
    accountRecoveryError: code => Object.assign(new Error('Account linking requires recovery.'), { code }),
    currentAccountToken: async () => null,
    async currentAccountSession() { const token = await context.currentAccountToken(); return token ? Object.freeze({ ...pairedSession, token }) : null; },
    async personalAccountLease() { return context.currentPersonalAccess(); },
    showError(error) { errors.push({ message: error.message, code: error.code, status: error.status }); }, showSharedGame(snapshot) { shown.push(snapshot); },
  });
  runInContext(accountSource + '\n' + viewSource + '\n' + joinSource + '\n' + helperSource + '\n' + nextSource + '\n' + submitSource + '\n' + retrySource + '\n' + retryAssociationSource, context);
  const draft = () => JSON.stringify({ fields, colors, deck: dom.joinDeck.value, selectedDeckId: context.selectedDeckId });
  return { fields, errors, shown, nodes, dom, context, stats, transport, draft,
    setAccountAccess(status) { accessStatus = status; },
    async prepare() { await runInContext('refreshJoinSeats()', context); node('#joinStepTwoNext').click(); node('#joinStepThreeNext').click(); dom.joinDeck.value = `${name || 'Player'}-deck`; context.selectedDeckId = dom.joinDeck.value; },
    submit: () => submit({ preventDefault() {}, currentTarget: { fields } }),
    async confirm(seatId) { seat.value = `P${seatId + 1}`; runInContext('renderJoinSeatClaim()', context); return node('#joinStepTwoNext').click(); },
    refresh: () => node('#joinSeatRetryButton').click(),
    navigate(view) { runInContext(`showView(dom.${view})`, context); },
  };
}

function recovery(flow, { blocked } = {}) {
  assert.equal(flow.stats.step, 2);
  assert.equal(flow.dom.joinSeatView.hidden, false);
  assert.equal(flow.nodes.get('#joinSeat').value, '', 'no replacement is selected silently');
  assert.equal(flow.nodes.get('#joinStepTwoNext').disabled, true);
  assert.equal(flow.nodes.get('#joinSeatStatus').hidden, false);
  assert.match(flow.nodes.get('#joinSeatStatus').textContent, /details.*kept/i);
  if (blocked) assert.match(flow.nodes.get('#joinSeatStatus').textContent, blocked);
  assert.equal(flow.errors.length, 0, 'known conflicts belong to the visible join flow');
}

for (const first of ['A', 'B']) test(`${first} finishes first: loser explicitly confirms another seat with the entire draft`, async t => {
  const f = await fixture(t), a = joiner(f, 'A'), b = joiner(f, 'B');
  await Promise.all([a.prepare(), b.prepare()]);
  const winner = first === 'A' ? a : b, loser = winner === a ? b : a, draft = loser.draft();
  assert.equal(f.service.room(f.code).seats[1].claimed, false);
  await winner.submit(); await loser.submit(); recovery(loser);
  assert.match(loser.nodes.get('#joinSeatStatus').textContent, /P2 was taken/);
  assert.doesNotMatch(loser.nodes.get('#joinSeat').html, /value="P2"/);
  assert.equal(loser.draft(), draft); assert.equal(loser.stats.deckLoads, 1); assert.equal(loser.stats.claimCalls, 0);
  await loser.confirm(2);
  assert.equal(loser.shown.length, 1); assert.equal(loser.draft(), draft);
  const seats = f.service.snapshot(f.service.room(f.code)).seats;
  assert.equal(seats[1].name, winner.fields.name); assert.equal(seats[2].name, loser.fields.name);
  assert.deepEqual(seats[2].commanderNames, [loser.fields.commanderName0, loser.fields.commanderName1]);
  assert.deepEqual(seats[2].commanderColors, [['R'], ['G']]);
});

test('post-GET SEAT_RESERVED follows the same recovery without replaying the claim', async t => {
  const f = await fixture(t), a = joiner(f, 'A'), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  const inspect = a.transport.inspectRoom; let first = true;
  a.transport.inspectRoom = async () => { const snapshot = await inspect(); if (first) { first = false; await b.submit(); } return snapshot; };
  const draft = a.draft(); await a.submit(); recovery(a);
  assert.equal(a.stats.claimCalls, 1); assert.equal(a.draft(), draft);
  await a.confirm(2); assert.equal(a.stats.claimCalls, 2); assert.equal(a.shown.length, 1);
  assert.equal(f.service.room(f.code).seats[1].name, 'B');
});

test('a second collision clears the replacement and keeps the draft for another explicit choice', async t => {
  const f = await fixture(t, 4), a = joiner(f, 'A'), b = joiner(f, 'B'), c = joiner(f, 'C');
  await Promise.all([a.prepare(), b.prepare(), c.prepare()]); await b.submit(); await a.submit();
  c.nodes.get('#joinSeat').value = 'P3'; await c.submit();
  const draft = a.draft(); await a.confirm(2); recovery(a);
  assert.equal(a.draft(), draft); assert.match(a.nodes.get('#joinSeatStatus').textContent, /P3 was taken/);
  await a.confirm(3); assert.equal(f.service.room(f.code).seats[3].name, 'A');
});

test('blank name uses the explicitly confirmed replacement seat default', async t => {
  const f = await fixture(t), a = joiner(f, ''), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  await b.submit(); await a.submit(); await a.confirm(2);
  assert.equal(a.fields.name, ''); assert.equal(f.service.room(f.code).seats[2].name, 'P3');
});

test('a full Table preserves details and offers a read-only refresh without expanding capacity', async t => {
  const f = await fixture(t, 2), a = joiner(f, 'A'), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  const draft = a.draft(); await b.submit(); await a.submit(); recovery(a, { blocked: /full/i });
  assert.equal(a.draft(), draft); assert.equal(a.nodes.get('#joinSeat').disabled, true);
  await a.submit(); assert.match(a.nodes.get('#joinSeatStatus').textContent, /full/i);
  await a.refresh(); assert.equal(a.stats.claimCalls, 0); assert.equal(f.service.room(f.code).seats.length, 2);
});

for (const afterGet of [false, true]) test(`host starts ${afterGet ? 'after' : 'before'} final GET: draft retained and late joining blocked`, async t => {
  const f = await fixture(t), a = joiner(f, 'A'), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  await b.submit(); a.nodes.get('#joinSeat').value = 'P3';
  const startGame = () => f.call(`/api/rooms/${f.code}/start-game`, { connectionId: f.host, body: { baseVersion: f.service.room(f.code).version } });
  if (afterGet) { const inspect = a.transport.inspectRoom; let first = true; a.transport.inspectRoom = async () => { const result = await inspect(); if (first) { first = false; await startGame(); } return result; }; }
  else await startGame();
  const draft = a.draft(); await a.submit(); recovery(a, { blocked: /game.*started/i });
  assert.equal(a.draft(), draft); assert.equal(f.service.room(f.code).seats[2].claimed, false);
});

test('failed conflict refresh discards stale choices; manual refresh never claims a seat', async t => {
  const f = await fixture(t), a = joiner(f, 'A'), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  const inspect = a.transport.inspectRoom; let reads = 0;
  a.transport.inspectRoom = async () => { if (++reads === 1) { const stale = await inspect(); await b.submit(); return stale; } throw new Error('Unavailable'); };
  const draft = a.draft(); await a.submit(); recovery(a, { blocked: /could not refresh/i });
  assert.doesNotMatch(a.nodes.get('#joinSeat').html, /value="P[1-8]"/);
  a.transport.inspectRoom = inspect; await a.refresh(); recovery(a);
  assert.equal(a.stats.claimCalls, 1); assert.equal(a.draft(), draft);
});

test('unknown response after a successful claim is not retried or treated as an available replacement', async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare();
  const claim = a.transport.claimRoom; a.transport.claimRoom = async input => { await claim(input); throw new Error('Response lost'); };
  const draft = a.draft(); await a.submit();
  assert.equal(a.stats.claimCalls, 1); assert.equal(a.draft(), draft);
  assert.match(a.nodes.get('#joinSeatStatus').textContent, /could not.*confirm|couldn't.*confirm/i);
  assert.equal(a.nodes.get('#joinSeat').disabled, true);
  await a.submit(); assert.equal(a.stats.claimCalls, 1, 'an uncertain claim must not be replayed');
  assert.equal(f.service.room(f.code).seats.filter(seat => seat.claimed).length, 2);
});

test('a failed server acknowledgement is not treated as a known rejected claim', async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare(); let posts = 0;
  a.transport.claimRoom = async input => { input.accountTokenAtClaim(); posts++; throw Object.assign(new Error('Save acknowledgement failed'), { status: 503, code: 'RECOVERY_SAVE_FAILED' }); };
  const reads = a.stats.inspectCalls; await a.submit(); await a.submit();
  assert.equal(posts, 1); assert.equal(a.stats.inspectCalls, reads + 1);
  assert.match(a.nodes.get('#joinSeatStatus').textContent, /could not.*confirm/i);
});

test('an obsolete conflict refresh cannot overwrite choices after changing the Table', async t => {
  const f = await fixture(t), a = joiner(f, 'A'), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  const inspect = a.transport.inspectRoom, gate = deferred(), entered = deferred(); let reads = 0;
  a.transport.inspectRoom = async () => {
    const result = await inspect();
    if (++reads === 1) { await b.submit(); return result; }
    entered.resolve(); await gate.promise; return result;
  };
  const pending = a.submit(); await entered.promise; a.navigate('join');
  a.nodes.get('#podCode').value = 'NEW123';
  a.nodes.get('#joinSeat').innerHTML = '<option value="P8">New Table choice</option>';
  gate.resolve(); await pending;
  assert.equal(a.nodes.get('#joinSeat').value, 'P8'); assert.equal(a.dom.join.hidden, false);
  assert.equal(a.shown.length, 0); assert.equal(a.errors.length, 0);
});

test('a second submit cannot post another join while the first one is pending', async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare();
  const inspect = a.transport.inspectRoom, gate = deferred(), entered = deferred();
  a.transport.inspectRoom = async () => { const result = await inspect(); entered.resolve(); await gate.promise; return result; };
  const pending = a.submit(); await entered.promise; await a.submit(); gate.resolve(); await pending;
  assert.equal(a.stats.claimCalls, 1); assert.equal(a.shown.length, 1);
});

test('ordinary saved-seat reclaim retains its original authority and details', async t => {
  const f = await fixture(t), saved = joiner(f, 'Draft', new Map([[0, f.made.reclaimToken]]));
  await runInContext('refreshJoinSeats()', saved.context);
  assert.equal(saved.shown.length, 1); assert.equal(saved.shown[0].seats[0].name, 'Host');
  assert.equal(saved.stats.claimCalls, 1);
});

test('recovery excludes occupied saved seats and never automatically reclaims them', async t => {
  const f = await fixture(t, 4), a = joiner(f, 'A'), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  await b.submit(); a.transport.hasStoredReclaimToken = (code, seatId) => seatId === 0;
  await a.submit(); recovery(a);
  assert.doesNotMatch(a.nodes.get('#joinSeat').html, /value="P1"/); assert.equal(a.stats.claimCalls, 0);
  assert.equal(f.service.room(f.code).seats[0].name, 'Host');
});

test('explicit replacement ignores an obsolete credential for a now-free seat', async t => {
  const f = await fixture(t), tokens = new Map(), a = joiner(f, 'A', tokens), b = joiner(f, 'B');
  await Promise.all([a.prepare(), b.prepare()]); await b.submit(); await a.submit();
  tokens.set(2, 'obsolete-seat-credential');
  await a.confirm(2);
  assert.equal(f.service.room(f.code).seats[2].name, 'A');
  assert.deepEqual(f.service.room(f.code).seats[2].commanderNames, ['A Alpha', 'A Beta']);
  assert.ok(a.shown[0]);
});

for (const waitAt of ['inspection', 'account token']) test(`navigation during ${waitAt} cancels the unsent join and ignores obsolete recovery`, async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare();
  const gate = deferred(), entered = deferred();
  if (waitAt === 'inspection') { const inspect = a.transport.inspectRoom; a.transport.inspectRoom = async () => { const result = await inspect(); entered.resolve(); await gate.promise; return result; }; }
  else { a.stats.groupBinding = true; a.setAccountAccess('authorized'); a.context.currentAccountToken = async () => { entered.resolve(); await gate.promise; return null; }; }
  const pending = a.submit(); await entered.promise; a.navigate('landing'); a.navigate('joinSeatView'); gate.resolve(); await pending;
  assert.equal(a.stats.claimCalls, 0); assert.equal(a.shown.length, 0); assert.equal(a.errors.length, 0);
});

for (const failure of ['blocked', 'token failure']) test(`${failure} account association joins the seat with a visible explicit recovery retry`, async t => {
  const f = await fixture(t), a = joiner(f, 'Recovering player'); await a.prepare();
  a.setAccountAccess(failure === 'blocked' ? 'blocked' : 'authorized');
  let tokens = 0;
  a.context.currentAccountToken = async () => { tokens++; throw Object.assign(new Error('Synthetic recovery failure.'), { code: 'ACCOUNT_RECOVERY_BLOCKED' }); };
  if (failure === 'token failure') {
    await assert.rejects(a.context.personalAccountToken(a.context.currentPersonalAccess()), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
    a.setAccountAccess('blocked');
  }
  await a.submit();
  assert.equal(a.shown.length, 1); assert.equal(a.stats.claimCalls, 1);
  assert.equal(tokens, failure === 'blocked' ? 0 : 1);
  const pending = a.context.pendingSeatAssociation;
  assert.ok(pending); assert.equal(pending.code, f.code); assert.equal(pending.seatId, a.transport.seatId);
  assert.equal(a.nodes.get('#competitionSetupStatus').hidden, false);
  assert.match(a.nodes.get('#competitionSetupStatus').textContent, /Account linking needs recovery/);
  assert.equal(a.nodes.get('#retryAccountAssociationButton').hidden, false, 'A pending association needs a visible explicit retry.');
  a.setAccountAccess('authorized');
  a.nodes.get('#retryAccountAssociationButton').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.stats.associationRetries, 1); assert.equal(a.context.pendingSeatAssociation, pending);
  assert.equal(a.stats.claimCalls, 1, 'Account retry must not re-submit the seat claim.');
});

test('saved-seat recovery does not request personal authority while account recovery is blocked', async t => {
  const f = await fixture(t), a = joiner(f, 'Keep existing seat', new Map([[0, f.made.reclaimToken]]));
  a.setAccountAccess('blocked');
  a.context.currentAccountToken = () => assert.fail('The saved seat uses its own reclaim credential.');
  await runInContext('refreshJoinSeats()', a.context);
  assert.equal(a.shown.length, 1); assert.equal(a.context.pendingSeatAssociation, null);
  assert.equal(f.service.room(f.code).seats[0].name, 'Host');
});

for (const waitAt of ['inspection', 'account token', 'conflict refresh']) test(`a new Table can be joined before an obsolete ${waitAt} resolves`, async t => {
  const f = await fixture(t), a = joiner(f, 'A'), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  const host = (await f.call('/api/connections', { body: {} })).connectionId;
  const next = await f.call('/api/rooms', { connectionId: host, body: { playerCount: 2, startingLife: 40 } });
  const gate = deferred(), entered = deferred(); t.after(() => gate.resolve());
  if (waitAt === 'account token') {
    let first = true;
    a.stats.groupBinding = true;
    a.setAccountAccess('authorized');
    a.context.currentAccountToken = async () => { if (first) { first = false; entered.resolve(); await gate.promise; } return null; };
  } else {
    const inspect = a.transport.inspectRoom; let reads = 0;
    a.transport.inspectRoom = async () => {
      const result = await inspect(); const read = ++reads;
      if (waitAt === 'conflict refresh' && read === 1) await b.submit();
      if (read === (waitAt === 'conflict refresh' ? 2 : 1)) { entered.resolve(); await gate.promise; }
      return result;
    };
  }
  const pending = a.submit(); await entered.promise; a.navigate('join');
  a.nodes.get('#podCode').value = next.snapshot.code; await a.prepare(); await a.submit();
  assert.equal(a.shown.length, 1, 'a stale read-only join must not lock the new intent');
  assert.equal(a.shown[0].code, next.snapshot.code);
  gate.resolve(); await pending;
  assert.equal(a.shown.length, 1); assert.equal(a.errors.length, 0);
});

test('abandoning setup or conflict recovery creates no seat lock', async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare(); a.navigate('landing');
  const fresh = joiner(f, 'Fresh page'); await fresh.prepare();
  assert.equal(fresh.nodes.get('#joinSeat').value, 'P2'); assert.equal(f.service.room(f.code).seats[1].claimed, false);
});

test('conflict status and manual refresh are available inside the visible seat step', () => {
  const step = page.slice(page.indexOf('<section class="join-step" data-join-step="2"'), page.indexOf('<section class="join-step" data-join-step="3"'));
  assert.match(step, /id="joinSeatStatus"[^>]*(?:role="status"|aria-live="polite")/);
  assert.match(step, /id="joinSeatRetryButton"[^>]*type="button"/);
});

test('same-table navigation while a sent claim is unresolved cannot produce a second claim', async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare();
  const claim = a.transport.claimRoom, gate = deferred(), entered = deferred(); let first = true;
  t.after(() => gate.resolve());
  a.transport.claimRoom = async input => {
    const result = await claim(input);
    if (first) { first = false; entered.resolve(); await gate.promise; throw new Error('Response lost'); }
    return result;
  };
  const pending = a.submit(); await entered.promise;
  a.navigate('join'); await a.prepare();
  gate.resolve(); await pending; await a.submit();
  assert.equal(f.service.room(f.code).seats.filter(seat => seat.claimed).length, 2);
  assert.equal(a.stats.claimCalls, 1);
});

test('looking up another Table does not forget an unresolved claim for the first Table', async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare();
  const claim = a.transport.claimRoom; let first = true;
  a.transport.claimRoom = async input => {
    const result = await claim(input);
    if (first) { first = false; throw new Error('Response lost'); }
    return result;
  };
  await a.submit();
  const host = (await f.call('/api/connections', { body: {} })).connectionId;
  const next = await f.call('/api/rooms', { connectionId: host, body: { playerCount: 2, startingLife: 40 } });
  a.navigate('join'); a.nodes.get('#podCode').value = next.snapshot.code; await a.prepare();
  a.navigate('join'); a.nodes.get('#podCode').value = f.code; await a.prepare(); await a.submit();
  assert.equal(f.service.room(f.code).seats.filter(seat => seat.claimed).length, 2);
  assert.equal(a.stats.claimCalls, 1);
});

for (const outcome of ['lost', 'ignored']) test(`a different Table may be joined while the first sent response becomes ${outcome}`, async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare();
  const host = (await f.call('/api/connections', { body: {} })).connectionId;
  const next = await f.call('/api/rooms', { connectionId: host, body: { playerCount: 2, startingLife: 40 } });
  const claim = a.transport.claimRoom, gate = deferred(), entered = deferred(); let first = true;
  t.after(() => gate.resolve());
  a.transport.claimRoom = async input => {
    const result = await claim(input);
    if (first) {
      first = false; entered.resolve(); await gate.promise;
      if (outcome === 'ignored') return { ignored: true };
      throw new Error('Response lost');
    }
    return result;
  };
  const pending = a.submit(); await entered.promise;
  a.navigate('join'); a.nodes.get('#podCode').value = next.snapshot.code; await a.prepare(); await a.submit();
  assert.equal(a.shown.length, 1, 'an uncertain sent claim must not lock unrelated Tables');
  assert.equal(a.shown[0].code, next.snapshot.code);
  gate.resolve(); await pending;
  assert.equal(a.shown.length, 1); assert.equal(a.nodes.get('#joinSeatStatus').hidden, true, 'old failure must not alter the new view');
  const reads = a.stats.inspectCalls;
  a.navigate('join'); a.nodes.get('#podCode').value = f.code; await a.prepare(); await a.submit();
  assert.equal(a.stats.inspectCalls, reads, 'uncertain same-Table lookup must stay blocked');
  assert.equal(a.stats.claimCalls, 2);
  assert.equal(f.service.room(f.code).seats.filter(seat => seat.claimed).length, 2);
  assert.equal(f.service.room(next.snapshot.code).seats.filter(seat => seat.claimed).length, 2);
});

test('a definitive rejection after navigation releases the original Table guard', async t => {
  const f = await fixture(t), a = joiner(f, 'A'), b = joiner(f, 'B'); await Promise.all([a.prepare(), b.prepare()]);
  const claim = a.transport.claimRoom, gate = deferred(), entered = deferred(); let first = true;
  t.after(() => gate.resolve());
  a.transport.claimRoom = async input => {
    if (!first) return claim(input);
    first = false; await b.submit();
    try { return await claim(input); } catch (error) { entered.resolve(); await gate.promise; throw error; }
  };
  const pending = a.submit(); await entered.promise; a.navigate('landing'); gate.resolve(); await pending;
  a.navigate('join'); const reads = a.stats.inspectCalls; await a.prepare();
  assert.equal(a.stats.inspectCalls, reads + 1); assert.equal(a.nodes.get('#joinSeat').value, 'P3');
  await a.submit(); assert.equal(a.shown.length, 1); assert.equal(f.service.room(f.code).seats[2].name, 'A');
});

test('a presentation error after a confirmed response does not recreate claim uncertainty', async t => {
  const f = await fixture(t), a = joiner(f, 'A'); await a.prepare();
  a.context.showSharedGame = () => { throw new Error('Presentation failed'); };
  await a.submit(); assert.equal(a.stats.claimCalls, 1);
  a.navigate('join'); const reads = a.stats.inspectCalls; await a.prepare();
  assert.equal(a.stats.inspectCalls, reads + 1); assert.equal(a.nodes.get('#joinSeatStatus').hidden, true);
  assert.equal(a.stats.claimCalls, 1); assert.equal(f.service.room(f.code).seats[1].name, 'A');
});

for (const outcome of ['success', 'saved-seat success', 'failure']) test(`a delayed Find ${outcome} cannot overwrite an uncertain claim or its draft`, async t => {
  const f = await fixture(t), a = joiner(f, 'A'); a.navigate('join');
  const inspect = a.transport.inspectRoom, gate = deferred(), entered = deferred(); let first = true;
  t.after(() => gate.resolve());
  a.transport.inspectRoom = async () => {
    const result = await inspect();
    if (first) {
      first = false; entered.resolve(); await gate.promise;
      if (outcome === 'failure') throw new Error('Delayed lookup failed');
    }
    return result;
  };
  const delayedFind = runInContext('refreshJoinSeats()', a.context); await entered.promise;
  await a.prepare();
  const claim = a.transport.claimRoom;
  a.transport.claimRoom = async input => { await claim(input); throw new Error('Response lost'); };
  await a.submit();
  const pendingState = () => ({ draft: a.draft(), seat: a.dom.joinSeat.value, seatHtml: a.dom.joinSeat.html,
    seatDisabled: a.dom.joinSeat.disabled, status: a.nodes.get('#joinSeatStatus').textContent,
    codeStatus: a.dom.joinCodeStatus.textContent, deckLoads: a.stats.deckLoads });
  const before = pendingState();
  assert.equal(before.seatDisabled, true); assert.equal(before.seat, '');
  assert.match(before.status, /could not.*confirm/i);
  // Even a newly available saved credential must not turn this old lookup into reclaim.
  if (outcome === 'saved-seat success') a.transport.hasStoredReclaimToken = (code, seatId) => seatId === 0;
  gate.resolve(); await delayedFind;
  assert.deepEqual(pendingState(), before, 'an old lookup must leave pending guidance and every setup field intact');
  await a.submit();
  assert.equal(a.stats.claimCalls, 1); assert.equal(a.shown.length, 0); assert.equal(a.errors.length, 0);
  assert.equal(f.service.room(f.code).seats.filter(seat => seat.claimed).length, 2);
});
