import { createDeckReviewReceipts } from './deck-review-receipts.mjs?v=1';
import { playstyleLabels, disruptionLevels, disruptionLimits, playModeLabels, playerSkillLabels } from './nearby-matching.mjs?v=7';
import { mountDeckSelection } from './deck-selection.mjs?v=16';
import { mountDeckMatch } from './deck-match.mjs?v=15';
import { compareDecks, rankDeckPairs, nearbyPairPriority, similarExperience } from './deck-fit.mjs?v=12';
import { appendNearbyPreferences } from './nearby-preferences.mjs?v=2';
import { mountNearbyPublication } from './nearby-publication-view.mjs?v=21';
import { nearbyFixtureAreas, findPlayingAreas, playingAreasWithinMiles, appendAreaCredit } from './nearby-areas.mjs?v=3';
let sequence = 0;
const blockCopy = 'Stop direct contact and hide each other in discovery. You will no longer see each other’s posts, replies or plans in shared Pods. Mentions and replies between you won’t send new alerts.';
const browseStep = 12, maxBrowseResults = 50;
const statuses = { pending: 'Awaiting a response', accepted: 'Accepted', declined: 'Declined — discussion closed', unavailable: 'Request unavailable' };
const normalized = value => value.normalize('NFC').trim().replace(/\s+/gu, ' ');

// Numbers refer only to this visible set. Do not expose positions in a
// larger published roster when someone has narrowed it for the evening.
function pairingLabels(names) {
  const keys = names.map(name => normalized(name ?? '').toLowerCase());
  const counts = new Map();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return names.map((name, i) => counts.get(keys[i]) > 1 ? (i + 1) + '. ' + name : name);
}

// Hand a live library check to the listing editor without keeping the
// browse screen or its private cards in the retirement callback.
function libraryWatch() {
  const controller = new AbortController();
  let notify;
  return {
    signal: controller.signal,
    listen(callback) { notify = callback; },
    retire() { if (!controller.signal.aborted) notify?.(); },
    abort() { notify = undefined; controller.abort(); },
  };
}

