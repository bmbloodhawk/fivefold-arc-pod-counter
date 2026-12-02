import assert from "node:assert/strict";
import test from "node:test";
import { createRealtimeServer, RoomService } from "../src/app.js";
import { MemoryPlaytestLedger } from "../src/playtest-ledger.js";
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { CompetitionTables } from '../src/competition-tables.js';

function table(playerCount = 2, { start = true, capacity = playerCount, completionEvidenceEnabled = false } = {}) {
  const ledger = new MemoryPlaytestLedger();
  const service = new RoomService({ ledger, now: () => 100_000, completionEvidenceEnabled });
  const players = Array.from({ length: playerCount }, () => service.createConnection({ supportedTableProtocols: [1, 2, 3] }));
  const created = service.createRoom(players[0].connectionId, { playerCount: capacity, startingLife: 40 });
  const code = created.snapshot.code;
  let snapshot = created.snapshot;
  for (let seatId = 1; seatId < playerCount; seatId += 1) snapshot = service.claimSeat(code, players[seatId].connectionId, { seatId }).snapshot;
  if (start) snapshot = service.startGame(code, players[0].connectionId, { baseVersion: snapshot.version }).snapshot;
  return { service, ledger, players, code, snapshot };
}

test("the host records the final two players' agreed tie without a winner", async () => {
  const { service, ledger, players, code, snapshot } = table();
  const result = service.declareTie(code, players[0].connectionId, { baseVersion: snapshot.version }).snapshot;
  assert.deepEqual(result.gameResult, { winnerSeatId: null, reason: "agreed_tie", tiedSeatIds: [0, 1], winnerSeatIds: [], decidedAt: 100_000, placementGroups: [[0, 1]] });
  assert.equal(result.lifecycle.status, "complete");
  assert.equal(result.version, snapshot.version + 1);
  assert.equal(ledger.records.filter(item => item.kind === "event" && item.record.type === "tie_declared").length, 1);
  const recap = (await ledger.listArchive())[0];
  assert.equal(recap.winner, null);
  assert.deepEqual(recap.tie, { seatIds: [0, 1], winnerSeatIds: [], reason: "agreed_tie", decidedAt: 100_000 });
  assert.equal(recap.incomplete, false);
  const diagnostics = await ledger.readDiagnostics(recap.gameId);
  assert.equal(diagnostics.outcome, "Tie recorded");
  assert.ok(!diagnostics.flags.includes("Completed without winner"));
  for (const player of players) {
    const game = service.completedSeat(code, player.connectionId, service.room(code).gameId).game;
    assert.equal(game.tableSize, 2);
    assert.equal(game.won, false);
    assert.equal(game.tied, true);
  }
});

test("a tie records only the survivors after life, poison, commander damage, and alternate eliminations", () => {
  const { service, ledger, players, code } = table(6);
  service.adjustOwnSeat(code, players[1].connectionId, { counter: "life", delta: -40 });
  service.adjustOwnSeat(code, players[2].connectionId, { counter: "poison", delta: 10 });
  service.adjustOwnSeat(code, players[3].connectionId, { counter: "commanderDamage", commanderSourceId: "seat-0-commander-a", delta: 21 });
  service.eliminatePlayer(code, players[0].connectionId, { baseVersion: service.room(code).version, targetSeatId: 4, reason: "milled_out" });
  const tied = service.declareTie(code, players[0].connectionId, { baseVersion: service.room(code).version }).snapshot;
  assert.deepEqual(tied.gameResult.tiedSeatIds, [0, 5]);
  assert.deepEqual(tied.gameResult.winnerSeatIds, [0, 5]);
  for (const seatId of [0, 5]) {
    const decision = ledger.records.find(item => item.kind === 'complete').record.accolades.find(item => item.seatId === seatId);
    assert.ok(decision.eligibleCategories.includes("Arc Victor"));
    assert.ok(!decision.eligibleCategories.includes("Last One Standing"));
    const personal = service.personalMatchMoment(code, players[seatId].connectionId);
    assert.equal(personal.achievementFacts.wonByDeclaredAlternateWin, 0);
    assert.equal(personal.achievementFacts.wonByFinalMillOut, 0);
    const game = service.completedSeat(code, players[seatId].connectionId, service.room(code).gameId).game;
    assert.equal(game.tableSize, 6);
    assert.equal(game.won, true);
    assert.equal(game.tied, true);
  }
  const eliminated = service.completedSeat(code, players[1].connectionId, service.room(code).gameId).game;
  assert.equal(eliminated.won, false);
  assert.equal(eliminated.tied, undefined);
  assert.throws(() => service.adjustOwnSeat(code, players[5].connectionId, { counter: "life", delta: -40 }), { code: "GAME_NOT_PLAYING" });
  assert.deepEqual(service.snapshot(service.room(code)).gameResult, tied.gameResult);
});

