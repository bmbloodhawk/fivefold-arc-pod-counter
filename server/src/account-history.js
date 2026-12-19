import { VersionedAccountDeckStore, accountDeckPath, classifyAccountDeckRoot, detachAccountDeckData, encodeLegacyDeckRows } from './account-deck-store.js';
import { recordedAward, studioRewardStatus } from './studio-reward-evidence.js';
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from 'node:util';
import { beginReadInvalidation } from './pending-read.js';
import { chooseMatchMoment, RECENT_ACCOLADE_LIMIT } from "./match-moments.js";
import { preservePersonalMoment } from './personal-moment-values.js';
import { APPEARANCE_ACHIEVEMENTS, DEEP_NIGHT_ACHIEVEMENT, NIGHT_SHIFT_ID, NIGHT_WATCH_REWARD, NIGHT_WATCH_SKIN_ID, nextAppearanceAchievement, PRISMATIC_CONFLUENCE_SKIN_ID, PRISMATIC_PATH_ACHIEVEMENT, PRISMATIC_PREREQUISITES } from "./appearance-milestones.js";
import { appearanceCommanderGames, legacyAppearanceGames } from './appearance-history-recovery.js';
import { childQueryRequest, childQueryResult, childCompare } from './database-child-query.js';
import { ownedGame, ownedGamePage } from './owned-game-history.js';
import { ownedDeck, ownedDeckPage } from './owned-deck-history.js';
import { databaseKeyCompare, keyPageRequest, keyPageResult } from './database-key-page.js';
import { EXPLORATION_COMMISSION, beginExplorationCommission, advanceExplorationCommission, explorationCommissionProgress } from './exploration-commission.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { nearbyAreaQueryRequest, nearbyAreaQueryResult } from './database-nearby-query.js';
import { NearbyProfiles } from './community-nearby-profiles.js';
import { PublicIntroductions } from './public-introductions.js';
import { PlayingNow } from './playing-now.js';
import { NearbyPlayerReports } from './community-nearby-player-reports.js';
import { PublicIntroductionReports } from './public-introduction-reports.js';

const accountPath = (accountId) => `account-history/accounts/${encodeURIComponent(accountId)}.json`;
const gamesPath = (accountId) => `account-history/games/${encodeURIComponent(accountId)}.json`;
const decksPath = accountDeckPath;
const progressPath = (accountId) => `account-history/verified-progress/${encodeURIComponent(accountId)}.json`;
const explorationEnrollmentPath = accountId => `account-history/exploration-enrollments/${encodeURIComponent(accountId)}.json`;
const completionClaimPath = (key) => `account-history/completion-claims/${key}.json`;
const AWARD_RULE_VERSION = 1;
const subjectKey = (subject) => createHash("sha256").update(String(subject)).digest("hex");
const deletionUnavailable = () => Object.assign(new Error('Account deletion could not be confirmed. Try again.'), { status: 503, code: 'ACCOUNT_DELETION_UNAVAILABLE' });
const deletionTarget = accountId => {
  if (typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId)) throw Object.assign(new Error('Invalid deletion target.'), { status: 400, code: 'ACCOUNT_DELETION_INPUT' });
};
const text = (value, max) => {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new TypeError("Text must be a string");
  const normalized = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!normalized || [...normalized].length > max || /[\p{Cc}\p{Cf}]/u.test(normalized)) throw new TypeError("Text is invalid");
  return normalized;
};
const normalizeDeckCommanderColors = (value, count) => {
  if (value === undefined) return Array.from({ length: count }, () => []);
  if (!Array.isArray(value) || value.length !== count || value.some(colors => !Array.isArray(colors) || colors.some(color => !["W", "U", "B", "R", "G"].includes(color)))) throw new TypeError("Commander colors are invalid");
  return value.map(colors => [...new Set(colors)]);
};

// Only the public list of v2 decks emulates native RTDB omission. H and owned export use literal rows.
function publicDeckRow(deck) {
  const row = { ...deck };
  for (const key of ['name', 'notes', 'favorite', 'archived']) {
    if (row[key] === null) delete row[key];
  }
  if (row.colors?.length === 0) delete row.colors;
  if (row.commanderColors) {
    const slots = row.commanderColors.map(colors => colors?.length ? colors : null);
    while (slots.length && slots.at(-1) === null) slots.pop();
    if (slots.length) row.commanderColors = slots;
    else delete row.commanderColors;
  }
  return row;
}

const COUNTER_TOTAL_KEYS = ["poison", "energy", "radiation", "commanderDamage"];
const UTC_DAY_MS = 86_400_000;

function verifiedCompletionDay(game) {
  if (game.completionVerified !== true || !Number.isFinite(game.completedAt)) return null;
  return Math.floor(game.completedAt / UTC_DAY_MS);
}
const LONG_TERM_TRACKS = [
  { id: 'chronicle', measure: 'Saved games', thresholds: [175, 225, 300, 400, 550, 700, 900, 1200, 1500, 2000], titles: ['Footnotes', 'Margins', 'Bound Volume', 'Archive Shelf', 'Grand Archive', 'Librarian', 'Living Record', 'Stonebound Ledger', 'Endless Chronicle', 'The Whole Library'], metric: ({ games }) => games.length },
  { id: 'crowns', measure: 'Recorded wins', thresholds: [75, 100, 150, 200, 300, 400, 500, 650, 800, 1000], titles: ['Crown Reserve', 'Crown Vault', 'Crown Hall', 'Crown Bearer', 'Crowned Path', 'Crown Treasury', 'Crown Dominion', 'Crown Regent', 'Crown Eternal', 'Thousand Crowns'], metric: ({ wins }) => wins.length },
  { id: 'deck-mastery', measure: 'Games with one saved deck', thresholds: [15, 25, 40, 60, 90, 125, 175, 250, 350, 500], titles: ['Trusted Hand', 'Well-Shuffled', 'Battle-Tested', 'Signature Spellbook', 'Veteran List', 'Seasoned Sleeve', 'Known Lines', 'Masterwork', 'Living Decklist', 'One With the Deck'], metric: ({ deckGames }) => Math.max(0, ...deckGames.values()) },
  { id: 'deck-victory', measure: 'Wins with one saved deck', thresholds: [5, 10, 20, 35, 55, 80, 120, 175, 250, 350], titles: ['First Trophy', 'Winning Hand', 'Proven Build', 'Pod Favorite', 'Reliable Closer', 'Victory Lap', 'Champion List', 'Hall of Wins', 'Crowned Commander', 'Unbeaten Legend'], metric: ({ deckWins }) => Math.max(0, ...deckWins.values()) },
  { id: 'resilience', measure: 'Games reaching 5 life or less', thresholds: [3, 5, 10, 20, 35, 55, 80, 120, 175, 250], titles: ['Close Call', 'Narrow Escape', 'Clinging On', 'Last Reserve', 'Refuse to Fall', 'Hard to Kill', 'Scarred Survivor', 'Against the Odds', 'Death Defied', 'Unbroken'], metric: ({ games }) => games.filter(game => game.achievementFacts?.lowestLife <= 5).length },
  {
    id: 'table-days',
    measure: 'Separate UTC dates with a verified finish',
    thresholds: [50, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350, 450, 500, 550, 600, 650, 750, 1000],
    titles: [
      'A Place at the Table', 'A Hundred Gatherings', 'Table Habit', 'The Standing Invitation',
      'Gathering Ground', 'Two Hundred Returns', 'Kept the Ritual', 'Common Ground',
      'Circle Keeper', 'Three Hundred Table Days', 'The Regulars’ Ledger', 'The Long Tradition',
      'The Open Circle', 'Five Hundred Gatherings', 'Hall of Gatherings', 'Lantern Keeper',
      'The Table Endures', 'Arc Through Seasons', 'A Thousand Table Days',
    ],
    metric: ({ completionDays }) => completionDays.size,
  },
  { id: 'endurance', measure: 'Games lasting at least one hour', thresholds: [3, 5, 10, 20, 35, 55, 80, 120, 175, 250], titles: ['After Hours', 'Long Evening', 'Patient Table', 'Night Shift', 'Marathon Pod', 'Midnight Ritual', 'Long Vigil', 'Endless Turn', 'Table Eternal', 'Timekeeper'], metric: ({ games }) => games.filter(game => game.achievementFacts?.durationMs >= 3_600_000).length },
];
const longTermDefinitions = () => LONG_TERM_TRACKS.flatMap((track) => track.thresholds.map((target, index) => ({ id: `long-${track.id}-${index + 1}`, track: track.id, title: track.titles[index], detail: `${track.measure}: ${target}.`, target, tier: index })));
const longTermContext = (games) => {
  const wins = games.filter(game => game.won); const deckGames = new Map(); const deckWins = new Map();
  games.filter(game => game.deckId).forEach(game => deckGames.set(game.deckId, (deckGames.get(game.deckId) || 0) + 1));
  wins.filter(game => game.deckId).forEach(game => deckWins.set(game.deckId, (deckWins.get(game.deckId) || 0) + 1));
  const completionDays = new Map();
  for (const game of games) {
    const day = verifiedCompletionDay(game);
    if (day !== null) completionDays.set(day, (completionDays.get(day) || 0) + 1);
  }
  return { games, wins, deckGames, deckWins, completionDays };
};
const longTermRarity = (tier) => tier >= 8 ? 'legendary' : tier >= 6 ? 'epic' : tier >= 3 ? 'rare' : 'uncommon';
const longTermAward = ({ id, title, detail, tier }) => ({ id, title, detail, rarity: longTermRarity(tier) });
export const NIGHT_SHIFT_ACHIEVEMENT = Object.freeze(longTermAward(longTermDefinitions().find(item => item.id === NIGHT_SHIFT_ID)));
function trackMeasurement(track, context, triggeringGame) {
  if (!triggeringGame) return track.metric(context);
  switch (track.id) {
    case 'crowns': return triggeringGame.won ? context.wins.length : 0;
    case 'deck-mastery': return context.deckGames.get(triggeringGame.deckId) ?? 0;
    case 'deck-victory': return triggeringGame.won ? context.deckWins.get(triggeringGame.deckId) ?? 0 : 0;
    case 'resilience': return triggeringGame.achievementFacts?.lowestLife <= 5 ? track.metric(context) : 0;
    case 'endurance': return triggeringGame.achievementFacts?.durationMs >= 3_600_000 ? track.metric(context) : 0;
    case 'table-days': {
      const day = verifiedCompletionDay(triggeringGame);
      return day !== null && context.completionDays.get(day) === 1 ? track.metric(context) : 0;
    }
    default: return track.metric(context);
  }
}

