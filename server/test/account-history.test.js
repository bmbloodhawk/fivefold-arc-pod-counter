import assert from "node:assert/strict";
import test from "node:test";
import { AccountHistory, MemoryAccountHistoryStore } from "../src/account-history.js";

test("account history uses an opaque account id and does not retain the provider subject", async () => {
  const store = new MemoryAccountHistoryStore(); const history = new AccountHistory({ store, now: () => 10, createId: () => "opaque" });
  const accountId = await history.ensureAccount("provider-subject-private");
  assert.equal(accountId, "acct_opaque");
  assert.equal(JSON.stringify([...store.values.values()]).includes("provider-subject-private"), false);
  assert.equal(await history.ensureAccount("provider-subject-private"), accountId);
});

test("personal games retain only the saver’s explicitly supplied result", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), now: () => 20, createId: (() => { let id = 0; return () => String(++id); })() });
  const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: true, place: 1, outcomeDescription: "Combat damage", commanderName: "Alela" });
  await history.saveGame(accountId, { tableSize: 4, won: false });
  const summary = await history.summary(accountId);
  assert.deepEqual({ gamesPlayed: summary.gamesPlayed, wins: summary.wins, winRate: summary.winRate, recentGames: summary.recentGames }, { gamesPlayed: 2, wins: 1, winRate: .5, recentGames: [
    { gameId: "game_2", savedAt: 20, tableSize: 4, won: true, place: 1, outcomeDescription: "Combat damage", commanderName: "Alela", deckId: null, counterTotals: { poison: 0, energy: 0, radiation: 0, commanderDamage: 0 }, achievementFacts: {} },
    { gameId: "game_3", savedAt: 20, tableSize: 4, won: false, place: null, outcomeDescription: null, commanderName: null, deckId: null, counterTotals: { poison: 0, energy: 0, radiation: 0, commanderDamage: 0 }, achievementFacts: {} },
  ] });
  assert.equal(summary.games.length, 2);
  assert.equal(summary.achievements.some(achievement => achievement.id === "first-chronicle"), true);
  assert.equal(summary.achievements.find(achievement => achievement.id === "first-chronicle").rarity, "common");
});

test("saving the same completed table twice is idempotent", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() });
  const accountId = await history.ensureAccount("subject");
  const first = await history.saveGame(accountId, { tableSize: 2, won: true, sourceGameId: "table:123:0" });
  const second = await history.saveGame(accountId, { tableSize: 2, won: true, sourceGameId: "table:123:0" });
  assert.equal(second.gameId, first.gameId);
  assert.equal((await history.summary(accountId)).gamesPlayed, 1);
});

test("two-player ties count as saved games without awarding wins and remain distinct from losses", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), now: () => 20, createId: (() => { let id = 0; return () => String(++id); })() });
  const accountId = await history.ensureAccount("subject");
  const deck = await history.createDeck(accountId, { commanderName: "Alela" });
  const tie = await history.saveGame(accountId, { tableSize: 2, won: false, tied: true, deckId: deck.deckId, sourceGameId: "table:tie:0", counterTotals: { energy: 3 } });
  const tiedSummary = await history.summary(accountId);
  assert.equal(tie.won, false);
  assert.equal(tie.tied, true);
  assert.equal(tie.place, null);
  assert.equal(tiedSummary.gamesPlayed, 1);
  assert.equal(tiedSummary.ties, 1);
  assert.equal(tiedSummary.wins, 0);
  assert.equal(tiedSummary.counterTotals.energy, 3);
  assert.equal(tiedSummary.achievements.some(achievement => achievement.id === "first-chronicle"), true);
  assert.equal(tiedSummary.achievements.some(achievement => ["first-crown", "duelist", "pod-victor"].includes(achievement.id)), false);
  await history.saveGame(accountId, { tableSize: 4, won: true, deckId: deck.deckId });
  const loss = await history.saveGame(accountId, { tableSize: 4, won: false, deckId: deck.deckId });
  const summary = await history.summary(accountId);
  assert.equal(Object.hasOwn(loss, "tied"), false);
  assert.deepEqual({ gamesPlayed: summary.gamesPlayed, wins: summary.wins, ties: summary.ties, winRate: summary.winRate }, { gamesPlayed: 3, wins: 1, ties: 1, winRate: 1 / 3 });
  assert.deepEqual(summary.deckStats, [{ deckId: deck.deckId, name: "Alela", gamesPlayed: 3, wins: 1, ties: 1, winRate: 1 / 3 }]);
  assert.deepEqual(summary.thisMonth, { gamesPlayed: 3, wins: 1, ties: 1 });
  const repeatedTie = await history.saveGame(accountId, { tableSize: 2, won: false, tied: true, sourceGameId: "table:tie:0" });
  assert.equal(repeatedTie.gameId, tie.gameId);
  assert.equal((await history.summary(accountId)).gamesPlayed, 3);
});

