import { communityScreenLoader } from './community-screen-loader.mjs?v=1';
import { createDeckGameNotes, clearDeckGameNotes } from './deck-game-notes.mjs?v=1';
import { clearDeckReviewReceipts } from './deck-review-receipts.mjs?v=1';
import { createWeeklyScheduleRequest } from './community-weekly-schedule.mjs?v=4';
import { createCommunityAvailabilityRequest, mountCommunityAvailability, clearCommunityAvailability } from './community-availability.mjs?v=11';
import { createCommunityPersonalModerationRequest, mountPersonalModeration } from './community-personal-moderation.mjs?v=4';
import { createPlannedDecksRequest, mountPlannedDecks } from './pod-planned-decks.mjs?v=19';
import { clearDeckSelection, readPlannedDeckChoices } from './deck-selection.mjs?v=16';
import { mountDeckMatch } from './deck-match.mjs?v=15';
import { RealtimeAdapter, apiBaseFromPage } from './realtime.js?v=99';
import { eliminationUndoPresentation } from './elimination-undo.js?v=1';
import { captureLocalElimination, rememberLocalElimination, advanceLocalElimination, undoLocalElimination } from './local-elimination-undo.js?v=1';
import { LifeAdjustmentBatcher } from './life-adjustment-batcher.js?v=75';
import { rollPhysicalD20s, stopPhysicalD20s } from './dice-roll-3d.js?v=114';
import { connectionPresentation } from './connection-state.js?v=1';
import { createInteractionAdvice } from './card-interaction-advice.js?v=1';
import { commanderFallbackLabel } from './commander-source-flow.js?v=1';
import { currentAccountSession, restoredAccountSession, isAccountSessionCurrent, subscribeAccountSessionInvalidation, emailAccountSession, googleAccountSession, sendAccountPasswordReset, signOutAccount, validateAccountPassword } from './account-auth.js?v=8';
import { createAccountDeletionRecovery } from './account-deletion-recovery.js?v=2';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_POD_REPLIES_HEADER, COMMUNITY_UPDATES_REPRESENTATION, completeAccountExport, validateCommunityInboxExportPage, validateCommunityInboxStatePage } from './account-export-contract.mjs?v=9';
import { createAccountScreen, saveRegistrationPreferredName } from './create-account.js?v=2';
import { JoinQrScanner } from './join-qr-scanner.js?v=5';
import { GameWakeLock } from './game-wake-lock.js?v=1';
import { applyCollectionVisual } from './collection-visual.js?v=4';
import { createCompetitionHub } from './competition-ui.js?v=98';
import { createGameAlertPause, retireBrowserSubscription } from './game-alert-pause.mjs?v=3';
import { createCommunityInboxRequest } from './community-inbox-request.mjs?v=36';
import { createPrivateChallengeRequest } from './private-challenge-request.mjs?v=2';
import { mountPrivateChallengeView } from './private-challenge-view.mjs?v=3';
import { createNearbyRequest } from './nearby-request.mjs?v=27';
import { mountRequestActivity, forgetRequestActivity } from './community-request-activity.mjs?v=3';
import { createCommunitySocialRequest } from './community-social-request.mjs?v=26';
import { mountCommunitySocial, renderPersonalPost } from './community-social-view.mjs?v=11';
import { mountNearbyView } from './nearby-view.mjs?v=73';
import { mountNearbyPublication } from './nearby-publication-view.mjs?v=21';
import { createPublicIntroductionRequest, parseIntroductionFragment } from './public-introduction-request.mjs?v=6';
import { mountPublicIntroduction } from './public-introduction-view.mjs?v=21';
import { mountPublicReportReview } from './public-report-review-view.mjs?v=10';
import { createPublicReviewRequest, createIntroductionReportRequest, parseIntroductionReportFragment, createComePlayReportRequest, parseComePlayReportFragment,
  createNearbyPlayerReportRequest, parseNearbyPlayerReportFragment,
  createNearbyPodReportRequest, parseNearbyPodReportFragment } from './public-introduction-report-request.mjs?v=21';
import { mountIntroductionReport } from './public-introduction-report-view.mjs?v=20';
import { createExternalAttendanceRequest, parseExternalAttendanceFragment } from './external-attendance-request.mjs?v=5';
import { mountExternalAttendance } from './external-attendance-view.mjs?v=4';
import { createComePlayBrowseRequest, createPublicComePlayRequest, parseComePlayFragment } from './public-come-play-request.mjs?v=13';
import { mountPublicComePlay } from './public-come-play-view.mjs?v=12';
import { createVenueFavorites, forgetVenueFavorites } from './come-play-venue-favorites.mjs?v=1';
import { mountComePlayBrowse } from './come-play-browse-view.mjs?v=9';
import { createPlayingNowRequest, parsePlayingNowFragment } from './playing-now-request.mjs?v=5';
import { mountPlayingNow } from './playing-now-view.mjs?v=9';
import { mountCommunityUpdatesFlow } from './community-updates-flow.mjs?v=61';
import { createPodGroupRequest, createPodFeedRequest, createPodDiscussionsRequest } from './pod-group-request.mjs?v=37';
import { mountPodGroupView } from './pod-group-view.mjs?v=66';
import { mountMeetupInvitationSettings } from './meetup-invitation-settings.mjs?v=2';
import { mountPodFeedView } from './pod-feed-view.mjs?v=7';
import { HISTORY_OPEN_SIZE } from './pod-history-loading.mjs?v=4';
import { capturePodStoryExportEntries } from './pod-game-story.mjs?v=5';
import { captureOwnedPodReport } from './pod-report-values.mjs?v=3';
import { parseCompetitionFragment } from './competition-model.mjs?v=3';
import { createAppearanceCatchUp } from './appearance-catch-up.js?v=2';
import { createDialLayout } from './dial-layout.js?v=10';
import { bindDialSideTaps } from './dial-side-zones.js?v=2';
import { bindDialTouchGuard } from './dial-touch-guard.js?v=1';
import { nextGameStarterPolicy } from './next-game-starter.js?v=1';
import { tournamentTableFlow } from './tournament-table-flow.mjs?v=1';
import { renderSeatOrder } from './seat-order.js?v=1';
import { renderIntermissionPanel } from './intermission-panel.js?v=1';
import { manaIdentity, manaSymbol } from './mana-symbols.js?v=1';
import { mountColorFilters, openDeckBoxes, renderDeckLibrary as renderSavedDeckLibrary } from './deck-library-view.js?v=4';
import { mountExplorationCommission } from './exploration-commission.js?v=1';
import { createRendererBridge, normalizePreviewFixture, previewMessageAllowed } from './renderer-bridge.js?v=11';

const appearancePreviewMode = new URLSearchParams(location.search).get('appearance-preview') === '1';
const appearanceParams = new URLSearchParams(location.search);
const practiceRelease = appearancePreviewMode ? appearanceParams.get('practice-release') : null;
const phoneLayoutSessionId = /^[A-Za-z0-9_-]{12,40}$/.test(appearanceParams.get('phone-layout') || '') ? appearanceParams.get('phone-layout') : '';
const MODES = ['life', 'commander', 'radiation', 'poison', 'energy', 'generic'];
const LOCAL_DEMO_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const LOCAL_DEMO_STATE_KEY = 'fivefold-arc-test-state';
const INTERFACE_STYLE_KEY = 'fivefold-arc:interface-style';
const DEVICE_APPEARANCE_KEY = 'fivefold-arc:device-appearance';
const STAGING_REVIEW_CHOICE_KEY = 'fivefold-arc:staging-appearance-review-choice';
const SCREEN_AWAKE_KEY = 'fivefold-arc:screen-awake';
const DEVELOPER_MODE_KEY = 'fivefold-arc:developer-mode';
const IDENTITY_ORDER = ['W', 'U', 'B', 'R', 'G'];
const IDENTITY_COLORS = { W: '#efe4c7', U: '#67a6d5', B: '#a089bd', R: '#d57a68', G: '#70a97a' };
const ELIMINATION_ART = { life: 'assets/elimination-skull-v1.png', poison: 'assets/elimination-skull-poison-v1.png', commander: 'assets/elimination-skull-commander-v1.png' };
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const dom = {
  deckBoxes: $('#deckBoxes'),
  nextGameStarter: $('#nextGameStarter'), nextGameStarterHelp: $('#nextGameStarterHelp'), cancelNextGameStartButton: $('#cancelNextGameStartButton'),
  intermissionSetupButton: $('#intermissionSetupButton'), commanderSetupTitle: $('#commanderSetupTitle'), commanderSetupEyebrow: $('#commanderSetupEyebrow'), commanderSetupStatus: $('#commanderSetupStatus'),
  undoEliminationButton: $('#undoEliminationButton'), eliminationUndoStatus: $('#eliminationUndoStatus'),
  views: $$('.view'), landing: $('#landingView'), create: $('#createView'), join: $('#joinView'), joinSeatView: $('#joinSeatView'), lobby: $('#lobbyView'), lobbyMount: $('#lobbyMount'), game: $('#gameView'), joinCodeForm: $('#joinCodeForm'), joinCodeStatus: $('#joinCodeStatus'), scanJoinQrButton: $('#scanJoinQrButton'), joinQrScannerDialog: $('#joinQrScannerDialog'), joinQrScannerVideo: $('#joinQrScannerVideo'), joinQrScannerStatus: $('#joinQrScannerStatus'), joinQrCameraFallback: $('#joinQrCameraFallback'), joinQrCameraInput: $('#joinQrCameraInput'), savedTables: $('#savedTables'), savedTablesList: $('#savedTablesList'), quickTestButton: $('#quickTestButton'), localSimulationField: $('#localSimulationField'),
  connectionButton: $('#connectionButton'), connectionText: $('#connectionText'), connectionDialog: $('#connectionDialog'), connectionDetail: $('#connectionDetail'), tableActionDialog: $('#tableActionDialog'), tableActionDetail: $('#tableActionDetail'), editPlayerNameButton: $('#editPlayerNameButton'), editPlayerNameDialog: $('#editPlayerNameDialog'), editPlayerNameForm: $('#editPlayerNameForm'), editPlayerName: $('#editPlayerName'), eliminatePlayerButton: $('#eliminatePlayerButton'), eliminatePlayerDialog: $('#eliminatePlayerDialog'), eliminatePlayerForm: $('#eliminatePlayerForm'), eliminatePlayerSeat: $('#eliminatePlayerSeat'), eliminatePlayerReason: $('#eliminatePlayerReason'), eliminatePlayerDetail: $('#eliminatePlayerDetail'), leaveTableButton: $('#leaveTableButton'), leaveTableDialog: $('#leaveTableDialog'), confirmLeaveTableButton: $('#confirmLeaveTableButton'),
  playerCountChoices: $('#playerCountChoices'), createName: $('#createName'), joinSeat: $('#joinSeat'), joinName: $('#joinName'), joinSeatClaim: $('#joinSeatClaim'), activeSeat: $('#activeSeat'), localSimulation: $('#localSimulation'), roundLimitMinutes: $('#roundLimitMinutes'), createCommanderNames: $('#createCommanderNames'), joinCommanderNames: $('#joinCommanderNames'), gameCommanderNames: $('#gameCommanderNames'), createDeckField: $('#createDeckField'), createDeck: $('#createDeck'), joinDeckField: $('#joinDeckField'), joinDeck: $('#joinDeck'),
  podStrip: $('#podStrip'), podLabel: $('#podLabel'), modeTitle: $('#modeTitle'), mainValue: $('#mainValue'), dialControls: $('#dialControls'), dialGesture: $('#dialGesture'),
  counterContext: $('#counterContext > span') || $('#counterContext'), statusMessage: $('#statusMessage'), lethalMark: $('#lethalMark'), lethalImage: $('#lethalMark img'), eliminationOutcome: $('#eliminationOutcome'), lifeChangeIndicator: $('#lifeChangeIndicator'), sourcePanel: $('#sourcePanel'), commanderSourceDialog: $('#commanderSourceDialog'), commanderSourceTitle: $('#commanderSourceTitle'), commanderSourceDetail: $('#commanderSourceDetail'), commanderSourceList: $('#commanderSourceList'), inspectionNotice: $('#inspectionNotice'), commanderDamageDetails: $('#viewCommanderDamageButton'), sideSeats: $('#sideSeats'),
  activeSeatBar: $('#activeSeatBar'), gameMenu: $('#gameMenu'), gameMenuBackdrop: $('#gameMenuBackdrop'), moreButton: $('#moreButton'), tableSkinMenuField: $('#tableSkinMenuField'), tableSkinMenu: $('#tableSkinMenu'), deviceAppearanceField: $('#deviceAppearanceField'), deviceAppearanceChoice: $('#deviceAppearanceChoice'), viewCelebrationButton: $('#viewCelebrationButton'),
  disconnectBanner: $('#disconnectBanner'), syncBanner: $('#syncBanner'), coinTossNotice: $('#coinTossNotice'), victoryNotice: $('#victoryNotice'), intermission: $('#intermissionView'), intermissionPanel: $('#intermissionPanel'), intermissionTitle: $('#intermissionTitle'), intermissionDetail: $('#intermissionDetail'), intermissionInvite: $('#intermissionInvite'), intermissionInviteCode: $('#intermissionInviteCode'), copyIntermissionJoinLinkButton: $('#copyIntermissionJoinLinkButton'), showIntermissionJoinQrButton: $('#showIntermissionJoinQrButton'), intermissionRoster: $('#intermissionRoster'), intermissionReadyButton: $('#intermissionReadyButton'), intermissionStartButton: $('#intermissionStartButton'), intermissionLeaveButton: $('#intermissionLeaveButton'), intermissionLeaveDialog: $('#intermissionLeaveDialog'), intermissionLeaveForm: $('#intermissionLeaveForm'), coinTossButton: $('#coinTossButton'), coinTossDialog: $('#coinTossDialog'), coinTossResult: $('#coinTossResult'), tossAgainButton: $('#tossAgainButton'), resetDialog: $('#resetDialog'), resetTitle: $('#resetTitle'), resetDetail: $('#resetDetail'), confirmResetButton: $('#confirmResetButton'), saveGameButton: $('#saveGameButton'), saveGameDeck: $('#saveGameDeck'), commanderSetupButton: $('#commanderSetupButton'), backToSetupButton: $('#backToSetupButton'), declareWinnerButton: $('#declareWinnerButton'), declareWinnerDialog: $('#declareWinnerDialog'), declareWinnerForm: $('#declareWinnerForm'), confirmWinnerButton: $('#confirmWinnerButton'), tieOption: $('#tieOption'), tieDetail: $('#tieDetail'), winnerSeat: $('#winnerSeat'), winnerReason: $('#winnerReason'), victoryDialog: $('#victoryDialog'), victoryArt: $('.victory-art'), victoryEyebrow: $('#victoryEyebrow'), victoryTitle: $('#victoryTitle'), victoryDetail: $('#victoryDetail'), personalMatchMoment: $('#personalMatchMoment'), personalMatchArt: $('#personalMatchArt'), personalMatchMomentTitle: $('#personalMatchMomentTitle'), personalMatchMomentLine: $('#personalMatchMomentLine'), personalMatchMomentFact: $('#personalMatchMomentFact'),
  lobbyControls: $('#lobbyControls'), lobbyStatus: $('#lobbyStatus'), lobbyInviteCode: $('#lobbyInviteCode'), lobbyRoster: $('#lobbyRoster'), copyLobbyJoinLinkButton: $('#copyLobbyJoinLinkButton'), showJoinQrButton: $('#showJoinQrButton'), showJoinQrMenuButton: $('#showJoinQrMenuButton'), firstPlayerOptions: $('#firstPlayerOptions'), startingSeatField: $('#startingSeatField'), startingSeat: $('#startingSeat'), chooseFirstButton: $('#chooseFirstButton'), winnerFirstButton: $('#winnerFirstButton'), randomFirstButton: $('#randomFirstButton'), startGameButton: $('#startGameButton'), nextGameConfirmDialog: $('#nextGameConfirmDialog'), nextGameConfirmForm: $('#nextGameConfirmForm'), nextGameConfirmDetail: $('#nextGameConfirmDetail'), nextGameConfirmRoster: $('#nextGameConfirmRoster'), confirmNextGameStart: $('#confirmNextGameStart'), startingRollDialog: $('#startingRollDialog'), startingRollStatus: $('#startingRollStatus'), rollMyD20Button: $('#rollMyD20Button'), startingRollCanvas: $('#startingRollCanvas'), startingRollFinalDice: $('#startingRollFinalDice'), startingRollOverlays: $('#startingRollOverlays'), startingRollLive: $('#startingRollLive'), turnCueDialog: $('#turnCueDialog'), turnCueForm: $('#turnCueForm'), turnSoundDialog: $('#turnSoundDialog'), turnSoundForm: $('#turnSoundForm'), turnSoundChoice: $('#turnSoundChoice'), turnSoundVolume: $('#turnSoundVolume'), turnSoundVolumeValue: $('#turnSoundVolumeValue'), previewTurnSoundButton: $('#previewTurnSoundButton'), turnSoundPreferencesButton: $('#turnSoundPreferencesButton'), turnBanner: $('#turnBanner'), turnLabel: $('#turnLabel'), turnPlayer: $('#turnPlayer'), turnElapsed: $('#turnElapsed'), gameTimer: $('#gameTimer'), lastTurnSummary: $('#lastTurnSummary'), turnActions: $('#turnActions'), endTurnButton: $('#endTurnButton'), undoTurnButton: $('#undoTurnButton'), pauseTurnButton: $('#pauseTurnButton'), toggleTurnTrackingButton: $('#toggleTurnTrackingButton'), toggleTurnCuesButton: $('#toggleTurnCuesButton'), toggleDeviceCuesButton: $('#toggleDeviceCuesButton'), toggleTouchFeedbackButton: $('#toggleTouchFeedbackButton'), turnActionDetail: $('#turnActionDetail'),
  commanderCountDialog: $('#commanderCountDialog'), commanderCountDetail: $('#commanderCountDetail'), commanderCountForm: $('#commanderCountForm'), saveCommanderCountButton: $('#saveCommanderCountButton'), commanderDeckField: $('#commanderDeckField'), commanderDeck: $('#commanderDeck'), joinQrDialog: $('#joinQrDialog'), joinQrImage: $('#joinQrImage'), joinQrCode: $('#joinQrCode'), shareJoinLinkButton: $('#shareJoinLinkButton'), copyJoinLinkButton: $('#copyJoinLinkButton'),
  commanderTaxQuickButton: $('#commanderTaxQuickButton'), commanderTaxDialog: $('#commanderTaxDialog'), commanderTaxDetail: $('#commanderTaxDetail'), commanderTaxList: $('#commanderTaxList'), toggleInterfaceStyleButton: $('#toggleInterfaceStyleButton'),
  toggleScreenAwakeButton: $('#toggleScreenAwakeButton'), screenAwakeState: $('#screenAwakeState'),
  cardCameraButton: $('#cardCameraButton'), cardCameraDialog: $('#cardCameraDialog'), cardAdvisorForm: $('#cardAdvisorForm'), firstCardTitle: $('#firstCardTitle'), secondCardTitle: $('#secondCardTitle'), interactionSituation: $('#interactionSituation'), cardLookupStatus: $('#cardLookupStatus'), cardLookupResult: $('#cardLookupResult'), achievementDialog: $('#achievementDialog'), achievementTitle: $('#achievementTitle'), achievementSummary: $('#achievementSummary'), achievementUnlockList: $('#achievementUnlockList'),
  customLifeButton: $('#customLifeButton'), customLifeDialog: $('#customLifeDialog'), customLifeForm: $('#customLifeForm'), customLifeAmount: $('#customLifeAmount'), cancelCustomLifeButton: $('#cancelCustomLifeButton'), radiationDialog: $('#radiationDialog'), radiationForm: $('#radiationForm'), radiationDetail: $('#radiationDetail'), radiationNonlandCount: $('#radiationNonlandCount'), resolveRadiationButton: $('#resolveRadiationButton'), playtestNotesButton: $('#playtestNotesButton'), playtestRecapButton: $('#playtestRecapButton'), fieldTestButton: $('#fieldTestButton'), markDevelopmentButton: $('#markDevelopmentButton'), fieldTestDialog: $('#fieldTestDialog'), fieldTestForm: $('#fieldTestForm'), fieldTestStatus: $('#fieldTestStatus'), savedPlaytestsButton: $('#savedPlaytestsButton'), lockDeveloperModeButton: $('#lockDeveloperModeButton'), developerModeDialog: $('#developerModeDialog'), developerModeForm: $('#developerModeForm'), developerModeKey: $('#developerModeKey'), developerModeStatus: $('#developerModeStatus'), unlockDeveloperModeButton: $('#unlockDeveloperModeButton'), refreshTableButton: $('#refreshTableButton'), playtestNotesDialog: $('#playtestNotesDialog'), playtestNotesForm: $('#playtestNotesForm'), playtestNotesList: $('#playtestNotesList'), playtestNoteText: $('#playtestNoteText'), playtestNoteStatus: $('#playtestNoteStatus'), playtestRecapDialog: $('#playtestRecapDialog'), playtestRecapContent: $('#playtestRecapContent'), savedPlaytestsDialog: $('#savedPlaytestsDialog'), savedPlaytestsContent: $('#savedPlaytestsContent')
};
const winnerCondition = $('#winnerCondition');
const dialLayout = createDialLayout(dom.game, dom.mainValue);
dom.lobbyMount.append(dom.lobbyControls);
const transport = new RealtimeAdapter({ apiBase: apiBaseFromPage() });
let tournamentTableContext = null;
const tournamentRoundButton = $('#tournamentRoundButton');
const returnToTournamentButton = $('#returnToTournamentButton');
const podConversationRequests = createPodGroupRequest({
  getAccountAccess: currentPersonalAccess,
  isAccountAccessCurrent: isPersonalLeaseCurrent,
  getAccountToken: personalAccountToken,
  fetchImpl: (path, init) => fetch(path, init),
});
const podFeedRequests = createPodFeedRequest({
  getAccountAccess: currentPersonalAccess,
  isAccountAccessCurrent: isPersonalLeaseCurrent,
  getAccountToken: personalAccountToken,
  fetchImpl: (path, init) => fetch(path, init),
});
const podDiscussionsRequests = createPodDiscussionsRequest({
  getAccountAccess: currentPersonalAccess,
  isAccountAccessCurrent: isPersonalLeaseCurrent,
  getAccountToken: personalAccountToken,
  fetchImpl: (path, init) => fetch(path, init),
});
const communityUpdatesRequests = createCommunityInboxRequest({
  getAccountAccess: currentPersonalAccess, isAccountAccessCurrent: isPersonalLeaseCurrent,
  getAccountToken: personalAccountToken, fetchImpl: (path, init) => fetch(path, init),
});
const privateChallengeOptions = {
  getAccountAccess: currentPersonalAccess, isAccountAccessCurrent: isPersonalLeaseCurrent,
  getAccountToken: personalAccountToken, fetchImpl: (path, init) => fetch(path, init),
};
const gameAlerts = createGameAlertPause({
  openDevice: () => createCommunityInboxRequest(privateChallengeOptions).openDevice(),
  getAccess: currentPersonalAccess,
  getSubscription: async () => (await globalThis.navigator?.serviceWorker?.getRegistration?.())?.pushManager?.getSubscription(),
  crypto: globalThis.crypto, timers: window, tab: () => window.sessionStorage,
});
const privateChallengeRequests = createPrivateChallengeRequest(privateChallengeOptions);
const nearbyRequests = createNearbyRequest(privateChallengeOptions);
const introductionRequests = createPublicIntroductionRequest(privateChallengeOptions);
const introductionReportRequests = createIntroductionReportRequest(privateChallengeOptions);
const externalAttendanceRequests = createExternalAttendanceRequest(privateChallengeOptions);
const comePlayRequests = createPublicComePlayRequest(privateChallengeOptions);
const comePlayBrowseRequests = createComePlayBrowseRequest(privateChallengeOptions);
const comePlayReportRequests = createComePlayReportRequest(privateChallengeOptions);
const nearbyPlayerReportRequests = createNearbyPlayerReportRequest(privateChallengeOptions);
const nearbyPodReportRequests = createNearbyPodReportRequest(privateChallengeOptions);
const mountNearbyPlayerReport = options => mountIntroductionReport({ ...options, nearbyPlayer: true, handle: nearbyPlayerReportRequests.open() });
const mountNearbyPodReport = options => mountIntroductionReport({ ...options, nearbyPod: true, handle: nearbyPodReportRequests.open() });
const mountComePlayReport = options => mountIntroductionReport({ ...options, comePlay: true, handle: comePlayReportRequests.open() });
const mountIntroductionReview = options => mountIntroductionReport({ ...options, handle: introductionReportRequests.open(),
  openIntroduction: () => introductionRequests.open() });
const mountComePlayCard = options => mountPublicComePlay({ ...options, handle: comePlayRequests.open(),
  mountSeatView: seat => mountExternalAttendance({ ...seat, handle: externalAttendanceRequests.open() }),
  reports: {
  probe: () => createComePlayReportRequest(privateChallengeOptions).open(), mount: mountComePlayReport,
} });
const playingNowRequests = createPlayingNowRequest(privateChallengeOptions);
let homeEntryProbe;
let comePlayBrowseHomeProbe;
// The single pending public link follows the most recent deliberate open.
let pendingIntroductionLink = null, introductionRestoreReady = false, startupIntroductionPending = false;
let requestActivityReady = false;
const lazyScreen = communityScreenLoader(privateChallengeOptions);
const competitionHub = createCompetitionHub({
  mountRequestActivity: options => mountRequestActivity({ ...options,
    canShow: () => requestActivityReady && activeTableRecoveryEpoch === null && !awaitingConfirmedResync
      && !(state?.turn?.gameStarted && !state.gameResult && (state.lifecycle?.status ?? 'playing') === 'playing') }),
  openCommunitySocial: () => createCommunitySocialRequest(privateChallengeOptions).open(),
  mountDeckTable: lazyScreen(() => import('./deck-table-view.mjs?v=15'),
    ({ mountDeckTable }, options) => mountDeckTable({ ...options,
      openDeclarations: child => mountPlannedDecks({ ...child, mine: true,
        handle: createPlannedDecksRequest(privateChallengeOptions).open() }) })),
  mountCommunitySocial, renderPersonalPost,
  mountPersonalDiscussion: lazyScreen(() => import('./community-personal-discussion.mjs?v=7'),
    ({ mountPersonalDiscussion }, options) => mountPersonalDiscussion(options)),
  mountPersonalMentions: lazyScreen(() => import('./community-personal-mentions.mjs?v=3'),
    ({ mountPersonalMentions }, options) => mountPersonalMentions(options)),
  mountContributions: lazyScreen(() => import('./community-contributions.mjs?v=1'),
    ({ mountContributions }, options) => mountContributions(options)),
  mountMyResponses: lazyScreen(() => import('./community-my-responses.mjs?v=1'),
    ({ mountMyResponses }, options) => mountMyResponses(options)),
  readPrivateDeckLibrary: () => matchingDeckReader(currentPersonalAccess(), { includeVersions: false })(),
  openPrivateDeckLists: lazyScreen(() => import('./community-private-deck-lists.mjs?v=23'),
    ({ mountPrivateDeckLists, createPrivateDeckListsRequest }, options, open) => mountPrivateDeckLists({ ...options,
      gameNotes: createDeckGameNotes({ accountId: currentPersonalAccess().targetAccountId, isCurrent: options.isCurrent }),
      handle: open(createPrivateDeckListsRequest(privateChallengeOptions)) })),
  openPersonalMessages: lazyScreen(() => import('./community-personal-messages.mjs?v=11'),
    ({ mountPersonalMessages, createPersonalMessagesRequest }, options, open) => mountPersonalMessages({ ...options,
      loadDecks: matchingDeckReader(currentPersonalAccess()),
      handle: open(createPersonalMessagesRequest(privateChallengeOptions)) })),
  openPersonalModeration: options => mountPersonalModeration({ ...options,
    handle: createCommunityPersonalModerationRequest(privateChallengeOptions).open() }),
  async checkPersonalReviewer() {
    const handle = createCommunityPersonalModerationRequest(privateChallengeOptions).open();
    try { return (await handle.reviewer()).reviewer === true; }
    finally { handle.close(); }
  },
  getSession: () => ({ code: transport.roomCode, seatId: transport.seatId, connectionId: transport.connectionId, sessionEpoch: transport.sessionEpoch, snapshot: transport.snapshot }),
  getPendingSeatAssociation: currentSeatAssociation,
  getAccountToken: personalAccountToken,
  getAccountAccess: currentPersonalAccess,
  waitForInitialAccount: () => initialAccountReady,
  isAccountAccessCurrent: isPersonalLeaseCurrent,
  mountPrivateChallenges: options => mountPrivateChallengeView({ ...options, showBack: false, handle: privateChallengeRequests.open() }),
  mountNearby: options => mountNearbyView({ ...options, handle: nearbyRequests.open({ visit: true, matchingEnabled: !!options.openSocial }),
    openAvailability: options.openSocial ? settings => {
      const lease = currentPersonalAccess();
      requirePersonalLease(lease);
      return mountCommunityAvailability({ ...settings, accountId: lease.targetAccountId,
        isCurrent: () => settings.isCurrent() && isPersonalLeaseCurrent(lease),
        scheduleHandle: createWeeklyScheduleRequest(privateChallengeOptions).open(),
        handle: createCommunityAvailabilityRequest(privateChallengeOptions).open() });
    } : undefined,
    loadMatchingDecks: options.openSocial ? matchingDeckReader(currentPersonalAccess(), { pairHints: true }) : undefined,
    mountSeatView: seat => mountExternalAttendance({ ...seat, handle: externalAttendanceRequests.open() }),
    mountPlayerReport: mountNearbyPlayerReport, probePlayerReport: () => createNearbyPlayerReportRequest(privateChallengeOptions).open(),
    mountPodReport: mountNearbyPodReport, probePodReport: () => createNearbyPodReportRequest(privateChallengeOptions).open(),
    createPlanReader: podId => createPodDiscussionsRequest(privateChallengeOptions).open(podId, { limit: 20 }) }),
  mountPublicIntroduction: options => mountPublicIntroduction({ ...options, handle: introductionRequests.open(),
    openReport: () => introductionReportRequests.open() }),
  mountIntroductionReport: mountIntroductionReview,
  mountPublicReview: options => mountPublicReportReview({ ...options, handle: createPublicReviewRequest(privateChallengeOptions).open(),
    onUnavailable() {
      options.onUnavailable();
      if (!document.hidden) refreshComePlayBrowseEntry(homeAccountSignedIn);
    },
    reviewers: { introduction: mountIntroductionReview, 'come-play': mountComePlayReport,
      'nearby-player': mountNearbyPlayerReport, 'nearby-pod': mountNearbyPodReport } }),
  mountExternalAttendance: options => mountExternalAttendance({ ...options, handle: externalAttendanceRequests.open() }),
  mountPublicComePlay: mountComePlayCard,
  mountComePlayBrowse: options => {
    const lease = options.enableFavorites && currentPersonalAccess();
    const venueFavorites = lease?.status === 'authorized' ? createVenueFavorites(window, lease.targetAccountId,
      () => options.isCurrent() && isPersonalLeaseCurrent(lease)) : undefined;
    return mountComePlayBrowse({ ...options, venueFavorites, handle: comePlayBrowseRequests.open(), mountCard: mountComePlayCard });
  },
  mountComePlayReport,
  mountNearbyPlayerReport,
  mountNearbyPodReport,
  mountPlayingNow: options => mountPlayingNow({ ...options, handle: playingNowRequests.open() }),
  queuePublicIntroductionForSignIn(introductionId) {
    pendingIntroductionLink = introductionId;
    startupIntroductionPending = false;
  },
  queuePublicComePlayForSignIn(id) { pendingIntroductionLink = id; startupIntroductionPending = false; },
  queuePlayingNowForSignIn(reference) { pendingIntroductionLink = reference; startupIntroductionPending = false; },
  queueIntroductionReportForSignIn(reference) { pendingIntroductionLink = reference; startupIntroductionPending = false; },
  queueComePlayReportForSignIn(reference) { pendingIntroductionLink = reference; startupIntroductionPending = false; },
  queueNearbyReportForSignIn(reference) { pendingIntroductionLink = reference; startupIntroductionPending = false; },
  queueExternalAttendanceForSignIn(reference) { pendingIntroductionLink = reference; startupIntroductionPending = false; },
  nearbyPodCapability: async () => {
    const probe = createNearbyRequest(privateChallengeOptions).open();
    try { await probe.opened; return !!(await probe.podCapability())?.enabled; } finally { probe.close(); }
  },
  mountNearbyPublication: options => {
    const handle = nearbyRequests.open(), mounted = mountNearbyPublication({ ...options, handle });
    return { ...mounted, close() { mounted.close(); handle.close(); } };
  },
  mountCommunityUpdates: options => mountCommunityUpdatesFlow({ ...options, inboxRequests: communityUpdatesRequests, discussionsRequests: podDiscussionsRequests, invitationRequests: podConversationRequests }),
  mountPodConversation: ({ root, podId, onBack, onUnavailable, isForeground, showBack, challengeContext }) => mountPodGroupView({
    root, handle: podConversationRequests.open(podId, { latest: true, limit: HISTORY_OPEN_SIZE }), onBack, onUnavailable, isForeground, showBack, challengeContext,
  }),
  mountPodFeed: ({ root, podId, onUnavailable, isForeground }) => mountPodFeedView({
    root, handle: podFeedRequests.open(podId, { limit: HISTORY_OPEN_SIZE }), onUnavailable, isForeground,
  }),
  mountPodDiscussions: ({ root, podId, podName, plannedDecksEnabled, gameStoriesEnabled, onBack, onUnavailable, isForeground, showBack, challengeContext, attendanceMembers, mentionMembers, reportsEnabled, friendlyChallengeMembers, playerToPodContext, podToPodContext, selectedMeetup, venueMeetup, selectedCommunityMeetup, focusEntryId }) => mountPodGroupView({
    root, handle: venueMeetup ? podDiscussionsRequests.fromVenueMeetup(venueMeetup.lease, venueMeetup.selection)
      : selectedCommunityMeetup ? podDiscussionsRequests.open(podId, { planId: selectedCommunityMeetup.planId, revision: selectedCommunityMeetup.revision })
      : focusEntryId ? podDiscussionsRequests.open(podId, { limit: 20 }) : podDiscussionsRequests.open(podId, { limit: HISTORY_OPEN_SIZE, firstReadable: true }), onBack, onUnavailable, isForeground, showBack,
    openPlannedDecks: plannedDecksEnabled ? options => {
      const read = matchingDeckReader(currentPersonalAccess());
      return mountPlannedDecks({ ...options, podId, handle: createPlannedDecksRequest(privateChallengeOptions).open(),
        loadChoices: async watch => readPlannedDeckChoices({ ...await read(watch), watch }) });
    } : undefined,
    challengeContext, attendanceMembers, mentionMembers, discussions: true, selectedCommunityMeetup, focusEntryId, podName, gameStoriesEnabled, reportsEnabled, friendlyChallengeMembers, playerToPodContext, podToPodContext, selectedMeetup,
    privateChallenges: {
      sourcePodId: podId,
      probe: () => createPrivateChallengeRequest(privateChallengeOptions).open(),
      mount: options => mountPrivateChallengeView({ ...options, showBack: false, handle: privateChallengeRequests.open() }),
    },
    comePlay: { podId, probe: () => createPublicComePlayRequest(privateChallengeOptions).open(),
      mount: options => mountPublicComePlay({ ...options, handle: comePlayRequests.open() }) },
  }),
  getPreferredName: () => accountPreferredName.value || dom.createName.value || '',
  openSignIn: () => openMyProfile(),
  closeTableMenu: () => closeGameMenu(),
  returnToTable: () => { if (state) { showTableView(); render(); } },
  onCompetitionContext: (value, observed, confirmedSeat) => {
    if (observed && (observed.code !== transport.roomCode || observed.seatId !== transport.seatId
      || observed.sessionEpoch !== transport.sessionEpoch || observed.connectionId !== transport.connectionId)) return;
    tournamentTableContext = value ? { ...value, code: transport.roomCode, receivedAt: Date.now() } : null;
    const association = currentSeatAssociation();
    if (association && association !== confirmedSeat) renderSeatAccountAssociation();
    if (state) {
      if ([dom.game, dom.lobby, dom.intermission].some(view => !view.hidden)) showTableView();
      renderTurnFlow();
    }
  },
  leaveFinishedTable: () => leaveFinishedTournamentTable(),
  leaveReplacedTable: code => leaveReplacedTournamentTable(code),
  joinTable: code => { if (transport.roomCode === code && state) { showTableView(); render(); } else void openJoinCode(code); },
  createTable: link => {
    dom.localSimulation.checked = false;
    if (link.playerCount) { const choice = $(`input[name="playerCount"][value="${link.playerCount}"]`); if (choice) choice.checked = true; }
    dom.roundLimitMinutes.value = ''; showCreateStep(1); showView(dom.create); void loadSetupDecks();
  },
  onClose: () => { if (state) { if (transport.roomCode && !transport.localMode) showTableView(); render(); } },
});
dom.lobbyControls.prepend($('#competitionSetupStatus'));
const gameWakeLock = new GameWakeLock();
const diagnosticAssetVersion = new URL(import.meta.url).searchParams.get('v');
const DIAGNOSTIC_BUILD = /^\d{1,8}$/.test(diagnosticAssetVersion) ? diagnosticAssetVersion : 'unknown';
const reportedDiagnostics = new Set();
let viewportSyncTimer = null;
function syncViewportMetrics() {
  const viewport = window.visualViewport;
  const height = Math.max(1, Math.round(viewport?.height || window.innerHeight));
  const width = Math.max(1, Math.round(viewport?.width || window.innerWidth));
  document.documentElement.style.setProperty('--app-viewport-height', `${height}px`);
  document.documentElement.style.setProperty('--app-viewport-width', `${width}px`);
}
function scheduleViewportMetrics() {
  clearTimeout(viewportSyncTimer);
  viewportSyncTimer = setTimeout(() => { viewportSyncTimer = null; syncViewportMetrics(); }, 120);
}
syncViewportMetrics();
const stagingHostname = 'fivefold-arc-pod-counter-staging.onrender.com';
const isStagingEnvironment = location.hostname === stagingHostname;
if (isStagingEnvironment) {
  const banner = document.createElement('p');
  banner.className = 'staging-environment-banner';
  banner.setAttribute('role', 'status');
  banner.textContent = 'TEST ENVIRONMENT — changes here do not affect the public app';
  document.body.prepend(banner);
}
window.addEventListener('resize', scheduleViewportMetrics, { passive: true });
window.visualViewport?.addEventListener('resize', scheduleViewportMetrics, { passive: true });
// Some mobile browsers still honor double-tap zoom despite `touch-action` on
// page-level elements. Prevent only the second tap when it lands on the same
// nearby target, leaving single taps, scroll gestures, and pinch zoom intact.
let lastTouchEnd = null;
document.addEventListener('touchend', event => {
  if (event.touches.length || event.changedTouches.length !== 1) return;
  const touch = event.changedTouches[0];
  const element = event.target instanceof Element ? event.target : null;
  const target = element?.closest('button, a, input, select, textarea, [role="slider"]') || element;
  const now = Date.now();
  const isRapidRepeat = lastTouchEnd
    && now - lastTouchEnd.at < 350
    && Math.hypot(touch.clientX - lastTouchEnd.x, touch.clientY - lastTouchEnd.y) < 28
    && target === lastTouchEnd.target;
  if (isRapidRepeat) {
    if (event.cancelable) event.preventDefault();
    lastTouchEnd = null;
    return;
  }
  lastTouchEnd = { at: now, x: touch.clientX, y: touch.clientY, target };
}, { capture: true, passive: false });
document.addEventListener('dblclick', event => event.preventDefault(), { capture: true });
function diagnosticViewport() { return innerWidth <= 360 ? 'compact' : innerWidth <= 600 ? 'phone' : 'wide'; }
function diagnosticDeviceMemory() { const memory = Number(navigator.deviceMemory); return memory > 8 ? '8plus' : [1, 2, 4, 8].includes(memory) ? String(memory) : 'unknown'; }
function diagnosticErrorCode(value) {
  const name = value?.name;
  const codes = { TypeError: 'CLIENT_TYPE_ERROR', ReferenceError: 'CLIENT_REFERENCE_ERROR', SyntaxError: 'CLIENT_SYNTAX_ERROR', RangeError: 'CLIENT_RANGE_ERROR', AbortError: 'CLIENT_ABORT_ERROR', NetworkError: 'CLIENT_NETWORK_ERROR', SecurityError: 'CLIENT_SECURITY_ERROR', NotAllowedError: 'CLIENT_NOT_ALLOWED_ERROR' };
  return codes[name] || 'CLIENT_OTHER_ERROR';
}
function recordClientDiagnostic(kind, extra = {}) {
  if (appearancePreviewMode || !state?.podCode || transport.localMode) return;
  const heap = performance.memory?.usedJSHeapSize;
  void transport.recordClientDiagnostic({ kind, build: DIAGNOSTIC_BUILD, viewport: diagnosticViewport(), deviceMemoryGb: diagnosticDeviceMemory(), visibility: document.visibilityState === 'hidden' ? 'hidden' : 'visible', jsHeapMb: Number.isFinite(heap) ? Math.round(heap / 1_048_576) : null, ...extra }).catch(() => {});
}
const signInButton = $('#signInButton'); const myGamesButton = $('#myGamesButton'); const myGamesDialog = $('#myGamesDialog'); const myGamesStatus = $('#myGamesStatus'); const myGamesContent = $('#myGamesContent'); const myGamesSignInButton = $('#myGamesSignInButton'); const emailSignInFields = $('#emailSignInFields'); const emailSignInButton = $('#emailSignInButton'); const forgotPasswordButton = $('#forgotPasswordButton'); const createAccountButton = $('#createAccountButton'); const exportAccountButton = $('#exportAccountButton'); const deleteAccountButton = $('#deleteAccountButton'); const signOutButton = $('#signOutButton'); const accountEmail = $('#accountEmail'); const accountPassword = $('#accountPassword'); const accountPreferredNameField = $('#accountPreferredNameField'); const accountPreferredName = $('#accountPreferredName'); const accountDefaultPlayerCountField = $('#accountDefaultPlayerCountField'); const accountDefaultPlayerCount = $('#accountDefaultPlayerCount'); const accountDefaultRoundLimitField = $('#accountDefaultRoundLimitField'); const accountDefaultRoundLimit = $('#accountDefaultRoundLimit'); const saveAccountPreferencesButton = $('#saveAccountPreferencesButton'); const myDecksButton = $('#myDecksButton'); const myDecksDialog = $('#myDecksDialog'); const myDecksStatus = $('#myDecksStatus'); const myDecksContent = $('#myDecksContent'); const myDecksSignInButton = $('#myDecksSignInButton'); const createDeckButton = $('#createDeckButton'); const findDeckColorsButton = $('#findDeckColorsButton'); const deckCommanderStatus = $('#deckCommanderStatus'); const deckCommanderName = $('#deckCommanderName'); const deckCommanderNameTwo = $('#deckCommanderNameTwo'); const deckCommanderNameTwoField = $('#deckCommanderNameTwoField'); const deckName = $('#deckName'); const deckNotes = $('#deckNotes'); const deckFavorite = $('#deckFavorite');
myGamesStatus.setAttribute('role', 'status');
const deckLibraryView = $('#deckLibraryView'), deckEditor = $('#deckEditor'), deckSearch = $('#deckSearch');
const deckCommanderMatches = [$('#deckCommanderMatches'), $('#deckCommanderMatchesTwo')];
const addDeckButton = $('#addDeckButton'), cancelDeckEditorButton = $('#cancelDeckEditorButton');
const myDecksTitle = $('#myDecksTitle'), closeMyDecksButton = $('#closeMyDecksButton');
const accountSignedInStatus = $('#accountSignedInStatus');
const homeSignOutButton = $('#homeSignOutButton');
const homeAccountMessage = $('#homeAccountMessage');
let homeAccountSignedIn = false;
let signOutInFlight = false; let signOutAttempt = null;
const registrationView = $('#registerView');
let registrationReturnView = null;
const registration = createAccountScreen({
  root: registrationView,
  register: (email, password) => emailAccountSession(email, password, true),
  complete: finishAccountSignIn,
  captureSession: captureRegistrationSession,
  isSessionCurrent: isAccountSessionCurrent,
  ensureAccount: (session) => personalAccountLease({ session, explicitSetup: true }),
  savePreferredName: (token, name, lease) => saveRegistrationPreferredName(lease.session.token, name,
    (path, init) => personalFetch(lease, path, init), () => isPersonalLeaseCurrent(lease)),
  validatePassword: validateAccountPassword,
  onPendingChange(pending) {
    for (const button of [myGamesSignInButton, emailSignInButton, createAccountButton]) button.disabled = pending;
  },
  onBack(email) {
    accountEmail.value = email;
    showView(registrationReturnView || dom.landing);
    openSignIn({ returnToJoin: pendingSignInReturn?.view === 'join' });
  },
  onBackgroundError(message) {
    if (myGamesDialog.open) myGamesStatus.textContent = message;
    else { homeAccountMessage.textContent = message; homeAccountMessage.hidden = false; }
  },
});
const accountSkinRewards = $('#accountSkinRewards');
const accountInterfaceStyleField = $('#accountInterfaceStyleField'); const accountInterfaceStyle = $('#accountInterfaceStyle'); const accountPersonalSkinField = $('#accountPersonalSkinField'); const accountPersonalSkin = $('#accountPersonalSkin'); const accountUsePersonalSkinField = $('#accountUsePersonalSkinField'); const accountUsePersonalSkin = $('#accountUsePersonalSkin');
let state = null;
let developerMode = practiceRelease === null && sessionStorage.getItem(DEVELOPER_MODE_KEY) === 'on';
const SAVED_TABLES_KEY = 'fivefold-arc:saved-tables';
const ACTIVE_TABLE_KEY = 'fivefold-arc:active-table';
const LEGACY_ACTIVE_TABLE_KEY = 'fivefold-arc:last-active-table';
const clearPastTablesButton = $('#clearPastTablesButton');
const clearPastTablesDialog = $('#clearPastTablesDialog');
const clearPastTablesError = $('#clearPastTablesError');
let lifeChange = null;
let lifeChangeTimer = null;
let coinTossNotice = null;
let coinTossTimer = null;
let coinFlipTimer = null;
let coinFlipSequence = 0;
let coinTossDialogRequested = false;
let startingRollTimer = null;
let startingRollTimers = [];
let startingRollSequence = 0;
let lastStartingRollKey = null;
let turnCueAudio = null;
let keepScreenAwake = true;
try { keepScreenAwake = localStorage.getItem(SCREEN_AWAKE_KEY) !== 'off'; } catch { /* The setting still works for this session. */ }
function deviceTurnCuesEnabled() { try { return localStorage.getItem('fivefold-arc:turn-cues') !== 'off'; } catch { return true; } }
function setDeviceTurnCues(enabled) { try { localStorage.setItem('fivefold-arc:turn-cues', enabled ? 'on' : 'off'); } catch { /* preference is optional */ } }
function turnSound() { try { const sound = localStorage.getItem('fivefold-arc:turn-sound'); return ['ding', 'chime', 'bell', 'two-note', 'tap'].includes(sound) ? sound : 'ding'; } catch { return 'ding'; } }
function turnSoundVolume() { try { const volume = Number(localStorage.getItem('fivefold-arc:turn-sound-volume')); return Number.isFinite(volume) && volume >= 10 && volume <= 100 ? volume : 55; } catch { return 55; } }
function setTurnSound(sound, volume) { try { localStorage.setItem('fivefold-arc:turn-sound', sound); localStorage.setItem('fivefold-arc:turn-sound-volume', String(volume)); } catch { /* preference is optional */ } }
function touchFeedbackEnabled() { try { return localStorage.getItem('fivefold-arc:touch-feedback') !== 'off'; } catch { return true; } }
function setTouchFeedback(enabled) { try { localStorage.setItem('fivefold-arc:touch-feedback', enabled ? 'on' : 'off'); } catch { /* preference is optional */ } }
function pulseTouchFeedback() { if (!touchFeedbackEnabled()) return; try { navigator.vibrate?.(12); } catch { /* unsupported, including iPhone */ } }
function cueMode(turn = state?.turn) { return ['sound', 'vibrate', 'both'].includes(turn?.cueMode) ? turn.cueMode : 'off'; }
function prepareTurnCueAudio(preview = false, mode = cueMode(), force = false) { if (!force && !preview && (!deviceTurnCuesEnabled() || !['sound', 'both'].includes(mode))) return; try { const AudioContextConstructor = window.AudioContext || window.webkitAudioContext; if (!AudioContextConstructor) return; turnCueAudio ||= new AudioContextConstructor(); if (turnCueAudio.state === 'suspended') void turnCueAudio.resume(); } catch { /* audio remains best-effort on mobile browsers */ } }
function playTurnCue(preview = false) {
  const mode = cueMode();
  if (!preview && (mode === 'off' || !deviceTurnCuesEnabled())) return;
  if (!preview && (mode === 'vibrate' || mode === 'both')) try { navigator.vibrate?.([45, 35, 70]); } catch { /* unsupported, including iPhone */ }
  if (preview || mode === 'sound' || mode === 'both') try {
    prepareTurnCueAudio(preview); if (!turnCueAudio || turnCueAudio.state === 'suspended') return; const oscillator = turnCueAudio.createOscillator(); const gain = turnCueAudio.createGain();
    const now = turnCueAudio.currentTime; const profile = turnSound(); const volume = turnSoundVolume() / 100 * .22; const notes = { ding: [[660, 0, .16]], chime: [[523, 0, .13], [784, .09, .22]], bell: [[880, 0, .26]], 'two-note': [[523, 0, .1], [784, .13, .16]], tap: [[220, 0, .06]] }[profile];
    oscillator.connect(gain).connect(turnCueAudio.destination); notes.forEach(([frequency, start, duration]) => { oscillator.frequency.setValueAtTime(frequency, now + start); gain.gain.setValueAtTime(.0001, now + start); gain.gain.exponentialRampToValueAtTime(volume, now + start + .01); gain.gain.exponentialRampToValueAtTime(.0001, now + start + duration); }); oscillator.start(); oscillator.stop(now + Math.max(...notes.map(note => note[1] + note[2])) + .02);
  } catch { /* audio is best-effort on mobile browsers */ }
}
let localStartingRollKey = null;
let pendingStartingRoll = null;
let pendingStartingSeatId = null;
let turnTicker = null;
let pendingEliminationUndoId = null;
let announcedEliminationUndoId = null;
let turnUndoTimer = null;
let lastTurnHandoffKey = null;
let shownVictoryKey = null; let victoryDismissReady = false; let victoryDismissTimer = null; let victoryStage = 'winner';
let savedGameKey = null; let savingGameKey = null; let savedGameMoment = null; let awardProfileEpoch = 0;
const automaticSavePromises = new Map(); const dismissedVictoryKeys = new Set(); const personalMomentPromises = new Map();
let pendingSignInReturn = null;
const unlockedAchievementsByGame = new Map();
let resolvedRadiationTurnKey = null;
let selectedDeckId = ''; let setupDecks = []; let commanderDecks = []; let joinGameFormat = 'commander'; let savedDecks = []; let editingDeckId = null; let deckCommanderColors = [];
let joinSeatRecovery = null; let joinSubmitAttempt = null; let joinSetupRevision = 0;
const uncertainJoinTables = new Map();
let commanderSetupDraft = null; let pendingNextGameSetup = false;
let nextGameConfirmation = null; let nextGameStarterPending = false; let nextGameStartPending = false;
let gameStartRequest = null;
let pendingTableCreation = null;
let backgroundTableEpoch = null;
let optimisticLifeDelta = 0;
let awaitingConfirmedResync = false;
let syncBannerTimer = null;
let activeTableRecoveryEpoch = null;
// New players begin with the Dial. An explicit previous Button choice remains
// respected on this device.
let interfaceStyle = (() => { try { return localStorage.getItem(INTERFACE_STYLE_KEY) === 'button' ? 'button' : 'dial'; } catch { return 'dial'; } })();
let gameDefaultLayout = null;
let accountPreferences = null;
let publishedSkins = [];
let accountSkinChoices = [];
let activeGameSkinId = '';
let appearanceRequestGeneration = 0;
let pendingGameSkinId = '';
let stagingReviewSkins = [];
let stagingReviewChoice;
let dialPointer = null;
let pendingIntermissionKey = null;
// Account recovery host. Credentials and leases stay in memory; recovery owns durable intent pairs.
let personalSession = null, accountDiscovery = null, accountAdmission = null, accountHostEpoch = 0;
let discoveredTarget = null, accountViewGeneration = 0, accountDeleteView = null, accountDeleteTask = null, pendingSeatAssociation = null;
let accountSignInIntent = null;
let profileSignInUI = null;
const accountRecovery = createAccountDeletionRecovery({ storage: localStorage,
  getSession: currentAccountSession, getRestoredSession: restoredAccountSession, isSessionCurrent: isAccountSessionCurrent,
  onState(event) {
    const view = accountDeleteView;
    if (event.type === 'intent' && view && event.state.uid === view.uid && event.intent.targetAccountId === view.targetAccountId
      && isAccountDeleteViewCurrent(view)) view.deletionId = event.intent.deletionId;
  },
});
function accountRecoveryError(code = 'ACCOUNT_RECOVERY_BLOCKED') {
  return Object.assign(new Error(code === 'ACCOUNT_RECOVERY_STALE' ? 'This account screen changed.' : 'Open Account recovery before using saved account data.'), { code });
}
function currentPersonalAccess() {
  const access = accountRecovery.currentAccess();
  if (access.status === 'guest') return { status: 'guest' };
  if (access.status !== 'authorized' || !personalSession || !isAccountSessionCurrent(personalSession)
    || access.uid !== personalSession.uid || discoveredTarget !== access.targetAccountId || accountDeleteView?.targetAccountId === access.targetAccountId)
    return { status: 'blocked' };
  return { ...access, session: personalSession, sessionKey: personalSession.sessionKey, profileEpoch: awardProfileEpoch,
    hostEpoch: accountHostEpoch, viewGeneration: accountViewGeneration };
}
function isPersonalLeaseCurrent(lease) {
  if (!lease || lease.status !== 'authorized' || lease.profileEpoch !== awardProfileEpoch || lease.hostEpoch !== accountHostEpoch
    || lease.viewGeneration !== accountViewGeneration) return false;
  const current = currentPersonalAccess();
  return current.status === 'authorized' && current.uid === lease.uid && current.sessionKey === lease.sessionKey
    && current.targetAccountId === lease.targetAccountId && lease.profileEpoch === awardProfileEpoch && lease.hostEpoch === accountHostEpoch;
}
function requirePersonalLease(lease) { if (!isPersonalLeaseCurrent(lease)) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE'); }
function retireAccountView(view = accountDeleteView, { keepProfile = false } = {}) {
  if (view && accountDeleteView !== view) return;
  if (!keepProfile) {
    accountViewGeneration++;
    homeEntryProbe?.abort(); homeEntryProbe = undefined;
    privateChallengeRequests.close();
    nearbyRequests.close();
    introductionRequests.close();
    introductionReportRequests.close(); competitionHub.retireIntroductionReport?.();
    nearbyPlayerReportRequests.close(); nearbyPodReportRequests.close();
    externalAttendanceRequests.close(); competitionHub.retireExternalAttendance?.();
    comePlayRequests.close(); competitionHub.retireComePlay?.();
    comePlayBrowseHomeProbe?.close(); comePlayBrowseHomeProbe = undefined;
    comePlayBrowseRequests.close(); $('#comePlayBrowseButton').hidden = true; $('#publicReviewButton').hidden = true;
    playingNowRequests.close();
    $('#playingNowButton').hidden = true; competitionHub.retirePlayingNow?.();
    $('#publicIntroductionButton').hidden = true; competitionHub.retirePublicIntroduction?.();
    $('#nearbyButton').hidden = true; competitionHub.retireNearby?.();
    competitionHub.retireCommunitySocial?.();
    $('#privateChallengesButton').hidden = true;
    competitionHub.retirePrivateChallenges?.();
    competitionHub.retirePodConversation?.();
    competitionHub.retirePodFeed?.();
    competitionHub.retirePodReports?.();
    retireAccountExport();
    $('#accountMeetupInvitationBlocks')?.remove();
  }
  accountDeleteView = null; accountDeleteTask = null; accountRecovery.retireView();
}
function retirePrivateSettings() {
  for (const id of ['accountPreferredNameField', 'accountDefaultPlayerCountField', 'accountDefaultRoundLimitField',
    'accountInterfaceStyleField', 'accountPersonalSkinField', 'accountUsePersonalSkinField', 'accountSkinRewards', 'saveAccountPreferencesButton']) $('#'+id).hidden = true;
  for (const id of ['accountPreferredName', 'accountDefaultRoundLimit', 'accountPersonalSkin']) $('#'+id).value = '';
  $('#accountDefaultPlayerCount').value = '4'; $('#accountUsePersonalSkin').checked = false;
}
function retirePersonalAccount({ clearPrivate = true } = {}) {
  accountHostEpoch++; accountDiscovery = null; accountAdmission = null; personalSession = null;
  retireAccountView(); accountRecovery.retire(); resetAwardProfile();
  if (clearPrivate) {
    // Includes provider sign-out, account switching and account erasure.
    void retireBrowserSubscription(globalThis).catch(() => {});
    if (signOutAttempt) signOutAttempt.retiredEpoch = accountHostEpoch;
    clearDeckGameNotes(discoveredTarget);
    discoveredTarget = null; signOutAttempt = null; signOutInFlight = false;
    clearPrivateDeckState(); clearAccountAppearance(); myGamesContent.hidden = true;
    exportAccountButton.hidden = true; deleteAccountButton.hidden = true; signOutButton.hidden = true;
    retirePrivateSettings(); signOutButton.disabled = false; homeSignOutButton.textContent = 'Sign out';
    myGamesStatus.textContent = ownsProfileSignInUI() ? 'Signing in…' : 'Account session changed. Check account recovery to continue.';
    renderHomeAccount(false); competitionHub.authChanged(false);
    if (registration.hasCapturedSession()) registration.retire();
  }
  renderAccountRecovery();
}
subscribeAccountSessionInvalidation(retirePersonalAccount);
async function captureRegistrationSession(token) {
  if (token && typeof token === 'object') {
    if (!isAccountSessionCurrent(token)) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
    return token;
  }
  const session = await currentAccountSession();
  if (!session || session.token !== token || !isAccountSessionCurrent(session)) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
  return session;
}
function ownsProfileSignInUI(ticket = profileSignInUI) {
  const intent = ticket?.intent;
  return Boolean(ticket && profileSignInUI === ticket && myGamesDialog.open && profileLoadAttempt === ticket.opening
    && (!personalSession || (ticket.session?.uid === personalSession.uid && ticket.session?.sessionKey === personalSession.sessionKey)
      || (!ticket.session && accountHostEpoch === intent?.epoch))
    && intent && accountSignInIntent === intent && accountHostEpoch - intent.epoch >= 0
    && accountHostEpoch - intent.epoch <= 1 && accountViewGeneration === intent.generation + accountHostEpoch - intent.epoch);
}
async function runProfileSignIn(operation, failureMessage) {
  if (!myGamesDialog.open || ownsProfileSignInUI()) return;
  const ticket = { opening: profileLoadAttempt, intent: null, session: personalSession };
  profileSignInUI = ticket; myGamesStatus.textContent = 'Signing in…';
  try {
    const session = await acquireAccountSignIn(operation, ticket);
    if (!ownsProfileSignInUI(ticket)) return;
    ticket.session = session;
    await finishAccountSignIn(session, undefined, ticket);
  } catch (error) {
    if (ownsProfileSignInUI(ticket)) {
      profileSignInUI = null; renderAccountRecovery();
      myGamesStatus.textContent = error?.code === 'ACCOUNT_RECOVERY_STALE'
        ? 'Sign-in could not finish. Check account recovery or try again.' : error?.message || failureMessage;
    }
  } finally {
    if (profileSignInUI === ticket) {
      const owned = ownsProfileSignInUI(ticket); profileSignInUI = null;
      if (owned) {
        renderAccountRecovery();
        if (myGamesStatus.textContent === 'Signing in…') myGamesStatus.textContent = 'Sign-in could not finish. Check account recovery or try again.';
      }
    }
  }
}
async function acquireAccountSignIn(operation, profileUI) {
  const intent = { epoch: accountHostEpoch, generation: accountViewGeneration };
  accountSignInIntent = intent;
  if (profileSignInUI === profileUI && profileUI) profileUI.intent = intent;
  const current = () => accountSignInIntent === intent && accountHostEpoch - intent.epoch >= 0
    && accountHostEpoch - intent.epoch <= 1 && accountViewGeneration === intent.generation + accountHostEpoch - intent.epoch;
  try {
    const result = await operation();
    if (!current()) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
    const session = await captureRegistrationSession(result);
    if (!current() || !isAccountSessionCurrent(session)) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
    return session;
  } catch (error) {
    // A provider failure grants no identity. Only the unchanged initiating view may display it.
    if (accountSignInIntent !== intent || accountHostEpoch !== intent.epoch || accountViewGeneration !== intent.generation)
      throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
    throw error;
  }
}
function applyAccountObservation(state) {
  const target = state.phase === 'ready' && state.available ? state.targetAccountId : null;
  if (discoveredTarget && discoveredTarget !== target) {
    clearDeckGameNotes(discoveredTarget);
    retireAccountView(); resetAwardProfile(); clearPrivateDeckState(); clearAccountAppearance(); retirePrivateSettings();
    myGamesContent.hidden = true; myGamesContent.textContent = '';
    exportAccountButton.hidden = true; deleteAccountButton.hidden = true;
    myGamesStatus.textContent = target ? 'Your account changed. Reopen your profile to load its settings.' : 'Check account recovery before using your saved profile.';
    if (registration.hasCapturedSession()) registration.retire();
    signOutAttempt = null; signOutInFlight = false; signOutButton.disabled = false;
    homeSignOutButton.disabled = !homeAccountSignedIn; homeSignOutButton.textContent = 'Sign out';
  }
  discoveredTarget = target; renderAccountRecovery();
  if (target) gameAlerts.reconnect();
}
async function discoverPersonalAccount({ restore = false, session, fresh = false } = {}) {
  const epoch = accountHostEpoch;
  // Keep the initial restoration gate; a current identity pair uses current credentials.
  const useRestored = restore && !(personalSession && isAccountSessionCurrent(personalSession));
  const paired = session || await (useRestored ? restoredAccountSession() : currentAccountSession());
  if (epoch !== accountHostEpoch || (paired && !isAccountSessionCurrent(paired))) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
  if (accountDiscovery && accountDiscovery.session?.uid === paired?.uid && accountDiscovery.session?.sessionKey === paired?.sessionKey) {
    if (!fresh || accountDiscovery.pending) return accountDiscovery.promise;
  }
  const discovery = { session: paired, pending: true, promise: null };
  discovery.promise = Promise.resolve().then(async () => {
    const state = await accountRecovery.reconcile({ restore: useRestored });
    if (epoch !== accountHostEpoch || accountDiscovery !== discovery || (paired && !isAccountSessionCurrent(paired))) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
    personalSession = paired;
    applyAccountObservation(state); return state;
  }).finally(() => { if (accountDiscovery === discovery) discovery.pending = false; });
  accountDiscovery = discovery;
  return discovery.promise;
}
async function personalAccountLease({ session, explicitSetup = false, restore = true, fresh = false } = {}) {
  const generation = accountViewGeneration, epoch = accountHostEpoch;
  if (accountDeleteView && (!accountDeleteView.targetAccountId || accountDeleteView.targetAccountId === accountRecovery.state().targetAccountId)) throw accountRecoveryError();
  let state;
  try { state = await discoverPersonalAccount({ restore, session, fresh: fresh || explicitSetup }); }
  finally { if (generation !== accountViewGeneration || epoch !== accountHostEpoch) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE'); }
  if (state.phase === 'guest') return null;
  if (explicitSetup && state.phase === 'ready' && state.targetAccountId === null && state.operations.length === 0) {
    if (!accountAdmission) {
      const paired = personalSession, epoch = accountHostEpoch, generation = accountViewGeneration;
      const admission = Promise.resolve().then(async () => {
        if (!paired || !isAccountSessionCurrent(paired) || epoch !== accountHostEpoch || generation !== accountViewGeneration) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
        const response = await fetch('/api/account/preferences', { cache: 'no-store', headers: { authorization: 'Bearer ' + paired.token } });
        if (!isAccountSessionCurrent(paired) || epoch !== accountHostEpoch || generation !== accountViewGeneration) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
        if (!response.ok) throw accountRecoveryError();
        await response.json();
        if (!isAccountSessionCurrent(paired) || epoch !== accountHostEpoch || generation !== accountViewGeneration) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
        await discoverPersonalAccount({ session: paired, fresh: true });
      }).finally(() => { if (accountAdmission === admission) accountAdmission = null; });
      accountAdmission = admission;
    }
    try { await accountAdmission; }
    finally { if (generation !== accountViewGeneration || epoch !== accountHostEpoch) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE'); }
  }
  const access = currentPersonalAccess();
  if (access.status !== 'authorized') { renderAccountRecovery(); throw accountRecoveryError(); }
  return access;
}
async function personalAccountToken(lease) {
  const access = lease || await personalAccountLease();
  if (!access) return null;
  requirePersonalLease(access);
  const session = await currentAccountSession(); requirePersonalLease(access);
  if (!session || session.uid !== access.uid || session.sessionKey !== access.sessionKey) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
  personalSession = session; return session.token;
}
async function personalFetch(lease, path, init = {}) {
  requirePersonalLease(lease);
  try {
    const response = await fetch(path, { ...init, cache: 'no-store' }); requirePersonalLease(lease);
    return new Proxy(response, { get(target, key) {
      if (key === 'json') return async () => {
        requirePersonalLease(lease);
        try { return await target.json(); } finally { requirePersonalLease(lease); }
      };
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
  } catch (error) { requirePersonalLease(lease); throw error; }
}
function isAccountDeleteViewCurrent(view) {
  return accountDeleteView === view && view.generation === accountViewGeneration && view.hostEpoch === accountHostEpoch
    && view.profileEpoch === awardProfileEpoch && (personalSession
      ? personalSession.uid === view.uid && personalSession.sessionKey === view.sessionKey && isAccountSessionCurrent(personalSession)
      : view.uid === null && view.sessionKey === null);
}
function runAccountDeletionTask(view, operation) {
  const task = Promise.resolve().then(operation).catch(error => {
    if (!isAccountDeleteViewCurrent(view)) return;
    if (view.profileTarget !== view.targetAccountId) { renderAccountRecovery(); return; }
    const ownedError = Object.assign(error, { accountView: view });
    showAccountRecoveryError(ownedError);
    throw ownedError;
  }).finally(() => {
    if (accountDeleteTask !== task) return;
    accountDeleteTask = null;
    if (accountDeleteView === view) retireAccountView(view, { keepProfile: true });
  });
  accountDeleteTask = task; return task;
}
function renderAccountRecovery() {
  const panel = $('#accountRecoveryPanel'), operations = $('#accountRecoveryOperations'), setup = $('#setupAccountButton');
  const state = accountRecovery.state();
  const association = currentSeatAssociation();
  const pendingSignIn = state.operations.length === 0 && ownsProfileSignInUI()
    && (state.phase === 'discovery-required' || state.phase === 'discovering');
  panel.hidden = !association && (pendingSignIn || state.phase === 'guest' || (state.phase === 'ready' && state.available && state.operations.length === 0));
  $('#retryAccountAssociationButton').hidden = !association;
  setup.hidden = !(state.phase === 'ready' && state.targetAccountId === null && state.operations.length === 0);
  operations.replaceChildren();
  for (const row of state.operations) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary-action';
    button.textContent = row.status === 'pending' ? 'Resume account deletion' : 'Check and resume account deletion';
    const intent = { ...row.intent };
    button.addEventListener('click', () => { void resumeAccountDeletion(intent).catch(showAccountRecoveryError); }); operations.append(button);
  }
}
function showAccountRecoveryError(error) {
  const view = error.accountView;
  if (view && view.profileTarget === view.targetAccountId && isAccountDeleteViewCurrent(view) && error.code !== 'ACCOUNT_RECOVERY_STALE') myGamesStatus.textContent = error.message;
}
const SEAT_ASSOCIATION_NOTICE = 'Your Table seat is joined. Account linking needs recovery. Open your profile, then retry the account link.';
function seatClaimAccountCurrent(lease) {
  return lease?.status === 'guest' ? currentPersonalAccess().status === 'guest' : isPersonalLeaseCurrent(lease);
}
function currentSeatAssociation() {
  const association = pendingSeatAssociation;
  if (!association) return null;
  if (association.sessionEpoch !== transport.sessionEpoch || (transport.roomCode &&
    (association.code !== transport.roomCode || association.seatId !== transport.seatId))) {
    pendingSeatAssociation = null;
    $('#retryAccountAssociationButton').hidden = true;
    const status = $('#competitionSetupStatus');
    if (status.textContent === SEAT_ASSOCIATION_NOTICE) { status.textContent = ''; status.hidden = true; }
    return null;
  }
  if (!transport.roomCode || seatClaimAccountCurrent(association.sentLease)) return null;
  return association;
}
async function retrySeatAccountAssociation() {
  const association = currentSeatAssociation();
  if (!association) return;
  try {
    const lease = await personalAccountLease();
    if (association !== currentSeatAssociation() || !isPersonalLeaseCurrent(lease)) return;
    const result = await competitionHub.retrySeatAssociation(association, lease);
    if (result?.confirmedSeat === association && result.current() && association === currentSeatAssociation() && isPersonalLeaseCurrent(lease)) {
      pendingSeatAssociation = null;
      renderAccountRecovery();
    } else if (association === currentSeatAssociation()) renderSeatAccountAssociation();
  } catch (error) {
    if (association === currentSeatAssociation()) renderSeatAccountAssociation();
  }
}
function renderSeatAccountAssociation() {
  const association = currentSeatAssociation(); if (!association) return;
  $('#accountRecoveryPanel').hidden = false; $('#retryAccountAssociationButton').hidden = false;
  const status = $('#competitionSetupStatus'); status.hidden = false;
  status.textContent = SEAT_ASSOCIATION_NOTICE;
}
// End account recovery host.

async function reconcileTableWriteError(error) {
  try {
    const result = await transport.refreshRoom();
    if (result.ignored) return false;
    renderMutationAvailability();
    return true;
  } catch {
    showError(error);
    return false;
  }
}
const lifeBatcher = new LifeAdjustmentBatcher({ delayMs: 300, send: async ({ delta, operationId }) => {
  const epoch = transport.sessionEpoch, roomCode = transport.roomCode, ownerPlayerId = state?.ownerPlayerId;
  const lifeEpoch = transport.snapshot?.lifeEpoch;
  const currentTable = () => epoch === transport.sessionEpoch && roomCode === transport.roomCode
    && ownerPlayerId === state?.ownerPlayerId && lifeEpoch === transport.snapshot?.lifeEpoch;
  const discardPending = () => { lifeBatcher.clear(); optimisticLifeDelta = 0; };
  // The transport applies its snapshot before resolving. Remove this just-sent
  // amount first so the authoritative response cannot be visually double-counted.
  optimisticLifeDelta -= delta;
  try {
    const result = await transport.adjust({ counter: 'life', delta, operationId });
    if (!currentTable()) return { ignored: true };
    if (result.ignored || result.local || result.locked) { discardPending(); if (result.locked) confirmLifeChange(ownerPlayerId); return result; }
    if (result.blocked) throw new Error('Reconnect before changing life. The pending adjustment was not saved.');
    confirmLifeChange(ownerPlayerId);
    return result;
  }
  catch (error) {
    if (!currentTable()) return { ignored: true };
    discardPending();
    if (!lifeChange?.confirmed) { clearTimeout(lifeChangeTimer); lifeChange = null; }
    await reconcileTableWriteError(error);
    return { failed: true };
  }
  finally { if (state && currentTable()) render(); }
} });

function sourceForSeat(player, slot) {
  const multiple = player.commanderCount === 2;
  const commanderName = player.commanderNames?.[slot === 'A' ? 0 : 1] || '';
  return { id: multiple ? `${player.id}-${slot}` : player.id, label: commanderName || (multiple ? `${player.id} ${slot}` : player.id), ownerLabel: player.name || player.id, commanderName, ownerPlayerId: player.id, slot };
}
function sourcesFromPlayers(players) { return players.flatMap(player => Array.from({ length: player.commanderCount }, (_, index) => sourceForSeat(player, String.fromCharCode(65 + index)))); }
function blankDamage(sources) { return Object.fromEntries(sources.map(source => [source.id, 0])); }
function playerTemplate(number, startingLife, commanderCount, sources, commanderNames = [], commanderColors = []) {
  return { id: `P${number}`, name: `P${number}`, commanderCount, commanderNames: Array.from({ length: commanderCount }, (_, slot) => commanderNames[slot] || ''), commanderColors: Array.from({ length: commanderCount }, (_, slot) => normaliseIdentity(commanderColors[slot])), life: startingLife, poison: 0, commanderDamage: blankDamage(sources), radiation: 0, energy: 0, generic: 0, alternateElimination: null, connectionStatus: 'connected', eliminated: false, lethalCause: null, warning: null };
}
function createState({ playerCount = 4, startingLife = 40, gameFormat = 'commander', ownerPlayerId = 'P1', ownerName = ownerPlayerId, ownerCommanderCount = 1, ownerCommanderNames = [], ownerCommanderColors = [], roundLimitMinutes = null, tableSkinId = '', localSimulation = true, podCode = 'LOCAL' } = {}) {
  const counts = Array.from({ length: playerCount }, (_, index) => `P${index + 1}` === ownerPlayerId ? ownerCommanderCount : 1);
  const players = counts.map((count, index) => playerTemplate(index + 1, startingLife, count, [], `P${index + 1}` === ownerPlayerId ? ownerCommanderNames : [], `P${index + 1}` === ownerPlayerId ? ownerCommanderColors : []));
  players.find(player => player.id === ownerPlayerId).name = ownerName || ownerPlayerId;
  const commanderSources = gameFormat === 'commander' ? sourcesFromPlayers(players) : [];
  players.forEach(player => { player.commanderDamage = blankDamage(commanderSources); });
  const startedAt = Date.now();
  return { playerCount, seatCapacity: playerCount, startingLife, gameFormat, roundLimitMinutes, tableSkinId, ownerPlayerId, activePlayerId: ownerPlayerId, turnSeatId: ownerPlayerId, turn: { activeSeatId: 0, gameStarted: false, gameStartedAt: null, turnNumber: 0, startingPlayerSeatId: null, startingPlayerRoll: null, lastHandoff: null, trackingEnabled: true, cueMode: 'off', pausedAt: null }, localSimulation, podCode, gameResult: null, lifecycle: { status: 'lobby', seatIds: players.map(player => Number(player.id.slice(1)) - 1), readySeatIds: [] }, lastGameWinnerSeatId: null, mode: 'life', selectedSourceId: null, commanderSources, commanderCastCounts: blankDamage(commanderSources), players };
}
function playerIdForSource(source, fallbackLabel = '') {
  if (source.ownerPlayerId) return source.ownerPlayerId;
  if (Number.isInteger(source.ownerSeatId)) return `P${source.ownerSeatId + 1}`;
  if (Number.isInteger(source.seatId)) return `P${source.seatId + 1}`;
  const match = String(source.label || fallbackLabel).match(/^(P\d+)/i);
  return match ? match[1].toUpperCase() : null;
}
function normaliseIdentity(colors) { return [...new Set((Array.isArray(colors) ? colors : []).filter(color => IDENTITY_ORDER.includes(color)))].sort((a, b) => IDENTITY_ORDER.indexOf(a) - IDENTITY_ORDER.indexOf(b)); }
function playerIdentity(player) { return normaliseIdentity((player.commanderColors || []).flat()); }
function identityBackground(colors) {
  const values = normaliseIdentity(colors); if (!values.length) return '';
  if (values.length === 1) return IDENTITY_COLORS[values[0]];
  const stops = values.map((color, index) => `${IDENTITY_COLORS[color]} ${Math.round(index * 100 / values.length)}% ${Math.round((index + 1) * 100 / values.length)}%`).join(', ');
  return `conic-gradient(from -45deg at 50% 50%, ${stops})`;
}
function identityRail(colors) { const values = normaliseIdentity(colors); if (!values.length) return ''; const stops = values.map((color, index) => `${IDENTITY_COLORS[color]} ${Math.round(index * 100 / values.length)}% ${Math.round((index + 1) * 100 / values.length)}%`).join(', '); return `linear-gradient(90deg, ${stops})`; }
function identityStyle(player) { const rail = identityRail(playerIdentity(player)); return rail ? ` style="--identity-rail: ${rail}"` : ''; }
function identityLabel(player) { const colors = playerIdentity(player); return colors.length ? `Commander color identity: ${colors.join(', ')}.` : 'Commander color identity: colorless or not set.'; }
function developerHost() { return Boolean(state && (state.localSimulation || transport.seatId === state.hostSeatId)); }
function renderDeveloperTools() {
  const visible = developerMode && developerHost();
  [dom.playtestRecapButton, dom.fieldTestButton, dom.markDevelopmentButton, dom.savedPlaytestsButton, dom.lockDeveloperModeButton].forEach(button => { button.hidden = !visible; });
  dom.quickTestButton.hidden = !developerMode && stagingReviewChoice === undefined;
  dom.localSimulationField.hidden = !developerMode;
}
async function verifyDeveloperKey(key) {
  const response = await fetch(`${apiBaseFromPage()}/api/developer/access`, { headers: { 'x-feedback-portal-key': key } });
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error?.message || 'Developer access could not be verified.');
}
function normaliseSnapshotSources(snapshot) {
  const raw = Array.isArray(snapshot.commanderSources) ? snapshot.commanderSources : null;
  if (raw?.length) return raw.map((source, index) => {
    const ownerPlayerId = playerIdForSource(source); const label = source.label || source.name || `${ownerPlayerId || 'Commander'} ${index + 1}`;
    return { id: String(source.id ?? source.commanderId ?? `source-${index}`), label, ownerLabel: source.ownerLabel || '', commanderName: source.commanderName || '', commanderColors: normaliseIdentity(source.commanderColors), ownerPlayerId, slot: source.slot || (label.match(/\s([AB])$/)?.[1] || 'A') };
  });
  return sourcesFromPlayers(snapshot.seats.map(seat => ({ id: `P${seat.seatId + 1}`, name: seat.name, commanderCount: seat.commanderCount === 2 ? 2 : 1, commanderNames: seat.commanderNames || [], commanderColors: seat.commanderColors || [] })));
}
function damageFromSnapshot(seat, sources) {
  const received = seat.commanderDamageReceived || {};
  return Object.fromEntries(sources.map((source, index) => [source.id, Number(Array.isArray(received) ? received[index] : (received[source.id] ?? received[index])) || 0]));
}
function castCountsFromSnapshot(snapshot, sources) {
  const received = Object.assign({}, snapshot.commanderCastCounts || {}, ...(snapshot.seats || []).map(seat => seat.commanderCastCounts || {}));
  return Object.fromEntries(sources.map(source => [source.id, Math.max(0, Number(received[source.id]) || 0)]));
}
function stateFromSnapshot(snapshot) {
  const commanderSources = normaliseSnapshotSources(snapshot); const previous = state;
  const ownerPlayerId = `P${transport.seatId + 1}`;
  const activePlayerId = previous?.localSimulation === false && previous.podCode === snapshot.code && snapshot.seats.some(seat => `P${seat.seatId + 1}` === previous.activePlayerId) ? previous.activePlayerId : ownerPlayerId;
  const turn = snapshot.turn || { activeSeatId: 0, gameStarted: true, gameStartedAt: Date.now(), turnStartedAt: Date.now(), turnNumber: 1, roundEndsAt: null, startingPlayerSeatId: 0, startingPlayerRoll: null, lastHandoff: null, trackingEnabled: true, cueMode: 'off', pausedAt: null };
  return {
    pendingFinish: snapshot.pendingFinish || null,
    playerCount: snapshot.config.playerCount, seatCapacity: snapshot.config.seatCapacity || snapshot.config.playerCount, startingLife: snapshot.config.startingLife, gameFormat: snapshot.config.gameFormat || 'commander', roundLimitMinutes: snapshot.config.roundLimitMinutes || null, commanderSources, commanderCastCounts: castCountsFromSnapshot(snapshot, commanderSources), ownerPlayerId, activePlayerId, turnSeatId: `P${turn.activeSeatId + 1}`, turn,
    localSimulation: false, podCode: snapshot.code, protocolVersion: snapshot.protocolVersion ?? 1, version: snapshot.version, hostSeatId: snapshot.hostSeatId, tableSkinId: snapshot.config.tableSkinId || '', earnedTableSkinName: snapshot.config.earnedTableSkinName || '', sessionKind: snapshot.sessionKind || 'standard', feedbackPromptSeatId: snapshot.feedbackPromptSeatId, lastCoinToss: snapshot.lastCoinToss || null, gameResult: snapshot.gameResult ? { ...snapshot.gameResult, gameId: snapshot.completedGameId, saveEligible: snapshot.completedGameEligible === true } : null, lifecycle: snapshot.lifecycle || { status: snapshot.turn?.gameStarted ? 'playing' : 'lobby', seatIds: snapshot.seats.filter(seat => seat.claimed).map(seat => seat.seatId), readySeatIds: [] }, lastGameWinnerSeatId: Number.isInteger(snapshot.lastGameWinnerSeatId) ? snapshot.lastGameWinnerSeatId : null, mode: previous?.mode || 'life', selectedSourceId: previous?.selectedSourceId || null,
    players: snapshot.seats.map(seat => ({ id: `P${seat.seatId + 1}`, name: seat.name, commanderCount: seat.commanderCount === 2 ? 2 : 1, commanderNames: seat.commanderNames || [], commanderColors: (seat.commanderColors || []).map(normaliseIdentity), life: seat.counters.life, poison: seat.counters.poison, poisonReceived: seat.counterTotals?.poison || 0, commanderDamage: damageFromSnapshot(seat, commanderSources), radiation: seat.counters.radiation ?? 0, energy: seat.counters.energy, generic: seat.counters.generic, alternateElimination: seat.alternateElimination || null, eliminationUndo: seat.eliminationUndo || null, connectionStatus: seat.connected ? 'connected' : seat.claimed ? 'disconnected' : 'waiting', eliminated: false, lethalCause: null, warning: null }))
  };
}
function sourcesForDefender(_playerId) { return state.commanderSources; }
function ownCommanderSources(playerId) { return state.commanderSources.filter(source => source.ownerPlayerId === playerId); }
function tablePositionLabel(player) {
  // Claimed seat identity stays the same when its turn position moves.
  return player?.id || 'Player';
}
function displayName(player) { return String(player?.name || player?.id || 'Player').trim() || player.id; }
function displayPlayer(player) { const name = displayName(player); const position = tablePositionLabel(player); return name === position ? name : `${name} · ${position}`; }
function displaySource(source) { const owner = state?.players.find(player => player.id === source.ownerPlayerId); if (source.commanderName) return source.commanderName; if (!owner) return source.label; return owner.commanderCount === 2 ? `${displayName(owner)} ${source.slot || 'A'}` : displayName(owner); }
function sourceChoiceLabel(source) { const owner = state?.players.find(player => player.id === source.ownerPlayerId); return source.commanderName || commanderFallbackLabel(source, owner); }
function sourceOwnerLabel(source) { const owner = state?.players.find(player => player.id === source.ownerPlayerId); return displayName(owner || { name: source.ownerLabel, id: source.ownerPlayerId || 'Player' }); }
function escapeHtml(value) { return String(value).replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]); }
function selectedSourceFor(player) {
  const sources = sourcesForDefender(player.id);
  if (!sources.some(source => source.id === state.selectedSourceId)) {
    const turnSources = state.turn?.trackingEnabled === false ? [] : sources.filter(source => source.ownerPlayerId === state.turnSeatId);
    state.selectedSourceId = turnSources[0]?.id || sources[0]?.id || null;
  }
  return sources.find(source => source.id === state.selectedSourceId) || null;
}
function commanderValue(player, sourceId = state.selectedSourceId) { return player.commanderDamage[sourceId] || 0; }
function evaluatePlayer(player) {
  const lethalSource = state.commanderSources.find(source => commanderValue(player, source.id) >= 21);
  const warningSource = state.commanderSources.find(source => { const value = commanderValue(player, source.id); return value >= 18 && value <= 20; });
  if (player.alternateElimination) { player.eliminated = true; player.lethalCause = player.alternateElimination.reason; player.eliminationOutcome = { title: 'ELIMINATED', detail: player.alternateElimination.reason === 'milled_out' ? 'MILLED OUT' : player.alternateElimination.detail || 'ALTERNATE GAME LOSS', art: 'life' }; }
  else if (lethalSource) { player.eliminated = true; player.lethalCause = `${displaySource(lethalSource)} ${commanderValue(player, lethalSource.id)}`; player.eliminationOutcome = { title: 'ELIMINATED', detail: `COMMANDER DAMAGE · ${displaySource(lethalSource)}`, art: 'commander' }; }
  else if (player.poison >= 10) { player.eliminated = true; player.lethalCause = `POISON ${player.poison}`; player.eliminationOutcome = { title: 'ELIMINATED', detail: 'POISON', art: 'poison' }; }
  else if (player.life <= 0) { player.eliminated = true; player.lethalCause = `LIFE ${player.life}`; player.eliminationOutcome = { title: 'ELIMINATED', detail: 'LIFE TOTAL 0', art: 'life' }; }
  else { player.eliminated = false; player.lethalCause = null; player.eliminationOutcome = null; }
  player.warning = player.eliminated ? null : warningSource ? `${displaySource(warningSource)} NEAR LETHAL` : player.poison >= 8 ? 'HIGH POISON' : player.life <= 5 ? 'LOW LIFE' : null;
}
function renderStatusMessage(status, { hidden = false } = {}) {
  const isCommanderNearLethal = typeof status === 'string' && status.endsWith(' NEAR LETHAL');
  dom.statusMessage.hidden = hidden || !status;
  dom.statusMessage.classList.toggle('commander-near-lethal', isCommanderNearLethal);
  dom.statusMessage.replaceChildren();
  if (!status) return;
  if (isCommanderNearLethal) {
    const source = document.createElement('span');
    const detail = document.createElement('span');
    source.textContent = status.slice(0, -' NEAR LETHAL'.length);
    detail.className = 'status-warning-detail';
    detail.textContent = 'NEAR LETHAL';
    dom.statusMessage.append(source, detail);
    return;
  }
  dom.statusMessage.textContent = status;
}
function localLastPlayerStanding() {
  advanceLocalElimination(state);
}
function victoryKey(result) { return result ? result.gameId || `${result.winnerSeatId}:${result.reason}:${result.decidedAt}` : null; }
function winnerFromResult() { return Number.isInteger(state?.gameResult?.winnerSeatId) ? state.players.find(player => player.id === `P${state.gameResult.winnerSeatId + 1}`) : null; }
function remainingTiePlayers() {
  return (state?.players || []).filter(player => !player.eliminated && player.connectionStatus !== 'waiting' && (!state.lifecycle?.seatIds || state.lifecycle.seatIds.includes(Number(player.id.slice(1)) - 1)));
}
function canRecordTie() {
  return Boolean(state?.turn.gameStarted && state.lifecycle?.status === 'playing' && !state.gameResult && (state.localSimulation || (state.protocolVersion === 3 && transport.seatId === state.hostSeatId && transport.status === 'connected')) && remainingTiePlayers().length === 2);
}
let pendingTieSeatIds = null;
function accoladeArtUrl(title) { return `assets/accolades/${String(title || 'arc-complete').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.png`; }
function personalMatchArt(moment) {
  if (moment.art) return moment.art;
  // Older completed games retain the original text-only card, including null art.
  const legacyArt = ['table-victor', 'pod-company', 'turn-order', 'table-chronicle', 'format-finish', 'starting-line',
    'clock-record', 'result-recorded', 'finish-call', 'turn-logged', 'place-recorded', 'closing-total'];
  for (const name of [moment.id, moment.category, moment.title]) {
    const key = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (legacyArt.includes(key)) return key;
  }
  return 'arc-complete';
}
function winnerArtUrl(winner, gameKey) { const variants = ['last-one-standing', 'table-monarch', 'arc-victor']; const seed = [...String(gameKey || winner?.id || '')].reduce((total, character) => total + character.codePointAt(0), 0); return `assets/accolades/${variants[seed % variants.length]}.png`; }
const achievementRarityLabel = (rarity) => ({ common: 'Common', uncommon: 'Uncommon', rare: 'Rare', epic: 'Epic', legendary: 'Legendary' })[rarity] || 'Common';
const achievementRarityMark = (rarity) => ({ common: '◇', uncommon: '✦', rare: '✧', epic: '✹', legendary: '✪' })[rarity] || '◇';
const achievementCardHtml = (achievement, showNew = false) => {
  const rarity = achievement.rarity || 'common';
  const names = achievement.unlockedSkinNames || (achievement.unlockedSkinName ? [achievement.unlockedSkinName] : []);
  const skinReward = names.map(name => `<small class="achievement-skin-reward">You unlocked the ${escapeHtml(name)} skin.</small>`).join('');
  return `<article class="achievement-card" data-rarity="${escapeHtml(rarity)}">
    <span aria-hidden="true">${achievementRarityMark(rarity)}</span>
    <div>
      <small class="achievement-rarity">${escapeHtml(achievementRarityLabel(rarity))}</small>
      <strong>${escapeHtml(achievement.title)}</strong>
      ${skinReward}
      <small>${escapeHtml(achievement.detail)}</small>
      ${showNew && achievement.isNew ? '<b class="achievement-card-new">New</b>' : ''}
    </div>
  </article>`;
};
function showAchievementUnlocks(gameKey) {
  const unlocked = unlockedAchievementsByGame.get(gameKey) || [];
  if (!unlocked.length || dom.achievementDialog.open) return false;
  dom.achievementDialog.dataset.gameKey = gameKey;
  dom.achievementDialog.querySelector('.eyebrow').textContent = 'ACHIEVEMENT UNCOVERED';
  dom.achievementTitle.textContent = unlocked.length === 1 ? 'Achievement uncovered' : `${unlocked.length} achievements uncovered`;
  dom.achievementSummary.textContent = unlocked.length === 1 ? 'Your game added something new to your chronicle.' : 'Your game uncovered several new entries in your chronicle.';
  dom.achievementUnlockList.innerHTML = unlocked.map(achievement => achievementCardHtml(achievement)).join('');
  dom.achievementDialog.showModal(); return true;
}
const appearanceCatchUp = createAppearanceCatchUp({
  getToken: personalAccountToken,
  async requestNotice(token) {
    const lease = currentPersonalAccess();
    if (lease.status !== 'authorized' || lease.session.token !== token) throw accountRecoveryError();
    const response = await personalFetch(lease, '/api/account/appearance-catch-up', { headers: { authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error('Collection notice unavailable');
    return (await response.json()).notice;
  },
  async acknowledge(id, token) {
    const lease = currentPersonalAccess();
    if (lease.status !== 'authorized' || lease.session.token !== token) throw accountRecoveryError();
    const response = await personalFetch(lease, '/api/account/appearance-catch-up/viewed', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ id }),
    });
    if (!response.ok) throw new Error('Collection notice acknowledgement unavailable');
  },
  canShow: () => myGamesDialog.open && !['playing', 'complete'].includes(state?.lifecycle)
    && !document.querySelector('dialog[open]:not(#myGamesDialog)'),
  show(notice) {
    delete dom.achievementDialog.dataset.gameKey;
    dom.achievementDialog.dataset.catchUpId = notice.id;
    dom.achievementDialog.querySelector('.eyebrow').textContent = 'COLLECTION UPDATED';
    dom.achievementTitle.textContent = notice.skins.length === 1 ? 'Skin unlocked' : 'Skins unlocked';
    dom.achievementSummary.textContent = 'Your earlier Commander games earned these skins. Choose one in your profile settings.';
    dom.achievementUnlockList.innerHTML = notice.skins.map(skin => achievementCardHtml({ ...skin.achievement, unlockedSkinName: skin.name })).join('');
    dom.achievementDialog.showModal();
  },
  close() { if (dom.achievementDialog.dataset.catchUpId && dom.achievementDialog.open) dom.achievementDialog.close(); },
});
function showPersonalMatchMoment(moment) {
  const card = !moment || moment.kind === 'recap'
    ? { title: 'Arc Complete', category: 'Arc Complete', line: 'You completed this game.', fact: 'Game finished', art: 'arc-complete' }
    : moment;
  const art = personalMatchArt(card);
  dom.personalMatchMomentTitle.textContent = card.title;
  dom.personalMatchMoment.toggleAttribute('data-text-card', !art);
  dom.personalMatchArt.hidden = !art;
  dom.personalMatchArt.dataset.category = card.category || '';
  dom.personalMatchArt.dataset.variant = String(card.variant || 0);
  dom.personalMatchArt.style.backgroundImage = art ? 'url("' + accoladeArtUrl(art) + '")' : '';
  dom.personalMatchMomentLine.textContent = card.line;
  dom.personalMatchMomentFact.textContent = card.fact;
  dom.personalMatchMomentFact.hidden = !card.fact;
  dom.personalMatchMoment.hidden = false;
  return true;
}
function finishEndGameFlow(key) {
  if (!dom.victoryDialog.open) return;
  dom.victoryDialog.close('complete');
  dismissedVictoryKeys.add(key);
  void (async () => {
    await automaticSavePromises.get(key);
    if (key !== victoryKey(state?.gameResult) || dom.achievementDialog.open) return;
    if (!showAchievementUnlocks(key)) void beginIntermission(key);
  })();
}
function advanceEndGameFlow(key) {
  if (!dom.victoryDialog.open) return;
  if (victoryStage === 'winner') {
    const showAccoladeStage = () => {
      if (!dom.victoryDialog.open || key !== victoryKey(state?.gameResult)) return;
      if (dom.personalMatchMoment.hidden) showPersonalMatchMoment(null);
      victoryStage = 'accolade';
      dom.victoryDialog.dataset.stage = victoryStage;
      dom.victoryDialog.setAttribute('aria-labelledby', 'personalMatchMomentTitle');
      $('#victoryTapHint').textContent = 'Tap anywhere to continue';
    };
    void (personalMomentPromises.get(key) || Promise.resolve()).then(showAccoladeStage, showAccoladeStage);
    return;
  }
  finishEndGameFlow(key);
}
async function loadSaveGameDecks() {
  const profileEpoch = awardProfileEpoch;
  try { const accountLease = await personalAccountLease(); const token = accountLease?.session.token; if (!token || profileEpoch !== awardProfileEpoch) return; const response = await personalFetch(accountLease, '/api/account/decks', { headers: { authorization: `Bearer ${token}` } }); if (!response.ok) return; const { decks } = await response.json(); if (profileEpoch !== awardProfileEpoch) return; dom.saveGameDeck.innerHTML = `<option value="">No deck selected</option>${decks.map(deck => `<option value="${escapeHtml(deck.deckId)}">${escapeHtml([deck.commanderName, deck.name].filter(Boolean).join(' · '))}</option>`).join('')}`; } catch { /* Saving a game remains available without a deck. */ }
}
async function loadCommanderDecks(draft = commanderSetupDraft) {
  try {
    const accountLease = await personalAccountLease(); const token = accountLease?.session.token;
    if (!token || draft !== commanderSetupDraft || !commanderSetupContextMatches(draft)) return;
    const response = await personalFetch(accountLease, '/api/account/decks', { headers: { authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error('Saved decks could not load. You can enter commanders manually.');
    const { decks } = await response.json();
    if (draft !== commanderSetupDraft || !commanderSetupContextMatches(draft) || draft.saving) return;
    const draftDeckId = dom.commanderDeck.value;
    commanderDecks = decks;
    dom.commanderDeck.innerHTML = `<option value="">Enter commanders manually</option>${decks.map(deck => `<option value="${escapeHtml(deck.deckId)}">${escapeHtml([deck.name, deck.commanderName].filter(Boolean).join(' · '))}</option>`).join('')}`;
    dom.commanderDeck.value = draftDeckId;
    dom.commanderDeckField.hidden = false;
  } catch (error) {
    if (draft === commanderSetupDraft && commanderSetupContextMatches(draft)) showCommanderSetupError(error.message);
  }
}
function sortSetupDecks(decks) { return [...decks].sort((left, right) => Number(right.favorite) - Number(left.favorite) || String(left.name || left.commanderName || '').localeCompare(String(right.name || right.commanderName || ''), undefined, { sensitivity: 'base' })); }
async function loadSetupDecks() {
  const profileEpoch = awardProfileEpoch;
  try { const accountLease = await personalAccountLease(); const token = accountLease?.session.token; if (!token || profileEpoch !== awardProfileEpoch) return; const response = await personalFetch(accountLease, '/api/account/decks', { headers: { authorization: `Bearer ${token}` } }); if (!response.ok) return; const { decks } = await response.json(); if (profileEpoch !== awardProfileEpoch) return; setupDecks = sortSetupDecks(decks); const options = `<option value="">No deck selected</option>${setupDecks.map(deck => `<option value="${escapeHtml(deck.deckId)}">${escapeHtml(`${deck.favorite ? '★ ' : ''}${[deck.commanderName, deck.name, deck.colors?.join('')].filter(Boolean).join(' · ')}`)}</option>`).join('')}`; [dom.createDeck, dom.joinDeck].forEach(select => { select.innerHTML = options; select.value = ''; }); $('#joinSignInDeckButton').hidden = true; updateFormatSetup(); } catch {} }
function renderVictory() {
  const result = state?.gameResult; const winner = winnerFromResult();
  const timedDraw = result?.reason === 'timed_draw';
  const tied = result?.reason === 'agreed_tie';
  const tiedPlayers = tied ? state.players.filter(player => result.tiedSeatIds.includes(Number(player.id.slice(1)) - 1)) : [];
  const tiedNames = tiedPlayers.map(displayName).join(' and ');
  dom.viewCelebrationButton.textContent = tied || timedDraw ? 'View result' : 'View celebration';
  dom.victoryNotice.hidden = !result || (!winner && !timedDraw && !tied);
  dom.viewCelebrationButton.hidden = !result || (!winner && !timedDraw && !tied);
  dom.saveGameButton.hidden = !result?.saveEligible;
  if (!result || (!winner && !timedDraw && !tied)) { shownVictoryKey = null; victoryStage = 'winner'; if (dom.victoryDialog.open) dom.victoryDialog.close('game-reset'); return; }
  const declared = result.reason === 'declared_winner';
  dom.victoryNotice.textContent = tied ? `AGREED TIE · ${tiedNames}` : timedDraw ? 'TIMED DRAW · Surviving players share placement points' : `${declared ? 'WINNER' : 'LAST PLAYER STANDING'} · ${displayName(winner)}`;
  if (practiceRelease !== null) {
    dom.viewCelebrationButton.hidden = true;
    return;
  }
  const actingSeatId = state.localSimulation ? state.activePlayerId : state.ownerPlayerId;
  const key = victoryKey(result);
  // Preserve the existing rapid-correction grace period before saving/revealing.
  if (result.reason === 'last_player_standing' && lifeChange && Date.now() - (lifeChange.startedAt || 0) < 700) { setTimeout(() => render(), 700); return; }
  // Verified personal saves do not depend on a winner or the optional hub being closed.
  if (!automaticSavePromises.has(key)) {
    const saving = saveGameToHistory({ automatic: true, gameKey: key });
    automaticSavePromises.set(key, saving);
  }
  if (competitionHub.isOpen()) return;
  // A phone may be inspecting another seat when the game ends. Return it to
  // its claimed seat before revealing a personal accolade, so the visible card
  // and the connection-scoped award always describe the same player.
  if (key !== shownVictoryKey && !state.localSimulation && state.activePlayerId !== state.ownerPlayerId) {
    state.activePlayerId = state.ownerPlayerId;
    render();
    return;
  }
  if (key !== shownVictoryKey) {
    shownVictoryKey = key;
    const youWon = winner?.id === actingSeatId;
    dom.victoryEyebrow.textContent = tied ? 'THE TABLE HAS SPOKEN' : timedDraw ? 'ROUND COMPLETE' : declared ? 'THE TABLE HAS SPOKEN' : 'LAST PLAYER STANDING';
    dom.victoryTitle.textContent = tied ? 'Agreed tie' : timedDraw ? 'Timed draw' : youWon ? 'You win' : `${displayName(winner)} wins`;
    const declaredDetail = String(result.declarationDetail || '');
    dom.victoryDetail.textContent = tied ? `${tiedNames} agreed to a tie. ${result.winnerSeatIds?.length ? 'Both players receive a win.' : 'No wins awarded in a two-player game.'}` : timedDraw ? 'No winner was recorded. Surviving players share the remaining top placement points after the host confirms the order.' : declaredDetail
      ? `${youWon ? 'The table declared you the winner' : `${displayName(winner)} was declared the winner`}: ${declaredDetail}`
      : (youWon ? (declared ? 'The table declared you the winner.' : 'You are the last player standing.') : (declared ? `${displayName(winner)} was declared the winner.` : `${displayName(winner)} is the last player standing.`));
    dom.victoryArt.src = tied ? 'assets/victory-seal-v1.png' : timedDraw ? accoladeArtUrl('arc-complete') : winnerArtUrl(winner, key);
    // A completed shared-table result is the record of the game. Save it for
    // each signed-in player without relying on them to remember a final tap.
    const saving = automaticSavePromises.get(key);
    dom.personalMatchMoment.hidden = true; dom.personalMatchMoment.classList.remove('achievement-reveal');
    const momentRequest = state.localSimulation ? Promise.resolve({ moment: null })
      : saving.then(saved => {
        if (victoryKey(state?.gameResult) !== key) return { moment: null };
        return saved?.moment ? saved : transport.getPersonalMatchMoment([], result.gameId);
      });
    const showAccolade = ({ moment } = {}) => {
      if (victoryKey(state?.gameResult) !== key) return false;
      return showPersonalMatchMoment(moment);
    };
    personalMomentPromises.set(key, momentRequest.then(showAccolade, () => showAccolade()));
    if (!dom.victoryDialog.open) { victoryStage = 'winner'; dom.victoryDialog.dataset.stage = victoryStage; dom.victoryDialog.setAttribute('aria-labelledby', 'victoryTitle'); victoryDismissReady = false; dom.victoryDialog.showModal(); $('#victoryTapHint').textContent = 'Game complete'; clearTimeout(victoryDismissTimer); victoryDismissTimer = setTimeout(() => { victoryDismissReady = true; $('#victoryTapHint').textContent = 'Tap anywhere to continue'; }, 1200); }
  }
}
function openQuickFeedback() { if (!state?.gameResult || state.localSimulation || state.feedbackPromptSeatId !== transport.seatId || localStorage.getItem('fivefold-arc:quick-feedback-until') > Date.now()) return; $('#quickFeedbackDialog').showModal(); }
function setInterfaceStyle(style, { persistAccount = false } = {}) {
  interfaceStyle = style === 'dial' ? 'dial' : 'button';
  try { localStorage.setItem(INTERFACE_STYLE_KEY, interfaceStyle); } catch { /* preference is optional for guests */ }
  if (accountInterfaceStyle) accountInterfaceStyle.value = interfaceStyle;
  if (dom.game) dom.game.dataset.interfaceStyle = interfaceStyle;
  applyGameDefaultLayout();
  if (state) render();
  if (persistAccount) void saveAccountPreferences();
}
const gameDefaultLayoutStyle = document.createElement('style'); gameDefaultLayoutStyle.textContent = 'html.game-layout-active #gameView .pod-strip{translate:var(--game-layout-pod-strip-x,0) var(--game-layout-pod-strip-y,0);scale:var(--game-layout-pod-strip-scale,1);transform-origin:center}html.game-layout-active #gameView .counter-readout{translate:var(--game-layout-counter-readout-x,0) var(--game-layout-counter-readout-y,0);scale:var(--game-layout-counter-readout-scale,1);transform-origin:center}html.game-layout-active #gameView .dial-gesture{translate:var(--game-layout-dial-surface-x,0) var(--game-layout-dial-surface-y,0);scale:var(--game-layout-dial-surface-scale,1);transform-origin:center}html.game-layout-active #gameView .source-panel{translate:var(--game-layout-commander-damage-x,0) var(--game-layout-commander-damage-y,0);scale:var(--game-layout-commander-damage-scale,1);transform-origin:center}html.game-layout-active #gameView #turnActions{translate:var(--game-layout-turn-actions-x,0) var(--game-layout-turn-actions-y,0);scale:var(--game-layout-turn-actions-scale,1);transform-origin:center}html.game-layout-active #gameView .adjust-controls{translate:var(--game-layout-adjust-controls-x,0) var(--game-layout-adjust-controls-y,0);scale:var(--game-layout-adjust-controls-scale,1);transform-origin:center}html.game-layout-active #gameView .custom-life-button{translate:var(--game-layout-custom-life-x,0) var(--game-layout-custom-life-y,0);scale:var(--game-layout-custom-life-scale,1);transform-origin:center}html.game-layout-active #gameView .commander-tax-quick{translate:var(--game-layout-commander-tax-x,0) var(--game-layout-commander-tax-y,0);scale:var(--game-layout-commander-tax-scale,1);transform-origin:center}html.game-layout-active #gameView .mode-nav{translate:var(--game-layout-mode-nav-x,0) var(--game-layout-mode-nav-y,0);scale:var(--game-layout-mode-nav-scale,1);transform-origin:center}'; document.head.append(gameDefaultLayoutStyle);
function applyGameDefaultLayout() { const layout = gameDefaultLayout?.modeLayouts?.[interfaceStyle]; if (!layout) return; document.documentElement.classList.add('game-layout-active'); const regions = { podStrip: 'pod-strip', counterReadout: 'counter-readout', dialSurface: 'dial-surface', commanderDamage: 'commander-damage', turnActions: 'turn-actions', adjustControls: 'adjust-controls', customLife: 'custom-life', commanderTax: 'commander-tax', modeNav: 'mode-nav' }; Object.entries(regions).forEach(([key, css]) => { const placement = layout.componentLayout?.[key] || {}; document.documentElement.style.setProperty(`--game-layout-${css}-x`, `${Math.min(100, Math.max(-100, Number(placement.x) || 0))}px`); document.documentElement.style.setProperty(`--game-layout-${css}-y`, `${Math.min(140, Math.max(-140, Number(placement.y) || 0))}px`); document.documentElement.style.setProperty(`--game-layout-${css}-scale`, String(Math.min(140, Math.max(70, Number(placement.scale) || 100)) / 100)); }); dialLayout.update(); }
async function loadGameDefaultLayout() { try { const response = await fetch('/api/game-layout', { cache: 'no-store' }); if (!response.ok) return; gameDefaultLayout = (await response.json()).layout; applyGameDefaultLayout(); } catch { /* Game play remains available if the optional layout cannot load. */ } }
const productionSkinRenderer = createRendererBridge(document, {
  modeLabel: counterModeLabel,
  getCommanderTable: () => state && ({
    owner: state.ownerPlayerId,
    viewed: state.activePlayerId,
    seats: Object.fromEntries(state.players.map(player => [player.id, playerIdentity(player)])),
  }),
});
function deviceAppearanceChoice() {
  if (stagingReviewChoice !== undefined) return stagingReviewChoice;
  try { return localStorage.getItem(DEVICE_APPEARANCE_KEY) || ''; } catch { return ''; }
}
function setDeviceAppearanceChoice(choice) {
  try {
    if (stagingReviewChoice !== undefined) {
      stagingReviewChoice = choice;
      sessionStorage.setItem(STAGING_REVIEW_CHOICE_KEY, choice);
    } else if (choice) {
      localStorage.setItem(DEVICE_APPEARANCE_KEY, choice);
    } else {
      localStorage.removeItem(DEVICE_APPEARANCE_KEY);
    }
  } catch { /* Preferences are optional. */ }
}
function unlockedSkinChoices() {
  return accountSkinChoices.filter(skin => skin.state === 'unlocked' || skin.state === 'new');
}
function skinRewardRowHtml(skin) {
  const locked = skin.state === 'locked';
  const heading = '<strong>' + escapeHtml(skin.name) + '</strong> <span>' + (locked ? 'Locked' : 'Unlocked') + '</span>';
  if (!Array.isArray(skin.progress) || !skin.progress.length) {
    return '<li>' + heading + '<small>' + escapeHtml(skin.achievement.detail) + '</small></li>';
  }
  const earned = skin.progress.filter(part => part.earned === true).length;
  // Prior owners keep the skin even if their five-achievement path is unfinished.
  if (!locked && earned < skin.progress.length) return '<li>' + heading + '</li>';
  const panes = skin.progress.map(part => '<i' + (part.earned ? ' class="earned"' : '') + '></i>').join('');
  const parts = skin.progress.map(part => '<li><div>' + escapeHtml(part.title) +
    (part.detail ? '<small>' + escapeHtml(part.detail) + '</small>' : '') + '</div><small>' +
    (part.earned ? 'Earned' : 'Still to earn') + '</small></li>').join('');
  return '<li>' + heading + '<details class="skin-achievement-path"><summary>' + earned + ' of ' +
    skin.progress.length + ' achievements <b class="skin-achievement-panes" aria-hidden="true">' +
    panes + '</b></summary><ul>' + parts + '</ul></details></li>';
}
function renderProfileSkinChoices(selectedId = accountPreferences?.personalSkinId || '') {
  const choices = [...publishedSkins, ...unlockedSkinChoices()];
  accountPersonalSkin.innerHTML = '<option value="">Standard shared appearance</option>' + choices.map(skinOption).join('');
  accountPersonalSkin.value = choices.some(skin => skin.id === selectedId) ? selectedId : '';
  accountSkinRewards.querySelector('ul').innerHTML = accountSkinChoices.map(skinRewardRowHtml).join('');
  accountSkinRewards.hidden = accountPersonalSkinField.hidden || !accountSkinChoices.length;
  const tableSkin = $('#tableSkin');
  const oldChoice = tableSkin.value;
  tableSkin.innerHTML = tableSkinOptions([...publishedSkins, ...unlockedSkinChoices()]);
  if ([...tableSkin.options].some(option => option.value === oldChoice)) tableSkin.value = oldChoice;
}
function skinOption(skin) {
  return '<option value="' + escapeHtml(skin.id) + '">' + escapeHtml(skin.name) + '</option>';
}
function tableSkinOptions(skins) {
  return '<option value="">Standard appearance</option>' + skins.map(skinOption).join('');
}
function renderDeviceAppearanceChoice() {
  const shared = state?.tableSkinId || '';
  const choice = deviceAppearanceChoice();
  const earned = unlockedSkinChoices().filter(skin => skin.id === 'field-notes' || !stagingReviewSkins.some(review => review.id === 'review:' + skin.id));
  const reviews = stagingReviewSkins.map(review => review.id === 'review:field-notes' && earned.some(skin => skin.id === 'field-notes')
    ? {...review, name:review.name + ' (original collection preview)'} : review);
  const skins = [...publishedSkins, ...earned, ...reviews];
  dom.deviceAppearanceField.hidden = !state || (!shared && !skins.length);
  if (dom.deviceAppearanceField.hidden) return;
  const choices = ['<option value="">Automatic — my saved or table appearance</option>'];
  if (shared) choices.push('<option value="table">Use table appearance</option>');
  choices.push('<option value="standard">Standard appearance</option>', ...skins.map(skinOption));
  dom.deviceAppearanceChoice.innerHTML = choices.join('');
  dom.deviceAppearanceChoice.value = [...dom.deviceAppearanceChoice.options].some(option => option.value === choice) ? choice : '';
}
async function loadPublishedSkinChoices() {
  try {
    const response = await fetch('/api/game-skins', { cache: 'no-store' });
    if (!response.ok) return;
    publishedSkins = (await response.json()).skins || [];
    renderProfileSkinChoices();
    renderDeviceAppearanceChoice();
    void applySelectedAppearance();
  } catch { /* A skin catalog outage never blocks play. */ }
}
async function refreshAccountSkinChoices(token, profileEpoch, accountLease) {
  try {
    const response = await personalFetch(accountLease, '/api/account/skin-access', { headers: { authorization: 'Bearer ' + token } });
    if (!response.ok) return;
    const { access } = await response.json();
    if (profileEpoch !== awardProfileEpoch) return;
    accountSkinChoices = access.skins || [];
    renderProfileSkinChoices(accountPersonalSkin.value);
    renderDeviceAppearanceChoice();
    void applySelectedAppearance();
  } catch { /* Refresh the profile on its next open. */ }
}
function clearPublishedSkin() {
  if (document.documentElement.hasAttribute('data-collection-treatment')) applyCollectionVisual(document.documentElement, null);
  productionSkinRenderer.clear(); dialLayout.update();
}
function applyPublishedSkin(skin) { productionSkinRenderer.apply(skin, interfaceStyle); dialLayout.update(); }
function applyPublishedSkinArt() { productionSkinRenderer.refreshArt(interfaceStyle); }
function applyEarnedAppearance(skin) {
  clearPublishedSkin();
  applyCollectionVisual(document.documentElement, skin.visual, skin.artwork);
  // Existing released collection skins retain their original path. Explicit
  // v2 rewards use the same cosmetic renderer as owned/public Studio skins.
  if (skin.rendererVersion === 2) {
    applyPublishedSkin(skin);
    if (state) render();
    applyPublishedSkinArt(skin);
  }
}
async function applySelectedAppearance() {
  const shared = state?.tableSkinId || '';
  const earned = unlockedSkinChoices();
  const available = [...publishedSkins, ...earned];
  const savedId = accountPreferences?.usePersonalSkin ? accountPreferences.personalSkinId : '';
  const personal = available.some(skin => skin.id === savedId) ? savedId : '';
  const deviceChoice = deviceAppearanceChoice();
  const reviewSkin = stagingReviewSkins.find(skin => skin.id === deviceChoice);
  const personalChoice = available.some(skin => skin.id === deviceChoice) ? deviceChoice : '';
  const ownChoice = reviewSkin?.id || personalChoice || personal;
  const followsTable = deviceChoice === 'table' || (deviceChoice !== 'standard' && !ownChoice);
  const id = followsTable ? shared : deviceChoice === 'standard' ? '' : ownChoice;
  const sharedAchievement = Boolean(followsTable && id && state?.earnedTableSkinName && !state.localSimulation);
  const key = sharedAchievement ? 'room:' + state.podCode + ':' + id : id;
  if (key && pendingGameSkinId === key) return;
  const generation = ++appearanceRequestGeneration;
  pendingGameSkinId = '';
  if (key && activeGameSkinId === key) return;
  if (activeGameSkinId.startsWith('room:')) {
    activeGameSkinId = '';
    clearPublishedSkin();
  }
  if (!id) {
    activeGameSkinId = '';
    clearPublishedSkin();
    return;
  }
  if (reviewSkin) {
    clearPublishedSkin();
    applyCollectionVisual(document.documentElement, reviewSkin.visual, reviewSkin.artwork);
    activeGameSkinId = id;
    return;
  }
  pendingGameSkinId = key;
  try {
    if (sharedAchievement) {
      const skin = await transport.sharedAchievementSkin();
      if (generation !== appearanceRequestGeneration) return;
      if (skin?.id !== id) throw new Error();
      activeGameSkinId = key;
      applyEarnedAppearance(skin);
      return;
    }
    const headers = {};
    const isEarned = earned.some(skin => skin.id === id);
    let accountLease;
    if (isEarned) {
      accountLease = await personalAccountLease(); const token = accountLease?.session.token;
      if (generation !== appearanceRequestGeneration) return;
      if (!token) throw new Error();
      headers.authorization = 'Bearer ' + token;
    }
    const response = await (isEarned ? personalFetch(accountLease, '/api/game-skins/' + encodeURIComponent(id), { headers, cache: 'no-store' }) : fetch('/api/game-skins/' + encodeURIComponent(id), { headers, cache: 'no-store' }));
    if (!response.ok) throw new Error();
    const { skin } = await response.json();
    if (generation !== appearanceRequestGeneration) return;
    if (isEarned) {
      activeGameSkinId = id;
      applyEarnedAppearance(skin);
      return;
    }
    if (document.documentElement.hasAttribute('data-collection-treatment')) clearPublishedSkin();
    activeGameSkinId = id;
    applyPublishedSkin(skin);
    if (state) render();
    applyPublishedSkinArt(skin);
  } catch {
    if (generation !== appearanceRequestGeneration) return;
    activeGameSkinId = '';
    clearPublishedSkin();
  } finally {
    if (generation === appearanceRequestGeneration) pendingGameSkinId = '';
  }
}
async function loadStagingAppearanceReview() {
  const storageKey = 'fivefold-arc:staging-appearance-review';
  const linkKey = new URLSearchParams(location.hash.slice(1)).get('skin-review');
  let reviewKey = linkKey;
  try { reviewKey ||= sessionStorage.getItem(storageKey); } catch { /* Storage is optional. */ }
  if (!reviewKey) return;
  if (linkKey) history.replaceState(history.state, '', location.pathname + location.search);
  const banner = $('.staging-environment-banner');
  try {
    if (!/^[A-Za-z0-9_-]{43}$/.test(reviewKey)) throw new Error();
    const { unlockStagingAppearanceReview } = await import('./staging-appearance-review.js?v=3');
    const response = await fetch('./appearance-collection.enc?v=3', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const { skins, initialChoice } = await unlockStagingAppearanceReview(new Uint8Array(await response.arrayBuffer()), reviewKey);
    stagingReviewSkins = skins;
    stagingReviewChoice = initialChoice;
    try {
      const saved = sessionStorage.getItem(storageKey) === reviewKey ? sessionStorage.getItem(STAGING_REVIEW_CHOICE_KEY) : null;
      if (saved === '' || saved === 'table' || saved === 'standard'
        || publishedSkins.some(skin => skin.id === saved) || skins.some(skin => skin.id === saved)
        || unlockedSkinChoices().some(skin => skin.id === saved)) stagingReviewChoice = saved;
      sessionStorage.setItem(storageKey, reviewKey);
    } catch { /* Storage is optional. */ }
    document.documentElement.setAttribute('data-private-skin-review', '');
    banner.textContent = 'TEST ENVIRONMENT · Private skin review';
    dom.quickTestButton.hidden = false;
    renderDeviceAppearanceChoice();
    void applySelectedAppearance();
  } catch {
    try { sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
    banner.textContent = 'TEST ENVIRONMENT · Skin review link is unavailable';
  }
}
function applyAccountPreferences(preferences, skins = []) {
  accountPreferredName.value = preferences.preferredName || ''; accountDefaultPlayerCount.value = String(preferences.defaultPlayerCount || 4); accountDefaultRoundLimit.value = preferences.defaultRoundLimitMinutes || '';
  accountPreferences = preferences;
  accountSkinChoices = skins;
  accountUsePersonalSkin.checked = Boolean(preferences.usePersonalSkin);
  renderProfileSkinChoices();
  renderDeviceAppearanceChoice();
  setInterfaceStyle(preferences.interfaceStyle, { persistAccount: false });
  void applySelectedAppearance();
}
async function finishAccountSignIn(token, registeredLease, profileUI) {
  if (!token) throw new Error('Sign-in did not return an account session.');
  const currentUI = () => !profileUI || ownsProfileSignInUI(profileUI);
  if (!currentUI()) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
  const generation = accountViewGeneration, epoch = accountHostEpoch;
  const paired = registeredLease?.session || await captureRegistrationSession(token);
  if (generation !== accountViewGeneration || epoch !== accountHostEpoch || !isAccountSessionCurrent(paired) || !currentUI()) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
  if (registeredLease && !isPersonalLeaseCurrent(registeredLease)) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
  resetAwardProfile();
  const profileEpoch = awardProfileEpoch;
  clearPrivateDeckState({ signedIn: true }); clearAccountAppearance(); renderHomeAccount(true);
  let accountLease;
  try { accountLease = await personalAccountLease({ session: paired, restore: false, fresh: true }); }
  catch (error) { if (profileEpoch === awardProfileEpoch && currentUI()) { renderAccountRecovery(); if (error?.code !== 'ACCOUNT_RECOVERY_STALE') myGamesStatus.textContent = error.message; } throw error; }
  if (!accountLease || profileEpoch !== awardProfileEpoch || !currentUI()) return;
  try {
    const response = await personalFetch(accountLease, '/api/account/preferences', { headers: { authorization: 'Bearer ' + accountLease.session.token } });
    if (response.ok) {
      const { preferences, skins } = await response.json();
      if (profileEpoch !== awardProfileEpoch || !currentUI()) return;
      applyAccountPreferences(preferences, skins);
      if (preferences.preferredName) { dom.createName.value ||= preferences.preferredName; dom.joinName.value ||= preferences.preferredName; }
      const playerDefault = $(`input[name="playerCount"][value="${preferences.defaultPlayerCount || 4}"]`);
      if (playerDefault) playerDefault.checked = true;
      dom.roundLimitMinutes.value ||= preferences.defaultRoundLimitMinutes || '';
    }
  } catch { if (!isPersonalLeaseCurrent(accountLease)) return; }
  if (!currentUI()) return;
  if (pendingSignInReturn?.view === 'join') await loadSetupDecks();
  if (!isPersonalLeaseCurrent(accountLease) || !currentUI()) return;
  myGamesDialog.close();
  const returnTo = pendingSignInReturn; pendingSignInReturn = null;
  if (returnTo?.view === 'join' && $('#podCode').value.trim().toUpperCase() === returnTo.code) { showView(dom.joinSeatView); showJoinStep(returnTo.step); }
  else showView(dom.landing);
  competitionHub.authChanged(true);
}
async function restoreSavedAccountSession(identityReady) {
  const profileEpoch = awardProfileEpoch;
  try {
    const accountLease = await personalAccountLease({ restore: true }).finally(identityReady);
    if (!accountLease || profileEpoch !== awardProfileEpoch || !isPersonalLeaseCurrent(accountLease)) return;
    // Finish the account transition before Home can open a new draft.
    // Preferences may finish while that draft is in use.
    competitionHub.authChanged(true, { restored: true });
    renderHomeAccount(true);
    const response = await personalFetch(accountLease, '/api/account/preferences', { headers: { authorization: 'Bearer ' + accountLease.session.token } });
    if (response.ok) {
      const { preferences, skins } = await response.json();
      if (profileEpoch !== awardProfileEpoch) return;
      applyAccountPreferences(preferences, skins);
      if (preferences.preferredName) { dom.createName.value ||= preferences.preferredName; dom.joinName.value ||= preferences.preferredName; }
      const playerDefault = $(`input[name="playerCount"][value="${preferences.defaultPlayerCount || 4}"]`);
      if (playerDefault) playerDefault.checked = true;
      dom.roundLimitMinutes.value ||= preferences.defaultRoundLimitMinutes || '';
    }
  } catch (error) { if (profileEpoch === awardProfileEpoch && error.code !== 'ACCOUNT_RECOVERY_STALE') { if (personalSession && isAccountSessionCurrent(personalSession)) renderHomeAccount(true); renderAccountRecovery(); } }
}
let profileLoadAttempt = 0;
let accountExportSession = null;
function retireAccountExport() {
  const previous = accountExportSession; accountExportSession = null;
  previous?.controller.abort();
  exportAccountButton.disabled = false;
  const panel = $('#accountExportSections'); if (panel) panel.hidden = true;
  for (const kind of ['PodContent', 'CommunityInbox']) {
    const button = $('#export' + kind + 'Button');
    if (button) { button.hidden = true; button.disabled = false; button.onclick = null; }
    const status = $('#export' + kind + 'Status'); if (status) status.textContent = '';
  }
}
function prepareProfileLoading() {
  retireAccountExport();
  $('#accountMeetupInvitationBlocks')?.remove();
  myGamesDialog.querySelector('#myGamesTitle').textContent = 'My profile';
  myGamesStatus.textContent = 'Loading your profile…';
  myGamesContent.hidden = true; accountSkinRewards.hidden = true;
  [myGamesSignInButton, emailSignInButton, emailSignInFields, forgotPasswordButton, createAccountButton,
    accountPreferredNameField, accountDefaultPlayerCountField, accountDefaultRoundLimitField,
    accountInterfaceStyleField, accountPersonalSkinField, accountUsePersonalSkinField,
    saveAccountPreferencesButton, exportAccountButton, deleteAccountButton, signOutButton]
    .forEach(control => { control.hidden = true; });
  accountPassword.value = '';
}
myGamesDialog.addEventListener('close', () => {
  if (myGamesDialog.open) return;
  profileLoadAttempt++;
  profileSignInUI = null;
  retireAccountView();
  if (!homeAccountSignedIn) { pendingIntroductionLink = null; startupIntroductionPending = false; }
  void refreshHomeEntries(homeAccountSignedIn);
  refreshComePlayBrowseEntry(homeAccountSignedIn);
});
myGamesDialog.addEventListener('cancel', () => { profileLoadAttempt++; profileSignInUI = null; retireAccountView(); });
async function showMyGames() {
  const profileEpoch = awardProfileEpoch, attempt = ++profileLoadAttempt;
  const currentProfile = () => profileEpoch === awardProfileEpoch && attempt === profileLoadAttempt && myGamesDialog.open;
  prepareProfileLoading();
  try {
    const accountLease = await personalAccountLease(); const token = accountLease?.session.token;
    if (!currentProfile()) return;
    if (!token) { myGamesDialog.close(); openSignIn(); return; }
    const response = await personalFetch(accountLease, '/api/account/history', { headers: { authorization: `Bearer ${token}` } });
    if (!currentProfile()) return;
    if (!response.ok) throw new Error('Your games are not available yet.');
    const history = (await response.json()).history;
    if (!currentProfile()) return;
    const preferencesResponse = await personalFetch(accountLease, '/api/account/preferences', { headers: { authorization: `Bearer ${token}` } });
    if (!currentProfile()) return;
    const { preferences, skins } = preferencesResponse.ok ? await preferencesResponse.json() : { preferences: { preferredName: null, defaultPlayerCount: 4, defaultRoundLimitMinutes: null, interfaceStyle: 'dial', personalSkinId: null, usePersonalSkin: false } };
    if (!currentProfile()) return;
    renderHomeAccount(true); applyAccountPreferences(preferences, skins);
    if (preferences.preferredName) { dom.createName.value ||= preferences.preferredName; dom.joinName.value ||= preferences.preferredName; } const playerDefault = $(`input[name="playerCount"][value="${preferences.defaultPlayerCount || 4}"]`); if (playerDefault) playerDefault.checked = true; dom.roundLimitMinutes.value ||= preferences.defaultRoundLimitMinutes || '';
    myGamesStatus.textContent = `${history.wins} wins${history.ties ? ` · ${history.ties} ties` : ''} in ${history.gamesPlayed} games${history.gamesPlayed ? ` · ${Math.round(history.winRate * 100)}% win rate` : ''}`;
    const historyItems = history.games || history.recentGames;
    myGamesContent.innerHTML = `<section><h3>This month</h3><p>${history.thisMonth?.wins || 0} wins${history.thisMonth?.ties ? ` · ${history.thisMonth.ties} ties` : ''} in ${history.thisMonth?.gamesPlayed || 0} games.${historyItems[0] ? ` Last saved ${new Date(historyItems[0].savedAt).toLocaleDateString()}.` : ''}</p></section><section><h3>Private milestones</h3><p>${(history.milestones || []).map(item => `${item.reached ? '✓' : '○'} ${escapeHtml(item.label)}`).join(' · ') || 'Save your first game to begin.'}</p></section>${history.deckStats?.length ? `<section><h3>Deck statistics</h3><ul>${history.deckStats.map(stat => `<li>${escapeHtml(stat.name || 'Saved deck')}: ${stat.wins}/${stat.gamesPlayed} wins${stat.ties ? ` · ${stat.ties} ties` : ''}${stat.gamesPlayed ? ` · ${Math.round(stat.winRate * 100)}%` : ''}</li>`).join('')}</ul></section>` : ''}<section><h3>Game history</h3><label class="select-field">Find a game<input id="gameHistorySearch" type="search" placeholder="Commander or result"></label><ul id="gameHistoryList">${historyItems.map(game => `<li data-history-game><strong>${game.tied ? (game.won ? 'Win (tie)' : 'Tie') : game.won ? 'Win' : 'Game'} · ${game.tableSize} players${game.place ? ` · ${game.place}${game.place === 1 ? 'st' : game.place === 2 ? 'nd' : game.place === 3 ? 'rd' : 'th'}` : ''}</strong><br><small>${new Date(game.savedAt).toLocaleDateString()}${game.commanderName ? ` · ${escapeHtml(game.commanderName)}` : ''}${game.outcomeDescription ? ` · ${escapeHtml(game.outcomeDescription)}` : ''}</small><br><button type="button" class="text-action" data-remove-game="${escapeHtml(game.gameId)}">Remove</button></li>`).join('') || '<li>No saved games yet.</li>'}</ul></section>`;
    const achievements = history.achievements || []; const achievementSection = myGamesContent.querySelector(':scope > section:nth-of-type(2)'); achievementSection.querySelector('h3').textContent = 'Achievements'; achievementSection.querySelector('p').textContent = achievements.length ? `You have uncovered ${achievements.length} achievement${achievements.length === 1 ? '' : 's'}. More await.` : 'Save a completed game to uncover your first achievement.'; if (achievements.length) { const rarities = ['common', 'uncommon', 'rare', 'epic', 'legendary']; const achievementFolder = (rarity) => achievements.filter(achievement => (achievement.rarity || 'common') === rarity); achievementSection.insertAdjacentHTML('beforeend', `<div class="achievement-folders" aria-label="Achievement rarity folders"><div class="achievement-rarity-tabs" role="tablist" aria-label="Achievement rarity">${rarities.map(rarity => { const items = achievementFolder(rarity); const unread = items.filter(item => item.isNew).length; return `<button type="button" role="tab" aria-selected="false" data-achievement-rarity-tab="${rarity}"><span>${achievementRarityMark(rarity)} ${achievementRarityLabel(rarity)}</span>${unread ? `<b class="achievement-new-mark" aria-label="${unread} new">${unread > 9 ? '9+' : unread}</b>` : ''}</button>`; }).join('')}</div><p class="achievement-folder-prompt">Choose a rarity to view the achievements you have uncovered.</p>${rarities.map(rarity => `<div class="achievement-folder" data-achievement-rarity-panel="${rarity}" hidden>${achievementFolder(rarity).map(achievement => achievementCardHtml(achievement, true)).join('') || `<p class="achievement-folder-empty">No ${achievementRarityLabel(rarity).toLowerCase()} achievements uncovered yet.</p>`}</div>`).join('')}</div>`); }
    const missionPanel = document.createElement('div');
    achievementSection.append(missionPanel);
    mountExplorationCommission(missionPanel, history.explorationCommission, {getToken:personalAccountToken, isCurrent:() => currentProfile() && isPersonalLeaseCurrent(accountLease)});
    myGamesDialog.querySelector('#myGamesTitle').textContent = 'My profile';
    const profileSections = [...myGamesContent.querySelectorAll(':scope > section')];
    const meetupBlocks = document.createElement('details');
    meetupBlocks.id = 'accountMeetupInvitationBlocks';
    meetupBlocks.className = 'setup-options';
    myGamesContent.append(meetupBlocks);
    mountMeetupInvitationSettings(meetupBlocks, {
      targetAccountId: accountLease.targetAccountId,
      isCurrent: () => currentProfile() && isPersonalLeaseCurrent(accountLease),
      request: async id => {
        const token = await personalAccountToken(accountLease);
        const response = await personalFetch(accountLease, '/api/account/meetup-invitation-blocks' + (id ? '/' + id : ''), {
          method: id ? 'DELETE' : 'GET',
          headers: { authorization: 'Bearer ' + token, 'x-account-target': accountLease.targetAccountId },
        });
        if (!response.ok) throw new Error('Meetup invitation settings are unavailable.');
        return response.json();
      },
    });
    const profileSettings = [meetupBlocks, accountPreferredNameField, accountDefaultPlayerCountField, accountDefaultRoundLimitField, accountInterfaceStyleField, accountPersonalSkinField, accountUsePersonalSkinField, saveAccountPreferencesButton, exportAccountButton, deleteAccountButton, signOutButton];
    const overviewProfileFields = [];
    profileSettings.forEach(item => { item.hidden = true; }); accountSkinRewards.hidden = true; overviewProfileFields.forEach(item => { item.hidden = false; });
    profileSections.forEach((section, index) => { section.dataset.profilePanel = String(index); section.hidden = index !== 0; });
    const deckStatsIndex = profileSections.findIndex(section => section.querySelector('h3')?.textContent === 'Deck statistics');
    const gameHistoryIndex = profileSections.findIndex(section => section.querySelector('h3')?.textContent === 'Game history');
    const profileTabs = [{ label: 'Overview', panel: 0 }, { label: 'Achievements', panel: 1 }, ...(deckStatsIndex >= 0 ? [{ label: 'Deck stats', panel: deckStatsIndex }] : []), ...(gameHistoryIndex >= 0 ? [{ label: 'Games', panel: gameHistoryIndex }] : []), { label: 'Settings', panel: 'settings' }];
    myGamesContent.insertAdjacentHTML('afterbegin', `<nav class="profile-tabs" aria-label="Profile sections">${profileTabs.map((tab, index) => `<button type="button" data-profile-tab="${tab.panel}"${index ? '' : ' aria-current="page"'}>${tab.label}</button>`).join('')}</nav>`);
    profileSections[1]?.querySelector('h3')?.replaceChildren('Achievements');
    myGamesContent.querySelectorAll('[data-profile-tab]').forEach(button => button.addEventListener('click', () => {
      const active = button.dataset.profileTab, showingSettings = active === 'settings';
      profileSections.forEach((section, index) => { section.hidden = String(index) !== active; });
      overviewProfileFields.forEach(item => { item.hidden = active !== '0'; });
      profileSettings.forEach(item => { item.hidden = !showingSettings; });
      if (!showingSettings) meetupBlocks.open = false;
      const exportSections = $('#accountExportSections');
      if (exportSections) exportSections.hidden = !showingSettings || !accountExportSession?.ready;
      accountSkinRewards.hidden = !showingSettings || !accountSkinChoices.length;
      myGamesContent.querySelectorAll('[data-profile-tab]').forEach(tab => {
        if (tab === button) tab.setAttribute('aria-current', 'page');
        else tab.removeAttribute('aria-current');
      });
    }));
    myGamesContent.querySelectorAll('[data-achievement-rarity-tab]').forEach(button => button.addEventListener('click', async () => { const rarity = button.dataset.achievementRarityTab; myGamesContent.querySelectorAll('[data-achievement-rarity-panel]').forEach(panel => { panel.hidden = panel.dataset.achievementRarityPanel !== rarity; }); myGamesContent.querySelectorAll('[data-achievement-rarity-tab]').forEach(tab => tab.setAttribute('aria-selected', String(tab === button))); myGamesContent.querySelector('.achievement-folder-prompt')?.setAttribute('hidden', ''); const marker = button.querySelector('.achievement-new-mark'); if (!marker) return; marker.remove(); try { const accountLease = await personalAccountLease(); const token = accountLease?.session.token; if (!token) return; const response = await personalFetch(accountLease, '/api/account/achievements/viewed', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ rarity }) }); if (!response.ok) throw new Error('Achievement view could not be saved.'); } catch { button.insertAdjacentHTML('beforeend', '<b class="achievement-new-mark" aria-label="New achievements">New</b>'); } }));
    myGamesContent.hidden = false;
    if (currentProfile()) void appearanceCatchUp.check();
    $('#gameHistorySearch')?.addEventListener('input', event => { const query = event.currentTarget.value.trim().toLowerCase(); $$('#gameHistoryList [data-history-game]').forEach(item => { item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query); }); });
  } catch (error) { if (currentProfile()) myGamesStatus.textContent = error?.message || 'Your games are not available yet.'; }
}
let deckEditorOpen = false;
let libraryCheck;
let decksDialogOpening = 0;
let deckLibraryRequest = 0;
function matchingDeckReader(lease, { includeVersions = true, pairHints = false } = {}) {
  return async watch => {
    requirePersonalLease(lease);
    const lists = new Map();
    if (includeVersions) {
      const social = createCommunitySocialRequest(privateChallengeOptions).open();
      watch.signal.addEventListener('abort', social.close, { once: true });
      const { versions } = await social.deckVersions(watch, { pairHints });
      requirePersonalLease(lease);
      for (const row of versions) lists.set(row.deckId, row);
    }
    const token = await personalAccountToken(lease);
    requirePersonalLease(lease);
    const response = await personalFetch(lease, '/api/account/decks', {
      signal: watch?.signal,
      headers: { authorization: 'Bearer ' + token, 'x-account-target': lease.targetAccountId },
    });
    if (!response.ok) throw new Error('Could not load My Decks.');
    const { decks } = await response.json();
    requirePersonalLease(lease);
    return { accountId: lease.targetAccountId, isCurrent: () => !watch?.signal.aborted && isPersonalLeaseCurrent(lease),
      decks: decks.map(({ deckId, name, commanderName, archived, updatedAt }) => ({
        deckId, name, commanderName, archived, updatedAt,
        hasList: lists.get(deckId)?.hasList === true,
        ...(pairHints && lists.get(deckId)?.pairHints ? { pairHints: lists.get(deckId).pairHints } : {}),
        listRevision: lists.get(deckId)?.revision ?? 0, minimum: lists.get(deckId)?.minimum ?? 0,
      })) };
  };
}
function renderDeckLibrary() {
  renderSavedDeckLibrary({ content: myDecksContent, status: myDecksStatus }, {
    decks: savedDecks, query: deckSearch.value, editorOpen: deckEditorOpen, escapeHtml,
  });
}
function showDeckLibrary({ focus = true } = {}) {
  deckEditorOpen = false; deckEditor.hidden = true; deckLibraryView.hidden = false;
  myDecksTitle.textContent = 'My decks';
  renderDeckLibrary();
  if (focus && myDecksDialog.open) closeMyDecksButton.focus();
}
function openDeckEditor() {
  libraryCheck?.clear();
  deckEditorOpen = true; deckEditor.hidden = false; deckLibraryView.hidden = true;
  myDecksTitle.textContent = editingDeckId ? 'Edit deck' : 'Add deck';
  if (myDecksDialog.open) deckCommanderName.focus();
}
function resetDeckEditorDraft() {
  deckSaveAttempt++; invalidateDeckCommanderMatches();
  editingDeckId = null; deckCommanderColors = [];
  deckCommanderName.value = ''; deckCommanderNameTwo.value = ''; deckName.value = ''; deckNotes.value = '';
  deckFavorite.checked = false; deckCommanderNameTwoField.hidden = true;
  $$('input[name="deckCommanderCount"]').forEach(input => { input.checked = input.value === '1'; });
  setDeckColors([]);
  deckCommanderStatus.textContent = 'We’ll also check the commander colors when you save.';
  createDeckButton.textContent = 'Save deck'; createDeckButton.disabled = false; findDeckColorsButton.disabled = false;
}
function beginNewDeck() {
  resetDeckEditorDraft();
  myDecksStatus.textContent = 'Add your commander and any private notes, then save your deck.';
  openDeckEditor();
}
function cancelDeckEditor() { resetDeckEditorDraft(); showDeckLibrary(); void showMyDecks(); }
function closeMyDecks() {
  if (deckEditorOpen) cancelDeckEditor();
  else myDecksDialog.close();
}
function openMyDecks() {
  libraryCheck?.clear();
  decksDialogOpening++;
  if (deckEditorOpen) resetDeckEditorDraft();
  showDeckLibrary({ focus: false });
  void showMyDecks();
  myDecksDialog.showModal();
}
async function showMyDecks(signIn = false, currentRequest = () => true) {
  let profileEpoch = awardProfileEpoch, request = ++deckLibraryRequest;
  const currentProfile = () => profileEpoch === awardProfileEpoch && request === deckLibraryRequest && currentRequest();
  if (!currentProfile()) return;
  myDecksContent.hidden = true; addDeckButton.disabled = true; deckSearch.disabled = true; myDecksSignInButton.hidden = true;
  if (!deckEditorOpen) myDecksStatus.textContent = signIn ? 'Signing in…' : 'Loading your decks…';
  try {
    let signedSession;
    if (signIn) signedSession = await acquireAccountSignIn(googleAccountSession);
    if (!currentRequest()) return;
    if (signIn) {
      resetAwardProfile();
      clearPrivateDeckState({ signedIn: true });
      profileEpoch = awardProfileEpoch;
      request = ++deckLibraryRequest;
    }
    const accountLease = await personalAccountLease({ session: signedSession }); const token = accountLease?.session.token;
    if (!currentProfile()) return;
    if (!token) { resetAwardProfile(); clearPrivateDeckState(); return; }
    const response = await personalFetch(accountLease, '/api/account/decks?archived=all', { headers: { authorization: 'Bearer ' + token } });
    if (!currentProfile()) return;
    if (!response.ok) throw new Error('Your decks are not available yet.');
    const decks = (await response.json()).decks;
    if (!currentProfile()) return;
    savedDecks = decks; renderHomeAccount(true); renderDeckLibrary();
    myDecksSignInButton.hidden = true; addDeckButton.disabled = false;
    if (!deckEditorOpen) createDeckButton.disabled = false;
  } catch (error) {
    if (!currentProfile()) return;
    if (!deckEditorOpen || signIn) myDecksStatus.textContent = error?.message || 'Your decks are not available yet.';
    if (!deckEditorOpen) { myDecksSignInButton.hidden = false; createDeckButton.disabled = true; }
  } finally { if (profileEpoch === awardProfileEpoch && request === deckLibraryRequest) deckSearch.disabled = false; }
}
const deckColorKey = names => JSON.stringify(names.map(name => name.trim()));
function setDeckColors(colors, commanderNames = null) {
  const confirmed = normaliseIdentity(colors);
  $$('input[name="deckColors"]').forEach(input => { input.checked = confirmed.includes(input.value); });
  deckColorEvidence = commanderNames ? deckColorKey(commanderNames) : null;
}
let deckColorEvidence = null;
function recordManualDeckColors() { deckColorEvidence = 'manual'; }
function clearDeckCommanderMatches() {
  deckCommanderMatches.forEach(panel => { panel.replaceChildren(); panel.hidden = true; });
}
function invalidateDeckCommanderMatches() {
  deckColorLookupAttempt++;
  clearDeckCommanderMatches();
  findDeckColorsButton.disabled = false;
}
function offerDeckCommanderMatches(results, isCurrent) {
  if (!isCurrent() || !deckEditorOpen) return false;
  clearDeckCommanderMatches();
  const profileEpoch = awardProfileEpoch, attempt = deckColorLookupAttempt;
  let offered = false;
  results.forEach((result, slot) => {
    if (result.status !== 'rejected' || !result.reason?.matches?.length) return;
    const panel = deckCommanderMatches[slot], input = [deckCommanderName, deckCommanderNameTwo][slot];
    const heading = document.createElement('small');
    heading.textContent = 'Choose the card you meant:';
    panel.append(heading);
    result.reason.matches.slice(0, 5).forEach(card => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'secondary-action';
      button.textContent = card.name;
      button.insertAdjacentHTML?.('beforeend', ' ' + manaIdentity(card.colors));
      button.addEventListener('click', () => {
        if (profileEpoch !== awardProfileEpoch || attempt !== deckColorLookupAttempt || !isCurrent()
          || !myDecksDialog.open || !deckEditorOpen || !panel.contains(button)) return;
        input.focus(); input.value = card.name;
        invalidateDeckCommanderMatches(); deckCommanderColors = [];
        void confirmDeckCommanderColors();
      });
      panel.append(button);
    });
    panel.hidden = false; offered = true;
  });
  if (offered) {
    deckCommanderStatus.textContent = 'Choose the card you meant, then save your deck. Your current deck colors were kept.';
    if (myDecksDialog.open) deckCommanderMatches.find(panel => !panel.hidden).scrollIntoView({ block: 'nearest' });
  }
  return offered;
}
let deckColorLookupAttempt = 0;
async function confirmDeckCommanderColors() {
  invalidateDeckCommanderMatches();
  const profileEpoch = awardProfileEpoch, attempt = deckColorLookupAttempt;
  const count = Number($('input[name="deckCommanderCount"]:checked')?.value || 1);
  const inputs = [deckCommanderName, deckCommanderNameTwo].slice(0, count);
  const names = inputs.map(input => input.value.trim());
  const currentLookup = () => profileEpoch === awardProfileEpoch && attempt === deckColorLookupAttempt;
  const unchangedDraft = () => currentLookup() && count === Number($('input[name="deckCommanderCount"]:checked')?.value || 1)
    && inputs.every((input, index) => input.value.trim() === names[index]);
  if (names.some(name => !name)) { deckCommanderStatus.textContent = count === 2 ? 'Enter both commanders to find the combined color identity.' : 'Enter a commander name to find its color identity.'; return false; }
  findDeckColorsButton.disabled = true;
  deckCommanderStatus.textContent = 'Finding commander colors…';
  try {
    const results = await Promise.allSettled(names.map(lookupCommanderIdentity));
    if (!unchangedDraft()) return false;
    if (offerDeckCommanderMatches(results, unchangedDraft)) return false;
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    const cards = results.map(result => result.value);
    cards.forEach((card, index) => { inputs[index].value = card.name; });
    deckCommanderColors = cards.map(card => normaliseIdentity(card.colors));
    const colors = normaliseIdentity(deckCommanderColors.flat());
    setDeckColors(colors, cards.map(card => card.name));
    deckCommanderStatus.textContent = '✓ Confirmed ';
    deckCommanderStatus.insertAdjacentHTML?.('beforeend', manaIdentity(colors));
    return true;
  } catch (error) {
    if (!unchangedDraft()) return false;
    deckCommanderStatus.textContent = `${error?.message || 'Commander colors could not be confirmed.'} Your current deck colors were kept.`;
    return false;
  } finally { if (currentLookup()) findDeckColorsButton.disabled = false; }
}
function savedDeckCommanderColors(deck, count) { if (Array.isArray(deck?.commanderColors) && deck.commanderColors.length === count) return deck.commanderColors.map(normaliseIdentity); return count === 1 ? [normaliseIdentity(deck?.colors || [])] : []; }
function beginDeckEdit(deckId) { const deck = savedDecks.find(item => item.deckId === deckId); if (!deck) return; resetDeckEditorDraft(); editingDeckId = deckId; const names = deck.commanderNames || [deck.commanderName]; deckCommanderColors = savedDeckCommanderColors(deck, names.length); $(`input[name="deckCommanderCount"][value="${names.length}"]`).checked = true; deckCommanderName.value = names[0] || ''; deckCommanderNameTwo.value = names[1] || ''; deckCommanderNameTwoField.hidden = names.length !== 2; deckName.value = deck.name || ''; deckNotes.value = deck.notes || ''; deckFavorite.checked = deck.favorite === true; setDeckColors(deck.colors || [], Array.isArray(deck.colors) ? names : null); deckCommanderStatus.textContent = 'Check the commander colors after editing a commander name.'; createDeckButton.textContent = 'Update deck'; myDecksStatus.textContent = `Editing ${deck.commanderName}. Make your correction, then choose Update deck.`; openDeckEditor(); }
let deckSaveAttempt = 0;
function clearPrivateDeckState({ signedIn = false } = {}) {
  libraryCheck?.clear();
  const filters = deckLibraryView.querySelector?.('#libraryColors');
  if (filters) mountColorFilters(filters, renderDeckLibrary);
  if (dom.deckBoxes?.open) {
    dom.deckBoxes.close();
    dom.deckBoxes.replaceChildren();
  }
  deckSaveAttempt++; invalidateDeckCommanderMatches(); deckLibraryRequest++;
  deckEditorOpen = false; deckEditor.hidden = true; deckLibraryView.hidden = false;
  deckSearch.value = ''; deckSearch.disabled = true; addDeckButton.disabled = true; myDecksTitle.textContent = 'My decks';
  editingDeckId = null; deckCommanderColors = []; selectedDeckId = '';
  savedDecks = []; setupDecks = []; commanderDecks = [];
  deckCommanderName.value = ''; deckCommanderNameTwo.value = ''; deckName.value = ''; deckNotes.value = '';
  deckFavorite.checked = false; deckCommanderNameTwoField.hidden = true;
  $$('input[name="deckCommanderCount"]').forEach(input => { input.checked = input.value === '1'; });
  setDeckColors([]);
  deckCommanderStatus.textContent = 'We’ll also check the commander colors when you save.';
  createDeckButton.textContent = 'Save deck'; createDeckButton.disabled = !signedIn;
  findDeckColorsButton.disabled = false; myDecksSignInButton.hidden = signedIn;
  myDecksStatus.textContent = signedIn ? '' : 'Sign in to keep private deck notes.';
  myDecksContent.innerHTML = ''; myDecksContent.hidden = true;
  [dom.createDeck, dom.joinDeck, dom.saveGameDeck].forEach(select => {
    select.innerHTML = '<option value="">No deck selected</option>'; select.value = '';
  });
  dom.commanderDeck.innerHTML = '<option value="">Enter commanders manually</option>'; dom.commanderDeck.value = '';
  dom.createDeckField.hidden = true; dom.joinDeckField.hidden = true; dom.commanderDeckField.hidden = true;
  try { sessionStorage.removeItem('fivefold-arc:confirmed-commander-deck'); } catch { /* Browser storage is optional. */ }
}
function captureDeckSaveDraft() {
  const count = Number($('input[name="deckCommanderCount"]:checked')?.value || 1);
  const names = [deckCommanderName.value, deckCommanderNameTwo.value];
  const colorsRecorded = deckColorEvidence === 'manual' || deckColorEvidence === deckColorKey(names.slice(0, count));
  return { deckId: editingDeckId, count, names,
    commanderColors: deckCommanderColors.map(colors => [...colors]),
    colors: $$('input[name="deckColors"]:checked').map(input => input.value), colorsRecorded,
    name: deckName.value, notes: deckNotes.value, favorite: deckFavorite.checked };
}
async function createDeck() {
  clearDeckCommanderMatches();
  const lookupAttempt = deckColorLookupAttempt;
  const profileEpoch = awardProfileEpoch, draft = captureDeckSaveDraft();
  const commanderNames = draft.names.map(name => name.trim()).filter(Boolean);
  if (!commanderNames.length || commanderNames.length !== draft.count) return;
  const original = savedDecks.find(deck => deck.deckId === draft.deckId);
  const originalNames = original?.commanderNames ?? [original?.commanderName];
  // A private edit on an old deck must not fill an absent color choice merely
  // because Save also performs a background commander lookup.
  const keepColorsUnknown = original && !Array.isArray(original.colors) && !draft.colorsRecorded && !draft.colors.length
    && originalNames.length === commanderNames.length && originalNames.every((name, index) => name === commanderNames[index]);
  const attempt = ++deckSaveAttempt, signature = JSON.stringify(draft);
  const currentSave = () => profileEpoch === awardProfileEpoch && attempt === deckSaveAttempt;
  let confirmedSignature = signature;
  const unchangedDraft = () => {
    if (!currentSave()) return false;
    const current = JSON.stringify(captureDeckSaveDraft());
    return current === signature || current === confirmedSignature;
  };
  createDeckButton.disabled = true;
  try {
    const accountLease = await personalAccountLease(); const token = accountLease?.session.token;
    if (!currentSave() || !token) return;
    let names = commanderNames, colors = draft.colors, colorsRecorded = draft.colorsRecorded || colors.length > 0;
    let commanderColors = draft.commanderColors.length === names.length ? draft.commanderColors
      : names.length === 1 ? [colors] : names.map(() => []);
    // Resolve only the submitted names. A save must never read or normalize a later editor draft.
    const results = await Promise.allSettled(commanderNames.map(lookupCommanderIdentity));
    if (!currentSave()) return;
    if (results.some(result => result.status === 'rejected' && result.reason?.matches?.length)) {
      // An offered choice only verifies commanders; later notes edits need their own explicit Save.
      if (unchangedDraft()) offerDeckCommanderMatches(results, () => currentSave() && lookupAttempt === deckColorLookupAttempt
        && editingDeckId === draft.deckId && draft.count === Number($('input[name="deckCommanderCount"]:checked')?.value || 1)
        && [deckCommanderName, deckCommanderNameTwo].every((input, slot) => input.value === draft.names[slot]));
      return;
    }
    // Keep submitted manual colors only for genuine lookup failures, never rendering errors.
    if (results.every(result => result.status === 'fulfilled')) {
      const cards = results.map(result => result.value);
      names = cards.map(card => card.name);
      commanderColors = cards.map(card => normaliseIdentity(card.colors));
      colors = normaliseIdentity(commanderColors.flat());
      colorsRecorded = true;
      // A separate blur lookup may have normalized this same submitted draft.
      confirmedSignature = JSON.stringify({ ...draft, names: [...names, ''].slice(0, 2), commanderColors, colors, colorsRecorded });
    }
    if (!currentSave()) return;
    const body = { commanderNames: names, commanderColors, name: draft.name,
      ...(!keepColorsUnknown && colorsRecorded ? { colors } : {}), notes: draft.notes, favorite: draft.favorite };
    const response = await personalFetch(accountLease, draft.deckId ? `/api/account/decks/${encodeURIComponent(draft.deckId)}` : '/api/account/decks', {
      method: draft.deckId ? 'PATCH' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!currentSave()) return;
    if (!response.ok) throw new Error('This deck could not be saved yet.');
    if (unchangedDraft()) {
      invalidateDeckCommanderMatches();
      editingDeckId = null; deckCommanderColors = []; createDeckButton.textContent = 'Save deck';
      deckCommanderName.value = ''; deckCommanderNameTwo.value = ''; deckName.value = ''; deckNotes.value = ''; deckFavorite.checked = false;
      setDeckColors([]); deckCommanderStatus.textContent = 'We’ll also check the commander colors when you save.';
      const clearedSignature = JSON.stringify(captureDeckSaveDraft());
      showDeckLibrary();
      await showMyDecks(false, () => currentSave() && JSON.stringify(captureDeckSaveDraft()) === clearedSignature);
    }
    if (currentSave()) void loadSetupDecks();
  } catch (error) {
    if (unchangedDraft()) myDecksStatus.textContent = error?.message || 'This deck could not be saved yet.';
  } finally { if (currentSave()) createDeckButton.disabled = false; }
}
async function saveAccountPreferences() {
  const profileEpoch = awardProfileEpoch;
  const preferences = { preferredName: accountPreferredName.value, defaultPlayerCount: Number(accountDefaultPlayerCount.value), defaultRoundLimitMinutes: accountDefaultRoundLimit.value || null, interfaceStyle, personalSkinId: accountPersonalSkin.value || null, usePersonalSkin: accountUsePersonalSkin.checked };
  try {
    const accountLease = await personalAccountLease(); const token = accountLease?.session.token;
    if (!token || profileEpoch !== awardProfileEpoch) return;
    const response = await personalFetch(accountLease, '/api/account/preferences', { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(preferences) });
    if (profileEpoch !== awardProfileEpoch) return;
    if (!response.ok) throw new Error('Your preferences could not be saved yet.');
    const saved = (await response.json()).preferences;
    if (profileEpoch !== awardProfileEpoch) return;
    accountPreferences = saved;
    void applySelectedAppearance();
    const preferredName = saved.preferredName || '';
    dom.createName.value ||= preferredName; dom.joinName.value ||= preferredName;
    myGamesStatus.textContent = preferredName ? `Saved. ${preferredName} will prefill your name when you create or join a pod.` : 'Preferences saved. Set a preferred name whenever you want new pods to prefill it.';
  } catch (error) { if (profileEpoch === awardProfileEpoch && error?.code !== 'ACCOUNT_RECOVERY_STALE') myGamesStatus.textContent = error?.message || 'Your preferences could not be saved yet.'; }
}
async function removeAccountItem(kind, id) {
  const accountLease = await personalAccountLease(); const token = accountLease?.session.token; if (!token) return;
  const response = await personalFetch(accountLease, `/api/account/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } }); if (!response.ok) throw new Error('That item could not be removed.');
  if (kind === 'games') await showMyGames(); else await showMyDecks();
}
async function updateSavedDeck(deckId, changes) { const accountLease = await personalAccountLease(); const token = accountLease?.session.token; if (!token) return; const response = await personalFetch(accountLease, `/api/account/decks/${encodeURIComponent(deckId)}`, { method: 'PATCH', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(changes) }); if (!response.ok) throw new Error('That deck could not be updated.'); await showMyDecks(); void loadSetupDecks(); }
async function exportDeckSummary(deckId) {
  const profileEpoch = awardProfileEpoch;
  const currentExport = () => profileEpoch === awardProfileEpoch;
  try {
    const accountLease = await personalAccountLease(); const token = accountLease?.session.token;
    if (!currentExport() || !token) return;
    const [decksResponse, historyResponse] = await Promise.all([
      personalFetch(accountLease, '/api/account/decks?archived=all', { headers: { authorization: `Bearer ${token}` } }),
      personalFetch(accountLease, '/api/account/history', { headers: { authorization: `Bearer ${token}` } }),
    ]);
    if (!currentExport()) return;
    if (!decksResponse.ok || !historyResponse.ok) throw new Error('That deck summary is not available yet.');
    const decksData = await decksResponse.json();
    if (!currentExport()) return;
    const deck = decksData.decks.find(item => item.deckId === deckId);
    const historyData = await historyResponse.json();
    if (!currentExport()) return;
    const history = historyData.history;
    if (!deck) return;
    const games = history.games.filter(game => game.deckId === deckId);
    const wins = games.filter(game => game.won).length;
    const summary = { exportedAt: Date.now(), deck: { commanderNames: deck.commanderNames, name: deck.name, colors: deck.colors, notes: deck.notes }, results: { gamesPlayed: games.length, wins, ties: games.filter(game => game.tied).length, winRate: games.length ? wins / games.length : null, placements: games.map(game => game.place).filter(Boolean) } };
    const url = URL.createObjectURL(new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `${(deck.name || deck.commanderName).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'fivefold-arc-deck'}-summary.json`; link.click(); URL.revokeObjectURL(url);
  } catch (error) {
    if (!currentExport()) return;
    throw error;
  }
}
async function exportAccountData() {
  retireAccountExport();
  const session = { profileEpoch: awardProfileEpoch, opening: profileLoadAttempt, lease: null,
    controller: new AbortController(), ready: false, sections: {} };
  accountExportSession = session;
  const currentExport = () => isAccountExportCurrent(session);
  exportAccountButton.disabled = true;
  try {
    requireAccountExportControls();
    const accountLease = await personalAccountLease(); const token = accountLease?.session.token;
    session.lease = accountLease;
    if (!currentExport() || !token) return;
    const load = async position => {
      if (!currentExport()) throw new Error('Your data export is no longer current.');
      const response = await personalFetch(accountLease, '/api/account/export', { headers: {
        authorization: `Bearer ${token}`, 'x-account-target': accountLease.targetAccountId, accept: ACCOUNT_EXPORT_ACCEPT,
        'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION, 'x-community-report-pages': position,
      }, signal: session.controller.signal });
      if (!currentExport() || !response.ok || response.headers.get('content-type')?.trim().toLowerCase() !== ACCOUNT_EXPORT_ACCEPT) throw new Error('Your data export is not available yet.');
      return response.json();
    };
    const manifest = await completeAccountExport(await load('1'), accountLease.targetAccountId, load);
    if (!currentExport()) return;
    requireAccountExportControls();
    downloadAccountJson(manifest.export, 'fivefold-arc-my-data.json');
    if (!currentExport()) return;
    session.ready = true;
    for (const kind of ['podContent', 'communityInbox']) offerAccountExportSection(session, kind);
    $('#accountExportSections').hidden = myGamesContent.querySelector('[data-profile-tab][aria-current="page"]')?.dataset.profileTab !== 'settings';
    myGamesStatus.textContent = 'Data download requested. Export Pod content and Updates in Settings.';
  } catch (error) {
    if (!currentExport()) return;
    throw error;
  } finally { if (currentExport()) exportAccountButton.disabled = false; }
}
function requireAccountExportControls() {
  if (!['accountExportSections', 'exportPodContentButton', 'exportPodContentStatus', 'exportCommunityInboxButton', 'exportCommunityInboxStatus']
    .every(id => $('#'+id))) throw new Error('Refresh this page to export all your data.');
}
function isAccountExportCurrent(session) {
  return accountExportSession === session && myGamesDialog.open && !session.controller.signal.aborted
    && session.profileEpoch === awardProfileEpoch && session.opening === profileLoadAttempt
    && (!session.lease || isPersonalLeaseCurrent(session.lease));
}

function downloadAccountJson(data, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  try {
    const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
  } finally { URL.revokeObjectURL(url); }
}

function offerAccountExportSection(session, kind) {
  const inbox = kind === 'communityInbox', name = inbox ? 'Updates' : 'Pod content';
  const id = inbox ? 'CommunityInbox' : 'PodContent', button = $('#export' + id + 'Button'), status = $('#export' + id + 'Status');
  const section = session.sections[kind] = { cursor: null, part: 1, busy: false, finalRequested: false, stage: inbox ? 'state' : 'items' };
  const current = () => isAccountExportCurrent(session);
  const assertCurrent = () => { if (!current()) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE'); };
  async function downloadPage() {
    if (!current() || section.busy || section.finalRequested) return;
    section.busy = true; button.disabled = true;
    const statePage = inbox && section.stage === 'state', pageName = statePage ? 'Updates settings/activity' : name;
    try {
      const lease = session.lease;
      const token = await personalAccountToken(lease);
      if (!current() || !token) return;
      const response = await personalFetch(lease, '/api/account/export/' + (inbox ? 'community-inbox' : 'pod-content'), { method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
          'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
          ...(statePage ? { [COMMUNITY_POD_REPLIES_HEADER]: '1' } : {}),
          ...(!inbox ? { 'x-pod-story-representation': '3', 'x-pod-report-representation': '1' } : {}) },
        body: JSON.stringify({ targetAccountId: lease.targetAccountId, ...(inbox ? { limit: 20 } : {}), ...(statePage ? { section: 'state' } : {}), cursor: section.cursor }),
        signal: session.controller.signal,
      });
      if (!current()) return;
      if (!response.ok) throw new Error();
      const receipt = await response.json();
      if (!current()) return;
      let file, nextCursor;
      if (inbox) {
        const saved = await (statePage ? validateCommunityInboxStatePage : validateCommunityInboxExportPage)(receipt,
          { targetAccountId: lease.targetAccountId, limit: 20, cursor: section.cursor }, { assertCurrent, includeInvitations: true, includeAnnouncements: true, includeFriendlyChallenges: true, includeMentions: true,
            ...(statePage ? { includePodReplies: true } : {}) });
        if (!current()) return;
        nextCursor = saved.data.nextCursor;
        file = { schemaVersion: 1, exportedAt: Date.now(), part: section.part,
          ...(statePage ? { preferences: saved.data.preferences, deliveryOperations: saved.data.deliveryOperations } : { items: saved.data.items }), hasMore: nextCursor !== null };
      } else {
        const { entries, nextCursor: next } = receipt?.data ?? {};
        if (receipt?.targetAccountId !== lease.targetAccountId || !Array.isArray(entries) || entries.length > 20
          || next !== null && (typeof next !== 'string' || !next || next === section.cursor)) throw new Error();
        const content = capturePodStoryExportEntries(entries).map(entry => entry.kind === 'pod-report' ? captureOwnedPodReport(entry) : entry);
        nextCursor = next; file = { schemaVersion: 2, entries: content, hasMore: nextCursor !== null };
      }
      if (!current()) return;
      downloadAccountJson(file, statePage ? `fivefold-arc-inbox-settings-activity-part-${section.part}.json`
        : inbox ? `fivefold-arc-inbox-part-${section.part}.json` : `fivefold-arc-pod-content-${section.part}.json`);
      if (!current()) return;
      section.cursor = nextCursor; section.part++; section.finalRequested = nextCursor === null && !statePage;
      if (statePage && nextCursor === null) { section.stage = 'items'; section.part = 1; }
      button.textContent = section.finalRequested ? `${name} section requested` : statePage && nextCursor !== null ? 'Export next Updates settings/activity page'
        : statePage ? 'Export Updates page' : `Export next ${name} page`;
      status.textContent = section.finalRequested ? `Final ${name} section download requested.` : statePage && nextCursor === null
        ? 'Settings/activity download requested. Updates pages are still required.' : `Download requested. More ${pageName} is available.`;
      myGamesStatus.textContent = Object.values(session.sections).every(item => item.finalRequested)
        ? 'All required section downloads requested.' : 'Download requested. Export the remaining sections below.';
    } catch {
      if (current()) { status.textContent = `Could not export this ${pageName} page. Try again.`; myGamesStatus.textContent = status.textContent; }
    } finally { if (current()) { section.busy = false; button.disabled = section.finalRequested; } }
  }
  button.textContent = inbox ? 'Export Updates settings/activity' : `Export ${name}`; button.disabled = false; button.hidden = false; button.onclick = downloadPage;
  status.textContent = inbox ? 'Settings/activity and Updates pages have not been requested yet.' : `${name} has not been requested yet.`;
}

async function deleteAccountData() {
  if (accountDeleteTask) return accountDeleteTask;
  retireAccountView(); resetAwardProfile();
  const view = { generation: accountViewGeneration, hostEpoch: accountHostEpoch, profileEpoch: awardProfileEpoch,
    uid: personalSession?.uid ?? null, sessionKey: personalSession?.sessionKey ?? null,
    targetAccountId: discoveredTarget, profileTarget: discoveredTarget, deletionId: null };
  accountDeleteView = view;
  return runAccountDeletionTask(view, async () => {
    const session = await currentAccountSession();
    if (view.generation !== accountViewGeneration || view.hostEpoch !== accountHostEpoch || !session || !isAccountSessionCurrent(session)) return;
    personalSession = session; view.uid = session.uid; view.sessionKey = session.sessionKey;
    if (accountDiscovery?.pending) await accountDiscovery.promise;
    if (!isAccountDeleteViewCurrent(view)) return;
    const priorDiscovery = accountDiscovery;
    let handle;
    try { handle = await accountRecovery.prepareDeletion(); }
    finally {
      // Prepare reconciles inside the controller. Even a refused confirmation can
      // have observed a different target or lost the authority behind the fields.
      if (isAccountSessionCurrent(session) && view.hostEpoch === accountHostEpoch && accountDiscovery === priorDiscovery
        && (!accountDeleteView || accountDeleteView === view)) {
        const state = accountRecovery.state();
        if (state.phase !== 'discovering') {
          accountDiscovery = { session, pending: false, promise: Promise.resolve(state) };
          applyAccountObservation(state);
        }
      }
    }
    if (!isAccountDeleteViewCurrent(view)) return;
    if (view.targetAccountId && view.targetAccountId !== handle.targetAccountId) { retireAccountView(view); return; }
    view.targetAccountId = handle.targetAccountId; view.profileTarget = handle.targetAccountId;
    if (discoveredTarget !== handle.targetAccountId) { retireAccountView(view); return; }
    if (!window.confirm('Permanently delete your saved games, decks, and account data? Shared Pod/tournament results keep their numbers as Deleted member, with your name and account link removed. This cannot be undone.')) { retireAccountView(view); return; }
    if (!isAccountDeleteViewCurrent(view)) return;
    const result = await accountRecovery.confirmDeletion(handle);
    applyAccountDeletionResult(view, result);
  });
}
async function resumeAccountDeletion(intent) {
  if (accountDeleteTask) return accountDeleteTask;
  const generation = accountViewGeneration, epoch = accountHostEpoch, profileEpoch = awardProfileEpoch;
  await discoverPersonalAccount({ restore: true });
  if (generation !== accountViewGeneration || epoch !== accountHostEpoch || profileEpoch !== awardProfileEpoch) return;
  if (accountDeleteTask) return accountDeleteTask;
  const state = accountRecovery.state();
  if (!personalSession || !isAccountSessionCurrent(personalSession) || state.uid !== personalSession.uid || state.phase !== 'ready') return;
  if (!state.operations.some(row => row.intent.deletionId === intent.deletionId && row.intent.targetAccountId === intent.targetAccountId)) { renderAccountRecovery(); return; }
  retireAccountView(accountDeleteView, { keepProfile: state.targetAccountId !== intent.targetAccountId });
  if (state.targetAccountId === intent.targetAccountId) resetAwardProfile();
  const view = { generation: accountViewGeneration, hostEpoch: accountHostEpoch, profileEpoch: awardProfileEpoch,
    uid: personalSession.uid, sessionKey: personalSession.sessionKey, targetAccountId: intent.targetAccountId,
    profileTarget: state.targetAccountId, deletionId: intent.deletionId };
  accountDeleteView = view;
  return runAccountDeletionTask(view, async () => {
    if (isAccountDeleteViewCurrent(view)) applyAccountDeletionResult(view, await accountRecovery.resumeDeletion(intent));
  });
}
function applyAccountDeletionResult(view, result) {
  if (!isAccountDeleteViewCurrent(view)) return;
  if (result.status === 'unknown' && !result.intent && !view.deletionId && view.profileTarget === view.targetAccountId) {
    myGamesStatus.textContent = 'Deletion could not start. Check your account and try again.';
    return;
  }
  if ((view.deletionId && result.intent?.deletionId !== view.deletionId)
    || result.intent?.targetAccountId !== view.targetAccountId) return;
  if (result.status === 'complete') {
    competitionHub.clearFeedPreferences?.(view.targetAccountId);
    clearDeckSelection(view.targetAccountId);
    clearDeckGameNotes(view.targetAccountId);
    clearDeckReviewReceipts(view.targetAccountId);
    clearCommunityAvailability(view.targetAccountId);
    forgetRequestActivity(window, view.targetAccountId);
    forgetVenueFavorites(window, view.targetAccountId);
  }
  if (!result.appliesToView) {
    if (view.profileTarget !== view.targetAccountId && (result.status === 'complete' || result.status === 'unknown')) {
      retireAccountView(view, { keepProfile: true }); renderAccountRecovery();
    }
    return;
  }
  if (result.status === 'complete' && view.profileTarget === view.targetAccountId) {
    resetAwardProfile(); clearPrivateDeckState(); clearAccountAppearance(); retirePrivateSettings();
    exportAccountButton.hidden = true; deleteAccountButton.hidden = true; myGamesContent.hidden = true;
    myGamesStatus.textContent = 'Your saved account data has been deleted.';
    retireAccountView(view); discoveredTarget = null; accountDiscovery = null;
    competitionHub.authChanged(false);
  } else {
    if (view.profileTarget === view.targetAccountId) myGamesStatus.textContent = 'Deletion has not been confirmed. Use Account recovery to resume it.';
    retireAccountView(view); accountDiscovery = null;
  }
  renderAccountRecovery();
}
function clearAccountAppearance() {
  accountPreferences = null;
  accountSkinChoices = [];
  renderProfileSkinChoices();
  renderDeviceAppearanceChoice();
  void applySelectedAppearance();
}
async function signOut() {
  if (signOutInFlight) return;
  const retiringSession = personalSession, retiringTarget = discoveredTarget, attempt = {};
  const profileOpening = myGamesDialog.open ? profileLoadAttempt : null;
  const decksOpening = myDecksDialog.open ? decksDialogOpening : null;
  const ownsProfile = () => profileOpening !== null && myGamesDialog.open && profileOpening === profileLoadAttempt;
  const ownsDecks = () => decksOpening !== null && myDecksDialog.open && decksOpening === decksDialogOpening;
  signOutAttempt = attempt; signOutInFlight = true;
  signOutButton.disabled = true; homeSignOutButton.disabled = true; homeSignOutButton.textContent = 'Signing out…';
  homeAccountMessage.hidden = true; homeAccountMessage.textContent = '';
  retirePersonalAccount({ clearPrivate: false });
  const profileEpoch = awardProfileEpoch, hostEpoch = accountHostEpoch, generation = accountViewGeneration;
  const currentIntent = () => signOutAttempt === attempt && hostEpoch === accountHostEpoch && retiringTarget === discoveredTarget
    && (!personalSession || (retiringSession?.uid === personalSession.uid && retiringSession.sessionKey === personalSession.sessionKey));
  const currentView = () => profileEpoch === awardProfileEpoch && generation === accountViewGeneration;
  try {
    await signOutAccount();
    if (retiringSession) isAccountSessionCurrent(retiringSession);
    if (currentIntent()) {
      retirePersonalAccount();
    } else {
      // Provider sign-out can retire the origin before its promise resolves.
      // Confirm the guest state even when sign-out started on Home.
      if (!retiringSession || attempt.retiredEpoch !== accountHostEpoch || personalSession) return;
      if (await currentAccountSession() !== null) return;
      isAccountSessionCurrent(retiringSession);
      if (attempt.retiredEpoch !== accountHostEpoch) return;
      accountRecovery.retire({ confirmedGuest: true });
      renderAccountRecovery();
    }
    if (ownsProfile()) myGamesDialog.close();
    if (ownsDecks()) myDecksDialog.close();
  } catch (error) {
    if (!currentIntent()) return;
    if (retiringSession && isAccountSessionCurrent(retiringSession)) {
      try { await discoverPersonalAccount({ session: retiringSession, fresh: true }); } catch { /* Unconfirmed personal authority stays blocked. */ }
      if (!currentIntent()) return;
      const access = currentPersonalAccess();
      if (access.status === 'authorized' && access.targetAccountId === retiringTarget) renderHomeAccount(true);
      else { clearPrivateDeckState(); clearAccountAppearance(); retirePrivateSettings(); myGamesContent.hidden = true; }
    }
    if (!currentIntent()) return;
    const message = error?.message || 'Sign-out did not finish. Please try again.';
    if (currentView()) myGamesStatus.textContent = message;
    homeAccountMessage.textContent = message; homeAccountMessage.hidden = false;
  } finally {
    if (signOutAttempt === attempt) {
      const ownsControls = currentIntent(); signOutAttempt = null; signOutInFlight = false;
      if (ownsControls) { signOutButton.disabled = false; homeSignOutButton.textContent = 'Sign out'; homeSignOutButton.disabled = !homeAccountSignedIn; }
    }
  }
}
async function refreshHomeEntries(signedIn) {
  homeEntryProbe?.abort(); homeEntryProbe = undefined;
  const intro = $('#publicIntroductionButton'), nearby = $('#nearbyButton');
  const now = $('#playingNowButton'), challenges = $('#privateChallengesButton');
  const opener = pendingIntroductionLink && document.activeElement === intro ? intro : null;
  intro.hidden = nearby.hidden = now.hidden = challenges.hidden = true;
  if (pendingIntroductionLink && (typeof pendingIntroductionLink !== 'string' || pendingIntroductionLink.startsWith('come_play_'))) openPendingIntroduction();
  if (!signedIn) return;
  const lease = currentPersonalAccess();
  if (lease.status !== 'authorized') return;
  const probe = new AbortController(); homeEntryProbe = probe;
  const current = () => homeEntryProbe === probe && isPersonalLeaseCurrent(lease);
  try {
    const token = await personalAccountToken(lease);
    if (!current() || typeof token !== 'string' || !token.trim()) return;
    const response = await personalFetch(lease, '/api/community/home/capabilities', {
      method: 'GET', signal: probe.signal, credentials: 'omit', mode: 'same-origin', redirect: 'error',
      headers: { authorization: 'Bearer ' + token },
    });
    if (!current() || response.status !== 200) return;
    const flags = await response.json();
    if (!current() || !flags || Object.keys(flags).length !== 4
      || !['challenges', 'nearby', 'introductions', 'playingNow'].every(key => typeof flags[key] === 'boolean')) return;
    challenges.hidden = !flags.challenges; nearby.hidden = !flags.nearby;
    intro.hidden = !flags.introductions; now.hidden = !flags.playingNow;
    if (flags.introductions && introductionRestoreReady && typeof pendingIntroductionLink === 'string' && !pendingIntroductionLink.startsWith('come_play_') && !myGamesDialog.open) {
      if (startupIntroductionPending && competitionHub.isOpen()) { pendingIntroductionLink = null; startupIntroductionPending = false; return; }
      const id = pendingIntroductionLink; pendingIntroductionLink = null; startupIntroductionPending = false; competitionHub.openPublicIntroduction(id, opener);
    }
  } catch { /* Closed views and unavailable features leave the controls hidden. */ }
  finally { if (homeEntryProbe === probe) homeEntryProbe = undefined; }
}
function renderHomeAccount(signedIn) {
  homeAccountSignedIn = signedIn;
  accountSignedInStatus.textContent = signedIn ? 'Signed in' : 'Signed out';
  homeSignOutButton.disabled = !signedIn || signOutInFlight;
  homeAccountMessage.hidden = true;
  homeAccountMessage.textContent = '';
  myGamesButton.disabled = !signedIn;
  myDecksButton.disabled = false;
  myDecksButton.textContent = signedIn ? 'My decks' : 'Commander gallery';
  signInButton.hidden = signedIn;
  $('#joinSignInDeckButton').hidden = signedIn;
  // Closing Profile retires the current account view and refreshes these controls.
  const showEntries = signedIn && !myGamesDialog.open;
  void refreshHomeEntries(showEntries);
  refreshComePlayBrowseEntry(showEntries);
}
function openPendingIntroduction() {
  // Closing Profile retires the account view before refreshing the introduction entry.
  if (!introductionRestoreReady || !pendingIntroductionLink || myGamesDialog.open) return;
  if (startupIntroductionPending && competitionHub.isOpen()) { pendingIntroductionLink = null; startupIntroductionPending = false; return; }
  if (typeof pendingIntroductionLink !== 'string' || pendingIntroductionLink.startsWith('come_play_')) {
    if (!['guest', 'authorized'].includes(currentPersonalAccess().status)) return;
    const reference = pendingIntroductionLink; pendingIntroductionLink = null; startupIntroductionPending = false;
    if (typeof reference === 'string') competitionHub.openComePlay(reference);
    else if (reference.kind === 'come-play-report') competitionHub.openComePlayReport(reference);
    else if (reference.kind === 'nearby-player-report' || reference.kind === 'nearby-pod-report') competitionHub.openNearbyReport(reference);
    else if (reference.reportId) competitionHub.openIntroductionReport(reference);
    else if (reference.inviteId) competitionHub.openExternalAttendance(reference);
    else competitionHub.openPlayingNow(reference);
    return;
  }
  if (currentPersonalAccess().status === 'guest') { const id = pendingIntroductionLink; pendingIntroductionLink = null; startupIntroductionPending = false; competitionHub.openPublicIntroduction(id); }
  else if (!homeEntryProbe && homeAccountSignedIn && currentPersonalAccess().status === 'authorized') {
    // Preferences may finish after Home. Use this view's button state for
    // routing only. The introduction itself checks access when it opens.
    const button = $('#publicIntroductionButton');
    if (button.hidden) {
      if (!startupIntroductionPending) void refreshHomeEntries(true);
      return;
    }
    const id = pendingIntroductionLink; pendingIntroductionLink = null; startupIntroductionPending = false;
    competitionHub.openPublicIntroduction(id, document.activeElement === button ? button : null);
  }
}
function refreshComePlayBrowseEntry(signedIn) {
  const button = $('#comePlayBrowseButton'), review = $('#publicReviewButton'); review.hidden = true;
  comePlayBrowseHomeProbe?.close(); comePlayBrowseHomeProbe = undefined; button.hidden = true;
  if (!signedIn || currentPersonalAccess().status !== 'authorized') return;
  try {
    const probe = createComePlayBrowseRequest(privateChallengeOptions).open(); comePlayBrowseHomeProbe = probe;
    void probe.opened.then(async capability => {
      if (comePlayBrowseHomeProbe !== probe || !probe.isCurrent()) return;
      button.hidden = !capability?.enabled;
      if (capability?.syntheticOnly !== false) return;
      const check = createPublicReviewRequest(privateChallengeOptions).open();
      try {
        const access = await check.opened;
        if (comePlayBrowseHomeProbe === probe && probe.isCurrent() && check.isCurrent() && access?.scopes?.length) review.hidden = false;
      } finally { check.close(); }
    }).catch(() => {}).finally(() => { probe.close(); if (comePlayBrowseHomeProbe === probe) comePlayBrowseHomeProbe = undefined; });
  } catch { /* A missing capability or retired account leaves the entry hidden. */ }
}
function openSignIn({ returnToJoin = false } = {}) { profileLoadAttempt++; pendingSignInReturn = returnToJoin ? { view: 'join', code: $('#podCode').value.trim().toUpperCase(), step: joinStep } : null; myGamesDialog.querySelector('#myGamesTitle').textContent = 'Sign in'; myGamesStatus.textContent = globalThis.navigator?.onLine === false ? 'You’re offline. Reconnect to sign in. Guest play is still available.' : 'Save your profile, games, and decks. Guest play is always available.'; myGamesContent.hidden = true; accountPreferredNameField.hidden = true; accountDefaultPlayerCountField.hidden = true; accountDefaultRoundLimitField.hidden = true; accountInterfaceStyleField.hidden = true; accountPersonalSkinField.hidden = true; accountUsePersonalSkinField.hidden = true; accountSkinRewards.hidden = true; emailSignInFields.hidden = true; accountPassword.value = ''; myGamesSignInButton.hidden = false; emailSignInButton.hidden = false; emailSignInButton.textContent = 'Use email'; emailSignInButton.classList.replace('primary-action', 'secondary-action'); myGamesSignInButton.classList.replace('secondary-action', 'primary-action'); forgotPasswordButton.hidden = true; createAccountButton.hidden = false; saveAccountPreferencesButton.hidden = true; exportAccountButton.hidden = true; deleteAccountButton.hidden = true; signOutButton.hidden = true; if (registration.pending) myGamesStatus.textContent = 'Creating your account…'; renderAccountRecovery(); myGamesDialog.showModal(); }
async function signInWithEmailPassword() {
  if (ownsProfileSignInUI()) return;
  if (!accountEmail.value || !accountPassword.value) { myGamesStatus.textContent = 'Enter both your email and password to sign in.'; return; }
  await runProfileSignIn(() => emailAccountSession(accountEmail.value, accountPassword.value), 'Email sign-in did not work.');
}
function openMyProfile() {
  prepareProfileLoading();
  const title = myGamesDialog.querySelector('#myGamesTitle');
  title.tabIndex = -1;
  myGamesDialog.showModal();
  title.focus();
  void showMyGames();
}
function tableViewForState() { if (state?.lifecycle?.status === 'intermission' || (state?.lifecycle?.status === 'complete' && tournamentTableFlow(state, tournamentTableContext)?.finished)) return dom.intermission; return state?.turn?.gameStarted ? dom.game : dom.lobby; }
function syncGameWakeLock() {
  const active = Boolean(!appearancePreviewMode && !dom.game.hidden && state?.turn?.gameStarted && !state.gameResult && (state.lifecycle?.status ?? 'playing') === 'playing');
  gameAlerts.update(active);
  if (active) competitionHub.clearRequestActivity();
  const supported = gameWakeLock.supported;
  const label = keepScreenAwake ? ': on' : ': off';
  dom.toggleScreenAwakeButton.hidden = !active;
  dom.toggleScreenAwakeButton.disabled = !supported;
  dom.toggleScreenAwakeButton.setAttribute('aria-pressed', String(supported && keepScreenAwake));
  dom.screenAwakeState.textContent = supported ? label : ': unavailable';
  void gameWakeLock.sync({ active, enabled: keepScreenAwake });
}
function showView(view) {
  if (view !== dom.joinSeatView) {
    joinSetupRevision++;
    if (joinSubmitAttempt) { joinSubmitAttempt = null; $('#joinForm button[type="submit"]').disabled = false; }
  }
  if (pendingTableCreation && (!pendingTableCreation.code || view !== tableViewForState())) {
    pendingTableCreation.foreground = false;
    if (pendingTableCreation.code && pendingTableCreation.code === transport.roomCode) backgroundTableEpoch = transport.sessionEpoch;
  }
  if ([dom.game, dom.lobby, dom.intermission].includes(view)) backgroundTableEpoch = null;
  if (view === dom.create || view === dom.join
      || (activeTableRecoveryEpoch === transport.sessionEpoch && ![dom.game, dom.lobby, dom.intermission].includes(view))) {
    clearActiveTable();
    cancelActiveTableRecovery();
  }
  const activeView = view === dom.game && state ? tableViewForState() : view;
  dom.views.forEach(item => { item.hidden = item !== activeView; });
  dialLayout.update();
  syncGameWakeLock();
  window.scrollTo({ top: 0, behavior: 'instant' });
}
function savedTables() { try { const tables = JSON.parse(localStorage.getItem(SAVED_TABLES_KEY)); return Array.isArray(tables) ? tables.filter(table => /^[A-Z0-9]{6}$/.test(table?.code)).slice(0, 8) : []; } catch { return []; } }
function validActiveTableTarget(target) {
  return typeof target?.code === 'string' && /^[A-Z0-9]{6}$/.test(target.code)
    && Number.isInteger(target.seatId) && target.seatId >= 0 && target.seatId < 8
    && Number.isFinite(target.updatedAt);
}
function readActiveTable() {
  try {
    const current = localStorage.getItem(ACTIVE_TABLE_KEY);
    if (current !== null) {
      const target = JSON.parse(current);
      return validActiveTableTarget(target) && transport.hasStoredReclaimToken(target.code, target.seatId) ? target : null;
    }
    // First upgrade only: use the newest real target across old metadata.
    // An existing new marker, including null after Leave, is authoritative.
    let legacy;
    try { legacy = JSON.parse(localStorage.getItem(LEGACY_ACTIVE_TABLE_KEY)); } catch { /* Ignore corrupt legacy metadata. */ }
    const candidates = [legacy, ...savedTables().filter(table => !table.recoveryOnly)
      .map(table => ({ code: table.code, seatId: table.seatId, updatedAt: table.lastUsedAt }))]
      .filter(validActiveTableTarget).sort((left, right) => right.updatedAt - left.updatedAt);
    const latest = candidates[0];
    const target = latest && transport.hasStoredReclaimToken(latest.code, latest.seatId)
      ? { code: latest.code, seatId: latest.seatId, updatedAt: latest.updatedAt } : null;
    // Missing credentials must not silently select an older different table.
    localStorage.setItem(ACTIVE_TABLE_KEY, JSON.stringify(target));
    return target;
  } catch { return null; }
}
function clearActiveTable(expected) {
  if (expected) {
    const active = readActiveTable();
    if (active && (active.code !== expected.code || active.seatId !== expected.seatId)) return;
  }
  try { localStorage.setItem(ACTIVE_TABLE_KEY, 'null'); } catch { /* Storage is optional. */ }
}
function cancelActiveTableRecovery() {
  if (activeTableRecoveryEpoch !== transport.sessionEpoch) return;
  activeTableRecoveryEpoch = null;
  transport.clearSession();
}
function saveTable() {
  if (!state || state.localSimulation || !/^[A-Z0-9]{6}$/.test(state.podCode)) return;
  const entry = { code: state.podCode, seatId: transport.seatId, name: displayName(state.players.find(player => player.id === state.ownerPlayerId)), isHost: transport.seatId === state.hostSeatId, lastUsedAt: Date.now() };
  // History includes deliberately left seats; only this marker permits auto-return.
  try { localStorage.setItem(ACTIVE_TABLE_KEY, JSON.stringify({ code: entry.code, seatId: entry.seatId, updatedAt: entry.lastUsedAt })); } catch { /* Storage is optional. */ }
  try { localStorage.setItem(SAVED_TABLES_KEY, JSON.stringify([entry, ...savedTables().filter(table => table.code !== entry.code || table.seatId !== entry.seatId)].slice(0, 8))); } catch { /* Storage is optional; reclaim remains available when the browser can retain it. */ }
}
function latestRecoverableHostTable() {
  const recoverableCodes = new Set(transport.hostRecoveryPodCodes());
  return savedTables()
    .filter(table => table.isHost && recoverableCodes.has(table.code))
    .sort((left, right) => Number(right.lastUsedAt || 0) - Number(left.lastUsedAt || 0))[0];
}
function resetAwardProfile() {
  awardProfileEpoch += 1;
  retireAccountExport();
  findDeckColorsButton.disabled = false;
  appearanceCatchUp.reset();
  savedGameKey = null;
  savingGameKey = null;
  savedGameMoment = null;
  unlockedAchievementsByGame.clear();
}

async function saveGameToHistory({ automatic = false, gameKey = victoryKey(state?.gameResult) } = {}) {
  const gameId = state?.gameResult?.gameId;
  if (!gameId || !state.gameResult.saveEligible || state.localSimulation || gameId !== gameKey) return null;
  if (savedGameKey === gameKey) return { moment: savedGameMoment };
  if (savingGameKey === gameKey) return null;

  const roomCode = state.podCode;
  const deckId = selectedDeckForGame(gameKey) || null;
  const seatId = transport.seatId;
  const transportEpoch = transport.sessionEpoch;
  let profileEpoch = awardProfileEpoch;
  const sameSeat = () => state?.podCode === roomCode && transport.seatId === seatId
    && transport.sessionEpoch === transportEpoch && awardProfileEpoch === profileEpoch;
  const sameResult = () => sameSeat() && victoryKey(state?.gameResult) === gameKey;
  savingGameKey = gameKey;
  dom.saveGameButton.disabled = true;
  dom.saveGameButton.textContent = 'Saving this game…';
  try {
    let accountLease = await personalAccountLease(); let token = accountLease?.session.token;
    if (!sameSeat()) return null;
    if (!token && !automatic) { const session = await acquireAccountSignIn(googleAccountSession); if (transport.roomCode !== roomCode || transport.sessionEpoch !== transportEpoch || victoryKey(state?.gameResult) !== gameKey) return null; profileEpoch = awardProfileEpoch; accountLease = await personalAccountLease({ session }); token = accountLease?.session.token; }
    if (!sameSeat()) return null;
    if (!token) {
      if (sameResult()) {
        dom.saveGameButton.disabled = false;
        dom.saveGameButton.textContent = 'Sign in to save this game';
      }
      return null;
    }
    const connectionId = transport.connectionId;
    if (!connectionId) throw new Error('Reconnect to save this game');
    const response = await personalFetch(accountLease, '/api/account/games', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-connection-id': connectionId },
      body: JSON.stringify({ roomCode, gameId, deckId }),
    });
    const saved = await response.json();
    if (!response.ok) throw new Error(saved.error?.message || 'This game could not be saved yet');
    if (!sameResult()) return null;
    savedGameKey = gameKey;
    savedGameMoment = saved.moment;
    dom.saveGameButton.textContent = automatic ? 'Game saved automatically' : 'Game saved';
    if (!automatic && dom.victoryDialog.open) showPersonalMatchMoment(saved.moment);
    const { unlockedAchievements = [] } = saved;
    if (unlockedAchievements.length) {
      const updatesSkin = unlockedAchievements.some(award => award.unlockedSkinName ||
        accountSkinChoices.some(skin => skin.progress?.some(part => !part.earned && part.id === award.id)));
      if (updatesSkin) void refreshAccountSkinChoices(token, profileEpoch, accountLease);
      unlockedAchievementsByGame.set(gameKey, unlockedAchievements);
      if (dismissedVictoryKeys.has(gameKey) && !dom.victoryDialog.open) showAchievementUnlocks(gameKey);
    }
    return saved;
  } catch (error) {
    if (sameResult()) {
      dom.saveGameButton.disabled = false;
      dom.saveGameButton.textContent = error?.message || 'Save this game';
    }
    return null;
  } finally {
    if (awardProfileEpoch === profileEpoch && savingGameKey === gameKey) savingGameKey = null;
  }
}
function renderSavedTables(cleared = false) {
  const tables = savedTables().filter(table => !table.recoveryOnly);
  dom.savedTables.hidden = tables.length === 0 && !cleared;
  clearPastTablesButton.hidden = tables.length === 0;
  $('#savedTablesMessage').textContent = cleared ? 'Past tables cleared from this device.' : 'Return to a saved seat on this device.';
  dom.savedTablesList.innerHTML = tables.map(table => `<button class="saved-table-button" type="button" data-saved-code="${escapeHtml(table.code)}"><span><strong>Table ${escapeHtml(table.code)}</strong><br><span>${escapeHtml(table.name || `P${Number(table.seatId) + 1}`)} · ${table.isHost ? 'host' : `P${Number(table.seatId) + 1}`}</span></span><em>Return</em></button>`).join('');
  dom.savedTablesList.querySelectorAll('[data-saved-code]').forEach(button => button.addEventListener('click', () => openJoinCode(button.dataset.savedCode)));
}
function clearPastTables(event) {
  if (event.submitter?.value !== 'confirm') return;
  event.preventDefault();
  try {
    const host = latestRecoverableHostTable();
    if (host) {
      // Keep the latest host lookup for Recover my host table.
      localStorage.setItem(SAVED_TABLES_KEY, JSON.stringify([{
        code: host.code, seatId: host.seatId, isHost: true, recoveryOnly: true,
      }]));
    } else {
      localStorage.removeItem(SAVED_TABLES_KEY);
    }
  } catch {
    clearPastTablesError.hidden = false;
    clearPastTablesError.textContent = 'Could not clear the table list on this device. Please try again.';
    return;
  }
  clearActiveTable();
  cancelActiveTableRecovery();
  clearPastTablesDialog.close('confirm');
  renderSavedTables(true);
  $('#savedTablesTitle').focus();
}
async function openJoinCode(code) {
  competitionHub.clearPending();
  const normalizedCode = String(code || '').toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(normalizedCode)) return;
  showView(dom.join); $('#podCode').value = normalizedCode; dom.joinCodeStatus.textContent = 'Finding your table…'; await refreshJoinSeats();
}
async function recoverActiveTable() {
  if (dom.landing.hidden || competitionHub.isOpen() || transport.roomCode || activeTableRecoveryEpoch !== null) return;
  const target = readActiveTable();
  if (!target) return;
  const attempt = transport.claimRoom({ code: target.code, seatId: target.seatId, reclaimOnly: true });
  const epoch = transport.sessionEpoch;
  activeTableRecoveryEpoch = epoch;
  try {
    const result = await attempt;
    if (!result?.snapshot || transport.sessionEpoch !== epoch) return;
    showSharedGame(transport.snapshot);
  } catch (error) {
    if (transport.sessionEpoch !== epoch) return;
    if (['ROOM_NOT_FOUND', 'RECLAIM_UNAVAILABLE', 'SEAT_RESERVED', 'INVALID_INPUT'].includes(error?.code)) clearActiveTable(target);
    awaitingConfirmedResync = false;
    transport.clearSession();
  } finally {
    if (activeTableRecoveryEpoch === epoch) activeTableRecoveryEpoch = null;
  }
}
let joinQrScanner = null;
function stopJoinQrScanner() { joinQrScanner?.stop(dom.joinQrScannerVideo); }
function showJoinQrCameraFallback(show) { dom.joinQrCameraFallback.hidden = !show; }
function joinQrCameraErrorMessage(error) {
  if (error?.name === 'NotAllowedError') return 'Camera permission is blocked. Allow camera access for this site, then try again.';
  if (error?.name === 'NotReadableError') return 'The camera is busy in another app or browser tab. Close it there, then try again.';
  if (error?.name === 'NotFoundError') return 'No camera is available to this browser.';
  if (error?.name === 'OverconstrainedError') return 'This phone could not select a usable camera.';
  return 'Could not open the camera on this browser.';
}
async function openJoinQrScanner() {
  dom.joinQrScannerStatus.textContent = 'Opening the rear camera…';
  showJoinQrCameraFallback(false);
  if (!dom.joinQrScannerDialog.open) dom.joinQrScannerDialog.showModal();
  joinQrScanner ||= new JoinQrScanner();
  try {
    await joinQrScanner.start(dom.joinQrScannerVideo, async code => {
      stopJoinQrScanner();
      if (dom.joinQrScannerDialog.open) dom.joinQrScannerDialog.close('scanned');
      await openJoinCode(code);
    });
    if (dom.joinQrScannerDialog.open) dom.joinQrScannerStatus.textContent = 'Looking for a Fivefold Arc join QR code…';
    else stopJoinQrScanner();
  } catch (error) {
    stopJoinQrScanner();
    dom.joinQrScannerStatus.textContent = `${joinQrCameraErrorMessage(error)} Tap Take a QR photo, then confirm the photo.`;
    showJoinQrCameraFallback(true);
  }
}
async function readJoinQrCameraPhoto(event) {
  const [photo] = event.currentTarget.files || [];
  event.currentTarget.value = '';
  if (!photo) return;
  dom.joinQrScannerStatus.textContent = 'Reading the camera photo…';
  try {
    joinQrScanner ||= new JoinQrScanner();
    const code = await joinQrScanner.scanImageFile(photo);
    if (!code) {
      dom.joinQrScannerStatus.textContent = 'No Fivefold Arc join code was found in that photo. Try again with the code inside the frame.';
      return;
    }
    if (dom.joinQrScannerDialog.open) dom.joinQrScannerDialog.close('scanned');
    await openJoinCode(code);
  } catch (error) {
    dom.joinQrScannerStatus.textContent = error?.message || 'That photo could not be read. Try taking it again.';
  }
}
function joinLink() { const url = new URL('./', location.href); url.searchParams.set('join', state.podCode); return url.toString(); }
function openJoinQr() {
  if (!state || state.localSimulation) return;
  const code = state.podCode;
  dom.joinQrImage.src = `${apiBaseFromPage()}/api/rooms/${encodeURIComponent(code)}/join-qr.svg`;
  dom.joinQrCode.textContent = `TABLE ${code}`;
  if (!dom.joinQrDialog.open) dom.joinQrDialog.showModal();
}
async function copyJoinLink(button) {
  try {
    await navigator.clipboard.writeText(joinLink());
    const originalLabel = button.textContent;
    button.textContent = 'Invite link copied';
    setTimeout(() => { button.textContent = originalLabel; }, 1800);
  } catch {
    showError(new Error('Copy is not available here. Scan the QR code or use the table code shown above.'));
  }
}
function fillSetupControls() { dom.playerCountChoices.innerHTML = Array.from({ length: 7 }, (_, index) => { const value = index + 2; return `<label><input type="radio" name="playerCount" value="${value}" ${value === 4 ? 'checked' : ''}><span>${value}</span></label>`; }).join(''); }
function selectedGameFormat() { return $('input[name="gameFormat"]:checked')?.value || 'commander'; }
function updateFormatSetup() { const format = selectedGameFormat(); const commander = format === 'commander'; dom.createCommanderNames.previousElementSibling.hidden = !commander; dom.createCommanderNames.hidden = !commander; dom.createDeckField.hidden = !commander || !setupDecks.length; $('#customStartingLifeField').hidden = format !== 'custom'; $('#customStartingLife').disabled = format !== 'custom'; $('#createStepTwoNext').textContent = commander ? 'Next: commander' : 'Next: table settings'; const joiningCommander = joinGameFormat === 'commander'; dom.joinCommanderNames.previousElementSibling.hidden = !joiningCommander; dom.joinCommanderNames.hidden = !joiningCommander; dom.joinDeckField.hidden = !joiningCommander || !setupDecks.length; $('#joinStepThreeNext').textContent = joiningCommander ? 'Next: commander' : 'Claim this seat'; }
function commanderNamesFromForm(form, count) { return Array.from({ length: count }, (_, slot) => String(form.get(`commanderName${slot}`) || '').trim()); }
function commanderColorsFromFields(container, count) { return Array.from({ length: count }, (_, slot) => normaliseIdentity(String(container.querySelector(`input[name="commanderName${slot}"]`)?.dataset.commanderColors || '').split(',').filter(Boolean))); }
async function lookupCommanderIdentity(name) {
  const response = await fetch(`${apiBaseFromPage()}/api/commander-identity?name=${encodeURIComponent(name)}`);
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error?.message || 'Commander lookup failed.');
  if (result?.kind === 'exact' && result.card) return { name: String(result.card.name || name), colors: normaliseIdentity(result.card.colors) };
  if (result?.kind === 'selection' && Array.isArray(result.matches)) {
    const error = new Error('Choose the card you meant before applying its color identity.');
    error.matches = result.matches.map(card => ({ name: String(card.name || ''), colors: normaliseIdentity(card.colors) })).filter(card => card.name);
    throw error;
  }
  throw new Error('Commander lookup returned an unexpected result. Enter colors manually or keep without colors.');
}
function applyCommanderIdentity(input, status, card) {
  input.value = card.name;
  input.dataset.commanderColors = card.colors.join(',');
  delete input.dataset.commanderLookupFailed;
  status.innerHTML = `✓ Confirmed ${manaIdentity(card.colors)}`;
}
function showCommanderMatchChoices(field, input, status, matches) {
  field.querySelector('.commander-match-choices')?.remove();
  const choices = document.createElement('div');
  choices.className = 'commander-match-choices';
  choices.innerHTML = `<small>Choose the card you meant:</small>${matches.map((card, index) => `<button type="button" class="secondary-action" data-card-match="${index}">${escapeHtml(card.name)} · ${manaIdentity(card.colors)}</button>`).join('')}`;
  choices.querySelectorAll('[data-card-match]').forEach(button => button.addEventListener('click', () => {
    applyCommanderIdentity(input, status, matches[Number(button.dataset.cardMatch)]);
    choices.remove();
  }));
  field.append(choices);
  status.textContent = 'Choose the card you meant before applying its color identity.';
}
async function confirmUnresolvedCommanderDetails(container, count, isCurrent = () => true) {
  const unresolved = [];
  for (let slot = 0; slot < count; slot += 1) {
    if (!isCurrent()) return { colors: [], unresolved: [] };
    const input = container.querySelector(`input[name="commanderName${slot}"]`);
    const name = input?.value.trim();
    if (!name || input.dataset.commanderColors !== undefined || input.dataset.commanderLookupFailed === 'true') continue;
    const current = () => isCurrent() && container.querySelector(`input[name="commanderName${slot}"]`) === input
      && input.value.trim() === name && input.dataset.commanderColors === undefined;
    const status = input.closest('.commander-identity-field')?.querySelector('.commander-lookup-status');
    if (status) status.textContent = 'Confirming commander…';
    try {
      const card = await lookupCommanderIdentity(name);
      if (!current()) return { colors: [], unresolved: [name] };
      input.value = card.name;
      input.dataset.commanderColors = card.colors.join(',');
      if (status) status.innerHTML = `✓ Confirmed ${manaIdentity(card.colors)}`;
    } catch (error) {
      if (!current()) return { colors: [], unresolved: [name] };
      unresolved.push(name);
      if (error.matches?.length && status) showCommanderMatchChoices(input.closest('.commander-identity-field'), input, status, error.matches);
      else { input.dataset.commanderLookupFailed = 'true'; if (status) status.textContent = error.message || 'Commander not found. Check the spelling and try again.'; }
    }
  }
  return { colors: commanderColorsFromFields(container, count), unresolved };
}
async function lookupCard(name) {
  const response = await fetch(`${apiBaseFromPage()}/api/cards/lookup?name=${encodeURIComponent(name)}`);
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error?.message || 'Card lookup failed.');
  return result;
}
async function lookupCardInteraction(first, second) {
  const response = await fetch(`${apiBaseFromPage()}/api/cards/interaction?first=${encodeURIComponent(first)}&second=${encodeURIComponent(second)}`);
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error?.message || 'Interaction lookup failed.');
  return result;
}
function renderCommanderNameFields(container, count, names = [], identities = []) {
  if (!container) return;
  const current = [...container.querySelectorAll('input[name^="commanderName"]')].map(input => ({ name: input.value, colors: input.dataset.commanderColors || '' }));
  container.innerHTML = Array.from({ length: count }, (_, slot) => { const prior = current[slot]; const name = names[slot] ?? prior?.name ?? ''; const colors = normaliseIdentity((identities[slot] ?? (name === prior?.name ? prior.colors : '')).toString().split(',').filter(Boolean)); const identity = colors.length ? `✓ Confirmed ${manaIdentity(colors)}` : 'Confirm the card to apply its color identity.'; const colorData = colors.length ? ` data-commander-colors="${escapeHtml(colors.join(','))}"` : ''; return `<div class="commander-identity-field"><label class="select-field">Commander ${count === 2 ? slot === 0 ? 'A' : 'B' : ''} name <small>(optional)</small><input name="commanderName${slot}" type="text" maxlength="60" autocomplete="off" placeholder="e.g. Atraxa, Praetors’ Voice" value="${escapeHtml(name)}"${colorData}></label><button class="commander-lookup" data-lookup-commander="${slot}" type="button">Find commander details</button><small class="commander-lookup-status" aria-live="polite">${identity}</small></div>`; }).join('');
  container.querySelectorAll('input[name^="commanderName"]').forEach(input => input.addEventListener('input', () => { delete input.dataset.commanderColors; input.closest('.commander-identity-field').querySelector('.commander-match-choices')?.remove(); const status = input.closest('.commander-identity-field').querySelector('.commander-lookup-status'); status.textContent = 'Name changed. Confirm the card to apply its color identity.'; }));
  container.querySelectorAll('[data-lookup-commander]').forEach(button => button.addEventListener('click', async () => { const field = button.closest('.commander-identity-field'); const input = field.querySelector('input'); const status = field.querySelector('.commander-lookup-status'); const name = input.value.trim(); if (!name) { input.focus(); return; } const expectedColors = input.dataset.commanderColors; const current = () => container.querySelector(`input[name="commanderName${button.dataset.lookupCommander}"]`) === input && input.value.trim() === name && input.dataset.commanderColors === expectedColors; button.disabled = true; status.textContent = 'Finding commander…'; try { const card = await lookupCommanderIdentity(name); if (!current()) return; applyCommanderIdentity(input, status, card); field.querySelector('.commander-manual-colors')?.remove(); } catch (error) { if (!current()) return; delete input.dataset.commanderColors; if (error.matches?.length) showCommanderMatchChoices(field, input, status, error.matches); else { input.dataset.commanderLookupFailed = 'true'; status.textContent = error.message; if (container === dom.createCommanderNames && !field.querySelector('.commander-manual-colors')) { field.insertAdjacentHTML('beforeend', '<div class="commander-manual-colors"><button type="button" class="secondary-action" data-enter-colors>Enter colors manually</button><button type="button" class="text-action" data-skip-colors>Keep without colors</button></div>'); field.querySelector('[data-enter-colors]').addEventListener('click', () => { const chooser = document.createElement('fieldset'); chooser.className = 'commander-color-chooser'; chooser.innerHTML = '<legend>Color identity</legend>' + IDENTITY_ORDER.map(color => `<label><input type="checkbox" value="${color}">${manaSymbol(color)}</label>`).join(''); chooser.addEventListener('change', () => { input.dataset.commanderColors = [...chooser.querySelectorAll('input:checked')].map(item => item.value).join(','); status.innerHTML = `Manual identity ${manaIdentity(input.dataset.commanderColors.split(',').filter(Boolean))}`; }); field.querySelector('.commander-manual-colors').replaceWith(chooser); }); field.querySelector('[data-skip-colors]').addEventListener('click', () => { status.textContent = 'Kept without a color identity.'; field.querySelector('.commander-manual-colors').remove(); }); } } } finally { button.disabled = false; } }));
}
function selectedCommanderCount(formName) { return Number($(`input[name="${formName}"]:checked`)?.value || 1); }
function refreshSetupCommanderNames() { renderCommanderNameFields(dom.createCommanderNames, selectedCommanderCount('commanderCount')); renderCommanderNameFields(dom.joinCommanderNames, selectedCommanderCount('joinCommanderCount')); }
function showTableView() { showView(tableViewForState()); }
function beginLocalGame(config) { clearActiveTable(); cancelActiveTableRecovery(); transport.useLocal(); state = { ...createState(config), localDemoLastInteractionAt: Date.now() }; showTableView(); render(); void applySelectedAppearance(); }
function clearDeepJoinCode() {
  const url = new URL(location.href);
  if (!url.searchParams.has('join')) return;
  url.searchParams.delete('join');
  history.replaceState(history.state, '', url);
}
function showSharedGame(snapshot) { clearDeepJoinCode(); state = stateFromSnapshot(snapshot); saveTable(); renderSavedTables(); showTableView(); render(); void applySelectedAppearance(); }
function showError(error) { dom.connectionDetail.textContent = error?.message || 'The table server could not complete that request.'; dom.connectionDialog.showModal(); }
function showTableActionError(message) {
  dom.tableActionDetail.textContent = message;
  dom.tableActionDialog.showModal();
}
function showTableRequestError(error) {
  if (error.status) showTableActionError(error.message);
  else showError(error);
}
function activePlayer() { return state.players.find(player => player.id === state.activePlayerId); }
function currentValue(player) { const value = state.mode === 'commander' ? commanderValue(player) : player[state.mode]; return state.mode === 'life' && !state.localSimulation && player.id === state.ownerPlayerId ? value + optimisticLifeDelta : value; }
function turnPlayer() { return state.players.find(player => player.id === state.turnSeatId); }
function formatDuration(milliseconds) { const seconds = Math.max(0, Math.floor(milliseconds / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; }
function renderTurnFlow() {
  if (!state?.turn) return;
  syncTableOrderControls();
  if (nextGameConfirmation && dom.nextGameConfirmDialog.open && !nextGameStarterPending && !nextGameStartPending && !nextGameConfirmationMatches(nextGameConfirmation)) {
    const sameTable = nextGameConfirmation.roomCode === state.podCode;
    dom.nextGameConfirmDialog.close('stale');
    if (sameTable && state.lifecycle?.status === 'intermission') showTableActionError('The table changed. Review the players and first player before starting.');
  }
  if (commanderSetupDraft?.nextGame && !commanderSetupContextMatches(commanderSetupDraft)) dom.commanderCountDialog.close('stale');
  if (state.localSimulation && state.pendingFinish) {
    advanceLocalElimination(state);
    if (state.gameResult) { render(); return; }
  }
  const turnPlayerValue = turnPlayer(); const now = Date.now(); const handoff = state.turn.lastHandoff;
  const claimedPlayers = state.players.filter(player => player.connectionStatus !== 'waiting');
  const isHost = state.localSimulation || transport.seatId === state.hostSeatId;
  const canShareJoin = !state.localSimulation && Boolean(state.podCode);
  const lifecycleStatus = state.lifecycle?.status || (state.turn.gameStarted ? 'playing' : 'lobby');
  const isIntermission = lifecycleStatus === 'intermission';
  const isComplete = lifecycleStatus === 'complete';
  const eventFlow = tournamentTableFlow(state, tournamentTableContext, now);
  const showPostgame = isIntermission || (isComplete && Boolean(eventFlow));
  const eliminationUndo = renderEliminationUndo();
  const isStarted = Boolean(state.turn.gameStarted) && !isComplete;
  dom.lobbyControls.hidden = isStarted || isIntermission || isComplete;
  dom.intermissionPanel.hidden = !showPostgame;
  if (!showPostgame) dom.intermissionInvite.open = false;
  const seatOrderOptions = {
    players: state.players, readyIds: state.lifecycle?.readySeatIds || [],
    isHost, hostSeatId: state.hostSeatId, displayName, escapeHtml,
    onSkipSeat: skipNextGameSeat, onMoveSeat: moveNextGameSeat,
  };
  const lobbyRosterIds = state.lifecycle?.seatIds || [];
  dom.lobbyRoster.hidden = lobbyRosterIds.length < 2 || isIntermission || isComplete;
  if (!dom.lobbyRoster.hidden) renderSeatOrder(dom.lobbyRoster, lobbyRosterIds, seatOrderOptions);
  if (showPostgame) {
    renderIntermissionPanel(dom, state, {
      seatId: transport.seatId, status: transport.status,
      pendingSetup: pendingNextGameSetup, eventFlow, seatOrderOptions,
    });
  }
  returnToTournamentButton.hidden = !showPostgame || !eventFlow?.canOpenEvent;
  const freezeGameControls = isIntermission || isComplete || eliminationUndo.gamePending;
  $('#adjustControls').hidden = freezeGameControls;
  // `interfaceStyle` is the current saved value, not a getter. Calling it
  // halted rendering in a local simulation just after the visual style was
  // switched, leaving the menu label and Dial controls stale.
  dom.dialControls.hidden = freezeGameControls || interfaceStyle !== 'dial';
  dom.showJoinQrButton.hidden = !canShareJoin || !isHost;
  dom.showJoinQrMenuButton.hidden = !canShareJoin || !isHost;
  const trackingEnabled = state.turn.trackingEnabled !== false;
  const paused = Boolean(state.turn.pausedAt);
  dom.turnBanner.hidden = !isStarted || (!trackingEnabled && !eliminationUndo.gamePending && eventFlow?.remainingMs == null);
  tournamentRoundButton.hidden = !isStarted || !eventFlow?.canOpenEvent || eventFlow.remainingMs === null;
  dom.turnActions.hidden = !isStarted;
  dom.toggleTurnTrackingButton.hidden = !isHost;
  dom.toggleTurnTrackingButton.disabled = !isHost || !(state.localSimulation || transport.status === 'connected') || eliminationUndo.gamePending;
  dom.toggleTurnTrackingButton.textContent = `Turn tracking: ${trackingEnabled ? 'on' : 'off'}`;
  dom.toggleTurnCuesButton.hidden = !isHost;
  dom.toggleTurnCuesButton.disabled = !isHost || !(state.localSimulation || transport.status === 'connected');
  dom.toggleTurnCuesButton.textContent = `Turn cue: ${{ off: 'off', sound: 'single ding', vibrate: 'vibrate', both: 'sound + vibrate' }[cueMode()]}`;
  dom.toggleDeviceCuesButton.textContent = `My turn cue: ${deviceTurnCuesEnabled() ? 'on' : 'off'}`;
  dom.turnSoundPreferencesButton.textContent = `My turn sound: ${turnSound().replace('-', ' ')}`;
  dom.toggleTouchFeedbackButton.textContent = `Touch feedback: ${touchFeedbackEnabled() ? 'on' : 'off'}`;
  dom.pauseTurnButton.hidden = !isStarted || !isHost || !trackingEnabled;
  if (isIntermission || isComplete) {
    clearInterval(turnTicker); turnTicker = null;
    return;
  }
  if (!isStarted) {
    const authoritativeSeatId = Number.isInteger(state.turn.startingPlayerSeatId) ? state.turn.startingPlayerSeatId : state.turn.activeSeatId;
    if (Number.isInteger(pendingStartingSeatId) && !claimedPlayers.some(player => player.id === `P${pendingStartingSeatId + 1}`)) pendingStartingSeatId = null;
    if (pendingStartingSeatId === state.turn.startingPlayerSeatId) pendingStartingSeatId = null;
    const selected = Number.isInteger(state.turn.startingPlayerSeatId) ? state.players.find(player => player.id === `P${state.turn.startingPlayerSeatId + 1}`) : null;
    const shareCode = state.podCode && state.podCode !== 'LOCAL' ? `Table ${state.podCode}. ` : '';
    const firstPlayer = selected || state.players.find(player => player.id === `P${authoritativeSeatId + 1}`) || state.players[0];
    dom.lobbyStatus.textContent = selected
      ? `${shareCode}${claimedPlayers.length}/${state.seatCapacity || state.playerCount} seats claimed. ${displayName(selected)} will go first.`
      : `${shareCode}${claimedPlayers.length}/${state.seatCapacity || state.playerCount} seats claimed. ${displayName(firstPlayer)} goes first by default.`;
    dom.lobbyInviteCode.textContent = state.podCode && state.podCode !== 'LOCAL' ? state.podCode : '';
    dom.copyLobbyJoinLinkButton.hidden = !canShareJoin || !isHost;
    dom.startingSeat.innerHTML = claimedPlayers.map(player => `<option value="${Number(player.id.slice(1)) - 1}">${escapeHtml(displayPlayer(player))}</option>`).join('');
    dom.startingSeat.value = String(pendingStartingSeatId ?? authoritativeSeatId);
    dom.firstPlayerOptions.hidden = !isHost;
    dom.startingSeatField.hidden = !isHost;
    dom.chooseFirstButton.hidden = !isHost;
    const previousWinner = Number.isInteger(state.lastGameWinnerSeatId) ? claimedPlayers.find(player => player.id === `P${state.lastGameWinnerSeatId + 1}`) : null;
    dom.winnerFirstButton.hidden = !isHost || !previousWinner;
    dom.winnerFirstButton.disabled = !isHost || !previousWinner;
    dom.winnerFirstButton.textContent = previousWinner ? `${displayName(previousWinner)} won · make them first` : 'Winner goes first';
    dom.randomFirstButton.hidden = !isHost;
    dom.startGameButton.hidden = !isHost;
    dom.startingSeat.disabled = !isHost || claimedPlayers.length < 2;
    dom.chooseFirstButton.disabled = !isHost || claimedPlayers.length < 2;
    const pendingPlayer = Number.isInteger(pendingStartingSeatId) ? claimedPlayers.find(player => player.id === `P${pendingStartingSeatId + 1}`) : null;
    dom.chooseFirstButton.textContent = pendingPlayer ? `Use ${displayName(pendingPlayer)} as first player` : 'Use selected first player';
    dom.randomFirstButton.disabled = !isHost || claimedPlayers.length < 2;
    const starting = gameStartRequest?.roomCode === state.podCode && gameStartRequest.epoch === transport.sessionEpoch;
    dom.startGameButton.disabled = starting || !isHost || claimedPlayers.length < 2;
    dom.startGameButton.textContent = starting ? 'Starting game…' : `Start game · ${displayName(firstPlayer)} goes first`;
    clearInterval(turnTicker); turnTicker = null;
    return;
  }
  const timerNow = state.turn.pausedAt || now;
  const actingSeatId = state.localSimulation ? state.activePlayerId : state.ownerPlayerId;
  const isOwnerActive = state.turnSeatId === actingSeatId;
  dom.game.dataset.yourTurn = String(isOwnerActive && trackingEnabled && !paused && !eliminationUndo.gamePending);
  dom.turnLabel.textContent = eliminationUndo.gamePending ? (eliminationUndo.pendingSeconds ? `RESULT IN ${eliminationUndo.pendingSeconds}s` : 'FINALIZING RESULT') : paused ? 'TURN PAUSED' : isOwnerActive ? 'YOUR TURN' : `${state.turnSeatId}'S TURN`;
  const pendingWinner = state.players.find(player => player.id === `P${state.pendingFinish?.winnerSeatId + 1}`);
  dom.turnPlayer.textContent = eliminationUndo.gamePending && pendingWinner ? displayName(pendingWinner) : turnPlayerValue ? displayName(turnPlayerValue) : state.turnSeatId;
  dom.turnElapsed.textContent = `TURN ${formatDuration(timerNow - state.turn.turnStartedAt)}`;
  dom.gameTimer.textContent = eventFlow?.remainingMs !== null && eventFlow?.remainingMs !== undefined
    ? eventFlow.remainingMs > 0 ? `ROUND ENDS IN ${formatDuration(eventFlow.remainingMs)}` : 'ROUND TIME ENDED'
    : !eventFlow && state.turn.roundEndsAt ? `ROUND ENDS IN ${formatDuration(state.turn.roundEndsAt - timerNow)}` : `GAME TIME ${formatDuration(timerNow - state.turn.gameStartedAt)}`;
  const recentHandoff = handoff && Number.isFinite(handoff.turnLengthMs) && now - handoff.handedOffAt <= 15_000;
  dom.lastTurnSummary.hidden = false;
  dom.lastTurnSummary.textContent = `TURN ${Math.max(1, Number(state.turn.turnNumber) || 1)}${recentHandoff ? ` · LAST TURN ${formatDuration(handoff.turnLengthMs)}` : ''}`;
  const canAct = (state.localSimulation || transport.status === 'connected') && isOwnerActive && trackingEnabled && !paused && !eliminationUndo.gamePending;
  dom.endTurnButton.disabled = !canAct;
  dom.pauseTurnButton.disabled = !isHost || !(state.localSimulation || transport.status === 'connected') || eliminationUndo.gamePending;
  dom.pauseTurnButton.textContent = paused ? 'Resume timers' : 'Pause timers';
  dom.turnActionDetail.textContent = !trackingEnabled ? 'Turn tracking is off for this table.' : paused ? 'Timers are paused by the host.' : isOwnerActive ? 'You are active. Press once when you pass the turn.' : `${turnPlayerValue ? displayName(turnPlayerValue) : state.turnSeatId} controls this turn.`;
  const undoAvailable = trackingEnabled && handoff && !handoff.automatic && Date.now() - handoff.handedOffAt <= 15_000 && actingSeatId === `P${handoff.fromSeatId + 1}`;
  dom.endTurnButton.hidden = !isOwnerActive || !trackingEnabled || undoAvailable || eliminationUndo.visible || eliminationUndo.gamePending;
  dom.undoTurnButton.hidden = !undoAvailable || eliminationUndo.visible || eliminationUndo.gamePending;
  if (undoAvailable) dom.undoTurnButton.textContent = `Undo handoff · ${Math.max(0, Math.ceil((15_000 - (Date.now() - handoff.handedOffAt)) / 1000))}s`;
  if (!eliminationUndo.gamePending) promptRadiationAfterHandoff(isOwnerActive, handoff);
  clearInterval(turnTicker);
  if (!appearancePreviewMode) turnTicker = setInterval(() => { if (state && !dom.game.hidden) renderTurnFlow(); }, 1000);
}
function renderEliminationUndo() {
  const view = eliminationUndoPresentation(state, { status: transport.status, submitting: pendingEliminationUndoId !== null });
  dom.undoEliminationButton.hidden = !view.visible;
  dom.undoEliminationButton.disabled = view.disabled;
  dom.undoEliminationButton.textContent = pendingEliminationUndoId ? 'Undoing elimination…' : `Undo elimination · ${view.seconds}s`;
  if (view.visible && view.eliminationId !== announcedEliminationUndoId) {
    announcedEliminationUndoId = view.eliminationId;
    closeGameOverlays(); closeGameMenu();
    dom.eliminationUndoStatus.textContent = `You were eliminated. You have ${view.seconds} seconds to undo the entry.`;
  }
  return view;
}
async function undoElimination() {
  const view = eliminationUndoPresentation(state, { status: transport.status, submitting: pendingEliminationUndoId !== null });
  if (!view.visible || view.disabled) return;
  const id = view.eliminationId;
  pendingEliminationUndoId = id;
  render();
  try {
    let result;
    if (state.localSimulation) { undoLocalElimination(state, id); result = { local: true }; }
    else result = await transport.undoElimination(id);
    if (result.conflict) { showTableActionError('The undo window ended or the table changed. The latest state is shown.'); return; }
    if (result.blocked || result.ignored) return;
    if (state && !state.localSimulation) state.activePlayerId = state.ownerPlayerId;
    lifeBatcher.clear(); optimisticLifeDelta = 0;
    clearTimeout(lifeChangeTimer); lifeChange = null;
  } catch (error) { showTableRequestError(error); }
  finally {
    if (pendingEliminationUndoId === id) pendingEliminationUndoId = null;
    if (state) render();
  }
}
function radiationTurnKey(handoff) { return handoff ? `${state.podCode}:${handoff.toSeatId}:${handoff.handedOffAt}` : ''; }
function promptRadiationAfterHandoff(isOwnerActive, handoff) {
  const ownerId = state.localSimulation ? state.activePlayerId : state.ownerPlayerId;
  if (!isOwnerActive || !handoff || handoff.toSeatId !== Number(ownerId.slice(1)) - 1) return;
  const key = radiationTurnKey(handoff); const player = state.players.find(item => item.id === ownerId); if (!key || key === resolvedRadiationTurnKey || !player || player.radiation <= 0 || dom.radiationDialog.open) return;
  dom.radiationNonlandCount.value = '0'; dom.radiationNonlandCount.max = String(player.radiation); dom.radiationDetail.textContent = `You have ${player.radiation} radiation counter${player.radiation === 1 ? '' : 's'}. Mill that many cards, then enter how many were nonlands.`; dom.radiationDialog.showModal(); dom.radiationNonlandCount.focus();
}
async function resolveRadiation() {
  const nonlandCount = Number(dom.radiationNonlandCount.value); const handoff = state?.turn?.lastHandoff; const key = radiationTurnKey(handoff); const ownerId = state?.localSimulation ? state.activePlayerId : state?.ownerPlayerId; const player = state?.players.find(item => item.id === ownerId);
  if (!Number.isInteger(nonlandCount) || nonlandCount < 0 || !player || nonlandCount > player.radiation || !key) { dom.radiationNonlandCount.focus(); return; }
  dom.resolveRadiationButton.disabled = true;
  try {
    if (transport.status === 'local') { const before = captureLocalElimination(player); const removed = Math.min(nonlandCount, player.radiation); player.radiation -= removed; player.life -= nonlandCount; evaluatePlayer(player); rememberLocalElimination(state, player.id, before); showLifeChange(player.id, -nonlandCount, player.life + nonlandCount, player.life); }
    else { const result = await transport.resolveRadiation(nonlandCount); if (result.conflict) throw new Error('The table changed first. Check your radiation counters and try again.'); }
    resolvedRadiationTurnKey = key; dom.radiationDialog.close('confirm'); render();
  } catch (error) { showError(error); } finally { dom.resolveRadiationButton.disabled = false; }
}
function render() {
  renderDeveloperTools();
  dom.game.dataset.interfaceStyle = interfaceStyle;
  const commanderFormat = state.gameFormat === 'commander';
  if (!commanderFormat && state.mode === 'commander') state.mode = 'life';
  $$('[data-mode="commander"]').forEach(button => { button.hidden = !commanderFormat; });
  dom.commanderTaxQuickButton.closest('.commander-tax-quick').hidden = !commanderFormat;
  dom.commanderSetupButton.hidden = !commanderFormat;
  if (!state.commanderCastCounts) state.commanderCastCounts = blankDamage(state.commanderSources);
  state.players.forEach(evaluatePlayer); localLastPlayerStanding();
  const eliminatedOwner = state.players.find(player => player.id === state.ownerPlayerId && player.eliminated && player.eliminationUndo?.id);
  if (!state.localSimulation && eliminatedOwner && eliminatedOwner.eliminationUndo.id !== announcedEliminationUndoId) state.activePlayerId = eliminatedOwner.id;
  const player = activePlayer();
  if (state.mode === 'commander') selectedSourceFor(player);
  dom.game.style.setProperty('--identity-seal', identityBackground(playerIdentity(player)) || 'none');
  dom.game.dataset.hasIdentity = String(playerIdentity(player).length > 0);
  dom.game.dataset.counterMode = state.mode;
  const counterValue = currentValue(player);
  dom.podLabel.textContent = state.podCode === 'LOCAL' ? 'LOCAL TABLE' : `TABLE ${state.podCode}`; dom.modeTitle.textContent = state.mode === 'commander' ? 'DAMAGE RECEIVED' : state.mode.toUpperCase(); dom.mainValue.value = counterValue; dom.mainValue.classList.toggle('elimination-placeholder', player.eliminated); dom.mainValue.setAttribute('aria-hidden', String(player.eliminated));
  dom.game.style.setProperty('--dial-seal-rotation', `${counterValue * 12}deg`);
  const inspectingSharedSeat = !state.localSimulation && player.id !== state.ownerPlayerId;
  dom.counterContext.textContent = `${displayName(player)}${state.localSimulation && player.id !== state.ownerPlayerId ? ' · SIMULATED' : ''}`;
  dom.inspectionNotice.hidden = true;
  dom.inspectionNotice.textContent = '';
  dom.commanderDamageDetails.hidden = !(inspectingSharedSeat && commanderFormat && state.mode === 'commander');
  dom.lethalMark.hidden = !player.eliminated; dom.eliminationOutcome.hidden = !player.eliminated; if (player.eliminationOutcome) { dom.lethalImage.src = ELIMINATION_ART[player.eliminationOutcome.art] || ELIMINATION_ART.life; dom.eliminationOutcome.querySelector('strong').textContent = player.eliminationOutcome.title; dom.eliminationOutcome.querySelector('span').textContent = player.eliminationOutcome.detail; } const status = player.warning; const feedbackOwnsStatusSlot = inspectingSharedSeat || lifeChange?.playerId === player.id; renderStatusMessage(status, { hidden: feedbackOwnsStatusSlot }); dom.statusMessage.classList.toggle('lethal', false);
  const counterStage = dom.game.querySelector('.counter-stage');
  if (interfaceStyle === 'dial') dom.customLifeButton.before(dom.sideSeats);
  else counterStage.prepend(dom.sideSeats);
  renderPodStrip(); renderSources(player); renderModeNav(); renderSeatPicker();
  renderCoinTossNotice();
  renderVictory();
  syncGameWakeLock();
  renderMutationAvailability();
  dom.toggleInterfaceStyleButton.textContent = `Interface style: ${interfaceStyle === 'dial' ? 'Dial' : 'Button'}`;
  const tableHost = state.localSimulation || transport.seatId === state.hostSeatId;
  const developerMenuVisible = developerMode && developerHost();
  dom.tableSkinMenuField.hidden = !tableHost;
  if (tableHost) {
    const choices = [...publishedSkins, ...unlockedSkinChoices()];
    if (state.earnedTableSkinName && !choices.some(skin => skin.id === state.tableSkinId)) {
      choices.push({ id: state.tableSkinId, name: state.earnedTableSkinName });
    }
    dom.tableSkinMenu.innerHTML = tableSkinOptions(choices);
    dom.tableSkinMenu.value = state.tableSkinId || '';
    dom.tableSkinMenu.disabled = !state.localSimulation && transport.status !== 'connected';
  }
  renderDeviceAppearanceChoice();
  renderLifeChange(player);
  dom.activeSeatBar.hidden = !state.localSimulation; $('#resetButton').hidden = !state.localSimulation && transport.seatId !== state.hostSeatId;
  const commanderOwner = state.localSimulation ? activePlayer() : state.players.find(item => item.id === state.ownerPlayerId); const taxPlayer = activePlayer();
  dom.commanderSetupButton.textContent = state.localSimulation ? `${displayName(commanderOwner)} commander setup` : 'My commander setup';
  dom.coinTossButton.disabled = !(transport.status === 'local' || transport.status === 'connected');
  dom.declareWinnerButton.hidden = !state.turn.gameStarted || (!state.localSimulation && transport.seatId !== state.hostSeatId);
  dom.eliminatePlayerButton.hidden = !tableHost || !state.turn.gameStarted;
  dom.declareWinnerButton.disabled = Boolean(state.pendingFinish);
  dom.eliminatePlayerButton.disabled = Boolean(state.pendingFinish);
  dom.commanderSetupButton.disabled = Boolean(state.pendingFinish);
  $('#resetButton').disabled = Boolean(state.pendingFinish);
  dom.playtestNotesButton.hidden = state.localSimulation; dom.playtestNotesButton.disabled = transport.status !== 'connected'; dom.refreshTableButton.hidden = state.localSimulation; dom.refreshTableButton.disabled = transport.status !== 'connected';
  dom.playtestRecapButton.hidden = !developerMenuVisible; dom.playtestRecapButton.disabled = transport.status !== 'connected'; dom.savedPlaytestsButton.hidden = !developerMenuVisible; dom.savedPlaytestsButton.disabled = transport.status !== 'connected';
  dom.fieldTestButton.hidden = !developerMenuVisible || state.localSimulation || !state.turn.gameStarted; dom.fieldTestButton.disabled = transport.status !== 'connected';
  dom.markDevelopmentButton.hidden = !developerMenuVisible; dom.markDevelopmentButton.disabled = transport.status !== 'connected'; dom.markDevelopmentButton.textContent = state.sessionKind === 'development' ? 'Mark standard table' : 'Mark development run';
  renderCommanderTaxQuick(taxPlayer, inspectingSharedSeat);
  if (dom.backToSetupButton) dom.backToSetupButton.hidden = !canReturnToSetup();
  productionSkinRenderer.refreshArt(interfaceStyle);
  dialLayout.update();
  saveLocal();
}
function renderLifeChange(player) {
  if (!dom.lifeChangeIndicator) return;
  if (lifeChange && lifeChange.playerId !== player?.id) {
    clearTimeout(lifeChangeTimer); lifeChange = null;
  }
  // Inspection uses the existing feedback space beneath the name, including
  // any safety warning, without adding a separate notice to the page.
  const inspectingSharedSeat = Boolean(player && !state.localSimulation && player.id !== state.ownerPlayerId);
  const visible = inspectingSharedSeat || lifeChange?.playerId === player?.id;
  dom.lifeChangeIndicator.classList.toggle('view-only', inspectingSharedSeat);
  dom.lifeChangeIndicator.hidden = !visible;
  if (!visible) {
    dom.lifeChangeIndicator.textContent = '';
    dom.lifeChangeIndicator.classList.toggle('negative', false);
    return;
  }
  if (inspectingSharedSeat) {
    dom.lifeChangeIndicator.textContent = player.warning ? `VIEW ONLY · ${player.warning}` : 'VIEW ONLY';
    dom.lifeChangeIndicator.classList.toggle('negative', false);
    return;
  }
  // A fresh life change combines with the warning, then returns to the
  // standalone warning after the confirmation expires.
  const sign = lifeChange.delta > 0 ? '+' : lifeChange.delta < 0 ? '−' : '';
  const safetyStatus = player?.warning;
  dom.lifeChangeIndicator.textContent = safetyStatus
    ? `${safetyStatus} · ${sign}${Math.abs(lifeChange.delta)} LIFE`
    : `${sign}${Math.abs(lifeChange.delta)} LIFE · ${lifeChange.from} → ${lifeChange.to}`;
  dom.lifeChangeIndicator.classList.toggle('negative', lifeChange.delta < 0);
}
function countersLocked(lifecycle, pendingFinish = null) { return pendingEliminationUndoId !== null || Boolean(pendingFinish) || ['complete', 'intermission'].includes(lifecycle?.status); }
function renderMutationAvailability() {
  if (!state) return;
  // Refresh shared actions without rebuilding the dial on connection changes.
  renderTurnFlow();
  renderCommanderTaxDialog();
  if (dom.game.hidden) return;
  const player = activePlayer();
  if (!player) return;
  const source = state.mode === 'commander' ? selectedSourceFor(player) : null;
  const counterValue = currentValue(player);
  const playerCanMutate = state.localSimulation || player.id === state.ownerPlayerId;
  const gameFrozen = countersLocked(state.lifecycle, state.pendingFinish);
  const mutationsEnabled = !gameFrozen && playerCanMutate && (transport.status === 'local' || transport.status === 'connected') && (state.mode !== 'commander' || Boolean(source));
  $$('[data-delta]').forEach(button => { button.disabled = !mutationsEnabled; });
  dom.dialControls.hidden = interfaceStyle !== 'dial' || gameFrozen;
  dom.dialGesture.setAttribute('aria-valuenow', String(counterValue));
  dom.dialGesture.setAttribute('aria-valuetext', `${counterValue} ${state.mode}`);
  dom.dialGesture.setAttribute('aria-disabled', String(!mutationsEnabled));
  dom.dialGesture.tabIndex = mutationsEnabled ? 0 : -1;
  dom.customLifeButton.hidden = gameFrozen || state.mode !== 'life' || interfaceStyle === 'dial';
  dom.customLifeButton.disabled = !mutationsEnabled;
}
function showLifeChange(playerId, delta, from, to, { confirmed = false } = {}) {
  if (!delta) return;
  // Keep one rolling confirmation while a player is entering a burst of life
  // changes. The total resets only after four quiet seconds or a seat switch.
  const prior = lifeChange?.playerId === playerId ? lifeChange : null;
  const start = prior?.from ?? from;
  to = prior ? prior.to + delta : to;
  lifeChange = { playerId, from: start, to, delta: to - start, confirmed, startedAt: Date.now() };
  clearTimeout(lifeChangeTimer);
  lifeChangeTimer = setTimeout(() => { lifeChange = null; if (state) render(); }, 4000);
  if (state) render();
}
function coinTossLabel(toss) {
  if (toss?.spinning) return 'FLIPPING…';
  const player = state?.players.find(item => item.id === `P${Number(toss?.tossedBySeatId) + 1}`);
  return `${String(toss?.result || '').toUpperCase()} · ${player ? displayName(player) : 'TABLE'} FLIPPED`;
}
function coinTossKey(toss) { return toss ? `${toss.tossedAt}:${toss.tossedBySeatId}:${toss.result}` : null; }
function startingPlayerRollKey(roll) {
  if (!roll) return null;
  return `${roll.startedAt ?? roll.selectedAt}:${roll.status}:${roll.winnerSeatId}:${roll.rounds?.map(round => `${round.contenderSeatIds?.join('-')}:${round.rolls.map(item => `${item.seatId}-${item.value}`).join(',')}`).join('/')}`;
}
function localD20() {
  const buffer = new Uint8Array(1);
  do { crypto.getRandomValues(buffer); } while (buffer[0] >= 240);
  return (buffer[0] % 20) + 1;
}
function createLocalStartingPlayerRoll(players) {
  let contenders = [...players]; const rounds = [];
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rolls = contenders.map(player => ({ seatId: Number(player.id.slice(1)) - 1, value: localD20() }));
    const high = Math.max(...rolls.map(roll => roll.value)); const tiedSeatIds = rolls.filter(roll => roll.value === high).map(roll => roll.seatId);
    rounds.push({ rolls, tiedSeatIds });
    if (tiedSeatIds.length === 1) return { rounds, winnerSeatId: tiedSeatIds[0], selectedAt: Date.now(), visualSeed: crypto.getRandomValues(new Uint32Array(1))[0] };
    contenders = players.filter(player => tiedSeatIds.includes(Number(player.id.slice(1)) - 1));
  }
  throw new Error('Could not complete the d20 roll-off. Please roll again.');
}
function clearStartingRollTimers() { clearTimeout(startingRollTimer); startingRollTimers.forEach(timer => clearTimeout(timer)); startingRollTimers = []; stopPhysicalD20s(); }
function diceColorForIdentity(colors) {
  const values = normaliseIdentity(colors); if (!values.length) return '#b88a45';
  const channels = values.map(color => IDENTITY_COLORS[color].slice(1).match(/.{2}/g).map(part => Number.parseInt(part, 16)));
  const mixed = [0, 1, 2].map(channel => Math.round(channels.reduce((total, value) => total + value[channel], 0) / channels.length * .82 + 255 * .18));
  return `#${mixed.map(value => value.toString(16).padStart(2, '0')).join('')}`;
}
function renderStartingRollDice(round) {
  if (!dom.startingRollOverlays || !dom.startingRollFinalDice) return;
  dom.startingRollCanvas.dataset.diceCount = String(Math.max(1, round.contenderSeatIds?.length || round.rolls.length));
  dom.startingRollCanvas.dataset.rollComplete = 'false';
  dom.startingRollFinalDice.innerHTML = '';
  dom.startingRollOverlays.innerHTML = (round.contenderSeatIds || round.rolls.map(item => item.seatId)).map(seatId => {
    const roll = round.rolls.find(item => item.seatId === seatId); const player = state?.players.find(item => item.id === `P${seatId + 1}`);
    const name = escapeHtml(displayName(player || { id: `P${seatId + 1}` }));
    const identity = playerIdentity(player || {}); const diceColor = diceColorForIdentity(identity);
    return `<div class="dice-result-chip${roll ? ' landed' : ''}" data-seat-id="${seatId}" style="--dice-color: ${diceColor}; --dice-identity: ${identityBackground(identity) || diceColor}"><span>${name}</span><strong>${roll?.value ?? '…'}</strong></div>`;
  }).join('');
  const newest = round.rolls.at(-1);
  if (newest) { const player = state?.players.find(item => item.id === `P${newest.seatId + 1}`); dom.startingRollLive.textContent = `${displayName(player || { id: `P${newest.seatId + 1}` })} rolled ${newest.value}.`; }
}
function showStartingPlayerRoll(roll, { dialog = true } = {}) {
  if (!roll?.rounds?.length) return;
  if (dialog && !dom.startingRollDialog.open) dom.startingRollDialog.showModal();
  const round = roll.rounds.at(-1); renderStartingRollDice(round);
  const contenderSeatIds = round.contenderSeatIds || round.rolls.map(item => item.seatId);
  const complete = roll.status === 'complete' || (!roll.status && Number.isInteger(roll.winnerSeatId));
  dom.rollMyD20Button.hidden = true; dom.rollMyD20Button.disabled = false; pendingStartingRoll = null;
  if (complete) { const winner = state?.players.find(player => player.id === `P${roll.winnerSeatId + 1}`); const winningValue = round.rolls.find(item => item.seatId === roll.winnerSeatId)?.value; dom.startingRollStatus.textContent = `${displayName(winner || { id: `P${roll.winnerSeatId + 1}` })} ROLLS ${winningValue} — GOES FIRST`; render(); return; }
  const ownSeatId = Number(state?.ownerPlayerId?.slice(1)) - 1; const ownReported = round.rolls.some(item => item.seatId === ownSeatId); const key = `${roll.startedAt ?? roll.selectedAt}:${contenderSeatIds.join('-')}:${ownSeatId}`;
  if (!contenderSeatIds.includes(ownSeatId) || ownReported) { const waiting = contenderSeatIds.length - round.rolls.length; dom.startingRollStatus.textContent = `WAITING FOR ${waiting} LOCAL ROLL${waiting === 1 ? '' : 'S'}…`; return; }
  dom.rollMyD20Button.hidden = false;
  if (localStartingRollKey === key) { dom.rollMyD20Button.disabled = true; dom.startingRollStatus.textContent = 'YOUR D20 IS ROLLING…'; return; }
  pendingStartingRoll = { key, player: state?.players.find(candidate => candidate.id === state.ownerPlayerId) || {} };
  dom.startingRollStatus.textContent = roll.rounds.length > 1 ? 'TIE — ROLL AGAIN' : 'ROLL WHEN YOU ARE READY';
}
async function rollMyStartingD20() {
  const pending = pendingStartingRoll; if (!pending || localStartingRollKey === pending.key) return;
  localStartingRollKey = pending.key; pendingStartingRoll = null; dom.rollMyD20Button.disabled = true; dom.startingRollStatus.textContent = 'YOUR D20 IS ROLLING…';
  const report = async (value) => { try { await transport.reportStartingPlayerRoll(value); } catch (error) { localStartingRollKey = null; showError(error); } };
  const result = await rollPhysicalD20s({ container: dom.startingRollCanvas, dice: [{ colors: playerIdentity(pending.player), seed: crypto.getRandomValues(new Uint32Array(1))[0], startedAt: Date.now() + 120 }], onRollSettled: ({ results }) => report(results[0]) });
  if (!result.animated) report(localD20());
}
function renderCoinTossNotice() {
  if (!dom.coinTossNotice) return;
  dom.coinTossNotice.hidden = !coinTossNotice;
  if (coinTossNotice) dom.coinTossNotice.textContent = `COIN TOSS · ${coinTossLabel(coinTossNotice)}`;
}
function showCoinToss(toss, { dialog = false } = {}) {
  if (!toss?.result) return;
  const sequence = ++coinFlipSequence;
  clearTimeout(coinTossTimer); clearTimeout(coinFlipTimer);
  coinTossNotice = { ...toss, spinning: true };
  if (dialog && !dom.coinTossDialog.open) dom.coinTossDialog.showModal();
  dom.tossAgainButton.disabled = true;
  if (dom.coinTossResult) { dom.coinTossResult.textContent = 'SPINNING…'; dom.coinTossResult.classList.add('spinning'); }
  if (state) render();
  const faces = ['HEADS', 'TAILS', 'HEADS', 'TAILS', 'HEADS', 'TAILS', 'HEADS'];
  const delays = [90, 110, 140, 180, 230, 290, 370];
  const advance = index => {
    if (sequence !== coinFlipSequence) return;
    if (index >= faces.length) {
      coinTossNotice = toss;
      if (dom.coinTossResult) { dom.coinTossResult.textContent = String(toss.result).toUpperCase(); dom.coinTossResult.classList.remove('spinning'); }
      dom.tossAgainButton.disabled = false;
      coinTossTimer = setTimeout(() => { coinTossNotice = null; if (state) render(); }, 6000);
      if (state) render();
      return;
    }
    if (dom.coinTossResult) dom.coinTossResult.textContent = faces[index];
    coinFlipTimer = setTimeout(() => advance(index + 1), delays[index]);
  };
  // Hold the explicit spinning state long enough to register before the faces
  // begin alternating, then let the pauses grow toward the final reveal.
  coinFlipTimer = setTimeout(() => advance(0), 400);
}
function renderPodStrip() {
  // Larger pods keep four matched seats in the top rail. Button mode keeps the
  // remaining seats beside the counter; Dial mode places them above Custom Life.
  const rosterIds = state.lifecycle?.seatIds;
  const orderedRoster = Array.isArray(rosterIds)
    ? rosterIds.map(id => state.players.find(player => player.id === `P${id + 1}`)).filter(Boolean)
    : [];
  const rosterOnly = ['playing', 'complete', 'intermission'].includes(state.lifecycle?.status);
  const visiblePlayers = orderedRoster.length
    ? rosterOnly ? orderedRoster : [...orderedRoster, ...state.players.filter(player => !rosterIds.includes(Number(player.id.slice(1)) - 1))]
    : state.players;
  const largePod = visiblePlayers.length > 4;
  dom.podStrip.dataset.playerCount = String(visiblePlayers.length);
  dom.game.querySelector('.counter-stage').classList.toggle('has-side-seats', largePod && interfaceStyle !== 'dial');
  const seatMarkup = (player) => {
    const isWaiting = player.connectionStatus === 'waiting';
    const isOffline = player.connectionStatus === 'disconnected';
    // A claimed but offline seat retains server-authoritative counters. Show the
    // last synced life total, reserving ? only for a seat that has never joined.
    // Keep this phone's small seat tile in lockstep with the large value while
    // a batched life tap is awaiting the authoritative server response. Other
    // seats remain strictly server-confirmed.
    // Player cards remain life references in every counter mode. Commander
    // damage belongs to the selected defender and commander below, not a
    // second changing perspective across the whole card rail.
    const value = isWaiting ? '?' : player.eliminated ? '☠' : state.mode === 'commander' ? player.life : currentValue(player);
    const marker = isWaiting ? 'WAITING' : isOffline ? 'OFFLINE' : player.eliminated ? 'ELIMINATED' : player.warning ? 'WARNING' : 'CONNECTED';
    const stateClass = isWaiting ? 'waiting' : isOffline ? 'offline' : player.eliminated ? 'eliminated-state' : player.warning ? 'warning' : 'connected';
    const name = displayName(player); const tileName = `${name}${player.id === state.ownerPlayerId ? ' · YOU' : ''}`;
    const stateSymbol = isWaiting ? '○' : isOffline ? '×' : player.eliminated ? '☠' : player.warning ? '!' : '●';
    return `<button class="pod-seat ${player.id === state.ownerPlayerId ? 'is-owner' : ''} ${player.id === state.activePlayerId ? 'active' : ''} ${player.id === state.turnSeatId ? 'turn-active' : ''} ${player.eliminated ? 'eliminated' : ''} ${isOffline ? 'disconnected' : ''}" data-seat="${player.id}" type="button" aria-label="${escapeHtml(`${displayPlayer(player)}, ${marker}, ${value}. ${identityLabel(player)}`)}"${identityStyle(player)}><span class="seat-name" title="${escapeHtml(displayPlayer(player))}">${escapeHtml(tileName)}</span><span class="seat-life">${value}</span><span class="seat-state ${stateClass}" title="${marker}">${stateSymbol}<span class="sr-only">${marker}</span></span><span class="identity-rail" aria-hidden="true"></span></button>`;
  };
  dom.podStrip.innerHTML = visiblePlayers.slice(0, largePod ? 4 : visiblePlayers.length).map(seatMarkup).join('');
  dom.sideSeats.hidden = !largePod;
  dom.sideSeats.innerHTML = largePod ? visiblePlayers.slice(4).map(seatMarkup).join('') : '';
  $$('[data-seat]').forEach(button => button.addEventListener('click', () => { state.activePlayerId = button.dataset.seat; state.selectedSourceId = null; render(); }));
}
function sourceChoiceMarkup(source, player, { readOnly = false } = {}) { const value = commanderValue(player, source.id); const severity = value >= 21 ? 'lethal' : value >= 18 ? 'near' : ''; const content = `<span><strong>${escapeHtml(sourceChoiceLabel(source))}</strong><small>${escapeHtml(`${displayPlayer(player)} has taken`)}</small></span><em>${value}</em>`; return readOnly ? `<div class="source-choice ${severity}" role="listitem">${content}</div>` : `<button class="source-choice ${severity}" data-source-choice="${escapeHtml(source.id)}" type="button">${content}</button>`; }
function renderCommanderSourceDialog(player, { readOnly = false } = {}) {
  const sources = sourcesForDefender(player.id);
  dom.commanderSourceTitle.textContent = readOnly ? 'Commander damage received' : 'Choose commander';
  dom.commanderSourceDetail.textContent = `Damage received by ${displayPlayer(player)}`;
  const groups = state.players.map(owner => ({ owner, sources: sources.filter(source => source.ownerPlayerId === owner.id) })).filter(group => group.sources.length);
  const heading = readOnly ? '<h3>Recorded damage</h3>' : '<h3>Choose the commander</h3>';
  dom.commanderSourceList.innerHTML = groups.length ? `<section class="commander-source-section" ${readOnly ? 'role="list"' : ''}>${heading}${groups.map(({ owner, sources: ownerSources }) => `<div class="commander-source-group"><h4>${escapeHtml(displayPlayer(owner))}</h4>${ownerSources.map(source => sourceChoiceMarkup(source, player, { readOnly })).join('')}</div>`).join('')}</section>` : '<p class="field-help">No commander sources are available for this table.</p>';
  if (!readOnly) $$('[data-source-choice]').forEach(button => button.addEventListener('click', () => { state.selectedSourceId = button.dataset.sourceChoice; dom.commanderSourceDialog.close('selected'); render(); }));
}
function openCommanderSourceDialog(player) {
  const readOnly = arguments[1]?.readOnly === true;
  renderCommanderSourceDialog(player, { readOnly }); dom.commanderSourceDialog.showModal();
}
function renderSources(player) {
  dom.sourcePanel.hidden = state.mode !== 'commander'; if (dom.sourcePanel.hidden) return; const source = selectedSourceFor(player);
  dom.sourcePanel.classList.remove('source-panel-dense', 'source-panel-turn-clearance');
  const pairedSources = source ? sourcesForDefender(player.id).filter(candidate => candidate.ownerPlayerId === source.ownerPlayerId) : [];
  const hasPair = pairedSources.length === 2;
  const sourceLabel = source ? source.commanderName || `${sourceOwnerLabel(source)}'s commander` : '';
  dom.sourcePanel.classList.toggle('commander-source-pair', hasPair);
  dom.sourcePanel.innerHTML = source ? (hasPair ? pairedSources.map(candidate => {
    const selected = candidate.id === source.id;
    return `<button class="inline-commander-choice${selected ? ' selected' : ''}" data-inline-source-choice="${escapeHtml(candidate.id)}" type="button" aria-pressed="${selected}" aria-label="${escapeHtml(`${sourceChoiceLabel(candidate)}${selected ? ', selected. Tap to choose another commander.' : ', choose this commander.'}`)}"><strong>${escapeHtml(sourceChoiceLabel(candidate))}</strong><em><small>Damage</small>${commanderValue(player, candidate.id)}</em><b>${selected ? 'Selected · change' : 'Choose'}</b></button>`;
  }).join('') : `<button class="selected-source-button" id="changeCommanderSourceButton" type="button"><span><strong>From ${escapeHtml(sourceLabel)}</strong><small>${escapeHtml(`${sourceOwnerLabel(source)} · ${source.ownerPlayerId}`)}</small></span><small class="commander-life-note">Life adjusts automatically</small><b>Change source</b></button>`) : '<p class="field-help">No commander sources are available for this table.</p>';
  $('#changeCommanderSourceButton')?.addEventListener('click', () => openCommanderSourceDialog(player));
  $$('[data-inline-source-choice]').forEach(button => button.addEventListener('click', () => {
    if (button.dataset.inlineSourceChoice === state.selectedSourceId) openCommanderSourceDialog(player);
    else { state.selectedSourceId = button.dataset.inlineSourceChoice; render(); }
  }));
}
function counterModeLabel(mode) {
  if (mode === 'commander') return 'Cmdr';
  if (mode === 'radiation' && interfaceStyle === 'dial') return 'Rad';
  return mode.charAt(0).toUpperCase() + mode.slice(1);
}
function renderModeNav() { $$('[data-mode]').forEach(button => { const active = button.dataset.mode === state.mode; button.classList.toggle('active', active); button.setAttribute('aria-current', active ? 'page' : 'false'); const label = button.querySelector('small'); if (label) label.textContent = counterModeLabel(button.dataset.mode); }); }
function renderSeatPicker() { dom.activeSeat.innerHTML = state.players.map(player => `<option value="${player.id}">${escapeHtml(displayPlayer(player))}${player.id === state.ownerPlayerId ? ' (you)' : ''}</option>`).join(''); dom.activeSeat.value = state.activePlayerId; }
function commanderTaxPlayer() { return activePlayer(); }
function commanderTaxEnabled() { return !countersLocked(state?.lifecycle, state?.pendingFinish) && (transport.status === 'local' || transport.status === 'connected'); }
function renderCommanderTaxQuick(player, inspectingSharedSeat) {
  if (!dom.commanderTaxQuickButton) return;
  const sources = ownCommanderSources(player.id);
  const title = inspectingSharedSeat ? `View ${displayName(player)} tax` : 'My commander tax';
  const names = sources.map(source => displaySource(source)).join(' · ') || displayName(player);
  const values = sources.map(source => {
    const tax = (state.commanderCastCounts[source.id] || 0) * 2;
    return `<span class="commander-tax-quick-value"><strong>${escapeHtml(source.slot || 'A')}</strong><span>+${tax}</span></span>`;
  }).join('') || '<span class="commander-tax-quick-value"><strong>A</strong><span>+0</span></span>';
  const accessibleValues = sources.map(source => `${displaySource(source)} current tax +${(state.commanderCastCounts[source.id] || 0) * 2}`).join(', ') || 'current tax +0';
  const colors = playerIdentity(player);
  const symbols = colors.length ? `<span class="tax-colors" aria-hidden="true">${manaIdentity(colors)}</span>` : '';
  dom.commanderTaxQuickButton.innerHTML = `<span class="commander-tax-quick-title"><span>${escapeHtml(title)}</span>${symbols}</span><span class="commander-tax-quick-name">${escapeHtml(names)}</span><span class="commander-tax-quick-values">${values}</span>`;
  dom.commanderTaxQuickButton.setAttribute('aria-label', `${displayPlayer(player)} ${accessibleValues}${inspectingSharedSeat ? ', read only' : ''}. Open commander tax.`);
}
function confirmLifeChange(playerId) {
  if (lifeChange?.playerId !== playerId) return;
  const player = state?.players.find(item => item.id === playerId);
  if (player && !state.localSimulation) {
    lifeChange.to = player.life + optimisticLifeDelta;
    lifeChange.delta = lifeChange.to - lifeChange.from;
  }
  lifeChange.confirmed = optimisticLifeDelta === 0;
  render();
}
async function openPlaytestNotes() { try { const { notes } = await transport.listPlaytestNotes(); dom.playtestNotesList.innerHTML = notes.length ? notes.map(note => `<li><strong>${note.authorSeatId === transport.seatId ? 'You' : escapeHtml(displayName(state.players[note.authorSeatId]))}</strong><p>${escapeHtml(note.text)}</p></li>`).join('') : '<li>No notes yet. Add something while it is fresh.</li>'; dom.gameMenu.hidden = true; dom.playtestNotesDialog.showModal(); } catch (error) { showError(error); } }
async function openPlaytestRecap() { try { const { recap } = await transport.getPlaytestRecap(); const winner = recap.tie ? `${recap.tie.winnerSeatIds?.length ? 'Shared win' : 'Agreed tie'} · ${recap.tie.seatIds.map(id => displayName(state.players.find(player => player.id === `P${id + 1}`) || { id: `P${id + 1}` })).join(' and ')}` : recap.winner ? displayName(state.players[recap.winner.seatId]) : 'Not recorded yet'; const players = recap.players.map(player => `${escapeHtml(player.name)}${player.commanders.length ? ` · ${player.commanders.map(escapeHtml).join(' / ')}` : ''}`).join('<br>'); dom.playtestRecapContent.innerHTML = `<p><strong>Duration:</strong> ${Math.round(recap.durationMs / 60000)} min</p><p><strong>Result:</strong> ${escapeHtml(winner)}</p><p><strong>Players:</strong><br>${players || 'No claimed players'}</p><p><strong>Notes:</strong> ${recap.notes.length}</p>`; dom.gameMenu.hidden = true; dom.playtestRecapDialog.showModal(); } catch (error) { showError(error); } }
async function openSavedPlaytests() { try { const { playtests } = await transport.getSavedPlaytests(); dom.savedPlaytestsContent.innerHTML = playtests.length ? playtests.map(item => { const players = item.players.map(player => `${escapeHtml(player.name)}${player.commanders.length ? ` · ${player.commanders.map(escapeHtml).join(' / ')}` : ''}`).join('<br>'); const winner = item.tie ? `${item.tie.winnerSeatIds?.length ? 'Shared win' : 'Agreed tie'} · ${item.tie.seatIds.map(id => escapeHtml(item.players.find(player => player.seatId === id)?.name || `P${id + 1}`)).join(' and ')}` : item.winner ? escapeHtml(item.players.find(player => player.seatId === item.winner.seatId)?.name || 'Recorded winner') : 'Interrupted'; return `<section class="playtest-notes-list"><p><strong>${winner}</strong> · ${Math.round(item.durationMs / 60000)} min</p><p>${players}</p><p>${item.notes?.length || 0} note(s)</p></section>`; }).join('') : '<p>No completed or interrupted playtests are saved for this table yet.</p>'; dom.gameMenu.hidden = true; dom.savedPlaytestsDialog.showModal(); } catch (error) { showError(error); } }
function canReturnToSetup() { return Boolean(state?.localSimulation || transport.seatId === state?.hostSeatId); }
function currentJoinAttempt(attempt) {
  return joinSubmitAttempt === attempt && joinSetupRevision === attempt.navigation
    && $('#podCode').value.trim().toUpperCase() === attempt.code && dom.joinSeatView?.hidden !== true;
}
function showUnconfirmedJoin(code) {
  if ($('#podCode').value.trim().toUpperCase() !== code) return;
  joinSeatRecovery = { code, reason: 'unconfirmed' };
  const status = $('#joinSeatStatus');
  status.hidden = false; $('#joinSeatRetryButton').hidden = true;
  status.textContent = 'Your join could not yet be confirmed. Your details are kept. Check with the host before trying again.';
  dom.joinSeat.innerHTML = '<option value="">Join confirmation pending</option>'; dom.joinSeat.disabled = true;
  showJoinStep(2); showView(dom.joinSeatView); renderJoinSeatClaim(); status.focus();
}
async function recoverJoinSeatChoice(attempt, reason, takenSeat, snapshot) {
  if (!currentJoinAttempt(attempt)) return;
  joinSeatRecovery = { code: attempt.code, reason, takenSeat };
  const status = $('#joinSeatStatus'); const retry = $('#joinSeatRetryButton');
  const prefix = reason === 'taken' ? `${takenSeat} was taken. Your details are kept.` : 'Your details are kept.';
  status.hidden = false; retry.hidden = false;
  dom.joinSeat.innerHTML = '<option value="">Choose another seat</option>'; dom.joinSeat.disabled = true;
  status.textContent = `${prefix} Checking available seats…`;
  showJoinStep(2); renderJoinSeatClaim();
  try {
    if (!snapshot) snapshot = (await transport.inspectRoom(attempt.code)).snapshot;
    if (!currentJoinAttempt(attempt)) return;
    const started = ['playing', 'complete'].includes(snapshot.lifecycle?.status) || (!snapshot.lifecycle && snapshot.turn?.gameStarted);
    const available = started ? [] : snapshot.seats.filter(seat => !seat.claimed);
    dom.joinSeat.innerHTML = '<option value="">Choose another seat</option>' + available.map(seat => `<option value="P${seat.seatId + 1}">P${seat.seatId + 1}</option>`).join('');
    dom.joinSeat.disabled = available.length === 0;
    status.textContent = started ? `${prefix} This game has started. Wait for the next-game setup.`
      : available.length ? `${prefix} Choose an open seat, then confirm to join with these details.`
        : `${prefix} This table is full. Ask the host before joining.`;
    renderJoinSeatClaim();
    (available.length ? dom.joinSeat : status).focus();
  } catch {
    if (currentJoinAttempt(attempt)) { status.textContent = `${prefix} Could not refresh available seats. Try Refresh seats.`; status.focus(); }
  }
}
async function retryJoinSeatChoice() {
  const recovery = joinSeatRecovery;
  if (!recovery || recovery.reason === 'unconfirmed' || joinSubmitAttempt
      || recovery.code !== $('#podCode').value.trim().toUpperCase() || dom.joinSeatView.hidden) return;
  const attempt = { code: recovery.code, navigation: joinSetupRevision, sent: false }; joinSubmitAttempt = attempt;
  try { await recoverJoinSeatChoice(attempt, recovery.reason, recovery.takenSeat); }
  finally { if (joinSubmitAttempt === attempt) { joinSubmitAttempt = null; renderJoinSeatClaim(); } }
}
async function submitJoinForm(event) {
  event.preventDefault();
  if (joinSubmitAttempt) return;
  const code = $('#podCode').value.trim().toUpperCase(); const ownerPlayerId = dom.joinSeat.value;
  const replacingSeat = joinSeatRecovery?.code === code;
  if (uncertainJoinTables.has(code)) { showUnconfirmedJoin(code); return; }
  if (!/^P[1-8]$/.test(ownerPlayerId) || dom.joinSeat.disabled) {
    if (joinSeatRecovery?.code === code) {
      if (!dom.joinSeat.disabled) $('#joinSeatStatus').textContent = 'Choose an available seat before confirming. Your details are kept.';
      (dom.joinSeat.disabled ? $('#joinSeatStatus') : dom.joinSeat).focus();
    }
    else showError(new Error('Wait for this table’s open seats to load, then choose one.'));
    return;
  }
  const form = new FormData(event.currentTarget); const seatId = Number(ownerPlayerId.slice(1)) - 1;
  const commanderCount = joinGameFormat === 'commander' ? Number(form.get('joinCommanderCount')) : 1;
  const commanderNames = joinGameFormat === 'commander' ? commanderNamesFromForm(form, commanderCount) : [''];
  const commanderColors = joinGameFormat === 'commander' ? commanderColorsFromFields(dom.joinCommanderNames, commanderCount) : [[]];
  const ownerName = String(form.get('name') || '').trim() || ownerPlayerId;
  const attempt = { code, navigation: joinSetupRevision, sent: false }; joinSubmitAttempt = attempt;
  $('#joinForm button[type="submit"]').disabled = true; renderJoinSeatClaim();
  const lease = currentPersonalAccess(), group = competitionHub.seatBindingIntent(code);
  let association;
  try {
    const { snapshot } = await transport.inspectRoom(code);
    if (!currentJoinAttempt(attempt)) return;
    const reclaim = !replacingSeat && snapshot.seats[seatId]?.claimed && transport.hasStoredReclaimToken(code, seatId);
    if (!reclaim && (['playing', 'complete'].includes(snapshot.lifecycle?.status) || (!snapshot.lifecycle && snapshot.turn?.gameStarted))) {
      await recoverJoinSeatChoice(attempt, 'started', ownerPlayerId, snapshot); return;
    }
    if (!snapshot.seats[seatId] || (snapshot.seats[seatId].claimed && !reclaim)) {
      await recoverJoinSeatChoice(attempt, 'taken', ownerPlayerId, snapshot); return;
    }
    // An explicit group link requires current account authority. An ordinary
    // seat can use the observed pair without waiting for a token refresh.
    let accountToken = reclaim || group?.guest ? null : lease.session?.token;
    if (!reclaim && group?.pending && !group.guest) {
      if (lease.status !== 'authorized') throw accountRecoveryError();
      accountToken = await personalAccountToken(lease);
    }
    if (!currentJoinAttempt(attempt)) return;
    if (uncertainJoinTables.has(code)) { showUnconfirmedJoin(code); return; }
    const accountTokenAtClaim = () => {
      if (!currentJoinAttempt(attempt)) throw accountRecoveryError('ACCOUNT_RECOVERY_STALE');
      const authorized = Boolean(accountToken && isPersonalLeaseCurrent(lease));
      const binding = competitionHub.seatBindingIntent(code);
      if (!reclaim && (group?.pending !== binding?.pending || group?.scopeId !== binding?.scopeId || group?.guest !== binding?.guest
        || (binding?.pending && !binding.guest && !authorized))) throw accountRecoveryError();
      if (!reclaim && !group?.guest) {
        association = { code, seatId, sessionEpoch: transport.sessionEpoch, sentLease: authorized || lease.status === 'guest' ? lease : null };
        pendingSeatAssociation = association;
      }
      attempt.sent = true;
      uncertainJoinTables.set(code, attempt);
      return authorized ? accountToken : null;
    };
    const result = await transport.claimRoom({ code, seatId, name: ownerName, commanderCount, commanderNames, commanderColors, accountTokenAtClaim, reclaimOnly: reclaim, newSeatOnly: replacingSeat });
    if (result?.ignored) return;
    if (!result?.snapshot) throw new Error('Join response was not confirmed');
    if (uncertainJoinTables.get(code) === attempt) uncertainJoinTables.delete(code);
    attempt.sent = false;
    if (association && pendingSeatAssociation === association && !result.competitionWarning && seatClaimAccountCurrent(association.sentLease)) pendingSeatAssociation = null;
    joinSeatRecovery = null; showSharedGame(result.snapshot);
    if (association && pendingSeatAssociation === association) {
      association.sentLease = null; association.retryClaim = Boolean(result.competitionWarning); renderSeatAccountAssociation();
    }
    if (result.competitionWarning) showError(new Error(result.competitionWarning));
  } catch (error) {
    if (association && pendingSeatAssociation === association) pendingSeatAssociation = null;
    // A definitive rejection resolves this Table's attempt even after navigation.
    if (attempt.sent && error.status >= 400 && error.status < 500) {
      if (uncertainJoinTables.get(code) === attempt) uncertainJoinTables.delete(code);
      attempt.sent = false;
    }
    if (!currentJoinAttempt(attempt)) return;
    if (error.status === 403 && error.code === 'SEAT_RESERVED') { attempt.sent = false; await recoverJoinSeatChoice(attempt, 'taken', ownerPlayerId); }
    else if (error.status === 409 && error.code === 'GAME_IN_PROGRESS') { attempt.sent = false; await recoverJoinSeatChoice(attempt, 'started', ownerPlayerId); }
    else if (uncertainJoinTables.get(code) === attempt) showUnconfirmedJoin(code);
    else showError(error);
  } finally {
    if (joinSubmitAttempt === attempt) { joinSubmitAttempt = null; $('#joinForm button[type="submit"]').disabled = false; renderJoinSeatClaim(); }
  }
}
function renderJoinSeatClaim() {
  if (!dom.joinSeatClaim) return;
  const seat = dom.joinSeat.value;
  dom.joinSeatClaim.textContent = /^P[1-8]$/.test(seat)
    ? `This phone will control only ${seat}. Everyone else can view its confirmed state, but cannot change its counters.`
    : 'Choose an open seat to see what this phone will control.';
  const recovering = joinSeatRecovery?.code === $('#podCode').value.trim().toUpperCase();
  $('#joinStepTwoNext').textContent = recovering ? 'Join this seat' : 'Next: your name';
  $('#joinStepTwoNext').disabled = Boolean(joinSubmitAttempt) || Boolean(recovering && (dom.joinSeat.disabled || !/^P[1-8]$/.test(seat)));
  $('#joinSeatRetryButton').disabled = Boolean(joinSubmitAttempt);
}
async function refreshJoinSeats() {
  competitionHub.clearPending();
  const code = $('#podCode').value.trim().toUpperCase();
  if (code.length !== 6) {
    dom.joinCodeStatus.textContent = 'Enter the six-character table code.';
    return false;
  }
  if (uncertainJoinTables.has(code)) { showUnconfirmedJoin(code); return false; }
  joinSeatRecovery = null; $('#joinSeatStatus').hidden = true; $('#joinSeatRetryButton').hidden = true;
  dom.joinCodeStatus.textContent = 'Checking table…';
  let attemptedSavedSeat = false;
  try {
    const { snapshot } = await transport.inspectRoom(code);
    if ($('#podCode').value.trim().toUpperCase() !== code) return;
    if (uncertainJoinTables.has(code)) return false;
    const reclaimableSeats = snapshot.seats.filter(seat => seat.claimed && transport.hasStoredReclaimToken(code, seat.seatId));
    // A reclaim token is this phone's proof of ownership. Rejoining should not
    // look like a new setup: the server keeps the existing name and commander.
    if (reclaimableSeats.length === 1) {
      const seat = reclaimableSeats[0];
      attemptedSavedSeat = true;
      dom.joinCodeStatus.textContent = `Rejoining ${seat.name || `P${seat.seatId + 1}`}…`;
      const result = await transport.claimRoom({ code, seatId: seat.seatId, name: seat.name, commanderCount: seat.commanderCount, commanderNames: seat.commanderNames, commanderColors: seat.commanderColors });
      if (result?.snapshot) { showSharedGame(result.snapshot); return true; }
    }
    const availableSeats = snapshot.seats.filter(seat => !seat.claimed || transport.hasStoredReclaimToken(code, seat.seatId));
    const openSeatCount = snapshot.seats.filter(seat => !seat.claimed).length;
    dom.joinSeat.innerHTML = availableSeats.length
      ? availableSeats.map(seat => `<option value="P${seat.seatId + 1}">${seat.claimed ? `Reclaim P${seat.seatId + 1}` : `P${seat.seatId + 1}`}</option>`).join('')
      : '<option value="">No open seats</option>';
    dom.joinSeat.disabled = availableSeats.length === 0;
    dom.joinName.placeholder = dom.joinSeat.value || 'No open seat';
    renderJoinSeatClaim();
    dom.joinCodeStatus.textContent = availableSeats.length ? `${openSeatCount ? `${openSeatCount} open seat${openSeatCount === 1 ? '' : 's'} available.` : 'This pod is full.'}${reclaimableSeats.length ? ' Choose which saved seat to reclaim.' : ''}` : 'This pod has no open seats.';
    if (availableSeats.length) { joinGameFormat = snapshot.config.gameFormat || 'commander'; updateFormatSetup(); void loadSetupDecks(); showJoinStep(2); showView(dom.joinSeatView); }
    return availableSeats.length > 0;
  } catch {
    if ($('#podCode').value.trim().toUpperCase() === code) {
      if (uncertainJoinTables.has(code)) return false;
      dom.joinSeat.innerHTML = '<option value="">Table not available</option>';
      dom.joinSeat.disabled = true;
      dom.joinCodeStatus.textContent = attemptedSavedSeat ? 'Your saved seat could not be rejoined. Try again.' : 'Table not found. Check the code and try again.';
    }
    return false;
  }
}
function renderCommanderTaxDialog() {
  if (!state || !dom.commanderTaxDetail || !dom.commanderTaxList) return;
  const player = commanderTaxPlayer(); const canEdit = state.localSimulation || player.id === state.ownerPlayerId; const enabled = canEdit && commanderTaxEnabled(); const sources = ownCommanderSources(player.id);
  const playerLabel = displayPlayer(player);
  dom.commanderTaxDetail.hidden = canEdit && !state.localSimulation;
  dom.commanderTaxDetail.textContent = state.localSimulation
    ? `SIMULATED · ${playerLabel}`
    : canEdit ? '' : `${playerLabel} · Read only`;
  dom.commanderTaxList.innerHTML = sources.map(source => {
    const count = state.commanderCastCounts[source.id] || 0; const nextTax = count * 2;
    const actions = canEdit ? `<div class="commander-tax-actions"><button class="commander-tax-cast" data-commander-cast="${source.id}" type="button" ${enabled ? '' : 'disabled'}>Cast from command zone</button><button class="commander-tax-undo" data-commander-undo="${source.id}" type="button" ${enabled && count > 0 ? '' : 'disabled'}>Undo cast</button></div>` : '';
    const label = displaySource(source); return `<section class="commander-tax-row" aria-label="${escapeHtml(label)} commander tax"><strong class="commander-tax-card-name">${escapeHtml(source.commanderName || label)}</strong><div class="commander-tax-summary"><span>Cast count: ${count}</span><span class="commander-tax-next">Next tax +${nextTax}</span></div>${actions}</section>`;
  }).join('') || '<p class="field-help">No commanders are configured for this seat.</p>';
  $$('[data-commander-cast]').forEach(button => button.addEventListener('click', () => updateCommanderCastCount(button.dataset.commanderCast, 1)));
  $$('[data-commander-undo]').forEach(button => button.addEventListener('click', () => updateCommanderCastCount(button.dataset.commanderUndo, -1)));
}
async function adjust(delta) {
  if (!state || countersLocked(state.lifecycle, state.pendingFinish) || !(transport.status === 'local' || transport.status === 'connected')) return; const player = activePlayer(); if (!state.localSimulation && player.id !== state.ownerPlayerId) return; const source = state.mode === 'commander' ? selectedSourceFor(player) : null; if (state.mode === 'commander' && !source) return;
  const target = state.mode === 'commander' ? 'commanderDamage' : state.mode;
  const previous = currentValue(player);
  const next = state.mode === 'life' ? player.life + delta : Math.max(0, previous + delta);
  // Commander damage is real combat damage: record it against the selected
  // source and apply the exact inverse change to the defender's life total.
  const commanderDelta = state.mode === 'commander' ? next - previous : 0;
  const lifeDelta = state.mode === 'commander' ? -commanderDelta : state.mode === 'life' ? delta : 0;
  const lifeBefore = player.life; const lifeAfter = lifeBefore + lifeDelta;
  if (state.mode === 'commander' && commanderDelta === 0) return;
  if (transport.status === 'local') {
    const before = captureLocalElimination(player);
    if (state.mode === 'commander') { player.commanderDamage[source.id] = next; player.life += lifeDelta; }
    else player[target] = next;
    evaluatePlayer(player); rememberLocalElimination(state, player.id, before);
    if (lifeDelta) showLifeChange(player.id, lifeDelta, lifeBefore, lifeAfter);
    render(); return;
  }
  if (state.mode === 'life') {
    optimisticLifeDelta += delta;
    lifeBatcher.add(delta);
    showLifeChange(player.id, delta, previous, previous + delta);
    return;
  }
  $$('[data-delta]').forEach(button => { button.disabled = true; });
  try {
    const result = await transport.adjust({ counter: target, delta, ...(state.mode === 'commander' ? { commanderSourceId: source.id } : {}) });
    if (lifeDelta && !result.blocked && !result.ignored && !result.locked) showLifeChange(player.id, lifeDelta, lifeBefore, lifeAfter);
  } catch (error) {
    if (error.status) showTableActionError(error.message);
    else if (await reconcileTableWriteError(error)) showError(error);
  }
}
function remapLocalDamage(previousSources, nextSources) {
  const oldId = new Map(previousSources.map(source => [`${source.ownerPlayerId}:${source.slot || 'A'}`, source.id]));
  state.players.forEach(player => { const prior = player.commanderDamage; player.commanderDamage = Object.fromEntries(nextSources.map(source => [source.id, prior[oldId.get(`${source.ownerPlayerId}:${source.slot || 'A'}`)] || 0])); });
}
function remapLocalCastCounts(previousSources, nextSources) {
  const oldId = new Map(previousSources.map(source => [`${source.ownerPlayerId}:${source.slot || 'A'}`, source.id]));
  state.commanderCastCounts = Object.fromEntries(nextSources.map(source => [source.id, state.commanderCastCounts[oldId.get(`${source.ownerPlayerId}:${source.slot || 'A'}`)] || 0]));
}
function setLocalCommanderSetup(player, count, names, colors) {
  const previousSources = state.commanderSources;
  player.commanderCount = count; player.commanderNames = names; player.commanderColors = colors;
  state.commanderSources = sourcesFromPlayers(state.players);
  remapLocalDamage(previousSources,state.commanderSources); remapLocalCastCounts(previousSources,state.commanderSources);
  state.selectedSourceId = null; render();
}
async function updateCommanderSetup(count, names, colors, { ownerOnly = false } = {}) {
  const player = state.localSimulation && !ownerOnly ? activePlayer() : state.players.find(item => item.id === state.ownerPlayerId);
  if (transport.status === 'local') { setLocalCommanderSetup(player,count,names,colors); return true; }
  try { const result = await transport.setCommanderSetup(count, names, colors); if (result.conflict) showError(new Error('The table changed first. The latest commander setup is shown.')); return !result.conflict && !result.blocked && !result.ignored; } catch (error) { showError(error); return false; }
}
function confirmedCommanderDeck() {
  try {
    const record = JSON.parse(sessionStorage.getItem('fivefold-arc:confirmed-commander-deck'));
    const seatId = transport.seatId, player = state?.players.find(item => item.id === state.ownerPlayerId);
    const signature = JSON.stringify([player?.commanderCount, player?.commanderNames, player?.commanderColors]);
    return record && !state?.localSimulation && Number.isInteger(seatId) && player?.id === `P${seatId + 1}`
      && record.roomCode === state.podCode && record.seatId === seatId && record.commanderSignature === signature
      && typeof record.deckId === 'string' && typeof record.previousDeckId === 'string'
      && (record.excludedGameId === null || typeof record.excludedGameId === 'string') ? record : null;
  } catch { return null; }
}
function selectedDeckForGame(gameKey) {
  const record = confirmedCommanderDeck();
  return record ? (record.excludedGameId && record.excludedGameId === gameKey ? record.previousDeckId : record.deckId) : selectedDeckId;
}
function rememberCommanderDeck(deckId, { nextGame = false } = {}) {
  const seatId = transport.seatId, player = state?.players.find(item => item.id === state.ownerPlayerId);
  const excludedGameId = nextGame ? victoryKey(state?.gameResult) : null;
  let previousDeckId = selectedDeckId;
  try {
    const previous = JSON.parse(sessionStorage.getItem('fivefold-arc:confirmed-commander-deck'));
    // A confirmed edit changes the signature; retain the original game's deck
    // through subsequent edits of this same owner's next-game setup.
    if (nextGame && excludedGameId && previous?.roomCode === state.podCode && previous.seatId === seatId
      && previous.excludedGameId === excludedGameId && typeof previous.previousDeckId === 'string') previousDeckId = previous.previousDeckId;
    if (!state?.localSimulation && Number.isInteger(seatId) && player?.id === `P${seatId + 1}`) {
      sessionStorage.setItem('fivefold-arc:confirmed-commander-deck', JSON.stringify({
        roomCode: state.podCode, seatId,
        commanderSignature: JSON.stringify([player.commanderCount, player.commanderNames, player.commanderColors]),
        deckId, excludedGameId, previousDeckId,
      }));
    }
  } catch { /* Optional browser storage must not prevent a confirmed save. */ }
  selectedDeckId = deckId;
  try { sessionStorage.setItem('fivefold-arc:selected-deck', deckId); } catch { /* Optional browser storage. */ }
}
function myIntermissionSeat() {
  const seatId = state?.localSimulation ? Number(String(state.ownerPlayerId).slice(1)) - 1 : transport.seatId;
  return state?.lifecycle?.status === 'intermission' && state.lifecycle.seatIds.includes(seatId) ? seatId : null;
}
function commanderSetupContextMatches(draft) {
  if (!draft || !state || draft.roomCode !== state.podCode || draft.sessionEpoch !== transport.sessionEpoch || draft.profileEpoch !== awardProfileEpoch) return false;
  const seatId = state.localSimulation ? Number(String(state.ownerPlayerId).slice(1)) - 1 : transport.seatId;
  return draft.seatId === seatId && (!draft.nextGame || (myIntermissionSeat() === seatId && draft.gameKey === victoryKey(state.gameResult)));
}
function showCommanderSetupError(message = '') {
  dom.commanderSetupStatus.textContent = message;
  dom.commanderSetupStatus.hidden = !message;
}
function openCommanderSetup({ nextGame = false } = {}) {
  const confirmedDeck = confirmedCommanderDeck();
  if (confirmedDeck) selectedDeckId = confirmedDeck.deckId;
  const player = state.localSimulation && !nextGame ? activePlayer() : state.players.find(item => item.id === state.ownerPlayerId);
  commanderSetupDraft = { nextGame, roomCode: state.podCode, seatId: state.localSimulation ? Number(String(state.ownerPlayerId).slice(1)) - 1 : transport.seatId, sessionEpoch: transport.sessionEpoch, profileEpoch: awardProfileEpoch, gameKey: victoryKey(state.gameResult), saving: false, writing: false, revision: 0 };
  dom.gameMenu.hidden = true;
  dom.commanderCountDialog.classList.toggle('next-game-setup', nextGame);
  dom.commanderSetupEyebrow.hidden = !nextGame;
  dom.commanderSetupTitle.textContent = nextGame ? 'Deck & commander' : 'My commander setup';
  dom.commanderCountDetail.textContent = nextGame ? 'Save your changes, then tap I’m ready at the table.' : state.localSimulation ? `Local simulation: change ${displayName(player)}'s commander details.` : 'Change your commander names and color identity for this table. Your current game and seat stay in place.';
  dom.saveCommanderCountButton.textContent = nextGame ? 'Save changes' : 'Update this pod';
  dom.saveCommanderCountButton.disabled = false;
  showCommanderSetupError();
  commanderDecks = [];
  dom.commanderDeckField.hidden = true;
  dom.commanderDeck.innerHTML = `<option value="">Enter commanders manually</option>${selectedDeckId ? `<option value="${escapeHtml(selectedDeckId)}">Current deck</option>` : ''}`;
  dom.commanderDeck.value = selectedDeckId;
  $(`input[name="gameCommanderCount"][value="${player.commanderCount}"]`).checked = true;
  dom.gameCommanderNames.replaceChildren();
  renderCommanderNameFields(dom.gameCommanderNames, player.commanderCount, player.commanderNames, player.commanderColors);
  dom.commanderCountDialog.showModal();
  void loadCommanderDecks(commanderSetupDraft);
}
async function openNextGameSetup() {
  const seatId = myIntermissionSeat();
  if (seatId === null || pendingNextGameSetup || (!state.localSimulation && transport.status !== 'connected')) return;
  const roomCode = state.podCode, epoch = transport.sessionEpoch;
  pendingNextGameSetup = true;
  renderTurnFlow();
  try {
    if (state.lifecycle.readySeatIds.includes(seatId)) {
      if (state.localSimulation) state.lifecycle.readySeatIds = state.lifecycle.readySeatIds.filter(id => id !== seatId);
      else {
        const result = await transport.setNextGameReady(false);
        if (result.ignored) return;
        if (result.blocked || result.conflict) { showTableActionError(result.blocked ? 'Reconnect before changing your setup.' : 'The table changed first. Review it and try again.'); return; }
      }
    }
    if (state?.podCode !== roomCode || transport.sessionEpoch !== epoch || myIntermissionSeat() !== seatId || state.lifecycle.readySeatIds.includes(seatId)) return;
    openCommanderSetup({ nextGame: true });
  } catch (error) { showTableRequestError(error); }
  finally { pendingNextGameSetup = false; renderTurnFlow(); }
}
function selectCommanderDeck(event) {
  if (!commanderSetupDraft) return;
  commanderSetupDraft.revision++;
  const deck = commanderDecks.find(item => item.deckId === event.currentTarget.value);
  const commanderNames = deck?.commanderNames?.length ? deck.commanderNames : [deck?.commanderName].filter(Boolean);
  if (!commanderNames.length) return;
  const identities = savedDeckCommanderColors(deck, commanderNames.length);
  $(`input[name="gameCommanderCount"][value="${commanderNames.length}"]`).checked = true;
  dom.gameCommanderNames.replaceChildren();
  renderCommanderNameFields(dom.gameCommanderNames, commanderNames.length, commanderNames, identities);
}
function markCommanderSetupManual() {
  if (!commanderSetupDraft) return;
  commanderSetupDraft.revision++;
  dom.commanderDeck.value = '';
}
async function saveCommanderSetupDraft(event) {
  if (event.submitter?.value !== 'confirm') return;
  event.preventDefault();
  const draft = commanderSetupDraft;
  if (!draft || draft.saving || !commanderSetupContextMatches(draft)) return;
  const count = Number(new FormData(dom.commanderCountForm).get('gameCommanderCount'));
  const revision = draft.revision;
  const saveLabel = dom.saveCommanderCountButton.textContent;
  let controls = [];
  draft.saving = true;
  dom.saveCommanderCountButton.disabled = true;
  showCommanderSetupError();
  try {
    const { colors, unresolved } = await confirmUnresolvedCommanderDetails(dom.gameCommanderNames, count, () => commanderSetupDraft === draft && commanderSetupContextMatches(draft) && draft.revision === revision);
    if (commanderSetupDraft !== draft || !commanderSetupContextMatches(draft)) return;
    if (draft.revision !== revision) { showCommanderSetupError('Your setup changed while checking card details. Save again.'); return; }
    if (unresolved.length) { dom.saveCommanderCountButton.textContent = draft.nextGame ? 'Save without colors' : 'Update without colors'; return; }
    const names = commanderNamesFromForm(new FormData(dom.commanderCountForm), count);
    const deckId = dom.commanderDeck.value || '';
    controls = [...dom.commanderCountForm.querySelectorAll('input, select, button')].map(control => [control, control.disabled]);
    controls.forEach(([control]) => { control.disabled = true; });
    draft.writing = true;
    dom.saveCommanderCountButton.textContent = draft.nextGame ? 'Saving changes…' : 'Updating…';
    dom.commanderCountDialog.setAttribute('closedby', 'none');
    const result = draft.nextGame && !state.localSimulation ? await transport.setNextGameCommanderSetup(count, names, colors) : await updateCommanderSetup(count, names, colors, { ownerOnly: draft.nextGame });
    if (commanderSetupDraft !== draft || !commanderSetupContextMatches(draft)) return;
    if (result === false || result?.conflict || result?.blocked || result?.ignored) { showCommanderSetupError('Changes were not saved. Check your connection and try again.'); return; }
    rememberCommanderDeck(deckId, { nextGame: draft.nextGame });
    dom.commanderCountDialog.close('confirm');
  } catch (error) {
    if (commanderSetupDraft === draft && commanderSetupContextMatches(draft)) showCommanderSetupError(error.message || 'Changes were not saved. Try again.');
  } finally {
    draft.saving = false; draft.writing = false;
    controls.forEach(([control, disabled]) => { control.disabled = disabled; });
    if (commanderSetupDraft === draft) { dom.commanderCountDialog.removeAttribute('closedby'); dom.saveCommanderCountButton.disabled = false; if (['Saving changes…', 'Updating…'].includes(dom.saveCommanderCountButton.textContent)) dom.saveCommanderCountButton.textContent = saveLabel; }
  }
}
async function updateCommanderCastCount(sourceId, delta) {
  if (!commanderTaxEnabled()) return;
  const player = commanderTaxPlayer(); if (!state.localSimulation && player.id !== state.ownerPlayerId) return; if (!ownCommanderSources(player.id).some(source => source.id === sourceId)) return;
  const next = Math.max(0, (state.commanderCastCounts[sourceId] || 0) + delta);
  if (transport.status === 'local') { state.commanderCastCounts[sourceId] = next; render(); return; }
  $$('[data-commander-cast], [data-commander-undo]').forEach(button => { button.disabled = true; });
  try { const result = await transport.setCommanderCastCount(sourceId, next); if (result.conflict) showError(new Error('The table changed first. The latest cast counts are shown; please make your change again.')); }
  catch (error) { if (error.status || await reconcileTableWriteError(error)) showError(error); }
  finally { renderCommanderTaxDialog(); }
}
async function resetGame() {
  pendingStartingSeatId = null;
  if (transport.status === 'local') { const sources = state.commanderSources; const preservedCueMode = cueMode(state.turn); const previousStarterSeatId = Number.isInteger(state.turn.startingPlayerSeatId) ? state.turn.startingPlayerSeatId : state.turn.activeSeatId; const claimedPlayers = state.players.filter(player => player.connectionStatus !== 'waiting'); const startIndex = claimedPlayers.findIndex(player => Number(player.id.slice(1)) - 1 === previousStarterSeatId); const nextStartingSeatId = Number(claimedPlayers[(Math.max(startIndex, -1) + 1) % claimedPlayers.length]?.id.slice(1)) - 1 || 0; state.players = state.players.map(player => ({ ...playerTemplate(Number(player.id.slice(1)), state.startingLife, player.commanderCount, sources, player.commanderNames, player.commanderColors), name: player.name, commanderCount: player.commanderCount, commanderNames: player.commanderNames, commanderColors: player.commanderColors })); state.commanderCastCounts = blankDamage(sources); state.lastCoinToss = null; state.lastGameWinnerSeatId = Number.isInteger(state.gameResult?.winnerSeatId) ? state.gameResult.winnerSeatId : null; state.gameResult = null; state.pendingFinish = null; state.turn = { activeSeatId: nextStartingSeatId, gameStarted: false, gameStartedAt: null, turnStartedAt: null, turnNumber: 0, roundEndsAt: null, startingPlayerSeatId: nextStartingSeatId, startingPlayerRoll: null, lastHandoff: null, trackingEnabled: true, cueMode: preservedCueMode, pausedAt: null }; state.turnSeatId = `P${nextStartingSeatId + 1}`; coinTossNotice = null; clearTimeout(coinTossTimer); clearTimeout(coinFlipTimer); clearStartingRollTimers(); state.selectedSourceId = null; render(); return; }
  try { const result = await transport.reset(); if (result.conflict) showError(new Error('The table changed first. The latest totals are shown; confirm reset again if it is still needed.')); else { coinTossNotice = null; clearTimeout(coinTossTimer); clearTimeout(coinFlipTimer); render(); } } catch (error) { showError(error); }
}
async function handoffTurn() {
  const actingSeatId = state?.localSimulation ? state.activePlayerId : state?.ownerPlayerId;
  if (!state || !state.turn.gameStarted || state.turn.trackingEnabled === false || state.turn.pausedAt || state.turnSeatId !== actingSeatId || !(transport.status === 'local' || transport.status === 'connected')) return;
  if (transport.status === 'local') {
    state.players.forEach(evaluatePlayer); const fromSeatId = Number(state.turnSeatId.slice(1)) - 1;
    const tablePlayers = (state.lifecycle?.seatIds || state.players.map(player => Number(player.id.slice(1)) - 1)).map(id => state.players.find(player => player.id === `P${id + 1}`)).filter(player => player && player.connectionStatus !== 'waiting');
    const living = tablePlayers.filter(player => !player.eliminated); const sequence = living.length ? living : tablePlayers; const currentIndex = sequence.findIndex(player => player.id === state.turnSeatId); const toSeatId = Number(sequence[(currentIndex + 1) % sequence.length].id.slice(1)) - 1; const handedOffAt = Date.now();
    const turnLengthMs = Math.max(0, handedOffAt - state.turn.turnStartedAt); state.turn = { ...state.turn, activeSeatId: toSeatId, turnStartedAt: handedOffAt, turnNumber: (state.turn.turnNumber || 1) + (toSeatId === state.turn.startingPlayerSeatId ? 1 : 0), lastHandoff: { fromSeatId, toSeatId, handedOffAt, turnLengthMs } }; state.turnSeatId = `P${toSeatId + 1}`; state.activePlayerId = state.turnSeatId; showTurnHandoff(); render(); return;
  }
  dom.endTurnButton.disabled = true;
  try { const result = await transport.handoffTurn(); if (result.conflict) showError(new Error('The table changed first. The latest turn is shown.')); }
  catch (error) { showError(error); } finally { if (state) render(); }
}
async function chooseStartingPlayer(startingSeatId = undefined) {
  if (!state || state.turn.gameStarted) return;
  if (startingSeatId !== undefined) pendingStartingSeatId = startingSeatId;
  else pendingStartingSeatId = null;
  if (state.localSimulation) {
    const roll = startingSeatId === undefined ? createLocalStartingPlayerRoll(state.players) : null;
    const seatId = roll ? roll.winnerSeatId : startingSeatId;
    state.turn = { ...state.turn, activeSeatId: seatId, startingPlayerSeatId: seatId, startingPlayerRoll: roll }; state.turnSeatId = `P${seatId + 1}`;
    if (roll) { lastStartingRollKey = startingPlayerRollKey(roll); showStartingPlayerRoll(roll); } else render(); return;
  }
  try { const result = await transport.chooseStartingPlayer(startingSeatId); if (result.conflict) showError(new Error('The table changed first. The latest lobby is shown.')); } catch (error) { showError(error); }
}
async function startGame({ baseVersion } = {}) {
  if (!state || state.turn.gameStarted) return;
  if (state.localSimulation) {
    const startedAt = Date.now(); const startingPlayerSeatId = state.turn.startingPlayerSeatId ?? state.turn.activeSeatId;
    state.turn = { ...state.turn, gameStarted: true, activeSeatId: startingPlayerSeatId, startingPlayerSeatId, gameStartedAt: startedAt, turnStartedAt: startedAt, turnNumber: 1, roundEndsAt: state.roundLimitMinutes ? startedAt + state.roundLimitMinutes * 60000 : null, lastHandoff: null }; state.lifecycle = { ...state.lifecycle, status: 'playing', readySeatIds: [] }; state.gameResult = null; state.pendingFinish = null; state.turnSeatId = `P${startingPlayerSeatId + 1}`; state.activePlayerId = state.turnSeatId; render(); return;
  }
  const startingNextGame = state.lifecycle?.status === 'intermission';
  const requestRoom = state.podCode, requestEpoch = transport.sessionEpoch;
  if (gameStartRequest?.roomCode === requestRoom && gameStartRequest.epoch === requestEpoch) return;
  const request = { roomCode: requestRoom, epoch: requestEpoch };
  gameStartRequest = request;
  const currentTable = () => state?.podCode === requestRoom && transport.sessionEpoch === requestEpoch;
  renderTurnFlow();
  try {
    const requireCurrentBinding = await competitionHub.beforeStart();
    if (!currentTable() || state.turn.gameStarted || (startingNextGame && state.lifecycle?.status !== 'intermission')) return;
    requireCurrentBinding?.();
    const result = await transport.startGame({ baseVersion });
    if (!currentTable()) return;
    if (result.conflict) {
      if (startingNextGame) showTableActionError('The table changed first. Check the next-game roster.');
      else showError(new Error('The table changed first. The latest lobby is shown.'));
    }
  } catch (error) {
    if (!currentTable() || error.isCurrentGroup?.() === false) return;
    if (startingNextGame) showTableRequestError(error);
    else showError(error);
  } finally {
    if (gameStartRequest === request) gameStartRequest = null;
    if (currentTable()) renderTurnFlow();
  }
}
async function undoTurnHandoff() {
  const handoff = state?.turn?.lastHandoff; const actingSeatId = state?.localSimulation ? state.activePlayerId : state?.ownerPlayerId; if (!handoff || actingSeatId !== `P${handoff.fromSeatId + 1}`) return;
  if (transport.status === 'local') { state.turn = { ...state.turn, activeSeatId: handoff.fromSeatId, turnStartedAt: handoff.handedOffAt, turnNumber: Math.max(1, (state.turn.turnNumber || 1) - (handoff.toSeatId === state.turn.startingPlayerSeatId ? 1 : 0)), lastHandoff: null }; state.turnSeatId = `P${handoff.fromSeatId + 1}`; state.activePlayerId = state.turnSeatId; render(); return; }
  try { const result = await transport.undoTurnHandoff(); if (result.conflict) showError(new Error('The handoff undo window has closed. The latest turn is shown.')); }
  catch (error) { showError(error); }
}
function openResetDialog({ nextGame = false } = {}) {
  dom.resetTitle.textContent = nextGame ? 'Start next game?' : 'Reset this game?';
  dom.resetDetail.textContent = nextGame ? 'Counters and elimination markers return to zero. Your Table, seats, and commander setup stay the same.' : 'Life returns to the starting total. All other counters and elimination markers return to zero. Table setup stays the same.';
  dom.confirmResetButton.textContent = nextGame ? 'Start next game' : 'Reset game';
  dom.resetDialog.showModal();
}
async function toggleTurnTracking() {
  if (!state || state.pendingFinish || (!state.localSimulation && transport.seatId !== state.hostSeatId)) return;
  dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false');
  const enabled = state.turn.trackingEnabled === false;
  if (transport.status === 'local') { state.turn = { ...state.turn, trackingEnabled: enabled, pausedAt: null, turnStartedAt: enabled && state.turn.gameStarted ? Date.now() : state.turn.turnStartedAt, lastHandoff: null }; render(); return; }
  try { const result = await transport.setTurnTracking(enabled); if (result.conflict) showError(new Error('The table changed first. The latest turn settings are shown.')); } catch (error) { showError(error); }
}
function openTurnCueDialog() {
  if (!state || (!state.localSimulation && transport.seatId !== state.hostSeatId)) return;
  dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false');
  $(`input[name="cueMode"][value="${cueMode()}"]`).checked = true;
  dom.turnCueDialog.showModal();
}
function openTurnSoundDialog() { dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false'); dom.turnSoundChoice.value = turnSound(); dom.turnSoundVolume.value = String(turnSoundVolume()); dom.turnSoundVolumeValue.value = `${turnSoundVolume()}%`; dom.turnSoundDialog.showModal(); }
async function setTurnCue(mode) {
  if (!['off', 'sound', 'vibrate', 'both'].includes(mode)) return;
  if (transport.status === 'local') { state.turn = { ...state.turn, cueMode: mode }; render(); return true; }
  try { const result = await transport.setTurnCues(mode); if (result.conflict) { showError(new Error('The table changed first. The latest turn settings are shown.')); return false; } return true; } catch (error) { showError(error); return false; }
}
async function toggleTurnPause() {
  if (!state || state.turn.trackingEnabled === false || (!state.localSimulation && transport.seatId !== state.hostSeatId)) return;
  dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false');
  const paused = !state.turn.pausedAt;
  if (transport.status === 'local') { const now = Date.now(); const pausedFor = !paused && state.turn.pausedAt ? now - state.turn.pausedAt : 0; state.turn = { ...state.turn, pausedAt: paused ? now : null, turnStartedAt: pausedFor ? state.turn.turnStartedAt + pausedFor : state.turn.turnStartedAt, gameStartedAt: pausedFor ? state.turn.gameStartedAt + pausedFor : state.turn.gameStartedAt, roundEndsAt: pausedFor && state.turn.roundEndsAt ? state.turn.roundEndsAt + pausedFor : state.turn.roundEndsAt }; render(); return; }
  try { const result = await transport.setTurnPaused(paused); if (result.conflict) showError(new Error('The table changed first. The latest timer state is shown.')); } catch (error) { showError(error); }
}
function renderWinnerChoice() {
  const tied = winnerCondition.value === 'agreed_tie';
  const players = remainingTiePlayers();
  pendingTieSeatIds = tied ? players.map(player => Number(player.id.slice(1)) - 1) : null;
  dom.winnerSeat.closest('label').hidden = tied;
  dom.winnerReason.closest('label').hidden = tied;
  dom.tieDetail.hidden = !tied;
  dom.tieDetail.textContent = tied ? `${players.map(displayName).join(' and ')} must both agree. ${(state.lifecycle?.seatIds?.length || 0) > 2 ? 'This game started with more than two players, so both receive a win.' : 'This game started with two players, so no wins are awarded.'}` : '';
  dom.confirmWinnerButton.textContent = tied ? 'Record tie' : 'Celebrate winner';
  dom.confirmWinnerButton.disabled = tied && !canRecordTie();
}
function openDeclareWinner() {
  if (!state || (!state.localSimulation && transport.seatId !== state.hostSeatId)) return;
  dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false');
  dom.winnerSeat.innerHTML = state.players.filter(player => player.connectionStatus !== 'waiting').map(player => `<option value="${Number(player.id.slice(1)) - 1}">${escapeHtml(displayPlayer(player))}</option>`).join('');
  winnerCondition.value = 'alternate_win'; dom.winnerReason.value = '';
  dom.tieOption.disabled = !canRecordTie();
  $('#tieAvailability').hidden = state.localSimulation || state.protocolVersion === 3;
  renderWinnerChoice();
  dom.declareWinnerDialog.showModal();
}
async function beginIntermission(gameKey) {
  if (!gameKey || gameKey !== victoryKey(state?.gameResult) || state.lifecycle?.status === 'intermission') return;
  if (state.localSimulation) { const previousSeatIds = [...state.lifecycle.seatIds]; const previousStarterSeatId = state.turn.startingPlayerSeatId ?? state.turn.activeSeatId; state.lifecycle = { status: 'intermission', seatIds: previousSeatIds.filter(id => state.players.some(player => player.id === `P${id + 1}` && player.connectionStatus !== 'waiting')), readySeatIds: [], nextGameStarter: { previousStarterSeatId, previousSeatIds, overrideSeatId: null } }; state.turn = { ...state.turn, gameStarted: false }; refreshLocalNextGameStarter(); showTableView(); render(); return; }
  if (state.lifecycle?.status !== 'complete' || transport.seatId !== state.hostSeatId) return;
  const podCode = state.podCode;
  const requestKey = podCode + ':' + gameKey;
  if (pendingIntermissionKey === requestKey) return;
  pendingIntermissionKey = requestKey;
  try {
    const result = await transport.beginIntermission();
    if (result.conflict && state?.podCode === podCode && state.lifecycle?.status === 'complete' && victoryKey(state.gameResult) === gameKey) {
      showTableActionError('The table changed first. The latest game state is shown.');
    }
  } catch (error) {
    showTableRequestError(error);
  } finally {
    if (pendingIntermissionKey === requestKey) pendingIntermissionKey = null;
  }
}
async function setNextGameReady() {
  if (commanderSetupDraft?.nextGame || pendingNextGameSetup) return;
  const ownSeatId = state?.localSimulation ? Number(String(state.ownerPlayerId).slice(1)) - 1 : transport.seatId;
  const ready = !(state?.lifecycle?.readySeatIds || []).includes(ownSeatId);
  if (!ready) { await openNextGameSetup(); return; }
  if (state?.localSimulation) { state.lifecycle.readySeatIds = ready ? [...state.lifecycle.readySeatIds, ownSeatId] : state.lifecycle.readySeatIds.filter(id => id !== ownSeatId); render(); return; }
  try {
    const result = await transport.setNextGameReady(ready);
    if (result.conflict) showTableActionError('The table changed first. Check the next-game roster.');
  } catch (error) { showTableRequestError(error); }
}
async function skipNextGameSeat(seatId) {
  if (state?.localSimulation) { state.lifecycle.seatIds = state.lifecycle.seatIds.filter(id => id !== seatId); state.lifecycle.readySeatIds = state.lifecycle.readySeatIds.filter(id => id !== seatId); refreshLocalNextGameStarter(); render(); return; }
  try {
    const result = await transport.skipNextGameSeat(seatId);
    if (result.conflict) showTableActionError('The table changed first. Check the next-game roster.');
  } catch (error) { showTableRequestError(error); }
}
async function moveNextGameSeat(seatId, direction) {
  const order = [...(state?.lifecycle?.seatIds || [])]; const index = order.indexOf(seatId); const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= order.length) return;
  [order[index], order[nextIndex]] = [order[nextIndex], order[index]];
  if (state?.localSimulation) { state.lifecycle.seatIds = order; refreshLocalNextGameStarter(); render(); return; }
  try {
    const result = await transport.reorderNextGameSeats(order);
    if (result.conflict) showTableActionError('The table changed first. Check the next-game seating order.');
  } catch (error) { showTableRequestError(error); }
}
const adjustTableOrderButton = $('#adjustTableOrderButton'), tableOrderDialog = $('#tableOrderDialog'), tableOrderRoster = $('#tableOrderRoster'), tableOrderStatus = $('#tableOrderStatus'), saveTableOrderButton = $('#saveTableOrderButton'), cancelTableOrderButton = $('#cancelTableOrderButton');
dom.tableOrderDialog = tableOrderDialog;
let tableOrderDraft = null;
let tableOrderSaving = false;
function canAdjustTableOrder() {
  return Boolean(state?.turn?.gameStarted && state.lifecycle?.status === 'playing' && !state.gameResult && !state.pendingFinish && (state.localSimulation || transport.seatId === state.hostSeatId));
}
function syncTableOrderControls() {
  adjustTableOrderButton.hidden = !canAdjustTableOrder();
  adjustTableOrderButton.disabled = tableOrderSaving || (!state?.localSimulation && transport.status !== 'connected');
  if (tableOrderDialog.open && !canAdjustTableOrder()) tableOrderDialog.close();
}
function renderTableOrderDraft() {
  if (!tableOrderDraft) return;
  if (!tableOrderRoster.children.length) tableOrderRoster.innerHTML = tableOrderDraft.seatIds.map(id => {
    const player = state.players.find(player => player.id === `P${id + 1}`);
    const label = escapeHtml(displayPlayer(player || { id: `P${id + 1}` }));
    return `<li data-order-seat="${id}"><strong>${label}</strong><span><button type="button" class="secondary-action" data-order-move="-1" aria-label="Move ${label} earlier">↑</button><button type="button" class="secondary-action" data-order-move="1" aria-label="Move ${label} later">↓</button></span></li>`;
  }).join('');
  tableOrderDraft.seatIds.forEach((id, index) => {
    const row = tableOrderRoster.querySelector(`[data-order-seat="${id}"]`);
    if (tableOrderRoster.moveBefore) tableOrderRoster.moveBefore(row, null); else tableOrderRoster.append(row);
    row.querySelector('[data-order-move="-1"]').disabled = tableOrderSaving || index === 0;
    row.querySelector('[data-order-move="1"]').disabled = tableOrderSaving || index === tableOrderDraft.seatIds.length - 1;
  });
}
function openTableOrder() {
  if (!canAdjustTableOrder() || tableOrderSaving) return;
  tableOrderDraft = { seatIds: [...state.lifecycle.seatIds], code: state.podCode, startedAt: state.turn.gameStartedAt };
  tableOrderRoster.innerHTML = ''; tableOrderStatus.textContent = '';
  closeGameMenu(); dom.moreButton.focus(); renderTableOrderDraft(); tableOrderDialog.showModal();
}
function moveTableOrderSeat(seatId, direction) {
  if (!tableOrderDraft || tableOrderSaving || ![-1, 1].includes(direction)) return;
  const order = tableOrderDraft.seatIds, index = order.indexOf(seatId), next = index + direction;
  if (index < 0 || next < 0 || next >= order.length) return;
  [order[index], order[next]] = [order[next], order[index]];
  renderTableOrderDraft(); tableOrderStatus.textContent = 'Order changed. Choose Save order to apply.';
}
async function saveTableOrder() {
  if (!tableOrderDraft || tableOrderSaving) return;
  if (!canAdjustTableOrder() || tableOrderDraft.code !== state.podCode || tableOrderDraft.startedAt !== state.turn.gameStartedAt) {
    tableOrderStatus.textContent = 'The game changed. Close this window and reopen Adjust table order.'; return;
  }
  tableOrderSaving = true; saveTableOrderButton.disabled = true; cancelTableOrderButton.disabled = true;
  tableOrderDialog.closedBy = 'none';
  saveTableOrderButton.textContent = 'Saving…'; tableOrderStatus.textContent = 'Saving table order…'; renderTableOrderDraft();
  try {
    if (state.localSimulation) { state.lifecycle.seatIds = [...tableOrderDraft.seatIds]; state.lifecycle.seatOrderConfirmed = true; render(); }
    else {
      const result = await transport.reorderNextGameSeats([...tableOrderDraft.seatIds]);
      if (result.conflict || result.blocked || result.ignored) {
        tableOrderStatus.textContent = 'The table changed or disconnected. Review the order and try Save again.';
        if (!tableOrderDialog.open) showError(new Error(tableOrderStatus.textContent));
        return;
      }
    }
    tableOrderDraft = null; tableOrderDialog.close();
  } catch (error) {
    tableOrderStatus.textContent = error?.message || 'The order could not be saved. Try again.';
    if (!tableOrderDialog.open) showError(error);
  } finally {
    tableOrderSaving = false; saveTableOrderButton.disabled = false; cancelTableOrderButton.disabled = false;
    tableOrderDialog.closedBy = 'closerequest';
    saveTableOrderButton.textContent = 'Save order'; renderTableOrderDraft();
  }
}
adjustTableOrderButton.addEventListener('click', openTableOrder);
saveTableOrderButton.addEventListener('click', () => void saveTableOrder());
tableOrderRoster.addEventListener('click', event => {
  const button = event.target.closest('[data-order-move]'); if (!button) return;
  const row = button.closest('[data-order-seat]'); moveTableOrderSeat(Number(row.dataset.orderSeat), Number(button.dataset.orderMove));
  (button.disabled ? row.querySelector('[data-order-move]:not(:disabled)') : button)?.focus();
});
tableOrderDialog.addEventListener('close', () => { if (!tableOrderSaving) tableOrderDraft = null; });
tableOrderDialog.addEventListener('cancel', event => { if (tableOrderSaving) event.preventDefault(); });

function refreshLocalNextGameStarter(overrideSeatId = state.lifecycle.nextGameStarter?.overrideSeatId ?? null) {
  const policy = nextGameStarterPolicy({ ...state.lifecycle.nextGameStarter, seatIds: state.lifecycle.seatIds, overrideSeatId });
  state.lifecycle.nextGameStarter = policy;
  state.turn = { ...state.turn, activeSeatId: policy.selectedSeatId, startingPlayerSeatId: policy.selectedSeatId, startingPlayerRoll: null };
  state.turnSeatId = `P${policy.selectedSeatId + 1}`;
}
function nextGameRosterKey() { return JSON.stringify(state?.lifecycle?.seatIds || []); }
function nextGameConfirmationMatches(context) {
  return Boolean(context && state?.lifecycle?.status === 'intermission' && (state.localSimulation || transport.seatId === state.hostSeatId)
    && context.roomCode === state.podCode && context.sessionEpoch === transport.sessionEpoch
    && context.rosterKey === nextGameRosterKey() && context.starterSeatId === state.turn.startingPlayerSeatId && context.version === state.version);
}
function renderNextGameConfirmation({ notice = '' } = {}) {
  if (state?.lifecycle?.status !== 'intermission' || (!state.localSimulation && transport.seatId !== state.hostSeatId)) return;
  const rosterIds = state.lifecycle.seatIds || [];
  const players = rosterIds.map(id => state.players.find(player => player.id === `P${id + 1}`)).filter(Boolean);
  const policy = state.lifecycle.nextGameStarter;
  const defaultSeatId = policy?.defaultSeatId ?? state.turn.startingPlayerSeatId;
  const defaultPlayer = state.players.find(player => player.id === `P${defaultSeatId + 1}`);
  dom.nextGameConfirmDetail.textContent = `${players.length} players at this table.`;
  dom.nextGameConfirmRoster.innerHTML = players.map(player => `<li>${escapeHtml(tablePositionLabel(player))} · ${escapeHtml(displayName(player))}</li>`).join('');
  dom.nextGameStarter.innerHTML = `<option value="default">Default · ${escapeHtml(displayName(defaultPlayer))}</option>${rosterIds.map(id => `<option value="${id}">${escapeHtml(displayName(state.players.find(player => player.id === `P${id + 1}`)))} · P${id + 1}</option>`).join('')}`;
  dom.nextGameStarter.value = Number.isInteger(policy?.overrideSeatId) ? String(policy.overrideSeatId) : 'default';
  const busy = nextGameStarterPending || nextGameStartPending;
  const everyoneReady = rosterIds.length >= 2 && rosterIds.every(id => state.lifecycle.readySeatIds.includes(id));
  dom.nextGameStarter.disabled = busy || (!state.localSimulation && transport.status !== 'connected');
  dom.confirmNextGameStart.disabled = busy || !everyoneReady || (!state.localSimulation && transport.status !== 'connected');
  dom.cancelNextGameStartButton.disabled = nextGameStartPending;
  if (nextGameStartPending) dom.nextGameConfirmDialog.setAttribute('closedby', 'none');
  else dom.nextGameConfirmDialog.removeAttribute('closedby');
  dom.confirmNextGameStart.textContent = nextGameStartPending ? 'Starting…' : `Start with ${players.length} players`;
  const previousPlayer = rosterIds.includes(policy?.previousStarterSeatId) && !policy?.departedSeatIds?.includes(policy.previousStarterSeatId) ? state.players.find(player => player.id === `P${policy.previousStarterSeatId + 1}`) : null;
  dom.nextGameStarterHelp.textContent = notice || (nextGameStarterPending ? 'Updating first player…' : Number.isInteger(policy?.overrideSeatId) ? `Host choice. Default: ${displayName(defaultPlayer)}.` : previousPlayer ? `Next in table order after ${displayName(previousPlayer)}. Change if needed.` : 'Next remaining player from the last game’s order. Change if needed.');
  nextGameConfirmation = { roomCode: state.podCode, sessionEpoch: transport.sessionEpoch, rosterKey: nextGameRosterKey(), starterSeatId: state.turn.startingPlayerSeatId, version: state.version };
}
async function confirmNextGameStart() {
  if (!state?.lifecycle || state.lifecycle.status !== 'intermission') return;
  const roomCode = state.podCode, epoch = transport.sessionEpoch;
  if (!state.localSimulation) {
    try {
      const result = await transport.refreshRoom();
      if (result.ignored) return;
    } catch (error) { showTableRequestError(error); return; }
  }
  if (state?.lifecycle?.status !== 'intermission' || state.podCode !== roomCode || transport.sessionEpoch !== epoch || (!state.localSimulation && transport.seatId !== state.hostSeatId)) return;
  const rosterIds = state.lifecycle.seatIds || [];
  const readyIds = state.lifecycle.readySeatIds || [];
  if (rosterIds.length < 2 || !rosterIds.every(id => readyIds.includes(id))) return showTableActionError('Review the next-game roster: every listed player must be ready before starting.');
  renderNextGameConfirmation();
  dom.nextGameConfirmDialog.showModal();
}
async function chooseNextGameStarter() {
  if (nextGameStarterPending || nextGameStartPending || state?.lifecycle?.status !== 'intermission' || (!state.localSimulation && (transport.seatId !== state.hostSeatId || transport.status !== 'connected'))) return;
  const value = dom.nextGameStarter.value, useDefault = value === 'default';
  const seatId = useDefault ? undefined : Number(value);
  if (!useDefault && (!Number.isInteger(seatId) || !state.lifecycle.seatIds.includes(seatId))) return;
  const roomCode = state.podCode, epoch = transport.sessionEpoch;
  nextGameStarterPending = true;
  dom.nextGameStarter.disabled = true; dom.confirmNextGameStart.disabled = true;
  dom.nextGameStarterHelp.textContent = 'Updating first player…';
  let notice = '';
  try {
    if (state.localSimulation) { refreshLocalNextGameStarter(useDefault ? null : seatId); render(); }
    else {
      const result = await transport.chooseStartingPlayer(seatId, { useDefault });
      if (result.conflict || result.blocked || result.ignored) notice = 'First player was not changed. Review the current selection and try again.';
    }
  } catch (error) { notice = error.message || 'First player was not changed. Try again.'; }
  finally {
    nextGameStarterPending = false;
    if (state?.podCode === roomCode && transport.sessionEpoch === epoch && dom.nextGameConfirmDialog.open && state.lifecycle?.status === 'intermission') renderNextGameConfirmation({ notice });
  }
}
async function submitNextGameStart(event) {
  if (event.submitter?.value !== 'confirm') return;
  event.preventDefault();
  if (nextGameStarterPending || nextGameStartPending) return;
  const context = nextGameConfirmation;
  const rosterIds = state?.lifecycle?.seatIds || [], readyIds = state?.lifecycle?.readySeatIds || [];
  if (!nextGameConfirmationMatches(context) || (!state.localSimulation && transport.status !== 'connected') || rosterIds.length < 2 || !rosterIds.includes(context?.starterSeatId) || !rosterIds.every(id => readyIds.includes(id))) {
    dom.nextGameConfirmDialog.close('stale');
    showTableActionError('The table changed. Review the players and first player before starting.');
    return;
  }
  nextGameStartPending = true;
  renderNextGameConfirmation();
  try {
    await startGame({ baseVersion: context.version });
    if (state?.lifecycle?.status === 'playing') dom.nextGameConfirmDialog.close('confirm');
  } finally {
    nextGameStartPending = false;
    if (dom.nextGameConfirmDialog.open && state?.lifecycle?.status === 'intermission') renderNextGameConfirmation();
  }
}
function ownPlayer() { return state?.localSimulation ? activePlayer() : state?.players.find(player => player.id === state?.ownerPlayerId); }
function openEditPlayerName() {
  const player = ownPlayer(); if (!player) return;
  closeGameMenu(); dom.editPlayerName.value = player.name || '';
  dom.editPlayerNameDialog.showModal(); dom.editPlayerName.focus();
}
async function updatePlayerName() {
  const name = dom.editPlayerName.value.trim(); const player = ownPlayer();
  if (!name || !player) return;
  try {
    if (state.localSimulation) { player.name = name; render(); }
    else {
      const result = await transport.mutate({ name });
      if (result.conflict) showError(new Error('The table changed first. The latest game state is shown.'));
    }
    dom.editPlayerNameDialog.close('confirm');
  } catch (error) { showError(error); }
}
function openEliminatePlayer() {
  if (!state) return;
  const living = state.players.filter(player => player.connectionStatus !== 'waiting' && !player.eliminated);
  if (living.length < 2) return;
  closeGameMenu();
  dom.eliminatePlayerSeat.innerHTML = living.map(player => `<option value="${Number(player.id.slice(1)) - 1}">${escapeHtml(displayPlayer(player))}</option>`).join('');
  dom.eliminatePlayerReason.value = 'milled_out'; dom.eliminatePlayerDetail.value = '';
  dom.eliminatePlayerDialog.showModal();
}
async function eliminatePlayer() {
  const targetSeatId = Number(dom.eliminatePlayerSeat.value); const reason = dom.eliminatePlayerReason.value; const detail = dom.eliminatePlayerDetail.value.trim();
  if (!Number.isInteger(targetSeatId)) return;
  try {
    if (state.localSimulation) {
      const player = state.players[targetSeatId];
      if (!player || player.eliminated) return;
      const before = captureLocalElimination(player); player.alternateElimination = { reason, detail: detail || null }; state.players.forEach(evaluatePlayer); rememberLocalElimination(state, player.id, before); render();
    } else {
      const result = await transport.eliminatePlayer(targetSeatId, reason, detail);
      if (result.conflict) showError(new Error('The table changed first. The latest game state is shown.'));
    }
    dom.eliminatePlayerDialog.close('confirm');
  } catch (error) { showError(error); }
}
async function declareWinner() {
  if (winnerCondition.value === 'agreed_tie') return declareTie();
  const form = new FormData(dom.declareWinnerForm); const winnerSeatId = Number(form.get('winnerSeat')); const winCondition = String(form.get('winnerCondition') || 'other_declared'); const declarationDetail = String(form.get('winnerReason') || '').trim();
  if (!Number.isInteger(winnerSeatId) || !state.players[winnerSeatId]) return;
  if (state.localSimulation) { state.gameResult = { winnerSeatId, reason: 'declared_winner', winCondition, declarationDetail: declarationDetail || null, decidedAt: Date.now() }; dom.declareWinnerDialog.close('confirm'); render(); return; }
  try { const result = await transport.declareWinner(winnerSeatId, declarationDetail, winCondition); if (result.conflict) showError(new Error('The table changed first. The latest game state is shown.')); else if (!result.blocked && !result.ignored) dom.declareWinnerDialog.close('confirm'); }
  catch (error) { showError(error); }
}
async function declareTie() {
  if (dom.confirmWinnerButton.disabled) return;
  const tiedSeatIds = remainingTiePlayers().map(player => Number(player.id.slice(1)) - 1);
  if (!canRecordTie() || !pendingTieSeatIds || pendingTieSeatIds.join(',') !== tiedSeatIds.join(',')) {
    showError(new Error('The remaining players changed. Reopen Declare winner to check the result.'));
    return;
  }
  dom.confirmWinnerButton.disabled = true;
  try {
    if (state.localSimulation) {
      state.gameResult = { winnerSeatId: null, winnerSeatIds: state.lifecycle.seatIds.length > 2 ? tiedSeatIds : [], reason: 'agreed_tie', tiedSeatIds, decidedAt: Date.now() };
      state.lifecycle = { ...state.lifecycle, status: 'complete' };
      dom.declareWinnerDialog.close('confirm'); render(); return;
    }
    const result = await transport.declareTie();
    if (result.conflict) throw new Error('The table changed first. Check the remaining players before recording a tie.');
    if (result.blocked) throw new Error('Reconnect before recording a tie.');
    if (!result.ignored) dom.declareWinnerDialog.close('confirm');
  } catch (error) { showError(error); }
  finally { dom.confirmWinnerButton.disabled = false; }
}
function showTurnHandoff() {
  dom.turnBanner.classList.remove('handoff'); void dom.turnBanner.offsetWidth; dom.turnBanner.classList.add('handoff');
  if (state.localSimulation || state.turnSeatId === state.ownerPlayerId) playTurnCue();
}
async function tossCoin({ dialog = true } = {}) {
  if (!(transport.status === 'local' || transport.status === 'connected')) return;
  let toss;
  if (transport.status === 'local') {
    const result = crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? 'tails' : 'heads';
    toss = { result, tossedBySeatId: Number(activePlayer().id.slice(1)) - 1, tossedAt: Date.now() };
    state.lastCoinToss = toss;
    showCoinToss(toss, { dialog });
  } else {
    try {
      const previousKey = coinTossKey(state?.lastCoinToss);
      coinTossDialogRequested = dialog;
      const response = await transport.tossCoin();
      if (response.blocked || response.ignored) return;
      toss = response.snapshot.lastCoinToss;
      // The synchronous snapshot event normally starts the animation. This
      // fallback covers transports that return before the event arrives.
      if (coinTossKey(state?.lastCoinToss) === previousKey) showCoinToss(toss, { dialog });
    } catch (error) { if (error.status || await reconcileTableWriteError(error)) showError(error); return; }
  }
}
function closeGameOverlays() { [dom.radiationDialog, dom.editPlayerNameDialog, dom.resetDialog, dom.connectionDialog, dom.tableActionDialog, dom.leaveTableDialog, dom.coinTossDialog, dom.startingRollDialog, dom.turnCueDialog, dom.turnSoundDialog, dom.customLifeDialog, dom.commanderSourceDialog, dom.commanderCountDialog, dom.commanderTaxDialog, dom.victoryDialog, dom.achievementDialog, dom.declareWinnerDialog, dom.eliminatePlayerDialog, dom.playtestNotesDialog, dom.playtestRecapDialog, dom.savedPlaytestsDialog, dom.cardCameraDialog, dom.joinQrScannerDialog].forEach(dialog => { if (dialog?.open) dialog.close(); }); }

let cardLookupGeneration = 0;
async function openCardCamera() {
  cardLookupGeneration++;
  dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false');
  dom.cardLookupStatus.textContent = ''; dom.cardLookupResult.hidden = true; dom.cardLookupResult.replaceChildren(); dom.cardCameraDialog.showModal(); dom.firstCardTitle.focus();
}
function renderCardLookup(card) {
  const retrieved = new Date(card.retrievedAt).toLocaleString();
  const manaText = text => escapeHtml(text).replace(/\{([WUBRGC])\}/g, (_, code) => manaSymbol(code));
  const faces = card.faces?.length ? `<details><summary>Show card faces</summary>${card.faces.map(face => `<p><strong>${escapeHtml(face.name)}</strong>${face.typeLine ? ` · ${escapeHtml(face.typeLine)}` : ''}<br>${escapeHtml(face.oracleText || 'No Oracle rules text is listed for this face.').replace(/\n/g, '<br>')}</p>`).join('')}</details>` : '';
  return `<article><h3>${escapeHtml(card.name)}</h3><p>${manaText([card.manaCost, card.typeLine].filter(Boolean).join(' · '))}</p>${card.oracleText ? `<p class="card-oracle-text">${manaText(card.oracleText).replace(/\n/g, '<br>')}</p>` : '<p>No Oracle rules text is listed for this card.</p>'}${faces}${card.rulings?.length ? `<details><summary>Show published rulings (${card.rulings.length})</summary><ul class="card-rulings">${card.rulings.map(ruling => `<li><p>${escapeHtml(ruling.comment)}</p><small>${escapeHtml(ruling.source)} · ${escapeHtml(ruling.publishedAt)}</small></li>`).join('')}</ul></details>` : '<p class="field-help">No published rulings were returned for this card.</p>'}<p class="field-help">Card data from ${card.scryfallUrl ? `<a href="${escapeHtml(card.scryfallUrl)}" target="_blank" rel="noreferrer">Scryfall</a>` : 'Scryfall'}; retrieved ${escapeHtml(retrieved)}. ${card.gathererUrl ? `<a href="${escapeHtml(card.gathererUrl)}" target="_blank" rel="noreferrer">Check official Gatherer</a>` : 'Use official Gatherer for rules confirmation.'} <a href="https://magic.wizards.com/en/rules" target="_blank" rel="noreferrer">Comprehensive Rules</a></p></article>`;
}
function renderInteractionAdvice(advice, first, second) { return `<section class="interaction-advice"><h3>Best-effort rules explanation</h3><p class="field-help"><strong>Result:</strong> ${escapeHtml(advice.result)}</p><p class="field-help"><strong>Assumptions:</strong> ${escapeHtml(advice.assumptions)}</p><p><strong>How it works:</strong></p><ol>${advice.steps.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ol><p><strong>Why:</strong> ${escapeHtml(advice.why)}</p><p class="field-help">${escapeHtml(advice.limitations)}</p><p class="field-help">To clarify: ${escapeHtml(advice.questions.join(' '))}</p><p class="field-help"><strong>Sources:</strong> ${first.gathererUrl ? `<a href="${escapeHtml(first.gathererUrl)}" target="_blank" rel="noreferrer">${escapeHtml(first.name)} on Gatherer</a>` : escapeHtml(first.name)}${second.gathererUrl ? ` · <a href="${escapeHtml(second.gathererUrl)}" target="_blank" rel="noreferrer">${escapeHtml(second.name)} on Gatherer</a>` : ` · ${escapeHtml(second.name)}`} · <a href="https://magic.wizards.com/en/rules" target="_blank" rel="noreferrer">Comprehensive Rules</a></p></section>`; }
function renderCommunityCombos(result) {
  const retrieved = new Date(result.retrievedAt).toLocaleString();
  if (result.unavailable) return `<section class="interaction-advice"><h3>Known-combo check</h3><p class="field-help">The Commander Spellbook check is temporarily unavailable. The Oracle-text check is still shown below.</p></section>`;
  if (!result.combos?.length) return `<section class="interaction-advice"><h3>Established-interaction lookup</h3><p class="field-help">No established interaction was found in the Commander Spellbook database. That does not prove the cards have no interaction. A clearly labeled best-effort explanation follows.</p><p class="field-help">Community catalogue checked ${escapeHtml(retrieved)}: <a href="${escapeHtml(result.sourceUrl)}" target="_blank" rel="noreferrer">Commander Spellbook</a>.</p></section>`;
  return `<section class="interaction-advice"><h3>Known-combo check</h3>${result.combos.map(combo => `<article class="known-combo"><p><strong>Result: ${escapeHtml(combo.result.join(', ') || 'Documented interaction')}</strong></p><p>${escapeHtml(combo.description).replace(/\n/g, '<br>')}</p>${combo.prerequisites.length ? `<p class="field-help"><strong>Conditions:</strong> ${escapeHtml(combo.prerequisites.join(' '))}</p>` : ''}<p class="field-help">Community-maintained combo entry, not an official ruling: <a href="${escapeHtml(combo.sourceUrl)}" target="_blank" rel="noreferrer">View source</a>.</p></article>`).join('')}<p class="field-help">Checked ${escapeHtml(retrieved)} via <a href="${escapeHtml(result.sourceUrl)}" target="_blank" rel="noreferrer">Commander Spellbook</a>. Verify the listed conditions against the current game state.</p></section>`;
}
async function lookupCardTitles() {
  const firstName = dom.firstCardTitle.value.trim(); const secondName = dom.secondCardTitle.value.trim(); const situation = dom.interactionSituation.value.trim();
  const generation = ++cardLookupGeneration;
  const currentLookup = () => generation === cardLookupGeneration && dom.cardCameraDialog.open
    && firstName === dom.firstCardTitle.value.trim() && secondName === dom.secondCardTitle.value.trim()
    && situation === dom.interactionSituation.value.trim();
  dom.cardLookupResult.hidden = true; dom.cardLookupResult.replaceChildren();
  if (!firstName) { dom.firstCardTitle.focus(); return; }
  dom.cardLookupStatus.textContent = 'Loading current Oracle text…';
  try {
    const [first, second] = await Promise.all([lookupCard(firstName), secondName ? lookupCard(secondName) : null]);
    if (!currentLookup()) return;
    const comboResult = second ? await lookupCardInteraction(first.name, second.name).catch(() => ({ unavailable: true, combos: [], retrievedAt: new Date().toISOString() })) : null;
    if (!currentLookup()) return;
    const noEstablishedInteraction = second && !comboResult.unavailable && !comboResult.combos?.length;
    dom.firstCardTitle.value = first.name; if (second) dom.secondCardTitle.value = second.name;
    dom.cardLookupResult.innerHTML = `${renderCardLookup(first)}${second ? renderCardLookup(second) + renderCommunityCombos(comboResult) + (noEstablishedInteraction ? renderInteractionAdvice(createInteractionAdvice(first, second, situation), first, second) : '') : ''}`;
    dom.cardLookupResult.hidden = false;
    dom.cardLookupStatus.textContent = second ? (noEstablishedInteraction ? 'Current Oracle text and rulings are shown. No established database interaction was found, so a best-effort explanation is included.' : 'Current Oracle text, published rulings, and established interaction results are shown.') : 'Current Oracle text and published rulings are shown.';
  } catch (error) { if (currentLookup()) dom.cardLookupStatus.textContent = error.message; }
}
function returnToSetup() {
  if (!canReturnToSetup()) return;
  closeGameOverlays(); clearTimeout(coinTossTimer); clearTimeout(coinFlipTimer); clearStartingRollTimers(); clearInterval(turnTicker); lifeBatcher.clear(); optimisticLifeDelta = 0; dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false'); showView(dom.create); state = null; transport.clearSession();
  if (!setupDecks.length) void loadSetupDecks();
}
function renderConnection(status = transport.status) {
  if (status !== 'connected' && optimisticLifeDelta) { lifeBatcher.clear(); optimisticLifeDelta = 0; }
  const presentation = connectionPresentation({ status });
  if (presentation.showOffline || status === 'local') {
    // Initial setup is not a reconnect: a false Synced notice would take
    // space from the dial, then resize it again when the notice disappears.
    awaitingConfirmedResync = presentation.showOffline && Boolean(state && !state.localSimulation);
    if (awaitingConfirmedResync) competitionHub.clearRequestActivity();
    clearTimeout(syncBannerTimer); dom.syncBanner.hidden = true;
  }
  dom.connectionButton.dataset.state = status; dom.connectionText.textContent = presentation.label; dom.disconnectBanner.hidden = !presentation.showOffline;
  // The lobby is the single source for sharing a table code. This optional
  // status dialog reports connection health only, so it does not interrupt
  // the host's invite task with duplicate room information.
  dom.connectionDetail.textContent = presentation.detail;
}
function saveLocal() { if (appearancePreviewMode || !state || !state.localSimulation) return; try { localStorage.setItem(LOCAL_DEMO_STATE_KEY, JSON.stringify(state)); } catch { /* storage is optional */ } }
function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_DEMO_STATE_KEY));
    const lastInteractionAt = Number(saved?.localDemoLastInteractionAt);
    const expired = !Number.isFinite(lastInteractionAt) || Date.now() - lastInteractionAt > LOCAL_DEMO_IDLE_TIMEOUT_MS;
    if (expired) { localStorage.removeItem(LOCAL_DEMO_STATE_KEY); return null; }
    if (saved?.commanderSources && saved?.players?.length && saved.playerCount === saved.players.length) return saved;
  } catch { /* ignore malformed state */ }
  return null;
}
function touchLocalDemo() {
  if (!appearancePreviewMode && state?.localSimulation && !dom.game.hidden) {
    state.localDemoLastInteractionAt = Date.now();
    saveLocal();
  }
}

fillSetupControls(); refreshSetupCommanderNames(); updateFormatSetup(); renderDeveloperTools(); renderConnection();
if (practiceRelease === null) renderSavedTables();
let createStep = 1;
function showCreateStep(step) {
  const previousStep = createStep;
  createStep = step;
  const steps = selectedGameFormat() === 'commander' ? [1, 2, 3, 4] : [1, 2, 4];
  $$('[data-create-step]').forEach(section => {
    const sectionStep = Number(section.dataset.createStep);
    section.hidden = sectionStep !== step;
    section.querySelector('.eyebrow').textContent = `STEP ${steps.indexOf(sectionStep) + 1} OF ${steps.length}`;
    if (!section.hidden && previousStep !== step) {
      const control = section.querySelector('input[type="radio"]:checked') || section.querySelector('input:not([type="radio"]):not([disabled]), select:not([disabled]), button');
      control?.focus();
    }
  });
  window.scrollTo({ top: 0, behavior: 'instant' });
}
let joinStep = 2;
function showJoinStep(step) { joinStep = step; const total = joinGameFormat === 'commander' ? 4 : 3; $$('[data-join-step]').forEach(section => { const sectionStep = Number(section.dataset.joinStep); section.hidden = sectionStep !== step; section.querySelector('.eyebrow').textContent = `STEP ${sectionStep} OF ${total}`; }); window.scrollTo({ top: 0, behavior: 'instant' }); }
function skipCreateCommanders() { dom.createCommanderNames.querySelectorAll('input[name^="commanderName"]').forEach(input => { input.value = ''; delete input.dataset.commanderColors; }); showCreateStep(4); }
function validateCreateStartingLife(form = new FormData($('#createForm'))) {
  const input = $('#customStartingLife');
  const custom = form.get('gameFormat') === 'custom';
  const override = custom ? String(form.get('customStartingLife') || '').trim() : '';
  const startingLife = Number(override || form.get('startingLife'));
  const valid = Number.isInteger(startingLife) && startingLife >= 1 && startingLife <= 999 && !(custom && input.validity.badInput);
  const error = $('#customStartingLifeError');
  error.textContent = valid ? '' : 'Choose a whole number from 1 to 999 for starting life.';
  error.hidden = valid;
  input.setAttribute('aria-invalid', String(!valid));
  input.setAttribute('aria-describedby', valid ? 'customStartingLifeHelp' : 'customStartingLifeHelp customStartingLifeError');
  if (!valid) { showCreateStep(1); input.focus(); return null; }
  return startingLife;
}
$('#customStartingLife').addEventListener('input', () => {
  $('#customStartingLifeError').hidden = true;
  $('#customStartingLifeError').textContent = '';
  $('#customStartingLife').setAttribute('aria-invalid', 'false');
  $('#customStartingLife').setAttribute('aria-describedby', 'customStartingLifeHelp');
});
$('#createStepOneNext').addEventListener('click', () => { if (validateCreateStartingLife() !== null) showCreateStep(2); });
$('#createStepTwoNext').addEventListener('click', () => showCreateStep(selectedGameFormat() === 'commander' ? 3 : 4));
$('#createStepThreeSkip').addEventListener('click', skipCreateCommanders);
$('#createStepThreeNext').addEventListener('click', async () => { const { unresolved } = await confirmUnresolvedCommanderDetails(dom.createCommanderNames, selectedCommanderCount('commanderCount')); if (!unresolved.length) showCreateStep(4); });
$$('[data-create-back]').forEach(button => button.addEventListener('click', () => showCreateStep(createStep === 4 && selectedGameFormat() !== 'commander' ? 2 : Math.max(1, createStep - 1))));
$('#joinStepTwoNext').addEventListener('click', () => { if (/^P[1-8]$/.test(dom.joinSeat.value) && !dom.joinSeat.disabled) { if (joinSeatRecovery?.code === $('#podCode').value.trim().toUpperCase()) return $('#joinForm').requestSubmit(); showJoinStep(3); } }); $('#joinStepThreeNext').addEventListener('click', () => { if (joinGameFormat === 'commander') showJoinStep(4); else $('#joinForm').requestSubmit(); }); $$('[data-join-back]').forEach(button => button.addEventListener('click', () => showJoinStep(Math.max(2, joinStep - 1))));
$('#joinSeatRetryButton').addEventListener('click', retryJoinSeatChoice);
signInButton.addEventListener('click', () => openSignIn());
homeSignOutButton.addEventListener('click', () => void signOut());
clearPastTablesButton.addEventListener('click', () => {
  clearPastTablesError.hidden = true;
  clearPastTablesDialog.showModal();
});
clearPastTablesDialog.querySelector('form').addEventListener('submit', clearPastTables);
$('#createPodButton').addEventListener('click', () => { competitionHub.clearPending(); showView(dom.create); }); $('#joinPodButton').addEventListener('click', () => { showView(dom.join); dom.joinCodeStatus.textContent = ''; }); $('#changePodButton').addEventListener('click', () => showView(dom.join)); $$('[data-back]').forEach(button => button.addEventListener('click', () => { renderSavedTables(); showView(dom.landing); })); $('#podCode').addEventListener('input', event => { event.currentTarget.value = event.currentTarget.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); }); $('#joinSeat').addEventListener('change', () => { dom.joinName.placeholder = dom.joinSeat.value; renderJoinSeatClaim(); }); dom.joinCodeForm.addEventListener('submit', async event => { event.preventDefault(); await refreshJoinSeats(); }); dom.scanJoinQrButton.addEventListener('click', () => void openJoinQrScanner()); dom.joinQrScannerDialog.addEventListener('close', stopJoinQrScanner); $$('input[name="commanderCount"], input[name="joinCommanderCount"]').forEach(input => input.addEventListener('change', refreshSetupCommanderNames));
$$('input[name="gameFormat"]').forEach(input => {
  const selectFormat = event => {
    if (selectedGameFormat() === 'commander') $('input[name="startingLife"][value="40"]').checked = true;
    if (selectedGameFormat() === 'casual') {
      $('input[name="startingLife"][value="20"]').checked = true;
      if (event.type === 'change') $('input[name="playerCount"][value="2"]').checked = true;
    }
    updateFormatSetup();
    showCreateStep(1);
  };
  input.addEventListener('change', selectFormat);
  input.addEventListener('click', selectFormat);
});
dom.joinQrCameraInput.addEventListener('change', event => void readJoinQrCameraPhoto(event));
$('#quickTestButton').addEventListener('click', async () => {
  const saved = loadLocal();
  if (saved) {
    transport.useLocal();
    state = saved;
    showTableView();
    render();
  } else beginLocalGame({});
  if (stagingReviewChoice !== undefined && !state.turn.gameStarted && state.lifecycle?.status === 'lobby') {
    await startGame();
    showTableView();
    render();
  }
});
$('#createPodButton').addEventListener('click', () => void loadSetupDecks());
$('#createPodButton').addEventListener('click', () => { selectedDeckId = ''; try { sessionStorage.removeItem('fivefold-arc:selected-deck'); } catch {} dom.createDeck.value = ''; });
$('#joinSignInDeckButton').addEventListener('click', () => openSignIn({ returnToJoin: true }));
function selectSetupDeck(event) { selectedDeckId = event.currentTarget.value || ''; try { sessionStorage.setItem('fivefold-arc:selected-deck', selectedDeckId); } catch {} if (selectedDeckId && (event.currentTarget === dom.createDeck || event.currentTarget === dom.joinDeck)) { const deck = setupDecks.find(item => item.deckId === selectedDeckId); const commanderNames = deck?.commanderNames?.length ? deck.commanderNames : [deck?.commanderName].filter(Boolean); const joining = event.currentTarget === dom.joinDeck; if (commanderNames.length) { const container = joining ? dom.joinCommanderNames : dom.createCommanderNames; const identities = savedDeckCommanderColors(deck, commanderNames.length); $(`input[name="${joining ? 'joinCommanderCount' : 'commanderCount'}"][value="${commanderNames.length}"]`).checked = true; renderCommanderNameFields(container, commanderNames.length, commanderNames, identities); if (identities.length !== commanderNames.length) void confirmUnresolvedCommanderDetails(container, commanderNames.length); } } }
async function deckGameHistory() {
  const lease = await personalAccountLease();
  if (!lease?.session.token) throw new Error('Sign in again.');
  const response = await personalFetch(lease, '/api/account/history', {
    headers: { authorization: 'Bearer ' + lease.session.token },
  });
  if (!response.ok) throw new Error('History unavailable.');
  const { history } = await response.json();
  return history.games || history.recentGames || [];
}

function browseSetupDecks(select) {
  const inGame = select === dom.commanderDeck;
  const draft = commanderSetupDraft, epoch = awardProfileEpoch;
  const decks = sortSetupDecks(inGame ? commanderDecks : setupDecks);
  openDeckBoxes({
    dialog: dom.deckBoxes, escapeHtml, history: deckGameHistory,
    decks, guest: !homeAccountSignedIn && !decks.length,
    choose(deck) {
      if (epoch !== awardProfileEpoch || (inGame && (!draft || draft !== commanderSetupDraft || draft.saving || !dom.commanderCountDialog.open))) return;
      select.value = deck?.deckId || '';
      select.dispatchEvent(new Event('change'));
      if (deck?.deckId) return;
      const joining = select === dom.joinDeck;
      const field = inGame ? 'gameCommanderCount' : joining ? 'joinCommanderCount' : 'commanderCount';
      const container = inGame ? dom.gameCommanderNames : joining ? dom.joinCommanderNames : dom.createCommanderNames;
      $(`input[name="${field}"][value="1"]`).checked = true;
      renderCommanderNameFields(container, 1, [deck?.commanderName || ''], [deck?.colors || []]);
      if (deck && !deck.colors.length) {
        applyCommanderIdentity(container.querySelector('input'), container.querySelector('.commander-lookup-status'), { name: deck.commanderName, colors: [] });
      }
      if (!deck) container.querySelector('input')?.focus();
    },
  });
}
for (const select of [dom.createDeck, dom.joinDeck, dom.commanderDeck]) {
  $(`#${select.id}Browse`).addEventListener('click', () => browseSetupDecks(select));
}
dom.commanderCountDialog.addEventListener('close', () => dom.deckBoxes.close());
dom.createDeck.addEventListener('change', selectSetupDeck); dom.joinDeck.addEventListener('change', selectSetupDeck);
dom.commanderDeck.addEventListener('change', selectCommanderDeck);
dom.gameCommanderNames.addEventListener('input', markCommanderSetupManual);
$$('input[name="deckCommanderCount"]').forEach(input => input.addEventListener('change', () => { invalidateDeckCommanderMatches(); const paired = Number(input.value) === 2; deckCommanderNameTwoField.hidden = !paired; if (!paired) deckCommanderNameTwo.value = ''; deckCommanderColors = []; deckCommanderStatus.textContent = 'Commander count changed. Find colors again to update the deck identity.'; }));
document.addEventListener('pointerdown', touchLocalDemo);
document.addEventListener('keydown', touchLocalDemo);
$('#createForm').addEventListener('submit', async event => {
  event.preventDefault();
  const createButton = $('#createForm button[type="submit"]');
  if (createButton.disabled) return;
  if (createStep !== 4) {
    const nextButtons = ['#createStepOneNext', '#createStepTwoNext', '#createStepThreeNext'];
    $(nextButtons[createStep - 1]).click();
    return;
  }
  const form = new FormData(event.currentTarget);
  const gameFormat = String(form.get('gameFormat') || 'commander');
  const playerCount = dom.localSimulation.checked ? Number(form.get('playerCount')) : 8;
  const seatCapacity = 8;
  const ownerCommanderCount = gameFormat === 'commander' ? Number(form.get('commanderCount')) : 1;
  const ownerCommanderNames = gameFormat === 'commander' ? commanderNamesFromForm(form, ownerCommanderCount) : [''];
  const ownerCommanderColors = gameFormat === 'commander' ? commanderColorsFromFields(dom.createCommanderNames, ownerCommanderCount) : [[]];
  const ownerPlayerId = 'P1';
  const ownerName = String(form.get('name') || '').trim() || ownerPlayerId;
  if (!Number.isInteger(playerCount) || playerCount < 2 || playerCount > 8) { dom.playerCountChoices.querySelector('input:checked')?.focus(); return; }
  const startingLife = validateCreateStartingLife(form);
  if (startingLife === null) return;
  const enteredRoundLimit = String(form.get('roundLimitMinutes') || '').trim();
  const roundLimitMinutes = enteredRoundLimit ? Number(enteredRoundLimit) : null;
  const tableSkinId = String(form.get('tableSkinId') || '');
  if (roundLimitMinutes !== null && (!Number.isInteger(roundLimitMinutes) || roundLimitMinutes < 1 || roundLimitMinutes > 999)) { dom.roundLimitMinutes.focus(); return; }
  const config = { playerCount, seatCapacity, startingLife, gameFormat, ownerPlayerId, ownerName, ownerCommanderCount, ownerCommanderNames, ownerCommanderColors, roundLimitMinutes, tableSkinId };
  if (dom.localSimulation.checked) return beginLocalGame({ ...config, localSimulation: true, podCode: 'LOCAL' });
  let result, skinAuthority;
  const creation = { foreground: true, group: competitionHub.captureTableCreation() };
  pendingTableCreation = creation;
  createButton.disabled = true;
  createButton.textContent = 'Creating table…';
  createButton.scrollIntoView({ block: 'center' });
  try {
    skinAuthority = await accountTokenForSkin(tableSkinId);
    if (!creation.foreground) return;
    if (skinAuthority.lease) requirePersonalLease(skinAuthority.lease);
    result = await transport.createRoom({ accountToken: skinAuthority.token, accountLease: skinAuthority.lease,
      isAccountLeaseCurrent: lease => creation.foreground && isPersonalLeaseCurrent(lease),
      playerCount, seatCapacity, startingLife: config.startingLife, gameFormat, commanderCount: ownerCommanderCount, commanderNames: ownerCommanderNames, commanderColors: ownerCommanderColors, name: ownerName, roundLimitMinutes, tableSkinId });
    if (skinAuthority.lease && !isPersonalLeaseCurrent(skinAuthority.lease)) creation.foreground = false;
  } catch (error) {
    if (creation.foreground && error?.code !== 'ACCOUNT_RECOVERY_STALE' && (!skinAuthority?.lease || isPersonalLeaseCurrent(skinAuthority.lease))) showError(error);
    return;
  } finally {
    if (pendingTableCreation === creation) pendingTableCreation = null;
    createButton.disabled = false;
    createButton.textContent = 'Create table';
  }
  if (result.ignored) return;
  creation.code = result.snapshot.code;
  const seatId = transport.seatId, sessionEpoch = transport.sessionEpoch;
  pendingTableCreation = creation;
  try {
    if (creation.foreground) showSharedGame(result.snapshot);
    else { backgroundTableEpoch = transport.sessionEpoch; state = stateFromSnapshot(result.snapshot); saveTable(); clearActiveTable({ code: state.podCode, seatId: transport.seatId }); renderSavedTables(); render(); }
    await competitionHub.tableCreated(creation.code, creation.group).catch(error => {
      if (pendingTableCreation === creation && creation.foreground && transport.roomCode === creation.code
        && transport.seatId === seatId && transport.sessionEpoch === sessionEpoch && error.isCurrentGroup?.() !== false) showError(error);
    });
  } finally { if (pendingTableCreation === creation) pendingTableCreation = null; }
});
$('#joinForm').addEventListener('submit', submitJoinForm);
$('#recoverPodButton').addEventListener('click', async () => { const code = latestRecoverableHostTable()?.code; if (!code) return showError(new Error('This phone does not have a saved host table to recover.')); try { const { snapshot } = await transport.restoreRoom(code); const host = snapshot.seats[snapshot.hostSeatId]; const result = await transport.claimRoom({ code, seatId: snapshot.hostSeatId, name: host.name, commanderCount: host.commanderCount, commanderNames: host.commanderNames, commanderColors: host.commanderColors }); showSharedGame(result.snapshot); } catch (error) { showError(error); } });
dom.showJoinQrButton.addEventListener('click', openJoinQr); dom.showJoinQrMenuButton.addEventListener('click', () => { dom.gameMenu.hidden = true; openJoinQr(); }); dom.showIntermissionJoinQrButton.addEventListener('click', openJoinQr);
dom.shareJoinLinkButton.addEventListener('click', async () => { try { if (!navigator.share) throw new Error('Sharing is not available on this phone.'); await navigator.share({ title: 'Join my Fivefold Arc table', text: `Join pod ${state.podCode}`, url: joinLink() }); } catch (error) { if (error.name !== 'AbortError') showError(error); } });
dom.copyJoinLinkButton.addEventListener('click', () => copyJoinLink(dom.copyJoinLinkButton));
dom.copyLobbyJoinLinkButton.addEventListener('click', () => copyJoinLink(dom.copyLobbyJoinLinkButton)); dom.copyIntermissionJoinLinkButton.addEventListener('click', () => copyJoinLink(dom.copyIntermissionJoinLinkButton));
let openingIntermissionSeatsCode = null;
async function openIntermissionSeats() {
  if (!state || state.localSimulation || state.lifecycle?.status !== 'intermission' || !dom.intermissionInvite.open || (state.seatCapacity || state.playerCount) >= 8) return;
  const code = state.podCode;
  if (openingIntermissionSeatsCode === code) return;
  openingIntermissionSeatsCode = code;
  try {
    const result = await transport.openTableSeats();
    if (result.ignored || state?.podCode !== code || state.lifecycle?.status !== 'intermission' || !dom.intermissionInvite.open) return;
    if ((state.seatCapacity || state.playerCount) >= 8) return;
    if (result.blocked || result.conflict) {
      dom.intermissionInvite.open = false;
      showTableActionError(result.blocked ? 'Reconnect before adding a player.' : 'The table changed first. Try Add player again.');
    }
  } catch (error) {
    if (state?.podCode !== code || state.lifecycle?.status !== 'intermission' || !dom.intermissionInvite.open) return;
    dom.intermissionInvite.open = false;
    showTableRequestError(error);
  } finally {
    if (openingIntermissionSeatsCode === code) openingIntermissionSeatsCode = null;
  }
}
dom.intermissionInvite.addEventListener('toggle', () => { if (dom.intermissionInvite.open) void openIntermissionSeats(); });
function dialAngle(event) { const rect = dom.dialGesture.getBoundingClientRect(); return Math.atan2(event.clientY - (rect.top + rect.height / 2), event.clientX - (rect.left + rect.width / 2)) * 180 / Math.PI; }
function normalizeDialAngle(angle) { return angle > 180 ? angle - 360 : angle < -180 ? angle + 360 : angle; }
function beginDialDrag(event) {
  if (event.target.closest('[data-delta]') || dom.dialGesture.getAttribute('aria-disabled') === 'true') return;
  dialPointer = { id: event.pointerId, angle: dialAngle(event), accumulated: 0 }; document.body.classList.add('dial-dragging'); dom.dialGesture.classList.add('dragging'); dom.dialGesture.setPointerCapture?.(event.pointerId); event.preventDefault();
}
function leaveTable() {
  tournamentTableContext = null;
  if (state && !state.localSimulation) clearActiveTable({ code: state.podCode, seatId: transport.seatId });
  closeGameOverlays(); clearTimeout(coinTossTimer); clearTimeout(coinFlipTimer); clearStartingRollTimers(); clearInterval(turnTicker); lifeBatcher.clear(); optimisticLifeDelta = 0; dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false'); state = null; transport.clearSession(); renderSavedTables(); showView(dom.landing);
}
function forgetCurrentTable() {
  if (!state?.podCode || state.localSimulation) return;
  const code = state.podCode; const seatId = transport.seatId;
  clearActiveTable({ code, seatId });
  try { localStorage.setItem(SAVED_TABLES_KEY, JSON.stringify(savedTables().filter(table => table.code !== code || table.seatId !== seatId))); } catch { /* Optional browser storage only. */ }
}
async function leaveNextGameTable() {
  if (!state) return;
  if (state.localSimulation) { leaveTable(); return; }
  try {
    const result = await transport.leaveIntermission();
    if (result.conflict) return showTableActionError('The table changed first. The latest state is shown.');
    forgetCurrentTable(); leaveTable();
  } catch (error) { showTableRequestError(error); }
}
async function leaveFinishedTournamentTable() {
  if (!state || state.localSimulation) throw new Error('Open your finished tournament Table first.');
  const code = transport.roomCode, seatId = transport.seatId, epoch = transport.sessionEpoch, profileEpoch = awardProfileEpoch;
  const stillCurrent = () => transport.roomCode === code && transport.seatId === seatId && transport.sessionEpoch === epoch
    && awardProfileEpoch === profileEpoch && state?.podCode === code;
  const refreshed = await transport.refreshRoom();
  if (refreshed?.ignored || refreshed?.blocked || !stillCurrent() || transport.status !== 'connected') throw new Error('The Table or account changed. Open the current Table and try again.');
  const finished = Boolean(state.gameResult) || ['complete', 'intermission'].includes(state.lifecycle?.status);
  if (!finished) throw new Error('Finish the current game before changing Tables.');
  if (state.lifecycle?.status === 'intermission') {
    const result = await transport.leaveIntermission();
    if (result.conflict || !result.left || !stillCurrent()) throw new Error('The Table changed. Review it before leaving.');
  }
  forgetCurrentTable(); leaveTable();
}
function leaveReplacedTournamentTable(code) {
  if (!state || state.localSimulation || state.podCode !== code || transport.roomCode !== code || state.turn?.gameStarted || state.gameResult
    || tournamentTableContext?.code !== code || tournamentTableContext.kind !== 'tournament' || !tournamentTableContext.released) {
    throw new Error('The Table changed. Return to the released setup before continuing.');
  }
  forgetCurrentTable(); leaveTable();
}
function moveDialDrag(event) {
  if (!dialPointer || event.pointerId !== dialPointer.id) return;
  const nextAngle = dialAngle(event); dialPointer.accumulated += normalizeDialAngle(nextAngle - dialPointer.angle); dialPointer.angle = nextAngle;
  // Twenty degrees is deliberate enough to reject normal finger jitter, while
  // each crossed threshold still uses the same single-step action as a button.
  while (Math.abs(dialPointer.accumulated) >= 20) { const delta = dialPointer.accumulated > 0 ? 1 : -1; dialPointer.accumulated -= 20 * Math.sign(dialPointer.accumulated); void adjust(delta); }
}
function endDialDrag(event) { if (dialPointer && event.pointerId === dialPointer.id) { document.body.classList.remove('dial-dragging'); dom.dialGesture.classList.remove('dragging'); dialPointer = null; } }
dom.activeSeat.addEventListener('change', () => { state.activePlayerId = dom.activeSeat.value; render(); }); $$('[data-mode]').forEach(button => button.addEventListener('click', () => {
  const nextMode = button.dataset.mode;
  // A fresh entry follows the turn. Renders within this view preserve manual choices.
  if (nextMode === 'commander' && state.mode !== 'commander' && state.turn?.trackingEnabled !== false) {
    state.selectedSourceId = null;
  }
  state.mode = nextMode;
  render();
})); $$('.adjust-controls [data-delta]').forEach(button => button.addEventListener('click', () => adjust(Number(button.dataset.delta))));
bindDialSideTaps(dom.dialControls, delta => { void adjust(delta); });
dom.dialGesture.addEventListener('pointerdown', beginDialDrag); dom.dialGesture.addEventListener('pointermove', moveDialDrag); dom.dialGesture.addEventListener('pointerup', endDialDrag); dom.dialGesture.addEventListener('pointercancel', endDialDrag); dom.dialGesture.addEventListener('keydown', event => { if (event.key === 'ArrowUp' || event.key === 'ArrowRight') { event.preventDefault(); void adjust(1); } if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') { event.preventDefault(); void adjust(-1); } });
bindDialTouchGuard(dom.dialGesture);
accountInterfaceStyle.addEventListener('change', () => setInterfaceStyle(accountInterfaceStyle.value, { persistAccount: true }));
dom.customLifeButton.addEventListener('click', () => { dom.customLifeAmount.value = ''; dom.customLifeDialog.showModal(); dom.customLifeAmount.focus(); }); dom.cancelCustomLifeButton.addEventListener('click', () => dom.customLifeDialog.close('cancel'));
dom.customLifeForm.addEventListener('submit', event => { if (event.submitter?.value !== 'confirm') return; const form = new FormData(dom.customLifeForm); const amount = Number(form.get('amount')); if (!Number.isInteger(amount) || amount < 1 || amount > 999) { event.preventDefault(); dom.customLifeAmount.focus(); return; } const delta = form.get('direction') === 'subtract' ? -amount : amount; adjust(delta); });
dom.radiationForm.addEventListener('submit', event => { if (event.submitter?.value !== 'confirm') return; event.preventDefault(); void resolveRadiation(); }); dom.radiationDialog.addEventListener('cancel', event => event.preventDefault());
// Starting Web Audio can block a browser's first tap. Keep Community
// navigation silent when there is no Table. Prime on Table gestures so
// iOS can still play a cue enabled by another player.
function primeTurnCueOnTap(event) {
  if (!state && !transport.roomCode && activeTableRecoveryEpoch === null && !pendingTableCreation
    && event.target.closest?.('.home-account-actions, #competitionDialog')
    && !event.target.closest('#podCreateTable, #podJoinTable, #podJoinTableForm, [data-join-active], [data-create-table], [data-join-table]')) return;
  prepareTurnCueAudio(false, cueMode(), true);
}
document.addEventListener('pointerdown', primeTurnCueOnTap);
document.addEventListener('pointerup', event => { const button = event.target.closest('button'); if (!button || button.disabled || button.hidden || !button.getClientRects().length) return; pulseTouchFeedback(); });
dom.undoEliminationButton.addEventListener('click', () => void undoElimination());
dom.endTurnButton.addEventListener('click', handoffTurn); dom.undoTurnButton.addEventListener('click', undoTurnHandoff); dom.pauseTurnButton.addEventListener('click', toggleTurnPause); dom.toggleTurnTrackingButton.addEventListener('click', toggleTurnTracking); dom.toggleTurnCuesButton.addEventListener('click', openTurnCueDialog); dom.turnCueForm.addEventListener('submit', async event => { if (event.submitter?.value !== 'confirm') return; event.preventDefault(); const mode = String(new FormData(dom.turnCueForm).get('cueMode') || 'off'); prepareTurnCueAudio(false, mode); if (await setTurnCue(mode)) dom.turnCueDialog.close('confirm'); }); dom.toggleDeviceCuesButton.addEventListener('click', () => { setDeviceTurnCues(!deviceTurnCuesEnabled()); render(); }); dom.toggleTouchFeedbackButton.addEventListener('click', () => { setTouchFeedback(!touchFeedbackEnabled()); render(); });
dom.turnSoundPreferencesButton.addEventListener('click', openTurnSoundDialog); dom.turnSoundVolume.addEventListener('input', () => { dom.turnSoundVolumeValue.value = `${dom.turnSoundVolume.value}%`; }); dom.previewTurnSoundButton.addEventListener('click', () => { setTurnSound(dom.turnSoundChoice.value, Number(dom.turnSoundVolume.value)); playTurnCue(true); }); dom.turnSoundForm.addEventListener('submit', event => { if (event.submitter?.value !== 'confirm') return; event.preventDefault(); setTurnSound(dom.turnSoundChoice.value, Number(dom.turnSoundVolume.value)); dom.turnSoundDialog.close('confirm'); render(); }); dom.toggleInterfaceStyleButton.addEventListener('click', () => setInterfaceStyle(interfaceStyle === 'dial' ? 'button' : 'dial', { persistAccount: true }));
dom.startingSeat.addEventListener('change', () => { pendingStartingSeatId = Number(dom.startingSeat.value); renderTurnFlow(); }); dom.chooseFirstButton.addEventListener('click', () => chooseStartingPlayer(pendingStartingSeatId ?? Number(dom.startingSeat.value))); dom.winnerFirstButton.addEventListener('click', () => { if (Number.isInteger(state?.lastGameWinnerSeatId)) chooseStartingPlayer(state.lastGameWinnerSeatId); }); dom.randomFirstButton.addEventListener('click', () => chooseStartingPlayer()); dom.startGameButton.addEventListener('click', startGame);
dom.toggleScreenAwakeButton.addEventListener('click', () => {
  keepScreenAwake = !keepScreenAwake;
  try { localStorage.setItem(SCREEN_AWAKE_KEY, keepScreenAwake ? 'on' : 'off'); } catch { /* The setting still works for this session. */ }
  syncGameWakeLock();
});
window.addEventListener('storage', event => {
  if (event.key !== SCREEN_AWAKE_KEY) return;
  keepScreenAwake = event.newValue !== 'off';
  syncGameWakeLock();
});
const syncGameMenuScrollLock = () => { const open = !dom.gameMenu.hidden; dom.gameMenuBackdrop.hidden = !open; document.documentElement.classList.toggle('game-menu-open', open); document.body.classList.toggle('game-menu-open', open); };
new MutationObserver(syncGameMenuScrollLock).observe(dom.gameMenu, { attributes: true, attributeFilter: ['hidden'] }); syncGameMenuScrollLock();
function closeGameMenu() { dom.gameMenu.hidden = true; dom.gameMenuBackdrop.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false'); }
dom.eliminatePlayerButton.addEventListener('click', openEliminatePlayer);
dom.eliminatePlayerForm.addEventListener('submit', event => { if (event.submitter?.value === 'confirm') { event.preventDefault(); void eliminatePlayer(); } });
// Do not remove this layer on pointerdown: on touch devices that would expose
// the gameplay control before the matching click fires. It must consume the
// whole tap, then close the menu.
dom.gameMenuBackdrop.addEventListener('pointerdown', event => event.stopPropagation());
dom.gameMenuBackdrop.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); closeGameMenu(); });
dom.moreButton.addEventListener('click', () => { dom.gameMenu.hidden = !dom.gameMenu.hidden; dom.moreButton.setAttribute('aria-expanded', String(!dom.gameMenu.hidden)); }); dom.coinTossButton.addEventListener('click', () => { closeGameMenu(); tossCoin(); }); dom.editPlayerNameButton.addEventListener('click', openEditPlayerName); dom.editPlayerNameForm.addEventListener('submit', event => { if (event.submitter?.value === 'confirm') { event.preventDefault(); void updatePlayerName(); } }); dom.declareWinnerButton.addEventListener('click', openDeclareWinner); dom.tossAgainButton.addEventListener('click', () => tossCoin()); dom.saveGameButton.addEventListener('click', event => { event.stopPropagation(); void saveGameToHistory(); }); myGamesButton.addEventListener('click', openMyProfile); myGamesSignInButton.addEventListener('click', async () => { await runProfileSignIn(googleAccountSession, 'Sign-in did not work.'); }); $('#resetButton').addEventListener('click', () => { closeGameMenu(); openResetDialog(); }); dom.confirmResetButton.addEventListener('click', resetGame);
myGamesDialog.querySelector('form').addEventListener('submit', event => { event.preventDefault(); if (!event.submitter && !emailSignInFields.hidden && accountEmail.value && accountPassword.value) void signInWithEmailPassword(); }); myGamesDialog.querySelector('button[value="close"]').addEventListener('click', () => myGamesDialog.close());
emailSignInFields.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || emailSignInFields.hidden ||
      (event.target !== accountEmail && event.target !== accountPassword)) return;
  event.preventDefault();
  void signInWithEmailPassword();
});
emailSignInButton.addEventListener('click', async () => { if (ownsProfileSignInUI()) return; const showingEmailFields = !emailSignInFields.hidden; emailSignInFields.hidden = false; forgotPasswordButton.hidden = false; createAccountButton.hidden = false; emailSignInButton.textContent = 'Sign in with email'; emailSignInButton.classList.replace('secondary-action', 'primary-action'); myGamesSignInButton.classList.replace('primary-action', 'secondary-action'); if (!showingEmailFields) { myGamesStatus.textContent = 'Enter your email and password, then choose Sign in with email.'; accountEmail.focus(); return; } await signInWithEmailPassword(); });
forgotPasswordButton.addEventListener('click', async () => {
  if (ownsProfileSignInUI() || forgotPasswordButton.disabled) return;
  if (!accountEmail.value) { accountEmail.focus(); myGamesStatus.textContent = 'Enter the email address for your account first.'; return; }
  forgotPasswordButton.disabled = true;
  myGamesStatus.textContent = 'Sending reset email…';
  try {
    await sendAccountPasswordReset(accountEmail.value);
    myGamesStatus.textContent = 'Password-reset email sent. Check your inbox and spam folder.';
  } catch (error) {
    myGamesStatus.textContent = error?.message || 'The password-reset email could not be sent.';
  } finally { forgotPasswordButton.disabled = false; }
});
createAccountButton.addEventListener('click', () => {
  if (ownsProfileSignInUI() || registration.pending) return;
  registrationReturnView = dom.views.find(view => !view.hidden) || dom.landing;
  myGamesDialog.close(); accountPassword.value = '';
  showView(registrationView); registration.open(accountEmail.value);
});
myDecksButton.addEventListener('click', () => {
  if (homeAccountSignedIn) openMyDecks();
  else openDeckBoxes({ dialog: dom.deckBoxes, decks: [], guest: true, escapeHtml });
});
$('#privateChallengesButton').addEventListener('click', () => competitionHub.openPrivateChallenges());
$('#nearbyButton').addEventListener('click', () => competitionHub.openNearby());
$('#publicIntroductionButton').addEventListener('click', () => { pendingIntroductionLink = null; competitionHub.openPublicIntroduction(); });
$('#playingNowButton').addEventListener('click', event => { pendingIntroductionLink = null; competitionHub.openPlayingNow(undefined, event.currentTarget); });
$('#publicReviewButton').addEventListener('click', event => { pendingIntroductionLink = null; competitionHub.openPublicReview(event.currentTarget); });
$('#comePlayBrowseButton').addEventListener('click', event => { pendingIntroductionLink = null; competitionHub.openComePlayBrowse(event.currentTarget); });
addDeckButton.addEventListener('click', beginNewDeck);
cancelDeckEditorButton.addEventListener('click', cancelDeckEditor);
closeMyDecksButton.addEventListener('click', closeMyDecks);
// Keep local deck-list analysis off during the code-only rollout.
const libraryCheckEnabled = false;
if (libraryCheckEnabled) libraryCheck = mountDeckMatch({ doc: document, root: $('#privateDeckCheck'), library: true });
myDecksDialog.addEventListener('cancel', event => {
  if (deckEditorOpen) { event.preventDefault(); cancelDeckEditor(); }
});
myDecksDialog.addEventListener('close', () => {
  if (!myDecksDialog.open) libraryCheck?.clear();
  if (!myDecksDialog.open && deckEditorOpen) { resetDeckEditorDraft(); showDeckLibrary({ focus: false }); }
});
mountColorFilters($('#libraryColors'), renderDeckLibrary);
deckSearch.addEventListener('input', renderDeckLibrary);
deckSearch.addEventListener('search', renderDeckLibrary);
myDecksSignInButton.addEventListener('click', () => showMyDecks(true)); saveAccountPreferencesButton.addEventListener('click', () => void saveAccountPreferences());
async function accountTokenForSkin(id) {
  if (!unlockedSkinChoices().some(skin => skin.id === id)) return { token: null, lease: null };
  const accountLease = await personalAccountLease(); const token = accountLease?.session.token;
  if (!token) throw new Error('Sign in to share an achievement skin.');
  requirePersonalLease(accountLease); return { token, lease: accountLease };
}
dom.tableSkinMenu.addEventListener('change', async () => {
  if (!state || (!state.localSimulation && transport.seatId !== state.hostSeatId)) return;
  const table = state.podCode;
  const tableSkinId = dom.tableSkinMenu.value;
  let skinAuthority;
  try {
    if (state.localSimulation) {
      state.tableSkinId = tableSkinId;
      activeGameSkinId = '';
      await applySelectedAppearance();
      render();
    } else {
      skinAuthority = await accountTokenForSkin(tableSkinId);
      if (state?.podCode !== table || transport.seatId !== state.hostSeatId) return;
      if (skinAuthority.lease) requirePersonalLease(skinAuthority.lease);
      await transport.setTableSkin(tableSkinId, skinAuthority.token);
    }
  } catch (error) {
    if (state?.podCode !== table || error?.code === 'ACCOUNT_RECOVERY_STALE' || (skinAuthority?.lease && !isPersonalLeaseCurrent(skinAuthority.lease))) return;
    showError(error); render();
  }
});
dom.deviceAppearanceChoice.addEventListener('change', () => { setDeviceAppearanceChoice(dom.deviceAppearanceChoice.value); activeGameSkinId = ''; void applySelectedAppearance(); });
deckEditor.addEventListener('submit', event => { event.preventDefault(); void createDeck(); }); findDeckColorsButton.addEventListener('click', () => void confirmDeckCommanderColors());
$$('input[name="deckColors"]').forEach(input => input.addEventListener('change', recordManualDeckColors));
[deckCommanderName, deckCommanderNameTwo].forEach(input => {
  input.addEventListener('input', () => { invalidateDeckCommanderMatches(); deckCommanderColors = []; });
  input.addEventListener('change', () => { deckCommanderColors = []; void confirmDeckCommanderColors(); });
});
signOutButton.addEventListener('click', () => void signOut());
myGamesContent.addEventListener('click', event => { const id = event.target.closest('[data-remove-game]')?.dataset.removeGame; if (id) void removeAccountItem('games', id); }); myDecksContent.addEventListener('click', event => { const editId = event.target.closest('[data-edit-deck]')?.dataset.editDeck; const removeId = event.target.closest('[data-remove-deck]')?.dataset.removeDeck; const favoriteId = event.target.closest('[data-toggle-favorite]')?.dataset.toggleFavorite; const archiveId = event.target.closest('[data-toggle-archive]')?.dataset.toggleArchive; const exportId = event.target.closest('[data-export-deck]')?.dataset.exportDeck; if (editId) beginDeckEdit(editId); else if (removeId) void removeAccountItem('decks', removeId); else if (favoriteId) { const label = event.target.textContent === 'Favorite'; void updateSavedDeck(favoriteId, { favorite: label }).catch(error => { if (error?.code !== 'ACCOUNT_RECOVERY_STALE') myDecksStatus.textContent = error.message; }); } else if (archiveId) { const label = event.target.textContent === 'Archive'; void updateSavedDeck(archiveId, { archived: label }).catch(error => { if (error?.code !== 'ACCOUNT_RECOVERY_STALE') myDecksStatus.textContent = error.message; }); } else if (exportId) void exportDeckSummary(exportId).catch(error => { if (error?.code !== 'ACCOUNT_RECOVERY_STALE') myDecksStatus.textContent = error.message; }); });
exportAccountButton.addEventListener('click', () => { void exportAccountData().catch(error => { if (error?.code !== 'ACCOUNT_RECOVERY_STALE') myGamesStatus.textContent = error.message; }); });
deleteAccountButton.addEventListener('click', () => { void deleteAccountData().catch(showAccountRecoveryError); });
$('#retryAccountAssociationButton').addEventListener('click', retrySeatAccountAssociation);
$('#retryAccountRecoveryButton').addEventListener('click', () => { void discoverPersonalAccount({ restore: true, fresh: true }).catch(() => {}); });
$('#setupAccountButton').addEventListener('click', () => { const epoch = awardProfileEpoch; void personalAccountLease({ explicitSetup: true }).then(lease => { if (lease && isPersonalLeaseCurrent(lease)) return showMyGames(); }).catch(error => { if (epoch === awardProfileEpoch) if (error?.code !== 'ACCOUNT_RECOVERY_STALE') myGamesStatus.textContent = error.message; }); });
dom.cardCameraButton.addEventListener('click', openCardCamera); dom.cardAdvisorForm.addEventListener('submit', event => { if (event.submitter?.value === 'close') return; event.preventDefault(); lookupCardTitles(); });
dom.cardCameraDialog.addEventListener('close', () => { cardLookupGeneration++; });
[dom.firstCardTitle, dom.secondCardTitle, dom.interactionSituation].forEach(input => input.addEventListener('input', () => {
  cardLookupGeneration++; dom.cardLookupStatus.textContent = ''; dom.cardLookupResult.hidden = true; dom.cardLookupResult.replaceChildren();
}));
dom.playtestNotesButton.addEventListener('click', openPlaytestNotes); dom.playtestRecapButton.addEventListener('click', openPlaytestRecap); dom.fieldTestButton.addEventListener('click', () => { dom.gameMenu.hidden = true; dom.fieldTestStatus.textContent = ''; dom.fieldTestDialog.showModal(); }); dom.fieldTestForm.addEventListener('submit', async event => { if (event.submitter?.id !== 'saveFieldTestButton') return; event.preventDefault(); const form = new FormData(dom.fieldTestForm); const issues = form.getAll('issues'); if (issues.length > 3) { dom.fieldTestStatus.textContent = 'Choose no more than three friction areas.'; return; } try { dom.fieldTestStatus.textContent = 'Saving…'; await transport.recordFieldTest({ realTable: form.get('realTable') === 'on', deviceMix: form.get('deviceMix'), repeatUse: form.get('repeatUse'), dispute: form.get('dispute'), issues, note: form.get('note') }); dom.fieldTestStatus.textContent = 'Field test saved.'; setTimeout(() => dom.fieldTestDialog.close(), 650); } catch (error) { dom.fieldTestStatus.textContent = `Not saved: ${error.message}`; } }); dom.savedPlaytestsButton.addEventListener('click', openSavedPlaytests); dom.refreshTableButton.addEventListener('click', async () => { try { const { snapshot, ignored } = await transport.refreshRoom(); if (ignored) return; if (snapshot) showSharedGame(snapshot); dom.gameMenu.hidden = true; } catch (error) { showError(error); } }); dom.playtestNotesForm.addEventListener('submit', async event => { if (event.submitter?.id !== 'savePlaytestNoteButton') return; event.preventDefault(); const text = dom.playtestNoteText.value; try { dom.playtestNoteStatus.textContent = 'Saving…'; await transport.addPlaytestNote(text); dom.playtestNoteText.value = ''; dom.playtestNoteStatus.textContent = 'Saved.'; await openPlaytestNotes(); } catch (error) { dom.playtestNoteStatus.textContent = `Not saved: ${error.message}`; } });
dom.markDevelopmentButton.addEventListener('click', async () => { try { await transport.setSessionKind(state.sessionKind === 'development' ? 'standard' : 'development'); } catch (error) { showError(error); } });
dom.startingRollDialog.addEventListener('close', () => { startingRollSequence += 1; clearStartingRollTimers(); });
dom.rollMyD20Button.addEventListener('click', rollMyStartingD20);
$('#closeGameMenuButton').addEventListener('click', () => { dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false'); });
dom.commanderSetupButton.addEventListener('click', () => openCommanderSetup());
let developerHoldTimer = null;
const clearDeveloperHold = () => { clearTimeout(developerHoldTimer); developerHoldTimer = null; };
dom.podLabel.addEventListener('pointerdown', () => { if (!developerMode && developerHost()) developerHoldTimer = setTimeout(() => { developerHoldTimer = null; dom.developerModeKey.value = ''; dom.developerModeStatus.textContent = ''; dom.developerModeDialog.showModal(); dom.developerModeKey.focus(); }, 750); });
['pointerup', 'pointercancel', 'pointerleave'].forEach(type => dom.podLabel.addEventListener(type, clearDeveloperHold));
dom.developerModeForm.addEventListener('submit', async event => { event.preventDefault(); const key = dom.developerModeKey.value; dom.unlockDeveloperModeButton.disabled = true; dom.developerModeStatus.textContent = 'Verifying…'; try { await verifyDeveloperKey(key); developerMode = true; sessionStorage.setItem(DEVELOPER_MODE_KEY, 'on'); dom.developerModeDialog.close('unlocked'); renderDeveloperTools(); } catch (error) { dom.developerModeStatus.textContent = error.message; } finally { dom.unlockDeveloperModeButton.disabled = false; } });
dom.lockDeveloperModeButton.addEventListener('click', () => { developerMode = false; sessionStorage.removeItem(DEVELOPER_MODE_KEY); renderDeveloperTools(); });
$('#leaveLobbyButton')?.addEventListener('click', () => dom.leaveTableDialog.showModal());
dom.commanderTaxQuickButton?.addEventListener('click', () => { renderCommanderTaxDialog(); dom.commanderTaxDialog.showModal(); });
dom.backToSetupButton?.addEventListener('click', returnToSetup); dom.leaveTableButton?.addEventListener('click', () => { dom.gameMenu.hidden = true; dom.moreButton.setAttribute('aria-expanded', 'false'); dom.leaveTableDialog.showModal(); }); dom.confirmLeaveTableButton?.addEventListener('click', leaveTable);
$$('input[name="gameCommanderCount"]').forEach(input => input.addEventListener('change', () => { markCommanderSetupManual(); renderCommanderNameFields(dom.gameCommanderNames, selectedCommanderCount('gameCommanderCount')); }));
dom.commanderCountForm.addEventListener('submit', saveCommanderSetupDraft);
dom.commanderCountDialog.addEventListener('cancel', event => { if (commanderSetupDraft?.writing) event.preventDefault(); });
dom.commanderCountDialog.addEventListener('close', () => { commanderSetupDraft = null; commanderDecks = []; dom.commanderCountDialog.removeAttribute('closedby'); });
dom.intermissionSetupButton.addEventListener('click', () => void openNextGameSetup());
winnerCondition.addEventListener('change', renderWinnerChoice); dom.declareWinnerForm.addEventListener('submit', event => { if (event.submitter?.value === 'confirm') { event.preventDefault(); void declareWinner(); } });
dom.intermissionReadyButton.addEventListener('click', () => void setNextGameReady()); dom.intermissionStartButton.addEventListener('click', () => void confirmNextGameStart()); dom.intermissionLeaveButton.addEventListener('click', () => dom.intermissionLeaveDialog.showModal()); dom.intermissionLeaveForm.addEventListener('submit', event => { if (event.submitter?.value !== 'confirm') return; event.preventDefault(); dom.intermissionLeaveDialog.close('confirm'); void leaveNextGameTable(); }); dom.nextGameConfirmForm.addEventListener('submit', submitNextGameStart);
tournamentRoundButton.addEventListener('click', () => void competitionHub.openTournamentClock().catch(showTableRequestError));
returnToTournamentButton.addEventListener('click', () => void competitionHub.returnToTournament().catch(showTableRequestError));
dom.nextGameStarter.addEventListener('change', () => void chooseNextGameStarter());
dom.nextGameConfirmDialog.addEventListener('cancel', event => { if (nextGameStartPending) event.preventDefault(); });
dom.nextGameConfirmDialog.addEventListener('close', () => { nextGameConfirmation = null; dom.nextGameConfirmDialog.removeAttribute('closedby'); });
dom.victoryDialog.addEventListener('click', () => { if (victoryDismissReady && dom.victoryDialog.open) advanceEndGameFlow(victoryKey(state?.gameResult)); }); dom.achievementDialog.addEventListener('close', () => {
  if (dom.achievementDialog.dataset.catchUpId) {
    delete dom.achievementDialog.dataset.catchUpId;
    void appearanceCatchUp.dismiss();
    return;
  }
  const gameKey = dom.achievementDialog.dataset.gameKey;
  unlockedAchievementsByGame.delete(gameKey);
  void beginIntermission(gameKey);
});
dom.commanderDamageDetails.addEventListener('click', () => { const player = activePlayer(); if (player) openCommanderSourceDialog(player, { readOnly: true }); });
$('#quickFeedbackForm').addEventListener('submit', async event => { event.preventDefault(); const response = event.submitter?.value; const until = Date.now() + (response === 'skip' ? 30 : 7) * 24 * 60 * 60 * 1000; localStorage.setItem('fivefold-arc:quick-feedback-until', String(until)); if (response !== 'skip') await transport.recordQuickFeedback({ response }); $('#quickFeedbackDialog').close(); });
dom.viewCelebrationButton.addEventListener('click', () => { shownVictoryKey = null; dom.gameMenu.hidden = true; renderVictory(); });
transport.addEventListener('status', event => { renderConnection(event.detail); renderMutationAvailability(); if (dom.nextGameConfirmDialog.open) renderNextGameConfirmation(); });
let observedLifeEpoch;
transport.addEventListener('state', event => {
  const changedGame = observedLifeEpoch !== event.detail?.lifeEpoch;
  observedLifeEpoch = event.detail?.lifeEpoch;
  if (!changedGame && !countersLocked(event.detail?.lifecycle, event.detail?.pendingFinish)) return;
  lifeBatcher.clear();
  optimisticLifeDelta = 0;
});
transport.addEventListener('state', event => { if (event.detail?.seats?.length) { const previousTossKey = coinTossKey(state?.lastCoinToss); const previousRollKey = startingPlayerRollKey(state?.turn?.startingPlayerRoll); const previousTurnKey = state?.turn?.lastHandoff ? `${state.turn.lastHandoff.handedOffAt}:${state.turn.lastHandoff.toSeatId}` : null; state = stateFromSnapshot(event.detail); if (awaitingConfirmedResync && transport.status === 'connected') { awaitingConfirmedResync = false; const presentation = connectionPresentation({ status: 'connected', resynced: true }); dom.syncBanner.textContent = presentation.syncMessage; dom.syncBanner.hidden = false; clearTimeout(syncBannerTimer); syncBannerTimer = setTimeout(() => { dom.syncBanner.hidden = true; }, 5000); } const nextRollKey = startingPlayerRollKey(state.turn.startingPlayerRoll); const nextTurnKey = state.turn.lastHandoff ? `${state.turn.lastHandoff.handedOffAt}:${state.turn.lastHandoff.toSeatId}` : null; const expectedTableView = tableViewForState(); if (expectedTableView.hidden && (!pendingTableCreation || (pendingTableCreation.code === state.podCode && pendingTableCreation.foreground)) && backgroundTableEpoch !== transport.sessionEpoch) showView(expectedTableView); if (nextTurnKey && nextTurnKey !== previousTurnKey && nextTurnKey !== lastTurnHandoffKey) { lastTurnHandoffKey = nextTurnKey; showTurnHandoff(); } if (nextRollKey && nextRollKey !== previousRollKey && nextRollKey !== lastStartingRollKey) { lastStartingRollKey = nextRollKey; showStartingPlayerRoll(state.turn.startingPlayerRoll); } else if (coinTossKey(state.lastCoinToss) && coinTossKey(state.lastCoinToss) !== previousTossKey) { const dialog = coinTossDialogRequested; coinTossDialogRequested = false; showCoinToss(state.lastCoinToss, { dialog }); } else render(); } });
transport.addEventListener('state', event => { const roomCode = event.detail?.code; if (!roomCode || reportedDiagnostics.has(roomCode)) return; reportedDiagnostics.add(roomCode); setTimeout(() => recordClientDiagnostic('session_started'), 0); });
transport.addEventListener('state', event => { if (event.detail?.seats?.length) void applySelectedAppearance(); });
transport.addEventListener('state', event => competitionHub.observeTable(event.detail));
// On reload WebKit can fire pagehide first. Submit the pending life change
// immediately and skip the optional visibility report for a departing page.
let tablePageDeparting = false;
window.addEventListener('pagehide', event => {
  tablePageDeparting = true;
  if (event.persisted) void lifeBatcher.flush();
  else lifeBatcher.flushOnExit(change => transport.finishLifeOnExit(change));
});
window.addEventListener('pageshow', () => { tablePageDeparting = false; });
document.addEventListener('visibilitychange', () => {
  const hidden = document.visibilityState === 'hidden';
  if (hidden) void lifeBatcher.flush();
  if (!tablePageDeparting) recordClientDiagnostic('visibility_changed');
  if (hidden) return;
  scheduleViewportMetrics();
  void transport.resume();
});
window.addEventListener('error', event => recordClientDiagnostic('unhandled_error', { errorCode: diagnosticErrorCode(event.error) }));
window.addEventListener('unhandledrejection', event => recordClientDiagnostic('unhandled_error', { errorCode: diagnosticErrorCode(event.reason) }));
dom.startingRollCanvas?.addEventListener('webglcontextlost', () => recordClientDiagnostic('webgl_context_lost'));
transport.addEventListener('protocolerror', () => recordClientDiagnostic('protocol_error'));
if (practiceRelease === null && 'serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});
const deepJoinCode = new URLSearchParams(location.search).get('join');
const deepCompetitionFragment = parseCompetitionFragment(location.hash);
const parsePublicLink = hash => parseIntroductionFragment(hash) || parseComePlayFragment(hash) || parsePlayingNowFragment(hash)
  || parseIntroductionReportFragment(hash) || parseComePlayReportFragment(hash) || parseNearbyPlayerReportFragment(hash)
  || parseNearbyPodReportFragment(hash) || parseExternalAttendanceFragment(hash);
const deepIntroduction = parsePublicLink(location.hash);
pendingIntroductionLink = deepIntroduction;
startupIntroductionPending = !!deepIntroduction;
if (!appearancePreviewMode) {
  let restoringTable;
  if (/^[A-Z0-9]{6}$/i.test(deepJoinCode || '')) void openJoinCode(deepJoinCode);
  else if (deepCompetitionFragment) { if (!deepCompetitionFragment.viewerToken) clearActiveTable(); }
  else restoringTable = recoverActiveTable();
  void Promise.resolve(restoringTable).finally(() => { gameAlerts.tableReady(); requestActivityReady = true; });
  window.addEventListener('online', recoverActiveTable);
  window.addEventListener('hashchange', () => {
    const introduction = parsePublicLink(location.hash);
    startupIntroductionPending = false;
    pendingIntroductionLink = introduction;
    if (introduction) { history.replaceState(null, '', location.pathname + location.search); openPendingIntroduction(); return; }
    const fragment = parseCompetitionFragment(location.hash);
    if (fragment) { if (!fragment.viewerToken) clearActiveTable(); cancelActiveTableRecovery(); }
  });
}
if (!appearancePreviewMode) {
  void loadGameDefaultLayout();
  void loadPublishedSkinChoices();
  if (isStagingEnvironment) void loadStagingAppearanceReview();
}
const initialAccountReady = new Promise(resolve => {
  if (appearancePreviewMode) { resolve(); return; }
  void restoreSavedAccountSession(resolve).finally(() => {
    introductionRestoreReady = true;
    if (pendingIntroductionLink) { history.replaceState(null, '', location.pathname + location.search); openPendingIntroduction(); }
  });
});
if (!appearancePreviewMode) void competitionHub.init();
if (appearancePreviewMode) {
  transport.useLocal();
  state = createState({ playerCount: 4, ownerName: 'Mira', podCode: 'STUDIO' });
  const startedAt = Date.now();
  state.turn = { ...state.turn, gameStarted: true, gameStartedAt: startedAt, turnStartedAt: startedAt, startingPlayerSeatId: 0 };
  showView(dom.game); render();
  document.documentElement.classList.add('appearance-preview');
  // Only named local fixtures can influence this read-only document. The same
  // production cosmetic renderer handles both selected skins and Studio drafts.
  document.querySelector('main').inert = true;
  document.querySelector('.brand-bar').inert = true;
  document.querySelectorAll('dialog').forEach(dialog => { dialog.inert = true; });
  let activeAppearanceSkin = null, refreshPhoneLayoutEditor = () => {};
  const previewGameLayoutReady = practiceRelease === null ? loadGameDefaultLayout() : Promise.resolve();
  let previewRenderRevision = 0;
  async function showAppearanceFixture(skin) {
    const revision = ++previewRenderRevision;
    await previewGameLayoutReady;
    if (revision !== previewRenderRevision) return;
    const fixture = normalizePreviewFixture(skin);
    closeGameMenu();
    closeGameOverlays();
    transport.useLocal();
    const prismatic = skin.rendererVersion === 2 && ['prismatic-glass','art-regions'].includes(skin.commanderTreatment);
    const ownerColors = [prismatic ? skin.previewCommanderColors ?? ['U', 'R'] : []];
    if (prismatic && Array.isArray(skin.previewPartnerColors)) ownerColors.push(skin.previewPartnerColors);
    state = createState({
      playerCount: fixture.players, ownerName: 'Mira', podCode: 'STUDIO',
      ownerCommanderCount: ownerColors.length, ownerCommanderColors: ownerColors
    });
    if (prismatic) {
      const otherColors = [skin.previewInspectedColors ?? ['W', 'B'], ['G'], ['U', 'B'], ['W', 'R'], []];
      state.players.slice(1).forEach((player, index) => { player.commanderColors = [normaliseIdentity(otherColors[index])]; });
      if (Array.isArray(skin.previewInspectedColors)) state.activePlayerId = state.players[1].id;
    }
    if (fixture.state === 'offline') {
      // Fixed display fixture: real disconnected/disabled presentation, with
      // the adapter still local and no room, seat token, or network connection.
      state.localSimulation = false; state.hostSeatId = 0;
      transport.seatId = 0; transport.status = 'disconnected';
    }
    const startedAt = Date.now();
    state.turn = { ...state.turn, gameStarted: fixture.state !== 'lobby', gameStartedAt: startedAt, turnStartedAt: startedAt, startingPlayerSeatId: 0 };
    state.lifecycle.status = fixture.state === 'lobby' ? 'lobby' : 'playing';
    if (fixture.state === 'end') {
      state.lifecycle.status = 'complete';
      state.gameResult = { winnerSeatId:0,reason:'declared_winner',decidedAt:startedAt,declarationDetail:'The table declared a winner.' };
      shownVictoryKey = null;
    }
    state.mode = fixture.mode; state.turnSeatId = fixture.state === 'other' ? 'P2' : 'P1';
    const previewPlayer = activePlayer();
    if (fixture.state === 'status') previewPlayer.poison = 8;
    if (fixture.state === 'longLabels') {
      state.mode = 'life'; previewPlayer.name = 'Alexandria Starlight'; previewPlayer.life = 1040;
      state.players.find(player => player !== previewPlayer).name = 'Maximilian Brightwater';
    }
    if (fixture.state === 'eliminated') previewPlayer.life = 0;
    if (fixture.state === 'radiationDialog') { state.mode = 'radiation'; previewPlayer.radiation = 3; }
    if (fixture.state === 'commanderDialog') state.mode = 'commander';
    interfaceStyle = skin.interfaceStyle === 'dial' ? 'dial' : 'button';
    applyGameDefaultLayout();
    document.documentElement.style.colorScheme = ['light','dark'].includes(skin.previewColorScheme) ? skin.previewColorScheme : '';
    applyPublishedSkin(skin);
    showTableView(); render();
    renderConnection(fixture.state === 'offline' ? 'disconnected' : 'local');
    if (fixture.state === 'menu') { dom.gameMenu.hidden = false; dom.moreButton.setAttribute('aria-expanded','true'); }
    if (fixture.state === 'radiationDialog') {
      dom.radiationDetail.textContent = 'You have 3 radiation counters. Mill that many cards, then enter the nonland cards milled.';
      dom.radiationNonlandCount.max = '3'; dom.radiationNonlandCount.value = '0'; dom.radiationDialog.showModal();
    }
    if (fixture.state === 'commanderDialog') openCommanderSourceDialog(state.players[0],{readOnly:true});
    if (fixture.state === 'dialog') { dom.customLifeAmount.value = ''; dom.customLifeDialog.showModal(); }
    if (fixture.state === 'error') { dom.connectionDetail.textContent = 'The table server could not complete that request. Check the connection and try again.'; dom.connectionDialog.showModal(); }
    applyPublishedSkinArt();
    document.documentElement.dataset.previewFixture = fixture.state;
    document.documentElement.dataset.previewPlayers = String(fixture.players);
    document.documentElement.dataset.previewMode = fixture.mode;
    refreshPhoneLayoutEditor();
    // Acknowledgement lets preflight measure the requested fixture after its
    // actual renderer and fonts have settled, instead of trusting labels.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (window.parent !== window) window.parent.postMessage({ type: 'fivefold-arc:appearance-rendered', requestId: skin.previewRequestId, state: fixture.state, mode: fixture.mode, players: fixture.players }, location.origin);
    }));
  }
  if (practiceRelease !== null) {
    document.querySelector('main').hidden = true;
    void import('./appearance-practice.js').then(({openPractice}) => openPractice(practiceRelease, {
      start: async skin => {
        activeAppearanceSkin = {...skin, previewPlayers:4, previewMode:'life', previewState:'turn'};
        await showAppearanceFixture(activeAppearanceSkin);
      },
      snapshot: () => ({style:interfaceStyle, inspected:state.activePlayerId, owner:state.ownerPlayerId,
        seats:state.players.map(player => ({id:player.id, name:displayName(player), identities:player.commanderColors}))}),
      changeStyle: style => {
        interfaceStyle = style === 'dial' ? 'dial' : 'button';
        applyGameDefaultLayout(); applyPublishedSkin(activeAppearanceSkin); render();
      },
      changeColors: (seat, identities) => {
        const player = state.players.find(item=>item.id===seat);
        if (!player || !transport.localMode) return;
        const names = identities.map((_,slot)=>player.commanderNames[slot] || '');
        setLocalCommanderSetup(player,identities.length,names,identities.map(normaliseIdentity));
      },
    })).catch(() => {
      const message = document.createElement('p');
      message.setAttribute('role', 'status');
      message.textContent = 'Practice could not open. Start a new phone test in the desktop Studio.';
      document.querySelector('main').after(message);
      document.documentElement.dataset.releasePractice = 'closed';
    });
  } else window.addEventListener('message', event => {
    const expected = window.parent !== window ? window.parent : window;
    if (!previewMessageAllowed(event, location.origin, expected) || event.data?.type !== 'fivefold-arc:appearance-skin') return;
    const skin = event.data.skin; if (!skin || typeof skin !== 'object' || Array.isArray(skin)) return;
    activeAppearanceSkin = structuredClone(skin);
    void showAppearanceFixture(activeAppearanceSkin);
  });
  if (practiceRelease === null && phoneLayoutSessionId) {
    let phoneEditPending = false, phoneEditRevision = 0;
    const phoneLayoutChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(`fivefold-arc:phone-layout:${phoneLayoutSessionId}`) : null;
    const applyPhoneLayoutBroadcast = event => { const skin = event.data?.type === 'fivefold-arc:phone-layout-sync' ? event.data.skin : null; if (skin && !phoneEditPending) window.postMessage({ type: 'fivefold-arc:appearance-skin', skin }, location.origin); };
    phoneLayoutChannel?.addEventListener('message', applyPhoneLayoutBroadcast);
    const editorStyle = document.createElement('style'); editorStyle.textContent = 'html.appearance-preview .phone-layout-editor{position:fixed;z-index:30;right:10px;bottom:calc(12px + env(safe-area-inset-bottom));left:10px;max-height:48dvh;overflow:auto;padding:12px;border:1px solid var(--brass);border-radius:10px;background:rgb(16 16 15 / .96);box-shadow:0 14px 40px #000c;pointer-events:auto;color:var(--ink)}html.appearance-preview .phone-layout-editor header{display:flex;justify-content:space-between;gap:8px;align-items:center}html.appearance-preview .phone-layout-editor strong{color:var(--brass);font-size:.82rem}html.appearance-preview .phone-layout-editor button,.phone-layout-editor-launcher{min-height:32px;padding:5px 8px;border:1px solid var(--brass-dark);border-radius:5px;background:var(--surface);color:var(--ink);font-weight:800}.phone-layout-editor-launcher{position:fixed;z-index:30;right:10px;bottom:calc(12px + env(safe-area-inset-bottom));pointer-events:auto}.phone-layout-editor details{margin-top:8px;border-top:1px solid var(--line)}.phone-layout-editor summary{padding:8px 0;color:var(--brass);font-size:.75rem;font-weight:800}.phone-layout-editor label{display:grid;grid-template-columns:1fr auto;gap:6px;align-items:center;margin:8px 0;color:var(--ink);font-size:.72rem}.phone-layout-editor input,.phone-layout-editor select{accent-color:var(--brass)}.phone-layout-editor input[type=range]{width:120px}.phone-layout-editor output{color:var(--brass);font-size:.7rem}'; document.head.append(editorStyle);
    const editor = document.createElement('aside'); editor.className = 'phone-layout-editor'; editor.setAttribute('aria-label', 'Phone Layout Editor'); editor.innerHTML = '<header><strong>Phone Layout Editor</strong><button type="button" data-phone-editor-close>Hide</button></header><details open><summary>Choose layout</summary><label>Controls <select data-phone-layout-style><option value="button">Button controls</option><option value="dial">Dial controls</option></select></label></details><details open><summary>Center readout</summary><label>Life total size <output data-phone-output="lifeNumberScale"></output><input data-phone-layout-field="lifeNumberScale" type="range" min="75" max="140" step="5"></label><label>Life total left/right <output data-phone-output="lifeNumberOffsetX"></output><input data-phone-layout-field="lifeNumberOffsetX" type="range" min="-14" max="14" step="2"></label><label>Life total up/down <output data-phone-output="lifeNumberOffsetY"></output><input data-phone-layout-field="lifeNumberOffsetY" type="range" min="-14" max="14" step="2"></label><label>Seal size <output data-phone-output="centerSealScale"></output><input data-phone-layout-field="centerSealScale" type="range" min="60" max="150" step="5"></label></details><details><summary>Cards & controls</summary><label>Card corners <output data-phone-output="seatRadius"></output><input data-phone-layout-field="seatRadius" type="range" min="0" max="24" step="2"></label><label>Button corners <output data-phone-output="buttonRadius"></output><input data-phone-layout-field="buttonRadius" type="range" min="0" max="24" step="2"></label><label>Turn position <output data-phone-output="turnOffsetY"></output><input data-phone-layout-field="turnOffsetY" type="range" min="-12" max="12" step="2"></label><label>Life buttons <output data-phone-output="controlsOffsetY"></output><input data-phone-layout-field="controlsOffsetY" type="range" min="-12" max="12" step="2"></label></details>';
    const editorLauncher = document.createElement('button'); editorLauncher.type = 'button'; editorLauncher.className = 'phone-layout-editor-launcher'; editorLauncher.textContent = 'Edit layout'; editorLauncher.hidden = true; document.body.append(editor, editorLauncher);
    const phonePlacementDetails = document.createElement('details'); phonePlacementDetails.innerHTML = '<summary>Place game regions</summary><p class="phone-layout-note">Choose a real game region, then adjust its visual position. Game actions stay protected.</p><label>Region <select data-phone-placement-region><option value="podStrip">Player cards</option><option value="counterReadout">Life total and center</option><option value="dialSurface">Dial surface</option><option value="commanderDamage">Commander damage cards</option><option value="turnActions">End turn area</option><option value="adjustControls">Life change buttons</option><option value="customLife">Custom life button</option><option value="commanderTax">Commander card</option><option value="modeNav">Bottom navigation</option></select></label><label>Left / right <output data-phone-placement-output="x"></output><input data-phone-placement-field="x" type="range" min="-32" max="32" step="2"></label><label>Up / down <output data-phone-placement-output="y"></output><input data-phone-placement-field="y" type="range" min="-36" max="36" step="2"></label><label>Size <output data-phone-placement-output="scale"></output><input data-phone-placement-field="scale" type="range" min="85" max="115" step="1"></label><button type="button" data-phone-placement-reset>Reset selected region</button>'; editor.append(phonePlacementDetails);
    let phoneSaveTimer = null;
    const phoneLayout = () => activeAppearanceSkin?.modeLayouts?.[activeAppearanceSkin.interfaceStyle === 'dial' ? 'dial' : 'button'];
    let phoneEditorExpanded = true;
    const refreshPhoneEditor = () => { const readOnly = activeAppearanceSkin?.previewReadOnly || activeAppearanceSkin?.id === '__neutral_arc__'; editor.hidden = Boolean(readOnly || !phoneEditorExpanded); editorLauncher.hidden = Boolean(readOnly || phoneEditorExpanded); const layout = phoneLayout(); if (!layout) return; editor.querySelector('[data-phone-layout-style]').value = activeAppearanceSkin.interfaceStyle === 'dial' ? 'dial' : 'button'; editor.querySelectorAll('[data-phone-layout-field]').forEach(input => { input.value = layout[input.dataset.phoneLayoutField] ?? input.min; const output = editor.querySelector(`[data-phone-output="${input.dataset.phoneLayoutField}"]`); if (output) output.value = `${input.value}${input.dataset.phoneLayoutField.endsWith('Scale') ? '%' : 'px'}`; }); const region = editor.querySelector('[data-phone-placement-region]')?.value || 'podStrip', placement = layout.componentLayout?.[region] || { x: 0, y: 0, scale: 100 }; editor.querySelectorAll('[data-phone-placement-field]').forEach(input => { input.value = placement[input.dataset.phonePlacementField] ?? 0; const output = editor.querySelector(`[data-phone-placement-output="${input.dataset.phonePlacementField}"]`); if (output) output.value = `${input.value}${input.dataset.phonePlacementField === 'scale' ? '%' : 'px'}`; }); };
    refreshPhoneLayoutEditor = refreshPhoneEditor;
    const savePhoneLayout = () => {
      const skin = structuredClone(activeAppearanceSkin), revision = ++phoneEditRevision; phoneEditPending = true; clearTimeout(phoneSaveTimer);
      phoneSaveTimer = setTimeout(async () => {
        try {
          const response = await fetch(`/api/appearance-studio/phone-layout/${phoneLayoutSessionId}`, { method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({skin}) });
          if (!response.ok) throw new Error('Could not sync this layout.');
          phoneLayoutUpdatedAt = Math.max(phoneLayoutUpdatedAt,(await response.json()).updatedAt || 0);
        } catch { /* The edited snapshot stays on this page for another adjustment. */ }
        finally { if (revision === phoneEditRevision) phoneEditPending = false; }
      },180);
    };
    const applyPhoneLayout = () => { if (activeAppearanceSkin?.previewReadOnly || activeAppearanceSkin?.id === '__neutral_arc__') return; window.postMessage({ type: 'fivefold-arc:appearance-skin', skin: activeAppearanceSkin }, location.origin); refreshPhoneEditor(); savePhoneLayout(); };
    editor.querySelector('[data-phone-layout-style]').addEventListener('input', event => { activeAppearanceSkin.interfaceStyle = event.target.value === 'dial' ? 'dial' : 'button'; applyPhoneLayout(); }); editor.querySelectorAll('[data-phone-layout-field]').forEach(input => input.addEventListener('input', event => { const layout = phoneLayout(); if (!layout) return; layout[event.target.dataset.phoneLayoutField] = Number(event.target.value); activeAppearanceSkin[event.target.dataset.phoneLayoutField] = Number(event.target.value); applyPhoneLayout(); })); editor.querySelector('[data-phone-placement-region]').addEventListener('input', refreshPhoneEditor); editor.querySelectorAll('[data-phone-placement-field]').forEach(input => input.addEventListener('input', event => { const layout = phoneLayout(); if (!layout) return; const region = editor.querySelector('[data-phone-placement-region]').value; layout.componentLayout ||= {}; layout.componentLayout[region] ||= { x: 0, y: 0, scale: 100 }; layout.componentLayout[region][event.target.dataset.phonePlacementField] = Number(event.target.value); applyPhoneLayout(); })); editor.querySelector('[data-phone-placement-reset]').addEventListener('click', () => { const layout = phoneLayout(); if (!layout) return; layout.componentLayout ||= {}; layout.componentLayout[editor.querySelector('[data-phone-placement-region]').value] = { x: 0, y: 0, scale: 100 }; applyPhoneLayout(); }); editor.querySelector('[data-phone-editor-close]').addEventListener('click', () => { phoneEditorExpanded = false; refreshPhoneEditor(); }); editorLauncher.addEventListener('click', () => { phoneEditorExpanded = true; refreshPhoneEditor(); });
    let phoneLayoutUpdatedAt = 0;
    const loadPhoneLayout = async () => { if (phoneEditPending) return; try { const response = await fetch(`/api/appearance-studio/phone-layout/${phoneLayoutSessionId}`); if (!response.ok) return; const session = await response.json(); if (phoneEditPending || session.updatedAt <= phoneLayoutUpdatedAt) return; phoneLayoutUpdatedAt = session.updatedAt; window.postMessage({ type: 'fivefold-arc:appearance-skin', skin: session.skin }, location.origin); setTimeout(refreshPhoneEditor, 0); } catch {} }; void loadPhoneLayout(); setInterval(loadPhoneLayout, 1200);
  }
  if (window.parent !== window) window.parent.postMessage({ type: 'fivefold-arc:appearance-preview-ready' }, location.origin);
}