const nextLongTermAchievement = ({ accountId, gameId, games, earnedIds, triggeringGame }) => {
  const context = longTermContext(games); const earned = new Set(earnedIds || []);
  const definitions = new Map(longTermDefinitions().map(item => [item.id, item]));
  const candidates = LONG_TERM_TRACKS.flatMap((track) => {
    const index = track.thresholds.findIndex((_, tier) => !earned.has(`long-${track.id}-${tier + 1}`));
    if (index < 0) return [];
    const measured = trackMeasurement(track, context, triggeringGame);
    return measured >= track.thresholds[index] ? [{ ...definitions.get(`long-${track.id}-${index + 1}`), measured }] : [];
  });
  const ordered = candidates.sort((a, b) => a.id.localeCompare(b.id));
  if (!ordered.length) return null;
  const choice = createHash('sha256').update(`${accountId}:${gameId}`).digest().readUInt32BE(0);
  return ordered[choice % ordered.length];
};
const counterTotalsFor = (game) => ({
  poison: game.counterTotals?.poison ?? game.poisonCounters ?? 0,
  energy: game.counterTotals?.energy ?? 0,
  radiation: game.counterTotals?.radiation ?? 0,
  commanderDamage: game.counterTotals?.commanderDamage ?? 0,
});
const lifetimeCounterTotals = (games) => Object.fromEntries(COUNTER_TOTAL_KEYS.map((key) => [key, games.reduce((total, game) => total + counterTotalsFor(game)[key], 0)]));
const achievementRarity = (id) => {
  if (new Set(['phoenix-turn', 'the-full-court', 'all-systems-go', 'flash-victory', 'the-long-goodbye', 'enduring-legend', 'mythic-run', 'color-wheel', 'wide-table', 'fifty-crowns', 'poisoned-legend', 'infinite-reserve', 'wasteland-legend', 'known-to-legends', 'library-burned', 'impossible-route', 'fountainhead', 'ninth-dose']).has(id)) return 'legendary';
  if (new Set(['one-life-to-live', 'overflowing-cup', 'one-more-before-bed', 'saga-at-the-table', 'legendary-welcome', 'toxic-tenacity', 'no-seat-left-behind', 'pod-pillar', 'unstoppable', 'armory', 'venom-veteran', 'living-battery', 'irradiated-veteran', 'legend-scarred', 'lost-in-the-stacks', 'last-chapter', 'alternate-reality', 'miracle-work', 'no-quiet-corner']).has(id)) return 'epic';
  if (new Set(['one-turn-wipeout', 'second-wind', 'last-breath', 'table-trilogy', 'deep-into-the-night', 'legend-collector', 'seasoned', 'hot-streak', 'trusted-blade', 'near-crown', 'ten-crowns', 'toxic-regular', 'grid-connected', 'glow-up', 'battle-scarred', 'second-lap', 'six-around', 'well-of-life', 'high-voltage', 'glowing-horizon', 'under-siege', 'seventh-crown']).has(id)) return 'rare';
  if (new Set(['half-the-story', 'one-is-plenty', 'full-pantry', 'back-at-the-table', 'still-here', 'run-it-back', 'dice-have-spoken', 'settling-in', 'commander-magnet', 'grand-audience', 'irradiated-victory', 'capacitor-discharge', 'round-robin', 'duelist', 'pod-victor', 'full-table', 'crowded-table', 'eightfold-assembly', 'table-regular', 'month-regular', 'first-dose', 'power-cell', 'fallout-shelter', 'marked', 'fivefold-circle', 'seven-wonders', 'fivefold-crown']).has(id)) return 'uncommon';
  return 'common';
};

const prismaticRequirements = new Map(PRISMATIC_PREREQUISITES.map(achievement => [achievement.id, achievement]));
export const COLOR_WHEEL_ACHIEVEMENT = Object.freeze({ ...prismaticRequirements.get('color-wheel'), rarity: achievementRarity('color-wheel') });
function prismaticRequirement(id, reached) {
  const { title, detail } = prismaticRequirements.get(id);
  return [id, title, detail, reached];
}
const playedEveryColor = colors => ['W', 'U', 'B', 'R', 'G'].every(color => colors.has(color));

const achievementsFor = ({ games, bestWinStreak, monthCount, playedColors, longTermAchievementIds = [], storedLegacyIds, listDefinitions = false }) => {
  const wins = games.filter(game => game.won);
  const tableSizes = new Set(games.map(game => game.tableSize));
  const deckGames = new Map(); games.filter(game => game.deckId).forEach(game => deckGames.set(game.deckId, (deckGames.get(game.deckId) || 0) + 1));
  const deckWins = new Set(wins.filter(game => game.deckId).map(game => game.deckId));
  const counters = lifetimeCounterTotals(games);
  const counterChain = (key, tiers) => tiers.map(([id, title, detail, target]) => [id, title, detail, counters[key] >= target]);
    const definitions = [
    ['half-the-story', 'Half the Story', 'Lost at least half your starting life during one tracked turn.', games.some(game => game.achievementFacts?.lostHalfLifeInOneTurn === 1)],
    ['one-turn-wipeout', 'One-Turn Wipeout', 'Lost all your starting life during one tracked turn.', games.some(game => game.achievementFacts?.lostAllLifeInOneTurn === 1)],
    ['lost-in-the-stacks', 'Lost in the Stacks', 'Were marked milled out in a saved game.', games.some(game => game.achievementFacts?.wasMilledOut === 1)],
    ['last-chapter', 'Last Chapter', 'Won after the final opponent was marked milled out.', games.some(game => game.won && game.achievementFacts?.wonByFinalMillOut === 1)],
    ['library-burned', 'Library Burned', 'Won a four-or-more-player game after two opponents were marked milled out.', games.some(game => game.won && game.tableSize >= 4 && game.achievementFacts?.millEliminations >= 2)],
    ['alternate-reality', 'Alternate Reality', 'Recorded a win with an alternate card win condition.', games.some(game => game.won && game.achievementFacts?.wonByDeclaredAlternateWin === 1)],
    ['impossible-route', 'Impossible Route', 'Recorded an alternate card win in a four-or-more-player game.', games.some(game => game.won && game.tableSize >= 4 && game.achievementFacts?.wonByDeclaredAlternateWin === 1)],
    ['hanging-by-a-thread', 'Hanging by a Thread', 'Reached 5 life or less in a saved game.', games.some(game => game.achievementFacts?.lowestLife >= 2 && game.achievementFacts.lowestLife <= 5)],
    ['one-is-plenty', 'One Is Plenty', 'Reached 1 life and recorded another action.', games.some(game => game.achievementFacts?.lowestLife === 1 && game.achievementFacts.actionsAfterLow >= 1)],
    ['second-wind', 'Second Wind', 'Recovered 10 life after reaching 5 life or less.', games.some(game => game.achievementFacts?.lowestLife <= 5 && game.achievementFacts.lifeGainedAfterLow >= 10)],
    ['phoenix-turn', 'Phoenix Turn', 'Won after recovering 15 life from 1 life.', games.some(game => game.won && game.achievementFacts?.lowestLife === 1 && game.achievementFacts.lifeGainedAfterLow >= 15)],
    ['last-breath', 'Last Breath', 'Won after reaching 5 life or less.', games.some(game => game.won && game.achievementFacts?.lowestLife <= 5)],
    ['one-life-to-live', 'One Life to Live', 'Won after reaching 1 life.', games.some(game => game.won && game.achievementFacts?.lowestLife === 1)],
    ['full-pantry', 'Full Pantry', 'Gained 25 life in one saved game.', games.some(game => game.achievementFacts?.lifeGained >= 25)],
    ['well-of-life', 'Well of Life', 'Gained 50 life in one saved game.', games.some(game => game.achievementFacts?.lifeGained >= 50)],
    ['overflowing-cup', 'Overflowing Cup', 'Gained 75 life in one saved game.', games.some(game => game.achievementFacts?.lifeGained >= 75)],
    ['fountainhead', 'Fountainhead', 'Gained 150 life in one saved game.', games.some(game => game.achievementFacts?.lifeGained >= 150)],
    ['miracle-work', 'Miracle Work', 'Won after recovering 25 life from 5 life or less.', games.some(game => game.won && game.achievementFacts?.lowestLife <= 5 && game.achievementFacts?.lifeGainedAfterLow >= 25)],
    ['back-at-the-table', 'Back at the Table', 'Reclaimed your seat and recorded three more actions.', games.some(game => game.achievementFacts?.reclaimedDuringGame === 1 && game.achievementFacts.actionsAfterReclaim >= 3)],
    ['still-here', 'Still Here', 'Reclaimed your seat and completed two more recorded turns.', games.some(game => game.achievementFacts?.reclaimedDuringGame === 1 && game.achievementFacts.turnsAfterReclaim >= 2)],
    ['run-it-back', 'Run It Back', 'Completed a second game at the same table.', games.some(game => game.achievementFacts?.tableGameNumber >= 2)],
    ['table-trilogy', 'Table Trilogy', 'Completed a third game at the same table.', games.some(game => game.achievementFacts?.tableGameNumber >= 3)],
    ['one-more-before-bed', 'One More Before Bed', 'Completed a fifth game at the same table.', games.some(game => game.achievementFacts?.tableGameNumber >= 5)],
    ['dice-have-spoken', 'The Dice Have Spoken', 'Completed a game after the table used the local d20 roll-off.', games.some(game => game.achievementFacts?.usedLocalD20 === 1)],
    ['settling-in', 'Settling In', 'Completed a game lasting at least one hour.', games.some(game => game.achievementFacts?.durationMs >= 3_600_000)],
    ['commander-magnet', 'Commander Magnet', 'Received 10 commander damage from one commander.', games.some(game => game.achievementFacts?.largestCommanderDamage >= 10)],
    ['grand-audience', 'Grand Audience', 'Received 18 commander damage in one saved game.', games.some(game => game.counterTotals?.commanderDamage >= 18)],
    ['legend-collector', 'Legend Collector', 'Received commander damage from three opposing commanders in one saved game.', games.some(game => game.achievementFacts?.commanderSourcesHit >= 3)],
    ['under-siege', 'Under Siege', 'Received 10 damage from every opposing commander in a four-or-more-player game.', games.some(game => game.achievementFacts?.everyOpponentCommanderAt10 === 1)],
    ['no-quiet-corner', 'No Quiet Corner', 'Won after receiving 10 damage from every opposing commander in a four-or-more-player game.', games.some(game => game.won && game.achievementFacts?.everyOpponentCommanderAt10 === 1)],
    ['the-full-court', 'The Full Court', 'Won after receiving 18 damage from every opposing commander in a four-or-more-player game.', games.some(game => game.won && game.achievementFacts?.everyOpponentCommanderAt18 === 1)],
    ['legendary-welcome', 'Legendary Welcome', 'Received commander damage from four opposing commanders in one saved game.', games.some(game => game.achievementFacts?.commanderSourcesHit >= 4)],
    ['toxic-tenacity', 'Toxic Tenacity', 'Won after receiving at least 8 poison in one saved game.', games.some(game => game.won && game.counterTotals?.poison >= 8)],
    ['ninth-dose', 'Ninth Dose', 'Won after receiving 9 poison in one saved game.', games.some(game => game.won && game.counterTotals?.poison >= 9)],
    ['irradiated-victory', 'Irradiated Victory', 'Won after receiving at least 10 radiation in one saved game.', games.some(game => game.won && game.counterTotals?.radiation >= 10)],
    ['glowing-horizon', 'Glowing Horizon', 'Received 25 radiation in one saved game.', games.some(game => game.counterTotals?.radiation >= 25)],
    ['capacitor-discharge', 'Capacitor Discharge', 'Gained 20 energy in one saved game.', games.some(game => game.counterTotals?.energy >= 20)],
    ['high-voltage', 'High Voltage', 'Gained 50 energy in one saved game.', games.some(game => game.counterTotals?.energy >= 50)],
    ['all-systems-go', 'All Systems Go', 'Tracked poison, energy, radiation, and commander damage in one saved game.', games.some(game => game.counterTotals?.poison > 0 && game.counterTotals?.energy > 0 && game.counterTotals?.radiation > 0 && game.counterTotals?.commanderDamage > 0)],
    ['round-robin', 'Round Robin', 'Every player took at least two recorded turns in a four-player game.', games.some(game => game.achievementFacts?.playerCountAtStart >= 4 && game.achievementFacts.everyStarterTwoTurns === 1)],
    ['second-lap', 'Second Lap', 'Every player took at least three recorded turns in a four-player game.', games.some(game => game.achievementFacts?.playerCountAtStart >= 4 && game.achievementFacts.everyStarterThreeTurns === 1)],
    ['six-around', 'Six Around', 'Every player took at least two recorded turns in a six-player game.', games.some(game => game.achievementFacts?.playerCountAtStart >= 6 && game.achievementFacts.everyStarterTwoTurns === 1)],
    ['no-seat-left-behind', 'No Seat Left Behind', 'Every player took at least three recorded turns in a six-player game.', games.some(game => game.achievementFacts?.playerCountAtStart >= 6 && game.achievementFacts.everyStarterThreeTurns === 1)],
    ['flash-victory', 'Flash Victory', 'Completed a Commander game in five table turns or fewer.', games.some(game => {
      const facts = game.achievementFacts;
      return facts?.tableTurnNumber > 0 && facts.tableTurnNumber <= 5
        && (game.completionVerified !== true || facts.handoffCount > 0);
    })],
    [DEEP_NIGHT_ACHIEVEMENT.id, DEEP_NIGHT_ACHIEVEMENT.title, DEEP_NIGHT_ACHIEVEMENT.detail, games.some(game => game.achievementFacts?.tableTurnNumber >= 20)],
    ['saga-at-the-table', 'Saga at the Table', 'Completed a four-player-or-larger Commander game that reached 25 table turns.', games.some(game => game.tableSize >= 4 && game.achievementFacts?.tableTurnNumber >= 25)],
    ['the-long-goodbye', 'The Long Goodbye', 'Completed a four-player-or-larger Commander game that reached 30 table turns.', games.some(game => game.tableSize >= 4 && game.achievementFacts?.tableTurnNumber >= 30)],
    ['account-awakened', 'Account Awakened', 'Created your Fivefold Arc profile.', true],
    ['first-chronicle', 'First Chronicle', 'Saved your first completed game.', games.length >= 1],
    ['first-crown', 'First Crown', 'Recorded your first victory.', wins.length >= 1],
    ['duelist', 'Duelist', 'Won a two-player game.', wins.some(game => game.tableSize === 2)],
    ['pod-victor', 'Pod Victor', 'Won a game with four or more players.', wins.some(game => game.tableSize >= 4)],
    ['fivefold-crown', 'Fivefold Crown', 'Won a five-player game.', wins.some(game => game.tableSize === 5)],
    ['full-table', 'Full Table', 'Won a game with six or more players.', wins.some(game => game.tableSize >= 6)],
    ['seventh-crown', 'Seventh Crown', 'Won a seven-player game.', wins.some(game => game.tableSize === 7)],
    ['duo-queue', 'Duo Queue', 'Completed a two-player game.', games.some(game => game.tableSize === 2)],
    ['fourfold-arc', 'Fourfold Arc', 'Completed a four-player game.', games.some(game => game.tableSize === 4)],
    ['fivefold-circle', 'Fivefold Circle', 'Completed a five-player game.', games.some(game => game.tableSize === 5)],
    ['crowded-table', 'Crowded Table', 'Completed a six-player game.', games.some(game => game.tableSize === 6)],
    ['seven-wonders', 'Seven Wonders', 'Completed a seven-player game.', games.some(game => game.tableSize === 7)],
    ['eightfold-assembly', 'Eightfold Assembly', 'Completed an eight-player game.', games.some(game => game.tableSize === 8)],
    ['table-regular', 'Table Regular', 'Saved five completed games.', games.length >= 5],
    prismaticRequirement('seasoned', games.length >= 25),
    ['pod-pillar', 'Pod Pillar', 'Saved seventy-five completed games.', games.length >= 75],
    ['enduring-legend', 'Enduring Legend', 'Saved one hundred fifty completed games.', games.length >= 150],
    ['hot-streak', 'Hot Streak', 'Won three games in a row.', bestWinStreak >= 3],
    ['unstoppable', 'Unstoppable', 'Won five games in a row.', bestWinStreak >= 5],
    ['mythic-run', 'Mythic Run', 'Won eight games in a row.', bestWinStreak >= 8],
    prismaticRequirement('trusted-blade', [...deckGames.values()].some(count => count >= 10)),
    prismaticRequirement('armory', deckWins.size >= 3),
    prismaticRequirement('color-wheel', playedEveryColor(playedColors)),
    ['wide-table', 'Many Hands, One Table', 'Completed games at every table size from two through eight.', [2, 3, 4, 5, 6, 7, 8].every(size => tableSizes.has(size))],
    ['month-regular', 'Monthly Ritual', 'Saved three games in one month.', monthCount >= 3],
    ['near-crown', 'Near Crown', 'Recorded second place five times.', games.filter(game => game.place === 2).length >= 5],
    prismaticRequirement('ten-crowns', wins.length >= 10),
    ['fifty-crowns', 'Fifty Crowns', 'Recorded fifty victories.', wins.length >= 50],
    ...counterChain('poison', [
      ['first-dose', 'First Dose', 'Received 25 poison counters across saved games.', 25],
      ['toxic-regular', 'Toxic Regular', 'Received 100 poison counters across saved games.', 100],
      ['venom-veteran', 'Venom Veteran', 'Received 400 poison counters across saved games.', 400],
      ['poisoned-legend', 'Poisoned Legend', 'Received 1,000 poison counters across saved games.', 1000],
    ]),
    ...counterChain('energy', [
      ['power-cell', 'Power Cell', 'Gained 25 energy across saved games.', 25],
      ['grid-connected', 'Grid Connected', 'Gained 100 energy across saved games.', 100],
      ['living-battery', 'Living Battery', 'Gained 400 energy across saved games.', 400],
      ['infinite-reserve', 'Infinite Reserve', 'Gained 1,000 energy across saved games.', 1000],
    ]),
    ...counterChain('radiation', [
      ['fallout-shelter', 'Fallout Shelter', 'Received 25 radiation across saved games.', 25],
      ['glow-up', 'Glow Up', 'Received 100 radiation across saved games.', 100],
      ['irradiated-veteran', 'Irradiated Veteran', 'Received 400 radiation across saved games.', 400],
      ['wasteland-legend', 'Wasteland Legend', 'Received 1,000 radiation across saved games.', 1000],
    ]),
    ...counterChain('commanderDamage', [
      ['marked', 'Marked', 'Received 50 commander damage across saved games.', 50],
      ['battle-scarred', 'Battle-Scarred', 'Received 200 commander damage across saved games.', 200],
      ['legend-scarred', 'Legend-Scarred', 'Received 500 commander damage across saved games.', 500],
      ['known-to-legends', 'Known to the Legends', 'Received 1,000 commander damage across saved games.', 1000],
    ]),
  ];
  const legacy = definitions.filter(([id, , , reached]) => listDefinitions || (storedLegacyIds ? storedLegacyIds.has(id) : reached)).map(([id, title, detail]) => ({ id, title, detail, rarity: achievementRarity(id) }));
  const longTerm = longTermDefinitions().filter(item => longTermAchievementIds.includes(item.id)).map(longTermAward);
  const appearance = Object.values(APPEARANCE_ACHIEVEMENTS).filter(item => listDefinitions || storedLegacyIds?.has(item.id));
  return [...legacy, ...longTerm, ...appearance];
};

