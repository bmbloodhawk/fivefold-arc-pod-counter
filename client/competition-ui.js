import { meetupTimes } from './meetup-clock.mjs?v=1';
import { validateCommunityPodPage } from './pod-group-request.mjs?v=37';
import { validNearbyAreaId } from './nearby-areas.mjs?v=3';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import { orderFromChoices, finishingChoices, localDateKey, parseCompetitionFragment, setupObservationKey, contextObservationKey, tournamentAttendance, finishedTableTransition } from './competition-model.mjs?v=3';
import { createTournamentRefresh } from './tournament-refresh.mjs?v=2';
import { spectatorBoardHtml, spectatorClockText, spectatorFailure, spectatorTableHtml, spectatorTableClockText } from './tournament-spectator.mjs?v=2';
import { JoinQrScanner } from './join-qr-scanner.js?v=5';
import { podInviteFromQr } from './pod-invite-qr.mjs?v=1';
import { podReportKinds, podReportReasons, validatePodReportResult } from './pod-report-values.mjs?v=3';
import { parseStoreReference, resolveStoreReference, storeReferenceRoute, storeReferenceUnavailable } from './store-reference-request.mjs?v=6';

const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const button = (id, label, primary = false) => `<button type="button" id="${id}" class="${primary ? 'primary-action' : 'secondary-action'}">${escape(label)}</button>`;
const field = (name, label, options = '') => `<label class="select-field">${escape(label)}<input name="${name}" ${options}></label>`;
const readLocal = (key, storage = localStorage) => { try { return JSON.parse(storage.getItem(key) || 'null'); } catch { return null; } };
const writeLocal = (key, value, storage = localStorage) => { try { if (value) storage.setItem(key, JSON.stringify(value)); else storage.removeItem(key); } catch { /* The interface still works without browser storage. */ } };
const dateLabel = timestamp => new Date(timestamp).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const statusLabel = status => ({ left: 'Left early', removed: 'Removed', deleted: 'Deleted member', pending: 'Awaiting host approval', active: '', declined: 'Not entering' })[status] || status;
const reportStateLabel = state => ({ open: 'Needs review', removing: 'Removal pending', dismissed: 'Dismissed', removed: 'Source removed' })[state];