test("multiplayer shared wins retain the tie and count toward win stats and achievements", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), now: () => 20, createId: (() => { let id = 0; return () => String(++id); })() });
  const accountId = await history.ensureAccount("subject");
  const deck = await history.createDeck(accountId, { commanderName: "Alela" });
  for (const tableSize of [3, 4]) {
    const game = await history.saveGame(accountId, { tableSize, won: true, tied: true, deckId: deck.deckId });
    assert.equal(game.won, true);
    assert.equal(game.tied, true);
    assert.equal(game.place, null);
  }
  const summary = await history.summary(accountId);
  assert.deepEqual({ gamesPlayed: summary.gamesPlayed, wins: summary.wins, ties: summary.ties, winRate: summary.winRate }, { gamesPlayed: 2, wins: 2, ties: 2, winRate: 1 });
  assert.deepEqual(summary.deckStats, [{ deckId: deck.deckId, name: "Alela", gamesPlayed: 2, wins: 2, ties: 2, winRate: 1 }]);
  assert.deepEqual(summary.thisMonth, { gamesPlayed: 2, wins: 2, ties: 2 });
  assert.equal(summary.achievements.some(achievement => achievement.id === "first-crown"), true);
  assert.equal(summary.achievements.some(achievement => achievement.id === "pod-victor"), true);
  assert.equal(summary.achievements.some(achievement => achievement.id === "duelist"), false);
});

test("a saved two-player tie rejects a simultaneous win and tie flags must be boolean", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore() });
  const accountId = await history.ensureAccount("subject");
  await assert.rejects(() => history.saveGame(accountId, { tableSize: 2, won: true, tied: true }), /Tie is invalid/);
  await assert.rejects(() => history.saveGame(accountId, { tableSize: 2, won: false, tied: "true" }), /Tie is invalid/);
});

test("verified completions retain ties and overlapping shared-win stats on save and retry", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), now: () => 20, createId: (() => { let id = 0; return () => String(++id); })() });
  const accountId = await history.ensureAccount("subject");
  const deck = await history.createDeck(accountId, { commanderName: "Alela" });
  for (const tableSize of [2, 4]) {
    const completion = {
      gameId: `verified-tie-${tableSize}`, seatId: 0, tableIdentity: "tie-table",
      startedAt: 10, completedAt: 20, sessionKind: "standard", moments: [],
      game: { tableSize, won: tableSize > 2, tied: true, place: null, achievementFacts: {}, counterTotals: {} },
    };
    const saved = await history.saveCompletedGame(accountId, completion, deck.deckId);
    assert.equal(saved.game.tied, true);
    assert.equal(saved.game.won, tableSize > 2);
    assert.equal(saved.game.completionVerified, true);
    assert.equal(saved.unlockedAchievements.some(achievement => achievement.id === "first-crown"), tableSize > 2);
    const repeated = await history.saveCompletedGame(accountId, completion, deck.deckId);
    assert.equal(repeated.game.gameId, saved.game.gameId);
    assert.equal(repeated.game.tied, true);
  }
  const summary = await history.summary(accountId);
  assert.deepEqual({ gamesPlayed: summary.gamesPlayed, wins: summary.wins, ties: summary.ties }, { gamesPlayed: 2, wins: 1, ties: 2 });
  assert.deepEqual(summary.deckStats, [{ deckId: deck.deckId, name: "Alela", gamesPlayed: 2, wins: 1, ties: 2, winRate: .5 }]);
  assert.deepEqual(summary.thisMonth, { gamesPlayed: 2, wins: 1, ties: 2 });
});

