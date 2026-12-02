import assert from "node:assert/strict";
import test from "node:test";
import { RoomService } from "../src/app.js";
import { CompetitionTables } from '../src/competition-tables.js';

const updatedConnection = service => service.createConnection({ supportedTableProtocols: [1, 2, 3] });

test("new pods use protocol three and require a phone that understands tie results", () => {
  const service = new RoomService();
  const host = updatedConnection(service);
  const made = service.createRoom(host.connectionId, { playerCount: 2, startingLife: 40 });
  assert.equal(made.snapshot.protocolVersion, 3);
  for (const input of [{}, { supportedTableProtocols: [1] }]) {
    const legacy = service.createConnection(input);
    assert.deepEqual(service.getConnection(legacy.connectionId).supportedTableProtocols, [1]);
    assert.throws(() => service.claimSeat(made.snapshot.code, legacy.connectionId, { seatId: 1 }), { code: "TABLE_PROTOCOL_INCOMPATIBLE" });
    const legacyPod = service.createRoom(legacy.connectionId, { playerCount: 2, startingLife: 40 });
    assert.equal(legacyPod.snapshot.protocolVersion, 1);
  }
  const other = updatedConnection(service);
  assert.equal(service.claimSeat(made.snapshot.code, other.connectionId, { seatId: 1 }).snapshot.protocolVersion, 3);
  const previousApp = service.createConnection({ supportedTableProtocols: [1, 2] });
  assert.throws(() => service.claimSeat(made.snapshot.code, previousApp.connectionId, { seatId: 1 }), { code: 'TABLE_PROTOCOL_INCOMPATIBLE' });
});

test("timed tournament support preserves new protocol three and still upgrades legacy tables to two", () => {
  const service = new RoomService();
  const tables = new CompetitionTables({ service });
  const host = updatedConnection(service);
  const made = service.createRoom(host.connectionId, { playerCount: 2, startingLife: 40 });
  const current = service.room(made.snapshot.code);
  assert.equal(tables.enableDrawSupport(current), false);
  assert.equal(current.protocolVersion, 3);
  assert.equal(current.version, made.snapshot.version);
  const previous = service.createConnection({ supportedTableProtocols: [1, 2] });
  const legacyPod = service.createRoom(previous.connectionId, { playerCount: 2, startingLife: 40 });
  const legacy = service.room(legacyPod.snapshot.code);
  assert.equal(tables.enableDrawSupport(legacy), true);
  assert.equal(legacy.protocolVersion, 2);
});

test("a recovery record without a protocol stays on legacy protocol one", () => {
  const service = new RoomService();
  const host = updatedConnection(service);
  const made = service.createRoom(host.connectionId, { playerCount: 2, startingLife: 40 });
  const record = structuredClone(service.recoveryRecord(service.room(made.snapshot.code)));
  delete record.room.protocolVersion;
  const recovered = new RoomService().hydrateRecoveryRecord(made.snapshot.code, record);
  assert.equal(recovered.protocolVersion, 1);
});

test("updated phones keep legacy pods playable but cannot record tie results in them", () => {
  const service = new RoomService();
  const host = updatedConnection(service);
  const made = service.createRoom(host.connectionId, { playerCount: 2, startingLife: 40 });
  const code = made.snapshot.code;
  // Represent an already existing room whose roster includes older phones.
  service.room(code).protocolVersion = 1;
  const other = service.createConnection();
  let snapshot = service.claimSeat(code, other.connectionId, { seatId: 1 }).snapshot;
  snapshot = service.startGame(code, host.connectionId, { baseVersion: snapshot.version }).snapshot;
  assert.throws(() => service.declareTie(code, host.connectionId, { baseVersion: snapshot.version }), {
    code: "TIE_REQUIRES_NEW_POD",
    message: "Start a new pod with the updated app to record a tie.",
  });
  assert.equal(service.room(code).gameResult, null);
  snapshot = service.adjustOwnSeat(code, other.connectionId, { counter: "life", delta: -1 }).snapshot;
  assert.equal(snapshot.seats[1].counters.life, 39);
  snapshot = service.declareWinner(code, host.connectionId, { baseVersion: snapshot.version, winnerSeatId: 0 }).snapshot;
  assert.equal(snapshot.gameResult.winnerSeatId, 0);
});
