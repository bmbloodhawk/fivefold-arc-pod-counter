import { sendNotification } from 'web-push';
import { createHostedStudioReleases } from './studio-release-registry.js';
import { createRealtimeServer, podFriendlyChallengesFromEnvironment, podPlayerToPodHandoffFromEnvironment, podToPodHandoffFromEnvironment,
  podToPlayerConfigurationFromEnvironment } from "./app.js";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createPlaytestLedgerFromEnv } from "./playtest-ledger.js";
import { monitorCounterWrites } from './counter-write-monitor.js';
import { createAppearanceCatalogFromEnv } from "./appearance-catalog.js";
import { AccountHistory, accountHistoryStoreForEnvironment } from "./account-history.js";
import { loadAppearanceSkins } from "./appearance-collection.js";
import { loadNightWatchSkin, loadPrismaticConfluenceSkin } from "./bundled-reward-skins.js";
import { createFirebaseIdTokenVerifierFromEnv } from "./firebase-id-token.js";
import { createLocalCommanderIdentityLookup, loadCardIdentityIndex } from "./card-identity-index.js";
import { Competitions, competitionStoreForEnvironment } from './competitions.js';
import { CompetitionRecovery } from './competition-recovery.js';
import { liveStreamLimitsFromEnv } from './live-stream-limits.js';
import { PodGroupRegistry } from './pod-group-registry.js';
import { TrackerSetupStore } from './tracker-setup-store.js';
import { deckRatingFromEnvironment } from './community-deck-rating.js';
import { trialReadiness } from './community-trial-readiness.js';
import { communitySocialStagingOptions, stagingScopePin } from './community-social-staging.js';
import { nearbyStagingCohortFromEnvironment, publicGamesFromEnvironment } from './community-nearby-staging.js';

const port = Number(process.env.PORT ?? 8787);
const appEnv = process.env.APP_ENV ?? "production";
const streamLimits = liveStreamLimitsFromEnv();
const staticDir = resolve(fileURLToPath(new URL("../../client/", import.meta.url)));
const cardIdentityIndex = await loadCardIdentityIndex(resolve(fileURLToPath(new URL("../static-data/card-identity-index.json", import.meta.url))));
const ledger = createPlaytestLedgerFromEnv();
// Staging-only numeric timings; the production path leaves the ledger untouched.
const counterWriteMonitor = monitorCounterWrites(ledger, { appEnv });
const durableRecoveryEnabled = typeof ledger.accessToken === "function" && process.env.DURABLE_ROOM_RECOVERY_ENABLED !== "false";
const appearanceCatalog = createAppearanceCatalogFromEnv({ path: resolve(fileURLToPath(new URL("../data/appearance-studio-catalog.json", import.meta.url))) });
const derivedProjectId = /^https:\/\/([a-z0-9-]+)-default-rtdb\./.exec(process.env.FIREBASE_DATABASE_URL || "")?.[1];
// The staging site uses the same sign-in provider, with separate profile storage.
const authProjectId = process.env.FIREBASE_PROJECT_ID || (appEnv === "staging" ? "fivefold-arc-playtest" : derivedProjectId);
const accountVerifier = createFirebaseIdTokenVerifierFromEnv({ ...process.env, FIREBASE_PROJECT_ID: authProjectId });
const accountHistory = accountVerifier && typeof ledger.accessToken === "function"
  ? new AccountHistory({ store: accountHistoryStoreForEnvironment(ledger, appEnv) }) : null;
// Local implementation is shipped disabled until a separately approved release.
// Separate adapter/token/write queue from live room recovery and personal awards.
const competitionWriter = accountHistory ? createPlaytestLedgerFromEnv() : null;
const competitionPrivacyStore = competitionWriter ? competitionStoreForEnvironment(competitionWriter, appEnv) : null;
const competitionStore = process.env.COMPETITIONS_ENABLED === 'true' ? competitionPrivacyStore : null;
// Staging controls write exposure separately from retention duties. Keep privacy mode
// on when hiding either feature once this environment has accepted Pod content.
const podConversationMode = process.env.POD_CONVERSATION_MODE;
const podFeedMode = process.env.POD_FEED_MODE;
const podFriendlyChallengesEnabled = podFriendlyChallengesFromEnvironment(process.env);
const podToPlayerConfiguration = podToPlayerConfigurationFromEnvironment(process.env);
// Keep existing inbox access and recoverable work during a delivery pause.
const communityUpdatesMode = process.env.POD_COMMUNITY_UPDATES_MODE;
const communityUpdatesEnabled = appEnv === 'staging' && ['read', 'on'].includes(communityUpdatesMode);
const podPrivacyRequired = appEnv === 'staging' && (communityUpdatesEnabled
  || ['on', 'read'].includes(podToPlayerConfiguration.podToPlayerMode)
  || [podConversationMode, podFeedMode].some(mode => ['privacy', 'on'].includes(mode)));