test("account history rejects room details and unrecorded placement data", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore() }); const accountId = await history.ensureAccount("subject");
  await assert.rejects(() => history.saveGame(accountId, { tableSize: 4, won: true, place: 5 }), /Place is invalid/);
  await assert.rejects(() => history.saveGame(accountId, { tableSize: 4, won: true, roomCode: "PRIVATE" }), /Text|invalid|allowed/);
});

test("personal accolade history is private, bounded, and saved with the completed game", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() });
  const accountId = await history.ensureAccount("subject");
  for (const accoladeId of ["signal-kept", "long-vigil", "full-court", "hazard-triad", "second-wind", "turning-point"]) {
    await history.saveGame(accountId, { tableSize: 4, won: false, accoladeId });
  }
  const summary = await history.summary(accountId);
  assert.deepEqual(summary.recentAccoladeIds, ["turning-point", "second-wind", "hazard-triad", "full-court", "long-vigil"]);
  assert.equal(summary.games.some(game => game.accoladeId === "turning-point"), true);
  await assert.rejects(() => history.saveGame(accountId, { tableSize: 4, won: false, accoladeId: "Bad Accolade" }), /Accolade is invalid/);
});

test("achievements are earned from saved results and do not reveal unfinished goals", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 2, won: true, place: 1 });
  const summary = await history.summary(accountId); const ids = summary.achievements.map(achievement => achievement.id);
  assert.deepEqual(ids, ["account-awakened", "first-chronicle", "first-crown", "duelist", "duo-queue"]);
  assert.equal("milestones" in summary, false);
});