// Studio gets existing game-defined achievement IDs and labels from this protected catalog.
export const studioAchievementCatalog = Object.freeze(achievementsFor({
  games: [], playedColors: new Set(), monthCount: 0, bestWinStreak: 0,
  listDefinitions: true, longTermAchievementIds: longTermDefinitions().map(item => item.id),
}).concat(PRISMATIC_PATH_ACHIEVEMENT).sort((a, b) => a.title.localeCompare(b.title)).concat(EXPLORATION_COMMISSION).map(Object.freeze));

function legacyDeckColors(games, decks) {
  const usedDecks = new Set(games.map(game => game.deckId).filter(Boolean));
  return decks.filter(deck => usedDecks.has(deck.deckId)).flatMap(deck => deck.colors || []);
}

function gamesInCurrentMonth(games, now) {
  const month = new Date(now);
  return games.filter(game => {
    const saved = new Date(game.savedAt);
    return saved.getFullYear() === month.getFullYear() && saved.getMonth() === month.getMonth();
  });
}

function rewardInputs(games, now, playedColors, verified = false) {
  const timestamp = game => game.completedAt ?? game.savedAt;
  let bestWinStreak = 0;
  let streak = 0;
  for (const game of [...games].sort((a, b) => timestamp(a) - timestamp(b))) {
    streak = game.won ? streak + 1 : 0;
    bestWinStreak = Math.max(bestWinStreak, streak);
  }
  let monthCount = gamesInCurrentMonth(games, now).length;
  if (verified) {
    // Evaluate the month of this save in UTC. The award stays earned afterward.
    const month = new Date(now).toISOString().slice(0, 7);
    monthCount = games.filter(game => Number.isFinite(game.savedAt) && new Date(game.savedAt).toISOString().slice(0, 7) === month).length;
  }
  return { games, bestWinStreak, monthCount, playedColors: new Set(playedColors) };
}

function initialProgress(games, decks, now) {
  const legacyColors = [...new Set(legacyDeckColors(games, decks))];
  const existing = achievementsFor(rewardInputs(games, now, legacyColors));
  return {
    legacyColors,
    awards: Object.fromEntries(existing.map(award => [award.id, { historical: true, earnedAt: now }])),
    games: {},
  };
}

function gameForProfile(game) {
  if (!Object.hasOwn(game, 'prismaticRuleVersion') && !Object.hasOwn(game, 'personalMoment')) return game;
  const { prismaticRuleVersion, ...fields } = game;
  if (game.personalMoment) fields.personalMoment = { ...game.personalMoment };
  return fields;
}

function awardsAfterGameRemoval(awards, gameId) {
  const retained = { ...awards };
  for (const [id, evidence] of Object.entries(retained)) {
    if (evidence?.gameId !== gameId) continue;
    if (recordedAward(evidence)) {
      retained[id] = {
        evidenceRemoved: true,
        ...(Number.isFinite(evidence.earnedAt) ? { earnedAt: evidence.earnedAt } : {}),
        ...(id === NIGHT_SHIFT_ID && Object.hasOwn(evidence, "nightWatchRuleVersion") ? { nightWatchRuleVersion: 2 } : {}),
        ...(evidence.recoveryRunId ? { recoveryRunId: evidence.recoveryRunId } : {}),
      };
    } else {
      // An incomplete record cannot become an earned award by losing its source.
      delete retained[id];
    }
  }
  return retained;
}

function completedPrismaticPath(awards) {
  return PRISMATIC_PREREQUISITES.every(({ id }) => recordedAward(awards?.[id]));
}