test("a reserved larger table that starts with two players records a plain tie", () => {
  const { service, ledger, players, code, snapshot } = table(2, { capacity: 6 });
  const tied = service.declareTie(code, players[0].connectionId, { baseVersion: snapshot.version }).snapshot;
  assert.equal(tied.config.playerCount, 6);
  assert.deepEqual(tied.gameResult.winnerSeatIds, []);
  for (const seatId of [0, 1]) assert.ok(!ledger.records.find(item => item.kind === 'complete').record.accolades.find(item => item.seatId === seatId).eligibleCategories.includes("Arc Victor"));
});

test("competition completion evidence preserves an agreed tie and shared top placements", () => {
  const { service, players, code } = table(3, { completionEvidenceEnabled: true });
  service.eliminatePlayer(code, players[0].connectionId, { baseVersion: service.room(code).version, targetSeatId: 2, reason: 'milled_out' });
  service.declareTie(code, players[0].connectionId, { baseVersion: service.room(code).version });
  const completed = service.room(code).completedGames.at(-1);
  assert.equal(completed.source.originalOutcome.kind, 'agreed_tie');
  assert.equal(completed.source.originalOutcome.reason, 'agreed_tie');
  assert.equal(completed.source.originalOutcome.winnerSeatId, null);
  assert.deepEqual(completed.source.inferredOrder, [['0', '1'], ['2']]);
  assert.equal(completed.seats[0].game.won, true);
  assert.equal(completed.seats[1].game.won, true);
  assert.equal(completed.seats[2].game.won, false);
});

test("competition confirmation cannot split the final two players' agreed top placement", async () => {
  const { service, ledger, players, code } = table(3, { start: false });
  const domain = new Competitions({ store: new MemoryAccountHistoryStore() });
  const tables = new CompetitionTables({ domain, service, ledger });
  const pod = await domain.createPod('a', { name: 'Tie test', displayName: 'A' });
  const invite = await domain.invite('a', 'pod', pod.id);
  await domain.joinPod('b', invite.token, { displayName: 'B' });
  await domain.joinPod('c', invite.token, { displayName: 'C' });
  await tables.bind('a', { kind: 'pod', id: pod.id, code, connectionId: players[0].connectionId });
  await tables.claim('b', { code, connectionId: players[1].connectionId });
  await tables.claim('c', { code, connectionId: players[2].connectionId });
  await tables.start(code, players[0].connectionId, { baseVersion: service.room(code).version });
  service.eliminatePlayer(code, players[0].connectionId, { baseVersion: service.room(code).version, targetSeatId: 2, reason: 'milled_out' });
  service.declareTie(code, players[0].connectionId, { baseVersion: service.room(code).version });
  await tables.reconcile('pod', pod.id);
  const gameId = service.room(code).gameId;
  const game = (await domain.readScope('pod', pod.id)).games[gameId];
  assert.equal(game.original.kind, 'agreed_tie');
  await assert.rejects(() => tables.confirm('a', 'pod', pod.id, gameId, {
    order: game.starterIds.map(id => [id]), baseRevision: 0, requestId: 'split_agreed_tie',
  }), /must share the top places in an agreed tie/);
  const confirmed = await tables.confirm('a', 'pod', pod.id, gameId, {
    order: game.original.inferredOrder, baseRevision: 0, requestId: 'confirm_agreed_tie',
  });
  assert.equal(confirmed.revisions.length, 1);
  assert.equal(confirmed.revisions[0].order[0].length, 2);
});