test("long-term achievements persist one earned tier at a time without a retroactive burst", async () => {
  const store = new MemoryAccountHistoryStore(); const history = new AccountHistory({ store, now: () => 20, createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  const seededGames = Object.fromEntries(Array.from({ length: 174 }, (_, index) => [`game_seed_${index}`, { gameId: `game_seed_${index}`, savedAt: index, tableSize: 4, won: false, deckId: null, counterTotals: {}, achievementFacts: {} }]));
  await store.write(`account-history/games/${encodeURIComponent(accountId)}.json`, seededGames);
  await history.saveGame(accountId, { tableSize: 4, won: false });
  let summary = await history.summary(accountId);
  assert.deepEqual(summary.achievements.filter(item => item.id.startsWith("long-")).map(item => item.id), ["long-chronicle-1"]);
  await history.saveGame(accountId, { tableSize: 4, won: false });
  summary = await history.summary(accountId);
  assert.deepEqual(summary.achievements.filter(item => item.id.startsWith("long-")).map(item => item.id), ["long-chronicle-1"]);
});

test("long-term achievement rules contain all sixty named rewards and grant only one when tracks overlap", async () => {
  const store = new MemoryAccountHistoryStore(); const history = new AccountHistory({ store, now: () => 20, createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  const seededGames = Object.fromEntries(Array.from({ length: 174 }, (_, index) => [`game_seed_${index}`, { gameId: `game_seed_${index}`, savedAt: index, tableSize: 4, won: true, deckId: null, counterTotals: {}, achievementFacts: { lowestLife: 5, durationMs: 3_600_000 } }]));
  await store.write(`account-history/games/${encodeURIComponent(accountId)}.json`, seededGames);
  await history.saveGame(accountId, { tableSize: 4, won: true, achievementFacts: { lowestLife: 5, durationMs: 3_600_000 } });
  const account = await store.read(`account-history/accounts/${encodeURIComponent(accountId)}.json`);
  assert.equal(account.longTermAchievementIds.length, 1);
  await store.write(`account-history/accounts/${encodeURIComponent(accountId)}.json`, { ...account, longTermAchievementIds: [
    ...Array.from({ length: 10 }, (_, index) => `long-chronicle-${index + 1}`),
    ...Array.from({ length: 10 }, (_, index) => `long-crowns-${index + 1}`),
    ...Array.from({ length: 10 }, (_, index) => `long-deck-mastery-${index + 1}`),
    ...Array.from({ length: 10 }, (_, index) => `long-deck-victory-${index + 1}`),
    ...Array.from({ length: 10 }, (_, index) => `long-resilience-${index + 1}`),
    ...Array.from({ length: 10 }, (_, index) => `long-endurance-${index + 1}`),
  ] });
  const longTerm = (await history.summary(accountId)).achievements.filter(item => item.id.startsWith("long-"));
  assert.equal(longTerm.length, 60);
  assert.equal(new Set(longTerm.map(item => item.title)).size, 60);
});

test("achievement folders keep new entries marked until their rarity is viewed", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 2, won: true, place: 1 });
  assert.equal((await history.summary(accountId)).achievements.filter(item => item.rarity === 'common').every(item => item.isNew), true);
  await history.markAchievementRarityViewed(accountId, 'common');
  const achievements = await history.summary(accountId);
  assert.equal(achievements.achievements.filter(item => item.rarity === 'common').every(item => !item.isNew), true);
  assert.equal(achievements.achievements.filter(item => item.rarity === 'uncommon').every(item => item.isNew), true);
  await assert.rejects(() => history.markAchievementRarityViewed(accountId, 'mythic'), /rarity is invalid/);
});

test("turn-loss achievements require the recorded life loss and life total from one turn", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: false, achievementFacts: { largestLifeLossInTurn: 20, lifeAtLargestLossTurnStart: 40, lostHalfLifeInOneTurn: 1 } });
  let achievements = new Map((await history.summary(accountId)).achievements.map(achievement => [achievement.id, achievement]));
  assert.equal(achievements.get("half-the-story").rarity, "uncommon");
  assert.equal(achievements.has("one-turn-wipeout"), false);
  await history.saveGame(accountId, { tableSize: 4, won: false, achievementFacts: { largestLifeLossInTurn: 20, lifeAtLargestLossTurnStart: 20, lostHalfLifeInOneTurn: 1, lostAllLifeInOneTurn: 1 } });
  achievements = new Map((await history.summary(accountId)).achievements.map(achievement => [achievement.id, achievement]));
  assert.equal(achievements.get("one-turn-wipeout").rarity, "rare");
});

test("alternate outcome achievements require structured saved-game facts", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: false, achievementFacts: { wasMilledOut: 1 } });
  await history.saveGame(accountId, { tableSize: 4, won: true, achievementFacts: { millEliminations: 2, wonByFinalMillOut: 1, wonByDeclaredAlternateWin: 1 } });
  const achievements = new Map((await history.summary(accountId)).achievements.map(achievement => [achievement.id, achievement]));
  assert.equal(achievements.get("lost-in-the-stacks").rarity, "epic");
  assert.equal(achievements.get("last-chapter").rarity, "epic");
  assert.equal(achievements.get("library-burned").rarity, "legendary");
  assert.equal(achievements.get("alternate-reality").rarity, "epic");
  assert.equal(achievements.get("impossible-route").rarity, "legendary");
});