export function createCompetitionHub(adapter) {
  const dialog = document.querySelector('#competitionDialog'), content = document.querySelector('#competitionContent');
  const heading = document.querySelector('#competitionTitle'), status = document.querySelector('#competitionStatus');
  const backButton = document.querySelector('#competitionBack'), closeButton = document.querySelector('#competitionClose');
  const contextButton = document.querySelector('#competitionContextButton'), setupStatus = document.querySelector('#competitionSetupStatus');
  const intermissionButton = document.querySelector('#competitionIntermissionButton');
  const lobbyButton = document.querySelector('#competitionLobbyButton');
  const guestsKey = 'fivefold-arc:event-access', pendingKey = 'fivefold-arc:pending-competition', roomScopesKey = 'fivefold-arc:competition-tables';
  const joinIdsKey = 'fivefold-arc:invite-join-ids';
  const joinIds = readLocal(joinIdsKey, sessionStorage) || {};
  const entryGenerations = new Map();
  const beginEntry = id => { const generation = (entryGenerations.get(id) || 0) + 1; entryGenerations.set(id, generation); return generation; };
  let guests = readLocal(guestsKey) || {}, pending = readLocal(pendingKey, sessionStorage);
  let pendingRevision = 0;
  let enabled = false, podDeletionEnabled = false, podInviteScannerEnabled = false, podConversationEnabled = false, podChallengesEnabled = false, podFriendlyChallengesEnabled = false, podFeedEnabled = false, communityUpdatesEnabled = false, podGameStoriesEnabled = false, back = null, afterSignIn = null, authEpoch = 0, observation = null, syncing = null;
  let podMentionsEnabled = false;
  let storeReferencesEnabled = false, storeConfigRevision = 0;
  let podPlayerToPodHandoffEnabled = false, podToPodHandoffEnabled = false;
  let inviteScanner = null, inviteScanVideo = null, inviteScanEpoch = 0;
  const stopInviteScanner = () => {
    inviteScanEpoch++; inviteScanner?.stop(inviteScanVideo); inviteScanVideo = null;
    const scanButton = content.querySelector('#podInviteScan'); if (scanButton) scanButton.disabled = false;
    const panel = content.querySelector('#podInviteScanPanel');
    if (panel && !panel.hidden) { panel.hidden = true; content.querySelector('#podInviteScanStatus').textContent = 'Camera stopped. Scan again, choose a QR photo, or paste the invite link.'; }
  };
  let context = null, latestSnapshot = null, retrySetup = null, currentInvite = null, retryFragment = null;
  let navigationEpoch = 0, contextAttempt = null, afterClose = null;
  let refreshDrawing = false, viewClock = null, viewClockTick = null, viewer = null, viewStamp = 0, hostViewerLink = null;
  let viewerRequestController = null;
  let conversation = null;
  let ownedPodNames = new Map(), ownedPodNamesLease = null;
  let socialConfigured = false, socialPilot = false, socialAccess, podReportsEnabled = false, reportScreen = false, reportWatch = null;
  const stopConversation = () => {
    const current = conversation; conversation = null;
    try { current?.close(); } catch { /* Retire this owner even if its cleanup fails. */ }
    return current;
  };
  const retireConversation = () => {
    const current = stopConversation();
    if (current?.isScreenCurrent()) {
      back = current.back; backButton.hidden = false;
      message(current.surface === 'public-review' ? 'Public reports closed. Use Back to return Home.'
        : `${current.label || 'Conversation'} closed. Use Back to open it again.`);
    }
  };
  const refresh = createTournamentRefresh({ visible: () => dialog.open && !document.hidden });
  const tableRefresh = createTournamentRefresh({ visible: () => dialog.open && !document.hidden, interval: 2000, minimumInterval: 2000 });
  const stopView = () => { stopConversation(); refresh.stop(); tableRefresh.stop(); viewerRequestController?.abort(); viewerRequestController = null; clearInterval(viewClock); viewClock = null; viewClockTick = null; };
  const startViewClock = tick => { clearInterval(viewClock); viewClockTick = tick; tick(); viewClock = !document.hidden && dialog.open && viewClockTick === tick ? setInterval(tick, 1000) : null; };
  const roomScopes = new Map(Object.entries(readLocal(roomScopesKey, sessionStorage) || {}));
  const rememberRoom = (code, scopeId) => { roomScopes.set(code, scopeId); writeLocal(roomScopesKey, Object.fromEntries(roomScopes), sessionStorage); };
  const session = () => adapter.getSession();
  const message = text => { status.textContent = text; };
  const open = () => { if (!dialog.open) dialog.showModal(); };
  const blocksDismissal = () => (['social', 'nearby', 'nearby-publication', 'public-introduction', 'come-play', 'come-play-browse', 'playing-now',
    'introduction-report', 'come-play-report', 'nearby-player-report', 'nearby-pod-report', 'public-review', 'external-attendance'].includes(conversation?.surface)
    || conversation?.hasComePlay?.()) && conversation.canClose?.() === false;
  const close = next => {
    if (blocksDismissal()) return;
    stopInviteScanner(); stopView(); viewer = null; navigationEpoch++;
    if (reportScreen) { stopReportReview(); content.replaceChildren(); message(''); }
    if (!dialog.open) { if (typeof next === 'function') next(); return; }
    afterClose = typeof next === 'function' ? next : null;
    dialog.close();
  };
  const draw = (title, html, previous = null, { reviewing = false } = {}) => {
    stopInviteScanner();
    if (!reviewing) stopReportReview();
    if (!refreshDrawing) { stopView(); viewer = null; viewStamp++; }
    const focused = refreshDrawing && content.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focused && { id: focused.id, dataset: { ...focused.dataset }, tagName: focused.tagName, text: focused.textContent };
    const scrollTop = content.scrollTop;
    const details = refreshDrawing ? [...content.querySelectorAll('details')].map(node => node.open) : [];
    currentInvite = null;
    content.removeAttribute('aria-busy');
    heading.textContent = title; content.innerHTML = html; message(''); back = previous;
    backButton.hidden = !back; open();
    if (!refreshDrawing) { heading.focus(); content.scrollTop = 0; }
    else {
      content.querySelectorAll('details').forEach((node, index) => { node.open = Boolean(details[index]); });
      const replacement = focusKey && [...content.querySelectorAll('button, input, select, textarea, summary')].find(node =>
        focusKey.id ? node.id === focusKey.id : Object.keys(focusKey.dataset).length
          ? Object.entries(focusKey.dataset).every(([key, value]) => node.dataset[key] === value)
          : node.tagName === focusKey.tagName && node.textContent === focusKey.text);
      replacement?.focus({ preventScroll: true }); content.scrollTop = scrollTop;
    }
  };
  const run = async (action, target) => {
    if (target?.disabled) return;
    stopInviteScanner(); stopView();
    const navigation = ++navigationEpoch;
    const initiallyClosed = !dialog.open;
    if (initiallyClosed) draw('Loading…', '<p>Opening your groups and events…</p>');
    if (target) target.disabled = true;
    content.setAttribute('aria-busy', 'true'); message('Working…');
    try { await action(); }
    catch (error) {
      if (navigation !== navigationEpoch) return;
      message(error.message || 'That did not finish. Try again.');
      if (initiallyClosed) { content.innerHTML = button('hubRetry', 'Try again'); bind('#hubRetry', action); }
    }
    finally { if (target?.isConnected) target.disabled = false; if (navigation === navigationEpoch) content.removeAttribute('aria-busy'); }
  };
  const bind = (selector, action) => content.querySelector(selector)?.addEventListener('click', event => { void run(() => action(event), event.currentTarget); });
  const submit = (selector, action) => content.querySelector(selector)?.addEventListener('submit', event => {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void run(() => action(form, event.currentTarget), event.submitter);
  });
  const accountAccess = () => adapter.getAccountAccess?.();
  const socialEnabled = () => socialConfigured && (!socialPilot || Boolean(socialAccess?.granted
    && adapter.isAccountAccessCurrent?.(socialAccess.lease)));
  function resetSocialAccess() {
    const old = socialAccess;
    socialAccess = undefined;
    old?.cancel?.();
    old?.unused?.close();
  }
  function openSocialFeed() {
    // The first feed can reuse the account check. Requests still fetch
    // current credentials and the server verifies every read independently.
    if (socialEnabled() && socialAccess?.unused) {
      const handle = socialAccess.unused;
      delete socialAccess.unused;
      if (handle.isCurrent()) return handle;
      handle.close();
    }
    return adapter.openCommunitySocial();
  }
  // Public configuration advertises the pilot. Only an account-bound capability
  // can enable its controls. Share one pending check across simultaneous opens.
  function checkSocialAccess() {
    if (!socialPilot || !socialConfigured) return;
    if (socialAccess && adapter.isAccountAccessCurrent?.(socialAccess.lease)) return socialAccess.ready;
    resetSocialAccess();
    const lease = accountAccess();
    if (lease?.status !== 'authorized' || !adapter.isAccountAccessCurrent?.(lease)) return;
    const access = socialAccess = { lease, granted: false };
    access.ready = new Promise(resolve => {
      let handle, done = false;
      function finish(granted = false, definitive = false) {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        delete access.cancel;
        if (socialAccess === access) {
          if (granted) { access.unused = handle; handle = undefined; }
          if (granted || definitive) access.granted = granted;
          else socialAccess = undefined;
        }
        try { handle?.close(); } catch { /* A failed cleanup cannot block Pod access. */ }
        resolve();
      }
      const timeout = setTimeout(finish, 1500);
      access.cancel = finish;
      try {
        handle = adapter.openCommunitySocial();
        Promise.resolve(handle.opened).then(value => {
          if (!done) finish(value?.enabled === true && value.syntheticOnly === true && handle.isCurrent()
            && adapter.isAccountAccessCurrent(lease), value === null);
        }).catch(error => finish(false, error?.status === 403));
      } catch { finish(); }
    });
    return access.ready;
  }
  const entrantCapability = scopeId => guests[scopeId]?.guestToken ?? null;
  const sameSeat = original => {
    const now = session();
    return now.code === original.code && now.seatId === original.seatId
      && now.connectionId === original.connectionId && now.sessionEpoch === original.sessionEpoch;
  };
  const hasPendingTableBinding = code => Boolean(pending && (!pending.forRoomCode || pending.forRoomCode === code));
  const recoveryBlocked = () => Object.assign(new Error('Account recovery needs attention. Open Profile, then retry this group action.'), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
  function checkAccountAccess(lease) {
    if (!adapter.getAccountAccess) return;
    if (!lease || !['guest', 'authorized'].includes(lease.status)) throw recoveryBlocked();
    if (lease.status === 'authorized' && !adapter.isAccountAccessCurrent?.(lease)) throw Object.assign(new Error('Account changed. Retry this group action.'), { code: 'ACCOUNT_RECOVERY_STALE' });
  }
  async function token(lease = accountAccess()) {
    checkAccountAccess(lease);
    if (lease?.status === 'guest') return null;
    let value;
    try { value = await adapter.getAccountToken(lease); }
    catch (error) { checkAccountAccess(lease); throw error; }
    checkAccountAccess(lease);
    if (lease?.status === 'authorized' && !value) throw recoveryBlocked();
    return value;
  }
  async function request(path, { body, watch, method = body !== undefined ? 'POST' : 'GET', scopeId, guestToken, noAccount = false, connectionId, viewAware = true, isCurrent } = {}) {
    const epoch = authEpoch;
    const navigation = navigationEpoch;
    const capability = guestToken || (scopeId && guests[scopeId]?.guestToken);
    const lease = !capability && !noAccount ? accountAccess() : null;
    const personal = !capability && !noAccount;
    const check = () => { if (personal) checkAccountAccess(lease); };
    const accountToken = personal ? await token(lease) : null;
    check();
    if (isCurrent && !isCurrent()) throw Object.assign(new Error('This Table or group changed. Retry from the current Table.'), { code: 'TABLE_SETUP_CHANGED' });
    let response, data;
    try { response = await fetch(path === 'community/feed' ? '/api/community/feed' : `/api/competitions/${path}`, { method, cache: 'no-store',
      ...(watch ? { signal: watch.signal } : {}), headers: {
      ...(watch ? { accept: 'text/event-stream' } : {}),
      ...(accountToken ? { authorization: `Bearer ${accountToken}` } : {}), ...(capability ? { 'x-event-token': capability } : {}),
      ...(connectionId ? { 'x-connection-id': connectionId } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      check();
      data = watch && response.ok && response.headers?.get('content-type') === 'text/event-stream'
        ? await readPrivateSnapshot(response, watch) : await response.json();
      check();
    } catch (error) { check(); throw error; }
    if (viewAware && navigation !== navigationEpoch) throw Object.assign(new Error('This screen was closed or changed.'), { code: 'HUB_NAVIGATION_CHANGED' });
    if (!noAccount && !capability && epoch !== authEpoch) throw new Error('Account changed. Open this screen again.');
    if (!response.ok) throw Object.assign(new Error(data.message || data.error?.message || data.error || 'That request did not finish.'), { status: response.status, code: data.code || data.error?.code });
    return data;
  }
  function signInThen(resume) { afterSignIn = resume; close(() => adapter.openSignIn()); }
  async function needAccount(resume, kind = 'pod', beforeSignIn) {
    const navigation = navigationEpoch; const signedIn = await token();
    if (navigation !== navigationEpoch) return false;
    if (signedIn) return true;
    if (kind === 'public-review') {
      draw('Sign in to review reports', '<p>Use your moderator profile.</p>' + button('hubSignIn', 'Sign in', true));
      bind('#hubSignIn', () => signInThen(resume));
      return false;
    }
    if (kind === 'come-play-browse') {
      draw('Sign in for Come Play', '<p>Sign in with your saved profile to see upcoming events.</p>' + button('hubSignIn', 'Sign in', true));
      bind('#hubSignIn', () => signInThen(resume));
      return false;
    }
    if (kind === 'external-attendance') {
      draw('Sign in for your meetup invitation', '<p>Sign in with your saved profile to open this invitation.</p>' + button('hubSignIn', 'Sign in', true));
      bind('#hubSignIn', () => { beforeSignIn?.(); signInThen(resume); });
      return false;
    }
    if (['playing-now', 'introduction-report', 'come-play-report'].includes(kind)) {
      const report = kind !== 'playing-now';
      draw(report ? 'Sign in to review a report' : 'Sign in for Playing Now',
        (report ? '<p>Sign in with your saved profile to open this report.</p>' : '<p>Sign in with your saved profile to open this status.</p>') + button('hubSignIn', 'Sign in', true));
      bind('#hubSignIn', () => { beforeSignIn?.(); signInThen(resume); });
      return false;
    }
    draw(kind === 'come-play' ? 'Sign in for come-play cards' : kind === 'introduction' ? 'Sign in for public introductions' : kind === 'tournament' ? 'Sign in to host a tournament' : 'Sign in for Pods', `<p>${kind === 'come-play' ? 'Sign in with your saved profile to open this come-play card.' : kind === 'introduction' ? 'Sign in with your saved profile to open this introduction.' : kind === 'tournament' ? 'Sign in to create and manage this tournament. Entrants can continue as guests.' : 'Pods keep private memberships and ratings. Sign in, then choose whether to join.'}</p>${button('hubSignIn', 'Sign in', true)}`);
    bind('#hubSignIn', () => {
      beforeSignIn?.();
      signInThen(resume);
    });
    return false;
  }
  function rememberGuest(event) {
    if (!event.guestToken && event.kind !== 'tournament') return;
    const next = event.guestToken || null;
    if (pending?.id === event.id && entrantCapability(event.id) !== next) pending.entrantChanged = true;
    let savedGuests;
    try { savedGuests = JSON.parse(localStorage.getItem(guestsKey) || '{}'); } catch { /* Entry still works in this view. */ }
    if (savedGuests && (savedGuests[event.id]?.guestToken ?? null) !== next) {
      let storedConflict = false;
      try {
        const stored = JSON.parse(sessionStorage.getItem(pendingKey));
        if (stored?.id === event.id && !stored.entrantChanged) {
          storedConflict = true;
          // A reload must see the retired group choice before it can see the new entrant.
          const retired = JSON.stringify({ ...stored, entrantChanged: true });
          sessionStorage.setItem(pendingKey, retired);
          if (sessionStorage.getItem(pendingKey) !== retired) throw new Error();
        }
      } catch {
        if (storedConflict || pending?.id === event.id) throw new Error('Could not update the pending group on this device. Retry the entrant link.');
        savedGuests = null;
      }
    }
    if (next) {
      guests[event.id] = { id: event.id, name: event.name, guestToken: next };
      if (savedGuests) savedGuests[event.id] = guests[event.id];
    } else {
      // An explicit account entry uses that account's permissions and statistics.
      // Previous guest results remain a separate host-managed entrant.
      delete guests[event.id];
      if (savedGuests) delete savedGuests[event.id];
    }
    if (savedGuests) writeLocal(guestsKey, savedGuests);
  }
  const route = (kind, id, suffix = '') => `${kind}/${encodeURIComponent(id)}${suffix ? '/' + suffix : ''}`;
  const freshness = (interval = 15000, receivedAt = Date.now()) => {
    if (!content.querySelector('#eventFreshness')) content.insertAdjacentHTML('beforeend', '<p class="competition-help" id="eventFreshness" aria-live="off"></p>');
    const age = Math.max(0, Math.floor((Date.now() - receivedAt) / 1000));
    content.querySelector('#eventFreshness').textContent = `${age > interval / 1000 * 3 ? 'Stale · ' : ''}Updated ${age ? `${age} seconds ago` : 'just now'} · Refreshes every ${interval / 1000} seconds while visible.`;
  };
  function watchEvent(id, render, requestOptions = { scopeId: id }) {
    if (refreshDrawing) return;
    freshness();
    const stamp = viewStamp, navigation = navigationEpoch;
    refresh.start(async () => {
      const latest = await request(route('tournament', id), requestOptions);
      if (stamp !== viewStamp || navigation !== navigationEpoch || !dialog.open || document.hidden) return;
      refreshDrawing = true;
      try { render(latest); freshness(); } finally { refreshDrawing = false; }
    }, error => { if (stamp === viewStamp && dialog.open) message(`Automatic refresh stopped: ${error.message} Reopen this screen or use Refresh to try again.`); });
  }

  const feedKey = account => 'fivefold-arc:feed-order:' + account;
  const podRef = id => typeof id === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(id);
  const friendRef = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
  function feedPreferences(key) {
    const saved = readLocal(key);
    const favorites = new Set(Array.isArray(saved?.pods) ? saved.pods.filter(podRef) : []);
    const friendFavorites = new Set(Array.isArray(saved?.friends) ? saved.friends.filter(friendRef) : []);
    return { recommended: saved?.recommended === true, favorites, friendFavorites };
  }
  function storeFeedPreferences(key, { recommended, favorites, friendFavorites }) {
    const value = { recommended, pods: [...favorites], ...(friendFavorites.size ? { friends: [...friendFavorites] } : {}) };
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch { return false; }
  }
  function friendPreferenceControls(current) {
    const lease = accountAccess();
    if (lease?.status !== 'authorized') return;
    const key = feedKey(lease.targetAccountId);
    const active = id => friendRef(id) && current() && adapter.isAccountAccessCurrent(lease);
    return {
      has: id => active(id) && feedPreferences(key).friendFavorites.has(id),
      set(id, enabled) {
        if (!active(id) || typeof enabled !== 'boolean') return false;
        // Merge with current order and Pod choices, including changes in another tab.
        const saved = feedPreferences(key);
        if (enabled) saved.friendFavorites.add(id);
        else saved.friendFavorites.delete(id);
        return storeFeedPreferences(key, saved);
      },
    };
  }
  function socialScreen(mode, source, previous = communityScreen, podContacts, focusReplyId) {
    if (!socialEnabled()) return;
    const label = { responses: 'My replies and reactions', contributions: 'My Pod contributions', mentions: 'Personal mentions', lists: 'Private deck lists', messages: 'Messages', table: 'Compare decks', following: 'Following', friends: 'Friends', thread: 'Discussion', review: 'Review reports', compose: 'New post' }[mode];
    draw(label, '<div id="socialSurface"></div>', previous);
    const root = content.querySelector('#socialSurface'), stamp = viewStamp;
    let mounted;
    const current = () => conversation === owner && owner.isScreenCurrent();
    const owner = { label, surface: 'social', back: previous,
      isScreenCurrent: () => stamp === viewStamp && dialog.open,
      close() { mounted?.close(); root.replaceChildren(); },
      canClose: () => mounted?.canClose?.() !== false,
      handleBack: () => current() && mounted?.back() === true };
    conversation = owner;
    const returnToFeed = () => { if (current()) void run(previous); };
    if (mode === 'lists') {
      root.textContent = 'Loading My Decks…';
      void adapter.readPrivateDeckLibrary().then(library => {
        if (!current()) return;
        if (!library.isCurrent()) return retireConversation();
        root.replaceChildren();
        mounted = adapter.openPrivateDeckLists({ root, decks: library.decks, isCurrent: () => current() && library.isCurrent(),
          onBack: returnToFeed, onUnavailable: () => { if (current()) retireConversation(); } });
      }).catch(() => { if (current()) root.textContent = 'Could not load My Decks. Go back and try again.'; });
      return;
    }
    if (mode === 'messages') {
      const initialPage = ['requests', 'permissions'].includes(source) ? source : undefined;
      mounted = adapter.openPersonalMessages({ root, initialPage, source: initialPage ? undefined : source, podContacts, isCurrent: current, onBack: returnToFeed,
        onUnavailable: () => { if (current()) retireConversation(); } });
      return;
    }
    if (mode === 'table') {
      mounted = adapter.mountDeckTable({ root, isCurrent: current, onBack: returnToFeed });
      return;
    }
    if (mode === 'review') {
      mounted = adapter.openPersonalModeration({ root, isCurrent: current, onBack: returnToFeed,
        onUnavailable: () => { if (current()) retireConversation(); } });
      return;
    }
    const socialLease = accountAccess();
    const options = { root, handle: adapter.openCommunitySocial(), isCurrent: current, onBack: returnToFeed,
      onUnavailable: () => { if (current()) retireConversation(); } };
    if (mode === 'responses') {
      mounted = adapter.mountMyResponses(options);
      return;
    }
    if (mode === 'contributions') {
      mounted = adapter.mountContributions(options);
      return;
    }
    if (mode === 'mentions') {
      mounted = adapter.mountPersonalMentions({ ...options, onOpen: ({ postId, authorRef, replyId }) => {
        if (current() && owner.canClose()) void run(() => socialScreen('thread', { postId, authorRef },
          () => socialScreen('mentions'), undefined, replyId));
      } });
      return;
    }
    mounted = mode === 'thread' ? adapter.mountPersonalDiscussion({ ...options, source, focusReplyId, openReport: adapter.openPersonalModeration })
      : adapter.mountCommunitySocial({ ...options, mode, onChange: returnToFeed,
          onPosts: ['friends', 'following'].includes(mode) ? ({ filter, authorRef }) => {
            if (!current() || !adapter.isAccountAccessCurrent(socialLease) || !friendRef(authorRef)
              || filter !== (mode === 'friends' ? 'Friends' : 'Following')) return;
            void run(() => communityScreen(undefined, true, filter, undefined, authorRef));
          } : undefined,
          friendFavorites: mode === 'friends' ? friendPreferenceControls(current) : undefined,
          shareSource: mode === 'compose' ? source : undefined,
          onMessage: adapter.openPersonalMessages && (peer => {
            if (current()) void run(() => socialScreen('messages', peer, () => socialScreen('friends')));
          }) });
  }
  async function communityScreen(sourcePodId, expanded = false, initialFilter = 'All', initialFocus, authorRef, boundaries = [], fromHome = false) {
    const lease = accountAccess(), navigation = navigationEpoch;
    if (lease?.status === 'guest') return signInThen(fromHome ? communityFromHome : communityScreen);
    checkAccountAccess(lease);
    if (socialPilot) {
      await checkSocialAccess();
      if (navigation !== navigationEpoch || document.hidden || !adapter.isAccountAccessCurrent?.(lease)) return;
    }
    const available = id => document.querySelector('#' + id)?.hidden === false;
    let activity;
    let withSocial = socialEnabled() && !sourcePodId, partialFeed = false;
    let social, reviewer = false, changingPost = false, retiredDuringChange = false;
    const personalFilters = ['Friends', 'Following', 'Mine', 'Games', 'Events', 'Saved'];
    const filtered = withSocial && personalFilters.includes(initialFilter);
    const podFilters = ['Pods', 'Discussions'];
    const podOnly = withSocial && podFilters.includes(initialFilter);
    const podPage = Boolean(sourcePodId && socialEnabled());
    const older = boundaries.length > 0;
    const olderPlayers = older && !podPage;
    const newer = () => communityScreen(sourcePodId, true, initialFilter, undefined, authorRef, boundaries.slice(0, -1));
    const returnToFilter = filter => () => communityScreen(undefined, false, filter, { id: 'feedFilter' });
    const previous = older ? newer : authorRef ? () => socialScreen(initialFilter === 'Friends' ? 'friends' : 'following')
      : podPage && initialFilter === 'Meetups' ? returnToFilter('Events')
      : podPage && initialFilter === 'Discussions' ? returnToFilter('Discussions') : undefined;
    const reloadPage = () => communityScreen(sourcePodId, expanded, initialFilter, undefined, authorRef, boundaries);
    const title = authorRef ? initialFilter === 'Friends' ? 'Friend posts' : 'Public posts' : 'Community';
    const nav = () => `<nav class="community-tabs" aria-label="Community">
      ${button('feedRefresh', 'Feed', true)}
      ${withSocial && adapter.openPrivateDeckLists ? button('feedDeckLists', 'Private deck lists') : ''}
      ${withSocial && adapter.mountDeckTable ? button('feedTable', 'Compare decks') : ''}
      ${available('nearbyButton') ? button('feedPlayers', 'Find players') : ''}
      ${button('feedPods', 'Pods')}
      ${withSocial ? button('feedFriends', 'Friends') + button('feedFollowing', 'Manage follows') : ''}
      ${withSocial && adapter.openPersonalMessages ? button('feedMessages', 'Messages') : ''}
      ${withSocial && adapter.mountPersonalMentions && adapter.mountPersonalDiscussion ? button('feedMentions', 'Mentions') : ''}
      ${communityUpdatesEnabled ? button('feedInbox', withSocial ? 'Updates' : 'Inbox') : ''}
      ${available('comePlayBrowseButton') ? button('feedGames', 'Open games') : ''}
      ${available('privateChallengesButton') ? button('feedChallenges', 'Challenges') : ''}
    </nav>`;
    const controller = new AbortController();
    let redrawing = false;
    const watch = { signal: controller.signal, retire() {
      if (!controller.signal.aborted && conversation?.watch === watch) {
        if (!changingPost) return retireConversation();
        // The server closes the old snapshot before committing the write.
        // Clear it immediately, but wait for the response before reading again.
        retiredDuringChange = true;
        controller.abort();
        content.replaceChildren();
        message('Refreshing your feed…');
      }
    } };
    const shell = html => {
      redrawing = true;
      try {
        if (authorRef) draw(title, html, previous);
        else if (older) draw(title, nav() + html, newer);
        else draw(title, nav() + (partialFeed ? '<p role="status">Personal posts are unavailable. Tap Feed to retry.</p>' : '') + html, previous);
      } finally { redrawing = false; }
      if (authorRef) { bind('#postsRefresh', reloadPage); return; }
      addReviewerAction();
      bind('#feedDeckLists', () => socialScreen('lists'));
      bind('#feedTable', () => socialScreen('table'));
      bind('#feedCompose', () => socialScreen('compose'));
      bind('#feedFollowing', () => socialScreen('following'));
      bind('#feedFriends', () => socialScreen('friends'));
      bind('#feedRefresh', () => communityScreen(sourcePodId));
      bind('#feedPlayers', () => nearbyScreen(communityScreen));
      bind('#feedPods', () => home('pod', communityScreen));
      bind('#feedMentions', () => socialScreen('mentions'));
      bind('#feedMessages', () => socialScreen('messages'));
      bind('#feedInbox', () => updatesScreen(communityScreen));
      bind('#feedGames', () => document.querySelector('#comePlayBrowseButton').click());
      bind('#feedChallenges', () => document.querySelector('#privateChallengesButton').click());
    };
    function addReviewerAction() {
      if (!reviewer || !withSocial || content.querySelector('#feedReview')) return;
      const tabs = content.querySelector('.community-tabs');
      if (!tabs) return;
      const action = document.createElement('button');
      action.type = 'button'; action.id = 'feedReview'; action.className = 'secondary-action';
      action.textContent = 'Review reports';
      tabs.append(action);
      bind('#feedReview', () => socialScreen('review'));
    }
    function privateScreen(label) {
      const stamp = viewStamp;
      const current = () => stamp === viewStamp && dialog.open;
      conversation = { label, surface: 'feed', watch, back: previous ?? communityScreen, isScreenCurrent: current,
        close() {
          activity?.close(); activity = undefined;
          if (!redrawing) { controller.abort(); social?.close(); }
          if (stamp !== viewStamp) return;
          content.innerHTML = '';
          back = communityScreen;
          backButton.hidden = false;
        } };
      return current;
    }
    shell(withSocial ? '<p>Loading your feed…</p>' : '<p>Checking your Pod memberships…</p>');
    const loading = privateScreen('Feed');
    const scope = sourcePodId ? { podId: sourcePodId, ...(podPage ? { limit: 6 } : {}),
      ...(older && podPage ? { cursor: boundaries.at(-1).cursor } : {}) } : {};
    const preferenceKey = feedKey(lease.targetAccountId);
    const saved = feedPreferences(preferenceKey);
    let recommended = saved.recommended;
    let result, morePersonal = false, paged = false;
    try {
      if (withSocial && !podOnly) {
        try { social = openSocialFeed(); }
        catch (error) {
          if (!socialPilot || older || filtered || !adapter.isAccountAccessCurrent(lease)) throw error;
          resetSocialAccess();
          withSocial = false;
          partialFeed = true;
        }
      }
      const recent = !filtered && !expanded && !recommended && social?.readLatest;
      const socialWatch = { signal: watch.signal, retire() { if (!partialFeed) watch.retire(); } };
      const query = filtered ? { filter: initialFilter, ...(authorRef ? { authorRef } : {}) } : {};
      paged = Boolean(social?.readPage && !recent && !['Mine', 'Saved'].includes(initialFilter));
      if (olderPlayers && !paged) throw new Error('Feed changed.');
      let personalRead = paged
        ? social.readPage({ ...query, ...(older ? { before: boundaries.at(-1) } : {}) }, socialWatch)
        : filtered
        ? social.readFiltered(query, socialWatch)
        : social?.[recent ? 'readLatest' : 'read'](socialWatch);
      if (socialPilot && personalRead && !older && !filtered) {
        // A separate social snapshot must not indefinitely hold an authorized Pod feed.
        let timeout;
        const limit = new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Feed timed out.')), 5000); });
        personalRead = Promise.race([personalRead, limit]).finally(() => clearTimeout(timeout));
      }
      const [podFeed, personal] = await Promise.all([
        olderPlayers || filtered && initialFilter !== 'Events' ? { targetAccountId: lease.targetAccountId, data: { entries: [] } }
          : request('community/feed', { watch, body: { targetAccountId: lease.targetAccountId, ...scope } }),
        personalRead?.catch(error => {
          if (older || filtered || !social.isCurrent() || controller.signal.aborted || !adapter.isAccountAccessCurrent(lease)) throw error;
          // A separate, still-authorized Pod snapshot can remain available.
          partialFeed = true;
          withSocial = false;
          if (socialPilot) resetSocialAccess();
          social.close();
          social = undefined;
          return null;
        }),
      ]);
      result = podPage ? validateCommunityPodPage(podFeed,
        { targetAccountId: lease.targetAccountId, podId: sourcePodId, cursor: scope.cursor, previousKey: boundaries.at(-1)?.previousKey }) : podFeed;
      if (podOnly) result.personal = [];
      if (personal) {
        result.personal = personal.posts;
        morePersonal = Boolean((recent || paged) && personal.hasMore);
      }
      checkAccountAccess(lease);
    } catch {
      controller.abort(); social?.close();
      if (navigation !== navigationEpoch || !loading() || document.hidden || conversation?.watch !== watch) return;
      if (podPage) {
        shell('<p>Pod activity is unavailable. Check your membership or try again.</p>'
          + button('postsRefresh', 'Try again') + button('feedReset', 'All Pods'));
        bind('#postsRefresh', reloadPage);
        bind('#feedReset', () => communityScreen());
      } else if (older && !authorRef) {
        shell('<p>Older posts are unavailable. Check your connection and try again.</p>' + button('postsRefresh', 'Try again'));
        bind('#postsRefresh', reloadPage);
      } else if (authorRef) shell('<p>These posts are unavailable. Check your connection or return to the list.</p>' + button('postsRefresh', 'Try again'));
      else shell(withSocial ? '<p>Could not load your feed. Tap Feed to try again.</p>' : '<p>Could not check Pod access. Tap Feed to try again.</p>');
      return;
    }
    if (navigation !== navigationEpoch || document.hidden || !loading() || conversation?.isScreenCurrent !== loading) return;
    if (result?.targetAccountId !== lease.targetAccountId || !Array.isArray(result.data?.entries)) {
      controller.abort();
      throw new Error('Refresh your feed to check access.');
    }
    const rows = result.data.entries.filter(({ entry }) => !entry.removed);
    if (withSocial) {
      result.personal.forEach((personal, index) => rows.push({ personal, savedOnly: index >= 32 }));
      const time = row => (row.personal ?? row.entry).createdAt;
      rows.sort((a, b) => time(b) - time(a));
    }
    // Only device preferences are retained. Obtain names and content from the authorized response.
    const { favorites, friendFavorites } = saved;
    async function openPodFilter(filter) {
      checkAccountAccess(lease);
      const { pods } = await request('mine');
      checkAccountAccess(lease);
      if (!dialog.open || document.hidden) return;
      const starred = feedPreferences(preferenceKey).favorites;
      // Order only the current memberships. A saved ID never supplies a Pod or a name.
      const choices = pods.filter(pod => podRef(pod?.id) && typeof pod.name === 'string' && pod.name.trim())
        .sort((a, b) => Number(starred.has(b.id)) - Number(starred.has(a.id)));
      const selectedFilter = filter === 'Events' ? 'Meetups' : filter === 'Discussions' ? 'Discussions' : 'All';
      const returnToList = olderPlayers ? reloadPage : selectedFilter !== 'All' ? returnToFilter(filter) : communityScreen;
      draw(filter === 'Events' ? 'Pod meetups' : 'Filter by Pod', choices.length
        ? '<p class="competition-help">Favorites appear first when you open this list. They also get priority in Recommended when shown. Saved on this device.</p>'
          + choices.map((pod, i) => `<div class="competition-actions">${button('filterPod' + i, pod.name)}
            <button type="button" class="text-action" id="filterFavorite${i}" aria-label="Favorite Pod ${escape(pod.name)}"
              aria-pressed="${starred.has(pod.id)}">${starred.has(pod.id) ? '★ Favorite' : '☆ Favorite Pod'}</button></div>`).join('')
        : '<p>No Pods to show. Join a Pod or create one to see it here.</p>', returnToList);
      const current = privateScreen('Pod list');
      const active = () => current() && !document.hidden && conversation?.isScreenCurrent === current && adapter.isAccountAccessCurrent(lease);
      choices.forEach(({ id }, i) => {
        content.querySelector('#filterPod' + i).addEventListener('click', event => {
          if (active()) void run(() => communityScreen(id, false, selectedFilter), event.currentTarget);
        });
        const toggle = content.querySelector('#filterFavorite' + i);
        toggle.addEventListener('click', () => {
          if (!active()) return;
          const selected = toggle.getAttribute('aria-pressed') !== 'true';
          const latest = feedPreferences(preferenceKey);
          if (selected) latest.favorites.add(id);
          else latest.favorites.delete(id);
          if (!storeFeedPreferences(preferenceKey, latest)) return message('Could not save this favorite on this device. Try again.');
          toggle.setAttribute('aria-pressed', String(selected));
          toggle.textContent = selected ? '★ Favorite' : '☆ Favorite Pod';
          message('');
        });
      });
    }
    function render(filter, focus) {
      checkAccountAccess(lease);
      if (navigation !== navigationEpoch || document.hidden || !dialog.open) return;
      const filters = withSocial ? ['All', 'Friends', 'Following', 'Saved', 'Mine', 'Pods', 'Games', 'Events', 'Discussions'] : ['All', 'Discussions', 'Meetups'];
      const visible = rows.filter(({entry, personal, savedOnly}) => {
        if (filter === 'Saved') return personal?.saved;
        if (savedOnly) return false;
        // Latest shares a time boundary. Recommended ranks every authorized row on this page.
        if (filter === 'All') return recommended || !morePersonal || personal || entry.createdAt >= result.personal.at(-1).createdAt;
        if (filter === 'Games') return ['game', 'invitation', 'result'].includes(personal?.topic);
        if (filter === 'Events') return personal?.topic === 'event' || entry?.kind === 'meetup';
        if (personal) return filter === 'Mine' ? personal.mine : filter === 'Following' ? personal.following : filter === 'Friends' && personal.friend;
        return filter === 'Pods' || (filter === 'Discussions' || filter === 'Meetups') && (entry.kind === 'meetup') === (filter === 'Meetups');
      });
      if (recommended) {
        const now = Date.now();
        const priority = ({ podId, entry, personal }) => personal
          ? (personal.friend && friendFavorites.has(personal.authorRef) ? 2 : 0)
          : (favorites.has(podId) ? 2 : 0) +
          (entry.kind === 'meetup' && entry.content.status === 'scheduled' && entry.content.startsAt >= now ? 1 : 0);
        visible.sort((a, b) => priority(b) - priority(a));
      }
      const order = `<div class="community-tabs" role="group" aria-label="Feed order">
        <button type="button" id="feedLatest" class="text-action" aria-pressed="${!recommended}">Latest</button>
        <button type="button" id="feedRecommended" class="text-action" aria-pressed="${recommended}">Recommended</button>
        </div>${recommended ? `<p class="competition-help">On this page, favorite ${withSocial ? 'friends and ' : ''}Pods get priority, then upcoming meetups within each group. Choices are saved on this device.</p>` : ''}`;
      const checkSeats = entry => socialEnabled() && entry.kind === 'meetup' && entry.content.status === 'scheduled';
      const cards = visible.map(({ podId, podName, entry, personal }, i) => {
        if (personal) return `<div id="personal${i}"></div>`;
        const meetup = entry.kind === 'meetup', value = entry.content;
        const body = meetup ? `${value.status === 'cancelled' ? 'Cancelled · ' : ''}${value.title}` : value.text;
        return `<article class="community-card">
          <button type="button" class="text-action" id="source${i}">${escape(podName)}</button> · ${entry.kind === 'post' ? 'Pod post' : 'Members only'}
          <button type="button" class="text-action" id="favorite${i}" aria-pressed="${favorites.has(podId)}" aria-label="Favorite Pod ${escape(podName)}">${favorites.has(podId) ? '★ Favorite' : '☆ Favorite Pod'}</button>
          <p><strong>${escape(entry.author.label)}</strong> · ${escape(new Date(entry.createdAt).toLocaleDateString())}</p>
          <p>${escape(body.length > 320 ? body.slice(0, 320) + '…' : body)}</p>
          ${meetup ? meetupTimes(value).map(label => `<p class="pod-group-text">${escape(label)}</p>`).join('') : ''}
          ${button('thread' + i, checkSeats(entry) ? 'Check seats and decks' : meetup ? 'View meetup' : 'Open discussion')}</article>`;
      }).join('');
      const sourceName = sourcePodId && rows[0]?.podName;
      const sourceControl = sourcePodId
        ? button('feedReset', 'All Pods') + (sourceName ? ' · ' + escape(sourceName) : '')
        : filter === 'Events' ? button('feedFilter', 'Pod meetups')
        : !olderPlayers && (filter === 'All' || filter === 'Pods' || filter === 'Discussions' || result.data.hasMore
          || new Set(rows.filter(row => row.podId).map(row => row.podId)).size > 1) ? button('feedFilter', 'Filter by Pod') : '';
      const responses = withSocial && adapter.mountMyResponses && !authorRef
        && (filter === 'Mine' || !rows.length && filter === 'All') ? button('myResponses', 'My replies and reactions') : '';
      const historyControls = older && podPage ? button('feedNewerPod', 'Newer Pod activity')
        : olderPlayers ? button('feedNewerPersonal', 'Show newer posts')
        + '<p>Older player posts only. Open Pods for older Pod activity.</p>' : '';
      const more = podPage && result.data.hasMore ? button('feedMorePod', 'Older Pod activity')
        : morePersonal && filter === initialFilter
        ? button('feedMorePersonal', paged ? 'Older player posts' : 'Show older posts') : '';
      if (authorRef) {
        const author = visible[0]?.personal?.author;
        shell((author ? '<h3>' + escape(author) + '</h3>' : '') +
          historyControls + (cards || '<p>No posts available from this player.</p>') + more + button('postsRefresh', 'Refresh posts'));
      } else shell((withSocial ? button('feedCompose', 'Write a post') +
        responses + (adapter.mountRequestActivity && !podOnly ? '<div id="requestActivity"></div>' : '') : '') + (rows.length || podPage || older || filtered || podOnly ? order : '') + sourceControl + (rows.length || podPage || older || filtered || podOnly ? `<div class="community-tabs">${filters.map(x => button('filter' + x, x, x === filter)).join('')}</div>
        ${historyControls}${cards || (podPage ? '<p>No visible items on this page for this filter.</p>' : older ? '<p>No older posts available.</p>' : '<p>No recent items for this filter.</p>')}
        ${more}
        ${!podPage && result.data.hasMore ? '<p>Showing a selection. Open Pods for all groups and older activity.</p>' : ''}`
        : sourcePodId ? '<p>No recent conversations in this Pod.</p>' : withSocial ? '<p>No posts yet. Write a post for friends or keep it just for you.</p>' : '<p>No recent conversations here. Join a Pod with an invite or start your own. Your discovery profile stays private until you share it.</p>' + button('feedJoin', 'Use an invite') + button('feedCreate', 'Create a Pod')));
      bind('#feedReset', () => communityScreen());
      content.querySelector('#feedFilter')?.addEventListener('click', event => {
        if (canRedraw()) void run(() => openPodFilter(filter), event.currentTarget);
      });
      if (responses) bind('#myResponses', () => socialScreen('responses', undefined, filter === 'Mine'
        ? () => communityScreen(undefined, false, 'Mine', { id: 'myResponses' }) : reloadPage));
      bind('#feedJoin', () => inviteForm('pod'));
      bind('#feedCreate', () => createForm('pod'));
      const current = privateScreen('Feed');
      const activityRoot = content.querySelector('#requestActivity');
      if (activityRoot && withSocial && !authorRef && !podOnly && adapter.mountRequestActivity) {
        activity = adapter.mountRequestActivity({ root: activityRoot, accountId: lease.targetAccountId,
          openSocial: adapter.openCommunitySocial,
          isCurrent: () => current() && conversation?.watch === watch && !controller.signal.aborted && adapter.isAccountAccessCurrent(lease),
          onOpen: kind => {
            if (canRedraw()) socialScreen(kind === 'friends' ? 'friends' : 'messages', kind === 'friends' ? undefined : kind);
          } });
        conversation.clearActivity = activity.clear;
      }
      function canRedraw() {
        if (!current() || conversation?.isScreenCurrent !== current || !adapter.isAccountAccessCurrent(lease)) return false;
        if (!changingPost && !social?.hasUncertain?.()) return true;
        message(changingPost ? 'Saving your change…' : 'Retry the last action on the post or refresh Feed to check it.');
        return false;
      }
      function expand(name, focus) {
        void run(() => communityScreen(sourcePodId, true, name, focus));
      }
      function podHistory(cursors) {
        if (canRedraw() && podPage) void run(() => communityScreen(sourcePodId, false, filter,
          { id: cursors.length ? 'feedNewerPod' : 'feedReset' }, undefined, cursors));
      }
      content.querySelector('#feedMorePod')?.addEventListener('click', () => {
        const last = result.data.entries.at(-1)?.entry;
        // Only a visible row can supply this local check. The server checks
        // the actual physical boundary even across completely hidden pages.
        const previousKey = last ? 'i_' + String(last.createdAt).padStart(16, '0') + '_' + last.id
          : boundaries.at(-1)?.previousKey ?? null;
        podHistory([...boundaries, { cursor: result.data.nextCursor, previousKey }]);
      });
      content.querySelector('#feedNewerPod')?.addEventListener('click', () => podHistory(boundaries.slice(0, -1)));
      content.querySelector('#feedMorePersonal')?.addEventListener('click', () => {
        if (!canRedraw()) return;
        if (!paged) return expand('All', { start: visible.length });
        // Use chronological server order even when favorites move within a page.
        // Keep only cursor coordinates. Each page owns a fresh authorized stream.
        const { createdAt, postId } = result.personal.at(-1);
        void run(() => communityScreen(undefined, true, filter, { id: 'feedNewerPersonal' }, authorRef,
          [...boundaries, { createdAt, postId }]));
      });
      content.querySelector('#feedNewerPersonal')?.addEventListener('click', () => {
        if (canRedraw()) void run(newer);
      });
      function preference(id, change, podId) {
        content.querySelector('#' + id)?.addEventListener('click', () => {
          if (!canRedraw()) return;
          change();
          storeFeedPreferences(preferenceKey, { recommended, favorites, friendFavorites });
          if (recommended && morePersonal && !paged) return expand(filter, { id });
          render(filter, podId ? { podId } : { id });
        });
      }
      preference('feedLatest', () => { recommended = false; });
      preference('feedRecommended', () => { recommended = true; });
      for (const name of filters) content.querySelector('#filter' + name)?.addEventListener('click', () => {
        if (!canRedraw()) return;
        if (olderPlayers || filtered && name !== initialFilter || podOnly && !podFilters.includes(name)) {
          return void run(() => communityScreen(undefined, false, name, { id: 'filter' + name }));
        }
        // When the general window is full, an older eligible post can fall
        // outside it. Ask the server to filter before taking the newest 32.
        const needsFilter = !filtered && personalFilters.includes(name) && (morePersonal || result.personal?.length >= 32);
        if (needsFilter) return expand(name, { id: 'filter' + name });
        render(name, { id: 'filter' + name });
      });
      visible.forEach(({podId, entry, personal}, i) => {
        if (personal) {
          const root = content.querySelector('#personal' + i);
          const returnFeed = filtered || older ? reloadPage
            : personalFilters.includes(filter) ? returnToFilter(filter) : communityScreen;
          const openThread = ({ postId, authorRef }) => {
            if (!content.contains(root) || !canRedraw()) return;
            void run(() => socialScreen('thread', { postId, authorRef }, returnFeed));
          };
          const afterChange = operation => operation === 'make-private' ? () => communityScreen(undefined, false, 'Mine')
            : authorRef && initialFilter === 'Following' && operation === 'follow'
            ? previous : returnFeed;
          const article = adapter.renderPersonalPost({ root, entry: personal, handle: social,
            onInvite: adapter.openPersonalMessages && (source => {
              if (!content.contains(root) || !canRedraw()) return;
              void run(() => socialScreen('messages', source));
            }),
            onShare: ({ postId }) => {
              if (!content.contains(root) || !canRedraw()) return;
              void run(() => socialScreen('compose', { postId }, returnFeed));
            },
            onOpenOriginal: adapter.mountPersonalDiscussion && openThread,
            isCurrent: () => current() && content.contains(root) && conversation?.isScreenCurrent === current && adapter.isAccountAccessCurrent(lease),
            onBeforeRemove: operation => {
              changingPost = true;
              return () => {
                changingPost = false;
                if (!retiredDuringChange || conversation?.watch !== watch) return;
                if (navigation === navigationEpoch && dialog.open && !document.hidden && adapter.isAccountAccessCurrent(lease)) void run(afterChange(operation));
                else retireConversation();
              };
            }, onChange: operation => void run(afterChange(operation)), onUnavailable: retireConversation });
          if (adapter.mountPersonalDiscussion) {
            const open = document.createElement('button');
            open.type = 'button'; open.className = 'text-action';
            open.textContent = 'Open discussion';
            open.addEventListener('click', () => openThread(personal));
            article.append(open);
          }
          if (personal.friend) {
            const id = 'friendFavorite' + i, ref = personal.authorRef;
            const star = document.createElement('button');
            star.type = 'button'; star.className = 'text-action'; star.id = id;
            star.textContent = friendFavorites.has(ref) ? '★ Favorite' : '☆ Favorite friend';
            star.setAttribute('aria-pressed', String(friendFavorites.has(ref)));
            star.setAttribute('aria-label', 'Favorite friend ' + personal.author);
            article.append(star);
            preference(id, () => {
              if (friendFavorites.has(ref)) friendFavorites.delete(ref);
              else friendFavorites.add(ref);
            });
          }
          return;
        }
        preference('favorite' + i, () => {
          if (favorites.has(podId)) favorites.delete(podId);
          else favorites.add(podId);
        }, podId);
        bind('#source' + i, () => podScreen(podId));
        content.querySelector('#thread' + i)?.addEventListener('click', event => {
          if (!canRedraw()) return;
          const source = checkSeats(entry) ? { selectedCommunityMeetup: { podId, planId: entry.id, revision: entry.revision } }
            : { focusEntryId: entry.id };
          // Reopen from the cursor, never from the old card body.
          source.back = () => {
            checkAccountAccess(lease);
            return communityScreen(sourcePodId, expanded, filter, undefined, authorRef, boundaries);
          };
          void run(async () => {
            const epoch = navigationEpoch;
            const active = () => epoch === navigationEpoch && dialog.open && !document.hidden && adapter.isAccountAccessCurrent(lease);
            const pod = await request(route('pod', podId), { isCurrent: active });
            if (active() && pod.id === podId) conversationScreen(pod, undefined, undefined, source);
          }, event.currentTarget);
        });
      });
      if (focus?.start) {
        const next = content.querySelector('#' + (visible[focus.start]?.personal ? 'personal' : 'source') + focus.start);
        if (next) { next.tabIndex = -1; next.focus(); }
      } else if (focus) content.querySelector('#' + (focus.id ?? 'favorite' + visible.findIndex(row => row.podId === focus.podId)))?.focus();
    }
    render(withSocial || podPage ? initialFilter : 'All', withSocial || podPage ? initialFocus : undefined);
    if (fromHome) void activity?.checkOnOpen?.();
    if (!authorRef && withSocial && adapter.openPersonalModeration && adapter.checkPersonalReviewer) {
      void adapter.checkPersonalReviewer().then(allowed => {
        if (!allowed || conversation?.watch !== watch || controller.signal.aborted || navigationEpoch !== navigation
          || !adapter.isAccountAccessCurrent(lease) || document.hidden) return;
        reviewer = true;
        addReviewerAction();
      }).catch(() => {});
    }
  }
  function visibilityNotice(pod) {
    if (pod.podPolicyWritesEnabled === false) return null;
    const notice = pod.visibilityNotice;
    if (!Number.isSafeInteger(notice?.version) || notice.version < 1
      || !['private', 'public', 'hidden'].includes(notice.visibility)
      || pod.visibility !== undefined && pod.visibility !== notice.visibility) return null;
    const { visibility, version } = notice;
    const title = 'Visibility changed to ' + visibility[0].toUpperCase() + visibility.slice(1);
    return { visibility, version, title };
  }
  async function home(kind = 'pod', previous = null) {
    const navigation = navigationEpoch;
    const lease = accountAccess(), signedIn = Boolean(await token(lease));
    checkAccountAccess(lease);
    if (navigation !== navigationEpoch) return;
    const eligibility = signedIn && kind === 'pod' && socialPilot && checkSocialAccess();
    const mine = signedIn ? await request('mine') : { pods: [], tournaments: [] };
    if (eligibility) await eligibility;
    checkAccountAccess(lease);
    if (navigation !== navigationEpoch) return;
    ownedPodNamesLease = signedIn ? lease : null; ownedPodNames = new Map(mine.pods.map(pod => [pod.id, pod.name]));
    const entries = kind === 'pod' ? mine.pods : [...mine.tournaments,
      ...Object.values(guests).filter(row => !mine.tournaments.some(event => event.id === row.id))];
    const contributions = kind === 'pod' && signedIn && socialEnabled() && adapter.mountContributions && (podConversationEnabled || podFeedEnabled);
    draw(kind === 'pod' ? 'My Pods' : 'Tournaments', `
      <p>${kind === 'pod' ? 'Your recurring groups. Each Pod has its own rating.' : 'Standalone events. Results never change Pod ratings.'}</p>
      <div class="competition-actions">${button('hubCreate', kind === 'pod' ? 'Create a Pod' : 'Create tournament', true)}${button('hubJoin', 'Use an invite')}${kind === 'pod' && signedIn && communityUpdatesEnabled && typeof adapter.mountCommunityUpdates === 'function' ? button('hubUpdates', 'Updates') : ''}${kind === 'pod' && signedIn && storeAccountCurrent(lease) ? button('hubVenueEventLinks', 'Venue event links') : ''}</div>
      ${!signedIn && kind === 'pod' ? `<p>Sign in to create or join a private Pod.</p>${button('hubAccount', 'Sign in')}` : ''}
      <div class="competition-list">${entries.map(row => {
        const notice = kind === 'pod' && visibilityNotice(row);
        return `<button class="competition-row" data-open="${escape(row.id)}" type="button"><strong>${escape(row.name)}${notice ? `<small class="pod-visibility-change">${notice.title}</small>` : ''}</strong><span>${escape(row.status || 'Guest access on this phone')} <b aria-hidden="true">›</b></span></button>`;
      }).join('') || '<p class="competition-empty">Nothing here yet. Use an invite or create your first one.</p>'}</div>
      ${contributions ? button('hubContributions', 'My Pod contributions') : ''}`, previous);
    if (contributions) bind('#hubContributions', () => socialScreen('contributions', undefined, () => home('pod', previous)));
    bind('#hubCreate', () => createForm(kind)); bind('#hubJoin', () => inviteForm(kind)); bind('#hubAccount', () => signInThen(() => home(kind)));
    bind('#hubUpdates', () => updatesScreen());
    bind('#hubVenueEventLinks', () => venueLinksScreen(lease));
    content.querySelectorAll('[data-open]').forEach(node => node.addEventListener('click', () => void run(() => scopeScreen(kind, node.dataset.open), node)));
  }
  function storeAccountCurrent(lease) {
    return enabled && storeReferencesEnabled && lease?.status === 'authorized' && adapter.isAccountAccessCurrent?.(lease) === true;
  }
  function venueLinksScreen(lease, value = '', notice = '') {
    if (!storeAccountCurrent(lease)) return;
    const configRevision = storeConfigRevision;
    const leaseCurrent = () => configRevision === storeConfigRevision && storeAccountCurrent(lease);
    const returnHome = async () => {
      const navigation = navigationEpoch;
      await home('pod');
      if (navigation === navigationEpoch && storeAccountCurrent(lease)) content.querySelector('#hubVenueEventLinks')?.focus();
    };
    draw('Venue event links', `<form id="venueEventLinkForm" method="post" action="${storeReferenceRoute}">
      <label class="select-field" for="venueEventReference">Venue event reference</label>
      <textarea id="venueEventReference" name="reference" rows="4" maxlength="4096" required aria-describedby="venueEventHelp"
        autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false"></textarea>
      <p id="venueEventHelp" class="competition-help">Paste the reference from your test venue.</p>
      <button type="submit" class="primary-action">Open</button></form>`, returnHome);
    const field = content.querySelector('#venueEventReference');
    field.value = value;
    field.addEventListener('input', () => field.removeAttribute('aria-invalid'));
    if (value) field.focus();
    if (notice) message(notice);
    submit('#venueEventLinkForm', async form => {
      const raw = form.get('reference'), link = parseStoreReference(raw);
      if (!link) {
        field.setAttribute('aria-invalid', 'true');
        field.focus();
        message('Paste the complete test venue reference.');
        return;
      }
      const navigation = navigationEpoch, stamp = viewStamp;
      const isCurrent = () => leaseCurrent() && dialog.open && !document.hidden && navigation === navigationEpoch && stamp === viewStamp;
      const check = () => { if (!isCurrent()) throw new Error(storeReferenceUnavailable); };
      try {
        check();
        const accountToken = await token(lease);
        check();
        const reference = await resolveStoreReference(link, { accountToken, targetAccountId: lease.targetAccountId });
        check();
        const source = { reference, isCurrent: leaseCurrent, back: text => venueLinksScreen(lease, raw, text) };
        if (link.source.kind === 'tournament') {
          await eventScreen(reference.eventId, source, true);
          return;
        }
        if (!podFeedEnabled || !podConversationEnabled || typeof adapter.mountPodDiscussions !== 'function') throw new Error(storeReferenceUnavailable);
        const pod = await request(route('pod', reference.podId), { isCurrent });
        check();
        if (pod.id !== reference.podId) throw new Error(storeReferenceUnavailable);
        const selection = await resolveStoreReference(link, { accountToken, targetAccountId: lease.targetAccountId, lease, expectedRevision: reference.revision });
        check();
        conversationScreen(pod, undefined, { ...source, lease, selection });
      } catch {
        if (isCurrent()) { message(storeReferenceUnavailable); field.focus(); }
      }
    });
  }
  function updatesScreen(previous) {
    if (!communityUpdatesEnabled || typeof adapter.mountCommunityUpdates !== 'function') return;
    const lease = accountAccess();
    const returnHome = previous || (() => home('pod'));
    draw('Updates', '<div id="communityUpdatesSurface"></div>', returnHome);
    const root = content.querySelector('#communityUpdatesSurface'), navigation = navigationEpoch, stamp = viewStamp;
    let retired = false, mounted;
    const isScreenCurrent = () => navigation === navigationEpoch && stamp === viewStamp && dialog.open;
    const owner = { label: 'Updates', back: returnHome, isScreenCurrent, close() {
      if (retired) return; retired = true; try { mounted?.close(); } finally { root.innerHTML = ''; }
    }, handleBack() { return current() && mounted?.back?.() === true; } };
    const current = () => !retired && conversation === owner && isScreenCurrent() && !document.hidden;
    async function loadPodNames() {
      const active = () => current() && lease?.status === 'authorized' && adapter.isAccountAccessCurrent(lease);
      if (!active()) throw new Error('Updates changed.');
      // A cached overview can label old notices, but cannot supply membership controls.
      ownedPodNames = new Map(); ownedPodNamesLease = null;
      const { pods } = await request('mine', { isCurrent: active });
      if (!active() || !Array.isArray(pods)) throw new Error('Pod memberships unavailable.');
      const names = new Map();
      for (const pod of pods) {
        if (!podRef(pod?.id) || names.has(pod.id) || typeof pod.name !== 'string' || !pod.name.trim()
          || [...pod.name].length > 80 || /[\p{Cc}\p{Cf}<>]/u.test(pod.name)) throw new Error('Invalid Pod membership.');
        names.set(pod.id, pod.name);
      }
      ownedPodNamesLease = lease;
      ownedPodNames = names;
      return new Map(names);
    }
    conversation = owner;
    try {
      mounted = adapter.mountCommunityUpdates({ root, isForeground: current, loadPodNames,
        podNames: ownedPodNamesLease && adapter.isAccountAccessCurrent?.(ownedPodNamesLease) === true ? new Map(ownedPodNames) : new Map(),
        onUnavailable: () => { if (current()) retireConversation(); } });
      if (typeof mounted?.close !== 'function') throw new TypeError();
    } catch { if (conversation === owner) conversation = null; owner.close(); throw new Error('Updates could not open. Use Back and try again.'); }
    if (!current()) owner.close();
  }
  function privateChallengesScreen() {
    if (typeof adapter.mountPrivateChallenges !== 'function') return;
    const returnHome = () => { dialog.close(); document.querySelector('#privateChallengesButton')?.focus(); };
    draw('Private challenges', '<div id="privateChallengesSurface"></div>', returnHome);
    const root = content.querySelector('#privateChallengesSurface'), navigation = navigationEpoch, stamp = viewStamp;
    let retired = false, mounted;
    const isScreenCurrent = () => navigation === navigationEpoch && stamp === viewStamp && dialog.open;
    const owner = { label: 'Private challenges', surface: 'private-challenges', back: returnHome, isScreenCurrent,
      close() { if (retired) return; retired = true; try { mounted?.close(); } finally { root.replaceChildren(); } },
      handleBack: () => current() && mounted?.back?.() === true };
    const current = () => !retired && conversation === owner && isScreenCurrent();
    conversation = owner;
    try {
      mounted = adapter.mountPrivateChallenges({ root, isForeground: current, onBack: returnHome,
        onUnavailable: () => { if (current()) retireConversation(); } });
      if (typeof mounted?.close !== 'function') throw new TypeError();
    } catch { if (conversation === owner) conversation = null; owner.close(); message('Private challenges are unavailable. Use Back to return.'); }
    if (!current()) owner.close();
  }
  function areaPreferenceControls(current) {
    const lease = accountAccess();
    if (lease?.status !== 'authorized' || !lease.targetAccountId) return;
    const key = 'fivefold-arc:nearby-areas:' + lease.targetAccountId;
    const active = id => validNearbyAreaId(id) && current() && adapter.isAccountAccessCurrent(lease);
    const read = () => {
      const saved = readLocal(key);
      return new Set(Array.isArray(saved) ? saved.filter(validNearbyAreaId) : []);
    };
    return {
      has: id => active(id) && read().has(id),
      set(id, enabled) {
        if (!active(id) || typeof enabled !== 'boolean') return false;
        const ids = read();
        if (enabled) ids.add(id);
        else ids.delete(id);
        try {
          if (ids.size) localStorage.setItem(key, JSON.stringify([...ids]));
          else localStorage.removeItem(key);
          return true;
        } catch { return false; }
      },
    };
  }
  async function nearbyScreen(previous) {
    if (typeof adapter.mountNearby !== 'function') return;
    if (socialPilot) {
      const navigation = navigationEpoch, lease = accountAccess();
      await checkSocialAccess();
      if (navigation !== navigationEpoch || document.hidden) return;
      checkAccountAccess(lease);
    }
    const returnHome = previous || (() => close());
    draw('Nearby', '<div id="nearbySurface"></div>', returnHome);
    const root = content.querySelector('#nearbySurface'), navigation = navigationEpoch, stamp = viewStamp;
    let retired = false, mounted;
    const isScreenCurrent = () => navigation === navigationEpoch && stamp === viewStamp && dialog.open;
    const oldCloseLabel = closeButton.getAttribute('aria-label'); closeButton.setAttribute('aria-label', 'Close Nearby');
    const current = () => !retired && conversation === owner && isScreenCurrent();
    const owner = { label: 'Nearby', surface: 'nearby', back: returnHome, isScreenCurrent,
      close() {
        if (retired) return;
        retired = true;
        try { mounted?.close(); } finally {
          root.replaceChildren();
          if (oldCloseLabel === null) closeButton.removeAttribute('aria-label');
          else closeButton.setAttribute('aria-label', oldCloseLabel);
        }
      },
      canClose: () => mounted?.canClose?.() !== false, handleBack: () => current() && mounted?.back?.() === true };
    conversation = owner;
    try {
      mounted = adapter.mountNearby({ root, areaFavorites: areaPreferenceControls(current),
        onMessage: socialEnabled() && adapter.openPersonalMessages ? peer => {
          if (current() && owner.canClose()) void run(() => socialScreen('messages', peer, () => nearbyScreen(returnHome)));
        } : undefined,
        openSocial: socialEnabled() ? adapter.openCommunitySocial : undefined, isForeground: current, onBack: returnHome,
        onUnavailable: () => { if (current()) retireConversation(); } });
      if (typeof mounted?.close !== 'function') throw new TypeError();
    } catch { if (conversation === owner) conversation = null; owner.close(); message('Nearby is unavailable. Use Back to return.'); }
    if (!current()) owner.close();
  }
  async function publicIntroductionScreen(introductionId, opener) {
    if (typeof adapter.mountPublicIntroduction !== 'function') return;
    const queueForSignIn = introductionId && adapter.queuePublicIntroductionForSignIn
      ? () => adapter.queuePublicIntroductionForSignIn(introductionId)
      : null;
    const resume = queueForSignIn ? null : () => publicIntroductionScreen(introductionId, opener);
    if (!await needAccount(resume, 'introduction', queueForSignIn)) return;
    const returnHome = () => {
      close();
      if (!dialog.open && !document.hidden && opener?.isConnected && !opener.disabled && opener.getClientRects().length) opener.focus({ preventScroll: true });
    };
    draw('Public introduction', '<div id="publicIntroductionSurface"></div>', returnHome);
    const root = content.querySelector('#publicIntroductionSurface'), navigation = navigationEpoch, stamp = viewStamp;
    let retired = false, mounted;
    const isScreenCurrent = () => navigation === navigationEpoch && stamp === viewStamp && dialog.open;
    const owner = { label: 'Public introduction', surface: 'public-introduction', back: returnHome, isScreenCurrent,
      close() { if (retired) return; retired = true; mounted?.close(); root.replaceChildren(); },
      canClose: () => mounted?.canClose?.() !== false, handleBack: () => current() && mounted?.back?.() === true };
    const current = () => !retired && conversation === owner && isScreenCurrent(); conversation = owner;
    try { mounted = adapter.mountPublicIntroduction({ root, introductionId, isCurrent: current, onBack: returnHome, onUnavailable: () => { if (current()) retireConversation(); } }); }
    catch { if (current()) retireConversation(); }
    if (!current()) owner.close();
  }
  async function publicLinkScreen(surface, reference, opener) {
    const [title, rootId, mount, queueLink] = {
      'nearby-player-report': ['Report review', 'nearbyPlayerReportSurface', adapter.mountNearbyPlayerReport, adapter.queueNearbyReportForSignIn],
      'nearby-pod-report': ['Report review', 'nearbyPodReportSurface', adapter.mountNearbyPodReport, adapter.queueNearbyReportForSignIn],
      'introduction-report': ['Report review', 'introductionReportSurface', adapter.mountIntroductionReport, adapter.queueIntroductionReportForSignIn],
      'come-play-report': ['Report review', 'comePlayReportSurface', adapter.mountComePlayReport, adapter.queueComePlayReportForSignIn],
      'playing-now': ['Playing Now', 'playingNowSurface', adapter.mountPlayingNow, adapter.queuePlayingNowForSignIn],
      'come-play': ['Come-play card', 'comePlaySurface', adapter.mountPublicComePlay, adapter.queuePublicComePlayForSignIn],
      'public-review': ['Public reports', 'publicReviewSurface', adapter.mountPublicReview],
      'come-play-browse': ['Come Play', 'comePlayBrowseSurface', adapter.mountComePlayBrowse],
      'external-attendance': ['Meetup invitation', 'externalAttendanceSurface', adapter.mountExternalAttendance, adapter.queueExternalAttendanceForSignIn],
    }[surface];
    if (typeof mount !== 'function') return;
    const queue = reference && queueLink ? () => queueLink(reference) : null;
    if (!await needAccount(queue ? null : () => publicLinkScreen(surface, reference, opener), surface, queue)) return;
    if (surface === 'come-play-browse' && socialPilot) {
      const epoch = navigationEpoch, lease = accountAccess();
      await checkSocialAccess();
      if (epoch !== navigationEpoch || document.hidden) return;
      checkAccountAccess(lease);
    }
    const returnHome = () => { close(); if (!dialog.open && !document.hidden && opener?.isConnected && !opener.disabled && opener.getClientRects().length) opener.focus({ preventScroll: true }); };
    draw(title, '<div id="' + rootId + '"></div>', returnHome);
    const root = content.querySelector('#' + rootId), navigation = navigationEpoch, stamp = viewStamp;
    let retired = false, mounted;
    const isScreenCurrent = () => navigation === navigationEpoch && stamp === viewStamp && dialog.open;
    const owner = { label: title, surface, back: returnHome, isScreenCurrent,
      close() { if (retired) return; retired = true; mounted?.close(); root.replaceChildren(); },
      canClose: () => mounted?.canClose?.() !== false, handleBack: () => current() && mounted?.back?.() === true };
    const current = () => !retired && conversation === owner && isScreenCurrent(); conversation = owner;
    try { mounted = mount({ root, ...(surface === 'come-play-browse' && socialEnabled() ? { enableFavorites: true } : {}),
      ...(surface === 'come-play' ? { id: reference } : { reference }), isCurrent: current,
      onBack: returnHome, onUnavailable: () => { if (current()) retireConversation(); } }); }
    catch { if (current()) retireConversation(); }
    if (!current()) owner.close();
  }
  function podPublicListing(pod) {
    const returnMenu = () => run(async () => {
      const navigation = navigationEpoch;
      const currentPod = await request(route('pod', pod.id));
      if (navigation === navigationEpoch && dialog.open) podSettings(currentPod, true);
    });
    draw('Public listing', '<div id="podPublicListingSurface"></div>', returnMenu);
    const root = content.querySelector('#podPublicListingSurface'), navigation = navigationEpoch, stamp = viewStamp;
    let retired = false, mounted;
    const isScreenCurrent = () => navigation === navigationEpoch && stamp === viewStamp && dialog.open;
    const owner = { label: 'Public listing', surface: 'nearby-publication', back: returnMenu, isScreenCurrent,
      close() { if (retired) return; retired = true; mounted?.close(); root.replaceChildren(); },
      canClose: () => mounted?.canClose?.() !== false, handleBack: () => current() && mounted?.back?.() === true };
    const current = () => !retired && conversation === owner && isScreenCurrent();
    conversation = owner;
    try {
      mounted = adapter.mountNearbyPublication({ root, podId: pod.id,
        ...(pod.podPolicyWritesEnabled === false ? {} : { publicFromVersion: pod.publicFromVersion }), isCurrent: current, onBack: returnMenu,
        onUnavailable: () => { if (current()) retireConversation(); } });
    } catch { if (conversation === owner) retireConversation(); }
    if (!current()) owner.close();
  }
  async function createForm(kind) {
    if (!await needAccount(() => createForm(kind), kind)) return;
    const requestId = crypto.randomUUID();
    draw(kind === 'pod' ? 'Create a Pod' : 'Create tournament', `<form id="hubCreateForm">
      ${field('name', kind === 'pod' ? 'Pod name' : 'Tournament name', 'required maxlength="80" autocomplete="off"')}
      ${field('displayName', 'Your name in this group', `required maxlength="80" autocomplete="nickname" value="${escape(adapter.getPreferredName())}"`)}
      ${kind === 'tournament' ? `<div class="competition-form-grid">${field('rounds', 'Number of rounds', 'type="number" required min="1" max="20" value="3" inputmode="numeric"')}
        <label class="select-field">Preferred Table size<select name="preferredSize">${Array.from({ length: 7 }, (_, i) => `<option ${i === 2 ? 'selected' : ''}>${i + 2}</option>`).join('')}</select></label></div>
        <label class="select-field">Later-round seating<select name="priority"><option value="new_opponents">New opponents first</option><option value="standings">Standings first</option></select></label>
        ${field('minutes', 'Round minutes (optional)', 'type="number" min="1" max="240" inputmode="numeric" placeholder="Untimed"')}
        <p class="competition-help">Round one is random. Later rounds use combined points and your seating priority. Ties share placement points. Timed rounds finish the current turn, then five additional turns total.</p>` : '<p class="competition-help">Private invites, ongoing ratings, no attendance penalty. Any active member can host.</p>'}
      <button class="primary-action" type="submit">${kind === 'pod' ? 'Create Pod' : 'Create tournament'}</button></form>`, () => home(kind));
    submit('#hubCreateForm', async form => {
      const body = Object.fromEntries(form); body.requestId = requestId;
      if (kind === 'tournament') { body.rounds = Number(body.rounds); body.preferredSize = Number(body.preferredSize); body.minutes = body.minutes ? Number(body.minutes) : null; }
      const result = await request(kind === 'pod' ? 'pods' : 'tournaments', { body });
      await scopeScreen(kind, result.id);
    });
  }
  function inviteForm(kind = 'pod') {
    draw('Use an invite', `${podInviteScannerEnabled ? `<div class="competition-actions">${button('podInviteScan', 'Scan Pod QR')}${button('podInvitePhotoButton', 'Choose QR photo')}</div>
      <input id="podInvitePhoto" type="file" accept="image/*" capture="environment" hidden>
      <section id="podInviteScanPanel" hidden aria-label="Pod QR scanner"><div class="join-qr-scanner-frame"><video id="podInviteScanVideo" autoplay muted playsinline aria-label="Pod QR camera preview"></video></div>${button('podInviteScanStop', 'Stop camera')}</section>
      <p id="podInviteScanStatus" class="competition-help" role="status" aria-live="polite">Scan a member’s Pod invite. Camera images stay on this device.</p>` : ''}
      <form id="hubInviteForm"><label class="select-field">Invite link or code<textarea name="invite" required rows="3" autocomplete="off" spellcheck="false"></textarea></label><button class="primary-action" type="submit">Preview invite</button></form><p class="competition-help">Get a private link or QR from a member or event host. There is no public directory.</p>`, () => home(kind));
    if (podInviteScannerEnabled) bindInviteScanner();
    submit('#hubInviteForm', form => {
      let value = String(form.get('invite')).trim();
      if (value.includes('#')) value = parseCompetitionFragment(value.slice(value.indexOf('#')))?.invite || '';
      return invitePreview(value, '', kind);
    });
  }
  function bindInviteScanner() {
    const form=content.querySelector('#hubInviteForm'), panel=content.querySelector('#podInviteScanPanel');
    const video=content.querySelector('#podInviteScanVideo'), scan=content.querySelector('#podInviteScan');
    const status=content.querySelector('#podInviteScanStatus'), photo=content.querySelector('#podInvitePhoto');
    inviteScanner ||= new JoinQrScanner({parseCode:value=>podInviteFromQr(value,location.origin),fallbackText:'Paste the invite link instead.'});
    const current=epoch=>epoch===inviteScanEpoch && dialog.open && form.isConnected;
    const preview=invite=>{stopInviteScanner();panel.hidden=true;status.textContent='QR read. You can scan another QR or paste a link.';void run(()=>invitePreview(invite));};
    scan.addEventListener('click',async()=>{
      stopInviteScanner(); const epoch=inviteScanEpoch; inviteScanVideo=video;
      panel.hidden=false; scan.disabled=true; status.textContent='Opening the rear camera…';
      try {
        await inviteScanner.start(video,invite=>{if(current(epoch))preview(invite);});
        if(current(epoch))status.textContent='Point the camera at a Pod invite QR. You will preview it before joining.';
      } catch {
        if(!current(epoch))return;
        stopInviteScanner();panel.hidden=true;
        status.textContent='Could not open the camera. Allow camera access and try again, choose a QR photo, or paste the invite link.';
      }
    });
    content.querySelector('#podInviteScanStop').addEventListener('click',()=>{stopInviteScanner();panel.hidden=true;status.textContent='Camera stopped. Scan again, choose a QR photo, or paste the invite link.';});
    content.querySelector('#podInvitePhotoButton').addEventListener('click',()=>{stopInviteScanner();panel.hidden=true;photo.click();});
    photo.addEventListener('change',async()=>{
      const file=photo.files?.[0];photo.value='';if(!file)return;
      stopInviteScanner();const epoch=inviteScanEpoch;status.textContent='Reading the QR photo…';
      try {
        const invite=await inviteScanner.scanImageFile(file);if(!current(epoch))return;
        if(invite)preview(invite);
        else status.textContent='No Pod invite QR was found. Use a member’s Pod invite, try another photo, or paste its link.';
      } catch {if(current(epoch))status.textContent='That photo could not be read. Try another photo or paste the invite link.';}
    });
  }
  async function invitePreview(invite, enteredName = '', originKind = null) {
    stopInviteScanner();
    const navigation = navigationEpoch;
    const preview = await request('invite-preview', { body: { token: invite }, noAccount: true });
    if (preview.kind === 'pod' && adapter.waitForInitialAccount) {
      // The first lookup can still be running. A pending check is not a recovery failure.
      const epoch = authEpoch;
      await adapter.waitForInitialAccount();
      if (navigation !== navigationEpoch || epoch !== authEpoch) return;
    }
    const lease = accountAccess(), accountBlocked = lease?.status === 'blocked';
    if (accountBlocked && preview.kind === 'pod') throw recoveryBlocked();
    const signedIn = !accountBlocked && Boolean(await token(lease));
    const joinKey = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(invite)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    if (!accountBlocked) checkAccountAccess(lease);
    const requestId = joinIds[joinKey] ||= crypto.randomUUID();
    writeLocal(joinIdsKey, Object.fromEntries(Object.entries(joinIds).slice(-100)), sessionStorage);
    if (navigation !== navigationEpoch) return;
    // Account restoration can refresh this preview while the user edits it.
    const draft = currentInvite === invite ? content.querySelector('#hubJoinForm') : null;
    const displayName = draft?.querySelector('[name=displayName]')?.value ?? (enteredName || adapter.getPreferredName());
    const entry = draft?.querySelector('[name=entry]')?.value;
    draw(`Join ${preview.name}`, `<p>Invited by ${escape(preview.inviter)}. ${preview.kind === 'pod' ? 'Joining shares your Pod games and rating with active members.' : 'This is a standalone tournament; guests can enter without an account.'}</p>
      <form id="hubJoinForm">${field('displayName', 'Your name', `required maxlength="80" autocomplete="nickname" value="${escape(displayName)}"`)}
      ${accountBlocked ? '<p>Account recovery needs attention before using your account. You can explicitly choose guest entry for this tournament.</p>' : ''}
      ${preview.kind === 'tournament' && (signedIn || accountBlocked) ? `<label class="select-field">Enter as<select name="entry" required>${accountBlocked ? '<option value="">Choose how to enter</option>' : ''}<option value="account">My signed-in account</option><option value="guest"${entry === 'guest' ? ' selected' : ''}>Guest for this event</option></select></label>` : ''}
      ${preview.kind === 'tournament' && signedIn && guests[preview.id] ? '<p class="competition-help">Your previous guest entry stays separate. An account entry starts or resumes that account’s points. The host can withdraw an unused guest entry.</p>' : ''}
      <button class="primary-action" type="submit">${preview.kind === 'pod' && !signedIn ? 'Sign in to join' : preview.kind === 'tournament' && !signedIn && !accountBlocked ? 'Continue as guest' : 'Accept and join'}</button></form>
      ${preview.kind === 'tournament' && !signedIn && !accountBlocked ? button('eventInviteSignIn', 'Sign in and join with my account') : ''}
      <p class="competition-help">${preview.kind === 'pod' ? 'You can leave later. Previous rating and game count are kept for your return.' : 'Points use the full finishing order: four players score 3, 2, 1, 0. Ties share points. If timed: finish this turn plus five total additional turns, then shared top places.'}</p>`, () => inviteForm(originKind || preview.kind));
    currentInvite = invite;
    bind('#eventInviteSignIn', () => {
      const name = content.querySelector('#hubJoinForm [name=displayName]').value;
      signInThen(() => invitePreview(invite, name, originKind || preview.kind));
    });
    submit('#hubJoinForm', async form => {
      if (accountBlocked && form.get('entry') !== 'guest') throw recoveryBlocked();
      if (preview.kind === 'pod' && !await token(lease)) { signInThen(() => invitePreview(invite, String(form.get('displayName')))); return; }
      const navigation = navigationEpoch;
      const generation = beginEntry(preview.id);
      const asGuest = preview.kind === 'tournament' && (form.get('entry') === 'guest' || !await token(lease));
      if (!asGuest) checkAccountAccess(lease);
      const result = await request('join', { body: { token: invite, displayName: form.get('displayName'), requestId }, noAccount: asGuest, viewAware: false });
      // Successful entry credentials must survive Close/Back or a lost UI transition.
      if (generation !== entryGenerations.get(preview.id)) return;
      rememberGuest(result);
      if (navigation === navigationEpoch) await scopeScreen(preview.kind, preview.id);
    });
  }
  async function scopeScreen(kind, id) { return kind === 'pod' ? podScreen(id) : eventScreen(id); }
  async function podScreen(id) {
    const navigation = navigationEpoch, lease = accountAccess();
    const eligibility = socialPilot && checkSocialAccess();
    const pod = await request(route('pod', id));
    if (eligibility) { await eligibility; checkAccountAccess(lease); }
    if (navigation !== navigationEpoch) return;
    drawPodOverview(pod, lease);
  }
  function drawPodOverview(pod, lease) {
    const { id } = pod, notice = visibilityNotice(pod);
    const explanation = {
      public: 'Only new posts the owner explicitly shares can appear in Nearby. Earlier private discussions and direct messages stay private.',
      private: 'Only members can read Pod discussions. A Nearby listing can still help players find this Pod. Joining requires an invitation.',
      hidden: 'This Pod is invite-only and no longer appears in Nearby. Only members can read the discussions.',
    };
    const ranked = pod.members.filter(row => row.status === 'active');
    draw(pod.name, `<div class="competition-actions pod-overview-actions">${button('podPlay', 'Play', true)}${(podConversationEnabled && typeof adapter.mountPodConversation === 'function') || (podFeedEnabled && typeof adapter.mountPodFeed === 'function') ? button('podConversation', 'Discussions') : ''}${button('podHistory', 'Game history')}${button('podManage', 'Pod menu')}</div>
      <div class="competition-actions pod-overview-secondary">${button('podInviteMember', 'Invite members')}${button('podActivity', 'Tables now')}</div>
      ${notice ? `<section class="pod-visibility-notice" aria-labelledby="podVisibilityTitle"><strong id="podVisibilityTitle">${notice.title}</strong><p>${explanation[notice.visibility]}</p>${button('podAckVisibility', 'Got it')}</section>`
        : pod.visibility === 'public' ? '<p class="competition-help">This Pod is public. Earlier discussions and private messages stay private.</p>' : ''}
      ${ranked.length === 1 ? '<p class="competition-help">Invite your group, then create a Table or join your host’s Table by code. Guests can also play.</p>' : ''}
      <ol class="competition-ranks">${ranked.map((row, i) => `<li><span class="competition-rank">${i + 1}</span><span><strong>${escape(row.name)}${row.id === pod.me ? ' · You' : ''}</strong><small>${row.provisional ? `Provisional · ${row.ratedGames}/10 rated games` : `${row.gamesPlayed} games · ${row.wins} wins`}</small></span><b>${Math.round(row.rating)}</b></li>`).join('')}</ol>
      ${pod.pendingGames ? `<button type="button" id="podPending" class="text-action">${pod.pendingGames} result${pod.pendingGames === 1 ? '' : 's'} awaiting confirmation</button>` : ''}
      <p class="competition-help">Ratings change with results and opponent strength. Missing a night does not change your rating.</p>`, () => home('pod'));
    if (notice) bind('#podAckVisibility', async event => {
      const target = event.currentTarget, navigation = navigationEpoch;
      const current = () => dialog.open && navigation === navigationEpoch && content.querySelector('#podAckVisibility') === target;
      if (!current()) return;
      checkAccountAccess(lease);
      let updated;
      try {
        updated = await request(route('pod', id, 'members'), { body: { action: 'ackVisibility', version: notice.version }, isCurrent: current });
      } catch (error) {
        if (!current()) return;
        checkAccountAccess(lease);
        if (error.status !== 409 || error.code !== 'POD_VISIBILITY_NOTICE_CHANGED') throw error;
        return podScreen(id);
      }
      if (!current()) return;
      checkAccountAccess(lease);
      if (updated?.id !== id || updated.me !== pod.me || !Array.isArray(updated.members)) {
        throw new Error('Reopen this Pod to check its visibility.');
      }
      drawPodOverview(updated, lease);
    });
    bind('#podPlay', () => podPlayScreen(pod)); bind('#podConversation', () => conversationScreen(pod));
    bind('#podInviteMember', () => inviteScreen('pod', id));
    bind('#podActivity', () => activityScreen(pod));
    bind('#podHistory', () => historyScreen('pod', id)); bind('#podPending', () => pendingScreen('pod', id)); bind('#podManage', () => podMenu(pod));
  }
  function conversationScreen(pod, selection, venueSource, feedSource) {
    const { focusEntryId, selectedCommunityMeetup } = feedSource ?? {};
    const feedAvailable = podFeedEnabled && typeof adapter.mountPodFeed === 'function';
    const messagesAvailable = podConversationEnabled && typeof adapter.mountPodConversation === 'function';
    const discussionsAvailable = feedAvailable && messagesAvailable && typeof adapter.mountPodDiscussions === 'function';
    if (!feedAvailable && !messagesAvailable) return;
    const selected = discussionsAvailable ? 'discussions' : selection === 'messages' && messagesAvailable ? 'messages' : feedAvailable ? 'feed' : 'messages';
    if (selectedCommunityMeetup && !discussionsAvailable) return message('Meetup details are unavailable.');
    const returnToPod = feedSource ? feedSource.back : venueSource ? () => venueSource.back() : async () => {
      const navigation = navigationEpoch;
      await podScreen(pod.id);
      if (navigation === navigationEpoch && dialog.open && !document.hidden) content.querySelector('#podConversation')?.focus();
    };
    const choice = (id, label, value) => `<button type="button" id="${id}" class="secondary-action pod-discussion-choice" aria-pressed="${selected === value}">${label}</button>`;
    draw(pod.name, `<section class="pod-discussion">
      ${!discussionsAvailable && feedAvailable && messagesAvailable ? `<div class="pod-discussion-switch" role="group" aria-label="Conversation views">${choice('podConversationFeed', 'Feed', 'feed')}${choice('podConversationMessages', 'Messages', 'messages')}</div>` : ''}
      <div id="podConversationSurface" class="pod-discussion-surface" data-surface="${selected}"></div></section>`, returnToPod);
    const root = content.querySelector('#podConversationSurface');
    const navigation = navigationEpoch, stamp = viewStamp;
    let retired = false, disposed = false, mounted, draftPaused = false;
    const isScreenCurrent = () => navigation === navigationEpoch && stamp === viewStamp && dialog.open;
    const dispose = () => {
      retired = true;
      if (!disposed && typeof mounted?.close === 'function') {
        disposed = true;
        try { mounted.close(); } catch { /* The captured owner still retires. */ }
      }
      root.innerHTML = '';
      if (isScreenCurrent() && (conversation === owner || conversation === null)) {
        content.innerHTML = ''; heading.textContent = 'Conversation closed';
      }
    };
    const owner = { close: dispose, back: returnToPod, isScreenCurrent, surface: selected,
      pauseDraft() {
        if (selected !== 'discussions' || venueSource || !mounted?.pauseDraft?.(() => {
          draftPaused = false;
          if (current()) heading.textContent = pod.name;
        })) return false;
        draftPaused = true;
        heading.textContent = 'Discussions'; message('');
        return true;
      },
      hasPrivateChallenge: () => mounted?.hasPrivateChallenge?.() === true,
      hasComePlay: () => mounted?.hasComePlay?.() === true, canClose: () => mounted?.canClose?.() !== false,
      hasDrafts: () => Boolean(mounted?.hasDrafts?.()), focusDraft: () => mounted?.focusDraft?.(),
      handleBack: () => current() && mounted?.blocksBack?.() === true };
    const current = () => !retired && conversation === owner && isScreenCurrent() && (!venueSource || venueSource.isCurrent())
      && (!document.hidden || draftPaused || owner.hasPrivateChallenge() || owner.hasComePlay())
      && content.querySelector('#podConversationSurface') === root;
    const onBack = () => { if (current()) void run(returnToPod); };
    const onUnavailable = () => {
      if (!retired && conversation === owner && isScreenCurrent()) {
        retireConversation();
        if (venueSource?.isCurrent()) { venueSource.back(storeReferenceUnavailable); return; }
        if (isScreenCurrent() && conversation === null) message(selectedCommunityMeetup
          ? 'This meetup changed or is unavailable. Go back to refresh the feed.'
          : 'Conversation is unavailable. Use Back to open it again.');
      }
    };
    // Install ownership before calling an adapter that may retire or navigate synchronously.
    conversation = owner;
    for (const [id, value] of [['podConversationFeed', 'feed'], ['podConversationMessages', 'messages']]) {
      content.querySelector('#' + id)?.addEventListener('click', event => {
        if (current() && selected !== value) void run(() => conversationScreen(pod, value), event.currentTarget);
      });
    }
    try {
      const options = { root, ...(focusEntryId ? { focusEntryId } : {}), podId: pod.id, podName: pod.name, gameStoriesEnabled: podGameStoriesEnabled, showBack: false, isForeground: current, onBack, onUnavailable };
      const peers = pod.members.filter(row => row.status === 'active' && row.id !== pod.me);
      const otherMembers = peers.map(({ id, name }) => ({ id, name }));
      if (selected !== 'feed' && podChallengesEnabled) options.challengeContext = { viewerMemberId: pod.me, members: otherMembers };
      if (selected === 'discussions') {
        options.attendanceMembers = otherMembers;
        if (selectedCommunityMeetup) options.selectedCommunityMeetup = selectedCommunityMeetup;
        options.plannedDecksEnabled = socialEnabled() && !venueSource;
        if (podMentionsEnabled) options.mentionMembers = otherMembers;
        options.reportsEnabled = podReportsEnabled;
        if (venueSource) {
          options.selectedMeetup = venueSource.reference;
          options.venueMeetup = { lease: venueSource.lease, selection: venueSource.selection };
        }
        if (podFriendlyChallengesEnabled) {
          const owner = pod.ownerId === pod.me && !pod.ownershipNeedsReview;
          options.friendlyChallengeMembers = pod.role !== 'admin' ? otherMembers : peers.map(({ id, name, role }) => {
            if (id === pod.ownerId || !(role === 'member' || (owner && role === 'admin'))) return { id, name };
            return { id, name, canRestrict: true, role };
          });
        }
        if (podFriendlyChallengesEnabled && podPlayerToPodHandoffEnabled) options.playerToPodContext = { podId: pod.id, canApprove: pod.ownerId === pod.me };
        if (podFriendlyChallengesEnabled && podToPodHandoffEnabled && pod.ownerId === pod.me) options.podToPodContext = { podId: pod.id, podName: pod.name };
      }
      mounted = selected === 'discussions' ? adapter.mountPodDiscussions(options) : selected === 'feed' ? adapter.mountPodFeed(options) : adapter.mountPodConversation(options);
      if (typeof mounted?.close !== 'function') throw new TypeError();
    } catch {
      if (conversation === owner) conversation = null;
      dispose();
      if (isScreenCurrent() && conversation === null) { back = returnToPod; backButton.hidden = false; }
      throw new Error('Conversation could not open. Use Back and try again.');
    }
    if (!current()) dispose();
    else if (discussionsAvailable) { root.tabIndex = -1; root.focus({ preventScroll: true }); }
    else if (feedAvailable && messagesAvailable) content.querySelector(selected === 'feed' ? '#podConversationFeed' : '#podConversationMessages')?.focus();
  }
  async function activityScreen(pod) {
    const activity = await request(route('pod', pod.id, 'activity'));
    const stateLabel = { lobby: 'Setting up', playing: 'Playing', intermission: 'Between games', complete: 'Game complete' };
    draw('Tables now', `<p>Private to this Pod. Recent app connections do not confirm that someone is at a store.</p>
      <p class="competition-help">Checked ${escape(new Date(activity.asOf).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}. Connection labels show app contact within the last ${Math.round(activity.presenceWindowMs / 1000)} seconds. Games in progress stay listed when phones are inactive; other Tables need a recent connection.</p>
      ${button('refreshPodActivity', 'Refresh')}
      <div class="competition-list">${activity.tables.map(table => `<section class="competition-table-card"><h3>${escape(stateLabel[table.lifecycle] || 'Table')} · ${escape(table.code)}</h3>
        <p>${table.claimedSeats}/${table.capacity} seats claimed · ${table.availableSeats ? `${table.availableSeats} open to join` : ['playing', 'complete'].includes(table.lifecycle) ? 'New players can join between games' : 'Table full'}</p>
        ${table.lifecycle === 'playing' && !table.recentlyConnectedSeats ? '<p class="competition-help">Game in progress · No recent phone connections.</p>' : ''}
        <p>${table.members.map(member => `${escape(member.name)} · ${member.recentlyConnected ? 'recent connection' : 'no recent connection'}`).join('<br>')}</p>
        ${table.availableSeats ? `<button type="button" class="secondary-action" data-join-active="${escape(table.code)}">Join this Table</button>` : ''}</section>`).join('') || '<p>No games in progress or Tables with recent app connections are available here. This does not mean nobody is at a store.</p>'}</div>`, () => podScreen(pod.id));
    bind('#refreshPodActivity', () => activityScreen(pod));
    content.querySelectorAll('[data-join-active]').forEach(node => node.addEventListener('click', () => void run(() => {
      if (session().code && Number.isInteger(session().seatId)) return podPlayScreen(pod);
      setPending(null); close(() => adapter.joinTable(node.dataset.joinActive));
    }, node)));
  }
  async function podPlayScreen(pod) {
    const current = session();
    if (current.code && Number.isInteger(current.seatId) && current.snapshot) {
      const link = current.seatId === current.snapshot.hostSeatId && !current.snapshot.turn.gameStarted
        ? await request(`tables/context?code=${encodeURIComponent(current.code)}`, { scopeId: roomScopes.get(current.code), connectionId: current.connectionId }) : null;
      draw('Return to your Table', `<p>You already have a seat at Table <strong>${escape(current.code)}</strong>. Return to it to play or leave before creating or joining another Table.</p>${button('returnCurrentTable', 'Return to Table', true)}
        ${link && !link.linked ? `<p>You host this unlinked Table. You can also use it for ${escape(pod.name)}.</p>${button('podUseCurrentTable', 'Use this Table for the Pod')}` : ''}`, () => podScreen(pod.id));
      bind('#returnCurrentTable', () => { setPending(null); close(() => adapter.returnToTable()); });
      bind('#podUseCurrentTable', () => launchTable({ kind: 'pod', id: pod.id, name: pod.name })); return;
    }
    draw(`Play with ${pod.name}`, `<p>Create a Table to host, or use your host’s Table code to join. A Pod invite adds membership; a Table code joins a game.</p>
      <div class="competition-actions">${button('podCreateTable', 'Create Table', true)}${button('podJoinTable', 'Join Table by code')}</div>`, () => podScreen(pod.id));
    bind('#podCreateTable', () => launchTable({ kind: 'pod', id: pod.id, name: pod.name }));
    bind('#podJoinTable', () => {
      setPending(null);
      draw('Join a Table', `<p>The host chooses the Table’s Pod. Joining keeps its existing group; check the linked Pod after taking your seat.</p>
        <form id="podJoinTableForm">${field('code', 'Table code', 'required minlength="6" maxlength="6" pattern="[A-Za-z0-9]{6}" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go"')}
        <button type="submit" class="primary-action">Find Table</button></form>`, () => podPlayScreen(pod));
      submit('#podJoinTableForm', form => { setPending(null); close(() => adapter.joinTable(String(form.get('code')).trim().toUpperCase())); });
    });
  }
  function podMenu(pod) {
    const policyWrites = pod.podPolicyWritesEnabled !== false;
    const ownerRules = Object.hasOwn(pod, 'ownerId');
    const canManageAdmins = ownerRules ? pod.canManageAdmins : pod.role === 'admin';
    const owner = pod.members.find(row => row.id === pod.ownerId), successor = pod.members.find(row => row.id === pod.nextOwnerId);
    const noAdmins = !ownerRules && !pod.members.some(row => row.status === 'active' && row.role === 'admin');
    function memberCard(row) {
      const id = escape(row.id), active = row.status === 'active';
      const role = row.id === pod.ownerId ? 'Owner' : row.role === 'admin' ? 'Admin' : row.moderator ? 'Moderator' : 'Member';
      const manage = active && row.id !== pod.me && row.id !== pod.ownerId;
      const controls = [];
      if (manage && canManageAdmins) {
        if (policyWrites && row.role === 'member' && (podReportsEnabled || row.moderator)) {
          controls.push(`<button type="button" class="secondary-action" data-moderator="${id}" data-enabled="${!row.moderator}">${row.moderator ? 'Remove moderator role' : 'Make moderator'}</button>`);
        }
        controls.push(`<button type="button" data-admin="${id}" data-enabled="${row.role !== 'admin'}" class="secondary-action">${row.role === 'admin' ? 'Remove admin role' : 'Make admin'}</button>`);
      }
      if (manage && (!ownerRules || canManageAdmins || row.role !== 'admin')) {
        controls.push(`<button type="button" data-remove="${id}" class="text-action">Remove member</button>`);
        if (policyWrites && (row.role !== 'admin' || pod.ownerId === pod.me)) controls.push(`<button type="button" data-ban="${id}" class="danger-action">Ban member</button>`);
      }
      if (policyWrites && row.banned) controls.push(`<button type="button" data-unban="${id}" class="secondary-action">Lift ban</button>`);
      const label = `<strong>${escape(row.name)}</strong> · ${row.banned ? 'Banned' : role}`;
      if (!controls.length) return `<div class="competition-member">${label}</div>`;
      return `<details class="competition-member"><summary>${label}</summary>
        <div class="competition-actions">${controls.join('')}</div></details>`;
    }
    const banned = pod.role === 'admin' ? pod.members.filter(row => row.status === 'removed' && row.banned) : [];
    draw('Pod menu', `${ownerRules ? `<p>${owner ? `Owner: <strong>${escape(owner.name)}</strong>. Only the owner can appoint admins${policyWrites ? ' or moderators,' : ''} or delete this Pod.` : 'Pod ownership needs review before admin changes or deletion. Your games and results remain available.'}</p>` : ''}
      <div class="competition-actions">${button('podInvite', 'Invite someone')}${button('podLeave', 'Leave Pod')}${noAdmins ? button('podTakeover', 'Become an admin') : ''}</div>
      ${pod.historyRestricted ? '<p class="competition-help">You can see discussions started since you last joined this Pod. Your game history is unchanged.</p>' : ''}
      ${(policyWrites && canManageAdmins && podReportsEnabled) || pod.moderator ? `<p class="competition-help">${pod.moderator ? 'You are a moderator. ' : ''}Moderators can remove discussion content and review Pod reports. They cannot manage members or Pod settings.</p>` : ''}
      ${pod.role === 'admin' ? `<h3>Members</h3><div class="competition-list">${pod.members.filter(row => row.status === 'active').map(memberCard).join('')}</div>` : ''}
      ${banned.length ? `<details><summary>Banned members (${banned.length})</summary>${banned.map(memberCard).join('')}</details>` : ''}
      <details><summary>Recent membership changes</summary>${pod.audit.map(item => `<p>${escape(item.actor)} · ${escape(item.action.replaceAll('_', ' '))}${item.targetId ? ` · ${escape(pod.members.find(row => row.id === item.targetId)?.name || 'Deleted member')}` : ''} · ${dateLabel(item.at)}</p>`).join('') || '<p>No membership changes.</p>'}</details>`, () => podScreen(pod.id));
    if (socialEnabled() && adapter.openPersonalMessages) {
      const members = pod.members.filter(row => row.status === 'active')
        .map(({ id, name }, index) => ({ id, name, rank: index + 1 })).filter(row => row.id !== pod.me);
      if (members.length) {
        content.querySelector('.competition-actions').insertAdjacentHTML('beforeend', button('podMessageRequest', 'Request a private chat'));
        bind('#podMessageRequest', () => socialScreen('messages', undefined, () => podScreen(pod.id),
          { podId: pod.id, version: pod.version, name: pod.name, members }));
      }
    }
    if (podReportsEnabled && (pod.role === 'admin' || pod.moderator === true)) {
      content.querySelector('.competition-actions').insertAdjacentHTML('beforeend', button('podReviewReports', 'Review reports'));
      bind('#podReviewReports', () => podReportQueue(pod));
    }
    if (pod.role === 'admin') {
      content.querySelector('.competition-actions').insertAdjacentHTML('beforeend', button('podSettings', 'Pod settings'));
      bind('#podSettings', () => podSettings(pod));
    }
    content.querySelector('.competition-actions').insertAdjacentHTML('beforeend', button('podInvites', 'Manage invites'));
    bind('#podInvite', () => inviteScreen('pod', pod.id)); bind('#podInvites', () => issuedInvitesScreen('pod', pod.id));
    bind('#podLeave', () => {
      if (ownerRules && pod.ownerId === pod.me && !successor) { message('Appoint another admin before leaving, or delete the Pod if it is no longer needed.'); return; }
      const transfer = ownerRules && pod.ownerId === pod.me ? `Ownership will pass to ${successor.name}, the current admin appointed earliest. ` : '';
      return confirmScreen('Leave this Pod?', transfer + 'You lose access to the member list and history. Your results and rating stay with you. Your posts, messages and replies stay in the Pod.'
        + (socialEnabled() && adapter.mountContributions && (podConversationEnabled || podFeedEnabled)
          ? ' To remove your own items after leaving, open My Pods and choose My Pod contributions.' : ''), async () => {
        await request(route('pod', pod.id, 'members'), { body: { action: 'leave' } }); context = null; await home('pod');
      }, () => podMenu(pod));
    });
    bind('#podTakeover', async () => { await request(route('pod', pod.id, 'members'), { body: { action: 'takeover' } }); await podScreen(pod.id); });
    const memberName = id => pod.members.find(row => row.id === id)?.name || 'Member';
    const refreshMembers = async text => { podMenu(await request(route('pod', pod.id))); message(text); };
    for (const action of policyWrites ? ['ban', 'unban'] : []) {
      content.querySelectorAll('[data-' + action + ']').forEach(node => {
        const targetId = node.dataset[action], name = memberName(targetId), ban = action === 'ban';
        node.setAttribute('aria-label', `${node.textContent} · ${name}`);
        node.addEventListener('click', () => void run(() => confirmScreen(
          ban ? `Ban ${name} from this Pod?` : `Lift the ban on ${name}?`,
          ban ? 'This removes Pod access and prevents rejoining until an admin lifts the ban. Posts and game results stay.'
            : 'This does not restore membership or previous roles. A new admin invite is required to rejoin.',
          async () => {
            await request(route('pod', pod.id, 'members'), { body: { action, targetId } });
            await refreshMembers(ban ? `${name} was banned from this Pod.` : `Ban lifted for ${name}.`);
          }, () => podMenu(pod)), node));
      });
    }
    for (const role of policyWrites ? ['admin', 'moderator'] : ['admin']) {
      content.querySelectorAll('[data-' + role + ']').forEach(node => {
        const targetId = node.dataset[role], enabled = node.dataset.enabled === 'true', name = memberName(targetId);
        const title = role === 'admin' ? 'an admin' : 'a moderator';
        const permissions = role === 'admin'
          ? 'They can manage members, rename this Pod and review reports. They may inherit ownership if the owner leaves.'
          : 'They can read reported content and remove posts and replies. They cannot manage members or Pod settings.';
        node.setAttribute('aria-label', `${node.textContent} · ${name}`);
        node.addEventListener('click', () => void run(() => confirmScreen(
          enabled ? `Make ${name} ${title}?` : `Remove ${name}’s ${role} role?`,
          enabled ? permissions : 'They stay in this Pod as a member and lose access to report review.',
          async () => {
            await request(route('pod', pod.id, 'members'), { body: { action: role, targetId, enabled } });
            await refreshMembers(`${name} is now ${enabled ? title : 'a member'}.`);
          }, () => podMenu(pod)), node));
      });
    }
    content.querySelectorAll('[data-remove]').forEach(node => node.setAttribute('aria-label', `${node.textContent} · ${memberName(node.dataset.remove)}`));
    content.querySelectorAll('[data-remove]').forEach(node => node.addEventListener('click', () => void run(() => confirmScreen(`Remove ${memberName(node.dataset.remove)}?`, `${memberName(node.dataset.remove)} will lose Pod access and need a new admin invite to return. Recorded results stay.`, async () => {
      await request(route('pod', pod.id, 'members'), { body: { action: 'remove', targetId: node.dataset.remove } }); await refreshMembers(`${memberName(node.dataset.remove)} was removed. Recorded results are kept.`);
    }, () => podMenu(pod)), node)));
  }
  function podSettings(pod, restorePublicListing = false) {
    if (pod.role !== 'admin') return podMenu(pod);
    const owner = Boolean(pod.ownerId && pod.ownerId === pod.me && pod.canManageAdmins && !pod.ownershipNeedsReview);
    const canSetPolicy = owner && pod.podPolicyWritesEnabled !== false;
    const historyControl = canSetPolicy && ['full', 'since-joining'].includes(pod.historyPolicy) && (podFeedEnabled || podConversationEnabled);
    const full = pod.historyPolicy === 'full';
    const labels = { private: 'Private', hidden: 'Hidden', public: 'Public' };
    const visibilityControl = canSetPolicy && Object.hasOwn(labels, pod.visibility);
    const canDelete = podDeletionEnabled && (!Object.hasOwn(pod, 'ownerId') || pod.canDelete);
    const row = (id, name, value) => `<button class="competition-row" id="${id}" type="button"><strong>${name}</strong><span>${value} <b aria-hidden="true">›</b></span></button>`;
    const backToSettings = () => podSettings(pod);
    const refreshed = async text => {
      const updated = await request(route('pod', pod.id));
      podSettings(updated);
      message(text);
    };
    draw('Pod settings', `<h3>${escape(pod.name)}</h3>
      <div class="competition-list">
        ${visibilityControl ? row('podVisibility', 'Pod visibility', labels[pod.visibility]) : ''}
        ${historyControl ? row('podHistoryPolicy', 'Discussion history', full ? 'Full history' : 'Since joining') : ''}
      </div>
      ${historyControl ? '<p class="competition-help">Discussion history applies to people joining or rejoining the Pod.</p>' : ''}
      <div class="competition-actions" id="podSettingActions">${button('podRename', 'Rename Pod')}</div>
      ${canDelete ? '<details><summary>Delete Pod</summary><button type="button" id="podDelete" class="danger-action">Delete Pod</button></details>' : ''}`, () => podMenu(pod));
    bind('#podRename', () => {
      draw('Rename Pod', `<form id="renamePodForm">${field('name', 'Pod name', `required maxlength="80" value="${escape(pod.name)}"`)}<button type="submit" class="primary-action">Save name</button></form>`, backToSettings);
      submit('#renamePodForm', async form => {
        await request(route('pod', pod.id, 'members'), { body: { action: 'rename', name: form.get('name') } });
        await refreshed('Pod renamed.');
      });
    });
    if (canDelete) bind('#podDelete', async () => {
      await request(route('pod', pod.id, 'reconcile'), { body: {} });
      deletePodForm(pod);
    });
    if (visibilityControl) bind('#podVisibility', () => {
      const descriptions = {
        private: 'Only members can read discussions. Players can find the Pod if you choose to list it.',
        hidden: 'Players need an invitation or membership to find this Pod. Any existing listing will be withdrawn.',
        public: 'The owner can share new text posts through an active Nearby listing. Earlier discussions stay private. This change publishes nothing.',
      };
      draw('Pod visibility', `<p>Current setting · <strong>${labels[pod.visibility]}</strong></p>
        <p>${descriptions[pod.visibility]}</p>
        <div class="competition-list">${Object.keys(labels).filter(key => key !== pod.visibility).map(key => `<section class="competition-member"><strong>${labels[key]}</strong><p>${descriptions[key]}</p>${button('visibility-' + key, 'Make ' + key)}</section>`).join('')}</div>
        <p class="competition-help">Joining still requires an invitation. Game records and private messages stay private.</p>`, backToSettings);
      for (const [visibility, label] of Object.entries(labels)) {
        if (visibility === pod.visibility) continue;
        bind('#visibility-' + visibility, () => confirmScreen(`Make ${pod.name} ${label.toLowerCase()}?`,
          descriptions[visibility] + (pod.visibility === 'public' ? ' Only members will have access to Pod discussions.' : '')
            + (pod.visibility === 'hidden' ? ' Your earlier listing stays off.' : ''),
          async () => {
            await request(route('pod', pod.id, 'members'), { body: { action: 'visibility', visibility } });
            await refreshed('Pod visibility updated.');
          }, backToSettings));
      }
    });
    if (historyControl) bind('#podHistoryPolicy', () => {
      const next = full ? 'since-joining' : 'full';
      draw('Discussion history', `<p>For people joining or rejoining <strong>${escape(pod.name)}</strong></p>
        <p><strong>Current setting · ${full ? 'Full history' : 'Since joining'}</strong></p>
        <p>${full ? 'Members can read earlier Pod discussions when they join.' : 'Members see only discussions started after they join. New replies to earlier discussions stay hidden.'}</p>
        <p>Changing this setting leaves current members’ access and game records alone. Private messages stay private.</p>
        ${button('podChangeHistory', full ? 'Show only new discussions' : 'Allow full history', true)}`, backToSettings);
      bind('#podChangeHistory', () => confirmScreen(full ? 'Hide earlier discussions?' : 'Share earlier discussions?',
        full ? 'People who join or rejoin from now on will see only new discussions. Replies to earlier posts stay hidden.'
          : 'People who join or rejoin from now on can read earlier Pod discussions, including those from before this change.',
        async () => {
          await request(route('pod', pod.id, 'members'), { body: { action: 'history', historyPolicy: next } });
          await refreshed('Discussion history for new members updated.');
        }, () => { backToSettings(); content.querySelector('#podHistoryPolicy')?.focus(); }));
    });
    if (owner && pod.visibility !== 'hidden' && typeof adapter.nearbyPodCapability === 'function' && typeof adapter.mountNearbyPublication === 'function') {
      const navigation = navigationEpoch, stamp = viewStamp;
      void adapter.nearbyPodCapability().then(allowed => {
        if (allowed !== true || navigation !== navigationEpoch || stamp !== viewStamp || !dialog.open) return;
        content.querySelector('#podSettingActions')?.insertAdjacentHTML('beforeend', button('podPublicListing', 'Public listing'));
        bind('#podPublicListing', () => podPublicListing(pod));
        if (restorePublicListing && !document.hidden) content.querySelector('#podPublicListing')?.focus();
      }, () => {});
    }
  }

  function stopReportReview() {
    reportScreen = false;
    reportWatch?.abort();
    reportWatch = null;
  }

  function retireReportScreen() {
    if (!reportScreen) return;
    navigationEpoch++;
    content.replaceChildren();
    content.removeAttribute('aria-busy');
    stopReportReview();
    message('Report review closed. Use Back to open the Pod again.');
  }

  async function podReportRequest(pod, operation, reportId, details = {}) {
    const lease = accountAccess();
    if (lease?.status !== 'authorized') throw recoveryBlocked();
    const base = 'pods/' + pod.id + '/discussions/reports/';
    const path = base + (operation === 'reportQueue' ? 'review' : reportId + (operation === 'reportOpen' ? '/open' : '/decision'));
    // Keep one seat watch across the queue, detail and confirmation screens.
    // Decisions remain ordinary requests so a retry never replays a write.
    const opening = !reportWatch && operation !== 'reportDecision';
    if (opening) reportWatch = new AbortController();
    const controller = reportWatch;
    const current = () => controller === reportWatch && reportScreen && dialog.open && !document.hidden && adapter.isAccountAccessCurrent?.(lease) === true;
    reportScreen = true;
    try {
      if (!current()) throw recoveryBlocked();
      const watch = opening ? { signal: controller.signal, retire() {
        if (controller === reportWatch) retireReportScreen();
      } } : undefined;
      const response = await request(path, { watch, body: { targetAccountId: lease.targetAccountId, ...details }, isCurrent: current });
      if (!current()) throw recoveryBlocked();
      return validatePodReportResult(response, { podId: pod.id, accountId: lease.targetAccountId, operation, reportId, cursor: details.cursor }).data;
    } catch (error) {
      if (controller === reportWatch && reportScreen && (opening || !current() || error.status === 401 || error.status === 403
        || ['ACCOUNT_TARGET_CHANGED', 'POD_DELETED', 'COMPETITION_NOT_FOUND'].includes(error.code))) retireReportScreen();
      throw error;
    }
  }

  async function podReportQueue(pod, cursor = null) {
    const result = await podReportRequest(pod, 'reportQueue', null, { cursor });
    draw('Review reports', `<div class="competition-list">${result.reports.map(report => `
      <article class="competition-member"><strong>Reported ${podReportKinds[report.kind]}</strong>
        <small>${escape(podReportReasons[report.reason])} · ${escape(reportStateLabel(report.state))} · ${escape(dateLabel(report.createdAt))}</small>
        ${button(report.id, 'Open report')}</article>`).join('') || '<p>No reports on this page.</p>'}</div>
      <div class="competition-actions">${cursor ? button('podReportsFirst', 'First page') : ''}
        ${result.nextCursor ? button('podReportsNext', 'More reports') : ''}</div>`, () => podMenu(pod), { reviewing: true });
    for (const report of result.reports) bind('#' + report.id, () => podReportDetail(pod, cursor, report.id));
    bind('#podReportsFirst', () => podReportQueue(pod));
    bind('#podReportsNext', () => podReportQueue(pod, result.nextCursor));
  }

  async function podReportDetail(pod, cursor, id) {
    const { report } = await podReportRequest(pod, 'reportOpen', id);
    drawPodReportDetail(pod, cursor, report);
  }

  function drawPodReportDetail(pod, cursor, report) {
    const kind = podReportKinds[report.kind], { source } = report;
    const dismiss = report.state === 'open';
    const remove = (dismiss || report.state === 'removing') && source.state !== 'removed';
    draw('Reported ' + kind, `<p>${escape(podReportReasons[report.reason])} · ${escape(reportStateLabel(report.state))}</p>
      ${source.state === 'changed' ? '<p>The source changed since this report.</p>' : ''}
      ${source.state === 'removed' ? '<p>The source is no longer available.</p>'
        : `<p class="pod-group-text pod-report-source">${escape(source.text)}</p>`}
      <div class="competition-actions">${dismiss ? button('dismissPodReport', 'Dismiss report') : ''}
        ${remove ? button('removePodReportSource', 'Remove source') : ''}
        ${report.state === 'removing' && source.state === 'removed' ? button('finishPodReport', 'Finish removal') : ''}
        ${button('refreshPodReport', 'Refresh report')}</div>`, () => podReportQueue(pod, cursor), { reviewing: true });
    bind('#refreshPodReport', () => podReportDetail(pod, cursor, report.id));
    bind('#dismissPodReport', async () => {
      const result = await podReportRequest(pod, 'reportDecision', report.id, { decision: 'dismiss' });
      drawPodReportDetail(pod, cursor, result.report);
    });
    bind('#removePodReportSource', () => {
      draw('Remove source?', `<p>Remove this ${kind} from Pod Discussions?</p>
        <button type="button" id="confirmPodReportRemoval" class="danger-action">Confirm removal</button>`,
      () => podReportDetail(pod, cursor, report.id), { reviewing: true });
      bind('#confirmPodReportRemoval', () => confirmPodReportRemoval(pod, cursor, report.id, source.revision));
    });
    bind('#finishPodReport', () => confirmPodReportRemoval(pod, cursor, report.id, report.pendingRevision));
  }

  async function confirmPodReportRemoval(pod, cursor, id, expectedRevision) {
    try {
      const { report } = await podReportRequest(pod, 'reportDecision', id, { decision: 'remove', expectedRevision });
      drawPodReportDetail(pod, cursor, report);
    } catch (error) {
      if (error.code !== 'GROUP_CONTENT_CONFLICT' || !reportScreen) throw error;
      await podReportDetail(pod, cursor, id);
      message('The source changed. Review it again before removing it.');
    }
  }

  function deletePodForm(pod) {
    draw('Delete Pod?', `<p>Permanently delete <strong>${escape(pod.name)}</strong> for everyone?</p>
      <p>This removes its memberships, invites, shared game history and ratings. Personal game history stays. This cannot be undone.</p>
      <form id="deletePodForm">${field('confirmationName', 'Type the Pod name to confirm', 'required maxlength="80" autocomplete="off" spellcheck="false"')}
      <button type="submit" id="confirmPodDelete" class="danger-action" disabled>Delete Pod</button></form>`, () => podSettings(pod));
    const input = content.querySelector('[name="confirmationName"]'), confirm = content.querySelector('#confirmPodDelete');
    input.addEventListener('input', () => { confirm.disabled = input.value.trim() !== pod.name; });
    submit('#deletePodForm', async form => {
      input.disabled = true;
      try {
        await request(route('pod', pod.id), { method: 'DELETE', body: { confirmationName: form.get('confirmationName') } });
        context = null; observation = null;
        await home('pod'); message('Pod deleted.');
      } finally { input.disabled = false; }
    });
  }
  function confirmScreen(title, explanation, action, previous) {
    draw(title, `<p>${escape(explanation)}</p>${button('hubConfirm', 'Confirm', true)}`, previous); bind('#hubConfirm', action);
  }
  async function inviteScreen(kind, id) {
    const invite = await request(route(kind, id, 'invites'), { body: {}, scopeId: id });
    const qr = await request('invite-qr', { body: { token: invite.token }, noAccount: true });
    draw('Private invite', `<p>Share this with the people you want to invite. It expires in seven days.${kind === 'pod' ? ' This adds Pod membership; joining requires sign-in. Use the host’s Table code to join a game.' : ''}</p><img class="competition-qr" src="${escape(qr.data)}" alt="QR code for this private invitation">
      <label class="select-field">Invite link<input id="inviteLink" readonly value="${escape(qr.link)}"></label><div class="competition-actions">${button('inviteCopy', 'Copy link')}${button('inviteShare', 'Share link')}${button('inviteRevoke', 'Revoke this invite')}</div>`, () => scopeScreen(kind, id));
    const input = content.querySelector('#inviteLink');
    const selectLink = text => { input.focus(); input.select(); message(text); };
    bind('#inviteCopy', async () => {
      const navigation = navigationEpoch;
      try { await navigator.clipboard.writeText(qr.link); if (navigation === navigationEpoch && dialog.open) message('Invite link copied.'); }
      catch { if (navigation === navigationEpoch && dialog.open) selectLink('Select and copy this invite link to share it.'); }
    });
    bind('#inviteShare', async () => {
      const navigation = navigationEpoch;
      if (!navigator.share) { selectLink('Select and copy this invite link to share it.'); return; }
      try { await navigator.share({ title: 'Fivefold Arc invite', url: qr.link }); if (navigation === navigationEpoch && dialog.open) message('Share finished. You can share the invite again.'); }
      catch (error) {
        if (navigation !== navigationEpoch || !dialog.open) return;
        if (error.name === 'AbortError') message('Sharing cancelled. Your invite is still available.');
        else selectLink('Sharing did not finish. Select and copy this invite link instead.');
      }
    });
    bind('#inviteRevoke', async () => { await request(route(kind, id, `invites/${invite.id}/revoke`), { body: {}, scopeId: id }); await scopeScreen(kind, id); message('Invite revoked.'); });
    content.querySelector('.competition-actions').insertAdjacentHTML('beforeend', button('inviteManage', 'Manage existing invites'));
    bind('#inviteManage', () => issuedInvitesScreen(kind, id));
  }
  async function issuedInvitesScreen(kind, id) {
    const { invites } = await request(route(kind, id, 'invites'), { scopeId: id });
    draw('Manage invites', `<p>${kind === 'pod' ? 'Members can revoke their own invites. Admins can manage every Pod invite.' : 'Event hosts can manage these invitations.'} Revoking a link stops future joins; existing memberships remain.</p>
      <div class="competition-list">${invites.map(row => `<section class="competition-member" data-invite-id="${escape(row.id)}"><strong>Invite by ${escape(row.issuer)}</strong><p>Created ${escape(new Date(row.createdAt).toLocaleString())} · ${escape(row.id.slice(-6))}</p><small>${escape(row.status)} · expires ${escape(dateLabel(row.expiresAt))}</small>${row.status !== 'revoked' ? `<button type="button" class="secondary-action" data-revoke-invite="${escape(row.id)}">Revoke invite</button>` : ''}</section>`).join('') || '<p>No invitations have been created.</p>'}</div>`, () => scopeScreen(kind, id));
    content.querySelectorAll('[data-revoke-invite]').forEach(node => node.addEventListener('click', () => void run(async () => {
      await request(route(kind, id, `invites/${node.dataset.revokeInvite}/revoke`), { scopeId: id, body: {} });
      await issuedInvitesScreen(kind, id); message('Invite revoked.');
    }, node)));
  }
  async function historyScreen(kind, id, rows = [], cursor = null) {
    await request(route(kind, id, 'reconcile'), { body: {}, scopeId: id });
    let page;
    try { page = await request(route(kind, id, `history${cursor ? '?cursor=' + encodeURIComponent(cursor) : ''}`), { scopeId: id }); }
    catch (error) {
      if (!cursor || error.status !== 409) throw error;
      draw('History changed', `<p>These results changed while you were browsing. Open the latest history to continue.</p>${button('historyRestart', 'Open latest history', true)}`, () => scopeScreen(kind, id));
      bind('#historyRestart', () => historyScreen(kind, id)); return;
    }
    const games = [...rows, ...page.games];
    drawHistory(kind, id, games, page.nextCursor);
  }
  function drawHistory(kind, id, games, nextCursor) {
    const days = [...new Set(games.map(game => localDateKey(game.completedAt)))];
    draw('Game history', `<p>Choose a date, then a game.</p><div class="competition-list">${days.map(day => {
      const onDay = games.filter(game => localDateKey(game.completedAt) === day);
      return `<button type="button" class="competition-row" data-day="${day}"><strong>${escape(dateLabel(onDay[0].completedAt))}</strong><span>${onDay.length} game${onDay.length === 1 ? '' : 's'} ›</span></button>`;
    }).join('') || '<p class="competition-empty">No completed games yet. A real completed Table appears here before the host confirms its order.</p>'}</div>${nextCursor ? button('historyMore', 'Load older dates') : ''}`, () => scopeScreen(kind, id));
    content.querySelectorAll('[data-day]').forEach(node => node.addEventListener('click', () => void run(() => gamesOnDate(kind, id, node.dataset.day, games, () => drawHistory(kind, id, games, nextCursor)), node)));
    bind('#historyMore', () => historyScreen(kind, id, games, nextCursor));
  }
  async function pendingScreen(kind, id, rows = [], cursor = null) {
    await request(route(kind, id, 'reconcile'), { body: {}, scopeId: id });
    const query = new URLSearchParams({ status: 'pending', ...(cursor ? { cursor } : {}) });
    let page;
    try { page = await request(route(kind, id, `history?${query}`), { scopeId: id }); }
    catch (error) {
      if (!cursor || error.status !== 409) throw error;
      draw('Pending results changed', `<p>A result was updated while you were browsing.</p>${button('pendingRestart', 'Refresh pending results', true)}`, () => scopeScreen(kind, id));
      bind('#pendingRestart', () => pendingScreen(kind, id)); return;
    }
    const games = [...rows, ...page.games];
    draw('Awaiting confirmation', `<p>The original Table host or an admin must check and confirm each finishing order before standings update.</p>
      <div class="competition-list">${games.map(game => `<button type="button" class="competition-row" data-game="${escape(game.gameId)}"><strong>${escape(dateLabel(game.completedAt))} · ${escape(new Date(game.completedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</strong><span>${game.playerCount} players · Needs confirmation ›</span></button>`).join('') || '<p>No results are awaiting confirmation.</p>'}</div>${page.nextCursor ? button('pendingMore', 'Load older pending results') : ''}`, () => scopeScreen(kind, id));
    content.querySelectorAll('[data-game]').forEach(node => node.addEventListener('click', () => void run(() => gameScreen(kind, id, node.dataset.game, () => pendingScreen(kind, id)), node)));
    bind('#pendingMore', () => pendingScreen(kind, id, games, page.nextCursor));
  }
  function gamesOnDate(kind, id, day, games, previous) {
    const selected = games.filter(game => localDateKey(game.completedAt) === day);
    draw(dateLabel(selected[0].completedAt), `<div class="competition-list">${selected.map(game => `<button type="button" class="competition-row" data-game="${escape(game.gameId)}"><strong>${new Date(game.completedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${game.playerCount} players</strong><span>${game.status === 'pending' ? 'Needs host confirmation' : `Confirmed · revision ${game.revision}`} ›</span></button>`).join('')}</div>`, previous);
    content.querySelectorAll('[data-game]').forEach(node => node.addEventListener('click', () => void run(() => gameScreen(kind, id, node.dataset.game, async () => {
      const latest = await request(route(kind, id, `games/${node.dataset.game}`), { scopeId: id });
      Object.assign(games.find(row => row.gameId === node.dataset.game), { status: latest.status, revision: latest.revisions.length });
      gamesOnDate(kind, id, day, games, previous);
    }), node)));
  }
  async function gameScreen(kind, id, gameId, previous = () => historyScreen(kind, id), editing = false) {
    const [game, scope] = await Promise.all([request(route(kind, id, `games/${gameId}`), { scopeId: id }), request(route(kind, id), { scopeId: id })]);
    const order = game.revisions.at(-1)?.order || game.original.inferredOrder || (game.original.winnerId ? [[game.original.winnerId]] : []);
    const choices = finishingChoices(order); const canEdit = scope.role === 'admin' || scope.me === game.hostId;
    const showEditor = canEdit && (game.status === 'pending' || editing);
    const sharedFinishLabel = { agreed_tie: 'Agreed tie', timed_draw: 'Timed draw' }[game.original.kind];
    const player = playerId => game.players.find(row => row.id === playerId);
    const orderHtml = groups => { let place = 1; return groups.map(group => {
      const label = `${group.length > 1 ? 'Tied ' : ''}${place}`; place += group.length;
      return `<li><b>${label}</b><span>${group.map(playerId => escape(player(playerId)?.name || 'Player')).join(' · ')}</span></li>`;
    }).join(''); };
    draw(game.status === 'pending' ? 'Review finishing order' : 'Game result', `<p>${escape(dateLabel(game.completedAt))} · ${game.players.length} players</p><p class="competition-help">${escape(game.provenance)}</p>
      <ol id="resultOrder" class="competition-order">${orderHtml(order)}</ol>
      ${!order.length || order.flat().length !== game.players.length ? '<p>The app knows only part of this finish. Choose every player’s position.</p>' : ''}
      ${game.status !== 'pending' ? '<p class="competition-eyebrow">Saved · Finishing order confirmed</p>' : ''}
      ${showEditor ? `<form id="confirmOrderForm"><p>Check every position. Choose the same number to record a tie.</p>${sharedFinishLabel ? `<p>${sharedFinishLabel}: the recorded surviving players must remain tied at the top.</p>` : ''}
        ${game.players.map(row => `<label class="competition-place"><span><strong>${escape(row.name)}</strong><small>${row.kind === 'guest' ? (row.provenance === 'self_named_guest' ? 'Guest · self-entered name' : 'Organizer-attested guest') : (kind === 'tournament' ? 'Signed-in player' : 'Verified Pod member')}</small></span><select name="${escape(row.id)}" aria-label="Finishing position for ${escape(row.name)}" required><option value="">Choose</option>${Array.from({ length: game.players.length }, (_, i) => `<option value="${i + 1}" ${choices[row.id] === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></label>`).join('')}
        ${game.revisions.length ? '<label class="select-field">Correction reason<select name="reasonCode" required><option value="order_error">Finishing order was wrong</option><option value="tie_correction">Tie was recorded incorrectly</option><option value="recording_error">Recording mistake</option></select></label>' : ''}
        <p id="orderPreview" class="competition-help" aria-live="polite"></p><button class="primary-action" type="submit">${game.revisions.length ? 'Save corrected order' : 'Confirm finishing order'}</button></form>` : canEdit ? button('correctOrder', 'Correct order') : '<p>Only this game’s original host or an admin can confirm or correct this order.</p>'}
      ${game.ratingChanges.length ? `<details open><summary>Rating changes</summary>${game.ratingChanges.map(row => `<p>${escape(player(row.id)?.name)}: ${Math.round(row.before)} → ${Math.round(row.after)} (${row.delta >= 0 ? '+' : ''}${row.delta.toFixed(1)})</p>`).join('')}</details>` : ''}
      <details><summary>Original app order and revisions</summary>
        <p>Original finish: ${sharedFinishLabel ? sharedFinishLabel.toLowerCase() : game.original.reason === 'declared_winner' ? 'winner declared at the Table' : 'last player standing'}${game.original.winnerId ? ` · ${escape(player(game.original.winnerId)?.name || 'Player')}` : ''}.</p>
        <ol class="competition-order">${orderHtml(game.original.inferredOrder || [])}</ol>
        ${game.revisions.map(row => `<h4>Revision ${row.revision} · ${escape(row.actor)}</h4><p>${escape(row.reasonCode.replaceAll('_', ' '))} · ${escape(dateLabel(row.at))}</p><ol class="competition-order">${orderHtml(row.order)}</ol>`).join('') || '<p>No confirmed order yet.</p>'}
      </details>`, previous);
    bind('#correctOrder', () => gameScreen(kind, id, gameId, previous, true));
    const form = content.querySelector('#confirmOrderForm'); const requestId = crypto.randomUUID();
    form?.addEventListener('change', () => {
      try {
        const groups = orderFromChoices(game.starterIds, Object.fromEntries(new FormData(form)));
        content.querySelector('#resultOrder').innerHTML = orderHtml(groups);
        content.querySelector('#orderPreview').textContent = 'This is the order that will be recorded above.';
      } catch { content.querySelector('#orderPreview').textContent = 'Choose a position for every player.'; }
    });
    submit('#confirmOrderForm', async formData => {
      const order = orderFromChoices(game.starterIds, Object.fromEntries(formData));
      await request(route(kind, id, `games/${gameId}/confirm`), { scopeId: id, body: { order, baseRevision: game.revisions.length,
        reasonCode: formData.get('reasonCode') || 'host_confirmation', requestId } });
      await gameScreen(kind, id, gameId, previous); message('Finishing order saved. Standings updated.');
    });
  }

  async function eventScreen(id, venueSource, exactReference = false) {
    // Supplying a scopeId can select a remembered guest token. Venue links use the account.
    const access = venueSource ? { isCurrent: venueSource.isCurrent } : { scopeId: id };
    const event = await request(route('tournament', id), access);
    if (venueSource && (!venueSource.isCurrent() || !dialog.open || document.hidden
      || event.id !== id || exactReference && event.version !== venueSource.reference.version)) {
      throw new Error(storeReferenceUnavailable);
    }
    drawEvent(event, venueSource);
  }
  function drawEvent(event, venueSource) {
    const id = event.id;
    const round = event.rounds.at(-1); const me = event.members.find(row => row.id === event.me);
    const attendance = tournamentAttendance(event);
    const assignment = round?.assignments.find(row => row.participantIds.includes(event.me));
    draw(event.name, `<p class="competition-eyebrow">${event.status === 'completed' ? 'Completed' : round ? `Round ${round.number} of ${event.settings.rounds} · ${round.status === 'draft' ? 'Reviewing seats' : round.status}` : 'Registration open'}</p>
      <p>${attendance.attending} attending · ${attendance.pending} awaiting approval${attendance.withdrawn ? ` · ${attendance.withdrawn} left early / no-show` : ''}</p>
      ${event.role === 'admin' ? `<div class="competition-actions">${button('eventInviteMain', 'Invite entrants', !round)}${button('eventManage', attendance.pending ? `Host menu · ${attendance.pending} pending` : 'Host menu', Boolean(round))}${button('eventSpectatorMain', 'Private spectator link')}</div>` : ''}
      ${me.status === 'pending' ? '<p>Entry received. The host must approve you between rounds. You start with zero points.</p>' : ''}
      ${assignment ? assignmentHtml(event, assignment) : `<p>${me.participating ? (me.status === 'left' ? 'You have left play. Your earned points still count for final placings.' : 'Your next Table will appear when the host prepares a round.') : 'You are hosting this event. You can also enter as a player.'}</p>`}
      <div class="competition-actions">${button('eventStandings', 'Standings', true)}${button('eventTables', 'All tables')}${button('eventHistory', 'History')}${button('eventRefresh', 'Refresh')}</div>
      ${!me.participating && event.status !== 'completed' ? button('eventEnter', 'Play in this tournament') : ''}
      ${event.role === 'admin' ? `<div class="competition-host-bar">${!round || round.status === 'complete' ? (event.status !== 'completed' ? button('prepareRound', `Prepare round ${(round?.number || 0) + 1}`) : '') : round.status === 'draft' ? `${round.seatingStale ? '<p>Attendance or points changed. Review the seating again.</p>' : ''}${button('editSeating', 'Review seating')}${button('startRound', 'Start this round', true)}` : '<p>Confirm every Table result before the next round.</p>'}</div>` : ''}
      ${me.participating && me.status === 'active' && event.status !== 'completed' ? button('eventLeave', 'Leave play early') : ''}
      <details><summary>Scoring and round rules</summary><p>${escape(event.rules)}</p><p>Rounds: ${event.settings.rounds}. Preferred Table size: ${event.settings.preferredSize}. ${event.settings.minutes ? `${event.settings.minutes} minutes per round.` : 'Untimed.'} Later seating: ${event.settings.priority === 'new_opponents' ? 'New opponents first' : 'Standings first'}.</p></details>`, venueSource ? () => venueSource.back() : () => home('tournament'));
    bind('#eventStandings', () => eventStandings(event)); bind('#eventTables', () => eventTables(event)); bind('#eventHistory', () => historyScreen('tournament', id)); bind('#eventRefresh', () => eventScreen(id, venueSource));
    bind('#eventManage', () => eventMenu(event)); bind('#eventInviteMain', () => inviteScreen('tournament', id)); bind('#eventSpectatorMain', () => spectatorLinks(event));
    bind('#prepareRound', async () => { await request(route('tournament', id, 'rounds/prepare'), { scopeId: id, body: {} }); await eventScreen(id); });
    bind('#editSeating', () => seatingScreen(event)); bind('#startRound', () => confirmScreen('Start this round?', 'Players will use the reviewed assignments. A timed round’s clock starts now.', async () => {
      await request(route('tournament', id, 'rounds/start'), { scopeId: id, body: { roundId: round.id, baseVersion: event.version } }); await eventScreen(id);
    }, () => eventScreen(id)));
    bind('#eventLeave', () => confirmScreen('Leave play early?', 'Your earned points stay and you remain eligible for final placings. You will not be assigned future rounds.', async () => {
      await request(route('tournament', id, 'members'), { scopeId: id, body: { action: 'leave' } }); await eventScreen(id);
    }, () => eventScreen(id)));
    bind('#eventEnter', async () => {
      const invite = await request(route('tournament', id, 'invites'), { scopeId: id, body: {} });
      await request('join', { body: { token: invite.token, displayName: me.name } }); await eventScreen(id);
    });
    bindAssignments(event);
    if (venueSource) {
      watchEvent(id, latest => {
        if (venueSource.isCurrent() && latest.id === id) drawEvent(latest, venueSource);
      }, { isCurrent: venueSource.isCurrent });
    } else watchEvent(id, drawEvent);
  }
  function assignmentHtml(event, assignment) {
    const round = event.rounds.find(row => row.assignments.some(item => item.id === assignment.id));
    const names = assignment.participantIds.map(id => event.members.find(row => row.id === id)?.name || 'Player');
    return `<article class="competition-table-card"><h3>${assignment.participantIds.includes(event.me) ? 'Your Table' : 'Table'} ${round.assignments.indexOf(assignment) + 1}</h3>
      <p>${names.map(escape).join(' · ')}</p><small>Table host: ${escape(event.members.find(row => row.id === assignment.hostId)?.name)}</small>
      ${assignment.cancelled ? '<p>Unplayed · cancelled · no points</p>' : assignment.gameId ? `<button type="button" class="secondary-action" data-result="${escape(assignment.gameId)}">Review result</button>`
        : assignment.roomCode ? `<p class="competition-code">${escape(assignment.roomCode)}</p><button type="button" class="secondary-action" data-join-table="${escape(assignment.roomCode)}">${session().code === assignment.roomCode ? 'Return to Table' : 'Join Table'}</button>`
        : assignment.hostId === event.me ? `<button type="button" class="primary-action" data-create-table="${escape(assignment.id)}">Create assigned Table</button>` : '<p>Waiting for the assigned Table host.</p>'}
      ${round.endsAt && !assignment.cancelled && !assignment.gameId ? `<button type="button" class="text-action" data-clock="${escape(assignment.id)}">Round clock & final turns</button>` : ''}</article>`;
  }
  function bindAssignments(event) {
    content.querySelectorAll('[data-create-table]').forEach(node => node.addEventListener('click', () => void run(() => {
      const assignment = event.rounds.flatMap(row => row.assignments).find(row => row.id === node.dataset.createTable);
      return launchTable({ kind: 'tournament', id: event.id, name: event.name, assignmentId: assignment.id, playerCount: assignment.participantIds.length });
    }, node)));
    content.querySelectorAll('[data-join-table]').forEach(node => node.addEventListener('click', () => void run(() => joinAssignedTable(event, node.dataset.joinTable), node)));
    content.querySelectorAll('[data-result]').forEach(node => node.addEventListener('click', () => void run(() => gameScreen('tournament', event.id, node.dataset.result, () => eventScreen(event.id)), node)));
    content.querySelectorAll('[data-clock]').forEach(node => node.addEventListener('click', () => void run(() => clockScreen(event.id, node.dataset.clock), node)));
  }
  function eventStandings(event) {
    draw('Tournament standings', `<ol class="competition-ranks">${event.standings.map(row => `<li><span class="competition-rank">${row.rank}</span><span><strong>${escape(row.name)}${row.id === event.me ? ' · You' : ''}</strong><small>${row.kind === 'guest' ? 'Guest · ' : ''}${row.gamesPlayed} ${row.gamesPlayed === 1 ? 'game' : 'games'}${row.status !== 'active' ? ' · ' + escape(statusLabel(row.status)) : ''}</small></span><b>${Number(row.points.toFixed(3))}<small>points</small></b></li>`).join('') || '<p>No entrants yet.</p>'}</ol><p class="competition-help">All played rounds count. Equal point totals share a placing. Late entrants start at zero; early leavers keep earned points.</p>`, () => eventScreen(event.id));
    watchEvent(event.id, eventStandings);
  }
  function eventTables(event) {
    draw('Tournament tables', event.rounds.map(round => `<h3>Round ${round.number} · ${escape(round.status)}</h3>${round.assignments.map(assignment => assignmentHtml(event, assignment)).join('')}`).join('') || '<p>No round prepared yet.</p>', () => eventScreen(event.id)); bindAssignments(event); watchEvent(event.id, eventTables);
  }
  function eventMenu(event) {
    const round = event.rounds.at(-1);
    const attendance = tournamentAttendance(event);
    draw('Tournament host menu', `<p>${attendance.attending} attending · ${attendance.pending} awaiting approval · ${attendance.withdrawn} left early / no-show</p><div class="competition-actions">${button('eventInvite', 'Invite entrants')}${button('eventAddGuest', 'Add a guest')}${button('eventRules', 'View rules')}${button('eventSpectators', 'Private spectator link')}${button('eventMenuRefresh', 'Refresh')}</div>
      <div class="competition-list">${event.members.filter(row => row.participating).map(row => `<section class="competition-member"><strong>${escape(row.name)}</strong><small>${row.kind === 'guest' ? 'Guest' : 'Signed in'} · ${escape(statusLabel(row.status) || 'Attending')}${row.role === 'admin' ? (row.id === event.creatorId ? ' · Host' : ' · Co-host') : ''}</small><div class="competition-actions">
      ${row.status === 'pending' && round?.status !== 'playing' && event.status !== 'completed' ? `<button type="button" data-approve="${escape(row.id)}" class="secondary-action">Approve at zero points</button>` : ''}
      ${row.status === 'left' && round?.status !== 'playing' && event.status !== 'completed' ? `<button type="button" data-restore="${escape(row.id)}" class="secondary-action">Restore attendance</button>` : ''}
      ${row.kind === 'guest' ? `<button type="button" data-access="${escape(row.id)}" class="secondary-action">Give guest access</button>` : event.creatorId === event.me && row.id !== event.creatorId && (row.status === 'active' || (row.status === 'left' && row.role === 'admin')) ? `<button type="button" data-cohost="${escape(row.id)}" data-enabled="${row.role !== 'admin'}" class="secondary-action">${row.role === 'admin' ? 'Remove co-host' : 'Make co-host'}</button>` : ''}
      ${row.status === 'active' && event.status !== 'completed' ? `<button type="button" data-withdraw="${escape(row.id)}" class="text-action">Mark left early / no-show</button>` : ''}</div></section>`).join('')}</div>
      ${round && ['draft', 'playing'].includes(round.status) ? `<details><summary>Recover an unstarted Table</summary><p>Replace only a Table whose game never started. Its old room stays open for review but cannot start a game. No history or points are deleted.</p>${round.assignments.filter(row => row.roomCode && !row.gameId && !row.cancelled).map(row => `<button type="button" data-release-table="${escape(row.id)}" class="secondary-action">Replace unstarted Table ${round.assignments.indexOf(row) + 1}</button>`).join('') || '<p>No linked unstarted assignments to replace.</p>'}</details>` : ''}
      ${round?.status === 'playing' ? `<details><summary>Unplayed no-show Tables</summary><p>Cancel only a Table that never started. It receives no points.</p>${round.assignments.filter(row => !row.gameId && !row.cancelled).map((row, index) => `<button type="button" data-cancel-table="${escape(row.id)}" class="text-action">Cancel unplayed Table ${round.assignments.indexOf(row) + 1}</button>`).join('')}</details>` : ''}`, () => eventScreen(event.id));
    bind('#eventSpectators', () => spectatorLinks(event)); bind('#eventMenuRefresh', async () => eventMenu(await request(route('tournament', event.id), { scopeId: event.id })));
    bind('#eventInvite', () => inviteScreen('tournament', event.id)); bind('#eventRules', () => { draw('Tournament rules', `<p>${escape(event.rules)}</p>`, () => eventMenu(event)); });
    content.querySelector('.competition-actions').insertAdjacentHTML('beforeend', button('eventInvites', 'Manage invites'));
    bind('#eventInvites', () => issuedInvitesScreen('tournament', event.id));
    bind('#eventAddGuest', () => {
      const requestId = crypto.randomUUID(); draw('Add a guest', `<form id="addEventGuest">${field('displayName', 'Guest name', 'required maxlength="80"')}<button type="submit" class="primary-action">Add guest</button></form>`, () => eventMenu(event));
      submit('#addEventGuest', async form => { await request(route('tournament', event.id, 'guests'), { scopeId: event.id, body: { displayName: form.get('displayName'), requestId } }); await eventScreen(event.id); });
    });
    const memberAction = (selector, action, extra = () => ({})) => content.querySelectorAll(selector).forEach(node => node.addEventListener('click', () => void run(async () => {
      await request(route('tournament', event.id, 'members'), { scopeId: event.id, body: { action, targetId: Object.values(node.dataset)[0], ...extra(node) } }); await eventScreen(event.id);
    }, node)));
    memberAction('[data-approve]', 'approve'); memberAction('[data-withdraw]', 'leave'); memberAction('[data-restore]', 'restore'); memberAction('[data-cohost]', 'cohost', node => ({ enabled: node.dataset.enabled === 'true' }));
    content.querySelectorAll('[data-release-table]').forEach(node => node.addEventListener('click', () => void run(() => {
      const assignment = round.assignments.find(row => row.id === node.dataset.releaseTable);
      const names = assignment.participantIds.map(id => event.members.find(row => row.id === id)?.name || 'Player').join(', ');
      confirmScreen(`Replace unstarted Table ${round.assignments.indexOf(assignment) + 1}?`, `${names}. This releases room ${assignment.roomCode} from the assignment so its assigned host can create a replacement. The old room stays open for review but cannot start a game. All recorded history stays. A started game cannot be replaced.`, async () => {
        await request(route('tournament', event.id, 'release-table'), { scopeId: event.id, body: { assignmentId: assignment.id } }); await eventScreen(event.id);
      }, () => eventMenu(event));
    }, node)));
    content.querySelectorAll('[data-access]').forEach(node => node.addEventListener('click', () => void run(async () => {
      const access = await request(route('tournament', event.id, 'guest-access'), { scopeId: event.id, body: { targetId: node.dataset.access } });
      const link = `${location.origin}/index.html#event=${encodeURIComponent(event.id)}&guest=${encodeURIComponent(access.guestToken)}`;
      draw('Guest access link', `<p>Give this only to this guest. It replaces their previous access link and lets them see this event and host their assigned Table. It grants no account awards or host controls.</p><label class="select-field">Private guest link<textarea id="guestAccessLink" readonly rows="4">${escape(link)}</textarea></label>${button('copyGuestAccess', 'Copy guest link')}`, () => eventMenu(event));
      bind('#copyGuestAccess', async () => { await navigator.clipboard.writeText(link); message('Guest link copied.'); });
    }, node)));
    content.querySelectorAll('[data-cancel-table]').forEach(node => node.addEventListener('click', () => void run(() => {
      const assignment = round.assignments.find(row => row.id === node.dataset.cancelTable);
      const number = round.assignments.indexOf(assignment) + 1;
      const names = assignment.participantIds.map(id => event.members.find(row => row.id === id)?.name || 'Player').join(', ');
      confirmScreen(`Cancel unplayed Table ${number}?`, `${names}. No game or points will be invented. A started Table must finish its real game.`, async () => {
        await request(route('tournament', event.id, 'cancel-table'), { scopeId: event.id, body: { assignmentId: assignment.id } }); await eventScreen(event.id);
      }, () => eventMenu(event));
    }, node)));
    watchEvent(event.id, eventMenu);
  }
  async function spectatorLinks(event, created = null) {
    const info = created ? { eventId: event.id, active: true, expiresAt: created.expiresAt } : await request(route('tournament', event.id, 'spectator-links'), { scopeId: event.id });
    if (created) hostViewerLink = { eventId: event.id, expiresAt: created.expiresAt,
      link: `${location.origin}/index.html#watch=${encodeURIComponent(event.id)}&viewer=${encodeURIComponent(created.viewerToken)}` };
    const link = info.active && hostViewerLink?.eventId === event.id && hostViewerLink.expiresAt === info.expiresAt ? hostViewerLink.link : null;
    draw('Private event viewing link', `<p>Share the event board and live Tables with people you choose. No account or tournament entry is needed. Viewers can read life totals, counters, commanders, turns and results without taking a seat.</p>
      <p>Anyone holding this link can view the board and live Tables. Share it privately. Only one link is active; it expires after 24 hours.</p>
      <p>${info.active ? `Active · expires ${escape(new Date(info.expiresAt).toLocaleString())}.` : 'No active spectator link.'}</p>
      ${link ? `<label class="select-field" for="spectatorShareLink">Private spectator link<textarea id="spectatorShareLink" readonly rows="4">${escape(link)}</textarea></label>${button('spectatorCopy', 'Copy spectator link', true)}` : info.active ? '<p class="competition-help">The existing link cannot be recovered on this screen. Create a replacement to share a new link; the previous link will stop working.</p>' : ''}
      <div class="competition-actions">${button('spectatorCreate', info.active ? 'Replace spectator link' : 'Create spectator link', !info.active)}${info.active ? button('spectatorRevoke', 'Revoke spectator link') : ''}</div>`, () => eventMenu(event));
    bind('#spectatorCopy', async () => {
      try { await navigator.clipboard.writeText(link); message('Private spectator link copied.'); }
      catch { const input = content.querySelector('#spectatorShareLink'); input.focus(); input.select(); message('Select and copy this private spectator link.'); }
    });
    const create = async () => spectatorLinks(event, await request(route('tournament', event.id, 'spectator-links'), { scopeId: event.id, body: { action: 'create' } }));
    bind('#spectatorCreate', () => info.active ? confirmScreen('Replace spectator link?', 'The previous link will stop working. The new private link will expire in 24 hours. Tournament entries, games and results stay.', create, () => spectatorLinks(event)) : create());
    bind('#spectatorRevoke', () => confirmScreen('Revoke spectator link?', 'People using this link will lose access on their next refresh. Live Tables check about every 2 seconds; the event board checks every 15 seconds while visible. A slow connection can delay this check. Tournament entries, games and results stay.', async () => {
      await request(route('tournament', event.id, 'spectator-links'), { scopeId: event.id, body: { action: 'revoke' } }); hostViewerLink = null; await spectatorLinks(event); message('Private spectator link revoked.');
    }, () => spectatorLinks(event)));
  }
  async function spectatorRequest(capability, selection = null, signal = null) {
    const suffix = selection ? `spectator/table?round=${encodeURIComponent(selection.round)}&table=${encodeURIComponent(selection.table)}` : 'spectator';
    const response = await fetch(`/api/competitions/${route('tournament', capability.eventId, suffix)}`, {
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', headers: { 'x-event-viewer-token': capability.viewerToken },
      ...(signal ? { signal } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.message || 'Spectator board unavailable.'), { status: response.status, code: data.code });
    return data;
  }
  async function openSpectator(capability, selection = null) {
    draw(selection ? `Watch Table ${selection.table}` : 'Private event board', '<p>Opening this private read-only view…</p>');
    viewer = { eventId: capability.eventId, viewerToken: capability.viewerToken };
    const current = viewer, stamp = viewStamp, navigation = navigationEpoch;
    const failed = error => {
      if (viewer !== current || stamp !== viewStamp || navigation !== navigationEpoch || !dialog.open) return;
      const text = spectatorFailure(error);
      draw('Private viewing unavailable', `${button('spectatorRetry', 'Try again', true)}<p class="competition-help">A spectator link gives no tournament entry or host controls.</p>`);
      bind('#spectatorRetry', () => openSpectator(current, selection)); message(text);
    };
    const update = async () => {
      const controller = new AbortController(); viewerRequestController = controller;
      let board;
      try { board = await spectatorRequest(current, selection, controller.signal); }
      catch (error) { if (error.name === 'AbortError' && document.hidden) return; throw error; }
      finally { if (viewerRequestController === controller) viewerRequestController = null; }
      if (viewer !== current || stamp !== viewStamp || navigation !== navigationEpoch || !dialog.open || document.hidden) return;
      if (board.expiresAt <= board.serverNow) throw Object.assign(new Error('Expired'), { code: 'VIEWER_LINK_EXPIRED' });
      const receivedAt = Date.now(), interval = selection ? 2000 : 15000;
      refreshDrawing = true;
      try {
        draw(board.name, selection
          ? `${button('spectatorBackBoard', 'Back to event board')}${spectatorTableHtml(board)}${button('spectatorTableRefresh', 'Refresh Table')}`
          : `${spectatorBoardHtml(board)}${button('spectatorRefresh', 'Refresh board')}`, selection ? () => openSpectator(current) : null);
        freshness(interval, receivedAt);
        bind('#spectatorRefresh', () => openSpectator(current));
        bind('#spectatorBackBoard', () => openSpectator(current));
        bind('#spectatorTableRefresh', () => openSpectator(current, selection));
        content.querySelectorAll('[data-watch-round]').forEach(node => node.addEventListener('click', () => void run(() => openSpectator(current,
          { round: Number(node.dataset.watchRound), table: Number(node.dataset.watchTable) }), node)));
      } finally { refreshDrawing = false; }
      const offset = board.serverNow - Date.now();
      startViewClock(() => {
        const now = Date.now() + offset;
        if (now >= board.expiresAt) { failed({ code: 'VIEWER_LINK_EXPIRED' }); return; }
        const output = content.querySelector('#spectatorRoundClock');
        if (output) output.textContent = `${selection ? 'Official round · ' : ''}${spectatorClockText(selection && board.status === 'complete' ? { ...board, status: 'playing' } : board, now)}`;
        const gameClock = content.querySelector('#spectatorTableTurn');
        if (selection && gameClock) gameClock.textContent = spectatorTableClockText(board, now);
        if (selection) freshness(interval, receivedAt);
      });
    };
    try { await update(); if (viewer === current && stamp === viewStamp && navigation === navigationEpoch && dialog.open) (selection ? tableRefresh : refresh).start(update, failed); }
    catch (error) { failed(error); }
  }
  function seatingScreen(event) {
    const round = event.rounds.at(-1); const entrants = event.members.filter(row => row.participating && row.status === 'active');
    draw('Review seating', `<p>Each entrant plays once. Tables need 2–8 players. Choose exactly one host per Table. ${round.seatingStale ? 'Attendance or points changed; regenerate the suggestion first.' : ''}</p>
      ${button('regenerateSeats', 'Suggest seats again')}<form id="seatingForm">${entrants.map(row => {
        const current = round.assignments.findIndex(table => table.participantIds.includes(row.id));
        return `<fieldset class="competition-seat-choice"><legend>${escape(row.name)}</legend><label>Table<select name="${escape(row.id)}">${Array.from({ length: Math.min(64, Math.floor(entrants.length / 2)) }, (_, index) => `<option value="${index}" ${index === current ? 'selected' : ''}>${index + 1}</option>`).join('')}</select></label><label><input type="checkbox" name="host_${escape(row.id)}" ${round.assignments[current]?.hostId === row.id ? 'checked' : ''}> Hosts Table</label></fieldset>`;
      }).join('')}<button class="primary-action" type="submit">Save reviewed seating</button></form>`, () => eventScreen(event.id));
    bind('#regenerateSeats', async () => { await request(route('tournament', event.id, 'rounds/prepare'), { scopeId: event.id, body: { reseed: true, baseVersion: event.version } }); await eventScreen(event.id); });
    submit('#seatingForm', async form => {
      const groups = new Map();
      for (const entrant of entrants) { const key = form.get(entrant.id); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(entrant.id); }
      const tables = [...groups.entries()].sort(([a], [b]) => Number(a) - Number(b)).map(([, group]) => {
        const hosts = group.filter(id => form.has(`host_${id}`)); if (hosts.length !== 1) throw new Error('Choose exactly one host for each Table.');
        return [hosts[0], ...group.filter(id => id !== hosts[0])];
      });
      await request(route('tournament', event.id, 'rounds/seating'), { scopeId: event.id, body: { roundId: round.id, baseVersion: event.version, tables } }); await eventScreen(event.id);
    });
  }
  async function clockScreen(id, assignmentId) {
    const event = await request(route('tournament', id), { scopeId: id });
    drawClock(event, assignmentId);
  }
  function drawClock(event, assignmentId) {
    const id = event.id;
    const round = event.rounds.find(row => row.assignments.some(table => table.id === assignmentId));
    if (!round) { drawEvent(event); return; }
    const assignment = round.assignments.find(row => row.id === assignmentId); const clock = assignment.clock; const canManage = event.role === 'admin' || assignment.hostId === event.me;
    const active = round.status === 'playing' && !assignment.cancelled && !assignment.gameId;
    const remainingMs = Math.max(0, round.endsAt - event.serverNow); const requestId = crypto.randomUUID();
    draw('Round clock & final turns', `<p><output id="eventRoundCountdown">${remainingMs ? `${Math.ceil(remainingMs / 60_000)} minutes remaining.` : 'Round time has ended.'}</output></p>
      <p>${!clock ? 'Finish the active turn after time is called, then five additional turns total.' : clock.phase === 'current_turn' ? 'Finish the turn that was active when time was called.' : clock.phase === 'extra_turns' ? `${clock.remaining} additional turn${clock.remaining === 1 ? '' : 's'} remaining.` : 'All five additional turns have finished.'}</p>
      <p class="competition-help">Record every actual turn, including extra-turn effects. This counter is separate from normal turn tracking.</p>
      ${!active ? '<p>This Table is not playing. Open the tournament to review its current status.</p>' : !canManage ? '<p>Your Table host records these turns and confirms the finish.</p>' : !clock ? button('callRoundTime', 'Call time for this Table', true) : clock.phase !== 'done' ? button('recordFinalTurn', clock.phase === 'current_turn' ? 'Current turn finished' : `Additional turn ${6 - clock.remaining} finished`, true) : button('recordTimedDraw', 'Confirm surviving players tied', true)}
      ${button('refreshRoundClock', 'Refresh clock')}`, () => eventScreen(id));
    const output = content.querySelector('#eventRoundCountdown'); const offset = event.serverNow - Date.now();
    const tick = () => {
      if (!dialog.open || !output.isConnected) return;
      const seconds = Math.max(0, Math.ceil((round.endsAt - Date.now() - offset) / 1000));
      output.textContent = seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} remaining` : 'Round time has ended.';
    };
    const resumeClock = () => { startViewClock(tick); watchEvent(id, latest => drawClock(latest, assignmentId)); };
    const clockAction = work => async () => {
      const stamp = viewStamp, navigation = navigationEpoch;
      try { await work(); }
      catch (error) {
        // run pauses this view before an action. A rejection must not freeze its official clock.
        if (stamp === viewStamp && navigation === navigationEpoch && dialog.open && output.isConnected) resumeClock();
        throw error;
      }
    };
    bind('#refreshRoundClock', clockAction(() => clockScreen(id, assignmentId)));
    const action = async action => { await request(route('tournament', id, `clock/${assignmentId}`), { scopeId: id, body: { action, requestId } }); await clockScreen(id, assignmentId); };
    bind('#callRoundTime', clockAction(() => action('time_called'))); bind('#recordFinalTurn', clockAction(() => action('finish_turn')));
    bind('#recordTimedDraw', clockAction(async () => {
      const current = session();
      if (current.code !== assignment.roomCode) throw new Error('Open the assigned Table on its host phone to confirm the surviving players.');
      await request('tables/timed-draw', { scopeId: id, connectionId: current.connectionId,
        body: { code: current.code, baseVersion: current.snapshot.version } });
      await request(route('tournament', id, 'reconcile'), { scopeId: id, body: {} });
      const ctx = await request(`tables/context?code=${encodeURIComponent(current.code)}`, { scopeId: id, connectionId: current.connectionId });
      await gameScreen('tournament', id, ctx.gameId, () => eventScreen(id));
    }));
    resumeClock();
  }

  function setPending(value) { pendingRevision++; pending = value; writeLocal(pendingKey, value, sessionStorage); }
  function leaveFinishedToContinue(action, previous) {
    draw('Continue to your next Table?', `<p>Your finished Table stays recorded. Leave its seat, then continue to your next assignment.</p>${button('leaveFinishedContinue', 'Leave finished Table and continue', true)}`, previous);
    bind('#leaveFinishedContinue', async () => { await adapter.leaveFinishedTable(); await action(); });
  }
  function joinAssignedTable(event, code) {
    const transition = finishedTableTransition(session(), code);
    if (transition === 'confirm') return leaveFinishedToContinue(() => joinAssignedTable(event, code), () => eventScreen(event.id));
    if (transition === 'blocked') {
      draw('Your current Table is open', `<p>Finish or leave your current Table before joining the next assignment. Your seat stays connected.</p>${button('returnCurrentTable', 'Return to current Table', true)}`, () => eventScreen(event.id));
      bind('#returnCurrentTable', () => close(() => adapter.returnToTable())); return;
    }
    rememberRoom(code, event.id); close(() => adapter.joinTable(code));
  }
  async function launchTable(link) {
    const current = session();
    if (finishedTableTransition(current) === 'confirm') return leaveFinishedToContinue(() => launchTable(link), () => scopeScreen(link.kind, link.id));
    if (current.code && current.snapshot?.turn?.gameStarted) {
      draw('Your current Table is open', `<p>Finish or leave that Table before creating another one. Opening Pods and tournaments keeps your seat connected.</p>${button('returnCurrentTable', 'Return to current Table', true)}`, () => scopeScreen(link.kind, link.id));
      bind('#returnCurrentTable', () => { close(); adapter.returnToTable(); }); return;
    }
    if (current.code && current.snapshot && current.seatId === current.snapshot.hostSeatId) {
      const linked = await request(`tables/context?code=${encodeURIComponent(current.code)}`, {
        scopeId: roomScopes.get(current.code), connectionId: current.connectionId,
      });
      if (!sameSeat(current)) return;
      if (linked.released) {
        adapter.onCompetitionContext?.(linked, current);
        draw('Create the replacement Table?', `<p>Table ${escape(current.code)} was replaced. The old room stays open for review but cannot start a game. Leave its seat on this phone, then create the assigned replacement. Recorded history and points stay.</p>${button('leaveReleasedContinue', 'Leave replaced Table and continue', true)}`, () => scopeScreen(link.kind, link.id));
        bind('#leaveReleasedContinue', async () => { await adapter.leaveReplacedTable(current.code); await launchTable(link); }); return;
      }
      if (linked.linked) {
        const same = linked.canAccess && linked.kind === link.kind && linked.id === link.id
          && (!link.assignmentId || linked.assignmentId === link.assignmentId);
        if (same) { close(); adapter.returnToTable(); return; }
        draw('Your Table is already linked', `<p>Leave this Table before creating one for ${escape(link.name)}. Its existing group and results are kept.</p>${button('returnCurrentTable', 'Return to current Table', true)}`, () => scopeScreen(link.kind, link.id));
        bind('#returnCurrentTable', () => { close(); adapter.returnToTable(); }); return;
      }
      confirmScreen('Use your current Table?', `This Table will belong to ${link.name} for its successive games. Its completed results require host confirmation.`, async () => {
        const navigation = navigationEpoch;
        setPending({ ...link, forRoomCode: current.code }); await syncSetup(true);
        if (navigation === navigationEpoch) close(() => adapter.returnToTable());
      }, () => scopeScreen(link.kind, link.id)); return;
    }
    setPending({ ...link, forRoomCode: null }); close(() => adapter.createTable(link));
  }
  async function syncSetup(force = false, seatRetry = null, retryLease = null) {
    const current = session(); if (!current.code || !current.connectionId) return;
    let revision = pendingRevision;
    const binding = pending?.forRoomCode === current.code ? pending : null;
    if (seatRetry && binding) return;
    const scopeId = binding?.id || roomScopes.get(current.code);
    const capability = entrantCapability(scopeId);
    if (binding?.entrantChanged) {
      const error = Object.assign(new Error('The event entrant changed. Choose the group again before starting.'), { code: 'TABLE_SETUP_CHANGED' });
      setupStatus.hidden = false; setupStatus.textContent = error.message; throw error;
    }
    if (seatRetry && capability) return;
    const lease = retryLease || (!capability ? accountAccess() : null);
    const retryCurrent = () => !seatRetry || (adapter.getPendingSeatAssociation?.() === seatRetry && seatRetry.code === current.code
      && seatRetry.seatId === current.seatId && seatRetry.sessionEpoch === current.sessionEpoch && adapter.isAccountAccessCurrent?.(retryLease));
    if (!retryCurrent()) return;
    if (binding && !capability) {
      try { checkAccountAccess(lease); }
      catch (error) { setupStatus.hidden = false; setupStatus.textContent = `Group link needs attention: ${error.message}`; throw error; }
    }
    if (!enabled) {
      if (!binding) return;
      const error = Object.assign(new Error('Group setup is unavailable or still loading. Retry this group link before starting.'), { code: 'COMPETITION_SETUP_UNAVAILABLE' });
      setupStatus.hidden = false; setupStatus.textContent = error.message; throw error;
    }
    const epoch = authEpoch;
    const currentSetup = () => entrantCapability(scopeId) === capability && (capability !== null || epoch === authEpoch)
      && !binding?.entrantChanged && sameSeat(current) && pendingRevision === revision && retryCurrent()
      && (lease?.status !== 'authorized' || adapter.isAccountAccessCurrent?.(lease));
    if (syncing && syncing.current()) {
      const previous = syncing; const result = await previous.promise;
      if (binding && previous.binding === binding) return result;
      if (syncing === previous) syncing = null;
      return force && currentSetup() ? syncSetup(true, seatRetry, retryLease) : undefined;
    }
    const key = setupObservationKey(current.snapshot, current.seatId, current.connectionId, authEpoch);
    const discovery = contextObservationKey(current.snapshot, current.seatId, current.connectionId, authEpoch);
    if (!discovery || (!key && !force)) return;
    if (!force && key === observation && contextAttempt === discovery) return syncing?.promise;
    observation = key; contextAttempt = discovery;
    clearTimeout(retrySetup);
    const canAssociate = () => binding || capability || seatRetry || !adapter.getPendingSeatAssociation?.();
    const verifyBinding = (result, requireSeat = false) => {
      if (binding && (result?.linked !== true || result.canAccess !== true || result.released || result.kind !== binding.kind || result.id !== binding.id
        || (binding.assignmentId && result.assignmentId !== binding.assignmentId) || (requireSeat && result.seatLinked !== true))) {
        throw Object.assign(new Error('The requested group or seat link was not confirmed. Retry the group link before starting.'), { code: 'TABLE_BINDING_UNCONFIRMED' });
      }
    };
    const work = (async () => {
      let result;
      if (binding) {
        setupStatus.textContent = `Linking this Table to ${binding.name}…`; setupStatus.hidden = false;
        result = await request('tables/bind', { scopeId, connectionId: current.connectionId, body: { ...binding, code: current.code }, viewAware: false, isCurrent: currentSetup });
        if (!currentSetup()) return;
        verifyBinding(result);
      } else if (seatRetry?.retryClaim) {
        // A warned room claim can leave a server-side unresolved seat even on an unbound Table.
        result = await request('tables/claim', { connectionId: current.connectionId, body: { code: current.code }, viewAware: false, isCurrent: currentSetup });
      } else result = await request(`tables/context?code=${encodeURIComponent(current.code)}`, { scopeId, connectionId: current.connectionId,
        noAccount: !canAssociate() || Boolean(lease && lease.status !== 'authorized'), viewAware: false, isCurrent: currentSetup });
      if (!currentSetup()) return;
      if (!seatRetry?.retryClaim && canAssociate() && (capability || !lease || lease.status === 'authorized') && key && result.linked && result.canAccess && !result.released && !result.seatLinked) {
        result = await request('tables/claim', { scopeId: result.id, connectionId: current.connectionId, body: { code: current.code }, viewAware: false,
          isCurrent: () => currentSetup() && canAssociate() });
        if (!currentSetup()) return;
      }
      verifyBinding(result, true);
      context = result;
      if (context.canAccess) rememberRoom(current.code, context.id);
      if (!currentSetup()) return;
      if (binding) { setPending(null); revision = pendingRevision; }
      contextButton.hidden = false; contextButton.textContent = context.linked ? context.canAccess ? `Return to ${context.kind === 'pod' ? 'Pod' : 'tournament'}` : 'About this private Table' : 'Pods & tournaments';
      intermissionButton.hidden = !context.linked || !context.canAccess;
      intermissionButton.textContent = context.kind === 'tournament' ? 'Review tournament result' : 'Review Pod result';
      lobbyButton.hidden = !context.linked || !context.canAccess;
      lobbyButton.textContent = context.kind === 'tournament' ? 'Open tournament' : 'Open Pod';
      setupStatus.textContent = context.released ? `${context.name} · This Table was replaced. It cannot start a game. Open the tournament for the current assignment.` : context.linked ? context.canAccess ? `${context.name} · Your seat is linked. Results count after host confirmation.` : 'Private group Table. Guests can play normally.' : '';
      setupStatus.hidden = !key || !setupStatus.textContent;
      const parent = document.querySelector(current.snapshot.lifecycle.status === 'intermission' ? '#intermissionPanel' : '#lobbyControls');
      if (parent && setupStatus.parentElement !== parent) parent.prepend(setupStatus);
      const confirmedSeat = seatRetry && (result.linked === false || (result.linked === true && result.canAccess === true && result.seatLinked === true && !result.released)) ? seatRetry : null;
      adapter.onCompetitionContext?.(context, current, confirmedSeat);
      if (!currentSetup()) return;
      // A host may finish linking just after a second phone joins. Retry only
      // while setup is open; never key a request to snapshot version or life.
      if (key && !context.linked) retrySetup = setTimeout(() => { if (setupObservationKey(session().snapshot, session().seatId, session().connectionId, authEpoch)) void syncSetup(true).catch(() => {}); }, 5000);
      return binding || confirmedSeat ? { binding, confirmedSeat, current: currentSetup } : undefined;
    })().catch(error => {
      if (!currentSetup()) return;
      if (binding) error.isCurrentGroup = currentSetup;
      setupStatus.hidden = !key; setupStatus.textContent = `Group link needs attention: ${error.message}`; throw error;
    });
    const operation = { promise: work, current: currentSetup, binding }; syncing = operation;
    try { return await work; }
    finally { if (syncing === operation) syncing = null; }
  }
  async function tableScreen() {
    const current = session();
    if (!current.code) return home('pod');
    let result;
    try { result = await request(`tables/context?code=${encodeURIComponent(current.code)}`, { scopeId: roomScopes.get(current.code), connectionId: current.connectionId }); }
    catch (error) { if (sameSeat(current)) throw error; return; }
    if (!sameSeat(current)) return;
    context = result; adapter.onCompetitionContext?.(context, current);
    if (!context.linked) return home('pod');
    if (!context.canAccess) { draw('Private group Table', context.kind === 'tournament'
      ? '<p>You can play this Table normally. The event host can give you a guest access link to view your tournament.</p>'
      : '<p>You can play this Table normally as a guest. A private Pod invite is required to join its membership and ratings.</p>'); return; }
    const kind = context.kind, id = context.id;
    const linkedMembers = (context.roster || []).filter(row => row.kind === 'member').length;
    const guestSeats = (context.roster || []).length - linkedMembers;
    draw(context.name, `${context.released ? '<p>This Table was replaced and cannot start a game. Open the tournament to find your current assignment. Recorded history stays.</p>' : `<p>Your Table is linked to this ${kind === 'pod' ? 'Pod' : 'tournament'}.</p>`}<div class="competition-list">${(context.roster || []).map(row => `<p><strong>${escape(row.name)}</strong> · ${row.kind === 'guest' ? 'Guest' : 'Linked member'}</p>`).join('')}</div>
      ${kind === 'pod' && !current.snapshot.turn.gameStarted ? `<p id="tableCreditSummary" class="competition-help">${linkedMembers} linked member${linkedMembers === 1 ? '' : 's'} · ${guestSeats} guest${guestSeats === 1 ? '' : 's'}. Guests can play. For Pod credit, sign in, join the Pod and link your seat before the game starts. Results count after host confirmation.</p>` : ''}
      <div class="competition-actions">${button('openTableScope', kind === 'pod' ? 'Open Pod' : 'Open tournament', true)}${current.snapshot.gameResult ? button('reviewTableFinish', 'Review finishing order') : ''}${button('refreshTableLink', 'Refresh linked seats')}</div>
      ${kind === 'tournament' && !context.released && context.assignedGuests?.length && !current.snapshot.turn.gameStarted && current.seatId === current.snapshot.hostSeatId ? `<details><summary>Link an event guest’s seat</summary><p>Only guest entrants can be attested here. Signed-in entrants link their own seat.</p><form id="attestEventGuest"><label class="select-field">Guest<select name="participantId">${context.assignedGuests.map(row => `<option value="${escape(row.id)}">${escape(row.name)}</option>`).join('')}</select></label><label class="select-field">Claimed Table seat<select name="seatId">${context.roster.filter(row => !row.participantId).map(row => `<option value="${row.seatId}">P${row.seatId + 1} · ${escape(row.name)}</option>`).join('')}</select></label><button class="secondary-action" type="submit">Attest guest seat</button></form></details>` : ''}`, () => home(kind));
    bind('#openTableScope', () => scopeScreen(kind, id)); bind('#refreshTableLink', async () => { await syncSetup(true); await tableScreen(); });
    bind('#reviewTableFinish', async () => {
      await request(route(kind, id, 'reconcile'), { scopeId: id, body: {} });
      const ctx = await request(`tables/context?code=${encodeURIComponent(current.code)}`, { scopeId: id, connectionId: current.connectionId });
      if (!ctx.gameId) throw new Error('Completion capture is still pending. Refresh and try again.');
      await gameScreen(kind, id, ctx.gameId, tableScreen);
    });
    submit('#attestEventGuest', async form => {
      if (form.get('seatId') === null) throw new Error('No unlinked claimed seat is available.');
      await request('tables/attest-guest', { scopeId: id, connectionId: current.connectionId,
        body: { code: current.code, participantId: form.get('participantId'), seatId: Number(form.get('seatId')) } });
      await tableScreen();
    });
  }

  backButton.addEventListener('click', () => { if (conversation?.handleBack?.() === true) return; if (back) void run(back, backButton); }); closeButton.addEventListener('click', close);
  dialog.addEventListener('cancel', event => {
    if (blocksDismissal()) { event.preventDefault(); return; }
    retireReportScreen(); stopInviteScanner(); stopView(); viewer = null; navigationEpoch++;
  });
  dialog.addEventListener('close', () => {
    stopInviteScanner(); stopView(); viewer = null; const next = afterClose; afterClose = null;
    if (next) next(); else adapter.onClose();
  });
  document.addEventListener('visibilitychange', () => {
    refresh.visibilityChanged(); tableRefresh.visibilityChanged(); clearInterval(viewClock); viewClock = null;
    if (!document.hidden && viewClockTick && dialog.open) { viewClockTick(); if (viewClockTick) viewClock = setInterval(viewClockTick, 1000); }
    if(!document.hidden)return;
    retireReportScreen();
    // Brief app switches keep private code inputs, drafts and the same pending attempt.
    if (!['private-challenges', 'nearby', 'nearby-publication', 'public-introduction', 'come-play', 'come-play-browse', 'public-review', 'playing-now', 'introduction-report', 'come-play-report', 'nearby-player-report', 'nearby-pod-report', 'external-attendance'].includes(conversation?.surface)
      && !conversation?.hasPrivateChallenge?.() && !conversation?.hasComePlay?.() && !conversation?.pauseDraft?.()) retireConversation();
    viewerRequestController?.abort(); viewerRequestController = null;
    stopInviteScanner();const panel=content.querySelector('#podInviteScanPanel');if(panel)panel.hidden=true;
  });
  window.addEventListener('pagehide', () => { retireReportScreen(); retireConversation(); stopInviteScanner(); stopView(); viewer = null; });
  const communityButton = document.querySelector('#communityButton');
  const communityFromHome = () => communityScreen(undefined, false, 'All', undefined, undefined, [], true);
  communityButton?.addEventListener('click', () => void run(communityFromHome));
  document.querySelector('#myPodsButton').addEventListener('click', () => void run(() => home('pod')));
  document.querySelector('#tournamentsButton').addEventListener('click', () => void run(() => home('tournament')));
  contextButton.addEventListener('click', () => { adapter.closeTableMenu(); void run(tableScreen); });
  intermissionButton.addEventListener('click', () => void run(tableScreen));
  lobbyButton.addEventListener('click', () => void run(tableScreen));
  // Retry only the public configuration. Replaying init here could reopen
  // a private link or replace a screen the player opened while offline.
  let retryConfig = false, reconnect = 0;
  const refreshHome = () => { void loadConfig().catch(() => {}); };
  window.addEventListener('online', () => {
    reconnect++;
    if (retryConfig) refreshHome();
  });
  async function loadConfig() {
    const configRevision = ++storeConfigRevision, started = reconnect;
    retryConfig = false;
    let config;
    try {
      config = await request('config', { noAccount: true, viewAware: false });
    } catch (error) {
      if (configRevision === storeConfigRevision) {
        retryConfig = true;
        // The online event can beat rejection of the original offline fetch.
        if (started !== reconnect) refreshHome();
      }
      throw error;
    }
    if (configRevision !== storeConfigRevision) return false;
    storeReferencesEnabled = config.storeReferencesEnabled === true;
    enabled = config.enabled === true; podDeletionEnabled = config.podDeletionEnabled === true; podInviteScannerEnabled = config.podInviteScannerEnabled === true; podConversationEnabled = config.podConversationEnabled === true; podChallengesEnabled = config.podChallengesEnabled === true; podFeedEnabled = config.podFeedEnabled === true; communityUpdatesEnabled = config.communityUpdatesEnabled === true;
    resetSocialAccess();
    socialConfigured = config.communitySocialEnabled === true && typeof adapter.openCommunitySocial === 'function';
    socialPilot = socialConfigured && config.communitySocialPilot === true;
    checkSocialAccess();
    podReportsEnabled = config.podReportsEnabled === true;
    podFriendlyChallengesEnabled = config.podFriendlyChallengesEnabled === true;
    podPlayerToPodHandoffEnabled = config.podPlayerToPodHandoffEnabled === true;
    podToPodHandoffEnabled = config.podToPodHandoffEnabled === true;
    podGameStoriesEnabled = config.podGameStoriesEnabled === true;
    podMentionsEnabled = config.podMentionsEnabled === true;
    if (communityButton) communityButton.hidden = !(enabled && podFeedEnabled && podConversationEnabled);
    document.querySelector('#myPodsButton').hidden = !enabled; document.querySelector('#tournamentsButton').hidden = !enabled;
    return true;
  }
  async function init() {
    const navigation = navigationEpoch;
    storeReferencesEnabled = false;
    const venueEntry = content.querySelector('#hubVenueEventLinks');
    if (venueEntry) venueEntry.hidden = true;
    const fragment = parseCompetitionFragment(location.hash) || retryFragment;
    // Capabilities leave the address bar before any network request.
    if (fragment) { retryFragment = fragment; history.replaceState(null, '', location.pathname + location.search); }
    if (fragment?.viewerToken) draw('Private event board', '<p>Opening this private read-only view…</p>');
    try {
      if (!await loadConfig()) return;
      if (navigation !== navigationEpoch) return;
      if (!enabled) { if (fragment) draw('Invites unavailable', '<p>Pods and tournaments are not enabled on this server.</p>'); return; }
      retryFragment = fragment;
      if (fragment) history.replaceState(null, '', location.pathname + location.search);
      if (fragment?.viewerToken) await openSpectator(fragment);
      else if (fragment?.invite) await invitePreview(fragment.invite);
      else if (fragment?.eventId) {
        const generation = beginEntry(fragment.eventId);
        const event = await request(route('tournament', fragment.eventId), { guestToken: fragment.guestToken, noAccount: true });
        if (generation !== entryGenerations.get(fragment.eventId)) return;
        rememberGuest({ ...event, guestToken: fragment.guestToken }); await eventScreen(event.id);
      }
      if (latestSnapshot) void syncSetup(true).catch(() => {});
      retryFragment = null;
    } catch (error) { if (fragment && navigation === navigationEpoch) {
      draw('Invite unavailable', `<p>${escape(error.message)}</p><p>Ask a member for a fresh invite if this link has expired or been revoked.</p><div class="competition-actions">${button('useAnotherInvite', 'Use another invite', true)}${button('retryInvite', 'Try again')}</div>`);
      bind('#retryInvite', init); bind('#useAnotherInvite', () => { retryFragment = null; currentInvite = null; inviteForm(); });
    } }
  }
  window.addEventListener('hashchange', () => {
    stopInviteScanner();
    if (parseCompetitionFragment(location.hash)) void run(async () => {
      draw('Opening invite…', '<p>Checking this private link…</p>');
      await init();
    });
  });
  return {
    init, isOpen: () => dialog.open, openSpectator,
    openPrivateChallenges: () => { void run(privateChallengesScreen); },
    openNearby: () => { void run(nearbyScreen); },
    openPublicIntroduction: (introductionId, opener) => {
      if (conversation?.canClose?.() === false) return;
      const origin = opener || (!dialog.open && document.activeElement?.id === 'publicIntroductionButton' ? document.activeElement : null);
      void run(() => publicIntroductionScreen(introductionId, origin));
    },
    openComePlay: id => {
      if (conversation?.canClose?.() === false) return;
      if (conversation?.hasDrafts?.()) { conversation.focusDraft?.(); message('Finish your draft, then reopen the come-play link.'); return; }
      const opener = !dialog.open && document.activeElement?.id === 'publicIntroductionButton' ? document.activeElement : null;
      void run(() => publicLinkScreen('come-play', id, opener));
    },
    openPublicReview: opener => {
      if (conversation?.canClose?.() === false) return;
      if (conversation?.hasDrafts?.()) { conversation.focusDraft?.(); message('Finish your draft before reviewing reports.'); return; }
      void run(() => publicLinkScreen('public-review', undefined, opener));
    },
    openComePlayBrowse: opener => {
      if (conversation?.canClose?.() === false) return;
      if (conversation?.hasDrafts?.()) { conversation.focusDraft?.(); message('Finish your draft, then reopen Come Play.'); return; }
      void run(() => publicLinkScreen('come-play-browse', undefined, opener));
    },
    openPlayingNow: (reference, opener) => {
      if (conversation?.canClose?.() === false) return;
      if (conversation?.hasDrafts?.()) { conversation.focusDraft?.(); message('Finish your draft, then reopen Playing Now.'); return; }
      void run(() => publicLinkScreen('playing-now', reference, opener));
    },
    openIntroductionReport: reference => {
      if (conversation?.canClose?.() === false) return;
      if (conversation?.hasDrafts?.()) { conversation.focusDraft?.(); message('Finish your draft, then reopen the report link.'); return; }
      void run(() => publicLinkScreen('introduction-report', reference));
    },
    openComePlayReport: reference => {
      if (conversation?.canClose?.() === false) return;
      if (conversation?.hasDrafts?.()) { conversation.focusDraft?.(); message('Finish your draft, then reopen the report link.'); return; }
      void run(() => publicLinkScreen('come-play-report', reference));
    },
    openNearbyReport: reference => {
      if (conversation?.canClose?.() === false) return;
      if (conversation?.hasDrafts?.()) { conversation.focusDraft?.(); message('Finish your draft, then reopen the report link.'); return; }
      const surface = reference.kind === 'nearby-pod-report' ? 'nearby-pod-report' : 'nearby-player-report';
      void run(() => publicLinkScreen(surface, reference));
    },
    openExternalAttendance: reference => {
      if (conversation?.canClose?.() === false) return;
      if (conversation?.hasDrafts?.()) { conversation.focusDraft?.(); message('Finish your draft, then reopen the meetup invitation.'); return; }
      void run(() => publicLinkScreen('external-attendance', reference));
    },
    retireComePlay: () => { if (['public-review', 'come-play', 'come-play-browse', 'come-play-report'].includes(conversation?.surface) || conversation?.hasComePlay?.()) retireConversation(); },
    retirePlayingNow: () => { if (conversation?.surface === 'playing-now') retireConversation(); },
    retirePublicIntroduction: () => { if (conversation?.surface === 'public-introduction') retireConversation(); },
    retireIntroductionReport: () => { if (conversation?.surface === 'introduction-report') retireConversation(); },
    retireExternalAttendance: () => { if (conversation?.surface === 'external-attendance') retireConversation(); },
    retireNearby: () => { if (['nearby', 'nearby-publication', 'nearby-player-report', 'nearby-pod-report'].includes(conversation?.surface)) retireConversation(); },
    retireCommunitySocial() {
      if (!socialPilot) return;
      resetSocialAccess();
      if (['feed', 'social'].includes(conversation?.surface)) retireConversation();
    },
    retirePrivateChallenges: () => { if (conversation?.surface === 'private-challenges') retireConversation(); },
    retirePodConversation: () => { if (['messages', 'discussions'].includes(conversation?.surface)) retireConversation(); },
    clearRequestActivity: () => conversation?.clearActivity?.(),
    clearFeedPreferences: account => writeLocal(feedKey(account), null),
    retirePodFeed: () => { if (['feed', 'discussions'].includes(conversation?.surface)) retireConversation(); },
    retirePodReports: retireReportScreen,
    async returnToTournament() { if (context?.linked && context.canAccess && context.kind === 'tournament') await run(() => eventScreen(context.id)); },
    async openTournamentClock() { if (context?.linked && context.canAccess && context.kind === 'tournament' && context.assignmentId) await run(() => clockScreen(context.id, context.assignmentId)); },
    observeTable(snapshot) {
      const priorCode = latestSnapshot?.code;
      latestSnapshot = snapshot;
      if (priorCode !== snapshot?.code) { context = null; observation = null; contextAttempt = null; adapter.onCompetitionContext?.(null); }
      if (!enabled) return;
      const current = session(), key = setupObservationKey(snapshot, current.seatId, current.connectionId, authEpoch);
      const discovery = contextObservationKey(snapshot, current.seatId, current.connectionId, authEpoch);
      if (discovery) contextButton.hidden = false;
      const busy = syncing?.current();
      if (!busy && key && key !== observation) void syncSetup().catch(() => {});
      else if (!busy && discovery && discovery !== contextAttempt) void syncSetup(true).catch(() => {});
      if (!key) clearTimeout(retrySetup);
    },
    captureTableCreation() {
      const binding = pending, revision = pendingRevision, epoch = authEpoch;
      const entrant = binding?.kind === 'tournament' && guests[binding.id]?.guestToken;
      const lease = binding && !entrant ? accountAccess() : null;
      const canBind = () => revision === pendingRevision && (entrant ? guests[binding.id]?.guestToken === entrant
        : epoch === authEpoch && (!adapter.getAccountAccess || (lease?.status === 'authorized' && adapter.isAccountAccessCurrent?.(lease))));
      return Object.freeze({ pending: binding, canBind });
    },
    seatBindingIntent(code) {
      const binding = hasPendingTableBinding(code) ? pending : null;
      const scopeId = binding?.id || roomScopes.get(code);
      const guest = Boolean(scopeId && guests[scopeId]?.guestToken);
      return binding || guest ? { pending: binding, scopeId, guest } : null;
    },
    async retrySeatAssociation(association, lease) {
      if (association && lease?.status === 'authorized') return syncSetup(true, association, lease);
    },
    async tableCreated(code, creation) {
      if (creation && creation.pending !== pending) return;
      if (!pending) return;
      if (creation && !creation.canBind()) {
        const error = recoveryBlocked(); error.isCurrentGroup = creation.canBind;
        setupStatus.hidden = false; setupStatus.textContent = error.message; throw error;
      }
      if (pending.forRoomCode && pending.forRoomCode !== code) throw new Error('The pending group link belongs to another Table. Return to that Table or cancel it before retrying.');
      if (!pending.forRoomCode) setPending({ ...pending, forRoomCode: code });
      await syncSetup(true);
    },
    async beforeStart() {
      const code = session().code;
      if (!hasPendingTableBinding(code)) return;
      if (!pending.forRoomCode) setPending({ ...pending, forRoomCode: code });
      const binding = pending;
      const outcome = await syncSetup(true);
      const requireCurrentBinding = () => {
        if (outcome?.binding !== binding || !outcome.current()) throw Object.assign(new Error('The group link changed. Retry Start for the current group.'), { code: 'TABLE_SETUP_CHANGED' });
      };
      requireCurrentBinding();
      return requireCurrentBinding;
    },
    clearPending() { setPending(null); },
    authChanged(signedIn, { restored = false } = {}) {
      resetSocialAccess();
      if (signedIn) checkSocialAccess();
      ownedPodNames = new Map(); ownedPodNamesLease = null;
      retireReportScreen(); retireConversation(); stopInviteScanner();
      if (!restored) authEpoch++;
      if (!restored) hostViewerLink = null;
      observation = null; contextAttempt = null; context = null; clearTimeout(retrySetup);
      adapter.onCompetitionContext?.(null);
      if (viewer) { if (latestSnapshot) void syncSetup(true).catch(() => {}); return; }
      const acceptingInvite = content.querySelector('#hubJoinForm button[type=submit]')?.disabled;
      if (restored && currentInvite && dialog.open && !acceptingInvite) {
        const invite = currentInvite, enteredName = content.querySelector('#hubJoinForm [name=displayName]')?.value || '';
        void run(() => invitePreview(invite, enteredName));
      } else if (!restored && signedIn && afterSignIn) { const resume = afterSignIn; afterSignIn = null; void run(resume); }
      else if (!restored && dialog.open) void run(() => home('pod'));
      if (latestSnapshot) void syncSetup(true).catch(() => {});
    },
  };
}