test("a tie requires the host, a started game, a current version, and exactly two remaining players", () => {
  const { service, players, code, snapshot } = table(3);
  assert.throws(() => service.declareTie(code, players[1].connectionId, { baseVersion: snapshot.version }), { code: "HOST_ONLY" });
  assert.throws(() => service.declareTie(code, players[0].connectionId, { baseVersion: snapshot.version - 1 }), { code: "VERSION_CONFLICT" });
  assert.throws(() => service.declareTie(code, players[0].connectionId, { baseVersion: snapshot.version }), { code: "TIE_REQUIRES_TWO_PLAYERS" });
  assert.equal(service.room(code).gameResult, null);
  const lobby = table(2, { start: false });
  assert.throws(() => lobby.service.declareTie(lobby.code, lobby.players[0].connectionId, { baseVersion: lobby.snapshot.version }), { code: "GAME_NOT_STARTED" });
  const ended = service.declareWinner(code, players[0].connectionId, { baseVersion: snapshot.version, winnerSeatId: 0 }).snapshot;
  assert.throws(() => service.declareTie(code, players[0].connectionId, { baseVersion: ended.version }), { code: "GAME_ALREADY_COMPLETE" });
});

test("ties are final, survive recovery, and permit the next game without a previous winner", () => {
  const { service, players, code, snapshot } = table();
  const tied = service.declareTie(code, players[0].connectionId, { baseVersion: snapshot.version }).snapshot;
  assert.throws(() => service.declareTie(code, players[0].connectionId, { baseVersion: tied.version }), { code: "GAME_ALREADY_COMPLETE" });
  assert.throws(() => service.declareWinner(code, players[0].connectionId, { baseVersion: tied.version, winnerSeatId: 0 }), { code: "GAME_COMPLETE" });
  const record = structuredClone(service.recoveryRecord(service.room(code)));
  const recovered = new RoomService().hydrateRecoveryRecord(code, record);
  assert.deepEqual(recovered.gameResult, tied.gameResult);
  assert.equal(recovered.lifecycle.status, "complete");
  let next = service.beginIntermission(code, players[0].connectionId, { baseVersion: tied.version }).snapshot;
  assert.equal(next.lastGameWinnerSeatId, null);
  assert.deepEqual(next.gameResult, tied.gameResult);
  next = service.setNextGameReady(code, players[0].connectionId, { baseVersion: next.version }).snapshot;
  next = service.setNextGameReady(code, players[1].connectionId, { baseVersion: next.version }).snapshot;
  next = service.startGame(code, players[0].connectionId, { baseVersion: next.version }).snapshot;
  assert.equal(next.lifecycle.status, "playing");
  assert.equal(next.gameResult, null);
});

test("HTTP exposes tie completion and returns the current snapshot on a stale declaration", async () => {
  const { server, service } = createRealtimeServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const host = service.createConnection({ supportedTableProtocols: [1, 2, 3] });
    const other = service.createConnection({ supportedTableProtocols: [1, 2, 3] });
    const created = service.createRoom(host.connectionId, { playerCount: 2, startingLife: 40 });
    const code = created.snapshot.code;
    let snapshot = service.claimSeat(code, other.connectionId, { seatId: 1 }).snapshot;
    snapshot = service.startGame(code, host.connectionId, { baseVersion: snapshot.version }).snapshot;
    const declare = baseVersion => fetch(`http://127.0.0.1:${server.address().port}/api/rooms/${code}/declare-tie`, { method: "POST", headers: { "x-connection-id": host.connectionId, "content-type": "application/json" }, body: JSON.stringify({ baseVersion }) });
    const stale = await declare(snapshot.version - 1);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).snapshot.version, snapshot.version);
    const response = await declare(snapshot.version);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).snapshot.gameResult.reason, "agreed_tie");
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
