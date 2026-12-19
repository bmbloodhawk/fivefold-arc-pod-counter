import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealtimeServer, RoomService } from '../src/app.js';
import { Competitions } from '../src/competitions.js';
import { CompetitionTables } from '../src/competition-tables.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { CompetitionRecovery } from '../src/competition-recovery.js';

test('hanging optional discovery does not block casual HTTP play or launch overlapping recovery', async t => {
  let reads = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const instance = createRealtimeServer({ competitionStore: { read: async () => { reads++; return gate; }, update: async () => { throw new Error('Unexpected competition write'); } } });
  const recovery = new CompetitionRecovery({ domain: instance.competitions, tables: instance.competitionTables });
  const pending = recovery.tick();
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { release({ tables: {} }); instance.server.closeAllConnections(); return new Promise(resolve => instance.server.close(resolve)); });
  const origin = `http://127.0.0.1:${instance.server.address().port}`;
  const health = await fetch(origin + '/health', { signal: AbortSignal.timeout(2000) });
  assert.equal(health.status, 200);
  const host = instance.service.createConnection().connectionId;
  const guest = instance.service.createConnection().connectionId;
  const code = instance.service.createRoom(host, { playerCount: 2, startingLife: 40 }).snapshot.code;
  instance.service.claimSeat(code, guest, { seatId: 1 });
  instance.service.startGame(code, host, { baseVersion: instance.service.room(code).version });
  const response = await fetch(`${origin}/api/rooms/${code}/adjust`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-connection-id': guest }, body: JSON.stringify({ counter: 'life', delta: -7 }), signal: AbortSignal.timeout(2000) });
  assert.equal(response.status, 200); assert.equal(instance.service.room(code).seats[1].counters.life, 33);
  await recovery.tick(); assert.equal(reads, 1);
  release({ tables: {} }); await pending; assert.equal(recovery.running, false);
});

test('failed discovery retries on the next tick and idle scopes leave the recovery set', async () => {
  let attempts = 0, captures = 0; const errors = [];
  const tables = { pendingScopes: new Map(), reconcile: async () => { captures++; } };
  const domain = { directory: async () => {
    if (++attempts === 1) throw new Error('Fixture unavailable');
    return { tables: { key: { kind: 'pod', id: 'pod_fixture' } } };
  }, readScope: async () => ({ tables: { key: { captures: {} } } }) };
  const recovery = new CompetitionRecovery({ domain, tables, logger: { error: (...message) => errors.push(message) } });
  await recovery.tick(); assert.equal(errors.length, 1); assert.equal(recovery.discovered, false);
  await recovery.tick(); assert.equal(captures, 1); assert.equal(recovery.discovered, true); assert.equal(tables.pendingScopes.size, 0);
});

test('pending Pod capture polls only completion evidence and repairs a later result after restart', async t => {
  const db = await startCompetitionRestFixture();
  t.after(() => db.close());
  const errors = [], logger = { error: (...args) => errors.push(args) };
  const ledger = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture', logger });
  ledger.accessToken = async () => 'local-fixture-only';
  const domain = new Competitions({ store: ledger });
  const service = new RoomService({ ledger });
  const initial = new CompetitionTables({ domain, service, ledger });
  const pod = await domain.createPod('a', { name: 'Friday', displayName: 'A' });
  const invite = await domain.invite('a', 'pod', pod.id);
  await domain.joinPod('b', invite.token, { displayName: 'B' });
  const host = service.createConnection().connectionId, guest = service.createConnection().connectionId;
  const code = service.createRoom(host, { playerCount: 2, seatCapacity: 8, startingLife: 40 }).snapshot.code;
  service.claimSeat(code, guest, { seatId: 2 });
  await initial.bind('a', { kind: 'pod', id: pod.id, code, connectionId: host });
  await initial.claim('b', { code, connectionId: guest });
  await initial.start(code, host, { baseVersion: service.room(code).version });
  await ledger.flush();
  const game = service.room(code).gameId;
  const tables = new CompetitionTables({ domain, service: new RoomService({ ledger }), ledger });
  const worker = new CompetitionRecovery({ domain, tables, logger });
  await worker.tick();
  const start = db.calls.length;
  await worker.tick();
  assert.deepEqual(db.calls.slice(start).map(c => [c.method, c.path]), [
    ['GET', '/competitions/pods/' + pod.id + '.json'],
    ['GET', '/playtests/' + game + '/recap/_competitionSource.json'],
    ['GET', '/recovery/' + code + '/room/completedGames.json'],
  ]);
  assert.equal(tables.pendingScopes.size, 1);

  // Save the completed room, simulating interruption before the separate archive PUT.
  ledger.complete = () => undefined;
  service.declareWinner(code, host, { winnerSeatId: 0, baseVersion: service.room(code).version });
  await ledger.flush();
  assert.equal(await ledger.readArchivedSource(game), null);
  const repair = db.calls.length;
  await worker.tick();
  assert.deepEqual(errors, []);
  assert.equal(tables.pendingScopes.size, 0);
  assert.equal(db.calls.at(-1).path, '/competitions/pods/' + pod.id + '.json');
  assert.equal(db.calls.at(-1).method, 'GET', 'check for concurrent starts before retiring the Pod');
  assert.equal(db.calls.slice(repair).some(c => c.path === '/recovery/' + code + '.json'), false);
  assert.equal((await ledger.readArchivedSource(game)).gameId, game);
  assert.equal((await domain.readScope('pod', pod.id)).games[game].gameId, game);
  const idle = db.calls.length;
  await worker.tick();
  assert.equal(db.calls.length, idle);
});
