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

// FFA-SUB-006d: canonical deck reads and legacy-only conditional preparation.
// Seed envelopes through the accepted domain; no normal AccountHistory envelope mutation is enabled.
import { AccountDeckStore, accountDeckPath } from '../src/account-deck-store.js';
import { firebaseShape, startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { createHash as n1Hash } from 'node:crypto';
import { describeStudioRewards } from '../src/studio-reward-rules.js';

const n1Path = (kind, accountId) => `account-history/${kind}/${accountId}.json`;
const n1Row = (deckId, changes = {}) => ({ deckId, commanderName: 'Éowyn', commanderNames: ['Éowyn'],
  commanderColors: [['W', 'U', 'B', 'R', 'G']], colors: ['W', 'U', 'B', 'R', 'G'],
  name: 'Visible café <literal>', notes: 'Literal & private preparation', favorite: true,
  createdAt: 1, updatedAt: 30, ...changes });
const n1Release = describeStudioRewards([{ skin: { id: 'skin-n1-color', name: 'Color evidence' },
  rewardRule: { allOf: ['color-wheel'] }, activatedAt: 1 }]);
function n1Completion() {
  return { sessionKind: 'standard', gameId: 'n1-verified-result', seatId: 0, tableIdentity: 'n1-table',
    startedAt: 10, completedAt: 20, moments: [], game: { gameFormat: 'commander', tableSize: 4,
      won: false, achievementFacts: {}, counterTotals: {} } };
}
async function n1Fixture({ envelope = true, liveColors = ['W', 'U', 'B', 'R', 'G'], closed = false } = {}) {
  let serial = 0;
  const store = new MemoryAccountHistoryStore();
  const history = new AccountHistory({ store, now: () => 100, createId: () => 'n1-' + ++serial });
  const accountId = await history.ensureAccount('n1-subject');
  const live = n1Row('deck_live', { colors: liveColors, commanderColors: [liveColors] });
  const archived = n1Row('deck_archived', { name: 'Archived Ω', archived: true, favorite: false, updatedAt: 10 });
  const hidden = n1Row('deck_hidden', { name: 'HIDDEN PRIVATE BODY', notes: 'HIDDEN RECONSTRUCTIVE NOTES', updatedAt: 40 });
  const path = accountDeckPath(accountId);
  if (envelope) {
    await store.write(path, { schemaVersion: 1, accountId, revision: 0, closed: false, decks: {}, closedDecks: {} });
    const domain = new AccountDeckStore({ store });
    for (const [revision, row] of [live, archived, hidden].entries()) await domain.create(accountId, row.deckId, { revision, metadata: row });
    await domain.closeDeck(accountId, hidden.deckId, 3);
    if (closed) await domain.closeAccount(accountId, 4);
  } else await store.write(path, { [live.deckId]: live, [archived.deckId]: archived });
  await store.write(n1Path('games', accountId), { game_legacy: { gameId: 'game_legacy', savedAt: 15,
    tableSize: 4, won: false, deckId: live.deckId, commanderName: live.commanderName, counterTotals: {}, achievementFacts: {} } });
  const events = [], write = store.write.bind(store), update = store.update.bind(store);
  store.write = async (target, value) => { events.push({ method: 'write', path: target }); return write(target, value); };
  store.update = async (target, change) => { events.push({ method: 'update', path: target }); return update(target, change); };
  return { store, history, accountId, path, live, archived, hidden, events };
}
const n1ReaderCalls = {
  earnedSkinAwards: f => f.history.earnedSkinAwards(f.accountId, ['color-wheel']),
  studioSkinChoices: f => f.history.studioSkinChoices(f.accountId, n1Release),
  recoverAppearanceHistory: f => f.history.recoverAppearanceHistory(f.accountId,
    { completionProofs: [], appearanceAchievementIds: [], runId: 'n1-recovery', apply: true }),
  saveCompletedGame: f => f.history.saveCompletedGame(f.accountId, n1Completion()),
  preserveLegacyAwards: f => f.history.preserveLegacyAwards(f.accountId),
  saveGame: f => f.history.saveGame(f.accountId, { tableSize: 4, won: false, deckId: f.live.deckId }),
  decks: f => f.history.decks(f.accountId, { includeArchived: true }),
  summary: f => f.history.summary(f.accountId),
  export: f => f.history.export(f.accountId),
  removeGame: f => f.history.removeGame(f.accountId, 'game_legacy'),
  markAchievementRarityViewed: f => f.history.markAchievementRarityViewed(f.accountId, 'legendary'),
};

test('N1 reader decks and archived export expose exact live metadata without envelope headers or hidden bodies', async () => {
  const f = await n1Fixture();
  assert.deepEqual(await f.history.decks(f.accountId), [f.live]);
  assert.deepEqual(await f.history.decks(f.accountId, { includeArchived: true }), [f.live, f.archived]);
  const exported = await f.history.export(f.accountId);
  assert.equal(exported.schemaVersion, 1); assert.equal(exported.exportedAt, 100);
  assert.deepEqual(exported.decks, [f.live, f.archived]);
  assert.deepEqual(exported.history.deckStats.map(row => row.deckId), [f.live.deckId, f.archived.deckId]);
  assert.equal(exported.history.gamesPlayed, 1);
  assert.equal(exported.history.achievements.some(award => award.id === 'color-wheel'), true);
  const text = JSON.stringify(exported);
  for (const privatePart of ['HIDDEN PRIVATE BODY', 'HIDDEN RECONSTRUCTIVE NOTES', 'closedDecks', '"revision"']) assert.equal(text.includes(privatePart), false);
});

test('N1 reader account closure hides every retained deck body from lists summary and export', async () => {
  const f = await n1Fixture({ closed: true });
  assert.deepEqual(await f.history.decks(f.accountId, { includeArchived: true }), []);
  assert.deepEqual((await f.history.summary(f.accountId)).deckStats, []);
  assert.deepEqual((await f.history.export(f.accountId)).decks, []);
  assert.equal((await f.store.read(f.path)).closed, true);
});

test('N1 reader saveGame accepts decoded live envelope membership and rejects a closed source without effects', async () => {
  const f = await n1Fixture();
  const saved = await f.history.saveGame(f.accountId, { tableSize: 4, won: false, deckId: f.live.deckId });
  assert.equal(saved.deckId, f.live.deckId);
  const before = structuredClone(f.store.values);
  await assert.rejects(f.history.saveGame(f.accountId, { tableSize: 4, won: false, deckId: f.hidden.deckId }), /Deck is invalid/);
  assert.deepEqual(f.store.values, before);
});

for (const reader of ['earnedSkinAwards', 'studioSkinChoices', 'recoverAppearanceHistory', 'saveCompletedGame', 'preserveLegacyAwards']) {
  test(`N1 reader ${reader} retains decoded live legacy color evidence`, async () => {
    const f = await n1Fixture();
    const result = await n1ReaderCalls[reader](f);
    if (reader === 'earnedSkinAwards') assert.deepEqual(result, { 'color-wheel': 'new' });
    else if (reader === 'studioSkinChoices') {
      assert.equal(result[0].state, 'new'); assert.equal(result[0].progress[0].earned, true);
    } else {
      const progress = await f.store.read(n1Path('verified-progress', f.accountId));
      assert.deepEqual(progress.legacyColors, f.live.colors);
      assert.equal(progress.awards['color-wheel'].historical, true);
      if (reader === 'saveCompletedGame') assert.equal(result.game.completionVerified, true);
      if (reader === 'recoverAppearanceHistory') assert.equal(result.applied, true);
    }
  });
}

test('N1 reader hidden closed colors never become legacy awards through ordinary views', async () => {
  const f = await n1Fixture({ liveColors: ['G'] });
  await f.store.update(n1Path('games', f.accountId), games => ({ ...games, game_hidden: { gameId: 'game_hidden', savedAt: 16, tableSize: 4, won: false, deckId: f.hidden.deckId } }));
  assert.deepEqual(await f.history.earnedSkinAwards(f.accountId, ['color-wheel']), {});
  assert.equal((await f.history.studioSkinChoices(f.accountId, n1Release))[0].state, 'locked');
  await f.history.preserveLegacyAwards(f.accountId);
  const progress = await f.store.read(n1Path('verified-progress', f.accountId));
  assert.deepEqual(progress.legacyColors, ['G']);
  assert.equal(Object.hasOwn(progress.awards, 'color-wheel'), false);
});

test('N1 reader indirect removeGame and rarity viewing retain decoded award and history effects', async () => {
  const remove = await n1Fixture();
  assert.equal(await remove.history.removeGame(remove.accountId, 'game_legacy'), true);
  assert.deepEqual((await remove.store.read(n1Path('verified-progress', remove.accountId))).legacyColors, remove.live.colors);
  assert.equal((await remove.history.summary(remove.accountId)).gamesPlayed, 0);
  const view = await n1Fixture();
  const result = await view.history.markAchievementRarityViewed(view.accountId, 'legendary');
  assert.equal(result.seenAchievementIds.includes('color-wheel'), true);
});

for (const [reader, call] of Object.entries(n1ReaderCalls)) {
  test(`N1 reader ${reader} rejects corrupt and foreign metadata before acting on it`, async () => {
    for (const foreign of [false, true]) {
      const f = await n1Fixture();
      const bad = foreign ? { ...(await f.store.read(f.path)), accountId: 'acct_other' } : { schemaVersion: 99 };
      await f.store.write(f.path, bad);
      const before = structuredClone(f.store.values);
      await assert.rejects(call(f), { code: 'INVALID_DECK_STATE' });
      assert.deepEqual(f.store.values, before);
    }
  });
}

test('N1 reader legacy null flags optional text paired positions and sorting remain lossless', async () => {
  const f = await n1Fixture({ envelope: false });
  const pairs = [[[], ['R']], [['R'], []], [[], []]];
  const rows = Object.fromEntries(pairs.map((commanderColors, index) => {
    const deckId = 'deck_pair-' + index;
    return [deckId, n1Row(deckId, { commanderName: 'A / B', commanderNames: ['A', 'B'], commanderColors,
      favorite: null, archived: null, colors: [], name: null, notes: null, updatedAt: 20 + index })];
  }));
  const fallback = n1Row('deck_fallback', { favorite: false, name: 'Literal Ω & <text>', notes: 'Keep original text', updatedAt: 25 });
  delete fallback.commanderNames; delete fallback.commanderColors;
  rows[fallback.deckId] = fallback;
  rows[f.live.deckId] = f.live; rows[f.archived.deckId] = f.archived;
  const raw = firebaseShape(rows);
  await f.store.write(f.path, raw);
  const before = structuredClone(raw), expected = [raw[f.live.deckId], raw[fallback.deckId], raw['deck_pair-2'], raw['deck_pair-1'], raw['deck_pair-0'], raw[f.archived.deckId]];
  assert.deepEqual(await f.history.decks(f.accountId, { includeArchived: true }), expected);
  assert.deepEqual((await f.history.export(f.accountId)).decks, expected);
  assert.deepEqual(raw['deck_pair-0'].commanderColors, [null, ['R']]);
  assert.deepEqual(raw['deck_pair-1'].commanderColors, [['R']]);
  assert.equal(Object.hasOwn(raw['deck_pair-2'], 'commanderColors'), false);
  assert.equal(Object.hasOwn(raw['deck_pair-0'], 'favorite'), false);
  assert.equal(Object.hasOwn(raw['deck_pair-0'], 'archived'), false);
  assert.deepEqual(await f.store.read(f.path), before);
  assert.equal((await f.history.summary(f.accountId)).achievements.some(award => award.id === 'color-wheel'), true);
});

const n1WriterCalls = {
  createDeck: f => f.history.createDeck(f.accountId, { commanderName: 'New commander', name: 'New deck' }),
  updateDeck: f => f.history.updateDeck(f.accountId, f.live.deckId, { name: 'Edited' }),
  removeDeck: f => f.history.removeDeck(f.accountId, f.live.deckId),
  purgeDeletionTarget: f => f.history.purgeDeletionTarget(f.accountId),
  deleteAccount: f => f.history.deleteAccount('n1-subject'),
};
for (const [writer, call] of Object.entries(n1WriterCalls)) {
  test(`N1 writer ${writer} refuses envelope corrupt and foreign roots without raw metadata writes`, async () => {
    for (const kind of ['envelope', 'corrupt', 'foreign']) {
      const f = await n1Fixture();
      const raw = kind === 'corrupt' ? { schemaVersion: 99 } : kind === 'foreign' ? { ...(await f.store.read(f.path)), accountId: 'acct_other' } : await f.store.read(f.path);
      await f.store.write(f.path, raw); f.events.length = 0;
      const preserved = new Map([...f.store.values].filter(([path]) => !path.includes('/verified-progress/') && !path.includes('/exploration-enrollments/')));
      await assert.rejects(call(f), error => typeof error.code === 'string');
      for (const [path, value] of preserved) assert.deepEqual(await f.store.read(path), value, `${writer} preserved ${path}`);
      assert.equal(f.events.some(event => event.method === 'write' && event.path === f.path), false);
    }
  });
}

test('N1 writer valid legacy CRUD preserves normalization nullable flags and uses only conditional metadata writes', async () => {
  const f = await n1Fixture({ envelope: false });
  const created = await f.history.createDeck(f.accountId, { commanderName: '  Café   captain ', colors: ['R', 'R'], notes: '  Keep  land ', favorite: false });
  assert.equal(created.commanderName, 'Café captain'); assert.deepEqual(created.colors, ['R']); assert.equal(created.notes, 'Keep land');
  const updated = await f.history.updateDeck(f.accountId, created.deckId, { favorite: null, archived: null, name: ' Nullable flags ' });
  assert.equal(updated.favorite, null); assert.equal(updated.archived, null); assert.equal(updated.name, 'Nullable flags');
  assert.equal(await f.history.removeDeck(f.accountId, created.deckId), true);
  assert.equal(await f.history.removeDeck(f.accountId, 'deck_foreign'), false);
  assert.deepEqual((await f.history.decks(f.accountId, { includeArchived: true })).map(row => row.deckId), [f.live.deckId, f.archived.deckId]);
  assert.equal(Object.hasOwn(await f.store.read(f.path), 'schemaVersion'), false);
  assert.equal(f.events.filter(event => event.path === f.path && event.method === 'write').length, 0);
  assert.equal(f.events.filter(event => event.path === f.path && event.method === 'update').length >= 3, true);
});

for (const purger of ['purgeDeletionTarget', 'deleteAccount']) {
  test(`N1 purge ${purger} checks the exact metadata ACK before subsequent local purge writes`, async () => {
    for (const ack of ['lost', 'falsy', 'stale', 'malformed']) {
      const f = await n1Fixture({ envelope: false }), original = structuredClone(await f.store.read(f.path));
      const update = f.store.update.bind(f.store);
      f.store.update = async (path, change) => {
        if (path !== f.path) return update(path, change);
        await update(path, change);
        if (ack === 'lost') throw new Error('lost metadata ACK');
        if (ack === 'falsy') return false;
        if (ack === 'stale') return original;
        return { schemaVersion: 99 };
      };
      const protectedRows = new Map([...f.store.values].filter(([path]) => path.includes('/games/') || path.includes('/accounts/') || path.includes('/subjects/')));
      await assert.rejects(n1WriterCalls[purger](f));
      for (const [path, value] of protectedRows) assert.deepEqual(await f.store.read(path), value, `${ack} must not purge ${path}`);
      assert.equal(f.events.some(event => event.method === 'write' && event.path === f.path), false);
    }
  });
  test(`N1 purge ${purger} conditionally removes legacy metadata before its remaining local writes`, async () => {
    const f = await n1Fixture({ envelope: false }); f.events.length = 0;
    const result = await n1WriterCalls[purger](f);
    assert.deepEqual(result, purger === 'deleteAccount' ? true : { targetAccountId: f.accountId, purged: true });
    assert.equal(await f.store.read(f.path), null);
    assert.equal(await f.store.read(n1Path('games', f.accountId)), null);
    assert.equal(await f.store.read(n1Path('accounts', f.accountId)), null);
    const metadataAt = f.events.findIndex(event => event.method === 'update' && event.path === f.path);
    assert.notEqual(metadataAt, -1);
    assert.equal(f.events.some(event => event.method === 'write' && event.path === f.path), false);
    for (const [index, event] of f.events.entries()) {
      if (event.method === 'write' && /\/(games|accounts|subjects)\//.test(event.path)) assert.equal(index > metadataAt, true);
    }
  });
}


const n1Deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function n1NativeRace(t, slow, winner) {
  const entered = n1Deferred(), release = n1Deferred(); let hold = false;
  const accountId = 'acct_n1-rest', path = accountDeckPath(accountId), subject = 'n1-native-subject';
  const rest = await startCompetitionRestFixture({ beforeConditionalPut: async request => {
    if (hold && request.path === '/' + path) { hold = false; entered.resolve(); await release.promise; }
  } });
  t.after(async () => { release.resolve(); await rest.close(); });
  const store = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' });
  store.accessToken = async () => 'local-fixture-only';
  const left = n1Row('deck_left'), right = n1Row('deck_right');
  await store.write(path, { [left.deckId]: left, [right.deckId]: right });
  await store.write(n1Path('accounts', accountId), { accountId, createdAt: 1 });
  await store.write(`account-history/subjects/${n1Hash('sha256').update(subject).digest('hex')}.json`, { accountId });
  await store.write(n1Path('games', accountId), { game_saved: { gameId: 'game_saved', tableSize: 4, won: false, savedAt: 2 } });
  let ids = 0, ticks = 0; const writes = [], originalWrite = store.write.bind(store);
  store.write = async (target, body) => {
    writes.push(target);
    if (target === path) throw Object.assign(new Error('Legacy metadata attempted an unconditional PUT'), { code: 'RAW_METADATA_PUT' });
    return originalWrite(target, body);
  };
  const history = new AccountHistory({ store, createId: () => 'new-' + ++ids, now: () => 100 + ++ticks });
  const f = { accountId, path, subject, store, history, rest, left, right, originalWrite, writes, ids: () => ids, ticks: () => ticks };
  hold = true; const pending = slow(f).then(value => ({ value }), error => ({ error }));
  const conditional = await Promise.race([entered.promise.then(() => true), pending.then(() => false)]);
  assert.equal(conditional, true, 'Existing callable path must reach a held native conditional metadata PUT');
  try { await winner(f); } finally { release.resolve(); }
  const result = await pending; assert.equal(rest.conflicts, 1); return { ...f, result };
}
test('N1 native412 create preserves stable ID/time and merges unrelated latest edits/removal', { timeout: 5000 }, async t => {
  const f = await n1NativeRace(t, f => f.history.createDeck(f.accountId, { commanderName: 'New', name: 'Stable' }), async f => {
    await f.history.updateDeck(f.accountId, f.right.deckId, { notes: 'ACKNOWLEDGED' });
    await f.history.removeDeck(f.accountId, f.left.deckId);
  });
  assert.equal(f.result.error, undefined); assert.equal(f.result.value.deckId, 'deck_new-1'); assert.equal(f.ids(), 1);
  assert.equal(f.result.value.createdAt, 101); assert.equal(f.result.value.updatedAt, 102);
  const observed = await f.history.decks(f.accountId, { includeArchived: true });
  assert.equal(observed.some(row => row.deckId === f.left.deckId), false);
  assert.equal(observed.find(row => row.deckId === f.right.deckId).notes, 'ACKNOWLEDGED');
});
for (const mode of ['unrelated', 'changed-target']) test(`N1 native412 patch ${mode} retains captured target and latest rows`, { timeout: 5000 }, async t => {
  const f = await n1NativeRace(t, f => f.history.updateDeck(f.accountId, f.right.deckId, { notes: 'CAPTURED' }), async f => {
    if (mode === 'changed-target') await f.history.updateDeck(f.accountId, f.right.deckId, { notes: 'WINNER' });
    else await f.history.removeDeck(f.accountId, f.left.deckId);
  });
  const rows = await f.history.decks(f.accountId, { includeArchived: true });
  if (mode === 'changed-target') { assert.equal(f.result.error?.code, 'DECK_REVISION_CONFLICT'); assert.equal(rows.find(row => row.deckId === f.right.deckId).notes, 'WINNER'); }
  else { assert.equal(f.result.error, undefined); assert.equal(f.result.value.updatedAt, 101); assert.equal(rows.some(row => row.deckId === f.left.deckId), false); }
});
for (const mode of ['unrelated', 'changed-target']) test(`N1 native412 remove ${mode} never restores unrelated or refreshed target`, { timeout: 5000 }, async t => {
  const f = await n1NativeRace(t, f => f.history.removeDeck(f.accountId, f.right.deckId), async f => {
    if (mode === 'changed-target') await f.history.updateDeck(f.accountId, f.right.deckId, { notes: 'WINNER' });
    else await f.history.removeDeck(f.accountId, f.left.deckId);
  });
  const rows = await f.history.decks(f.accountId, { includeArchived: true });
  if (mode === 'changed-target') { assert.equal(f.result.error?.code, 'DECK_REVISION_CONFLICT'); assert.equal(rows.find(row => row.deckId === f.right.deckId).notes, 'WINNER'); }
  else { assert.equal(f.result.value, true); assert.deepEqual(rows, []); }
});
for (const operation of ['createDeck', 'updateDeck', 'removeDeck', 'purgeDeletionTarget', 'deleteAccount']) {
  test(`N1 native412 ${operation} refuses an envelope appearing after capture`, { timeout: 5000 }, async t => {
    let installed;
    const f = await n1NativeRace(t, f => operation === 'createDeck' ? f.history.createDeck(f.accountId, { commanderName: 'New' })
      : operation === 'updateDeck' ? f.history.updateDeck(f.accountId, f.right.deckId, { notes: 'late' })
        : operation === 'removeDeck' ? f.history.removeDeck(f.accountId, f.right.deckId)
          : operation === 'deleteAccount' ? f.history.deleteAccount(f.subject) : f.history.purgeDeletionTarget(f.accountId), async f => {
      installed = { schemaVersion: 1, accountId: f.accountId, revision: 9, closed: true,
        decks: { [f.right.deckId]: JSON.stringify(f.right) }, closedDecks: { [f.left.deckId]: true } };
      await f.originalWrite(f.path, installed);
    });
    assert.equal(f.result.error?.code, 'DECK_ENVELOPE_WRITE_UNAVAILABLE'); assert.deepEqual(f.rest.read(f.path), installed);
    assert.equal(f.rest.read(n1Path('accounts', f.accountId)).accountId, f.accountId);
    assert.equal(f.rest.read(n1Path('games', f.accountId)).game_saved.gameId, 'game_saved');
    assert.equal(f.writes.includes(f.path), false);
  });
}
test('N1 capture create input generated ID and times before its first storage await', async () => {
  const store = new MemoryAccountHistoryStore(), entered = n1Deferred(), release = n1Deferred();
  const accountId = 'acct_capture', path = accountDeckPath(accountId); let clock = 10, ids = 0, gated = false;
  for (const method of ['read', 'update']) {
    const original = store[method].bind(store);
    store[method] = async (target, ...args) => { if (!gated && target === path) { gated = true; entered.resolve(); await release.promise; } return original(target, ...args); };
  }
  const history = new AccountHistory({ store, createId: () => 'capture-' + ++ids, now: () => clock });
  const input = { commanderName: 'Captain', name: 'ORIGINAL', notes: 'CAPTURED', colors: ['R'] };
  const pending = history.createDeck(accountId, input); await entered.promise;
  input.name = 'MUTATED'; input.notes = 'MUTATED'; input.colors.push('G'); clock = 99;
  release.resolve(); const created = await pending;
  assert.equal(created.deckId, 'deck_capture-1'); assert.equal(ids, 1); assert.equal(created.createdAt, 10); assert.equal(created.updatedAt, 10);
  assert.equal(created.name, 'ORIGINAL'); assert.equal(created.notes, 'CAPTURED'); assert.deepEqual(created.colors, ['R']);
});
test('N1 capture patch input survives award awaits while a changed original target conflicts', async () => {
  for (const changed of [false, true]) {
    const f = await n1Fixture({ envelope: false }), entered = n1Deferred(), release = n1Deferred();
    f.history.preserveLegacyAwards = async () => { entered.resolve(); await release.promise; };
    const input = { colors: ['G'], notes: 'CAPTURED', favorite: false };
    const pending = f.history.updateDeck(f.accountId, f.live.deckId, input).then(value => ({ value }), error => ({ error }));
    await entered.promise; input.notes = 'MUTATED'; input.favorite = true; input.colors.push('R');
    await f.store.update(f.path, rows => ({ ...rows, [f.archived.deckId]: { ...rows[f.archived.deckId], notes: 'OTHER ACK' },
      ...(changed ? { [f.live.deckId]: { ...rows[f.live.deckId], notes: 'WINNER' } } : {}) }));
    release.resolve(); const result = await pending;
    if (changed) assert.equal(result.error?.code, 'DECK_REVISION_CONFLICT');
    else { assert.equal(result.error, undefined); assert.equal(result.value.notes, 'CAPTURED'); assert.equal(result.value.favorite, false); assert.deepEqual(result.value.colors, ['G']); }
    assert.equal((await f.store.read(f.path))[f.archived.deckId].notes, 'OTHER ACK');
  }
});
test('N1 absent foreign removal performs no write and never initializes a root or fence', async () => {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store }); let mutations = 0;
  const update = store.update.bind(store), write = store.write.bind(store);
  store.update = async (path, change) => update(path, current => { const next = change(current); if (next !== current) mutations++; return next; });
  store.write = async (...args) => { mutations++; return write(...args); };
  assert.equal(await history.removeDeck('acct_absent', 'deck_foreign'), false);
  assert.equal(await store.read(accountDeckPath('acct_absent')), null); assert.equal(mutations, 0);
});