// Keep retained Social records exportable and erasable even when every
// pilot switch is removed. This does not turn on the Pod or Social routes.
const socialOptions = accountHistory ? communitySocialStagingOptions(process.env) : {};
const retainPodData = podPrivacyRequired || Boolean(socialOptions.communitySocialRehearsal);
const podRegistry = retainPodData && typeof competitionPrivacyStore?.page === 'function'
  ? new PodGroupRegistry({ store: competitionPrivacyStore, reportStore: accountHistory.store }) : null;
const trackerSetups = podRegistry ? new TrackerSetupStore({
  store: accountHistoryStoreForEnvironment(ledger, appEnv),
  // This server only wires terminal tracker cleanup. Ordinary setup access is not mounted.
  authorize: () => false,
}) : null;
const podContentPrivacy = retainPodData ? { registry: podRegistry, setups: trackerSetups } : undefined;
// Existing shared identities must remain erasable after a feature rollback.
// Keep global Pod policy changes off even during a roster-scoped Social trial.
const podPolicyWritesEnabled = false;
const competitionEraser = competitionPrivacyStore ? new Competitions({ store: competitionPrivacyStore, podPolicyWritesEnabled,
  podOwnershipEnabled: ["staging", "production"].includes(appEnv), podContentEraser: podRegistry }) : null;
const nearbyStagingCohort = nearbyStagingCohortFromEnvironment(process.env);
const trialCheck = appEnv === 'staging' && process.env.POD_COMMUNITY_SOCIAL_MODE === 'preflight';
const pinnedTrial = socialOptions.communitySocialRehearsal === 'on'
  && process.env.POD_COMMUNITY_SOCIAL_SCOPE?.startsWith('sha256:');

// A preflight is read-only and never activates Social. Recheck the pinned
// cohort before serving it, including on a later configuration restart.
async function verifyTrial() {
  if (!nearbyStagingCohort || !accountHistory || !competitionStore || !podRegistry
      || process.env.POD_COMMUNITY_PUBLIC_MODE === 'on' || process.env.POD_COMMUNITY_WEB_PUSH_MODE === 'on') {
    return { ready: false, prerequisites: false };
  }
  let timeout;
  try {
    const result = await Promise.race([
      trialReadiness({ cohort: nearbyStagingCohort, accountHistory, competitions: competitionEraser, registry: podRegistry }),
      new Promise(resolve => { timeout = setTimeout(() => resolve({ ready: false, timeout: true }), 15000); }),
    ]);
    return result;
  } catch {
    return { ready: false, unavailable: true };
  } finally {
    clearTimeout(timeout);
  }
}
if (pinnedTrial) {
  const verified = await verifyTrial();
  if (!verified.ready) socialOptions.communitySocialRehearsal = 'privacy';
  console.log('Community staging check', JSON.stringify(verified));
}
const appearanceSkins = await loadAppearanceSkins({
  path: resolve(staticDir, "appearance-collection.enc"),
  key: process.env.APPEARANCE_PACK_KEY || (appEnv === "staging" ? process.env.STAGING_APPEARANCE_PACK_KEY : ""),
}).catch(() => {
  console.warn("Appearance pack could not be loaded");
  return [];
});
const rewards = [
  ["Night Watch", "Night Shift and Deep Into the Night", loadNightWatchSkin],
  ["Prismatic Confluence", "The Prismatic Path", loadPrismaticConfluenceSkin],
];
for (const [name, achievement, load] of rewards) {
  try {
    appearanceSkins.push(await load());
    console.info(`Loaded ${name} for ${achievement} (${appearanceSkins.length} achievement skins available).`);
  } catch (error) {
    console.warn(`${name} could not be loaded:`, error.message);
  }
}
const studioReleaseRegistry = createHostedStudioReleases({
  environment: appEnv === 'staging' ? 'staging' : 'public', ledger, accountHistory, accountVerifier,
});
const vapid = { publicKey: process.env.POD_WEB_PUSH_PUBLIC_KEY, privateKey: process.env.POD_WEB_PUSH_PRIVATE_KEY,
  subject: process.env.POD_WEB_PUSH_CONTACT };