function hasSkinGrant(account, skinId) {
  return Array.isArray(account.skinEntitlements) && account.skinEntitlements.some(grant =>
    grant?.skinId === skinId && ['grant', 'payment', 'achievement'].includes(grant.source) && Number.isFinite(grant.grantedAt));
}

// Before Night Watch required two achievements, any recorded Night Shift earned it.
function nightWatchAccess(account, awards) {
  const legacyShift = Array.isArray(account.longTermAchievementIds) && account.longTermAchievementIds.includes(NIGHT_SHIFT_ID);
  const shift = awards?.[NIGHT_SHIFT_ID];
  const earnedShift = recordedAward(shift);
  const previousOwner = (earnedShift && !Object.hasOwn(shift, "nightWatchRuleVersion"))
    || (legacyShift && !Object.hasOwn(account, "nightWatchRuleVersion")) || hasSkinGrant(account, NIGHT_WATCH_SKIN_ID);
  if (previousOwner) return 'owned';
  return (earnedShift || legacyShift) && recordedAward(awards?.[DEEP_NIGHT_ACHIEVEMENT.id]) ? 'earned' : null;
}

function recentAccolades(games) {
  return [...games].reverse().sort((a, b) => b.savedAt - a.savedAt)
    .map(game => game.accoladeId).filter(Boolean).slice(0, RECENT_ACCOLADE_LIMIT);
}

function longTermIds(account, progress) {
  return [...new Set([
    ...(Array.isArray(account.longTermAchievementIds) ? account.longTermAchievementIds : []),
    ...Object.keys(progress?.awards || {}).filter(id => id.startsWith("long-") && (id !== NIGHT_SHIFT_ID || recordedAward(progress.awards[id]))),
  ])];
}

export class MemoryAccountHistoryStore {
  constructor() { this.values = new Map(); }
  async read(path) {
    if (this.values.has(path)) return this.values.get(path) ?? null;
    const parts = path.replace(/\.json$/, '').split('/');
    for (let count = parts.length - 1; count > 0; count--) {
      const parent = parts.slice(0, count).join('/') + '.json';
      if (this.values.has(parent)) return parts.slice(count).reduce((value, key) => value?.[key], this.values.get(parent)) ?? null;
    }
    return null;
  }
  async write(path, value) {
    const parts = path.replace(/\.json$/, '').split('/');
    for (let count = parts.length - 1; count > 0; count--) {
      const parentPath = parts.slice(0, count).join('/') + '.json'; if (!this.values.has(parentPath)) continue;
      const parent = structuredClone(this.values.get(parentPath) ?? {}); let cursor = parent;
      for (const key of parts.slice(count, -1)) cursor = cursor[key] ??= {};
      if (value === null) delete cursor[parts.at(-1)]; else cursor[parts.at(-1)] = value;
      this.values.set(parentPath, parent); return;
    }
    this.values.set(path, value);
  }
  async page(path, options) {
    const request = keyPageRequest(path, options), sign = request.direction === 'asc' ? 1 : -1;
    const children = { ...await this.read(path) };
    // Individual leaf writes in this in-memory store also belong to parent pages.
    const prefix = path.slice(0, -5) + '/';
    for (const [key, value] of this.values) if (key.startsWith(prefix) && /^[^/]+\.json$/.test(key.slice(prefix.length))) {
      if (value !== null) children[key.slice(prefix.length, -5)] = value;
    }
    const rows = Object.entries(children)
      .filter(([key]) => request.cursor === null || sign * databaseKeyCompare(key, request.cursor) >= 0)
      .sort(([left], [right]) => sign * databaseKeyCompare(left, right)).slice(0, request.maximumEntries);
    return keyPageResult(Object.fromEntries(rows), request);
  }
  async readShallow(path) {
    const value = await this.read(path);
    return value && typeof value === 'object' ? Array.isArray(value) ? value.map(() => true) : Object.fromEntries(Object.keys(value).map(key => [key, true])) : value;
  }
  async queryChildren(path, options) {
    const request = childQueryRequest(path, options); let rows = Object.entries(await this.read(path) ?? {});
    if (request.orderBy === 'gameId') rows = rows.filter(([, row]) => row?.gameId === request.equalTo).slice(0, request.limit);
    else {
      const point = ([key, row]) => ({ key, value: row?.completedAt ?? null });
      rows = rows.filter(([, row]) => row && (row.completedAt == null || ['number', 'boolean'].includes(typeof row.completedAt)) && !(row.completedAt > 8_640_000_000_000_000))
        .filter(row => request.boundary === null || (request.boundary.inclusive ? childCompare(point(row), request.boundary) <= 0 : childCompare(point(row), request.boundary) < 0))
        .sort((left, right) => -childCompare(point(left), point(right))).slice(0, request.limit);
    }
    return childQueryResult(Object.fromEntries(rows), request);
  }
  async queryNearbyArea(path, areaId) {
    const request = nearbyAreaQueryRequest(path, areaId), prefix = path.replace(/\.json$/, '/');
    // This fixture store keeps individually written leaves. Gather only this
    // canonical collection; do not turn ordinary reads into collection scans.
    const rows = { ...await this.read(path) };
    for (const [key, value] of this.values) if (key.startsWith(prefix) && /^[^/]+\.json$/.test(key.slice(prefix.length))) {
      rows[key.slice(prefix.length, -5)] = value;
    }
    const selected = Object.entries(rows).filter(([, row]) => row?.browseAreaId === areaId)
      .sort(([a], [b]) => databaseKeyCompare(a, b)).slice(0, 50);
    return nearbyAreaQueryResult(Object.fromEntries(selected), request);
  }
  async update(path, change, { beforeWrite } = {}) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = this.values.get(path) ?? null, next = change(current);
      if (next === current) return current;
      if (beforeWrite) {
        await beforeWrite();
        if ((this.values.get(path) ?? null) !== current) continue;
      }
      this.values.set(path, next);
      return next;
    }
    throw Object.assign(new Error("Your history changed while saving. Try again."), { code: 'HISTORY_BUSY' });
  }
}

// This works with the existing server-only Firebase client, whose read/write
// methods use service-account credentials and never expose them to a phone.
export function accountHistoryStoreForEnvironment(store, appEnv) {
  if (appEnv !== "staging") return store;
  // Staging can use the existing Firebase connection without sharing profile data.
  return {
    read: path => store.read("staging/" + path),
    readShallow: path => store.readShallow("staging/" + path),
    queryChildren: (path, options) => store.queryChildren("staging/" + path, options),
    queryNearbyArea: (path, areaId) => store.queryNearbyArea("staging/" + path, areaId),
    page: (path, options) => store.page("staging/" + path, options),
    write: (path, value) => store.write("staging/" + path, value),
    update: (path, change, options) => store.update("staging/" + path, change, options),
  };
}

export class AccountHistory {
  #versionedDecks;
  constructor({ store, now = () => Date.now(), createId = () => randomUUID(), versionedDecks = false } = {}) {
    if (!store?.read || !store?.write || !store?.update) throw new TypeError("Account history requires storage with conditional updates");
    this.store = store; this.now = now; this.createId = createId;
    if (versionedDecks === true) this.#versionedDecks = new VersionedAccountDeckStore({ store });
  }

  async #deckRoot(accountId) {
    if (this.#versionedDecks) return this.#versionedDecks.read(accountId);
    return classifyAccountDeckRoot(await this.store.read(decksPath(accountId)), accountId);
  }

  async #deckRows(accountId) {
    return (await this.#deckRoot(accountId)).decks;
  }