test("ordinary completed-game moments stay common or uncommon", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 8, won: true, achievementFacts: { reclaimedDuringGame: 1, turnsAfterReclaim: 2, lifeGained: 25, playerCountAtStart: 8, everyStarterTwoTurns: 1 }, counterTotals: { energy: 20, radiation: 10 } });
  const rarities = new Map((await history.summary(accountId)).achievements.map(achievement => [achievement.id, achievement.rarity]));
  ["full-pantry", "still-here", "irradiated-victory", "capacitor-discharge", "round-robin", "full-table", "eightfold-assembly"].forEach(id => assert.equal(rarities.get(id), "uncommon"));
});

test("round-count achievements reward unusually short and long Commander games", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: true, achievementFacts: { tableTurnNumber: 5 } });
  let rarities = new Map((await history.summary(accountId)).achievements.map(achievement => [achievement.id, achievement.rarity]));
  assert.equal(rarities.get("flash-victory"), "legendary");
  assert.equal(rarities.has("deep-into-the-night"), false);

  await history.saveGame(accountId, { tableSize: 4, won: false, achievementFacts: { tableTurnNumber: 30 } });
  rarities = new Map((await history.summary(accountId)).achievements.map(achievement => [achievement.id, achievement.rarity]));
  assert.equal(rarities.get("deep-into-the-night"), "rare");
  assert.equal(rarities.get("saga-at-the-table"), "epic");
  assert.equal(rarities.get("the-long-goodbye"), "legendary");
});

test("expanded achievement pool recognizes tracked pod, recovery, counter, and commander-pressure moments", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 5, won: true, counterTotals: { poison: 9, energy: 50, radiation: 25 }, achievementFacts: { lifeGained: 150, lowestLife: 5, lifeGainedAfterLow: 25, playerCountAtStart: 6, everyStarterTwoTurns: 1, everyStarterThreeTurns: 1, everyOpponentCommanderAt10: 1 } });
  await history.saveGame(accountId, { tableSize: 7, won: true });
  const rarities = new Map((await history.summary(accountId)).achievements.map(achievement => [achievement.id, achievement.rarity]));
  ["fivefold-circle", "fivefold-crown", "seven-wonders", "seventh-crown", "second-lap", "six-around", "well-of-life", "high-voltage", "glowing-horizon", "under-siege", "no-quiet-corner", "miracle-work", "fountainhead", "ninth-dose"].forEach(id => assert.equal(rarities.has(id), true));
  assert.equal(rarities.get("fivefold-crown"), "uncommon");
  assert.equal(rarities.get("under-siege"), "rare");
  assert.equal(rarities.get("no-quiet-corner"), "epic");
  assert.equal(rarities.get("fountainhead"), "legendary");
});

test("poison achievements add only counters actually gained during saved games", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: false, poisonCounters: 999 }); assert.equal((await history.summary(accountId)).achievements.some(achievement => achievement.id === "poisoned-legend"), false);
  await history.saveGame(accountId, { tableSize: 4, won: false, poisonCounters: 1 }); assert.equal((await history.summary(accountId)).achievements.some(achievement => achievement.id === "poisoned-legend"), true);
});

test("counter chronicle chains use private per-game totals and preserve legacy poison saves", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: false, poisonCounters: 25 });
  await history.saveGame(accountId, { tableSize: 4, won: false, counterTotals: { energy: 100, radiation: 400, commanderDamage: 500 } });
  const summary = await history.summary(accountId); const ids = new Set(summary.achievements.map(item => item.id));
  assert.deepEqual(summary.counterTotals, { poison: 25, energy: 100, radiation: 400, commanderDamage: 500 });
  ["first-dose", "power-cell", "grid-connected", "fallout-shelter", "glow-up", "irradiated-veteran", "marked", "battle-scarred", "legend-scarred"].forEach(id => assert.equal(ids.has(id), true));
  assert.equal(ids.has("toxic-regular"), false); assert.equal(ids.has("living-battery"), false); assert.equal(ids.has("wasteland-legend"), false); assert.equal(ids.has("known-to-legends"), false);
});

