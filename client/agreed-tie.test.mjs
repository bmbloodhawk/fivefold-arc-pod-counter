import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const app = (await readFile(new URL('./app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
function appFunction(name) {
  const start = app.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  const end = app.indexOf('\n}', start);
  // These small helpers can also be written on one line.
  const line = app.slice(start, app.indexOf('\n', start));
  return line.endsWith(' }') ? line : app.slice(start, end + 2);
}
function fixture(overrides = {}) {
  const state = {
    localSimulation: false, protocolVersion: 3, hostSeatId: 0, gameResult: null,
    lifecycle: { status: 'playing', seatIds: [0, 1, 2, 3] },
    turn: { gameStarted: true },
    players: [0, 1, 2, 3].map(i => ({ id: `P${i + 1}`, eliminated: i < 2, connectionStatus: 'connected' })),
    ...overrides,
  };
  const context = vm.createContext({ state, transport: { seatId: 0, status: 'connected' } });
  vm.runInContext(['remainingTiePlayers', 'canRecordTie', 'winnerFromResult'].map(appFunction).join('\n'), context);
  return context;
}

test('tie is available to the host only with exactly two remaining participants', () => {
  const context = fixture();
  assert.equal(vm.runInContext('canRecordTie()', context), true);
  assert.equal(vm.runInContext('remainingTiePlayers().map(p => p.id).join(",")', context), 'P3,P4');
  context.transport.seatId = 1;
  assert.equal(vm.runInContext('canRecordTie()', context), false);
  context.transport.seatId = 0;
  context.state.protocolVersion = 1;
  assert.equal(vm.runInContext('canRecordTie()', context), false, 'legacy pods must not send tie results to older clients');
  context.state.protocolVersion = 3;
  context.state.players[0].eliminated = false;
  assert.equal(vm.runInContext('canRecordTie()', context), false);
  context.state.players[0].eliminated = true;
  context.transport.status = 'reconnecting';
  assert.equal(vm.runInContext('canRecordTie()', context), false);
});

test('tie is unavailable before a game or after its result; empty and next-game seats do not count', () => {
  const context = fixture();
  context.state.turn.gameStarted = false;
  assert.equal(vm.runInContext('canRecordTie()', context), false);
  context.state.turn.gameStarted = true;
  context.state.gameResult = { reason: 'agreed_tie', winnerSeatId: null, tiedSeatIds: [2, 3] };
  assert.equal(vm.runInContext('canRecordTie()', context), false);
  assert.equal(vm.runInContext('winnerFromResult()', context), null, 'a null winner must never select seat zero');
  context.state.gameResult = null;
  context.state.players.push({ id: 'P5', eliminated: false, connectionStatus: 'waiting' });
  context.state.players.push({ id: 'P6', eliminated: false, connectionStatus: 'connected' });
  assert.equal(vm.runInContext('canRecordTie()', context), true);
  context.state.players[3].connectionStatus = 'disconnected';
  assert.equal(vm.runInContext('canRecordTie()', context), true, 'a disconnected participant still belongs to the game');
});

test('local tie records the two remaining seats and completes the game without a winner', async () => {
  const context = fixture({ localSimulation: true });
  Object.assign(context, {
    Date, render: () => {}, showError: error => { throw error; },
    pendingTieSeatIds: [2, 3],
    dom: { confirmWinnerButton: {}, declareWinnerDialog: { close: () => {} } },
  });
  vm.runInContext(appFunction('declareTie'), context);
  await vm.runInContext('declareTie()', context);
  assert.equal(context.state.gameResult.reason, 'agreed_tie');
  assert.equal(context.state.gameResult.winnerSeatId, null);
  assert.deepEqual(Array.from(context.state.gameResult.tiedSeatIds), [2, 3]);
  assert.deepEqual(Array.from(context.state.gameResult.winnerSeatIds), [2, 3]);
  assert.equal(context.state.lifecycle.status, 'complete');
});

test('a game that started with only two players awards no wins for a tie', async () => {
  const context = fixture({ localSimulation: true });
  context.state.players = context.state.players.slice(2);
  context.state.lifecycle.seatIds = [2, 3];
  Object.assign(context, {
    Date, render: () => {}, showError: error => { throw error; }, pendingTieSeatIds: [2, 3],
    dom: { confirmWinnerButton: {}, declareWinnerDialog: { close: () => {} } },
  });
  vm.runInContext(appFunction('declareTie'), context);
  await vm.runInContext('declareTie()', context);
  assert.deepEqual(Array.from(context.state.gameResult.winnerSeatIds), []);
});

test('confirmation does not silently record a different pair when remaining players change', async () => {
  const context = fixture({ localSimulation: true });
  let message;
  Object.assign(context, {
    Date, render: () => {}, showError: error => { message = error.message; }, pendingTieSeatIds: [0, 3],
    dom: { confirmWinnerButton: {}, declareWinnerDialog: { close: () => {} } },
  });
  vm.runInContext(appFunction('declareTie'), context);
  await vm.runInContext('declareTie()', context);
  assert.equal(context.state.gameResult, null);
  assert.match(message, /remaining players changed/);
});
