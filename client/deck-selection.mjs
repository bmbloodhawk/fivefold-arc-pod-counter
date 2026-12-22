import { playstyleLabels, disruptionLevels, validMatching } from './nearby-matching.mjs?v=7';

const selectionKey = accountId => 'fivefold-arc:deck-selection:v1:' + accountId;
// A failed write can leave an older, wider selection readable. Mark only
// the affected store in this tab. Memory covers a rejected marker write
// until this document closes, without keeping any deck data.
const failedWrites = new WeakMap();
const failureKey = (storage, key) => key + ':unsaved:' + storage;
function saveSelection(win, storage, key, value) {
  const id = failureKey(storage, key);
  try {
    if (value === null) win[storage].removeItem(key);
    else win[storage].setItem(key, JSON.stringify(value));
  } catch {
    if (!failedWrites.has(win)) failedWrites.set(win, new Set());
    failedWrites.get(win).add(id);
    try { win.sessionStorage.setItem(id, '1'); } catch { /* Memory only. */ }
    return false;
  }
  failedWrites.get(win)?.delete(id);
  try {
    if (win.sessionStorage.getItem(id) != null) win.sessionStorage.removeItem(id);
    return true;
  } catch { return false; }
}

export function clearDeckSelection(accountId, win = window) {
  for (const storage of ['localStorage', 'sessionStorage']) saveSelection(win, storage, selectionKey(accountId), null);
}

const duration = 8 * 60 * 60 * 1000;
const unknown = () => ({ bracket: 0, pace: 0, consistency: 'unknown', earliest: 0, combo: 'unknown', disruption: [] });
const turns = Array.from({ length: 21 }, (_, i) => i);
const categories = { chaos: 'Chaos', control: 'Control', stax: 'Stax', 'resource-denial': 'Resource denial' };
const id = value => typeof value === 'string' && /^deck_[A-Za-z0-9-]{1,80}$/.test(value);

// Keep list evidence out of matching estimates and every copied declaration.
function privateComboReview(hints) {
  if (!hints || typeof hints !== 'object' || Array.isArray(hints) || Object.keys(hints).length !== 3) return;
  const { loops, finishes, tutors } = hints;
  if (![loops, finishes, tutors].every(n => Number.isInteger(n) && n >= 0)
    || loops > 4 || finishes > 2 || tutors > 4 || !loops && !finishes) return;
  const facts = [
    loops && loops + ' possible infinite ' + (loops === 1 ? 'loop' : 'loops'),
    finishes && finishes + (loops ? ' other' : '') + ' possible win ' + (finishes === 1 ? 'pair' : 'pairs') + ' (may be finite)',
    tutors && tutors + ' flexible ' + (tutors === 1 ? 'tutor' : 'tutors'),
  ].filter(Boolean).join(' · ');
  return combo => {
    const review = !loops ? 'A win pair alone doesn’t establish an infinite combo.'
      : combo === 'none' ? 'Review “none” if the loop works in your deck.'
      : combo === 'incidental' ? 'Incidental fits a loop you happen to draw. If you actively search for it, review “Built to find it”.'
      : combo === 'supported' ? 'If the loop only happens by chance, review “incidental”.'
      : 'Choose “incidental” for a chance loop or “Built to find it” if you actively search for it.';
    return 'Private list check · ' + facts + '. ' + review + ' No plan or speed is inferred.';
  };
}

// Browsing owns this signal until the listing editor takes over. A change
// in another tab must also retire a copied draft or meetup suggestion.
function observeChoices(win, key, watch, until) {
  if (!watch || watch.signal.aborted) return;
  const changed = event => {
    if (watch.signal.aborted || event.key !== null && event.key !== key) return;
    try { if (event.storageArea !== win.localStorage) return; }
    catch { /* Treat lost access as an unverified selection. */ }
    watch.retire();
  };
  if (key) win.addEventListener?.('storage', changed);
  const timer = until ? setTimeout(() => {
    if (!watch.signal.aborted) watch.retire();
  }, Math.max(0, until - Date.now())) : undefined;
  watch.signal.addEventListener('abort', () => {
    if (key) win.removeEventListener?.('storage', changed);
    clearTimeout(timer);
  }, { once: true });
}