export function mountNearbyView({ root, handle, areaFavorites, openSocial, onMessage, openAvailability, loadMatchingDecks, createPlanReader, mountSeatView, mountPlayerReport, probePlayerReport, mountPodReport, probePodReport,
  isForeground = () => true, onBack, onUnavailable, createId = () => crypto.randomUUID() }) {
  const doc = root.ownerDocument, win = doc.defaultView;
  const panel = doc.createElement('section'); panel.className = 'nearby-view'; root.append(panel);
  let closed = false, busy = false, uncertain = null, screen, visit = 0, areaId, preferences, kind = 'player', profile, compose, selectedCard, requestEnabled = false;
  // The server omits a retired or absent window. Only an explicit mismatch
  // rules out this cached listing. Clearing the status cannot refresh it.
  let mismatchedRevision = null;
  function observeWindow(schedule) {
    if (schedule?.listingMismatch || schedule?.deckWindow && schedule.deckWindow.publicationRevision !== profile.revision) {
      mismatchedRevision = profile.revision;
    }
  }
  let readEpoch = 0, memberships, pageCursor, listScroll = 0, allowClose = false, release = () => {}, publication, childView;
  let areas = nearbyFixtureAreas, fictional = true, podFollows = false;
  let filtersExpanded = false, browseLimit = browseStep;
  const reportProbes = new Set(), reportEnabled = new Set();
  const passed = new Set();
  const playerFilters = { level: '', playMode: '' };
  const deckRules = { range: 'close', early: 'warn', combos: 'allow', disruption: {} };
  const replyDrafts = new Map();
  const node = (tag, value, className) => { const el = doc.createElement(tag); if (value !== undefined) el.textContent = value; if (className) el.className = className; return el; };
  const button = (label, action, className) => { const el = node('button', label, className); el.type = 'button'; el.addEventListener('click', action); return el; };
  const current = view => !closed && handle.isCurrent() && isForeground() && (!view || screen === view);
  const nav = node('nav', undefined, 'nearby-tabs'); nav.setAttribute('aria-label', 'Nearby views');
  nav.hidden = true;
  const players = button('Players', () => chooseKind('player'));
  const pods = button('Pods', () => { if (current() && !pods.hidden) chooseKind('pod'); });
  pods.hidden = true;
  const requests = button('Requests', () => { if (current() && requestEnabled && !locked() && mayLeaveEditor()) void showRequests(); }); requests.hidden = true;
  const listing = button('My public listing', () => { if (!locked() && mayLeaveEditor()) showPublication(); });
  nav.append(players, pods, requests, listing);
  const status = node('p', '', 'nearby-status'); status.setAttribute('role', 'status');
  const retry = button('Retry same request', () => void run(uncertain, true)); retry.hidden = true;
  const discard = button('Discard draft and close', () => { allowClose = true; onBack?.(); }); discard.hidden = true;
  const content = node('div', undefined, 'nearby-content'); panel.append(nav, status, retry, discard, content);
  const hasComposeDraft = () => !!(compose?.text || compose?.privateLabel || compose?.representationLabel || compose?.plan);
  const dirty = () => hasComposeDraft() || [...replyDrafts.values()].some(Boolean) || publication?.isDirty();
  const mayLeaveEditor = () => !publication || publication.canClose();
  function chooseKind(type) {
    if (locked() || !mayLeaveEditor()) return;
    if (kind !== type) browseLimit = browseStep;
    kind = type;
    void showList();
  }
  function lostAccess(error) {
    if (closed || !isForeground() || !['NEARBY_AUTH', 'NEARBY_STALE'].includes(error?.code)) return false;
    close(); onUnavailable?.(error.code);
    return true;
  }
  function locked() {
    if (childView || screen?.availability?.canClose() === false) return true;
    if (busy || uncertain) { status.textContent = busy ? 'Finishing this request…' : 'Retry the same request before leaving this step.'; if (uncertain) retry.focus(); return true; }
    return false;
  }
  function controls() {
    for (const el of panel.querySelectorAll('button,input,textarea,select')) {
      if (screen?.scheduleRoot?.contains(el)) continue;
      if (el === retry) { el.disabled = busy; continue; }
      if (el === discard) continue;
      if (el.tagName === 'BUTTON') el.disabled = busy || !!uncertain && !el.dataset.reducing
        || !!screen?.replyNeedsRefresh && el === screen.replySubmit;
      else if (el.tagName === 'SELECT' || el.type === 'checkbox') el.disabled = busy || !!uncertain;
      else el.readOnly = busy || !!uncertain;
    }
  }
  function draw(title, previous, focus = true) {
    publication?.close(); publication = null;
    release(); release = () => {}; screen = { visit: ++visit, previous }; readEpoch++;
    content.replaceChildren(); const heading = node('h3', title); heading.tabIndex = -1; content.append(heading);
    if (!uncertain) { status.textContent = ''; retry.hidden = true; } discard.hidden = true;
    players.setAttribute('aria-pressed', String(title === 'Players nearby')); pods.setAttribute('aria-pressed', String(title === 'Pods nearby'));
    requests.setAttribute('aria-pressed', String(title === 'Requests'));
    if (focus && !doc.hidden) heading.focus({ preventScroll: true });
    return screen;
  }
  async function run(job, retrying = false) {
    if (!job || !current() || busy || uncertain && !retrying && !job.reducing) return;
    const view = screen, replyAction = retrying ? retry : view?.replySubmit;
    const replyActionHadFocus = replyAction && doc.activeElement === replyAction;
    busy = true; controls(); status.textContent = retrying ? 'Checking the same request…' : 'Checking…';
    let focusRefresh = false;
    try {
      const data = await (retrying ? handle.retry() : job.send());
      if (!current(view)) return;
      uncertain = null; retry.hidden = true; busy = false; status.textContent = ''; controls(); job.done(data);
    } catch (error) {
      if (!current() || ['NEARBY_AUTH', 'NEARBY_STALE'].includes(error?.code)) { close(); onUnavailable?.(error?.code); return; }
      if (!current(view)) return;
      if (error?.code === 'NEARBY_UNKNOWN') { uncertain = job; retry.hidden = false; }
      else if (error?.code === 'NEARBY_REPLY_CONFLICT') {
        uncertain = null; view.replyNeedsRefresh = true;
        focusRefresh = replyActionHadFocus && (doc.activeElement === replyAction || doc.activeElement === doc.body);
        retry.hidden = true;
      }
      status.textContent = error?.message || 'Nearby is unavailable. Try again.';
    } finally {
      busy = false;
      if (current()) {
        controls();
        if (focusRefresh && screen === view && !doc.hidden) view.refreshRequest?.focus({ preventScroll: true });
      }
    }
  }
  function field(form, label, value = '', multiline = false, maxLength) {
    const group = node('label', label, 'select-field'), input = node(multiline ? 'textarea' : 'input');
    input.id = 'nearby-field-' + ++sequence; group.htmlFor = input.id; input.value = value; input.required = true;
    if (maxLength) input.maxLength = maxLength; if (multiline) input.rows = 4;
    group.append(input); form.append(group); return input;
  }
  function form(title, submitLabel, action) {
    const el = node('form'); el.setAttribute('aria-label', title); let composing = false;
    el.addEventListener('compositionstart', () => { composing = true; }); el.addEventListener('compositionend', () => { composing = false; });
    el.addEventListener('submit', event => { event.preventDefault(); if (!composing && current() && !locked()) action(); });
    const submit = node('button', submitLabel, 'primary-action'); submit.type = 'submit'; content.append(el); return { el, submit };
  }
  function showTime(parent, plan) {
    parent.append(node('strong', plan.title), node('p', new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: plan.timeZone }).format(plan.startsAt) + ' · ' + plan.timeZone));
  }
  function focusButton(label) { if (!doc.hidden) [...content.querySelectorAll('button')].find(el => el.textContent === label)?.focus({ preventScroll: true }); }
  function savedAreas(picker, view, browse) {
    const section = node('div'), notice = node('p', '', 'nearby-help');
    notice.setAttribute('role', 'status');
    picker.append(section, notice);
    function active(control) {
      if (!current(view)) {
        section.replaceChildren();
        notice.textContent = '';
        return false;
      }
      return !doc.hidden && section.contains(control) && !locked();
    }
    function render() {
      section.replaceChildren();
      const selected = areas.find(area => area.id === areaId);
      const saved = areas.filter(area => areaFavorites.has(area.id));
      if (!selected && !saved.length) return;
      section.append(node('h4', 'Saved areas on this device'));
      let toggle;
      if (selected) {
        const enabled = saved.includes(selected);
        toggle = button(enabled ? 'Remove saved area' : 'Save this area', () => {
          if (!active(toggle)) return;
          let success = false;
          try { success = areaFavorites.set(selected.id, !enabled) === true; }
          catch { /* This device may not allow local storage. */ }
          if (!current(view)) return;
          if (!success) {
            notice.textContent = 'Could not update saved areas on this device. Try again.';
            return;
          }
          notice.textContent = enabled ? 'Area removed from this device.' : 'Area saved on this device.';
          render()?.focus({ preventScroll: true });
        }, 'text-action');
        section.append(node('p', 'Browsing · ' + selected.label, 'nearby-help'), toggle);
      }
      const shortcuts = node('div', undefined, 'nearby-actions');
      for (const area of saved) {
        if (area === selected) continue;
        const shortcut = button('Browse ' + area.label, () => {
          if (!active(shortcut)) return;
          if (!areaFavorites.has(area.id)) { render(); return; }
          browse(area);
        }, 'secondary-action');
        shortcuts.append(shortcut);
      }
      section.append(shortcuts);
      return toggle;
    }
    render();
  }
  async function showList(restore = false, restoreBlock) {
    const view = draw(kind === 'pod' ? 'Pods nearby' : 'Players nearby', onBack);
    const picker = node('details'), summary = node('summary', 'Choose a browsing area'); picker.append(summary);
    const inputLabel = node('label', 'City or ZIP', 'select-field'), areaInput = node('input'); areaInput.setAttribute('aria-label', 'City or ZIP'); inputLabel.append(areaInput);
    function browse(area) {
      if (!current(view) || doc.hidden || locked()) return;
      if (areaId !== area.id) browseLimit = browseStep;
      areaId = area.id; void showList();
    }
    picker.append(node('p', (fictional ? 'Fictional areas only. ' : '') + 'Browsing privately does not publish a listing.'));
    if (areaFavorites) savedAreas(picker, view, browse);
    const choices = node('div');
    choices.setAttribute('aria-live', 'polite');
    areaInput.setAttribute('autocomplete', 'off');
    areaInput.addEventListener('input', () => choices.replaceChildren());
    picker.append(inputLabel);
    let radius;
    if (!fictional) {
      radius = node('select');
      const label = node('label', 'Travel radius', 'select-field');
      for (const miles of [0, 10, 25, 50]) {
        const option = node('option', miles ? 'Within ' + miles + ' miles of ZIP' : 'Exact city or ZIP');
        option.value = String(miles);
        radius.append(option);
      }
      const hint = node('p', 'Approximate straight-line distance between ZIP centers, not driving distance or a player’s location. Your search ZIP stays on this device.', 'nearby-help');
      hint.hidden = true;
      radius.addEventListener('change', () => {
        choices.replaceChildren();
        hint.hidden = !Number(radius.value);
      });
      label.append(radius);
      picker.append(label, hint);
    }
    picker.append(button('Find area', () => {
      if (!current(view) || doc.hidden || locked()) return;
      choices.replaceChildren();
      const limit = Number(radius?.value);
      const found = limit ? playingAreasWithinMiles(areas, areaInput.value.trim(), limit)
        : findPlayingAreas(areas, areaInput.value).map(area => ({ area }));
      if (!found.length) choices.append(node('p', limit ? 'Enter a supported five-digit ZIP or try an exact city search.'
        : fictional ? 'No fictional area found. Try Salem, 00001 or 00002.' : 'That town is outside the available playing areas.'));
      for (const { area, miles } of found) {
        const distance = limit ? ' · ' + (miles < 1 ? 'Under 1 mi' : 'About ' + Math.round(miles) + ' mi') : '';
        const choose = button(area.label + distance, () => { if (choices.contains(choose)) browse(area); });
        choices.append(choose);
      }
    }), choices);
    content.append(picker);
    if (!fictional) appendAreaCredit(picker);
    let scheduleTimer;
    if (openAvailability && kind === 'player') {
      const scheduleRoot = view.scheduleRoot = node('div');
      const schedule = node('details'), title = node('summary', 'Availability');
      schedule.append(title, scheduleRoot);
      content.append(schedule);
      const describe = mode => {
        const label = { ready: 'Ready now', planning: 'Planning', connections: 'Open to connections', unavailable: 'Unavailable' }[mode];
        title.textContent = label ? 'Availability · ' + label : 'Availability';
      };
      view.availability = openAvailability({ root: scheduleRoot, listingAvailability: [...profile.availability],
        publicRoster: profile.discoverable ? profile.matching?.roster : undefined, publicationRevision: profile.revision,
        isCurrent: () => current(view), onChange(schedule) {
          if (!current(view)) return;
          observeWindow(schedule);
          describe(schedule.mode);
          if (doc.hidden || !areaId || childView) return;
          clearTimeout(scheduleTimer);
          readEpoch++;
          list.replaceChildren();
          more.hidden = true;
          scheduleTimer = setTimeout(() => { if (current(view) && !doc.hidden) void load(browseStep); }, 350);
        } });
      void view.availability.ready.then(() => {
        if (!current(view)) return;
        const schedule = view.availability.current();
        observeWindow(schedule);
        describe(schedule.mode);
      });
      release = () => view.availability.close();
    }
    if (!areaId) { picker.open = true; content.append(node('p', 'Choose a playing area to browse privately.')); return; }
    content.append(node('p', 'Playing area: ' + (areas.find(row => row.id === areaId)?.label ?? areaId) + (fictional ? ' · Fictional Nearby playtest' : ''), 'nearby-help'));
    const filters = node('div', undefined, 'nearby-filters');
    appendNearbyPreferences(filters, preferences, key => {
      clearTimeout(scheduleTimer);
      browseLimit = browseStep; more.hidden = true;
      if (key !== 'availability') { void load(); return; }
      // Collapse consecutive grid taps into one ranking read. Retire the old
      // cards immediately so neither a stale result nor a stale action wins.
      readEpoch++; list.replaceChildren(); list.setAttribute('aria-busy', 'true');
      scheduleTimer = setTimeout(() => { if (current(view) && !doc.hidden) void load(); }, 350);
    }, view.availability ? ['deckExpectations'] : undefined);
    const disclosure = node('details');
    disclosure.open = filtersExpanded;
    disclosure.append(node('summary', 'Match preferences'), filters);
    disclosure.addEventListener('toggle', () => { if (current(view)) filtersExpanded = disclosure.open; });
    const list = node('div', undefined, 'nearby-cards');
    const more = button('Show more', () => {
      if (current(view) && !locked()) void load(Math.min(browseLimit + browseStep, maxBrowseResults), { expanding: true });
    }, 'secondary-action');
    more.hidden = true;
    let deck, selection, review, selectionWatch, selectionTimer, keepSelectionOpen = false, lastReload = 0, selectionEpoch = 0, minimum = 0;
    const deckPanel = node('div'), separateCheck = node('p', '', 'nearby-help');
    separateCheck.hidden = true;
    const reminder = node('p', '', 'nearby-help');
    reminder.setAttribute('role', 'status');
    reminder.hidden = true;
    function refreshReminder() {
      reminder.hidden = true;
      reminder.textContent = '';
      if (!review || !profile.discoverable || !profile.matching?.roster?.length) return;
      const markers = review.read(profile.revision, profile.matching.roster.length);
      if (!markers.some(marker => marker && review.status(marker) !== 'current')) return;
      reminder.textContent = 'A saved deck changed or is unavailable. Review the copied summary in My public listing. Your listing has not been updated automatically.';
      reminder.hidden = false;
    }
    let selectedDecks = loadMatchingDecks && handle.interest ? [] : null;
    const staleFallback = () => selectedDecks === null && mismatchedRevision !== null && mismatchedRevision === profile.revision;
    view.takeDeckChoices = () => {
      if (!openSocial || !fictional || !selectionWatch || selectionWatch.signal.aborted) return;
      if (!selection || !review) return;
      const { deckChoices, sources } = selection.publicationChoices();
      const watch = selectionWatch;
      selectionWatch = undefined;
      return { deckChoices, watch, reviewReceipts: { ...review,
        source: choice => watch.signal.aborted ? null : sources.get(choice) ?? null } };
    };
    async function loadSelection() {
      if (!loadMatchingDecks || kind !== 'player' || !handle.interest) return;
      const epoch = ++selectionEpoch;
      review = undefined;
      refreshReminder();
      clearTimeout(selectionTimer);
      selectionWatch?.abort();
      const controller = selectionWatch = libraryWatch();
      if (selection) keepSelectionOpen = deckPanel.querySelector('details')?.open === true;
      selection?.close();
      selection = undefined;
      selectedDecks = [];
      deckPanel.replaceChildren(node('p', 'Checking My Decks…'));
      try {
        controller.listen(() => {
          if (controller.signal.aborted || epoch !== selectionEpoch || !current(view)) return;
          controller.abort();
          selectionEpoch++;
          review = undefined;
          refreshReminder();
          keepSelectionOpen = deckPanel.querySelector('details')?.open === true;
          selection?.close();
          selection = undefined;
          selectedDecks = [];
          rankCards();
          deckPanel.replaceChildren(node('p', 'My Decks changed or disconnected. Suggestions are paused.'),
            button('Retry My Decks', loadSelection));
          if (doc.hidden || Date.now() - lastReload < 2000) return;
          lastReload = Date.now();
          selectionTimer = setTimeout(() => { if (current(view) && !doc.hidden) void loadSelection(); }, 150);
        });
        const snapshot = await loadMatchingDecks({ signal: controller.signal, retire: controller.retire });
        if (epoch !== selectionEpoch || !current(view) || !snapshot.isCurrent()) return;
        deckPanel.replaceChildren();
        review = createDeckReviewReceipts({ accountId: snapshot.accountId, decks: snapshot.decks,
          isCurrent: () => current() }, win);
        selection = mountDeckSelection({ ...snapshot, root: deckPanel, watch: controller,
          isCurrent: () => current(view) && snapshot.isCurrent(), onChange: rankCards });
        refreshReminder();
        if (keepSelectionOpen) deckPanel.querySelector('details').open = true;
        // A preference change may have completed a browse during the deck read.
        if (fitViews.length) rankCards();
      } catch {
        if (epoch !== selectionEpoch || !current(view)) return;
        controller.abort();
        rankCards();
        deckPanel.replaceChildren(node('p', 'Could not check your deck choices. Suggestions are paused.'),
          button('Retry My Decks', loadSelection));
      }
    }
    const fitViews = [];
    const excluded = node('p', '', 'nearby-help');
    const refreshListing = button('Refresh Nearby', () => {
      if (!current(view) || doc.hidden || locked() || !staleFallback()) return;
      void run({ send: () => handle.profile(), done: data => {
        if (!current(view) || doc.hidden || childView || view.availability?.canClose() === false || !staleFallback()) return;
        // Preserve the browsing area and search filters for this visit.
        profile = data.profile;
        void showList();
      } });
    }, 'secondary-action');
    refreshListing.hidden = true;

    excluded.setAttribute('aria-live', 'polite');
    function preference(label, target, key, choices, initial = choices[0][0]) {
      const field = node('label', label, 'select-field'), select = node('select');
      select.setAttribute('aria-label', label);
      for (const [value, text] of choices) {
        const option = node('option', text);
        option.value = value;
        select.append(option);
      }
      select.value = target[key] ?? initial;
      select.addEventListener('change', () => {
        if (!current(view) || locked()) return;
        if (key === 'earliest') {
          const turn = Number(select.value);
          if (!Number.isInteger(turn) || turn < 1 || turn > 20) return;
          if (turn === 4) delete target.earliest;
          else target.earliest = turn;
        } else target[key] = select.value;
        rankCards();
      });
      field.append(select);
      disclosure.append(field);
    }
    // Preserve Nearby's time and deck preference order for equally close fits.
    // Reorder loaded cards locally so a private list never becomes a search query.
    function rankCards() {
      if (selection) selectedDecks = selection.selected();
      separateCheck.hidden = !minimum || !(selectedDecks || profile.matching?.roster);
      separateCheck.textContent = separateCheck.hidden ? ''
        : 'This pasted list is separate from the decks you selected. Each saved deck uses only its own list warning.';
      const visible = fitViews.filter(item => item.card.parentNode === list);
      refreshListing.hidden = !staleFallback() || !handle.profile;
      excluded.textContent = !staleFallback() ? '' : 'Your listing changed or no longer matches your temporary deck selection. '
        + (handle.profile ? 'Refresh Nearby' : 'Reopen Nearby') + ' or choose private decks to resume suggestions.';
      if (!visible.length) return;
      const ranks = {};
      for (const item of visible) item.rank = item.update(ranks);
      const hidden = visible.filter(item => item.card.hidden).length;
      if (hidden && !staleFallback()) excluded.textContent = selectedDecks?.length === 0
        ? 'Choose an available deck in Match preferences to see suggestions.'
        : hidden + ' outside your match preferences. Adjust Match preferences to include more players.';
      if (playerFilters.playMode) {
        excluded.textContent += (excluded.textContent ? ' ' : '') + 'Play mode · ' + playModeLabels[playerFilters.playMode]
          + '. New suggestions exclude players who haven’t shared a play mode.';
      }
      visible.sort((a, b) => {
        for (let i = 0; i < a.rank.length; i++) {
          const delta = a.rank[i] - b.rank[i];
          if (delta) return delta;
        }
        return 0;
      });
      list.replaceChildren(...visible.map(item => item.card));
    }
    if (kind === 'player' && handle.interest) {
      disclosure.append(deckPanel, node('p', 'Private for this visit. Existing matches and pending interests stay accessible.', 'nearby-help'));
      preference('Deck range', deckRules, 'range', [['close', 'Close fits first'], ['wide', 'Include likely power gaps']]);
      if (openSocial) {
        if (fictional) {
          preference('Maximum disruption', deckRules, 'maxDisruption', disruptionLimits);
          disclosure.append(node('p', 'Frequency and type are separate. Unrated decks stay visible for discussion.', 'nearby-help'));
          preference('Play mode', playerFilters, 'playMode', [
            ['', 'Any'], ['in-person', playModeLabels['in-person']], ['remote', playModeLabels.remote],
          ]);
          disclosure.append(node('p', 'Filters this playing area only. Choosing a mode includes players open to both and hides new suggestions without a stated mode.', 'nearby-help'));
        }
        preference('Player experience', playerFilters, 'level', [
          ['', 'Any experience'], ...playerSkillLabels.map((label, index) => [String(index + 1), 'Similar to me · ' + label]),
        ]);
        disclosure.append(node('p', 'Choose your own level to include players within one level. Players who haven’t shared a level stay visible. This choice stays private.', 'nearby-help'));
      }
      preference('Earliest acceptable threat', deckRules, 'earliest',
        Array.from({ length: 20 }, (_, i) => [String(i + 1), 'Turn ' + (i + 1)]), '4');
      preference('Earlier threats', deckRules, 'early', [['warn', 'Warn me'], ['avoid', 'Avoid']]);
      disclosure.append(node('p', 'This includes rare early wins. Unknown timing stays visible for discussion.', 'nearby-help'));
      preference('Infinite combos', deckRules, 'combos', [['allow', 'Allow'], ['avoid-easy', 'Avoid combo-focused decks'], ['avoid-all', 'Avoid all infinites']]);
      for (const [key, label] of [['chaos', 'Chaos'], ['control', 'Control'], ['stax', 'Stax'], ['resource-denial', 'Resource denial']]) {
        preference(label, deckRules.disruption, key, [['tolerate', 'Tolerate'], ['enjoy', 'Enjoy'], ['avoid', 'Avoid']]);
      }
      const local = node('div'); disclosure.append(local, separateCheck);
      deck = mountDeckMatch({ doc, root: local, onMinimum(value) {
        minimum = value;
        rankCards();
      } });
      content.append(node('p', profile.matching && profile.discoverable && profile.areaId === areaId
        ? 'Only mutual interest is shared. Pass hides a card for this visit.'
        : 'To match, enable mutual matching in My public listing for this area.', 'nearby-help'));
    }
    const undo = button('Show passed players', () => {
      if (locked() || !current(view)) return;
      passed.clear(); undo.hidden = true; void load();
    });
    undo.hidden = kind !== 'player' || !passed.size;
    content.append(reminder, disclosure, undo, excluded, refreshListing, list, more);
    let refreshOnReturn = !!doc.hidden;
    view.resumeBrowse = async () => {
      if (!refreshOnReturn || !current(view) || doc.hidden || childView) return;
      refreshOnReturn = false;
      const restoreScroll = (root.closest('.competition-content') ?? root).scrollTop;
      if (list.contains(doc.activeElement) || doc.activeElement === more) content.querySelector('h3')?.focus({ preventScroll: true });
      list.replaceChildren();
      more.hidden = true;
      const before = readEpoch;
      if (loadMatchingDecks && kind === 'player' && handle.interest) await loadSelection();
      if (before === readEpoch && current(view) && !doc.hidden) void load(browseLimit, { restoreScroll });
    };
    function onVisibility() {
      if (!current(view)) return;
      if (doc.hidden) {
        clearTimeout(scheduleTimer);
        refreshOnReturn = true;
        selectionEpoch++;
        readEpoch++;
      } else view.resumeBrowse();
    }
    doc.addEventListener('visibilitychange', onVisibility);
    release = () => { clearTimeout(selectionTimer); selectionWatch?.abort(); view.availability?.close(); selection?.close(); deck?.close(); clearTimeout(scheduleTimer); doc.removeEventListener('visibilitychange', onVisibility); };
    async function load(limit = browseLimit, { expanding = false, returning = false, restoreScroll } = {}) {
      const epoch = ++readEpoch, type = kind, area = areaId;
      const visibleIds = expanding ? new Set([...list.querySelectorAll('article')].map(card => card.dataset.listingId)) : null;
      list.setAttribute('aria-busy', 'true'); more.disabled = true;
      status.textContent = restoreScroll === undefined ? '' : 'Checking Nearby…';
      const currentRead = () => current(view) && epoch === readEpoch && !doc.hidden && !childView;
      try {
        if (view.availability) await view.availability.ready;
        if (!currentRead()) return;
        const schedule = view.availability?.current();
        observeWindow(schedule);
        if (schedule?.scheduleUnavailable) {
          list.replaceChildren();
          fitViews.length = 0;
          more.hidden = true;
          status.textContent = 'Search paused. Open Availability to retry your private week or choose times for this device.';
          return;
        }
        const query = structuredClone(preferences);
        if (schedule?.availability) query.availability = [...schedule.availability];
        const data = await handle.browse(type, area, query, limit, Boolean(openSocial), Boolean(view.availability));
        if (!currentRead()) return;
        // An expired or cleared status carries no roster version. A fresh
        // owner revision also detects changes made without a temporary status.
        if (type === 'player' && data.ownRevision !== undefined && data.ownRevision !== profile.revision) {
          mismatchedRevision = profile.revision;
        }
        status.textContent = '';
        browseLimit = typeof data.hasMore === 'boolean' ? limit : browseStep;
        more.hidden = data.hasMore !== true;
        const rows = data[type === 'pod' ? 'pods' : 'players']; list.replaceChildren();
        function myDecks() {
          // An empty active selection never falls back to the public listing.
          if (selectedDecks) return selectedDecks;
          const activeWindow = schedule?.deckWindow;
          const published = profile.matching?.roster;
          const available = published && activeWindow && activeWindow.publicationRevision === profile.revision
            ? activeWindow.positions.map(i => published[i]) : published;
          return available?.map(matching => ({ label: matching.commander, matching }));
        }
        function rankWithoutSummary() {
          // Missing and explicitly unknown summaries carry the same evidence.
          const mine = myDecks()?.map(item => item.matching) ?? [profile.matching];
          const best = rankDeckPairs(mine, [{}], deckRules)[0];
          return best ? nearbyPairPriority(mine[best.mine], {}, deckRules) : [1, 1];
        }
        fitViews.length = 0;
        for (const row of rows) {
          if (type === 'player' && passed.has(row.listingId) && !['matched', 'interested'].includes(row.choice?.state)) continue;
          const card = node('article', undefined, 'nearby-card'); card.dataset.listingId = row.listingId;
          card.append(node('h4', row.displayName), node('p', row.introduction));
          const reasons = node('ul', undefined, 'nearby-reasons'); for (const reason of row.reasons) reasons.append(node('li', reason));
          if (!row.reasons.length && !row.matching) reasons.append(node('li', 'No shared preferences.'));
          card.append(reasons);
          const matched = row.choice?.state === 'matched';
          const existing = matched || row.choice?.state === 'interested';
          const mode = row.matching?.playMode;
          const modeNotice = node('p', '', 'nearby-help');
          if (type === 'player' && openSocial && fictional) {
            if (mode) card.append(node('p', 'Play mode · ' + playModeLabels[mode], 'nearby-help'));
            if (existing) card.append(modeNotice);
          }
          function outsideMode() {
            const mismatch = !!playerFilters.playMode && mode !== 'both' && mode !== playerFilters.playMode;
            modeNotice.textContent = !mismatch ? '' : mode ? 'Outside your selected play mode.' : 'Play mode not shared.';
            modeNotice.hidden = !mismatch;
            return mismatch;
          }
          const paused = schedule?.mode === 'unavailable' || row.availabilityMode === 'unavailable';
          if (row.availabilityMode) {
            const labels = { ready: 'Ready now', planning: 'Planning a game', connections: 'Open to connections', unavailable: 'Unavailable' };
            card.append(node('p', labels[row.availabilityMode], 'nearby-help'));
          }
          if (type === 'player' && !row.matching && (profile.matching || handle.interest)) fitViews.push({ card, update(ranks) {
            card.hidden = (outsideMode() || staleFallback() || selectedDecks?.length === 0) && !existing;
            return matched ? [0] : (ranks.missing ??= rankWithoutSummary());
          } });
          if (row.matching) {
            const summary = node('strong'), warning = node('p', '', 'nearby-help');
            const details = node('div');
            const theirs = row.matching.roster ?? [row.matching];
            const theirLabels = pairingLabels(theirs.map(deck => deck.commander));
            function updateFit() {
              if (staleFallback()) {
                outsideMode();
                card.hidden = !existing;
                summary.textContent = (matched ? 'Mutual match · ' : '') + 'Deck comparison paused';
                warning.hidden = true;
                warning.textContent = '';
                details.replaceChildren();
                return matched ? [0] : [1, 1];
              }
              const mine = myDecks();
              const myLabels = mine && pairingLabels(mine.map(deck => deck.label));
              const pairs = mine || row.matching.roster
                ? rankDeckPairs(mine ? mine.map(item => item.matching) : [profile.matching], theirs, deckRules) : null;
              const best = pairs?.[0];
              const fit = !pairs ? compareDecks(profile.matching, row.matching, deckRules)
                : best ? { ...best, eligible: true } : { eligible: false, label: 'Talk first', reasons: ['No selected deck fits this listing.'] };
              // Apply the player's private choice once, after ranking decks.
              const skill = row.matching.skill;
              const outside = !similarExperience(Number(playerFilters.level), skill);
              const modeExcluded = outsideMode();
              card.hidden = Boolean(handle.interest && !existing && (!fit.eligible || outside || modeExcluded));
              details.replaceChildren(...fit.reasons.map(reason => node('p', reason, 'nearby-help')));
              if (skill) details.append(node('p', 'Self-rated experience · ' + playerSkillLabels[skill - 1], 'nearby-help'));
              else if (playerFilters.level) details.append(node('p', 'Player experience not shared.', 'nearby-help'));
              if (outside && existing) details.append(node('p', 'Outside your selected experience range.', 'nearby-help'));
              const opponent = best ? theirs[best.theirs] : row.matching;
              if (opponent.playstyle) details.append(node('p', 'Playstyle · ' + playstyleLabels[opponent.playstyle], 'nearby-help'));
              const pairing = pair => [myLabels?.[pair.mine], theirLabels[pair.theirs]].filter(Boolean).join(' vs ');
              if (best) {
                let title = mine ? 'Your best fit' : 'Their best fit';
                if (best.label === 'Unrated') {
                  title = mine ? 'Your deck' : 'Their deck';
                  if (mine && row.matching.roster) title = 'Available pairing';
                }
                details.append(node('p', title + ' · ' + pairing(best), 'nearby-help'));
              }
              if (pairs?.length > 1) {
                const alternatives = pairs.slice(1);
                const moreFits = node('details');
                moreFits.append(node('summary', 'Other eligible pairings (' + alternatives.length + ')'));
                const explanation = node('div');
                const explain = pair => {
                  explanation.replaceChildren(node('p', pairing(pair) + ' · ' + pair.label),
                    ...pair.reasons.map(reason => node('p', reason, 'nearby-help')));
                };
                if (alternatives.length > 1) {
                  const field = node('label', 'Compare another pairing', 'select-field');
                  const picker = node('select');
                  picker.autocomplete = 'off';
                  alternatives.forEach((pair, index) => {
                    const option = node('option', pairing(pair));
                    option.value = String(index);
                    picker.append(option);
                  });
                  picker.value = '0';
                  picker.addEventListener('change', () => {
                    if (!current(view) || !list.contains(picker) || !alternatives[picker.value]) return;
                    explain(alternatives[picker.value]);
                  });
                  field.append(picker);
                  moreFits.append(field);
                }
                explain(alternatives[0]);
                moreFits.append(explanation);
                details.append(moreFits);
              }
              if (!fit.eligible && existing) details.append(node('p', 'Outside your current deck preferences.', 'nearby-help'));
              // A transient paste has no binding to a specific public or
              // saved roster entry. Those choices use their own list hints.
              const lower = !mine && opponent.bracket && opponent.bracket < minimum;
              const bracket = best && mine ? mine[best.mine].matching.bracket : profile.matching?.bracket;
              const conflict = !mine && bracket && bracket < minimum;
              const caution = lower || conflict;
              const label = caution && fit.label === 'Good fit' ? 'Talk first' : fit.label;
              summary.textContent = (matched ? 'Mutual match · ' : '') + label;
              warning.hidden = !caution;
              warning.textContent = caution ? 'Your private list suggests bracket ' + minimum + ' or higher. Check ' +
                (conflict ? 'your own estimate' : 'their preferred bracket') + ' before arranging a game.' : '';
              if (matched) return [0];
              if (!fit.eligible) return [1, 1];
              return nearbyPairPriority(best && mine ? mine[best.mine].matching : profile.matching, opponent, deckRules, caution);
            }
            fitViews.push({ card, update: updateFit });
            card.append(summary, warning, details);
            if (row.matching.roster) {
              const summaries = node('details');
              summaries.append(node('summary', 'Their available decks (' + row.matching.roster.length + ')'));
              for (const [i, deck] of theirs.entries()) {
                summaries.append(node('strong', theirLabels[i]), node('p', [
                  'Bracket ' + (deck.bracket || 'unknown'), 'Usual threat ' + (deck.pace || 'unknown'),
                  'Earliest ' + (deck.earliest || 'unknown'), 'Consistency ' + deck.consistency,
                  'Infinite combos ' + deck.combo,
                  ...(deck.playstyle ? ['Playstyle ' + playstyleLabels[deck.playstyle]] : []),
                  ...(deck.disruptionLevel ? ['Overall disruption ' + disruptionLevels[deck.disruptionLevel]] : []),
                  'Disruption types ' + (deck.disruption.join(', ') || 'unspecified'),
                ].join(' · '), 'nearby-help'));
              }
              card.append(summaries);
            }
            if (!row.direct && !matched) card.append(node('p', 'Accepts requests from mutual matches only.'));
          }
          const actions = node('div', undefined, 'nearby-actions');
          if (type === 'player' && matched && openSocial) {
            const target = { kind: 'player', areaId: area, listingId: row.listingId, publicationRevision: row.publicationRevision };
            const choice = row.choice;
            if (onMessage) actions.append(button('Message', () => {
              if (currentRead() && !locked()) onMessage({ target, choiceToken: choice.choiceVersion });
            }, 'secondary-action'));
            if (row.friendship) {
              const label = { friends: 'Friends', incoming: 'Friend request received · Open Friends to respond', outgoing: 'Friend request sent' };
              card.append(node('p', label[row.friendship], 'nearby-help'));
            } else {
              const add = button('Send friend request', () => {
                if (!currentRead() || locked()) return;
                const input = { action: 'offer', target, choiceToken: choice.choiceVersion, requestId: createId() };
                void run({ send: async () => {
                  const social = openSocial();
                  try { return await social.change(input); }
                  finally { social.close(); }
                }, done: () => {
                  add.hidden = true;
                  status.textContent = 'Friend request sent. You can cancel it in Friends.';
                } });
              }, 'secondary-action');
              actions.append(add);
            }
          }
          if (requestEnabled) {
            const challenge = button(matched ? 'Arrange a game' : 'Challenge', () => {
              if (locked()) return;
              listScroll = (root.closest('.competition-content') ?? root).scrollTop;
              const next = { ...structuredClone(row), kind: type, areaId: area };
              const sameCard = selectedCard && ['kind', 'areaId', 'listingId', 'publicationRevision'].every(key => selectedCard[key] === next[key]);
              if (sameCard) { showChoices(); return; }
              const changeCard = () => { selectedCard = next; compose = null; showChoices(); };
              if (hasComposeDraft()) confirmDraftSwitch(changeCard); else changeCard();
            }, 'secondary-action');
            if (type === 'player') {
              const target = { kind: 'player', areaId: area, listingId: row.listingId, publicationRevision: row.publicationRevision };
              const block = button('Block player', () => {
                if (current(view) && !locked()) showBlockPlayer(target, row.displayName);
              }, 'secondary-action');
              block.dataset.blockPlayer = 'yes';
              const choice = row.choice;
              if (choice && handle.interest) {
                const interested = choice.state === 'available';
                const interest = button(interested ? 'Interested' : 'Withdraw interest', () => {
                  if (!currentRead() || locked()) return;
                  const change = { target, revision: choice.revision, choiceVersion: choice.choiceVersion, interested };
                  const scroll = (root.closest('.competition-content') ?? root).scrollTop;
                  void run({ reducing: !interested, send: () => handle.interest(change), done: async () => {
                    await load(browseLimit, { restoreScroll: scroll });
                    if (!current(view) || doc.hidden || status.textContent) return;
                    const updated = [...list.querySelectorAll('article')].find(item => item.dataset.listingId === row.listingId);
                    updated?.querySelector('button')?.focus({ preventScroll: true });
                    status.textContent = interested ? 'Interest saved. Only a mutual match is shared.' : 'Interest withdrawn. Existing requests stay separate.';
                  } });
                }, interested ? 'primary-action' : 'secondary-action');
                if (!interested || !paused) actions.append(interest);
              }
              if (!paused && (row.direct !== false || matched)) actions.append(challenge);
              if (handle.interest && (!choice || choice.state === 'available')) {
                const pass = () => {
                  if (!currentRead() || locked()) return;
                  passed.add(row.listingId); card.remove(); undo.hidden = false;
                  status.textContent = 'Passed for this visit.';
                  ([...list.querySelectorAll('article')].find(el => !el.hidden)?.querySelector('button') ?? undo).focus({ preventScroll: true });
                };
                actions.append(button('Pass', pass, 'secondary-action'));
                let start;
                card.addEventListener('touchstart', event => { start = event.touches.length === 1 ? event.touches[0] : null; }, { passive: true });
                card.addEventListener('touchend', event => {
                  const end = event.changedTouches[0];
                  if (start && end && start.clientX - end.clientX > 80 && Math.abs(start.clientY - end.clientY) < 35) pass();
                  start = null;
                });
              }
              actions.append(block);
            } else actions.append(challenge);
          }
          if (type === 'pod' && handle.matchingEnabled === true && typeof handle.publicPodPosts === 'function') {
            actions.append(button('Public posts', () => {
              if (!current(view) || locked()) return;
              const target = { kind: 'pod', areaId: area, listingId: row.listingId, publicationRevision: row.publicationRevision };
              const back = () => void showList(false);
              const page = draw(row.displayName, back), controller = new AbortController();
              release = () => controller.abort();
              const posts = node('section');
              content.append(posts, button('Back to Pods', back, 'secondary-action'));
              const watch = { signal: controller.signal, retire() {
                if (screen !== page || controller.signal.aborted) return;
                controller.abort(); closeChild();
                nav.hidden = content.hidden = false;
                posts.replaceChildren();
                const heading = content.querySelector('h3');
                if (heading) heading.textContent = 'Public posts';
                status.textContent = 'Posts closed. Return to Pods to check again.';
              } };
              const canReport = Boolean(mountPodReport && reportEnabled.has('pod'));
              void run({ send: () => handle.publicPodPosts(target, watch, canReport).catch(error => { controller.abort(); throw error; }), done: data => {
                if (controller.signal.aborted) { status.textContent = 'Posts closed. Return to Pods to check again.'; return; }
                posts.append(node('p', 'Recent public posts'));
                for (const post of data.posts) {
                  const card = node('article', undefined, 'nearby-card nearby-post');
                  const copy = node('p', post.text);
                  copy.style.whiteSpace = 'pre-wrap';
                  const meta = node('div', undefined, 'nearby-post-meta');
                  meta.append(node('small', new Date(post.createdAt).toLocaleDateString()));
                  card.append(copy, meta);
                  if (canReport && post.postRef) {
                    const source = { areaId: area, listingId: row.listingId, publicationRevision: row.publicationRevision, postRef: post.postRef };
                    const report = button('Report', () => {
                      if (!controller.signal.aborted) showChild(page, report, options => mountPodReport({ ...options, source, postText: post.text }));
                    }, 'text-action');
                    report.setAttribute('aria-label', 'Report post');
                    meta.append(report);
                  }
                  posts.append(card);
                }
                if (!data.posts.length) posts.append(node('p', 'No recent public posts.'));
              } });
            }, 'secondary-action'));
          }
          if (type === 'pod' && typeof handle.podFollow === 'function') {
            const follow = button('Follow Pod', () => {
              if (!podFollows || !current(view) || locked()) return;
              const target = { kind: 'pod', areaId: area, listingId: row.listingId, publicationRevision: row.publicationRevision };
              const restore = { listingId: row.listingId, podFollow: true, scrollTop: (root.closest('.competition-content') ?? root).scrollTop };
              void run({ send: () => handle.podFollow(target), done: data => showPodFollow(target, row.displayName, data.state, restore) });
            }, 'secondary-action');
            follow.dataset.podFollow = 'yes'; follow.hidden = !podFollows;
            actions.append(follow);
          }
          const mountReport = type === 'player' ? mountPlayerReport : mountPodReport;
          if (mountReport) {
            const source = { areaId: area, listingId: row.listingId, publicationRevision: row.publicationRevision };
            const report = button('Report', () => showChild(view, report, options => mountReport({ ...options, source })), 'secondary-action');
            report.dataset.nearbyReport = type;
            report.hidden = !reportEnabled.has(type);
            actions.append(report);
          }
          if (actions.children.length) card.append(actions);
          list.append(card);
        }
        if (type === 'player' && (profile.matching || handle.interest)) rankCards();
        else for (const item of fitViews) item.update();
        if (!rows.length) list.append(node('p', 'No eligible ' + (type === 'pod' ? 'Pods' : 'players') + ' in this area window.'));
        const firstNewCard = visibleIds && [...list.querySelectorAll('article')].find(el => !el.hidden && !visibleIds.has(el.dataset.listingId));
        if (returning && restoreBlock) {
          const card = [...list.querySelectorAll('article')].find(el => !el.hidden && el.dataset.listingId === restoreBlock.listingId);
          const trigger = card && [...card.querySelectorAll('button')].find(el => (restoreBlock.podFollow ? el.dataset.podFollow : el.dataset.blockPlayer) === 'yes');
          if (!doc.hidden) trigger?.focus({ preventScroll: true });
          (root.closest('.competition-content') ?? root).scrollTop = trigger ? restoreBlock.scrollTop : 0;
        } else if (expanding && firstNewCard && !doc.hidden) {
          firstNewCard.tabIndex = -1; firstNewCard.focus();
        } else if (expanding && more.hidden && !doc.hidden) {
          content.querySelector('h3')?.focus({ preventScroll: true });
        } else if (returning && restore) {
          const card = [...list.querySelectorAll('article')].find(el => !el.hidden && el.dataset.listingId === selectedCard?.listingId);
          card?.querySelector('button')?.focus({ preventScroll: true }); (root.closest('.competition-content') ?? root).scrollTop = card ? listScroll : 0;
        } else if (restoreScroll !== undefined) {
          (root.closest('.competition-content') ?? root).scrollTop = restoreScroll;
        }
      } catch (error) { if (!lostAccess(error) && currentRead()) status.textContent = error.message; }
      finally { if (current(view) && epoch === readEpoch) { list.removeAttribute('aria-busy'); more.disabled = false; } }
    }
    const initial = readEpoch;
    if (!doc.hidden && loadMatchingDecks && kind === 'player' && handle.interest) await loadSelection();
    if (initial === readEpoch && current(view) && !doc.hidden) await load(browseLimit, { returning: true });
  }
  function showPodFollow(target, name, state, restore) {
    const back = () => void showList(false, restore);
    const view = draw(name, back);
    (root.closest('.competition-content') ?? root).scrollTop = 0;
    const actions = node('div', undefined, 'nearby-actions');
    if (state.following) content.append(node('p', 'Saved privately. Open Public introduction → Following to see this Pod or unfollow it.'));
    else {
      content.append(node('p', 'Save this public Pod in Following? Only you see your list. Following does not join the Pod or turn on alerts.'));
      actions.append(button('Follow', () => {
        if (!current(view) || locked()) return;
        const change = { expectedRevision: state.revision, requestId: createId() };
        void run({ send: () => handle.podFollow(target, change), done: data => {
          if (data.state.following) showPodFollow(target, name, data.state, restore);
          else back();
        } });
      }, 'secondary-action'));
    }
    actions.append(button('Back to Pods', back, 'secondary-action'));
    content.append(actions);
  }
  function showBlockPlayer(target, name) {
    const scroller = root.closest('.competition-content') ?? root;
    const restore = { listingId: target.listingId, scrollTop: scroller.scrollTop };
    const cancel = () => void showList(false, restore);
    const view = draw('Block ' + name + '?', cancel);
    const actions = node('div', undefined, 'nearby-actions');
    actions.append(button('Block', () => {
      if (current(view)) void run({ reducing: true, send: () => handle.blockPlayer(target), done: () => {
        if (selectedCard?.listingId === target.listingId) { compose = null; selectedCard = null; }
        scroller.scrollTop = 0;
        void showList();
        status.textContent = name + ' blocked. You can unblock them in your profile settings.';
      } });
    }, 'primary-action'), button('Cancel', cancel));
    content.append(node('p', blockCopy), actions);
  }
  function showPublication() {
    const returnList = () => {
      if (!current(view)) return;
      void showList(true);
      if (!doc.hidden) listing.focus({ preventScroll: true });
    };
    const { deckChoices = [], watch, reviewReceipts } = screen?.takeDeckChoices?.() ?? {};
    const view = draw('My public listing', returnList, false); content.querySelector('h3')?.remove();
    if (watch) {
      release = () => watch.abort();
      watch.listen(() => {
        watch.abort();
        if (!closed && screen === view) publication?.retireDeckChoices();
      });
    }
    publication = mountNearbyPublication({ root: content, handle, rosterEnabled: !!openSocial, deckChoices, reviewReceipts, isCurrent: () => !closed && isForeground() && screen === view, onBack: returnList,
      onSaved: value => { profile = value; preferences = { deckExpectations: [...value.deckExpectations], availability: [...value.availability] }; if (value.areaId && value.areaId !== areaId) { areaId = value.areaId; browseLimit = browseStep; } },
      onUnavailable: () => { close(); onUnavailable?.(); } });
  }
  function showChoices(mode) {
    draw('Challenge ' + selectedCard.displayName, () => showList(true));
    content.append(node('p', 'Choose how you would like to play.'));
    content.append(button('Set up a game', () => beginCompose('arrange'), 'nearby-choice'), node('p', 'Ask if they would like to play and work out when.', 'nearby-help'),
      button('Invite to a planned game', () => beginCompose('planned'), 'nearby-choice'), node('p', 'Choose one of your existing scheduled games.', 'nearby-help'));
    if (mode) focusButton(mode === 'planned' ? 'Invite to a planned game' : 'Set up a game');
  }
  function beginCompose(mode) {
    if (compose?.mode === mode) { if (mode === 'planned' && !compose.plan) void choosePlan(() => showChoices(mode)); else showCompose(); return; }
    if (hasComposeDraft()) { confirmDraftSwitch(() => { compose = null; beginCompose(mode); }); return; }
    compose = { requestId: createId(), mode, sender: { kind: 'self' }, privateLabel: '', representationLabel: '', text: '', plan: null };
    if (mode === 'planned') void choosePlan(() => showChoices('planned')); else showCompose();
  }
  function confirmDraftSwitch(proceed) {
    draw('Keep your draft?', () => showCompose());
    content.append(node('p', 'Your unsent request to ' + selectedCard.displayName + ' is still here. Discard it before starting a different request.'),
      button('Return to draft', () => showCompose(), 'primary-action'), button('Discard draft and continue', proceed));
  }
  async function getPods() { if (!memberships) memberships = (await handle.memberships()).pods; return memberships; }
  function showCompose(focusLabel) {
    const draft = compose, view = draw(draft.mode === 'planned' ? 'Invite to a planned game' : 'Set up a game', () => showChoices(draft.mode));
    content.append(node('p', 'To: ' + selectedCard.displayName));
    const entry = form('Prepare a Nearby request', 'Review request', () => {
      if (draft.sender.kind === 'pod' && !draft.sender.podId || draft.mode === 'planned' && !draft.plan) { status.textContent = 'Choose the Pod and planned game first.'; return; }
      const body = { requestId: draft.requestId, sender: { ...draft.sender }, target: { kind: selectedCard.kind, areaId: selectedCard.areaId,
        listingId: selectedCard.listingId, publicationRevision: selectedCard.publicationRevision }, mode: draft.mode,
        privateLabel: normalized(draft.privateLabel), text: draft.text,
        ...(draft.sender.kind === 'pod' ? { representationLabel: normalized(draft.representationLabel) } : {}), ...(draft.plan ? { plan: { ...draft.plan } } : {}) };
      if (!body.privateLabel || [...body.privateLabel].length > 24 || !body.text.trim() || new TextEncoder().encode(body.text).length > 8192) { status.textContent = 'Enter your private name and a message of at most 8192 bytes.'; return; }
      void run({ send: () => handle.preview(body), done: data => data.request ? showRequest(data.request) : showReview(Object.freeze(structuredClone(body)), data.preview) });
    });
    const asLabel = node('label', 'Send as', 'select-field'), as = node('select'); asLabel.append(as); entry.el.append(asLabel);
    as.setAttribute('aria-label', 'Send as');
    as.append(new Option('Just me', 'self'));
    if (selectedCard.direct !== false) as.append(new Option('A Pod I own', 'pod'));
    as.value = draft.sender.kind;
    const podFields = node('div'); entry.el.append(podFields);
    async function podSelector() {
      podFields.replaceChildren(); if (draft.sender.kind !== 'pod') return;
      const rows = await getPods(); if (!current(view)) return;
      const label = node('label', 'Pod to represent', 'select-field'), select = node('select'); select.required = true;
      select.setAttribute('aria-label', 'Pod to represent');
      select.append(new Option('Choose a Pod', '')); for (const row of rows) select.append(new Option(row.name, row.id)); select.value = draft.sender.podId ?? ''; label.append(select); podFields.append(label);
      const name = field(podFields, 'Pod name shown in this request', draft.representationLabel, false, 64);
      name.addEventListener('input', () => { draft.representationLabel = name.value; });
      select.addEventListener('change', () => { const podId = select.value; if (!podId) { draft.sender = { kind: 'pod' }; return; }
        void run({ send: () => handle.pod(podId), done: data => {
          if (data.ownerId !== data.me || data.ownershipNeedsReview) { draft.sender = { kind: 'pod' }; select.value = ''; status.textContent = 'Only the current Pod owner can send as this Pod.'; return; }
          draft.sender = { kind: 'pod', podId }; if (draft.plan && draft.plan.podId !== podId) { draft.plan = null; draft.planLabel = ''; showCompose(); }
        } });
      });
    }
    as.addEventListener('change', () => { draft.sender = { kind: as.value }; void podSelector().catch(error => { if (current(view)) status.textContent = error.message; }); });
    if (draft.sender.kind === 'pod') void podSelector().catch(error => { if (current(view)) status.textContent = error.message; });
    const name = field(entry.el, 'Your private name', draft.privateLabel, false, 48); name.autocomplete = 'nickname';
    name.addEventListener('input', () => { draft.privateLabel = name.value; });
    const message = field(entry.el, 'Message', draft.text, true, 8192); message.addEventListener('input', () => { draft.text = message.value; });
    if (draft.mode === 'planned') { if (draft.planLabel) content.append(node('p', 'Selected game: ' + draft.planLabel)); content.append(button(draft.plan ? 'Change planned game' : 'Choose a planned game', () => { if (!locked()) void choosePlan(); })); }
    entry.el.append(entry.submit); controls();
    if (focusLabel) focusButton(focusLabel);
  }
  async function choosePlan(previous = () => showCompose(compose.plan ? 'Change planned game' : 'Choose a planned game')) {
    const view = draw('Choose a planned game', previous), choices = node('div'); content.append(choices);
    let planReader;
    function closeReader() {
      const previousReader = planReader;
      planReader = undefined;
      previousReader?.close();
    }
    release = closeReader;
    try {
      const rows = await getPods(); if (!current(view)) return;
      if (!rows.length) { choices.append(node('p', 'You have no Pod plans to choose from. Go Back to set up a game instead.')); return; }
      const label = node('label', 'Plan Pod', 'select-field'), select = node('select'); label.append(select); choices.append(label);
      select.setAttribute('aria-label', 'Plan Pod');
      select.append(new Option('Choose a Pod', ''));
      for (const row of rows.filter(row => compose.sender.kind !== 'pod' || row.id === compose.sender.podId)) select.append(new Option(row.name, row.id));
      const plans = node('div', undefined, 'nearby-cards'); choices.append(plans);
      async function load(podId, cursor = null) {
        if (!current(view)) return;
        const epoch = ++readEpoch;
        if (cursor === null) {
          closeReader();
          plans.replaceChildren();
          status.textContent = '';
        }
        if (!podId) { plans.removeAttribute('aria-busy'); return; }
        const currentRead = () => current(view) && epoch === readEpoch && select.value === podId;
        plans.setAttribute('aria-busy', 'true');
        try {
          if (cursor === null) planReader = createPlanReader(podId);
          const reader = planReader;
          const currentSelection = () => current(view) && planReader === reader && select.value === podId;
          const data = await (cursor === null ? reader.opened : reader.history({ cursor, limit: 20 }));
          if (!currentRead()) return;
          plans.replaceChildren();
          const candidates = data.data.entries.filter(row => row.kind === 'meetup' && row.isMine && !row.removed && row.content.status === 'scheduled');
          for (const row of candidates) {
            const item = node('article', undefined, 'nearby-card'); showTime(item, row.content);
            item.append(button(row.content.title, () => {
              if (!currentSelection()) return;
              compose.plan = { podId, planId: row.id, planRevision: row.revision };
              compose.planLabel = row.content.title;
              showCompose();
            }));
            plans.append(item);
          }
          if (!candidates.length) plans.append(node('p', 'No scheduled games of yours on this page.'));
          if (data.data.nextCursor) plans.append(button('Load older plans', () => {
            if (currentSelection()) void load(podId, data.data.nextCursor);
          }));
        } catch (error) { if (currentRead()) status.textContent = error.message; }
        finally { if (currentRead()) plans.removeAttribute('aria-busy'); }
      }
      select.addEventListener('change', () => void load(select.value));
      if (select.options.length === 2) { select.selectedIndex = 1; void load(select.value); }
    } catch (error) { if (current(view)) status.textContent = error.message; }
  }
  function showReview(body, preview) {
    draw('Review request', () => showCompose('Review request'));
    content.append(node('p', 'To: ' + preview.recipientLabel), node('p', 'From: ' + (preview.representationLabel ?? preview.privateLabel)));
    if (preview.representationLabel) content.append(node('p', 'Your private name: ' + preview.privateLabel));
    if (preview.plan) showTime(content, preview.plan);
    content.append(node('p', preview.text, 'pod-group-text'), node('p', 'Accepting starts a private discussion. It does not add members or reserve a seat.', 'nearby-help'));
    if (preview.plan && body.sender.kind === 'self' && body.target.kind === 'player') {
      content.append(node('p', 'The host confirms any seat separately.', 'nearby-help'));
    }
    content.append(button('Send request', () => void run({ send: () => handle.send(body), done: data => { compose = null; showRequest(data.request); } }), 'primary-action'));
  }
  async function showRequests(cursor = null, focusId) {
    const view = draw('Requests', () => showList(true));
    content.append(node('p', 'Incoming and outgoing private requests.', 'nearby-help'));
    try {
      const data = await handle.pending(cursor); if (!current(view)) return;
      for (const request of data.requests) {
        const card = node('article', undefined, 'nearby-card'), peer = request.role === 'sender' ? request.recipientLabel : request.senderLabel;
        card.dataset.requestId = request.id;
        card.append(node('h4', peer ?? 'Unavailable participant'), node('p', (request.role === 'sender' ? 'Outgoing · ' : 'Incoming · ') + statuses[request.status]));
        if (request.role === 'recipient' && request.recipientLabel) card.append(node('p', 'To: ' + request.recipientLabel));
        card.append(button('Open request', () => void run({ send: () => handle.openRequest(request.id), done: result => showRequest(result.request) })));
        content.append(card);
      }
      if (!data.requests.length) content.append(node('p', 'No requests on this page.'));
      pageCursor = cursor;
      if (data.nextCursor) content.append(button('More requests', () => { if (!locked()) void showRequests(data.nextCursor); }));
      content.append(button('Refresh requests', () => { if (!locked()) void showRequests(); }));
      if (focusId && !doc.hidden) [...content.querySelectorAll('article')].find(el => el.dataset.requestId === focusId)?.querySelector('button')?.focus({ preventScroll: true });
    } catch (error) { if (!lostAccess(error) && current(view)) status.textContent = error.message; }
  }
  function showRequest(request) {
    const view = draw('Private request', () => showRequests(pageCursor ?? null, request.id));
    content.append(node('p', request.role === 'sender' ? 'To: ' + (request.recipientLabel ?? 'Unavailable participant') : 'From: ' + (request.senderLabel ?? 'Unavailable participant')));
    if (request.role === 'recipient' && request.recipientLabel) content.append(node('p', 'To: ' + request.recipientLabel));
    content.append(node('p', statuses[request.status], 'nearby-request-status'));
    if (request.plan) showTime(content, request.plan);
    else if (request.mode === 'planned') content.append(node('p', 'The planned game is no longer available. Your own history is kept.'));
    const history = node('div', undefined, 'nearby-messages');
    for (const message of [request.initial, ...request.replies].filter(Boolean)) {
      const item = node('article'); item.append(node('strong', message.isMine ? 'You' : request.role === 'sender' ? request.recipientLabel ?? 'Participant' : request.senderLabel ?? 'Participant'), node('p', message.text, 'pod-group-text')); history.append(item);
    }
    content.append(history);
    const actions = node('div', undefined, 'nearby-actions'); content.append(actions);
    const mutate = operation => { const body = { id: request.id, expectedRevision: request.revision, operationId: createId() };
      void run({ reducing: operation === 'decline', send: () => handle[operation](body), done: data => showRequest(data.request) }); };
    if (request.canAccept) actions.append(button('Accept', () => mutate('accept'), 'primary-action'));
    if (request.canCheckGameSeats && typeof mountSeatView === 'function') {
      const seats = button('Check game seats', () => showSeats(view, request.id, seats));
      actions.append(seats);
    }
    if (request.canDecline) { const decline = button('Decline', () => mutate('decline')); decline.dataset.reducing = 'yes'; actions.append(decline); }
    if (request.canBlock) {
      const warning = node('p', blockCopy);
      const cancel = button('Cancel block', () => { toggle(false); block.focus(); });
      const toggle = confirm => {
        warning.hidden = cancel.hidden = !confirm;
        block.textContent = confirm ? 'Confirm block' : 'Block';
      };
      const block = button('Block', () => {
        if (!current(view) || busy) return;
        if (warning.hidden) { toggle(true); return; }
        toggle(false);
        void run({ reducing: true, send: () => handle.block(request.id), done: () => {
          replyDrafts.delete(request.id);
          draw('Player blocked', () => showRequests());
          content.append(node('p', 'You can unblock this player in your profile settings.'),
            button('Back to requests', () => showRequests()));
        } });
      });
      warning.setAttribute('role', 'status');
      block.dataset.reducing = cancel.dataset.reducing = 'yes';
      toggle(false); actions.append(warning, block, cancel);
    }
    view.refreshRequest = button('Refresh request', () => void run({ send: () => handle.openRequest(request.id), done: data => showRequest(data.request) }));
    actions.append(view.refreshRequest);
    if (request.canReply) {
      const entry = form('Reply privately', 'Reply', () => {
        if (view.replyNeedsRefresh) return;
        const text = input.value; if (!text.trim() || new TextEncoder().encode(text).length > 8192) { status.textContent = 'A reply can contain at most 8192 bytes.'; return; }
        const body = { id: request.id, expectedRevision: request.revision, operationId: createId(), text };
        void run({ send: () => handle.reply(body), done: data => { replyDrafts.delete(request.id); showRequest(data.request); } });
      });
      view.replySubmit = entry.submit;
      const input = field(entry.el, 'Reply', replyDrafts.get(request.id) ?? '', true, 8192); input.addEventListener('input', () => replyDrafts.set(request.id, input.value)); entry.el.append(entry.submit);
      const viewport = win?.visualViewport, scroller = root.closest('.competition-content') ?? root;
      const anchor = () => { if (!current(view) || doc.activeElement !== input || doc.hidden) return;
        const bottom = Math.min(scroller.getBoundingClientRect().bottom, viewport ? viewport.offsetTop + viewport.height : win.innerHeight);
        const overflow = entry.submit.getBoundingClientRect().bottom - bottom + 16; if (overflow > 0) scroller.scrollTop += overflow; };
      input.addEventListener('focus', anchor); viewport?.addEventListener('resize', anchor); release = () => { input.removeEventListener('focus', anchor); viewport?.removeEventListener('resize', anchor); };
    } else if (replyDrafts.get(request.id)) {
      const draft = field(content, 'Your unsent reply', replyDrafts.get(request.id), true); draft.readOnly = true;
      content.append(button('Discard reply draft', () => { replyDrafts.delete(request.id); showRequest(request); }));
    }
    if (request.replyLimitReached) content.append(node('p', 'This request has reached its 40-reply limit.'));
    controls();
  }
  function showSeats(view, inviteId, trigger) {
    showChild(view, trigger, options => mountSeatView({ ...options, reference: { inviteId } }), 'Game seats');
  }
  function showChild(view, trigger, mount, title) {
    if (!current(view) || locked() || trigger.hidden) return;
    const surface = node('section'), heading = title ? node('h3', title) : null;
    const scroller = root.closest('.competition-content') ?? root, scrollTop = scroller.scrollTop;
    if (heading) { heading.tabIndex = -1; surface.append(heading); }
    panel.append(surface);
    nav.hidden = content.hidden = true;
    const child = { surface, mounted: null }; childView = child;
    const here = () => childView === child && current(view);
    const restore = () => {
      if (!here()) return;
      closeChild();
      nav.hidden = content.hidden = false;
      scroller.scrollTop = scrollTop;
      if (!doc.hidden) trigger.focus({ preventScroll: true });
      view.resumeBrowse?.();
    };
    scroller.scrollTop = 0;
    if (!doc.hidden) heading?.focus({ preventScroll: true });
    try {
      child.mounted = mount({ root: surface, isCurrent: here, onBack: restore, onUnavailable: restore });
      if (childView !== child) child.mounted?.close();
    } catch {
      restore();
      if (current(view)) status.textContent = title ? 'Could not open game seats. Try again.' : 'Could not open report. Try again.';
    }
  }
  function closeChild() {
    const child = childView; childView = undefined;
    child?.mounted?.close(); child?.surface.remove();
  }
  function back() { if (!current()) return false; if (childView) return childView.mounted?.back() ?? true; if (locked()) return true; if (publication) return publication.back(); screen?.previous?.(); return true; }
  function canClose() {
    if (screen?.availability?.canClose() === false) return false;
    if (childView?.mounted?.canClose() === false) return false;
    if (publication?.canClose() === false) return false;
    if (allowClose || !dirty() && !uncertain && !busy) return true;
    status.textContent = uncertain ? 'A request may already have worked. Retry it, or discard this device’s draft and close.' : 'Your unsent draft is still here. Use Back to keep it, or discard it and close.';
    discard.hidden = false; discard.focus({ preventScroll: true }); return false;
  }
  function close() {
    if (closed) return;
    closed = true; readEpoch++; release(); closeChild();
    for (const probe of reportProbes) probe.close();
    publication?.close(); handle.close(); replyDrafts.clear(); compose = null; panel.remove();
  }
  async function revealPods() {
    try {
      const capability = await handle.podCapability();
      if (current() && capability?.enabled === true) {
        pods.hidden = false;
        void revealReports('pod', probePodReport);
        if ((await handle.podFollowCapability?.())?.enabled && current()) {
          podFollows = true;
          for (const el of content.querySelectorAll('[data-pod-follow]')) el.hidden = false;
        }
      }
    } catch (error) { lostAccess(error); }
  }
  async function revealReports(type, openProbe) {
    if (!openProbe) return;
    let probe;
    try {
      probe = openProbe();
      reportProbes.add(probe);
      const capability = await probe.opened;
      if (current() && capability?.enabled === true) {
        reportEnabled.add(type);
        for (const button of content.querySelectorAll('[data-nearby-report="' + type + '"]')) button.hidden = false;
      }
    } catch { /* Keep reporting hidden when its capability check fails. */ }
    finally { probe?.close(); reportProbes.delete(probe); }
  }
  const ready = (async () => {
    try {
      const capability = await handle.opened; if (!current() || !capability) { onUnavailable?.(); return; }
      const data = capability.initial ?? await handle.profile(); if (!current()) return;
      areas = capability.areas ?? nearbyFixtureAreas;
      fictional = capability.syntheticOnly !== false;
      profile = data.profile; areaId = areas.some(area => area.id === profile.areaId) ? profile.areaId : null; preferences = { deckExpectations: [...profile.deckExpectations], availability: [...profile.availability] };
      if (data.controls) {
        requestEnabled = data.controls.requests;
        pods.hidden = !data.controls.pods;
        podFollows = data.controls.podFollows;
        if (data.controls.playerReports) reportEnabled.add('player');
        if (data.controls.podReports) reportEnabled.add('pod');
      } else {
        const requestCapability = await handle.requestCapability(); if (!current()) return;
        requestEnabled = requestCapability?.enabled === true;
        void revealPods();
        void revealReports('player', probePlayerReport);
      }
      requests.hidden = !requestEnabled;
      nav.hidden = false;
      await showList();
    } catch (error) { if (!lostAccess(error) && current()) { status.textContent = error.message; onUnavailable?.(error.code); } }
  })();
  return { ready, close, back, canClose, hasDrafts: dirty };
}
