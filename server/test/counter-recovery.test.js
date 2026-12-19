import { expireEliminationWindow } from '../test-support/expire-elimination-window.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRealtimeServer } from '../src/app.js';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const gate = () => { let release; return { promise: new Promise(resolve => { release = resolve; }), release: () => release() }; };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Address the logical recovery record for either a standalone PUT or a batch.
function recoveryWrite(url, options, path) {
  if (!path) return null;
  if (options.method === 'PUT' && url.endsWith(path)) return JSON.parse(options.body);
  if (options.method === 'PATCH') return JSON.parse(options.body)[path.replace(/^\//, '').replace(/\.json$/, '')] || null;
  return null;
}
async function fixture(t, intercept = async () => null, options = {}) {
  const database = await startCompetitionRestFixture({ delayMs: 5 }), releases = [];
  const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture',
    logger: { error() {} }, fetchImpl: async (url, options = {}) => {
      const response = await intercept(url, options); return response || fetch(url, options);
    } });
  ledger.accessToken = async () => 'local-fixture-only';
  const app = createRealtimeServer({ appEnv: 'test', ledger, autoRecoverRooms: true, ...options });
  const servers = [app.server];
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const release of releases) release();
    await ledger.flush();
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await database.close();
  });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const call = async (code, action, connectionId, body, method = 'POST', endpoint = origin) => {
    const response = await fetch(endpoint + '/api/rooms/' + code + (action ? '/' + action : ''), {
      method, signal: AbortSignal.timeout(10000), headers: { ...(connectionId ? {'x-connection-id': connectionId} : {}), 'content-type': 'application/json' },
      ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    });
    return {status:response.status, data:await response.json()};
  };
  async function room() {
    const host = app.service.createConnection().connectionId, guest = app.service.createConnection().connectionId;
    const created = app.service.createRoom(host,{playerCount:2,startingLife:40});
    const code = created.snapshot.code;
    app.service.claimSeat(code,guest,{seatId:1,name:'Guest'});
    app.service.startGame(code,host,{baseVersion:app.service.room(code).version});
    await ledger.flush(); return {code,host,guest,reclaimToken:created.reclaimToken};
  }
  return {...app,ledger,database,call,room,releases,origin,servers};
}

