import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomService } from '../src/app.js';
import { MemoryPlaytestLedger } from '../src/playtest-ledger.js';

function fixture() {
  const ledger = new MemoryPlaytestLedger();
  const original = new RoomService({ ledger, now: () => 1000 });
  const host = original.createConnection().connectionId;
  const made = original.createRoom(host, { playerCount: 2, startingLife: 40 });
  const code = made.snapshot.code;
  original.claimSeat(code, original.createConnection().connectionId, { seatId: 1, name: 'Guest' });
  original.startGame(code, host, { baseVersion: original.room(code).version });
  original.adjustOwnSeat(code, host, { counter: 'life', delta: -3 });
  const record = structuredClone(original.recoveryRecord(original.room(code)));
  const service = new RoomService({ ledger, now: () => 2000, autoRecoverRooms: true, completionEvidenceEnabled: true });
  return { ledger, service, made, code, record };
}

async function heldRestore(t) {
  const f = fixture(), entered = Promise.withResolvers(), released = Promise.withResolvers();
  const readRecovery = f.ledger.readRecovery.bind(f.ledger);
  let first = true;
  f.ledger.readRecovery = async code => {
    // Capture the stale response before concurrent actions append newer saves.
    const record = structuredClone(await readRecovery(code));
    if (first) { first = false; entered.resolve(); await released.promise; }
    return record;
  };
  const restoring = f.service.restoreRoom(f.code, f.made.hostRecoveryKey);
  t.after(() => released.resolve());
  await entered.promise;
  return { ...f, restoring, release: () => released.resolve() };
}

function unchangedTable(f) {
  const current = f.service.rooms.get(f.code);
  const snapshot = structuredClone(f.service.snapshot(current));
  const saved = JSON.stringify(f.service.recoveryRecord(current, 0));
  const records = structuredClone(f.ledger.records);
  const ownership = [...f.service.connections].map(([id, connection]) => [id, connection.seatKey]);
  return result => {
    assert.equal(f.service.rooms.get(f.code), current, 'preserve the current room object');
    assert.deepEqual(f.service.snapshot(current), snapshot, 'preserve version, game, counters, and seat state');
    assert.equal(JSON.stringify(f.service.recoveryRecord(current, 0)), saved, 'preserve private recovery state');
    assert.deepEqual(structuredClone(f.ledger.records), records, 'do not emit an event or save another recovery record');
    assert.deepEqual([...f.service.connections].map(([id, connection]) => [id, connection.seatKey]), ownership);
    if (result) assert.deepEqual(result, { snapshot, restored: false });
  };
}

for (const state of ['completion', 'new game']) test(`explicit recovery preserves a raced ${state} with matching authority`, { timeout: 3000 }, async t => {
  const f = await heldRestore(t);
  assert.equal(await f.service.ensureRoom(f.code), true);
  const owner = f.service.createConnection().connectionId;
  f.service.claimSeat(f.code, owner, { seatId: 0, reclaimToken: f.made.reclaimToken });
  const current = f.service.rooms.get(f.code);
  if (state === 'completion') {
    f.service.declareWinner(f.code, owner, { baseVersion: current.version, winnerSeatId: 0, winCondition: 'other_declared' });
    assert.equal(current.lifecycle.status, 'complete');
  } else {
    f.service.resetRoom(f.code, owner, { baseVersion: current.version });
    f.service.startGame(f.code, owner, { baseVersion: current.version });
    assert.notEqual(current.gameId, f.record.room.gameId);
    assert.equal(current.lifecycle.status, 'playing');
  }
  await f.ledger.flush(); // Settle the normal completion archive acknowledgement before capturing state.
  const verify = unchangedTable(f);
  f.release();
  verify(await f.restoring);
});

test('an old recovery key cannot overwrite or authorize a raced replacement at the same code', { timeout: 3000 }, async t => {
  const f = await heldRestore(t);
  f.service.makeJoinCode = () => f.code;
  const owner = f.service.createConnection().connectionId;
  const replacement = f.service.createRoom(owner, { playerCount: 2, startingLife: 30, name: 'Replacement host' });
  assert.equal(replacement.snapshot.code, f.code);
  assert.notEqual(replacement.hostRecoveryKey, f.made.hostRecoveryKey);
  const verify = unchangedTable(f);
  f.release();
  await assert.rejects(f.restoring, { code: 'HOST_RECOVERY_DENIED', status: 403 });
  verify();
});

test('a concurrent successful explicit restore is not restored a second time', { timeout: 3000 }, async t => {
  const f = await heldRestore(t);
  const first = await f.service.restoreRoom(f.code, f.made.hostRecoveryKey);
  assert.equal(first.restored, true);
  const verify = unchangedTable(f);
  f.release();
  verify(await f.restoring);
});

test('ordinary absent-room recovery still hydrates, increments once, and records the restore', async () => {
  const f = fixture(), before = f.ledger.records.length;
  const result = await f.service.restoreRoom(f.code.toLowerCase(), f.made.hostRecoveryKey);
  assert.equal(result.restored, true);
  assert.equal(result.snapshot.version, f.record.room.version + 1);
  assert.equal(result.snapshot.seats[0].counters.life, 37);
  assert.equal(result.snapshot.seats[0].connected, false);
  assert.equal(result.snapshot.gameResult, null);
  const writes = f.ledger.records.slice(before);
  assert.deepEqual(writes.map(item => item.kind), ['event', 'recovery']);
  assert.equal(writes[0].record.type, 'room_restored');
  assert.equal(writes[1].record.room.version, result.snapshot.version);
});

for (const key of [undefined, 'unrelated-key']) test(`the initially present-room fast path remains unchanged with ${key === undefined ? 'no' : 'another'} key`, async () => {
  const f = fixture();
  await f.service.ensureRoom(f.code);
  f.ledger.readRecovery = async () => { assert.fail('An initially present room needs no recovery read'); };
  const verify = unchangedTable(f);
  verify(await f.service.restoreRoom(f.code, key));
});

for (const [key, code] of [[undefined, 'HOST_RECOVERY_REQUIRED'], ['unrelated-key', 'HOST_RECOVERY_DENIED']]) {
  test(`ordinary absent-room recovery still rejects ${code}`, async () => {
    const f = fixture(), records = structuredClone(f.ledger.records);
    await assert.rejects(f.service.restoreRoom(f.code, key), { code, status: 403 });
    assert.equal(f.service.rooms.has(f.code), false);
    assert.deepEqual(f.ledger.records, records);
  });
}