for (const operation of ['createDeck', 'updateDeck', 'removeDeck']) {
  for (const ack of ['undefined', 'falsy', 'null', 'stale', 'wrong-body', 'malformed']) {
    test(`N1 ACK ${operation} ${ack} cannot confirm a metadata operation`, async () => {
      const f = await n1Fixture({ envelope: false }), original = structuredClone(await f.store.read(f.path));
      const update = f.store.update.bind(f.store); let calls = 0;
      f.store.update = async (path, change) => {
        if (path !== f.path) return update(path, change);
        calls++; const next = await update(path, change);
        if (ack === 'undefined') return undefined; if (ack === 'falsy') return false; if (ack === 'null') return null;
        if (ack === 'stale') return original; if (ack === 'malformed') return { schemaVersion: 99 };
        return { ...next, [f.archived.deckId]: { ...next[f.archived.deckId], notes: 'WRONG ACK BODY' } };
      };
      await assert.rejects(n1WriterCalls[operation](f), { code: 'DECK_METADATA_UNCONFIRMED' });
      assert.equal(calls, 1); assert.equal(f.events.some(event => event.method === 'write' && event.path === f.path), false);
    });
  }
}


test('N1 capture patch timestamp before its initial metadata read await', async () => {
  const f = await n1Fixture({ envelope: false }), entered = n1Deferred(), release = n1Deferred(); let clock = 10, gated = false;
  f.history.now = () => clock;
  const read = f.store.read.bind(f.store);
  f.store.read = async path => { if (!gated && path === f.path) { gated = true; entered.resolve(); await release.promise; } return read(path); };
  const pending = f.history.updateDeck(f.accountId, f.live.deckId, { notes: 'captured' });
  await entered.promise; clock = 99; release.resolve(); assert.equal((await pending).updatedAt, 10);
});