test("table progression rewards completion and table variety without requiring a win", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  for (const tableSize of [2, 3, 4, 5, 6, 7, 8]) await history.saveGame(accountId, { tableSize, won: false });
  const ids = new Set((await history.summary(accountId)).achievements.map(item => item.id));
  ["duo-queue", "fourfold-arc", "crowded-table", "eightfold-assembly", "table-regular", "wide-table"].forEach(id => assert.equal(ids.has(id), true));
  assert.equal(ids.has("seasoned"), false);
});

test("recovery achievements require continued play after reclaiming a seat", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: false, achievementFacts: { reclaimedDuringGame: 1, actionsAfterReclaim: 3, turnsAfterReclaim: 2 } });
  const ids = new Set((await history.summary(accountId)).achievements.map(item => item.id));
  assert.equal(ids.has("back-at-the-table"), true);
  assert.equal(ids.has("still-here"), true);
});

test("shared-table and d20 achievements use only completed-game facts", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: false, achievementFacts: { tableGameNumber: 5, usedLocalD20: 1 } });
  const ids = new Set((await history.summary(accountId)).achievements.map(item => item.id));
  assert.equal(ids.has("run-it-back"), true);
  assert.equal(ids.has("table-trilogy"), true);
  assert.equal(ids.has("one-more-before-bed"), true);
  assert.equal(ids.has("dice-have-spoken"), true);
});

test("life achievement milestones reward recovery and close wins without requiring a loss", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 4, won: true, achievementFacts: { lowestLife: 1, actionsAfterLow: 1, lifeGainedAfterLow: 15, lifeGained: 75 } });
  const ids = new Set((await history.summary(accountId)).achievements.map(item => item.id));
  ["last-breath", "one-life-to-live", "full-pantry", "overflowing-cup", "phoenix-turn"].forEach(id => assert.equal(ids.has(id), true));
});

test("rare counter moments require values recorded in one completed game", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: (() => { let id = 0; return () => String(++id); })() }); const accountId = await history.ensureAccount("subject");
  await history.saveGame(accountId, { tableSize: 5, won: true, counterTotals: { poison: 8, radiation: 10, energy: 20, commanderDamage: 1 }, achievementFacts: { commanderSourcesHit: 4 } });
  const ids = new Set((await history.summary(accountId)).achievements.map(item => item.id));
  ["legendary-welcome", "toxic-tenacity", "irradiated-victory", "capacitor-discharge", "all-systems-go"].forEach(id => assert.equal(ids.has(id), true));
});

test("saved decks retain one or two commanders with their separate color identities", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: () => "pair" }); const accountId = await history.ensureAccount("subject");
  const deck = await history.createDeck(accountId, { commanderNames: ["Thrasios", "Tymna"], commanderColors: [["G", "U"], ["W", "B"]], name: "Partners" });
  assert.deepEqual(deck.commanderNames, ["Thrasios", "Tymna"]);
  assert.deepEqual(deck.commanderColors, [["G", "U"], ["W", "B"]]);
  assert.equal(deck.commanderName, "Thrasios / Tymna");
  await assert.rejects(() => history.createDeck(accountId, { commanderNames: ["A", "B", "C"] }), /Commander names are invalid/);
  await assert.rejects(() => history.createDeck(accountId, { commanderNames: ["A"], commanderColors: [["Orange"]] }), /Commander colors are invalid/);
});