const webPushTransport = appEnv === 'staging' && process.env.POD_COMMUNITY_WEB_PUSH_MODE === 'on'
  && /^mailto:[^\s@]+@[^\s@]+$/.test(vapid.subject ?? '') && /^[\w-]{43}$/.test(vapid.privateKey ?? '')
  ? { publicKey: vapid.publicKey, send: endpoint => sendNotification({ endpoint }, null, { TTL: 30, timeout: 5000, vapidDetails: vapid }) }
  : null;
const { server, service, competitions, competitionTables, closePrivateChallengeLive } = createRealtimeServer({
  webPushTransport,
  studioReleaseRegistry, studioRewardSkins: studioReleaseRegistry.rewardSkins, studioReservedSkins: studioReleaseRegistry.reservedSkins,
  ...streamLimits, appEnv, staticDir, ledger, appearanceCatalog, accountVerifier, accountHistory, appearanceSkins,
  durableRecoveryEnabled, competitionStore, competitionEraser, podPolicyWritesEnabled, lookupCommanderIdentity: createLocalCommanderIdentityLookup(cardIdentityIndex),
  podContentPrivacy, podConversationEnabled: podPrivacyRequired && podConversationMode === 'on',
  ...socialOptions,
  deckRating: socialOptions.communitySocialRehearsal === 'on' ? deckRatingFromEnvironment(process.env) : undefined,
  nearbyStagingCohort,
  publicStagingGames: publicGamesFromEnvironment(process.env),
  publicGuestMode: process.env.POD_COMMUNITY_PUBLIC_GUESTS,
  podChallengesEnabled: podPrivacyRequired && process.env.POD_CHALLENGE_MODE === 'on',
  podScopedChallengeAccessEnabled: podFriendlyChallengesEnabled, podFriendlyChallengesEnabled,
  podPlayerToPodHandoffEnabled: podPlayerToPodHandoffFromEnvironment(process.env),
  podToPodHandoffEnabled: podToPodHandoffFromEnvironment(process.env),
  ...podToPlayerConfiguration,
  podFeedEnabled: podPrivacyRequired && podFeedMode === 'on',
  communityUpdatesEnabled, communityUpdatesDeliveryEnabled: communityUpdatesMode === 'on',
  communityMentionsEnabled: appEnv === 'staging' && process.env.POD_COMMUNITY_MENTIONS_MODE === 'on',
  // Entry stays default-off; retained copies remain readable/exportable/erasable.
  podGameStoriesEnabled: podPrivacyRequired && process.env.POD_GAME_STORY_MODE === 'on',
});
const competitionRecovery = competitions ? new CompetitionRecovery({ domain: competitions, tables: competitionTables }) : null;
const competitionTimer = competitionRecovery ? setInterval(() => { void competitionRecovery.tick(); }, 15_000) : null;
competitionTimer?.unref();
const sweepTimer = setInterval(() => service.sweep(), 30_000);
sweepTimer.unref();

server.listen(port, "0.0.0.0", () => {
  console.log(`Fivefold Arc realtime server listening on port ${port}`);
  // Optional storage discovery must never delay casual Table availability.
  void competitionRecovery?.tick();
  if (trialCheck) void verifyTrial().then(result => {
    const pin = result.ready ? stagingScopePin(nearbyStagingCohort) : undefined;
    console.log('Community staging preflight', JSON.stringify({ ...result, pin }));
  });
});

async function shutdown() {
  clearInterval(sweepTimer);
  if (competitionTimer) clearInterval(competitionTimer);
  for (const connection of service.connections.values()) service.closeStreams(connection, "server_shutdown");
  closePrivateChallengeLive();
  await new Promise((resolve) => server.close(resolve));
  await ledger.flush();
  await service.tableDeviceActivity.flush();
  await competitionWriter?.flush();
  counterWriteMonitor.stop();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
