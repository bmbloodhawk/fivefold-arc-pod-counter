import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { commanderFallbackLabel, commanderSourceSections } from './commander-source-flow.js';

const root = new URL('./', import.meta.url);
const html = await readFile(new URL('index.html', root), 'utf8');
const app = await readFile(new URL('app.js', root), 'utf8');
const accountAuth = await readFile(new URL('account-auth.js', root), 'utf8');
const styles = await readFile(new URL('styles.css', root), 'utf8');
const dialStyles = await readFile(new URL('dial-layout.css', root), 'utf8');
const feedbackPage = await readFile(new URL('feedback.html', root), 'utf8');
const layoutInvariants = await readFile(new URL('../UI_LAYOUT_INVARIANTS.md', root), 'utf8');
const newAccoladeAssets = await Promise.all(['second-serving', 'back-in-the-fight', 'commander-crossfire', 'hazard-pay', 'power-surge', 'hot-zone', 'the-dice-chose', 'table-trilogy'].map(name => readFile(new URL(`assets/accolades/${name}.png`, root))));

test('phone layout uses the visible viewport and prevents browser text inflation from changing geometry', () => {
  assert.match(html, /interactive-widget=resizes-content/);
  assert.match(styles, /-webkit-text-size-adjust: 100%; text-size-adjust: 100%/);
  assert.match(styles, /--app-viewport-height: 100dvh/);
  assert.match(styles, /min-height: var\(--app-viewport-height\)/);
  assert.match(app, /function syncViewportMetrics\(\)/);
  assert.match(app, /function scheduleViewportMetrics\(\)/);
  assert.match(app, /window\.visualViewport\?\.addEventListener\('resize', scheduleViewportMetrics/);
  assert.doesNotMatch(app, /visualViewport\?\.addEventListener\('scroll'/);
});

test('double taps cannot trigger browser zoom anywhere in the counter while pinch zoom remains available', () => {
  assert.match(styles, /html \{[\s\S]*touch-action: manipulation/);
  assert.doesNotMatch(html, /user-scalable=no|maximum-scale=1/);
  assert.match(app, /document\.addEventListener\('touchend',[\s\S]*?event\.preventDefault\(\);[\s\S]*?capture: true, passive: false/);
  assert.match(app, /document\.addEventListener\('dblclick', event => event\.preventDefault\(\), \{ capture: true \}\)/);
});

test('shared life sends one net adjustment for a rapid correction burst', () => {
  assert.match(app, /new LifeAdjustmentBatcher\(\{ delayMs: 300,/);
  assert.match(app, /lifeBatcher\.add\(delta\)/);
  assert.match(app, /document\.addEventListener\('visibilitychange',[\s\S]*?lifeBatcher\.flush\(\)/);
  assert.match(app, /optimisticLifeDelta -= delta;\s*try \{\s*const result = await transport\.adjust\(\{ counter: 'life', delta, operationId \}\)/);
  assert.match(app, /if \(result\.ignored \|\| result\.local \|\| result\.locked\) \{ discardPending\(\); if \(result\.locked\) confirmLifeChange\(ownerPlayerId\); return result; \}/);
});

test('a suspended table drops queued taps when it resumes in another game', async () => {
  const { LifeAdjustmentBatcher } = await import('./life-adjustment-batcher.js');
  const events = new Map(), sent = [], first = Promise.withResolvers();
  const lifeBatcher = new LifeAdjustmentBatcher({ operationId: () => 'test-life-operation',
    send: change => { sent.push(change.delta); return first.promise; } });
  const context = { transport: { addEventListener: (name, callback) => events.set(name, callback) },
    lifeBatcher, optimisticLifeDelta: 0, countersLocked: () => false };
  const start = app.indexOf('let observedLifeEpoch');
  const source = app.slice(start, app.indexOf("transport.addEventListener('state', event => { if (event.detail?.seats", start));
  runInNewContext(source, context);
  const game = lifeEpoch => events.get('state')({ detail: { lifeEpoch } });
  game('first');
  lifeBatcher.add(-3); const saving = lifeBatcher.flush();
  lifeBatcher.add(1); context.optimisticLifeDelta = 1;
  game('first');
  assert.equal(lifeBatcher.delta, 1);
  const suspended = lifeBatcher.flush();
  game('second');
  assert.equal(context.optimisticLifeDelta, 0);
  first.resolve({ saved: true });
  await Promise.all([saving, suspended]);
  assert.deepEqual(sent, [-3]);
});

test('table navigation sends pending life before teardown and keeps normal background and return behavior', () => {
  const source = app.slice(app.indexOf('let tablePageDeparting = false;'), app.indexOf("window.addEventListener('error', event => recordClientDiagnostic"));
  const events = new Map(), log = [];
  const listen = (name, callback) => events.set(name, callback);
  const document = { visibilityState: 'visible', addEventListener: listen };
  let pending = 1;
  runInNewContext(source, {
    window: { addEventListener: listen }, document,
    lifeBatcher: { flush() { if (pending) log.push(pending--); }, flushOnExit() { log.push('exit'); this.flush(); } },
    recordClientDiagnostic: kind => log.push(kind),
    scheduleViewportMetrics: () => log.push('resize'), transport: { resume: () => log.push('resume') },
  });
  const visibility = state => { document.visibilityState = state; events.get('visibilitychange')(); };
  events.get('pagehide')({ persisted: true });
  assert.deepEqual(log, [1]);
  visibility('hidden');
  assert.deepEqual(log, [1]);
  events.get('pageshow')();
  visibility('visible');
  assert.deepEqual(log.splice(1), ['visibility_changed', 'resize', 'resume']);
  pending = 1;
  visibility('hidden');
  events.get('pagehide')({ persisted: false });
  assert.deepEqual(log, [1, 1, 'visibility_changed', 'exit']);
});

test('turn status shows the shared table turn in its existing compact status row', () => {
  assert.match(app, /dom\.lastTurnSummary\.textContent = `TURN \$\{Math\.max\(1, Number\(state\.turn\.turnNumber\) \|\| 1\)\}/);
  assert.match(app, /turnNumber: 1/);
});

test('joining keeps optional commander setup out of the primary claim path', () => {
  assert.match(html, /STEP 2 OF 4/);
  assert.match(html, /STEP 3 OF 4/);
  assert.match(html, /STEP 4 OF 4/);
  assert.match(html, /id="joinStepTwoNext"[^>]*>Next: your name/);
  assert.match(html, /id="joinStepThreeNext"[^>]*>Next: commander/);
  assert.match(html, /id="joinSignInDeckButton"[^>]*>Sign in to use a saved deck/);
  assert.match(html, /Claim this seat/);
  assert.match(app, /function showJoinStep\(step\)/);
  assert.match(app, /joinSignInDeckButton'\)\.hidden = true/);
  assert.doesNotMatch(html, /Preview join locally/);
});

test('developer tools stay hidden until a host unlocks them with the protected portal key', () => {
  assert.match(html, /id="quickTestButton"[^>]*hidden/);
  assert.match(html, /id="localSimulationField"[^>]*hidden/);
  assert.match(html, /id="developerModeDialog"/);
  assert.match(app, /const DEVELOPER_MODE_KEY = 'fivefold-arc:developer-mode';/);
  assert.match(app, /\/api\/developer\/access/);
  assert.match(app, /dom\.podLabel\.addEventListener\('pointerdown'/);
  assert.match(app, /developerMode && developerHost\(\)/);
  assert.match(app, /const developerMenuVisible = developerMode && developerHost\(\);/);
  assert.match(app, /dom\.playtestRecapButton\.hidden = !developerMenuVisible;/);
  assert.match(app, /dom\.savedPlaytestsButton\.hidden = !developerMenuVisible;/);
  assert.match(app, /dom\.fieldTestButton\.hidden = !developerMenuVisible \|\| state\.localSimulation \|\| !state\.turn\.gameStarted;/);
  assert.match(app, /dom\.markDevelopmentButton\.hidden = !developerMenuVisible;/);
});

test('manual card-data refresh remains in the protected developer page and opens the scheduled workflow', () => {
  assert.match(feedbackPage, /data-tab="card-data"/);
  assert.match(feedbackPage, /id="cardDataPanel" hidden/);
  assert.match(feedbackPage, /refresh-card-identity-index\.yml/);
  assert.match(feedbackPage, /GitHub checks MTGJSON weekly/);
});

test('switching a deck during next-game commander setup applies that deck’s commanders', () => {
  assert.match(app, /let selectedDeckId = ''; let setupDecks = \[\]; let commanderDecks = \[\];/);
  assert.match(app, /commanderDecks = decks;/);
  assert.match(app, /dom\.commanderDeck\.addEventListener\('change', selectCommanderDeck\)/);
  assert.match(app, /renderCommanderNameFields\(dom\.gameCommanderNames, commanderNames\.length, commanderNames, identities\)/);
});

test('updating a pod confirms only entered commander names that have not already been checked', () => {
  assert.match(app, /async function confirmUnresolvedCommanderDetails\(container, count, isCurrent = \(\) => true\)/);
  assert.match(app, /input\.dataset\.commanderLookupFailed === 'true'/);
  assert.match(app, /input\.dataset\.commanderLookupFailed = 'true';/);
  assert.match(app, /status\.textContent = error\.message \|\| 'Commander not found\. Check the spelling and try again\.'/);
  assert.match(app, /dom\.saveCommanderCountButton\.textContent = draft\.nextGame \? 'Save without colors' : 'Update without colors';/);
  assert.match(app, /event\.preventDefault\(\);[\s\S]*await confirmUnresolvedCommanderDetails\(dom\.gameCommanderNames, count(?:,|\))/);
  assert.match(app, /dom\.saveCommanderCountButton\.textContent = nextGame \? 'Save changes' : 'Update this pod';[\s\S]*dom\.saveCommanderCountButton\.disabled = false;[\s\S]*dom\.commanderCountDialog\.showModal\(\)/);
});

test('joining explains the claimed-seat boundary and normalizes the join code', () => {
  assert.match(html, /id="joinSeatClaim"/);
  assert.match(app, /This phone will control only \$\{seat\}/);
  assert.match(app, /toUpperCase\(\)\.replace\(\/\[\^A-Z0-9\]\/g, ''\)/);
});

test('the host lobby makes sharing the primary next setup action', () => {
  assert.doesNotMatch(html, /POD CREATED · INVITE PLAYERS/);
  assert.match(html, /Players: choose <strong>Join a table<\/strong>, then enter this code\./);
  assert.match(html, /id="lobbyInviteCode"/);
  assert.match(html, /id="copyLobbyJoinLinkButton"[^>]*>Copy invite link/);
  assert.ok(
    html.indexOf('id="lobbyControls"') < html.indexOf('id="podStrip"'),
    'the invite controls appear before the player seats while the pod is waiting'
  );
  assert.match(app, /dom\.lobbyInviteCode\.textContent = state\.podCode/);
  assert.match(app, /dom\.copyLobbyJoinLinkButton\.addEventListener\('click', \(\) => copyJoinLink\(dom\.copyLobbyJoinLinkButton\)\)/);
});

test('connection status does not duplicate the pod code from the waiting lobby', () => {
  assert.match(app, /dom\.connectionDetail\.textContent = presentation\.detail;/);
  assert.doesNotMatch(app, /Pod \$\{state\.podCode\}; this phone controls/);
  assert.match(html, /<div id="connectionButton" class="connection-pill" role="status"/);
  assert.doesNotMatch(app, /connectionButton\.addEventListener\('click'/);
});

test('a successfully created pod cannot be reported as a connection error during rendering', () => {
  const creation = app.slice(app.indexOf("$('#createForm').addEventListener('submit'"), app.indexOf("$('#joinForm').addEventListener"));
  assert.match(creation, /result = await transport\.createRoom\([\s\S]*?catch \(error\) \{\s*if \(creation\.foreground[^\n]*showError\(error\);\s*return;\s*}\s*finally \{/);
  const confirmed = creation.slice(creation.indexOf('if (result.ignored) return;'));
  assert.match(confirmed, /if \(creation\.foreground\) showSharedGame\(result\.snapshot\);[\s\S]*?await competitionHub\.tableCreated\(creation\.code, creation\.group\)\.catch\(/);
  assert.ok(creation.indexOf('showSharedGame(result.snapshot)') > creation.indexOf('} finally {'), 'rendering stays outside the creation request catch');
});

test('creating a table is distinct from starting a game', () => {
  assert.match(html, /name="gameFormat" value="commander" checked/);
  assert.match(html, /name="gameFormat" value="casual"/);
  assert.match(html, /id="customStartingLife"[^>]*min="1" max="999"/);
  assert.match(app, /function updateFormatSetup\(\)/);
  assert.match(app, /gameFormat === 'commander' \? Number\(form\.get\('commanderCount'\)\) : 1/);
  assert.match(html, /STEP 1 OF 4/);
  assert.match(html, /STEP 2 OF 4/);
  assert.match(html, /STEP 3 OF 4/);
  assert.match(html, /STEP 4 OF 4[\s\S]*?Table appearance[\s\S]*?Round limit/);
  assert.doesNotMatch(html, /Extra settings\. Defaults are ready to create\./);
  assert.match(html, /id="createDeckField" class="select-field" hidden>My deck/);
  assert.match(html, /class="create-step commander-setup-step" data-create-step="3"/);
  assert.match(app, /function sortSetupDecks\(decks\) \{ return \[\.\.\.decks\]\.sort\(\(left, right\) => Number\(right\.favorite\) - Number\(left\.favorite\)/);
  assert.match(app, /\[dom\.createDeck, dom\.joinDeck\]\.forEach\(select => \{ select\.innerHTML = options; select\.value = ''; \}\)/);
  assert.match(html, /name="deckCommanderCount" value="2"/);
  assert.match(styles, /\.setup-form:has\(\.commander-setup-step:not\(\[hidden\]\)\) \{ margin-top: 16px; \}/);
  assert.match(styles, /\.commander-setup-step \.dialog-actions \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); gap: 6px; margin-top: 8px; \}/);
  assert.match(html, /id="createStepThreeSkip"[^>]*>Skip for now/);
  assert.match(app, /Enter colors manually/);
  assert.match(app, /Keep without colors/);
  assert.match(app, /commanderNames = deck\?\.commanderNames\?\.length \? deck\.commanderNames/);
  assert.match(app, /const name = names\[slot\] \?\? prior\?\.name \?\? '';/);
  assert.match(html, /<button class="primary-action" type="submit">Create table<\/button>/);
  assert.match(html, /id="startGameButton"[^>]*>Start game · P1 goes first/);
});

test('the lobby explains its two-player start threshold and what happens to empty seats', () => {
  assert.match(html, /Start with 2 or more players\./);
  assert.match(app, /dom\.startGameButton\.disabled = starting \|\| !isHost \|\| claimedPlayers\.length < 2;/);
});

test('turn cues offer explicit sound and vibration modes with an iPhone support note', () => {
  assert.match(html, /id="turnCueDialog"/);
  assert.match(html, /value="sound"><span>Single ding/);
  assert.match(html, /value="vibrate"><span>Vibrate/);
  assert.match(html, /value="both"><span>Both/);
  assert.match(html, /including many iPhones/);
  assert.match(app, /function cueMode\(turn = state\?\.turn\)/);
  assert.match(app, /mode === 'vibrate' \|\| mode === 'both'/);
  assert.match(app, /mode === 'sound' \|\| mode === 'both'/);
  assert.match(app, /function prepareTurnCueAudio\(preview = false, mode = cueMode\(\), force = false\)/);
  assert.match(app, /window\.webkitAudioContext/);
  assert.match(app, /prepareTurnCueAudio\(false, mode\);/);
  assert.match(app, /document\.addEventListener\('pointerdown', primeTurnCueOnTap\);/);
});

test('Community taps leave audio alone unless Table entry, play or seat recovery needs the gesture', () => {
  const source = app.match(/function primeTurnCueOnTap\(event\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(source);
  const calls = [];
  const context = { state: null, transport: {}, activeTableRecoveryEpoch: null, pendingTableCreation: null,
    cueMode: () => 'off', prepareTurnCueAudio: (...args) => calls.push(args) };
  const prime = runInNewContext(source + '\nprimeTurnCueOnTap', context);
  const tap = (...ancestors) => prime({ target: { closest: selectors => selectors.split(', ').some(s => ancestors.includes(s)) } });
  tap('.home-account-actions');
  tap('#competitionDialog');
  assert.deepEqual(calls, []);
  tap('#createPodButton');
  tap('#joinPodButton');
  for (const control of ['#podCreateTable', '#podJoinTable', '#podJoinTableForm', '[data-join-active]', '[data-create-table]', '[data-join-table]']) {
    tap('#competitionDialog', control);
  }
  context.state = {}; tap('#competitionDialog'); context.state = null;
  context.transport.roomCode = 'fixture'; tap('.home-account-actions'); context.transport.roomCode = null;
  context.activeTableRecoveryEpoch = 0; tap('.home-account-actions'); context.activeTableRecoveryEpoch = null;
  context.pendingTableCreation = {}; tap('#competitionDialog');
  assert.deepEqual(calls, Array.from({ length: 12 }, () => [false, 'off', true]));
});

test('declaring an alternate winner offers an optional visible reason without a redundant celebration close button', () => {
  assert.match(html, /id="winnerCondition"[\s\S]*value="alternate_win">Alternate card win/);
  assert.match(html, /id="winnerReason"[^>]*maxlength="160"/);
  assert.match(html, /How did they win\?/);
  assert.doesNotMatch(html, />Close celebration</);
  assert.match(app, /declarationDetail: declarationDetail \|\| null/);
  assert.match(app, /transport\.declareWinner\(winnerSeatId, declarationDetail, winCondition\)/);
});

test('a saved active-pod seat rejoins directly without repeating identity setup', () => {
  assert.match(html, /A saved seat on this phone rejoins automatically\./);
  assert.match(app, /const reclaimableSeats = snapshot\.seats\.filter\(seat => seat\.claimed && transport\.hasStoredReclaimToken\(code, seat\.seatId\)\);/);
  assert.match(app, /dom\.joinCodeStatus\.textContent = `Rejoining \$\{seat\.name \|\| `P\$\{seat\.seatId \+ 1\}`\}…`;/);
  assert.match(app, /transport\.claimRoom\(\{ code, seatId: seat\.seatId, name: seat\.name, commanderCount: seat\.commanderCount, commanderNames: seat\.commanderNames, commanderColors: seat\.commanderColors \}\)/);
  assert.match(app, /if \(result\?\.snapshot\) \{ showSharedGame\(result\.snapshot\); return true; \}/);
});

test('guest play is available on arrival and account actions start disabled', () => {
  assert.match(html, /id="playActions" class="action-stack">/);
  assert.match(html, /id="createPodButton" class="primary-action" type="button">Create a table/);
  assert.match(html, /id="joinPodButton" class="primary-action" type="button">Join a table/);
  assert.match(html, /id="myGamesButton"[^>]*\sdisabled>My profile/);
  assert.match(html, /id="myDecksButton"[^>]*\sdisabled>My decks/);
  assert.match(html, /id="accountSignedInStatus" class="account-signed-in" role="status">Signed out/);
  assert.match(html, /id="joinPodButton"[\s\S]*id="signInButton"[^>]*>Sign in for profile and decks/);
  assert.doesNotMatch(html, /Continue as guest/);
});

test('the landing page explains the privacy boundary without overclaiming record retention', () => {
  assert.doesNotMatch(html, /PHONE-FIRST PLAYTEST/);
  assert.match(html, /Test build · Guest play is always available/);
  assert.match(html, /You can optionally sign in to save your own games and decks\./);
  assert.match(html, /href="privacy\.html"/);
});

test('the host lobby has one default start action and keeps alternate first-player choices secondary', () => {
  assert.match(html, /id="startGameButton"[^>]*>Start game · P1 goes first/);
  assert.match(html, /<details id="firstPlayerOptions" class="lobby-options">/);
  assert.match(html, /<summary>Choose a different first player<\/summary>/);
  assert.match(app, /Start game · \$\{displayName\(firstPlayer\)\} goes first/);
});

test('saved tables and QR links return players to a pod without sharing seat credentials', () => {
  assert.match(html, /id="savedTables"/);
  assert.match(html, /Show join QR/);
  assert.match(html, /id="joinQrImage"/);
  assert.match(app, /SAVED_TABLES_KEY/);
  assert.match(app, /searchParams\.set\('join', state\.podCode\)/);
  assert.match(app, /join-qr\.svg/);
  assert.doesNotMatch(html, /reclaimToken/);
});

test('the shared home table list offers a confirmed device-only clear', () => {
  const savedTablesSection = html.match(/<section id="savedTables"[\s\S]*?<\/section>/)?.[0];
  assert.match(savedTablesSection, /id="clearPastTablesButton"[^>]*>Clear past tables/);
  const dialog = html.match(/<dialog id="clearPastTablesDialog"[\s\S]*?<\/dialog>/)?.[0];
  assert.match(dialog, /this device/);
  assert.match(dialog, /value="cancel"[^>]*autofocus>Cancel/);
  assert.match(dialog, /value="confirm"[^>]*>Clear list/);
});

test('the local four-player demo expires after a generous idle period instead of restoring stale timers', () => {
  assert.match(app, /const LOCAL_DEMO_IDLE_TIMEOUT_MS = 24 \* 60 \* 60 \* 1000;/);
  assert.match(app, /Date\.now\(\) - lastInteractionAt > LOCAL_DEMO_IDLE_TIMEOUT_MS/);
  assert.match(app, /localStorage\.removeItem\(LOCAL_DEMO_STATE_KEY\); return null;/);
  assert.match(app, /state\.localDemoLastInteractionAt = Date\.now\(\);/);
});

test('seat connection state remains a compact symbol at every pod size', () => {
  assert.doesNotMatch(styles, /seat-state::before \{ content: attr\(title\)/);
  assert.match(app, /stateSymbol = isWaiting \? '○' : isOffline \? '×'/);
});

test('card advisor is title-first and keeps rules advice distinct from a judge ruling', () => {
  assert.match(html, /id="cardCameraDialog"/);
  assert.match(html, /Card rules & interaction/);
  assert.match(html, /id="firstCardTitle"/);
  assert.match(html, /id="interactionSituation"/);
  assert.match(html, /this is not a judge ruling/);
  assert.match(app, /createInteractionAdvice/);
  assert.match(app, /lookupCardTitles/);
  assert.match(app, /lookupCardInteraction/);
  assert.match(app, /Commander Spellbook/);
  assert.match(app, /No established interaction was found/);
  assert.match(app, /event\.submitter\?\.value === 'close'/);
  assert.match(styles, /\.card-advisor-dialog/);
  assert.match(styles, /#cardCameraDialog \{[\s\S]*overflow-y: auto/);
});

test('card advisor Close always dismisses without requiring a lookup input', () => {
  assert.match(html, /<button value="close" class="secondary-action" formnovalidate>Close<\/button>/);
  assert.match(app, /dom\.cardAdvisorForm\.addEventListener\('submit', event => \{ if \(event\.submitter\?\.value === 'close'\) return;/);
});

test('custom-life cancellation bypasses an empty required amount', () => {
  assert.match(html, /<button id="cancelCustomLifeButton" type="button" class="secondary-action">Cancel<\/button>/);
  assert.equal((html.match(/id="cancelCustomLifeButton"/g) || []).length, 1);
});

test('the life readout stays together and the tax action cannot overlap custom life', () => {
  assert.match(html, /class="counter-readout"[\s\S]*id="modeTitle"[\s\S]*id="mainValue"[\s\S]*id="counterContext"/);
  assert.match(html, /id="turnBanner"[\s\S]*class="counter-stage"[\s\S]*id="turnActions"[\s\S]*id="sourcePanel"[\s\S]*id="adjustControls"[\s\S]*id="customLifeButton"[\s\S]*id="commanderTaxQuickButton"[\s\S]*id="modeNav"/);
  assert.match(styles, /#turnActions \{ position: relative; z-index: 4; margin-top: -32px; margin-bottom: 20px; \}/);
  assert.match(dialStyles, /#gameView \.counter-readout \{[^}]*text-align: center/);
  assert.match(dialStyles, /\.counter-readout \.main-value \{[^}]*top: 47\.8%; left: 50%/);
  assert.match(dialStyles, /\.counter-readout \.counter-context \{[^}]*top: 77%/);
  assert.doesNotMatch(styles, /\.counter-readout[^}]*translateY/);
  assert.match(styles, /\.custom-life-button, \.commander-tax-quick \{ margin-top: 2px; \}/);
  assert.match(styles, /A turn adds one action, not a different screen/);
  assert.match(styles, /\.game-shell\[data-your-turn="true"\] \.counter-stage \{ min-height: 318px; margin-top: 0; margin-bottom: 0; \}/);
  assert.match(dialStyles, /#gameView\[data-interface-style="button"\] \.dial-assembly \{[^}]*--button-art-size: var\(--button-circle-diameter[^}]*top: var\(--button-circle-center-y, 50%\)/);
  assert.match(styles, /\.game-shell\[data-your-turn="true"\] \.commander-tax-quick \{ transform: none; margin-bottom: 0; \}/);
});

test('commander damage keeps the entry controls independent of source count', () => {
  assert.doesNotMatch(app, /sources\.map\(source => \{ const value = commanderValue\(player, source\.id\)/);
  assert.match(app, /const source = selectedSourceFor\(player\);/);
  assert.match(styles, /\.source-panel \{ grid-template-columns: 1fr; gap: 4px; margin: 2px 0 7px; \}/);
});

test('commander damage keeps one defender context while choosing a source', () => {
  assert.match(html, /id="commanderSourceDialog"/);
  assert.match(html, /id="commanderSourceList"/);
  assert.match(app, /function sourceChoiceLabel\(source\)/);
  assert.match(app, /commanderFallbackLabel\(source, owner\)/);
  assert.match(app, /function openCommanderSourceDialog\(player\)/);
  assert.match(html, /<h2 id="commanderSourceTitle">Choose commander<\/h2>/);
  assert.match(app, /dom\.commanderSourceDetail\.textContent = `Damage received by \$\{displayPlayer\(player\)\}`;/);
  assert.match(app, /<h3>Choose the commander<\/h3>/);
  assert.match(app, /\$\{displayPlayer\(player\)\} has taken/);
  assert.match(app, /data-source-choice=/);
  assert.match(app, /dom\.commanderSourceDialog\.close\('selected'\); render\(\);/);
  assert.match(app, /id="changeCommanderSourceButton"/);
  assert.match(styles, /\.commander-source-dialog \{[\s\S]*height: min\(100dvh, 760px\)/);
  assert.match(styles, /\.commander-source-list \{[\s\S]*overflow-y: auto/);
  assert.match(styles, /\.selected-source-button \{[\s\S]*min-height: 40px/);
  assert.match(styles, /\.source-panel:not\(\.commander-source-pair\) \.selected-source-button \{[\s\S]*grid-column: 1 \/ -1;[\s\S]*width: 100%;/);
  assert.match(styles, /\.source-panel\.commander-source-pair \{[\s\S]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(app, /dom\.game\.dataset\.counterMode = state\.mode/);
  assert.match(styles, /\.game-shell\[data-counter-mode="commander"\] #turnActions \{ margin-top: 2px; transform: none; \}/);
  // Browser geometry checks cover the live controls. These guards keep the
  // removed fixed-stack accounting from returning alongside the shared layout.
  assert.match(dialStyles, /#turnActions \{ order: 1; position: static;/);
  assert.match(dialStyles, /> \.side-seats \{ order: 2;/);
  assert.match(dialStyles, /> \.source-panel \{ order: 3; position: static;/);
  assert.doesNotMatch(app, /dataset\.dialCommanderSourceHeight|dataset\.dialSideSeatCount/);
});

test('the host can record a non-life player elimination without choosing a winner', () => {
  assert.match(html, /id="eliminatePlayerButton"[^>]*>Mark player eliminated/);
  assert.match(html, /id="eliminatePlayerReason"/);
  assert.match(html, /value="milled_out">Milled out/);
  assert.match(app, /function openEliminatePlayer\(\)/);
  assert.match(app, /transport\.eliminatePlayer\(targetSeatId, reason, detail\)/);
});

test('a long Commander warning wraps on phones and reconnect refreshes availability without rebuilding the counter', () => {
  assert.match(dialStyles, /:is\(\.life-change-indicator, \.status-message\) \{[^}]*white-space: normal; overflow-wrap: anywhere;/);
  assert.doesNotMatch(app, /dom\.connectionDetail\.textContent = \$\{presentation\.detail\}[\s\S]{0,220}if \(state && !dom\.game\.hidden\) render\(\);/);
  assert.match(app, /function renderMutationAvailability\(\)/);
  assert.match(app, /transport\.addEventListener\('status', event => \{ renderConnection\(event\.detail\); renderMutationAvailability\(\); if \(dom\.nextGameConfirmDialog\.open\) renderNextGameConfirmation\(\); \}\);/);
});

test('a seated player can update only their own displayed name after the game starts', () => {
  assert.match(html, /id="editPlayerNameButton"[^>]*>Change my name/);
  assert.match(html, /id="editPlayerNameDialog"/);
  assert.match(html, /id="editPlayerName"[^>]*maxlength="24"/);
  assert.match(app, /function openEditPlayerName\(\)/);
  assert.match(app, /transport\.mutate\(\{ name \}\)/);
});

test('commander source helpers keep every source grouped and name unnamed partners', () => {
  const players = Array.from({ length: 8 }, (_, index) => ({ id: `P${index + 1}`, commanderCount: index === 2 ? 2 : 1 }));
  const sources = players.flatMap(player => Array.from({ length: player.commanderCount }, (_, index) => ({ id: `${player.id}-${index + 1}`, ownerPlayerId: player.id, slot: index ? 'B' : 'A' })));
  const sections = commanderSourceSections({ sources, players, defenderDamage: { 'P1-1': 4, 'P5-1': 2 }, turnSeatId: 'P3', turnTrackingEnabled: true });
  assert.equal(sections.groups.length, 8);
  assert.deepEqual(sections.suggested.map(source => source.id), ['P3-1', 'P3-2']);
  assert.deepEqual(sections.recent.map(source => source.id), ['P1-1', 'P5-1']);
  assert.ok(sections.groups.find(group => group.owner.id === 'P1').sources.some(source => source.id === 'P1-1'));
  assert.equal(commanderFallbackLabel({ ownerPlayerId: 'P3', slot: 'A' }, players[2]), "P3's commander 1");
  assert.equal(commanderFallbackLabel({ ownerPlayerId: 'P3', slot: 'B' }, players[2]), "P3's commander 2");
  assert.equal(commanderSourceSections({ sources, players, defenderDamage: {}, turnSeatId: 'P3', turnTrackingEnabled: false }).suggested.length, 0);
});

test('commander player cards remain stable life references while the selected defender owns the damage view', () => {
  assert.match(app, /state\.mode === 'commander' \? player\.life : currentValue\(player\)/);
  assert.doesNotMatch(app, /function commanderSeatCardValue\(/);
  assert.doesNotMatch(styles, /\.pod-seat\.commander-seat-source/);
});

test('selecting a saved deck uses its saved commander colors before any lookup', () => {
  assert.match(app, /const container = joining \? dom\.joinCommanderNames : dom\.createCommanderNames/);
  assert.match(app, /const identities = savedDeckCommanderColors\(deck, commanderNames\.length\)/);
  assert.match(app, /renderCommanderNameFields\(container, commanderNames\.length, commanderNames, identities\)/);
  assert.match(app, /if \(identities\.length !== commanderNames\.length\) void confirmUnresolvedCommanderDetails\(container, commanderNames\.length\)/);
});

test('every player has a confirmed route home that preserves their reclaimable seat', () => {
  assert.match(html, /id="leaveTableButton"[^>]*>Leave table/);
  assert.match(html, /id="leaveTableDialog"/);
  assert.match(html, /Your seat stays reserved here so you can rejoin from this device\./);
  assert.match(app, /function leaveTable\(\)/);
  assert.match(app, /dom\.confirmLeaveTableButton\?\.addEventListener\('click', leaveTable\)/);
});

test('life changes and low-life warnings do not reflow the fixed play surface', () => {
  assert.match(dialStyles, /\.counter-readout \.main-value \{[^}]*position: absolute;[^}]*min-width: 0;/);
  assert.match(dialStyles, /:is\(\.life-change-indicator, \.status-message\) \{[^}]*position: absolute;[^}]*--counter-feedback-top/);
  assert.doesNotMatch(styles, /\.main-value[^}]*min-width: 3ch/);
  // Warning/preview slot ownership is exercised against actual render code in counter-readability.test.mjs and life-preview.test.mjs.
  assert.match(app, /\$\{safetyStatus\} · \$\{sign\}\$\{Math\.abs\(lifeChange\.delta\)\} LIFE/);
  assert.doesNotMatch(app, /SYNCED JUST NOW/);
});

test('the elimination mark is an overlay, not a layout row', () => {
  assert.match(html, /id="lethalMark" class="lethal-mark" hidden><img src="assets\/elimination-skull-v1\.png" alt="">/);
  assert.match(html, /id="eliminationOutcome" class="elimination-outcome" hidden/);
  assert.match(styles, /Elimination is a visible state, never a new layout row[\s\S]*artwork shares[\s\S]*behind the readout/);
  assert.match(dialStyles, /#gameView \.lethal-mark \{ top: 50%; left: 50%;[^}]*translate\(-50%, -50%\)/);
  assert.match(styles, /\.lethal-mark img \{[\s\S]*opacity: \.46;/);
  assert.match(app, /ELIMINATION_ART = \{ life: 'assets\/elimination-skull-v1\.png', poison: 'assets\/elimination-skull-poison-v1\.png', commander: 'assets\/elimination-skull-commander-v1\.png' \}/);
  assert.match(styles, /\.main-value\.elimination-placeholder \{ visibility: hidden; \}[\s\S]*\.elimination-outcome \{ position: absolute; z-index: 3;/);
  assert.match(dialStyles, /#gameView \.counter-readout \{[^}]*z-index: 4;/);
  assert.match(app, /detail: `COMMANDER DAMAGE · \$\{displaySource\(lethalSource\)\}`, art: 'commander'/);
  assert.match(app, /detail: 'POISON', art: 'poison'/);
  assert.match(app, /detail: 'LIFE TOTAL 0', art: 'life'/);
  assert.match(app, /dom\.lethalImage\.src = ELIMINATION_ART\[player\.eliminationOutcome\.art\] \|\| ELIMINATION_ART\.life/);
  assert.match(app, /state\.players\.forEach\(evaluatePlayer\)[\s\S]*!player\.eliminated/);
});

test('counter titles clear the number without reflowing the fixed readout', () => {
  assert.match(dialStyles, /\.counter-readout \.counter-mode \{[^}]*top: 22%; left: 50%/);
  assert.doesNotMatch(styles, /\.counter-mode[^}]*translateY/);
});

test('large-pod side seats keep their visible card as the tap target', () => {
  assert.match(dialStyles, /#gameView \.counter-readout \{[^}]*pointer-events: none;/);
});

test('turn state keeps the Your Turn active-play geometry as its anchor', () => {
  assert.match(layoutInvariants, /Your Turn.*fixed geometry anchor/s);
  assert.match(layoutInvariants, /must not move the header, table summary, center emblem, mode[\s\S]*counter navigation/);
  assert.match(styles, /HARD LAYOUT INVARIANT: Your Turn is the geometry anchor/);
  assert.match(styles, /\.game-shell \.counter-stage,[\s\S]*\.game-shell\[data-your-turn="true"\] \.counter-stage,[\s\S]*\.game-shell\[data-your-turn="false"\] \.counter-stage/s);
  assert.match(styles, /#turnActions \{[\s\S]*transform: translateY\(-28px\)/);
});

test('three-dot menu uses one selectable row pattern except for intentional control roles', () => {
  assert.match(html, /<aside id="gameMenu" class="game-menu"[\s\S]*id="coinTossButton"[\s\S]*id="resetButton"/);
  assert.match(styles, /Three-dot menu: every selectable destination uses the same full-width/);
  assert.match(styles, /\.game-menu > button:not\(\.menu-close\) \{[\s\S]*min-height: 46px/);
  assert.match(styles, /\.game-menu > button\.danger-text \{/);
});

test('each player can choose a local appearance without changing the shared table skin', () => {
  assert.match(html, /id="deviceAppearanceField"[^>]*hidden/);
  assert.match(html, /id="deviceAppearanceChoice"/);
  assert.match(app, /DEVICE_APPEARANCE_KEY = 'fivefold-arc:device-appearance'/);
  assert.match(app, /Use table appearance/);
  assert.match(html, /Only this device\. It never changes the table or anyone else’s screen\./);
  assert.match(app, /setDeviceAppearanceChoice\(dom\.deviceAppearanceChoice\.value\)/);
});

test('the three-dot menu captures its own scrolling instead of scrolling the game behind it', () => {
  assert.match(styles, /\.game-menu \{[\s\S]*overscroll-behavior: contain[\s\S]*touch-action: pan-y/);
  assert.match(styles, /html\.game-menu-open, body\.game-menu-open \{ overflow: hidden/);
  assert.match(app, /new MutationObserver\(syncGameMenuScrollLock\)\.observe\(dom\.gameMenu/);
});

test('touch feedback is local, optional, and never part of game state', () => {
  assert.match(html, /id="toggleTouchFeedbackButton"/);
  assert.match(app, /fivefold-arc:touch-feedback/);
  assert.match(app, /navigator\.vibrate\?\.\(12\)/);
  assert.match(app, /document\.addEventListener\('pointerup'/);
  assert.match(styles, /Shared tactile visual response/);
  assert.match(styles, /Routine game taps must not be interpreted as browser double-tap zooms/);
  assert.match(styles, /button \{ touch-action: manipulation;/);
  assert.match(styles, /#gameView\[data-counter-mode="commander"\] \{ touch-action: manipulation; \}/);
});

test('the confirmed winner, personal accolade, and next-game setup are separate stages', () => {
  assert.match(html, /id="victoryDialog"[\s\S]*assets\/victory-seal-v1\.png[\s\S]*id="victoryEyebrow"[\s\S]*id="victoryTapHint"[^>]*>Enjoy the win/);
  assert.match(html, /class="victory-winner-copy"[\s\S]*id="personalMatchMoment"[\s\S]*class="victory-dismissal"/);
  assert.match(app, /if \(key !== shownVictoryKey\)/);
  assert.match(app, /if \(!result \|\| \(!winner && !timedDraw && !tied\)\) \{ shownVictoryKey = null; victoryStage = 'winner';/);
  assert.match(app, /const youWon = winner\?\.id === actingSeatId/);
  assert.match(app, /victoryDismissReady && dom\.victoryDialog\.open/);
  assert.match(styles, /\.victory-art \{[\s\S]*object-position: center 31%/);
  assert.doesNotMatch(styles, /\.victory-art \{[^}]*opacity:/);
  assert.doesNotMatch(styles, /\.victory-art \{[^}]*mix-blend-mode:/);
  assert.match(styles, /#victoryDialog \{[\s\S]*height: var\(--app-viewport-height\)/);
  assert.match(styles, /#victoryDialog\[data-stage="accolade"\] \.victory-winner-copy \{ display: none;/);
  assert.match(app, /function accoladeArtUrl\(title\).*assets\/accolades/s);
  assert.match(app, /function winnerArtUrl\(winner, gameKey\).*last-one-standing.*table-monarch.*arc-victor/s);
  assert.match(app, /winnerArtUrl\(winner, key\)/);
  assert.match(app, /dom\.personalMatchArt\.hidden = !art;/);
  assert.match(app, /accoladeArtUrl\(art\)/);
  assert.match(html, /YOUR ACCOLADE/);
  assert.doesNotMatch(html, /id="nextGameButton"/);
  assert.match(app, /function finishEndGameFlow\(key\)/);
  assert.match(app, /if \(!showAchievementUnlocks\(key\)\) void beginIntermission\(key\);/);
  assert.match(html, /id="intermissionPanel"[\s\S]*id="intermissionReadyButton"[\s\S]*id="intermissionStartButton"/);
  assert.match(styles, /\.personal-match-art \{[\s\S]*background-size: cover/);
  assert.doesNotMatch(styles, /\.personal-match-art \{[^}]*opacity:/);
});

test('expanded match moments include their own original accolade illustrations', () => {
  assert.equal(newAccoladeAssets.length, 8);
  newAccoladeAssets.forEach(asset => assert.ok(asset.length > 1_000_000));
});

test('achievements follow the personal match accolade before the ready screen', () => {
  assert.match(html, /id="achievementDialog"[\s\S]*ACHIEVEMENT UNCOVERED[\s\S]*id="achievementUnlockList"/);
  assert.match(app, /function showAchievementUnlocks\(gameKey\)/);
  assert.match(app, /unlockedAchievementsByGame\.set\(gameKey, unlockedAchievements\)/);
  assert.match(app, /function advanceEndGameFlow\(key\)/);
  assert.match(app, /dom\.achievementDialog\.addEventListener\('close'[\s\S]*?void beginIntermission\(gameKey\)/);
  assert.match(app, /const achievementCardHtml = \(achievement, showNew = false\)/);
  assert.match(app, /unlocked\.map\(achievement =>/);
  assert.match(styles, /\.achievement-card\[data-rarity="legendary"\]/);
  assert.match(styles, /\.achievement-card\[data-rarity="epic"\]/);
});

test('private feedback review includes a non-personal insights tab', () => {
  assert.match(feedbackPage, /data-tab="insights">Test insights/);
  assert.match(feedbackPage, /Automatic metrics come from qualified standard games in Diagnostics/);
  assert.match(feedbackPage, /excludes names, room codes, device identifiers, raw taps, and free-text observations/);
  assert.match(feedbackPage, /\/api\/feedback\/insights/);
});

test('shared-table players can send bounded feedback without developer access', () => {
  assert.match(html, /id="playtestNotesButton" type="button" hidden>Send feedback/);
  assert.match(html, /id="playtestNotesDialog"[\s\S]*?<h2 id="playtestNotesTitle">Send feedback<\/[h2][\s\S]*?id="playtestNoteText" maxlength="500" required[\s\S]*?>Send feedback<\/button>/);
  assert.match(app, /dom\.playtestNotesButton\.hidden = state\.localSimulation/);
  assert.doesNotMatch(app, /\[dom\.playtestNotesButton, dom\.playtestRecapButton/);
});

test('private feedback preserves room and game context for debugging', () => {
  assert.match(feedbackPage, /Diagnostic context/);
  assert.match(feedbackPage, /Room \$\{escapeHtml\(note\.roomCode \|\| 'unavailable'\)\}/);
  assert.match(feedbackPage, /Game \$\{escapeHtml\(note\.gameId \|\| 'unavailable'\)\}/);
});

test('developer diagnostics are protected and limited to retained confirmed table history', () => {
  assert.match(feedbackPage, /data-tab="diagnostics">Diagnostics/);
  assert.match(feedbackPage, /server-confirmed changes and saved table snapshots/);
  assert.match(feedbackPage, /never contains seat credentials, device identifiers, IP addresses, or raw tap data/);
  assert.match(feedbackPage, /\/api\/feedback\/diagnostics/);
  assert.match(feedbackPage, /Recent games/);
  assert.match(feedbackPage, /review opportunity, not a confirmed defect/);
  assert.match(feedbackPage, /Accolade decisions/);
  assert.match(feedbackPage, /selection\.selectionReason/);
});

test('standard tables remain the default while hosts can exclude development runs', () => {
  assert.match(html, /id="markDevelopmentButton"/);
  assert.match(app, /Mark development run/);
  assert.match(app, /setSessionKind/);
  assert.match(feedbackPage, /greater of 3 minutes or 25 seconds per recorded pass/);
  assert.match(feedbackPage, /Review this definition after 12 qualified standard tables or 30 days/);
});

test('developer insights distinguish automatic qualified games from host-reported field tests', () => {
  assert.match(feedbackPage, /Automatic · qualified standard games/);
  assert.match(feedbackPage, /Host-reported real-table tests/);
  assert.match(html, /Did the app ever show the table incorrectly\?/);
  assert.match(feedbackPage, /Did the app ever show the table incorrectly\?/);
  assert.match(feedbackPage, /averageQualifiedDurationMs/);
  assert.match(feedbackPage, /No table insights have been recorded yet/);
});

test('host recovery finds the most recent saved host table on this phone without asking for its code', () => {
  assert.match(html, /No table code needed\./);
  assert.match(html, /id="recoverPodButton"[^>]*>Recover my host table/);
  assert.match(app, /function latestRecoverableHostTable\(\)/);
  assert.match(app, /transport\.hostRecoveryPodCodes\(\)/);
  assert.match(app, /This phone does not have a saved host table to recover\./);
  assert.doesNotMatch(app, /Enter the six-character table code first\./);
});

test('signed-in accounts keep private deck details and personal history tools', () => {
  assert.match(html, /id="deckNotes"/);
  assert.match(html, /name="deckColors"/);
  assert.match(html, /id="deckFavorite"/);
  assert.match(html, /id="accountPreferredName"/);
  assert.match(app, /\/api\/account\/preferences/);
  assert.match(app, /profile-tabs/);
  assert.match(html, /Achievements uncovered/);
  assert.match(app, /saved\?\.moment \? saved : transport\.getPersonalMatchMoment/);
  assert.match(app, /More await\./);
  assert.match(app, /achievement-rarity-tabs/);
  assert.match(app, /data-achievement-rarity-tab/);
  assert.match(app, /\/api\/account\/achievements\/viewed/);
  assert.match(app, /achievementCardHtml\(achievement, true\)/);
  assert.match(app, /achievement-card-new/);
  assert.match(styles, /\.achievement-new-mark/);
  assert.match(styles, /\.achievement-card-new/);
  assert.match(styles, /\.achievement-card/);
  assert.match(app, /'Settings'/);
  const profileSettings = app.match(/const profileSettings = \[([^\]]+)\]/);
  assert.ok(profileSettings, 'The profile declares its Settings controls.');
  assert.deepEqual(profileSettings[1].split(',').map(name => name.trim()),
    ['meetupBlocks', 'accountPreferredNameField', 'accountDefaultPlayerCountField', 'accountDefaultRoundLimitField',
    'accountInterfaceStyleField', 'accountPersonalSkinField', 'accountUsePersonalSkinField', 'saveAccountPreferencesButton',
    'exportAccountButton', 'deleteAccountButton', 'signOutButton']);
  assert.match(app, /emailSignInFields\.hidden = true; accountPassword\.value = '';/);
  assert.match(app, /Deck statistics/);
  assert.match(app, /id="gameHistorySearch"/);
  assert.match(app, /data-toggle-archive/);
  assert.match(app, /data-edit-deck/);
  assert.match(app, /function beginDeckEdit\(deckId\)/);
  assert.match(app, /exportDeckSummary/);
  assert.match(html, /id="accountDefaultPlayerCount"/);
  assert.match(html, /id="signOutButton"[^>]*>Sign out/);
  assert.match(app, /signOutAccount/);
  assert.match(app, /Saved\. \$\{preferredName\} will prefill your name when you create or join a pod\./);
  assert.match(app, /myGamesStatus\.setAttribute\('role', 'status'\)/);
});

test('My decks opens the saved library before its separate editor and confirms commander colors', () => {
  assert.ok(html.indexOf('id="savedDeckList"') < html.indexOf('id="deckEditor"'));
  assert.match(html, /id="findDeckColorsButton"/);
  assert.match(html, /id="deckCommanderStatus"/);
  assert.match(html, /id="deckCommanderMatches"[^>]*role="group"[^>]*aria-label="Suggested cards for Commander 1"[^>]*hidden/);
  assert.match(html, /id="deckCommanderMatchesTwo"[^>]*role="group"[^>]*aria-label="Suggested cards for Commander 2"[^>]*hidden/);
  assert.match(app, /async function confirmDeckCommanderColors\(\)/);
  assert.match(app, /const results = await Promise\.allSettled\(names\.map\(lookupCommanderIdentity\)\)/);
  assert.match(app, /const cards = results\.map\(result => result\.value\)/);
  assert.match(app, /deckCommanderColors = cards\.map\(card => normaliseIdentity\(card\.colors\)\)/);
  // Submitted payloads and color fallback are exercised against actual save code in deck-save-races.test.mjs.
  assert.match(app, /setDeckColors\(colors, cards\.map\(card => card\.name\)\);/);
});

test('completed signed-in games save automatically without a final player action', () => {
  assert.match(app, /const saving = saveGameToHistory\(\{ automatic: true, gameKey: key \}\);/);
  assert.match(app, /automaticSavePromises\.set\(key, saving\);/);
  assert.match(app, /if \(!token && !automatic\) \{ const session = await acquireAccountSignIn\(googleAccountSession\);/);
  assert.match(app, /Game saved automatically/);
});

test('radiation is prompted after turn handoff and resolved from the entered mill result', () => {
  assert.match(html, /id="radiationDialog"/);
  assert.match(html, /Nonland cards milled/);
  assert.match(app, /promptRadiationAfterHandoff/);
  assert.match(app, /resolveRadiation\(nonlandCount\)/);
});

test('each phone can choose and preview a turn sound at a personal volume', () => {
  assert.match(html, /id="turnSoundDialog"/);
  assert.match(html, /Soft chime/);
  assert.match(html, /id="turnSoundVolume"/);
  assert.match(app, /function turnSound\(\)/);
  assert.match(app, /playTurnCue\(true\)/);
});

test('email accounts can request a password-reset email', () => {
  assert.match(html, /id="forgotPasswordButton"/);
  assert.match(app, /sendAccountPasswordReset/);
  assert.match(app, /emailSignInButton\.textContent = 'Sign in with email';/);
  assert.match(app, /Enter your email and password, then choose Sign in with email\./);
});

test('email autofill remains in the dialog and can complete sign-in after Face ID', () => {
  assert.match(app, /myGamesDialog\.querySelector\('form'\)\.addEventListener\('submit', event => \{ event\.preventDefault\(\); if \(!event\.submitter && !emailSignInFields\.hidden && accountEmail\.value && accountPassword\.value\) void signInWithEmailPassword\(\); \}\);/);
  assert.match(app, /async function signInWithEmailPassword\(\)/);
  assert.match(app, /async function signInWithEmailPassword\(\) \{\s*if \(ownsProfileSignInUI\(\)\) return;/);
  assert.match(app, /myGamesDialog\.querySelector\('button\[value="close"\]'\)\.addEventListener\('click', \(\) => myGamesDialog\.close\(\)\)/);
});

test('a saved account session checks recovery before loading personal preferences', () => {
  assert.match(accountAuth, /export async function restoredAccountToken\(\)[\s\S]*onAuthStateChanged/);
  const restore = app.slice(app.indexOf('async function restoreSavedAccountSession('), app.indexOf('let profileLoadAttempt'));
  assert.match(app, /if \(appearancePreviewMode\) \{ resolve\(\); return; \}\s*void restoreSavedAccountSession\(resolve\)\.finally/);
  assert.match(restore, /await personalAccountLease\(\{ restore: true \}\)\.finally\(identityReady\);\s*if \(!accountLease \|\| profileEpoch !== awardProfileEpoch \|\| !isPersonalLeaseCurrent\(accountLease\)\) return;/);
  assert.match(restore, /competitionHub\.authChanged\(true, \{ restored: true \}\);\s*renderHomeAccount\(true\);\s*const response = await personalFetch\(accountLease, '\/api\/account\/preferences'/);
});

test('a completed account sign-in goes directly to the pod choice without loading the profile', () => {
  assert.match(app, /async function finishAccountSignIn\(token, registeredLease, profileUI\)/);
  assert.match(app, /if \(!token\) throw new Error\('Sign-in did not return an account session\.'\);[\s\S]*?renderHomeAccount\(true\);/);
  assert.match(app, /await loadSetupDecks\(\);\s*if \(!isPersonalLeaseCurrent\(accountLease\) \|\| !currentUI\(\)\) return;\s*myGamesDialog\.close\(\);/);
  assert.match(app, /else showView\(dom\.landing\);/);
  assert.match(app, /runProfileSignIn\(googleAccountSession, 'Sign-in did not work\.'\)/);
  assert.match(app, /runProfileSignIn\(\(\) => emailAccountSession\(accountEmail\.value, accountPassword\.value\), 'Email sign-in did not work\.'\)/);
  assert.doesNotMatch(app, /showMyGames\(true, true\)/);
});

test('sign-in is a single-purpose gate rather than a detour through the profile', () => {
  assert.match(html, /<h2 id="myGamesTitle">Sign in<\/h2>/);
  assert.match(app, /function openSignIn\(\{ returnToJoin = false \} = \{\}\) \{[\s\S]*Guest play is always available[\s\S]*myGamesDialog\.showModal\(\); \}/);
  assert.match(app, /function openMyProfile\(\) \{\s*prepareProfileLoading\(\);[\s\S]*?myGamesDialog\.showModal\(\);[\s\S]*?void showMyGames\(\);/);
  assert.doesNotMatch(app, /function openSignIn\(\) \{ myGamesDialog\.showModal\(\); showMyGames\(\); \}/);
});

test('signed-in profile hides sign-in controls and clears the password field', () => {
  // Actual visibility at each asynchronous boundary is covered in profile-opening.test.mjs.
  assert.match(app, /function prepareProfileLoading\(\) \{[\s\S]*?\[myGamesSignInButton, emailSignInButton, emailSignInFields, forgotPasswordButton, createAccountButton,[\s\S]*?\.forEach\(control => \{ control\.hidden = true; \}\);\s*accountPassword\.value = '';/);
});

test('signing in for a saved deck returns a QR joiner to the join step', () => {
  assert.match(app, /function openSignIn\(\{ returnToJoin = false \} = \{\}\)/);
  assert.match(app, /pendingSignInReturn = returnToJoin \? \{ view: 'join', code: \$\('#podCode'\)\.value\.trim\(\)\.toUpperCase\(\), step: joinStep \} : null;/);
  assert.match(app, /if \(returnTo\?\.view === 'join'[^\n]*showView\(dom\.joinSeatView\); showJoinStep\(returnTo\.step\);/);
  assert.match(app, /joinSignInDeckButton'\)\.addEventListener\('click', \(\) => openSignIn\(\{ returnToJoin: true \}\)\)/);
});

test('signing out returns the device to guest play without deleting account data', () => {
  assert.match(app, /async function signOut\(\) \{/);
  assert.match(app, /await signOutAccount\(\);/);
  assert.match(app, /clearPrivateDeckState\(\);/);
  assert.match(app, /savedDecks = \[\]; setupDecks = \[\]; commanderDecks = \[\];/);
  assert.match(app, /renderHomeAccount\(false\);/);
  assert.match(app, /signOutButton\.addEventListener\('click', \(\) => void signOut\(\)\)/);
});

test('compact actions use the shared button treatment while removals remain distinct', () => {
  assert.match(styles, /\.text-action, \.back-button \{[\s\S]*border: 1px solid var\(--line\)[\s\S]*text-decoration: none/);
  assert.match(styles, /\.text-action\[data-remove-game\][\s\S]*#deleteAccountButton \{[\s\S]*color: var\(--danger\)/);
});

test('joining a pod can use an on-device QR scan without changing the join flow', () => {
  assert.match(html, /id="scanJoinQrButton"[^>]*>Scan join QR code/);
  assert.match(html, /id="joinQrScannerDialog"/);
  assert.match(html, /id="joinQrScannerVideo"[^>]*playsinline/);
  assert.match(html, /id="joinQrCameraFallback"[^>]*hidden/);
  assert.match(html, /id="joinQrCameraInput"[^>]*accept="image\/\*"[^>]*capture="environment"/);
  assert.match(app, /import \{ JoinQrScanner \} from '\.\/join-qr-scanner\.js\?v=5';/);
  assert.match(app, /dom\.joinQrCameraInput\.addEventListener\('change', event => void readJoinQrCameraPhoto\(event\)\);/);
  assert.match(app, /await openJoinCode\(code\);/);
  assert.match(app, /dom\.joinQrScannerDialog\.addEventListener\('close', stopJoinQrScanner\);/);
});

test('opening the current table removes an older QR join code before a refresh can reopen it', () => {
  assert.match(app, /function clearDeepJoinCode\(\) \{/);
  assert.match(app, /url\.searchParams\.delete\('join'\);/);
  assert.match(app, /function showSharedGame\(snapshot\) \{ clearDeepJoinCode\(\);/);
});