test("saved decks retain private colors, notes, favorites, and account preferences", async () => {
  const history = new AccountHistory({ store: new MemoryAccountHistoryStore(), createId: () => "details" }); const accountId = await history.ensureAccount("subject");
  const deck = await history.createDeck(accountId, { commanderName: "Alela", colors: ["W", "U", "B", "U"], notes: "Keep a land hand", favorite: true });
  assert.deepEqual(deck.colors, ["W", "U", "B"]); assert.equal(deck.notes, "Keep a land hand"); assert.equal(deck.favorite, true);
  await history.savePreferences(accountId, { preferredName: "Nia" });
  assert.deepEqual(await history.preferences(accountId), { preferredName: "Nia", defaultPlayerCount: 4, defaultRoundLimitMinutes: null, interfaceStyle: "dial", personalSkinId: null, usePersonalSkin: false });
  const corrected = await history.updateDeck(accountId, deck.deckId, { commanderNames: ["Alela, Artful Provocateur"], name: "Faeries", colors: ["W", "U", "B"], notes: "Corrected name", favorite: false });
  assert.equal(corrected.commanderName, "Alela, Artful Provocateur"); assert.equal(corrected.name, "Faeries"); assert.equal(corrected.notes, "Corrected name");
  await history.updateDeck(accountId, deck.deckId, { archived: true, favorite: false });
  assert.equal((await history.decks(accountId)).length, 0);
  assert.equal((await history.decks(accountId, { includeArchived: true }))[0].archived, true);
});

test("account deletion removes the subject mapping and every saved account record", async () => {
  const store = new MemoryAccountHistoryStore(); const history = new AccountHistory({ store, createId: (() => { let id = 0; return () => String(++id); })() });
  const accountId = await history.ensureAccount("subject");
  const deck = await history.createDeck(accountId, { commanderName: "Alela" });
  await history.saveGame(accountId, { tableSize: 4, won: true, deckId: deck.deckId });
  assert.equal(await history.deleteAccount("subject"), true);
  assert.equal(await history.deleteAccount("subject"), false);
  const summary = await history.summary(accountId); assert.deepEqual({ gamesPlayed: summary.gamesPlayed, wins: summary.wins, winRate: summary.winRate, recentGames: summary.recentGames, games: summary.games, deckStats: summary.deckStats }, { gamesPlayed: 0, wins: 0, winRate: null, recentGames: [], games: [], deckStats: [] });
  assert.deepEqual(await history.decks(accountId), []);
  assert.notEqual(await history.ensureAccount("subject"), accountId);
});

test('fixed-target deletion primitives close and purge A without touching replacement B', async () => {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store, createId: (() => { let id = 0; return () => String(++id); })() });
  const a = await history.ensureAccount('subject'); await history.createDeck(a, { commanderName: 'A' });
  await history.closeDeletionTarget(a);
  assert.deepEqual(await store.read(`account-history/verified-progress/${a}.json`), { closed: true });
  assert.deepEqual(await store.read(`account-history/exploration-enrollments/${a}.json`), { closed: true });
  await history.detachDeletionTarget('subject', a);
  const b = await history.ensureAccount('subject'); await history.createDeck(b, { commanderName: 'B' });
  const before = structuredClone(store.values);
  assert.deepEqual(await history.purgeDeletionTarget(a), { targetAccountId: a, purged: true });
  assert.deepEqual(await history.detachDeletionTarget('subject', a), { targetAccountId: a, detached: true });
  assert.equal(await history.existingAccount('subject'), b);
  for (const kind of ['accounts', 'decks']) assert.deepEqual(await store.read(`account-history/${kind}/${b}.json`), before.get(`account-history/${kind}/${b}.json`));
  for (const kind of ['accounts', 'decks', 'games']) assert.equal(await store.read(`account-history/${kind}/${a}.json`), null);
});

test('fixed-target unlink rejects a valid-shaped acknowledgement that differs from its CAS result', async () => {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const a = await history.ensureAccount('subject'), update = store.update.bind(store);
  store.update = async (path, change) => { await update(path, change); return { accountId: 'acct_other' }; };
  await assert.rejects(history.detachDeletionTarget('subject', a), { code: 'ACCOUNT_DELETION_UNAVAILABLE' });
});