  // The canonical lifecycle must bind the original target before an envelope deletion can start.
  async #legacyDeletionRows(accountId) {
    const current = await this.#deckRoot(accountId);
    if (this.#versionedDecks && current.format !== 'legacy') {
      throw Object.assign(new Error('Deck deletion requires the account lifecycle.'), { code: 'DECK_LIFECYCLE_UNAVAILABLE', status: 503 });
    }
    return current.decks;
  }

  async #legacyDeckChange(accountId, change) {
    const path = decksPath(accountId); let computed = false, expected;
    const result = await this.store.update(path, raw => {
      const current = classifyAccountDeckRoot(raw, accountId);
      if (current.format !== 'legacy') throw Object.assign(new Error('Envelope deck mutations are not enabled.'),
        { code: 'DECK_ENVELOPE_WRITE_UNAVAILABLE', status: 503 });
      const next = change(current.decks);
      const candidate = next === false ? raw : encodeLegacyDeckRows(next);
      // Validate/detach the exact candidate before storage or ACK comparison can touch it.
      expected = candidate === null ? null : classifyAccountDeckRoot(candidate, accountId);
      computed = true;
      return candidate;
    });
    // The existing native adapter returns its acknowledged candidate, including null for purge.
    // Undefined/false, a normal read, or an empty map in place of null are not operation receipts.
    let acknowledged;
    try { acknowledged = result === null ? null : classifyAccountDeckRoot(result, accountId); } catch { /* unconfirmed below */ }
    if (!computed || !isDeepStrictEqual(acknowledged, expected)) {
      throw Object.assign(new Error('The deck metadata operation was not confirmed.'), { code: 'DECK_METADATA_UNCONFIRMED', status: 503 });
    }
  }

  async ensureAccount(providerSubject) {
    if (typeof providerSubject !== "string" || !providerSubject) throw new TypeError("Account subject is required");
    const key = subjectKey(providerSubject); const mappingPath = `account-history/subjects/${key}.json`;
    const existing = await this.store.read(mappingPath);
    if (existing?.accountId) return existing.accountId;
    const accountId = `acct_${this.createId()}`;
    await this.store.write(accountPath(accountId), { accountId, createdAt: this.now(), consentVersion: null });
    const mapping = await this.store.update(mappingPath, current => current || { accountId });
    if (mapping.accountId !== accountId) await this.store.write(accountPath(accountId), null);
    return mapping.accountId;
  }

  async existingAccount(providerSubject) {
    if (typeof providerSubject !== "string" || !providerSubject) throw new TypeError("Account subject is required");
    return (await this.store.read(`account-history/subjects/${subjectKey(providerSubject)}.json`))?.accountId || null;
  }

  // Read-only availability: native storage reads only top-level shape and the
  // closure leaf. Legacy in-process adapters keep their existing read contract.
  async isAccountAvailable(accountId) {
    if (typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId)) return false;
    const shallow = typeof this.store.readShallow === 'function';
    const [account, progress] = await Promise.all([
      this.store.read(accountPath(accountId)), shallow ? this.store.readShallow(progressPath(accountId)) : this.store.read(progressPath(accountId)),
    ]);
    const plain = value => value && typeof value === 'object' && !Array.isArray(value)
      && [Object.prototype, null].includes(Object.getPrototypeOf(value));
    if (!plain(account) || account.accountId !== accountId || progress != null && !plain(progress)) return false;
    if (progress == null || !Object.hasOwn(progress, 'closed')) return true;
    return (shallow ? await this.store.read(progressPath(accountId).replace(/\.json$/, '/closed.json')) : progress.closed) === false;
  }

  // Internal owned evidence: bounded indexed collections plus checked leaves.
  async ownedVerifiedGamePage(accountId, input) { return ownedGamePage(this.store, accountId, input); }
  async ownedVerifiedGame(accountId, gameId) { return ownedGame(this.store, accountId, gameId); }
  async ownedDeckNotePage(accountId, input) { return ownedDeckPage(this.store, accountId, input); }
  async ownedDeckNote(accountId, deckId) { return ownedDeck(this.store, accountId, deckId); }

  async skinAccess(accountId) {
    const account = (await this.store.read(accountPath(accountId))) || { accountId };
    const grants = Array.isArray(account.skinEntitlements) ? account.skinEntitlements : [];
    const history = await this.summary(accountId);
    return { accountId, grants, achievementIds: history.achievements.map(item => item.id) };
  }

  async startExplorationCommission(accountId, timeZone) {
    const now = this.now();
    const requested = beginExplorationCommission(timeZone, now);
    const [account, progress] = await Promise.all([this.store.read(accountPath(accountId)), this.store.read(progressPath(accountId))]);
    if (!account || progress?.closed) throw Object.assign(new Error('This profile is unavailable'), {status: 409, code: 'PROFILE_UNAVAILABLE'});
    if (progress?.explorationCommission) return explorationCommissionProgress(progress.explorationCommission);
    // Enrollment must not initialize or date any existing achievement evidence.
    // A separate immutable enrollment also avoids races with older account
    // preference writers. Game credit and awards commit in verified progress.
    const stored = await this.store.update(explorationEnrollmentPath(accountId), current => {
      if (current?.closed) throw Object.assign(new Error('This profile is unavailable'), {status: 409, code: 'PROFILE_UNAVAILABLE'});
      return current || requested;
    });
    const latest = await this.store.read(progressPath(accountId));
    if (latest?.closed) throw Object.assign(new Error('This profile is unavailable'), {status: 409, code: 'PROFILE_UNAVAILABLE'});
    return explorationCommissionProgress(latest?.explorationCommission || stored);
  }

  async earnedSkinAwards(accountId, achievementIds) {
    const [account, storedProgress] = await Promise.all([
      this.store.read(accountPath(accountId)), this.store.read(progressPath(accountId)),
    ]);
    if (!account || storedProgress?.closed) return {};
    const seen = new Set(Array.isArray(account.seenAchievementIds) ? account.seenAchievementIds : []);
    const olderEarned = new Set(longTermIds(account));
    let progress = storedProgress;
    if (!progress && achievementIds.some(id => prismaticRequirements.has(id) || id === PRISMATIC_PATH_ACHIEVEMENT.id
      || id === NIGHT_WATCH_REWARD.id || id === DEEP_NIGHT_ACHIEVEMENT.id)) {
      // Pre-ledger achievements used saved games and the decks actually attached to them.
      const [games, decks] = await Promise.all([
        this.store.read(gamesPath(accountId)), this.#deckRows(accountId),
      ]);
      progress = initialProgress(Object.values(games || {}), Object.values(decks || {}), this.now());
    }
    const states = {};
    for (const id of achievementIds) {
      if (id === NIGHT_WATCH_REWARD.id) {
        const access = nightWatchAccess(account, progress?.awards);
        if (access === 'owned') states[id] = 'unlocked';
        if (access === 'earned') states[id] = seen.has(NIGHT_SHIFT_ID) && seen.has(DEEP_NIGHT_ACHIEVEMENT.id) ? 'unlocked' : 'new';
      } else if (id === PRISMATIC_PATH_ACHIEVEMENT.id) {
        // Hosted rewards debuted with the full path. Earlier Color Wheel awards count as one step.
        if (hasSkinGrant(account, PRISMATIC_CONFLUENCE_SKIN_ID)) states[id] = 'unlocked';
        else if (completedPrismaticPath(progress?.awards)) states[id] = seen.has(id) ? 'unlocked' : 'new';
      } else if (recordedAward(progress?.awards?.[id]) || (!prismaticRequirements.has(id) && id !== DEEP_NIGHT_ACHIEVEMENT.id && olderEarned.has(id))) {
        states[id] = seen.has(id) ? 'unlocked' : 'new';
      }
    }
    return states;
  }

  async studioSkinChoices(accountId, releases) {
    if (!releases.length) return [];
    const [account, stored] = await Promise.all([
      this.store.read(accountPath(accountId)), this.store.read(progressPath(accountId)),
    ]);
    if (!account || stored?.closed) return [];
    const needsLegacy = !stored || (releases.some(release => release.rewardHistory.length) &&
      Object.values(stored.awards || {}).some(award => award?.historical === true));
    const [records, deckRecords] = needsLegacy ? await Promise.all([
      this.store.read(gamesPath(accountId)), this.#deckRows(accountId),
    ]) : [{}, {}];
    const games = Object.values(records || {}), decks = Object.values(deckRecords || {});
    const now = this.now(), dates = new Map();
    const legacyAwardsAt = end => {
      if (!dates.has(end)) {
        const before = games.filter(game => Number.isFinite(game.savedAt) && game.savedAt < end);
        dates.set(end, initialProgress(before, decks, end - 1).awards);
      }
      return dates.get(end);
    };
    const baseline = stored || initialProgress(games, decks, now);
    const inspect = progress => releases.map(release => studioRewardStatus(account, progress, release, legacyAwardsAt));
    let results = inspect(baseline);
    if (results.some(result => result.needsReceipt)) {
      await this.store.update(progressPath(accountId), current => {
        if (current?.closed) { results = []; return current; }
        const progress = current || baseline;
        results = inspect(progress);
        const grants = {...progress.studioSkinGrants};
        for (const result of results) if (result.needsReceipt) grants[result.choice.id] = {earnedAt: now};
        return results.some(result => result.needsReceipt) ? {...progress, studioSkinGrants: grants} : current;
      });
    }
    return results.map(result => result.choice);
  }

  async grantSkin(accountId, skinId, source = 'grant') {
    if (!/^acct_[A-Za-z0-9-]{1,120}$/.test(accountId || '') || !/^[A-Za-z0-9_-]{1,80}$/.test(skinId || '') || !['grant', 'achievement', 'payment'].includes(source)) throw new TypeError('Skin grant is invalid');
    const account = await this.store.read(accountPath(accountId)); if (!account) throw new TypeError('Account is invalid');
    const grants = Array.isArray(account.skinEntitlements) ? account.skinEntitlements : [];
    if (!grants.some(item => item.skinId === skinId)) grants.push({ skinId, source, grantedAt: this.now() });
    await this.store.write(accountPath(accountId), { ...account, skinEntitlements: grants }); return grants;
  }

  // Private, additive migration. There is deliberately no public recovery API.
  // The operator backs up records and resolves proofs from retained server data.
  async recoverAppearanceHistory(accountId, { completionProofs, appearanceAchievementIds, runId, apply = false } = {}) {
    if (!/^acct_[A-Za-z0-9-]{1,120}$/.test(accountId || '') || !/^[a-z0-9-]{1,80}$/.test(runId || '')
      || !Array.isArray(completionProofs) || !Array.isArray(appearanceAchievementIds)) throw new TypeError('Appearance recovery is invalid');
    const [account, records, deckRecords] = await Promise.all([
      this.store.read(accountPath(accountId)), this.store.read(gamesPath(accountId)), this.#deckRows(accountId),
    ]);
    const unavailable = () => Object.assign(new Error('This profile is unavailable'), { status: 409, code: 'PROFILE_UNAVAILABLE' });
    if (!account) throw unavailable();
    const legacyGames = Object.values(records || {}), now = this.now();
    let report;
    const change = current => {
      if (current?.closed) throw unavailable();
      const progress = current || initialProgress(legacyGames, Object.values(deckRecords || {}), now);
      if (progress.appearanceRecovery) {
        if (progress.appearanceRecovery.runId !== runId) throw Object.assign(new Error('A different appearance recovery is already recorded'), { status: 409 });
        report = { accountId, runId, recoveredGames: Object.keys(progress.appearanceRecovery.games || {}).length,
          qualifyingGames: appearanceCommanderGames(progress, legacyGames).length, newAchievementIds: [], applied: false, skipped: [] };
        return current;
      }
      const { games, skipped } = legacyAppearanceGames(legacyGames, progress, completionProofs);
      const recovery = { schemaVersion: 1, runId, recoveredAt: now, games };
      const commanderGames = appearanceCommanderGames({ ...progress, appearanceRecovery: recovery }, legacyGames)
        .sort((a, b) => a.completedAt - b.completedAt || a.gameId.localeCompare(b.gameId));
      const awards = { ...progress.awards }, played = [], newAchievementIds = [];
      for (const game of commanderGames) {
        played.push(game);
        const award = nextAppearanceAchievement(longTermContext(played), appearanceAchievementIds, awards);
        if (!award) continue;
        awards[award.id] = { gameId: game.gameId, earnedAt: game.completedAt, ruleVersion: AWARD_RULE_VERSION, recoveryRunId: runId };
        newAchievementIds.push(award.id);
      }
      report = { accountId, runId, recoveredGames: Object.keys(games).length, qualifyingGames: commanderGames.length, newAchievementIds, applied: apply, skipped };
      if (!apply) return current;
      return { ...progress, awards, appearanceRecovery: recovery,
        ...(newAchievementIds.length ? { appearanceCatchUp: {
          id: subjectKey(accountId + ':' + runId), runId, achievementIds: newAchievementIds, createdAt: now,
        } } : {}),
      };
    };
    if (apply) await this.store.update(progressPath(accountId), change);
    else change(await this.store.read(progressPath(accountId)));
    return report;
  }

  async appearanceCatchUp(accountId) {
    const [account, progress] = await Promise.all([this.store.read(accountPath(accountId)), this.store.read(progressPath(accountId))]);
    const notice = progress?.appearanceCatchUp;
    if (!account || progress?.closed || !notice || notice.acknowledgedAt != null) return null;
    return { id: notice.id, achievementIds: notice.achievementIds, createdAt: notice.createdAt };
  }

  async acknowledgeAppearanceCatchUp(accountId, id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw Object.assign(new TypeError('Catch-up notice is invalid'), { status: 400 });
    const account = await this.store.read(accountPath(accountId));
    if (!account) throw Object.assign(new Error('This profile is unavailable'), { status: 409 });
    await this.store.update(progressPath(accountId), progress => {
      const notice = progress?.appearanceCatchUp;
      if (progress?.closed || !notice || notice.id !== id) throw Object.assign(new Error('Catch-up notice changed'), { status: 409 });
      if (notice.acknowledgedAt != null) return progress;
      return { ...progress, appearanceCatchUp: { ...notice, acknowledgedAt: this.now() } };
    });
    return true;
  }

  async rollbackAppearanceRecovery(accountId, runId) {
    await this.store.update(progressPath(accountId), progress => {
      if (progress?.closed || progress?.appearanceRecovery?.runId !== runId) return progress;
      const next = { ...progress, awards: Object.fromEntries(Object.entries(progress.awards || {})
        .filter(([, award]) => award.recoveryRunId !== runId)) };
      delete next.appearanceRecovery;
      if (next.appearanceCatchUp?.runId === runId) delete next.appearanceCatchUp;
      return next;
    });
  }

  // Only the room service constructs a completed seat for this method.
  async saveCompletedGame(accountId, completion, deckId = null, appearanceAchievementIds = [], studioReleases = []) {
    if (completion.sessionKind !== "standard") {
      throw Object.assign(new Error("Practice games do not count toward profile achievements"), { status: 409, code: "PRACTICE_GAME" });
    }
    const [account, legacyRecords, deckRecords, enrollment] = await Promise.all([
      this.store.read(accountPath(accountId)),
      this.store.read(gamesPath(accountId)),
      this.#deckRows(accountId),
      this.store.read(explorationEnrollmentPath(accountId)),
    ]);
    if (!account) throw Object.assign(new Error("This profile is unavailable"), { status: 409, code: "PROFILE_UNAVAILABLE" });
    const legacyGames = Object.values(legacyRecords || {});
    const decks = Object.values(deckRecords || {});
    const key = subjectKey(completion.gameId);
    const seatKey = subjectKey(completion.gameId + ":" + completion.seatId);
    const tableRef = subjectKey(accountId + ":" + completion.tableIdentity);
    const ownershipProof = subjectKey(seatKey + ":" + accountId);
    const claimPath = completionClaimPath(seatKey);
    const claim = await this.store.update(claimPath, current => current || { ownershipProof });
    if (claim.ownershipProof !== ownershipProof) {
      throw Object.assign(new Error("This seat's result was already saved to a profile"), { status: 409, code: "COMPLETION_ALREADY_CLAIMED" });
    }

    // Replays use the same canonical key. The chosen card, game and awards
    // commit together. A retry can finish a claim after an interrupted write.
    const path = progressPath(accountId);
    const savedAt = this.now();
    const gameId = "game_" + this.createId();
    let result;
    let savedForAnotherSeat = false;
    await this.store.update(path, current => {
      if (current?.closed) throw Object.assign(new Error("This profile is unavailable"), { status: 409, code: "PROFILE_UNAVAILABLE" });
      const progress = current || initialProgress(legacyGames, decks, savedAt);
      const savedSeat = progress.seats?.[key];
      if (savedSeat && savedSeat !== seatKey) {
        savedForAnotherSeat = true;
        return current;
      }
      if (progress.removed?.[key]) {
        throw Object.assign(new Error("This saved game was removed"), { status: 409, code: "COMPLETION_REMOVED" });
      }
      const existing = progress.games?.[key] || legacyGames.find(game => game.sourceGameId && game.sourceGameId === completion.legacySourceGameId);
      if (existing) {
        const moment = completion.moments.find(item => item?.id && item.id === existing.accoladeId) || null;
        result = { game: gameForProfile(existing), moment, unlockedAchievements: [] };
        return current;
      }

      const verifiedGames = Object.values(progress.games || {});
      const beforeGames = [...legacyGames, ...verifiedGames];
      const tableGameNumber = 1 + beforeGames.filter(game => game.tableRef === tableRef).length;
      const moments = completion.moments.filter(item => {
        if (item.id === "table-trilogy") return tableGameNumber === 3;
        if (item.id === "familiar-seats") return tableGameNumber === 5;
        return true;
      });
      const moment = chooseMatchMoment(moments, recentAccolades(beforeGames));
      const personalMoment = preservePersonalMoment(moment, completion.game);
      const game = {
        ...completion.game,
        tableRef,
        achievementFacts: { ...completion.game.achievementFacts, tableGameNumber },
        gameId, savedAt,
        startedAt: completion.startedAt,
        completedAt: completion.completedAt,
        deckId: decks.some(deck => deck.deckId === deckId) ? deckId : null,
        accoladeId: moment?.id ?? null,
        ...(personalMoment ? { personalMoment } : {}),
        completionVerified: true,
      };
      const afterGames = [...beforeGames, game];
      const previousColors = [...(progress.legacyColors || []), ...beforeGames.flatMap(item => item.playedColors || [])];
      const before = new Set(achievementsFor(rewardInputs(beforeGames, savedAt, previousColors, true)).map(item => item.id));
      const after = achievementsFor(rewardInputs(afterGames, savedAt, [...previousColors, ...(game.playedColors || [])], true));
      const awards = { ...progress.awards };
      const unlockedAchievements = after.filter(item => {
        if (item.id === DEEP_NIGHT_ACHIEVEMENT.id) return !recordedAward(awards[item.id]) && game.achievementFacts?.tableTurnNumber >= 20;
        return !before.has(item.id) && (prismaticRequirements.has(item.id) ? !recordedAward(awards[item.id]) : !awards[item.id]);
      });
      const evidence = { gameId, earnedAt: savedAt, ruleVersion: AWARD_RULE_VERSION };
      for (const award of unlockedAchievements) awards[award.id] = evidence;

      let alreadyOwnedSkinAward;
      if (appearanceAchievementIds.includes(PRISMATIC_PATH_ACHIEVEMENT.id) && completedPrismaticPath(awards)) {
        if (!completedPrismaticPath(progress.awards)) {
          awards[PRISMATIC_PATH_ACHIEVEMENT.id] = evidence;
          unlockedAchievements.push(PRISMATIC_PATH_ACHIEVEMENT);
          if (hasSkinGrant(account, PRISMATIC_CONFLUENCE_SKIN_ID)) alreadyOwnedSkinAward = PRISMATIC_PATH_ACHIEVEMENT.id;
        } else if (!awards[PRISMATIC_PATH_ACHIEVEMENT.id]) {
          awards[PRISMATIC_PATH_ACHIEVEMENT.id] = { historical: true };
        }
      }
      const earnedIds = longTermIds(account, progress);
      const next = nextLongTermAchievement({ accountId, gameId, games: afterGames, earnedIds, triggeringGame: game });
      if (next) {
        const { id, target, measured } = next;
        awards[id] = { ...evidence, target, measured, ...(id === NIGHT_SHIFT_ID ? { nightWatchRuleVersion: 2 } : {}) };
        unlockedAchievements.push(longTermAward(next));
      }
      let nightWatchAwardId;
      if (appearanceAchievementIds.includes(NIGHT_WATCH_REWARD.id) && !nightWatchAccess(account, progress.awards)
        && nightWatchAccess(account, awards) === 'earned') {
        nightWatchAwardId = unlockedAchievements.findLast(award => award.id === NIGHT_SHIFT_ID || award.id === DEEP_NIGHT_ACHIEVEMENT.id)?.id;
      }
      if (appearanceAchievementIds.length && game.gameFormat === "commander") {
        const commanderGames = [...appearanceCommanderGames(progress, legacyGames), game];
        const appearance = nextAppearanceAchievement(longTermContext(commanderGames), appearanceAchievementIds, awards);
        if (appearance) {
          awards[appearance.id] = evidence;
          unlockedAchievements.push(appearance);
        }
      }
      // This mission never enters either of the existing one-award selectors.
      // Its evidence commits atomically with the verified game and other awards.
      const explorationCommission = advanceExplorationCommission(progress.explorationCommission || (enrollment?.closed ? null : enrollment), completion, key);
      if (explorationCommission?.earnedAt != null && !recordedAward(awards[EXPLORATION_COMMISSION.id])) {
        awards[EXPLORATION_COMMISSION.id] = {...evidence, missionRuleVersion: 1,
          eligibilityVersion: explorationCommission.eligibilityVersion, timeZone: explorationCommission.timeZone,
          objectives: explorationCommissionProgress(explorationCommission)};
        unlockedAchievements.push(EXPLORATION_COMMISSION);
      }
      const studioUnlocks = [];
      let studioSkinGrants = progress.studioSkinGrants;
      for (const release of studioReleases) {
        const next = studioRewardStatus(account, {...progress, awards}, release);
        if (!next.needsReceipt) continue;
        studioSkinGrants = {...studioSkinGrants, [release.id]: {earnedAt: savedAt}};
        const previous = studioRewardStatus(account, progress, release);
        if (previous.choice.state === 'locked') {
          const finalStep = unlockedAchievements.findLast(step => release.rewardRule.allOf.includes(step.id));
          if (finalStep) studioUnlocks.push({achievementId: finalStep.id, skinName: release.skin.name});
        }
      }
      result = { game: gameForProfile(game), moment, unlockedAchievements, ...(studioUnlocks.length ? {studioUnlocks} : {}), ...(alreadyOwnedSkinAward ? { alreadyOwnedSkinAward } : {}), ...(nightWatchAwardId ? { nightWatchAwardId } : {}) };
      return { ...progress, awards, ...(explorationCommission ? {explorationCommission} : {}), ...(studioSkinGrants ? {studioSkinGrants} : {}), games: { ...progress.games, [key]: game }, seats: { ...progress.seats, [key]: seatKey } };
    });
    if (savedForAnotherSeat) {
      // The other seat can still be saved to its own profile.
      await this.store.update(claimPath, current => current?.ownershipProof === ownershipProof ? null : current);
      throw Object.assign(new Error("This game is already saved for another seat on this profile"), { status: 409, code: "GAME_ALREADY_SAVED_TO_PROFILE" });
    }
    return result;
  }

  async preserveLegacyAwards(accountId) {
    const [current, legacyRecords, deckRecords, account] = await Promise.all([
      this.store.read(progressPath(accountId)), this.store.read(gamesPath(accountId)), this.#deckRows(accountId), this.store.read(accountPath(accountId)),
    ]);
    if (current || !account || !Object.keys(legacyRecords || {}).length) return;
    const initial = initialProgress(Object.values(legacyRecords), Object.values(deckRecords || {}), this.now());
    await this.store.update(progressPath(accountId), progress => progress || initial);
  }

  async saveGame(accountId, input = {}) {
    const extra = Object.keys(input).find((key) => !["tableSize", "won", "tied", "place", "outcomeDescription", "commanderName", "deckId", "poisonCounters", "counterTotals", "achievementFacts", "sourceGameId", "accoladeId"].includes(key));
    if (extra) throw new TypeError(`Game field is not allowed: ${extra}`);
    const tableSize = Number(input.tableSize); const won = input.won === true; const tied = input.tied === true;
    if ((input.tied !== undefined && typeof input.tied !== "boolean") || (tied && won && tableSize <= 2)) throw new TypeError("Tie is invalid");
    const place = input.place == null ? null : Number(input.place);
    if (!Number.isInteger(tableSize) || tableSize < 2 || tableSize > 8) throw new TypeError("Table size is invalid");
    if (place !== null && (!Number.isInteger(place) || place < 1 || place > tableSize)) throw new TypeError("Place is invalid");
    if (input.deckId && !(await this.#deckRows(accountId))?.[input.deckId]) throw new TypeError("Deck is invalid");
    const games = (await this.store.read(gamesPath(accountId))) || {};
    const sourceGameId = text(input.sourceGameId, 120);
    if (sourceGameId) {
      const existing = Object.values(games).find((game) => game.sourceGameId === sourceGameId);
      if (existing) return gameForProfile(existing);
    }
    const gameId = `game_${this.createId()}`;
    const rawCounterTotals = input.counterTotals === undefined ? { poison: input.poisonCounters ?? 0 } : input.counterTotals;
    if (!rawCounterTotals || typeof rawCounterTotals !== "object" || Array.isArray(rawCounterTotals) || Object.keys(rawCounterTotals).some((key) => !COUNTER_TOTAL_KEYS.includes(key))) throw new TypeError("Counter totals are invalid");
    const counterTotals = Object.fromEntries(COUNTER_TOTAL_KEYS.map((key) => {
      const value = rawCounterTotals[key] == null ? 0 : Number(rawCounterTotals[key]);
      if (!Number.isInteger(value) || value < 0 || value > 9999) throw new TypeError("Counter totals are invalid");
      return [key, value];
    }));
    const rawFacts = input.achievementFacts || {}; const factKeys = ["lowestLife", "lifeGained", "lifeGainedAfterLow", "actionsAfterLow", "largestLifeLossInTurn", "lifeAtLargestLossTurnStart", "lostHalfLifeInOneTurn", "lostAllLifeInOneTurn", "wasMilledOut", "millEliminations", "wonByFinalMillOut", "wonByDeclaredAlternateWin", "playerCountAtStart", "turnCount", "tableTurnNumber", "durationMs", "commanderSourcesHit", "largestCommanderDamage", "everyOpponentCommanderAt10", "everyOpponentCommanderAt18", "handoffCount", "everyStarterTwoTurns", "everyStarterThreeTurns", "reclaimedDuringGame", "actionsAfterReclaim", "turnsAfterReclaim", "tableGameNumber", "usedLocalD20"];
    if (!rawFacts || typeof rawFacts !== "object" || Array.isArray(rawFacts) || Object.keys(rawFacts).some(key => !factKeys.includes(key))) throw new TypeError("Achievement facts are invalid");
    const achievementFacts = Object.fromEntries(factKeys.filter(key => rawFacts[key] != null).map(key => { const value = Number(rawFacts[key]); if (!Number.isInteger(value) || value < 0 || value > 9_999_999_999) throw new TypeError("Achievement facts are invalid"); return [key, value]; }));
    const accoladeId = input.accoladeId == null ? null : text(input.accoladeId, 80);
    if (accoladeId && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(accoladeId)) throw new TypeError("Accolade is invalid");
    const game = { gameId, savedAt: this.now(), tableSize, won, ...(tied ? { tied: true } : {}), place, outcomeDescription: text(input.outcomeDescription, 160), commanderName: text(input.commanderName, 120), deckId: input.deckId || null, counterTotals, achievementFacts, ...(accoladeId ? { accoladeId } : {}), ...(sourceGameId ? { sourceGameId } : {}) };
    const savedGames = { ...games, [gameId]: game };
    await this.store.write(gamesPath(accountId), savedGames);
    const account = (await this.store.read(accountPath(accountId))) || { accountId, createdAt: this.now(), consentVersion: null };
    const longTermAchievementIds = Array.isArray(account.longTermAchievementIds) ? account.longTermAchievementIds : [];
    const nextAchievement = nextLongTermAchievement({ accountId, gameId, games: Object.values(savedGames), earnedIds: longTermAchievementIds });
    if (nextAchievement) await this.store.write(accountPath(accountId), { ...account, longTermAchievementIds: [...longTermAchievementIds, nextAchievement.id],
      studioLongTermDates: {...account.studioLongTermDates, [nextAchievement.id]: game.savedAt},
      ...(nextAchievement.id === NIGHT_SHIFT_ID ? { nightWatchRuleVersion: 2 } : {}) });
    return game;
  }

  async createDeck(accountId, input = {}) {
    decksPath(accountId); input = detachAccountDeckData(input);
    const extra = Object.keys(input).find((key) => !["commanderName", "commanderNames", "commanderColors", "name", "colors", "notes", "favorite"].includes(key));
    if (extra) throw new TypeError(`Deck field is not allowed: ${extra}`);
    const rawNames = input.commanderNames ?? [input.commanderName];
    if (!Array.isArray(rawNames) || rawNames.length < 1 || rawNames.length > 2) throw new TypeError("Commander names are invalid");
    const commanderNames = rawNames.map((value) => text(value, 120));
    if (commanderNames.some((name) => !name)) throw new TypeError("Commander name is required");
    const commanderColors = normalizeDeckCommanderColors(input.commanderColors, commanderNames.length);
    const commanderName = commanderNames.join(" / ");
    const colors = Array.isArray(input.colors) ? [...new Set(input.colors)] : [];
    if (colors.some((color) => !["W", "U", "B", "R", "G"].includes(color))) throw new TypeError("Deck colors are invalid");
    if (input.favorite != null && typeof input.favorite !== "boolean") throw new TypeError("Favorite is invalid");
    const deckId = `deck_${this.createId()}`;
    const deck = { deckId, commanderName, commanderNames, commanderColors, name: text(input.name, 120), colors, notes: text(input.notes, 500), favorite: input.favorite === true, createdAt: this.now(), updatedAt: this.now() };
    const savedDeck = { ...deck };
    if (!Array.isArray(input.colors)) delete savedDeck.colors;
    if (this.#versionedDecks) {
      const captured = await this.#versionedDecks.capture(accountId, deckId);
      if (captured.format === 'envelope') {
        await this.#versionedDecks.createFromHistory(accountId, deckId, captured, savedDeck);
        return deck;
      }
    }
    await this.#legacyDeckChange(accountId, decks => {
      if (Object.hasOwn(decks, deckId)) throw Object.assign(new Error('Deck already exists.'), { code: 'DECK_REVISION_CONFLICT', status: 409 });
      return { ...decks, [deckId]: savedDeck };
    });
    return deck;
  }

  async decks(accountId, { includeArchived = false } = {}) {
    return this.#listDecks(accountId, includeArchived, true);
  }

  async #listDecks(accountId, includeArchived, publicRead) {
    const root = await this.#deckRoot(accountId);
    const listed = Object.values(root.decks).filter(deck => includeArchived || !deck.archived);
    const rows = publicRead && root.schemaVersion === 2 ? listed.map(publicDeckRow) : listed;
    return rows.sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt - a.updatedAt);
  }

  async updateDeck(accountId, deckId, input = {}) {
    decksPath(accountId); input = detachAccountDeckData(input);
    if (typeof deckId !== "string" || !/^deck_[A-Za-z0-9-]{1,80}$/.test(deckId)) throw new TypeError("Deck is invalid");
    const updatedAt = this.now();
    const captured = this.#versionedDecks ? await this.#versionedDecks.capture(accountId, deckId) : await this.#deckRoot(accountId);
    const deck = captured.decks[deckId];
    if (!deck) throw new TypeError("Deck is invalid");
    const extra = Object.keys(input).find(key => !["favorite", "archived", "commanderNames", "commanderColors", "name", "colors", "notes"].includes(key)); if (extra) throw new TypeError(`Deck field is not allowed: ${extra}`);
    if (input.favorite != null && typeof input.favorite !== "boolean" || input.archived != null && typeof input.archived !== "boolean") throw new TypeError("Deck update is invalid");
    const updated = { ...deck, ...input, updatedAt };
    // Opted PATCH validates explicit input. Unchanged legacy tuples can be missing or truncated.
    if (!this.#versionedDecks || input.commanderNames !== undefined) {
      const names = input.commanderNames === undefined ? deck.commanderNames : input.commanderNames.map(value => text(value, 120));
      if (!Array.isArray(names) || names.length < 1 || names.length > 2 || names.some(name => !name)) throw new TypeError("Commander names are invalid");
      if (this.#versionedDecks && names.length !== (deck.commanderNames?.length ?? 1) && input.commanderColors === undefined) {
        throw new TypeError("Supply commander colors for the new commander count");
      }
      updated.commanderNames = names;
      updated.commanderName = names.join(" / ");
    }
    if (!this.#versionedDecks || input.commanderColors !== undefined) {
      const slots = input.commanderColors === undefined ? deck.commanderColors : input.commanderColors;
      updated.commanderColors = normalizeDeckCommanderColors(slots, updated.commanderNames?.length ?? 1);
    }
    if (input.colors !== undefined) {
      const colors = [...new Set(input.colors)];
      if (!Array.isArray(colors) || colors.some(color => !["W", "U", "B", "R", "G"].includes(color))) throw new TypeError("Deck colors are invalid");
      updated.colors = colors;
    }
    // Default H takes its legacy award snapshot before validating optional text.
    if (!this.#versionedDecks && input.colors !== undefined) await this.preserveLegacyAwards(accountId);
    if (input.name !== undefined) updated.name = text(input.name, 120);
    if (input.notes !== undefined) updated.notes = text(input.notes, 500);
    if (this.#versionedDecks) {
      const envelope = captured.format === 'envelope';
      if (envelope) this.#versionedDecks.validateHistoryPatch(captured, deckId, updated);
      if (input.colors !== undefined) await this.preserveLegacyAwards(accountId);
      if (envelope) {
        await this.#versionedDecks.patchFromHistory(accountId, deckId, captured, updated);
        return updated;
      }
    }
    await this.#legacyDeckChange(accountId, latest => {
      if (!isDeepStrictEqual(latest[deckId], deck)) throw Object.assign(new Error('Deck changed; review the original target.'), { code: 'DECK_REVISION_CONFLICT', status: 409 });
      return { ...latest, [deckId]: updated };
    });
    return updated;
  }

  async preferences(accountId) { return (await this.store.read(accountPath(accountId)))?.preferences || { preferredName: null, defaultPlayerCount: 4, defaultRoundLimitMinutes: null, interfaceStyle: "dial", personalSkinId: null, usePersonalSkin: false }; }

  async savePreferences(accountId, input = {}) {
    const extra = Object.keys(input).find((key) => !["preferredName", "defaultPlayerCount", "defaultRoundLimitMinutes", "interfaceStyle", "personalSkinId", "usePersonalSkin"].includes(key)); if (extra) throw new TypeError(`Preference is not allowed: ${extra}`);
    const account = (await this.store.read(accountPath(accountId))) || { accountId, createdAt: this.now(), consentVersion: null };
    const defaultPlayerCount = input.defaultPlayerCount == null ? 4 : Number(input.defaultPlayerCount); const defaultRoundLimitMinutes = input.defaultRoundLimitMinutes == null || input.defaultRoundLimitMinutes === "" ? null : Number(input.defaultRoundLimitMinutes);
    if (!Number.isInteger(defaultPlayerCount) || defaultPlayerCount < 2 || defaultPlayerCount > 8) throw new TypeError("Default player count is invalid");
    if (defaultRoundLimitMinutes !== null && (!Number.isInteger(defaultRoundLimitMinutes) || defaultRoundLimitMinutes < 1 || defaultRoundLimitMinutes > 999)) throw new TypeError("Default round limit is invalid");
    const interfaceStyle = input.interfaceStyle == null ? "dial" : input.interfaceStyle;
    if (!["button", "dial"].includes(interfaceStyle)) throw new TypeError("Interface style is invalid");
    const personalSkinId = input.personalSkinId == null || input.personalSkinId === "" ? null : text(input.personalSkinId, 80); if (personalSkinId !== null && !/^[A-Za-z0-9_-]{1,80}$/.test(personalSkinId)) throw new TypeError("Personal skin is invalid");
    const preferences = { preferredName: text(input.preferredName, 24), defaultPlayerCount, defaultRoundLimitMinutes, interfaceStyle, personalSkinId, usePersonalSkin: Boolean(input.usePersonalSkin) };
    await this.store.write(accountPath(accountId), { ...account, preferences }); return preferences;
  }

  async removeGame(accountId, gameId) {
    if (!/^game_[A-Za-z0-9-]{1,80}$/.test(gameId || "")) throw new TypeError("Game is invalid");
    const legacy = (await this.store.read(gamesPath(accountId)))?.[gameId];
    await this.preserveLegacyAwards(accountId);
    let removed = false;
    await this.store.update(progressPath(accountId), progress => {
      const entry = Object.entries(progress?.games || {}).find(([, game]) => game.gameId === gameId);
      removed = Boolean(entry);
      if (!entry) {
        if (!legacy?.sourceGameId || progress?.closed) return progress;
        const awards = awardsAfterGameRemoval(progress?.awards, gameId);
        const recovery = progress?.appearanceRecovery;
        return { ...progress, awards, removedLegacy: { ...progress?.removedLegacy, [subjectKey(legacy.sourceGameId)]: true },
          ...(recovery ? { appearanceRecovery: { ...recovery, games: Object.fromEntries(Object.entries(recovery.games || {}).filter(([, game]) => game.gameId !== gameId)) } } : {}),
        };
      }
      const [key] = entry;
      const games = { ...progress.games };
      delete games[key];
      const awards = awardsAfterGameRemoval(progress.awards, gameId);
      return { ...progress, games, awards, removed: { ...progress.removed, [key]: true } };
    });
    if (removed) return true;
    let removedLegacy = false;
    await this.store.update(gamesPath(accountId), games => {
      removedLegacy = Boolean(games?.[gameId]);
      if (!removedLegacy) return games;
      const remaining = { ...games };
      delete remaining[gameId];
      return remaining;
    });
    return removedLegacy;
  }

  async removeDeck(accountId, deckId) {
    if (typeof deckId !== "string" || !/^deck_[A-Za-z0-9-]{1,80}$/.test(deckId)) throw new TypeError("Deck is invalid");
    const decks = await this.#legacyDeletionRows(accountId), captured = decks[deckId];
    if (captured) await this.preserveLegacyAwards(accountId);
    await this.#legacyDeckChange(accountId, latest => {
      if (!captured) return false; // Missing/foreign original target: no initialization or fence.
      if (!isDeepStrictEqual(latest[deckId], captured)) throw Object.assign(new Error('Deck changed; review the original target.'), { code: 'DECK_REVISION_CONFLICT', status: 409 });
      const remaining = { ...latest }; delete remaining[deckId]; return remaining;
    });
    return Boolean(captured);
  }

  async markAchievementRarityViewed(accountId, rarity) {
    if (!['common', 'uncommon', 'rare', 'epic', 'legendary'].includes(rarity)) throw new TypeError('Achievement rarity is invalid');
    const account = await this.store.read(accountPath(accountId)); if (!account) throw new TypeError('Account is invalid');
    const summary = await this.summary(accountId);
    const seen = new Set(Array.isArray(account.seenAchievementIds) ? account.seenAchievementIds : []);
    summary.achievements.filter(achievement => achievement.rarity === rarity).forEach(achievement => seen.add(achievement.id));
    await this.store.write(accountPath(accountId), { ...account, seenAchievementIds: [...seen] });
    return { rarity, seenAchievementIds: [...seen] };
  }

  async summary(accountId) {
    const [record, legacyRecords, deckRecords, progress, enrollment] = await Promise.all([
      this.store.read(accountPath(accountId)), this.store.read(gamesPath(accountId)),
      this.#deckRows(accountId), this.store.read(progressPath(accountId)),
      this.store.read(explorationEnrollmentPath(accountId)),
    ]);
    const account = record || { accountId };
    const legacyGames = Object.values(legacyRecords || {});
    const allGames = [...legacyGames, ...Object.values(progress?.games || {})].map(gameForProfile);
    const games = [...allGames].sort((a, b) => b.savedAt - a.savedAt);
    const wins = games.filter(game => game.won).length;
    const ties = games.filter(game => game.tied).length;
    const decks = Object.values(deckRecords || {});
    const deckStats = decks.map(deck => {
      const deckGames = games.filter(game => game.deckId === deck.deckId);
      const deckWins = deckGames.filter(game => game.won).length;
      return { deckId: deck.deckId, name: deck.name || deck.commanderName, gamesPlayed: deckGames.length, wins: deckWins, ties: deckGames.filter(game => game.tied).length, winRate: deckGames.length ? deckWins / deckGames.length : null };
    });
    const now = this.now();
    const monthGames = gamesInCurrentMonth(games, now);
    const seen = new Set(Array.isArray(account.seenAchievementIds) ? account.seenAchievementIds : []);
    const storedLegacyIds = progress && !progress.closed ? new Set(Object.entries(progress.awards || {})
      .filter(([id, award]) => (!prismaticRequirements.has(id) && id !== DEEP_NIGHT_ACHIEVEMENT.id) || recordedAward(award)).map(([id]) => id)) : undefined;
    const inputs = rewardInputs(legacyGames, now, storedLegacyIds ? [] : legacyDeckColors(legacyGames, decks));
    const earned = achievementsFor({
      ...inputs, storedLegacyIds, longTermAchievementIds: longTermIds(account, progress),
    });
    if (!progress?.closed && PRISMATIC_PREREQUISITES.every(({ id }) => earned.some(award => award.id === id))) earned.push(PRISMATIC_PATH_ACHIEVEMENT);
    if (!progress?.closed && recordedAward(progress?.awards?.[EXPLORATION_COMMISSION.id])) earned.push(EXPLORATION_COMMISSION);
    const achievements = earned.map(achievement => ({ ...achievement, isNew: !seen.has(achievement.id) }));
    return {
      gamesPlayed: games.length, wins, ties, winRate: games.length ? wins / games.length : null,
      counterTotals: lifetimeCounterTotals(games), recentGames: games.slice(0, 12), games, deckStats,
      achievements, recentAccoladeIds: recentAccolades(allGames),
      explorationCommission: explorationCommissionProgress(progress?.closed ? null : progress?.explorationCommission || (enrollment?.closed ? null : enrollment)),
      thisMonth: { gamesPlayed: monthGames.length, wins: monthGames.filter(game => game.won).length, ties: monthGames.filter(game => game.tied).length },
    };
  }

  async export(accountId, reportPages) {
    const exportedAt = this.now(), history = await this.summary(accountId), decks = await this.#listDecks(accountId, true, false), preferences = await this.preferences(accountId);
    const nearby = await new NearbyProfiles({ store: this.store }).export(accountId);
    const publicIntroduction = await new PublicIntroductions({ store: this.store }).export(accountId);
    const playingNow = await new PlayingNow(this.store).export(accountId, exportedAt);
    const [publicIntroductionReports, nearbyPlayerReports] = await Promise.all([
      new PublicIntroductionReports(this.store).export(accountId, reportPages && (cursor => { reportPages.publicIntroductionReports = cursor; })),
      new NearbyPlayerReports(this.store).export(accountId, reportPages && (cursor => { reportPages.nearbyPlayerReports = cursor; })),
    ]);
    return { schemaVersion: 1, exportedAt, history, decks,
      preferences: { ...preferences, ...(nearby ? { nearby } : {}), ...(publicIntroduction ? { publicIntroduction } : {}),
        ...(playingNow ? { playingNow } : {}), ...(publicIntroductionReports.length ? { publicIntroductionReports } : {}),
        ...(nearbyPlayerReports.length ? { nearbyPlayerReports } : {}) } };
  }

  async hasRetainedIntroductionReports(accountId) {
    return new PublicIntroductionReports(this.store).pending(accountId);
  }
  async eraseRetainedIntroductionReports(accountId) {
    await new PublicIntroductionReports(this.store).erase(accountId);
  }
  async hasRetainedNearbyPlayerReports(accountId) {
    return new NearbyPlayerReports(this.store).pending(accountId);
  }
  async eraseRetainedNearbyPlayerReports(accountId) {
    await new NearbyPlayerReports(this.store).erase(accountId);
  }
  // Fixed-target primitives for the unexposed deletion coordinator. They never
  // discover/create an account or substitute a replacement provider mapping.
  async closeDeletionTarget(accountId) {
    deletionTarget(accountId);
    if (this.#versionedDecks) await this.#legacyDeletionRows(accountId);
    // Keep existing read-only deletion preflight; Nearby closure is the first mutation.
    await new NearbyProfiles({ store: this.store }).close(accountId);
    await new PublicIntroductions({ store: this.store }).close(accountId);
    await new PlayingNow(this.store).close(accountId);
    for (const path of [progressPath(accountId), explorationEnrollmentPath(accountId)]) {
      let result;
      const finish = beginReadInvalidation(this.store, accountId);
      try { result = await this.store.update(path, () => ({ closed: true })); }
      finally { finish(); }
      if (!isDeepStrictEqual(result, { closed: true })) throw deletionUnavailable();
    }
    await new MeetupInvitationBlocks(this.store).erase(accountId);
    await this.eraseRetainedIntroductionReports(accountId);
    await this.eraseRetainedNearbyPlayerReports(accountId);
    return { targetAccountId: accountId, closed: true };
  }

  async purgeDeletionTarget(accountId) {
    deletionTarget(accountId);
    if (this.#versionedDecks) await this.#legacyDeletionRows(accountId);
    await this.#legacyDeckChange(accountId, () => null);
    await new PublicIntroductions({ store: this.store }).close(accountId);
    await new PlayingNow(this.store).close(accountId);
    await Promise.all([gamesPath(accountId), accountPath(accountId)].map(path => this.store.write(path, null)));
    return { targetAccountId: accountId, purged: true };
  }

  async detachDeletionTarget(providerSubject, accountId) {
    deletionTarget(accountId);
    if (typeof providerSubject !== 'string' || !providerSubject) throw new TypeError('Account subject is required');
    let observed = false, expected;
    const result = await this.store.update(`account-history/subjects/${subjectKey(providerSubject)}.json`, current => {
      const next = current?.accountId === accountId ? null : current;
      observed = true; expected = structuredClone(next);
      return next;
    });
    if (!observed || !isDeepStrictEqual(result, expected)) throw deletionUnavailable();
    return { targetAccountId: accountId, detached: true };
  }

  async deleteAccount(providerSubject) {
    if (typeof providerSubject !== "string" || !providerSubject) throw new TypeError("Account subject is required");
    const mappingPath = `account-history/subjects/${subjectKey(providerSubject)}.json`;
    const mapping = await this.store.read(mappingPath);
    const accountId = mapping?.accountId; if (!accountId) return false;
    decksPath(accountId);
    if (this.#versionedDecks) await this.#legacyDeletionRows(accountId);
    await new NearbyProfiles({ store: this.store }).close(accountId);
    await new PublicIntroductions({ store: this.store }).close(accountId);
    // Close progression before purge so an in-flight save cannot recreate it.
    const finish = beginReadInvalidation(this.store, accountId);
    try { await this.store.update(progressPath(accountId), () => ({ closed: true })); }
    finally { finish(); }
    await this.store.update(explorationEnrollmentPath(accountId), () => ({ closed: true }));
    await new MeetupInvitationBlocks(this.store).erase(accountId);
    await this.eraseRetainedIntroductionReports(accountId);
    await this.eraseRetainedNearbyPlayerReports(accountId);
    await this.#legacyDeckChange(accountId, () => null);
    await new PlayingNow(this.store).close(accountId);
    await Promise.all([
      this.store.write(gamesPath(accountId), null),
      this.store.write(accountPath(accountId), null),
      this.store.write(mappingPath, null),
    ]);
    return true;
  }
}