// The caller supplies a current My Decks snapshot. Never persist or return
// the original records, private notes or lists. Labels are for local display.
export function readPlannedDeckChoices(snapshot, win = window) {
  return selectionSession(snapshot, win, true);
}
export function mountDeckSelection(options) {
  return selectionSession(options, options.root.ownerDocument.defaultView, false);
}
function selectionSession({ root, accountId, decks, isCurrent, watch, onChange = () => {} }, win, readOnly) {
  if (typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId)
    || !Array.isArray(decks) || !isCurrent()) throw new TypeError('Open My Decks with the current account.');
  const doc = root?.ownerDocument;
  const key = selectionKey(accountId);
  const pool = new Map();
  for (const { deckId, archived, name, commanderName, updatedAt, listRevision = 0, hasList = false, minimum = 0, pairHints } of decks) {
    if (archived || !id(deckId) || !Number.isSafeInteger(updatedAt) || updatedAt < 0) continue;
    const label = [name, commanderName].filter(value => typeof value === 'string' && value.trim()).join(' / ');
    if (label) pool.set(deckId, { label, commanderName, updatedAt, listRevision, hasList, minimum,
      reviewCombo: readOnly ? undefined : privateComboReview(pairHints) });
  }
  let closed = false, temporary = false, timer, tonight, enabled = false, revised = false;
  const choices = new Map();
  const current = () => !closed && isCurrent();
  function read(storage) {
    // Only a missing key permits listing defaults. Invalid or inaccessible
    // storage might be hiding an explicit opt-out or a narrower Tonight set.
    const marker = failureKey(storage, key);
    let raw;
    try {
      if (failedWrites.get(win)?.has(marker) || win.sessionStorage.getItem(marker) != null) return null;
      raw = win[storage].getItem(key);
    }
    catch { temporary = true; return null; }
    if (raw == null) return undefined;
    try { return JSON.parse(raw); } catch { return null; }
  }
  function write(storage, value) {
    if (!readOnly && !saveSelection(win, storage, key, value)) temporary = true;
  }
  function persist() {
    write('localStorage', enabled ? Array.from(choices, ([deckId, matching]) =>
      ({ deckId, updatedAt: pool.get(deckId).updatedAt, listRevision: pool.get(deckId).listRevision, matching })) : null);
  }
  function persistTonight() {
    write('sessionStorage', tonight ? { until: tonight.until, ids: [...tonight.ids] } : null);
  }
  const saved = read('localStorage'), override = read('sessionStorage');
  const now = Date.now();
  const validSaved = Array.isArray(saved) && saved.every(item => id(item?.deckId)
    && Number.isSafeInteger(item.listRevision ?? 0) && (item.listRevision ?? 0) >= 0
    && Number.isSafeInteger(item.updatedAt) && item.updatedAt >= 0
    && validMatching(item.matching, true, false, false, false, 'traits') && Object.hasOwn(item.matching, 'disruption'))
    && new Set(saved.map(item => item.deckId)).size === saved.length;
  const validOverride = Number.isSafeInteger(override?.until) && override.until > 0 && override.until <= now + duration
    && Array.isArray(override.ids) && override.ids.every(id) && new Set(override.ids).size === override.ids.length;
  let paused = saved !== undefined && !validSaved
    || override !== undefined && (!validOverride || override.until > now && !validSaved);
  enabled = paused || validSaved;
  if (!paused) {
    for (const item of saved ?? []) {
      const deck = pool.get(item.deckId);
      if (!deck) continue;
      const changed = deck.updatedAt !== item.updatedAt || deck.listRevision !== (item.listRevision ?? 0);
      if (changed) revised = true;
      choices.set(item.deckId, changed ? unknown() : item.matching);
    }
    if (validSaved && (revised || choices.size !== saved.length)) persist();
    if (override?.until > now) {
      tonight = { until: override.until, ids: new Set(override.ids.filter(value => choices.has(value))) };
      if (tonight.ids.size !== override.ids.length) persistTonight();
    } else if (override !== undefined) write('sessionStorage', null);
  }

  observeChoices(win, key, watch, readOnly && tonight?.until);
  if (readOnly) return selected('meetup');

  function node(tag, text, style) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  const panel = node('details', '', 'deck-selection'), summary = node('summary');
  const status = node('p', '', 'nearby-help'), controls = node('div'), rows = node('div');
  status.setAttribute('role', 'status');
  panel.append(summary, node('p', 'Private on this device. Choose decks for your own suggestions. This does not change your public listing.', 'nearby-help'),
    status, controls, rows);
  root.append(panel);
  function selected(destination = 'private', sources) {
    if (!current()) return [];
    if (!enabled) return destination === 'private' ? null : [];
    const filter = tonight?.until > Date.now() ? tonight.ids : null;
    return Array.from(choices).filter(([deckId]) => !filter || filter.has(deckId))
      .map(([deckId, matching]) => {
        const { label, commanderName, minimum, hasList, listRevision } = pool.get(deckId);
        // A publication draft can copy a declaration, never a private deck
        // label, list-derived warning, identifier, notes or other metadata.
        if (destination === 'meetup' && hasList === true && Number.isSafeInteger(listRevision) && listRevision > 0) {
          // Only the meetup writer needs a private pointer for automatic withdrawal.
          // Keep the local bracket warning out of both the shared declaration and the revision pointer.
          return { commander: commanderName ?? '', matching: structuredClone(matching), listSource: { deckId, revision: listRevision },
            ...([3, 4, 5].includes(minimum) ? { minimum } : {}) };
        }
        if (destination !== 'private') {
          const choice = { commander: commanderName ?? '', matching: structuredClone(matching) };
          sources?.set(choice, { deckId, updatedAt: pool.get(deckId).updatedAt, listRevision });
          return choice;
        }
        return { label, matching: { ...structuredClone(matching), ...(minimum ? { minimum } : {}) } };
      });
  }
  function describe(message = '') {
    const selection = selected();
    summary.textContent = 'My decks for matching' + (selection ? ' (' + selection.length + ')' : '');
    status.textContent = [message, temporary && 'Storage unavailable. Changes may only last on this screen. Check your choices after reloading.',
      paused && 'Could not verify your choices. Suggestions are paused. Select decks again to replace them or clear choices to use your listing.',
      revised && 'Deck changes cleared older estimates.',
      !tonight && choices.size > 0 && 'Unchecking a deck clears its estimates. Choose for tonight to narrow the list temporarily.',
      !pool.size ? 'Add a deck in My Decks to choose it here.'
        : !enabled ? 'Using your listing estimates until you choose decks.'
        : !selection.length ? 'No decks selected for matching.'
        : 'Use your own estimates. Leave anything uncertain as Unknown.',
      tonight && 'Tonight only in this tab until ' + new Date(tonight.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.']
      .filter(Boolean).join(' ');
  }
  function schedule() {
    clearTimeout(timer);
    if (tonight) timer = setTimeout(expire, Math.max(0, tonight.until - Date.now()));
  }
  function expire() {
    if (!current()) return close();
    if (!tonight) return;
    if (tonight.until > Date.now()) return schedule();
    tonight = undefined;
    persistTonight();
    render();
    onChange();
  }
  function listen(el, event, action) {
    el.addEventListener(event, () => {
      if (!current() || !panel.contains(el)) return;
      if (tonight && tonight.until <= Date.now()) return expire();
      action();
    });
  }
  function button(label, action) {
    const el = node('button', label, 'text-action');
    el.type = 'button';
    listen(el, 'click', () => { action(); render(); onChange(); });
    return el;
  }
  function checkbox(label, checked, action) {
    const holder = node('label', '', 'nearby-check'), input = node('input');
    input.type = 'checkbox'; input.checked = checked; input.autocomplete = 'off';
    listen(input, 'change', () => action(input.checked));
    holder.append(input, doc.createTextNode(label));
    return holder;
  }
  function estimates(matching, reviewCombo) {
    const details = node('details');
    const guidance = reviewCombo && node('p', reviewCombo(matching.combo), 'nearby-help');
    details.append(node('summary', 'Deck estimates'));
    function select(key, title, options, labels = {}) {
      const field = node('select'), label = node('label', title, 'select-field');
      field.autocomplete = 'off';
      for (const option of options) {
        const el = node('option', labels[option] ?? String(option || 'Unknown'));
        el.value = String(option); field.append(el);
      }
      field.value = String(matching[key] ?? '');
      listen(field, 'change', () => {
        const value = options.find(option => String(option) === field.value);
        if ((key === 'disruptionLevel' || key === 'playstyle') && value === '') {
          delete matching[key];
          persist(); describe(); onChange();
          return;
        }
        if (!validMatching({ ...matching, [key]: value }, true, false, false, false, 'traits')) {
          field.value = String(matching[key] ?? '');
          describe('The earliest win threat cannot be later than the usual turn. Choose Unknown to reset one.');
          return;
        }
        matching[key] = value;
        if (key === 'combo' && guidance) guidance.textContent = reviewCombo(value);
        persist(); describe(); onChange();
      });
      label.append(field); details.append(label);
    }
    select('bracket', 'Commander bracket', [0, 1, 2, 3, 4, 5]);
    select('pace', 'Usual win threat (turn)', turns);
    select('consistency', 'Consistency', ['unknown', 'low', 'medium', 'high']);
    select('earliest', 'Earliest win threat (turn)', turns);
    select('combo', 'Infinite combo plan', ['unknown', 'none', 'incidental', 'supported'], { supported: 'Built to find it' });
    if (guidance) {
      guidance.setAttribute('role', 'status');
      details.append(guidance);
    }
    select('playstyle', 'Playstyle', ['', ...Object.keys(playstyleLabels)], playstyleLabels);
    select('disruptionLevel', 'Overall disruption', ['', ...Object.keys(disruptionLevels)], disruptionLevels);
    details.append(node('p', 'How often this deck interrupts opponents. This does not change its power estimate.', 'nearby-help'));
    details.append(node('p', 'Disruption this deck uses'));
    for (const [key, title] of Object.entries(categories)) {
      details.append(checkbox(title, matching.disruption.includes(key), checked => {
        matching.disruption = Object.keys(categories).filter(tag => tag === key ? checked : matching.disruption.includes(tag));
        persist(); describe(); onChange();
      }));
    }
    return details;
  }
  function renderControls() {
    controls.replaceChildren();
    if (tonight) {
      if (choices.size > 1) {
        const deselect = button('Deselect all tonight', () => {
          tonight.ids.clear();
          persistTonight();
        });
        deselect.disabled = !tonight.ids.size;
        controls.append(deselect);
      }
      controls.append(button('End tonight', () => { tonight = undefined; persistTonight(); }));
    } else {
      // Snapshot only the decks in this view. Later additions stay opted out.
      if (pool.size > 1 && choices.size < pool.size && !paused) controls.append(button('Select all active decks', () => {
        enabled = true;
        for (const deckId of pool.keys()) if (!choices.has(deckId)) choices.set(deckId, unknown());
        persist();
      }));
      if (choices.size) controls.append(button('Choose for tonight', () => {
        tonight = { until: Date.now() + duration, ids: new Set(choices.keys()) };
        persistTonight();
      }));
    }
    if (enabled && !tonight) controls.append(button('Clear deck choices', () => {
      choices.clear(); enabled = revised = paused = false; tonight = undefined;
      persist(); persistTonight();
    }));
  }
  function render() {
    schedule(); describe(); renderControls();
    rows.replaceChildren();
    for (const [deckId, deck] of pool) {
      if (tonight && !choices.has(deckId)) continue;
      const row = node('div'), editor = node('div');
      const checkedNow = tonight ? tonight.ids.has(deckId) : choices.has(deckId);
      row.append(checkbox(deck.label, checkedNow, checked => {
        if (tonight) {
          if (checked) tonight.ids.add(deckId);
          else tonight.ids.delete(deckId);
          persistTonight(); renderControls();
        } else {
          if (paused) { paused = false; persistTonight(); }
          enabled = true;
          if (checked) choices.set(deckId, unknown());
          else choices.delete(deckId);
          editor.replaceChildren();
          if (checked) editor.append(estimates(choices.get(deckId), deck.reviewCombo));
          persist(); renderControls();
        }
        describe(); onChange();
      }), editor);
      if (deck.minimum) row.append(node('p', 'Private list check · Game Changers suggest bracket ' + deck.minimum + ' or higher. Confirm the estimate.', 'nearby-help'));
      if (checkedNow && !tonight) editor.append(estimates(choices.get(deckId), deck.reviewCombo));
      rows.append(row);
    }
  }
  function close() {
    if (closed) return;
    closed = true; clearTimeout(timer);
    doc.removeEventListener('visibilitychange', expire);
    panel.remove(); panel.replaceChildren();
    choices.clear(); pool.clear(); tonight = undefined;
  }
  doc.addEventListener('visibilitychange', expire);
  render();
  function publicationChoices() {
    const sources = new WeakMap();
    const deckChoices = selected('public', sources);
    if (tonight) observeChoices(win, null, watch, tonight.until);
    return { deckChoices, sources };
  }
  return { selected: () => selected(), deckChoices: () => selected('public'), publicationChoices, close };
}