for (const operation of Object.keys(n1WriterCalls)) test(`N1 ACK ${operation} requires its callback to compute the receipt`, async () => {
  const f = await n1Fixture({ envelope: false }); const update = f.store.update.bind(f.store);
  f.store.update = async (path, change) => path === f.path ? (operation.includes('purge') || operation === 'deleteAccount' ? null : f.store.read(path)) : update(path, change);
  await assert.rejects(n1WriterCalls[operation](f), { code: 'DECK_METADATA_UNCONFIRMED' });
});
for (const operation of ['purgeDeletionTarget', 'deleteAccount']) test(`N1 ACK ${operation} rejects a valid unrelated metadata body before personal purge`, async () => {
  const f = await n1Fixture({ envelope: false }), update = f.store.update.bind(f.store);
  const protectedRows = structuredClone(f.store.values);
  f.store.update = async (path, change) => { const result = await update(path, change); return path === f.path ? { deck_other: n1Row('deck_other') } : result; };
  await assert.rejects(n1WriterCalls[operation](f), { code: 'DECK_METADATA_UNCONFIRMED' });
  for (const [path, value] of protectedRows) if (/\/(games|accounts|subjects)\//.test(path)) assert.deepEqual(await f.store.read(path), value);
});
test('N1 ACK semantic maps may reorder keys but ordered arrays and literal row fields remain meaningful', async () => {
  const f = await n1Fixture({ envelope: false }), update = f.store.update.bind(f.store);
  f.store.update = async (path, change) => { const result = await update(path, change); return path === f.path
    ? Object.fromEntries(Object.entries(result).reverse().map(([key, value]) => [key, Object.fromEntries(Object.entries(value).reverse())])) : result; };
  const saved = await f.history.updateDeck(f.accountId, f.live.deckId, { notes: 'literal' }); assert.equal(saved.notes, 'literal');
});


for (const operation of ['updateDeck', 'removeDeck']) test(`N1 capture ${operation} rejects mutable nonstring targets before I/O or coercion`, async () => {
  const f = await n1Fixture({ envelope: false }); let coercions = 0, reads = 0;
  const read = f.store.read.bind(f.store); f.store.read = async path => { if (path === f.path) reads++; return read(path); };
  const target = { [Symbol.toPrimitive]() { coercions++; return f.live.deckId; } };
  await assert.rejects(operation === 'updateDeck' ? f.history.updateDeck(f.accountId, target, { notes: 'wrong' })
    : f.history.removeDeck(f.accountId, target), /Deck is invalid/);
  assert.equal(coercions, 0); assert.equal(reads, 0);
});