for (const withNotes of [false, true]) test(`recovered Table reset ${withNotes ? 'preserves nonempty notes' : 'handles Firebase-omitted empty notes'} and archives the incomplete game`, { timeout: 10000 }, async t => {
  let recapPayload;
  const f = await fixture(t, async (url, options) => {
    if (options.method === 'PUT' && /\/playtests\/[^/]+\/recap\.json$/.test(url)) recapPayload = JSON.parse(options.body);
  });
  const host = f.service.createConnection().connectionId, guest = f.service.createConnection().connectionId;
  const created = f.service.createRoom(host, { playerCount: 2, startingLife: 40, name: 'Recovery host',
    commanderNames: ['Krenko, Mob Boss'], commanderColors: [['R']] });
  const code = created.snapshot.code;
  f.service.claimSeat(code, guest, { seatId: 1, name: 'Recovery guest' });
  f.service.startGame(code, host, { baseVersion: f.service.room(code).version });
  const adjusted = await f.call(code, 'adjust', host, { counter: 'life', delta: -3, operationId: `recovered_reset_${withNotes}_001` });
  assert.equal(adjusted.status, 200);
  const expectedNotes = [];
  if (withNotes) {
    const note = await f.call(code, 'playtest-notes', host, { text: 'Keep this note across recovery.' });
    assert.equal(note.status, 201); expectedNotes.push(note.data.note);
  }
  await f.ledger.flush();
  const saved = f.database.read(`recovery/${code}.json`), previousGameId = saved.room.gameId;
  assert.equal(Object.hasOwn(saved.room, 'playtestNotes'), withNotes, 'Use the real Firebase shape, including omission of empty arrays.');
  const restarted = createRealtimeServer({ appEnv: 'staging', ledger: f.ledger }); f.servers.push(restarted.server);
  await new Promise(resolve => restarted.server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${restarted.server.address().port}`;
  const restored = await f.call(code, '', undefined, undefined, 'GET', endpoint);
  assert.equal(restored.status, 200); assert.equal(restored.data.snapshot.seats[0].counters.life, 37);
  const owner = restarted.service.createConnection().connectionId;
  const reclaimed = await f.call(code, 'reclaim', owner, { seatId: 0, reclaimToken: created.reclaimToken }, 'POST', endpoint);
  assert.equal(reclaimed.status, 200);
  const reset = await f.call(code, 'reset', owner, { baseVersion: reclaimed.data.snapshot.version }, 'POST', endpoint);
  assert.equal(reset.status, 200, JSON.stringify(reset.data));
  assert.equal(reset.data.snapshot.lifecycle.status, 'lobby');
  assert.equal(reset.data.snapshot.turn.gameStarted, false);
  assert.deepEqual(reset.data.snapshot.seats.map(({ seatId, name, claimed, counters }) => ({ seatId, name, claimed, life: counters.life })),
    [{ seatId: 0, name: 'Recovery host', claimed: true, life: 40 }, { seatId: 1, name: 'Recovery guest', claimed: true, life: 40 }]);
  assert.deepEqual(reset.data.snapshot.seats[0].commanderNames, ['Krenko, Mob Boss']);
  assert.deepEqual(reset.data.snapshot.seats[0].commanderColors, [['R']]);
  await f.ledger.flush();
  const recap = f.database.read(`playtests/${previousGameId}/recap.json`);
  assert.equal(recap.gameId, previousGameId); assert.equal(recap.incomplete, true);
  assert.equal(recap.playerCount, 2);
  assert.deepEqual(recap.players[0], { seatId: 0, name: 'Recovery host', commanders: ['Krenko, Mob Boss'] });
  assert.deepEqual(recapPayload.notes, expectedNotes, 'The completion write receives normalized notes without losing existing records.');
  const archive = await f.call(code, 'saved-playtests', owner, undefined, 'GET', endpoint);
  assert.equal(archive.status, 200);
  assert.deepEqual(archive.data.playtests.find(row => row.gameId === previousGameId).notes, expectedNotes);
  assert.equal(f.database.read(`recovery/${code}.json`).room.version, reset.data.snapshot.version);
});

for (const ready of [false, true]) test(`recovered intermission can be left with ${ready ? 'an existing ready player' : 'Firebase-omitted empty readiness'}`, { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const host = f.service.createConnection().connectionId, guest = f.service.createConnection().connectionId;
  const created = f.service.createRoom(host, { playerCount: 2, startingLife: 40 });
  const code = created.snapshot.code;
  const claimed = f.service.claimSeat(code, guest, { seatId: 1, name: 'Returning guest' });
  const room = f.service.room(code);
  f.service.startGame(code, host, { baseVersion: room.version });
  f.service.declareWinner(code, host, { baseVersion: room.version, winnerSeatId: 0, winCondition: 'other_declared' });
  f.service.beginIntermission(code, host, { baseVersion: room.version });
  if (ready) f.service.setNextGameReady(code, host, { baseVersion: room.version });
  await f.ledger.flush();
  const saved = f.database.read(`recovery/${code}.json`);
  assert.equal(Object.hasOwn(saved.room.lifecycle, 'readySeatIds'), ready, 'Exercise the persisted Firebase shape.');
  const completedGames = structuredClone(saved.room.completedGames);

  const restarted = createRealtimeServer({ appEnv: 'staging', ledger: f.ledger }); f.servers.push(restarted.server);
  await new Promise(resolve => restarted.server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${restarted.server.address().port}`;
  const owner = restarted.service.createConnection().connectionId;
  const reclaimed = await f.call(code, 'reclaim', owner, { seatId: 1, reclaimToken: claimed.reclaimToken }, 'POST', endpoint);
  assert.equal(reclaimed.status, 200, JSON.stringify(reclaimed.data));
  const left = await f.call(code, 'leave-intermission', owner, { baseVersion: reclaimed.data.snapshot.version }, 'POST', endpoint);
  assert.equal(left.status, 200, JSON.stringify(left.data));
  assert.equal(left.data.left, true);
  assert.equal(left.data.snapshot.seats[1].claimed, false);
  assert.equal(left.data.snapshot.hostSeatId, 0);
  assert.deepEqual(left.data.snapshot.lifecycle.seatIds, [0]);
  assert.deepEqual(left.data.snapshot.lifecycle.readySeatIds, ready ? [0] : []);
  assert.deepEqual(f.database.read(`recovery/${code}.json`).room.completedGames, completedGames, 'Leaving preserves the completed game.');
  assert.equal(restarted.service.getConnection(owner).seatKey, null);
  assert.equal((await f.call(code, 'adjust', owner, { counter: 'life', delta: -1 }, 'POST', endpoint)).status, 403);
  assert.equal((await f.call(code, 'reclaim', owner, { seatId: 0, reclaimToken: claimed.reclaimToken }, 'POST', endpoint)).status, 403);
});

test('automatic seat reclaim waits for its durable recovery acknowledgement', { timeout: 10000 }, async t => {
  const blocked = gate(), entered = gate(); let heldPath;
  const f = await fixture(t, async (url, options) => {
    if (recoveryWrite(url, options, heldPath)) { entered.release(); await blocked.promise; }
  });
  f.releases.push(blocked.release);
  const host = f.service.createConnection().connectionId;
  const created = f.service.createRoom(host, { playerCount: 2, startingLife: 40 });
  await f.ledger.flush();
  const code = created.snapshot.code;
  heldPath = '/recovery/' + code + '.json';
  let replied = false;
  const pending = f.call(code, 'reclaim', f.service.createConnection().connectionId, { seatId: 0, reclaimToken: created.reclaimToken })
    .then(result => { replied = true; return result; });
  await entered.promise; await pause(40);
  assert.equal(replied, false, 'a reclaimed seat is not acknowledged before its saved state');
  assert.equal(f.database.read('recovery/' + code + '.json').room.version, created.snapshot.version);
  blocked.release();
  const result = await pending;
  assert.equal(result.status, 200);
  assert.equal(result.data.seatId, 0);
  assert.equal(f.database.read('recovery/' + code + '.json').room.version, result.data.snapshot.version);
});

for (const method of ['POST','PATCH']) {
  test(method + ' counter confirmation waits for its frozen recovery save; another Table stays responsive', {timeout:10000}, async t => {
    const blocked=gate(), entered=gate(); let heldPath;
    const f=await fixture(t,async(url,options)=>{
      if (recoveryWrite(url, options, heldPath)) {entered.release();await blocked.promise;}
    });
    f.releases.push(blocked.release); const a=await f.room(), b=await f.room();
    heldPath='/recovery/'+a.code+'.json'; let replied=false;
    const input=method==='POST' ? {counter:'life',delta:1,operationId:'durable_counter_change_0001'}
      : {baseVersion:f.service.room(a.code).version,counters:{life:41}};
    const pending=f.call(a.code,method==='POST'?'adjust':'me',a.host,input,method).then(result=>{replied=true;return result;});
    await entered.promise; await pause(40);
    assert.equal(replied,false,'No success response before the recovery write succeeds.');
    assert.equal(f.database.read('recovery/'+a.code+'.json').room.seats[0].counters.life,40);
    const independent=await Promise.race([
      f.call(b.code,'adjust',b.host,{counter:'life',delta:1,operationId:'independent_counter_0001'}),
      pause(500).then(()=>{throw new Error('An independent Table waited on another Table save.');}),
    ]);
    assert.equal(independent.status,200);
    assert.equal(f.database.read('recovery/'+b.code+'.json').room.seats[0].counters.life,41);
    blocked.release(); assert.equal((await pending).status,200);
    assert.equal(f.database.read('recovery/'+a.code+'.json').room.seats[0].counters.life,41);
  });
}

const lifeChange = { counter: 'life', delta: -2, operationId: 'first_life_change_0001' };
const finalTap = { afterOperationId: lifeChange.operationId, delta: 1, operationId: 'last_life_change_0002' };

test('life taps stay with the game they came from after reset and a fresh start', async t => {
  const f = await fixture(t);
  const { code, host, guest } = await f.room();
  const room = f.service.room(code);
  const previous = f.service.snapshot(room).lifeEpoch;
  assert.match(previous, /^[A-Za-z0-9_-]{16}$/);
  assert.notEqual(previous, room.gameId);
  const change = { ...lifeChange, lifeEpoch: previous };
  assert.equal((await f.call(code, 'adjust', host, change)).status, 200);
  assert.equal(f.service.snapshot(room).lifeEpoch, previous, 'ordinary play preserves the game');
  const late = { ...change, operationId: 'delayed_tap_from_old_game' };
  f.service.resetRoom(code, host, { baseVersion: room.version });
  assert.equal((await f.call(code, 'adjust', guest, late)).status, 409);
  f.service.startGame(code, host, { baseVersion: room.version });
  const current = f.service.snapshot(room).lifeEpoch, version = room.version;
  assert.notEqual(current, previous);
  for (const [owner, body] of [[guest, late], [host, change]]) {
    const rejected = await f.call(code, 'adjust', owner, body);
    assert.equal(rejected.status, 409);
    assert.equal(rejected.data.error.code, 'LIFE_GAME_CHANGED');
    assert.equal(rejected.data.snapshot.lifeEpoch, current);
    assert.equal(room.version, version);
  }
  assert.deepEqual(room.seats.slice(0, 2).map(seat => seat.counters.life), [40, 40]);
  assert.equal((await f.call(code, 'adjust', guest, { ...late, lifeEpoch: current })).status, 200);
  assert.equal(room.seats[1].counters.life, 38);
});

test('a final life tap waits for the original save and can follow it only once on its own seat', { timeout: 10000 }, async t => {
  const blocked = gate(), entered = gate();
  let path;
  const f = await fixture(t, async (url, options) => {
    if (recoveryWrite(url, options, path)) { entered.release(); await blocked.promise; }
  });
  f.releases.push(blocked.release);
  const { code, host, guest } = await f.room();
  const after = (connection = host, input = finalTap) => f.call(code, 'adjust-after', connection, input);
  assert.equal((await after()).status, 409);
  path = '/recovery/' + code + '.json';
  const initial = f.call(code, 'adjust', host, lifeChange);
  await entered.promise;
  assert.equal((await after(guest)).status, 409);
  assert.equal((await after(host, { ...finalTap, afterOperationId: 'unrelated_life_change' })).status, 409);
  const second = [after(), after()];
  assert.equal((await Promise.race(second)).status, 409, 'only one tap may wait on this save');
  assert.equal(f.service.room(code).seats[0].counters.life, 38);
  blocked.release();
  assert.equal((await initial).status, 200);
  assert.deepEqual((await Promise.all(second)).map(result => result.status).sort(), [200, 409]);
  assert.equal((await after()).status, 409);
  assert.equal((await f.call(code, 'adjust', host, lifeChange)).data.deduplicated, true);
  assert.equal((await after(host, { ...finalTap, operationId: 'extra_life_change_0003' })).status, 409);
  const saved = f.database.read('recovery/' + code + '.json').room;
  assert.equal(saved.seats[0].counters.life, 39);
  assert.equal(saved.seats[1].counters.life, 40);
});

for (const cause of ['failed recovery', 'newer change', 'reset', 'reclaim', 'reclaim and return', 'absolute correction', 'expiry']) {
  test('a final life tap fails closed across ' + cause, { timeout: 10000 }, async t => {
    let path;
    const f = await fixture(t, async (url, options) => recoveryWrite(url, options, path)
      ? Response.json({ error: 'test outage' }, { status: 503 }) : null);
    const { code, host, reclaimToken } = await f.room();
    if (cause === 'failed recovery') path = '/recovery/' + code + '.json';
    const first = await f.call(code, 'adjust', host, lifeChange);
    assert.equal(first.status, path ? 503 : 200);
    const room = f.service.room(code);
    if (cause === 'expiry') {
      const later = f.service.now() + 10_000;
      t.mock.method(f.service, 'now', () => later);
    }
    if (cause === 'reset') f.service.resetRoom(code, host, { baseVersion: room.version });
    if (cause === 'newer change') {
      assert.equal((await f.call(code, 'adjust', host, { ...lifeChange, operationId: 'newer_life_change_0003' })).status, 200);
    }
    if (cause === 'absolute correction') {
      assert.equal((await f.call(code, 'me', host, { baseVersion: room.version, counters: { life: 55 } }, 'PATCH')).status, 200);
    }
    if (cause.startsWith('reclaim')) {
      const newOwner = f.service.createConnection().connectionId;
      assert.equal((await f.call(code, 'reclaim', newOwner, { seatId: 0, reclaimToken })).status, 200);
      assert.equal((await f.call(code, 'adjust-after', newOwner, finalTap)).status, 409);
      if (cause === 'reclaim and return') {
        assert.equal((await f.call(code, 'reclaim', host, { seatId: 0, reclaimToken })).status, 200);
      }
    }
    const version = room.version;
    const result = await f.call(code, 'adjust-after', host, finalTap);
    assert.equal(result.status, cause === 'reclaim' ? 403 : 409);
    assert.equal(room.version, version);
    assert.equal(room.seats[0].recentOperationIds.has(finalTap.operationId), false);
  });
}

test('concurrent duplicate retries share the recovery acknowledgement and apply once', {timeout:10000}, async t=>{
  const blocked=gate(), entered=gate(); let heldPath;
  const f=await fixture(t,async(url,options)=>{
    if(recoveryWrite(url,options,heldPath)){entered.release();await blocked.promise;}
  });
  f.releases.push(blocked.release); const a=await f.room();heldPath='/recovery/'+a.code+'.json';
  const body={counter:'life',delta:1,operationId:'duplicate_recovery_change_0001'};
  let replies=0; const send=()=>f.call(a.code,'adjust',a.host,body).then(result=>{replies++;return result;});
  const first=send();await entered.promise;const duplicate=send();await pause(40);
  assert.equal(replies,0,'A duplicate must not bypass the original pending save.');
  blocked.release();const results=await Promise.all([first,duplicate]);
  assert.ok(results.every(result=>result.status===200));assert.equal(results[1].data.deduplicated,true);
  assert.equal(f.database.read('recovery/'+a.code+'.json').room.seats[0].counters.life,41);
  const events=Object.values(f.database.read('playtests/'+f.service.room(a.code).gameId+'/events.json'));
  assert.equal(events.filter(event=>event?.type==='counter_adjusted').length,1);
});

test('failed saves return a retryable error; a room refresh retries the same frozen state without another delta', {timeout:10000}, async t=>{
  let fail=false,target;
  const f=await fixture(t,async(url,options)=>fail&&recoveryWrite(url,options,target)
    ? Response.json({error:'disposable storage outage'},{status:503}):null);
  const a=await f.room();target='/recovery/'+a.code+'.json';fail=true;
  const body={counter:'life',delta:1,operationId:'failed_recovery_change_0001'};
  const rejected=await f.call(a.code,'adjust',a.host,body);
  assert.equal(rejected.status,503);assert.equal(rejected.data.error.code,'RECOVERY_SAVE_FAILED');
  assert.equal(f.database.read('recovery/'+a.code+'.json').room.seats[0].counters.life,40);
  const unavailable=await f.call(a.code,'',a.host,undefined,'GET');
  assert.equal(unavailable.status,503,'A refresh must not silently confirm unpersisted state.');
  fail=false;
  const refreshed=await f.call(a.code,'',a.host,undefined,'GET');
  assert.equal(refreshed.status,200);assert.equal(refreshed.data.snapshot.seats[0].counters.life,41);
  assert.equal(f.database.read('recovery/'+a.code+'.json').room.seats[0].counters.life,41);
  const duplicate=await f.call(a.code,'adjust',a.host,body);
  assert.equal(duplicate.status,200);assert.equal(duplicate.data.deduplicated,true);
  assert.equal(duplicate.data.snapshot.seats[0].counters.life,41);
});

test('expired elimination completion reads wait for the final recovery record, including frozen result evidence', {timeout:10000}, async t=>{
  const blocked=gate(),entered=gate();let target;
  const f=await fixture(t,async(url,options)=>{
    if(recoveryWrite(url,options,target)?.room.completedGames?.length){
      entered.release();await blocked.promise;
    }
  });
  f.releases.push(blocked.release);const a=await f.room();target='/recovery/'+a.code+'.json';let replied=false;
  const adjustment = await f.call(a.code,'adjust',a.guest,{counter:'life',delta:-40,operationId:'lethal_recovery_change_0001'});
  assert.equal(adjustment.status, 200); assert.equal(adjustment.data.snapshot.gameResult, null);
  expireEliminationWindow(f.service, a.code);
  const pending = f.call(a.code,'',a.host,undefined,'GET').then(result=>{replied=true;return result;});
  await entered.promise;await pause(40);
  assert.equal(replied,false,'Completion must wait for the final snapshot, not the earlier result event.');
  blocked.release();const result=await pending;assert.equal(result.status,200);
  const saved=f.database.read('recovery/'+a.code+'.json').room;
  assert.equal(saved.completedGames[0].gameId,result.data.snapshot.completedGameId);
  assert.equal(saved.seats[1].counters.life,0);
});

test('a newer successful recovery must not be overwritten by retrying an earlier failed save', {timeout:10000},async t=>{
  let fail=false,target;
  const f=await fixture(t,async(url,options)=>fail&&recoveryWrite(url,options,target)
    ? Response.json({error:'disposable failure'},{status:503}):null);
  const a=await f.room();target='/recovery/'+a.code+'.json';fail=true;
  const first={counter:'life',delta:1,operationId:'older_failed_recovery_0001'};
  assert.equal((await f.call(a.code,'adjust',a.host,first)).status,503);
  fail=false;
  assert.equal((await f.call(a.code,'adjust',a.host,{counter:'life',delta:1,operationId:'newer_saved_recovery_0002'})).status,200);
  assert.equal((await f.call(a.code,'adjust',a.host,first)).data.deduplicated,true);
  await f.ledger.flush();
  assert.equal(f.database.read('recovery/'+a.code+'.json').room.seats[0].counters.life,42);
});

test('successful confirmation adds no storage reads or extra ordinary recovery writes', {timeout:10000}, async t=>{
  const f=await fixture(t),a=await f.room(),before=f.database.calls.length;
  const result=await f.call(a.code,'adjust',a.host,{counter:'life',delta:1,operationId:'existing_write_receipt_0001'});
  assert.equal(result.status,200);await f.ledger.flush();
  const calls=f.database.calls.slice(before);
  assert.equal(calls.filter(call=>call.method==='GET').length,0);
  assert.deepEqual(calls.map(call=>call.method),['PATCH'],'The event and recovery persist together without any extra I/O.');
});

test('a failed recovery retry uses admission-time bytes even if its original object changes', {timeout:10000},async t=>{
  let fail=true;
  const f=await fixture(t,async(url,options)=>fail&&recoveryWrite(url,options,'/recovery/FIX123.json')
    ? Response.json({error:'disposable failure'},{status:503}):null);
  const record={roomCode:'FIX123',room:{version:2,seats:[{counters:{life:41}}]}};
  await assert.rejects(f.ledger.recovery(record),/503/);
  record.room.version=999;record.room.seats[0].counters.life=999;fail=false;
  await f.ledger.waitForRecovery('FIX123');
  const saved=f.database.read('recovery/FIX123.json');
  assert.equal(saved.room.version,2);assert.equal(saved.room.seats[0].counters.life,41);
});

test('a stalled recovery has a bounded HTTP wait and can finish after a timeout', {timeout:10000},async t=>{
  const blocked=gate(),entered=gate();let target;
  const f=await fixture(t,async(url,options)=>{
    if(recoveryWrite(url,options,target)){entered.release();await blocked.promise;}
  });
  f.releases.push(blocked.release);const a=await f.room();target='/recovery/'+a.code+'.json';
  const pending=f.call(a.code,'adjust',a.host,{counter:'life',delta:1,operationId:'slow_recovery_change_0001'});
  await entered.promise;const failed=await pending;
  assert.equal(failed.status,503);assert.equal(failed.data.error.code,'RECOVERY_SAVE_FAILED');
  assert.equal(f.database.read('recovery/'+a.code+'.json').room.seats[0].counters.life,40);
  blocked.release();await f.ledger.flush();
  const refreshed=await f.call(a.code,'',a.host,undefined,'GET');
  assert.equal(refreshed.status,200);assert.equal(refreshed.data.snapshot.seats[0].counters.life,41);
});

test('SSE life feedback remains immediate while the HTTP save confirmation is pending', {timeout:10000},async t=>{
  const blocked=gate(),entered=gate();let target;
  const f=await fixture(t,async(url,options)=>{
    if(recoveryWrite(url,options,target)){entered.release();await blocked.promise;}
  });
  f.releases.push(blocked.release);const a=await f.room();
  const controller=new AbortController();
  const response=await fetch(f.origin+'/api/rooms/'+a.code+'/events?connectionId='+a.host,{signal:controller.signal});
  assert.equal(response.status,200);const reader=response.body.getReader(),decoder=new TextDecoder();let buffered='';
  t.after(async()=>{controller.abort();try{await reader.cancel();}catch{}});
  async function life(value){
    for(;;){
      let boundary;
      while((boundary=buffered.indexOf('\n\n'))>=0){
        const block=buffered.slice(0,boundary);buffered=buffered.slice(boundary+2);
        if(block.startsWith('event: snapshot\n')&&JSON.parse(block.split('\n').find(line=>line.startsWith('data:')).slice(5)).seats[0].counters.life===value)return;
      }
      const chunk=await reader.read();assert.equal(chunk.done,false);buffered+=decoder.decode(chunk.value,{stream:true});
    }
  }
  await life(40);target='/recovery/'+a.code+'.json';let replied=false;
  const pending=f.call(a.code,'adjust',a.host,{counter:'life',delta:1,operationId:'immediate_live_feedback_0001'}).then(result=>{replied=true;return result;});
  await entered.promise;
  await Promise.race([life(41),pause(500).then(()=>{throw new Error('Live feedback waited for storage.');})]);
  assert.equal(replied,false);blocked.release();assert.equal((await pending).status,200);
});

test('competition completion HTTP snapshots also wait for their recovery save', {timeout:10000},async t=>{
  const blocked=gate(),entered=gate();let target;
  const f=await fixture(t,async(url,options)=>{
    if(recoveryWrite(url,options,target)){entered.release();await blocked.promise;}
  },{competitionStore:new MemoryAccountHistoryStore()});
  f.releases.push(blocked.release);const a=await f.room();target='/recovery/'+a.code+'.json';
  // Isolate the shared response boundary; domain permissions/clock rules have their
  // existing full integration coverage. This stand-in produces a real completion.
  f.competitionTables.timedDraw=(_auth,{code,connectionId,baseVersion})=>f.service.declareWinner(code,connectionId,{baseVersion,winnerSeatId:0});
  let replied=false;
  const pending=fetch(f.origin+'/api/competitions/tables/timed-draw',{method:'POST',signal:AbortSignal.timeout(10000),
    headers:{'content-type':'application/json','x-connection-id':a.host},
    body:JSON.stringify({code:a.code,baseVersion:f.service.room(a.code).version})})
    .then(async response=>{replied=true;return {status:response.status,data:await response.json()};});
  await entered.promise;await pause(40);assert.equal(replied,false,'Competition completion must share the recovery acknowledgement.');
  blocked.release();const result=await pending;assert.equal(result.status,200);
  assert.equal(f.database.read('recovery/'+a.code+'.json').room.completedGames[0].gameId,result.data.snapshot.completedGameId);
});

async function startWorker(databaseUrl) {
  const child=spawn(process.execPath,[fileURLToPath(new URL('../../qa/competition-local-server.mjs',import.meta.url))],{
    cwd:fileURLToPath(new URL('../../',import.meta.url)),windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,TMP:process.env.TMP,
      COMPETITION_QA_PORT:'0',COMPETITION_QA_DATABASE_URL:databaseUrl},
  });
  let output='',errors='';
  child.stderr.on('data',chunk=>{errors+=chunk;});
  const origin=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('Local recovery worker startup timed out: '+errors));},10000);
    child.stdout.on('data',chunk=>{output+=chunk;const match=/COMPETITION_QA_READY (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if(match){clearTimeout(timer);resolve(match[1]);}});
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('exit',code=>{clearTimeout(timer);reject(new Error('Local worker exited '+code+': '+errors));});
  });
  return {origin,child,async kill(){if(child.exitCode===null&&child.signalCode===null){const stopped=once(child,'exit');child.kill('SIGKILL');await stopped;}}};
}

test('twenty acknowledged changes survive actual SIGKILL, fresh-process recovery and a lost-response retry', {timeout:30000},async t=>{
  const database=await startCompetitionRestFixture({delayMs:50}),workers=[];
  t.after(async()=>{for(const worker of workers)await worker.kill();await database.close();});
  let app=await startWorker(database.url);workers.push(app);
  const request=async(path,connection,body)=>{
    const response=await fetch(app.origin+path,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(10000),
      headers:{...(connection?{'x-connection-id':connection}:{}),...(body===undefined?{}:{'content-type':'application/json'})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  };
  const host=(await request('/api/connections',null,{})).data.connectionId;
  const guest=(await request('/api/connections',null,{})).data.connectionId;
  const created=(await request('/api/rooms',host,{playerCount:2,startingLife:40})).data,code=created.snapshot.code;
  await request('/api/rooms/'+code+'/claim',guest,{seatId:1});
  const room=(await request('/api/rooms/'+code)).data.snapshot;
  const started=(await request('/api/rooms/'+code+'/start-game',host,{baseVersion:room.version})).data.snapshot;
  for(let tick=0;tick<100&&database.read('recovery/'+code+'.json')?.room?.version!==started.version;tick++)await pause(20);
  assert.equal(database.read('recovery/'+code+'.json').room.version,started.version);
  const changes=Array.from({length:20},(_,index)=>({counter:'life',delta:1,operationId:'hard_crash_delta_'+String(index).padStart(4,'0')}));
  const accepted=await Promise.all(changes.map(body=>request('/api/rooms/'+code+'/adjust',host,body)));
  assert.ok(accepted.every(result=>result.status===200));
  await app.kill();await pause(150);app=await startWorker(database.url);workers.push(app);
  const restored=(await request('/api/rooms/'+code)).data.snapshot;
  assert.equal(restored.seats[0].counters.life,60,'Every successful HTTP change must survive without flushing the writer.');
  assert.equal((await request('/api/rooms/'+code+'/adjust',host,changes[19])).status,401,'Old connection authority must not survive restart.');
  const replacement=(await request('/api/connections',null,{})).data.connectionId;
  assert.equal((await request('/api/rooms/'+code+'/claim',replacement,{seatId:0,reclaimToken:created.reclaimToken})).status,200);
  const retry=await request('/api/rooms/'+code+'/adjust',replacement,changes[19]);
  assert.equal(retry.status,200);assert.equal(retry.data.deduplicated,true);assert.equal(retry.data.snapshot.seats[0].counters.life,60);
});
