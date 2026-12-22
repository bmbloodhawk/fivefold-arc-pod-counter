import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=10';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import { disruptionLevels, disruptionLimits, playstyleLabels, validMatching } from './nearby-matching.mjs?v=7';
import { compareDecks, missingPreferenceDetails, tableFit } from './deck-fit.mjs?v=11';

const messages = {
  AUTH: 'Sign in to see meetup plans.', STALE: 'Reopen the meetup to check access.',
  BUSY: 'Finish the current change first.', INPUT: 'Check your deck summary.',
  CONFLICT: 'The meetup changed. Refresh and review the plans again.',
  UNKNOWN: 'This change may have been saved. Retry the same change to check.',
  UNAVAILABLE: 'Deck plans are unavailable. Check the meetup and your seat.',
};
const fail = key => Object.assign(new Error(messages[key]), { code: 'COMMUNITY_SOCIAL_' + key });
const version = value => Number.isSafeInteger(value) && value >= 0;
const scoped = body => typeof body.podId === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(body.podId)
  && typeof body.postId === 'string' && /^plan_[a-f0-9]{64}$/.test(body.postId);
const watched = body => typeof body.token === 'string' && /^[a-f0-9]{64}$/.test(body.token) && version(body.revision);
const validSource = value => exact(value, ['deckId', 'revision']) && typeof value.deckId === 'string'
  && /^deck_[A-Za-z0-9-]{1,80}$/.test(value.deckId) && version(value.revision) && value.revision > 0;
const summary = row => validMatching({ bracket: 0, pace: 0, consistency: 'unknown', roster: [row] }, true, true, false, false, 'traits');

export function createPlannedDecksRequest(options) {
  const transport = createPublicCardRequest(options, {
    route: '/api/community/social', prefix: 'COMMUNITY_SOCIAL', messages,
    otherDefinitive: ['COMMUNITY_SOCIAL_LIMIT'], resolveRetryConflict: true,
  });
  return { close: transport.close, open() {
    const { call, ...handle } = transport.open();
    return { ...handle,
      read(body, watch) {
        const owner = exact(body, ['mine']) && body.mine === true;
        if (!(owner || exact(body, ['podId', 'postId']) && scoped(body)) || !watch?.signal || typeof watch.retire !== 'function') throw fail('INPUT');
        return call('planned-decks', owner ? body : { ...body, ownEstimate: true }, data => {
          if (owner) {
            if (!exact(data, ['declarations']) || !Array.isArray(data.declarations) || data.declarations.length > 32
              || !data.declarations.every(row => exact(row, ['podId', 'postId', 'token', 'revision', 'deck'])
                && scoped(row) && watched(row) && row.revision > 0 && summary(row.deck))
              || new Set(data.declarations.map(row => row.podId + ':' + row.postId)).size !== data.declarations.length) throw fail('UNAVAILABLE');
            return;
          }
          const linked = Object.hasOwn(data ?? {}, 'ownLinked');
          const estimate = Object.hasOwn(data ?? {}, 'ownMinimum');
          if (!exact(data, ['token', 'revision', 'own', 'others', 'unknown', ...(linked ? ['ownLinked'] : []),
            ...(estimate ? ['ownMinimum'] : [])]) || !watched(data)
            || estimate && (!linked || ![3, 4, 5].includes(data.ownMinimum))
            || linked && (data.ownLinked !== true || !data.own)
            || data.own !== null && !summary(data.own) || !Array.isArray(data.others) || !version(data.unknown)
            || data.others.length + data.unknown > 32 || !data.others.every(summary)) throw fail('UNAVAILABLE');
        }, false, { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
      },
      update(body) {
        const linked = Object.hasOwn(body ?? {}, 'listSource');
        const replacing = Object.hasOwn(body ?? {}, 'replaceLinked');
        if (!exact(body, ['podId', 'postId', 'token', 'revision', 'deck', ...(linked ? ['listSource'] : []),
          ...(replacing ? ['replaceLinked'] : [])]) || !scoped(body)
          || replacing && (body.replaceLinked !== true || linked || !body.deck)
          || linked && (!body.deck || !validSource(body.listSource))
          || !watched(body) || body.deck !== null && !summary(body.deck)) throw fail('INPUT');
        return call('planned-deck', body, data => {
          if (!exact(data, ['saved']) || data.saved !== true) throw fail('UNAVAILABLE');
        }, true);
      },
    };
  } };
}

const combo = { unknown: 'Unknown', none: 'None', incidental: 'Incidental', supported: 'Built to find it' };
const types = { chaos: 'Chaos', control: 'Control', stax: 'Stax', 'resource-denial': 'Resource denial' };
const numbers = (count, prefix = '') => Array.from({ length: count + 1 }, (_, n) => [n, n ? prefix + n : 'Unknown']);
const turns = numbers(20, 'Turn ');
const audience = 'The host and confirmed Pod members can see your commander and estimates. Guests cannot. Your card list stays private.';
const linkNotice = 'Changing or clearing that saved list removes this plan from comparisons. The list and other card names stay private.';
function privateEstimate({ minimum }) {
  return minimum ? 'Only you · Your private list suggests bracket ' + minimum + ' or higher. Check your estimate before sharing.' : '';
}
function linkExplanation(source, ownLinked, replaceLinked = false) {
  if (replaceLinked) return 'Sharing replaces your linked plan. This new summary stands alone. Changes to your old list won’t remove it. Your saved decks stay unchanged.';
  if (source) return 'Sharing this summary links it to the selected saved list. ' + linkNotice;
  if (ownLinked) return 'Editing keeps the existing saved list link. ' + linkNotice;
  return '';
}
const seat = n => n ? 'Deck ' + n : 'Your deck';
// Only the viewer supplies preferences in a meetup comparison.
const viewerReason = reason => reason.replace('The other player enjoys this.', 'You enjoy this.');
function declaration(commander = '', source = {}) {
  return { commander, bracket: source.bracket ?? 0, pace: source.pace ?? 0, earliest: source.earliest ?? 0,
    ...(Object.hasOwn(source, 'disruptionLevel') ? { disruptionLevel: source.disruptionLevel } : {}),
    ...(Object.hasOwn(source, 'playstyle') ? { playstyle: source.playstyle } : {}),
    consistency: source.consistency ?? 'unknown', combo: source.combo ?? 'unknown', disruption: [...(source.disruption ?? [])] };
}
function bracketAndTiming(deck) {
  return ['Bracket ' + (deck.bracket || 'unknown'), 'Usual threat ' + turns[deck.pace][1], 'Earliest ' + turns[deck.earliest][1]].join(' · ');
}
function description(deck) {
  return [bracketAndTiming(deck),
    'Consistency ' + deck.consistency, 'Combo ' + combo[deck.combo],
    'Playstyle ' + (playstyleLabels[deck.playstyle] ?? 'unspecified'),
    'Overall disruption ' + (disruptionLevels[deck.disruptionLevel] ?? 'unspecified'),
    'Types ' + (deck.disruption.map(key => types[key]).join(', ') || 'unspecified')].join(' · ');
}

export function mountPlannedDecks({ root, handle, podId, postId, mine = false, deckChoices = [], loadChoices,
  isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument;
  const node = (tag, text, style) => {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  };
  const panel = node('section', '', 'community-social'), status = node('p', '', 'social-status');
  const body = node('div', '', 'community-social');
  status.setAttribute('role', 'status'); status.tabIndex = -1;
  panel.append(status, body);
  root.append(panel);
  let closed = false, busy = false, pending = false, watch, library, snapshot, draft, page;
  let choices = [], privatePanel, refreshChoices;
  const preferences = { maxDisruption: 'any', earliest: 4, early: 'warn', combos: 'allow', disruption: {} };
  const current = () => !closed && isCurrent() && handle.isCurrent();
  const hasDrafts = () => busy || pending || !!draft;
  const focusDraft = () => { if (!closed) status.focus(); };
  function button(label, run, primary = false) {
    const el = node('button', label, primary ? 'primary-action' : 'secondary-action');
    el.type = 'button';
    el.addEventListener('click', () => { if (current() && !busy && body.contains(el)) run(); });
    return el;
  }
  function screen(name, title) {
    page = name;
    privatePanel = refreshChoices = undefined;
    status.textContent = '';
    const heading = node('h3', title);
    heading.tabIndex = -1;
    body.replaceChildren(heading);
    if (!doc.hidden) heading.focus();
  }
  function clear() {
    const old = watch, local = library;
    watch = library = snapshot = draft = page = privatePanel = refreshChoices = undefined;
    choices = [];
    body.replaceChildren();
    old?.abort(); local?.abort();
  }
  function close() {
    if (closed) return;
    closed = true;
    clear(); handle.close(); panel.remove();
  }
  function unavailable() {
    if (closed) return;
    close();
    queueMicrotask(() => { if (isCurrent()) onUnavailable?.(); });
  }
  function canClose() {
    if (!hasDrafts()) return true;
    status.textContent = busy ? 'Wait for this change to finish.' : pending ? messages.UNKNOWN : 'Finish or discard your deck summary first.';
    focusDraft();
    return false;
  }
  function back() {
    if (!current()) unavailable();
    else if (page === 'preview' || page === 'discard') editor();
    else if (page === 'withdraw') mine ? manage() : compare();
    else if (page === 'editor') {
      screen('discard', 'Discard this draft?');
      body.append(button('Keep editing', editor), button('Discard draft', compare));
    } else if (canClose()) onBack?.();
    return true;
  }
  function disconnected(text) {
    clear();
    status.textContent = text;
    body.append(button('Refresh plans', () => load()));
  }
  async function load(notice = '') {
    clear();
    status.textContent = 'Checking planned decks…';
    const controller = watch = new AbortController();
    const retire = () => {
      if (watch !== controller) return;
      disconnected('Meetup plans changed or disconnected. Refresh to check access.');
    };
    try {
      if (!await handle.opened || !current()) return unavailable();
      if (watch !== controller) return;
      const data = await handle.read(mine ? { mine: true } : { podId, postId }, { signal: controller.signal, retire });
      if (watch !== controller) return;
      if (!current()) return unavailable();
      snapshot = data;
      if (mine) manage();
      else { compare(); void loadLibrary(); }
      status.textContent = notice;
    } catch (error) {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      disconnected(error.message || messages.UNAVAILABLE);
    }
  }
  async function loadLibrary() {
    const controller = library = new AbortController();
    const retire = () => {
      if (library !== controller) return;
      library = undefined;
      controller.abort();
      choices = [];
      refreshChoices = undefined;
      privatePanel?.replaceChildren();
      if (draft?.copied) {
        compare();
        status.textContent = 'My Decks changed. Choose a fresh plan or enter a summary manually.';
      }
    };
    try {
      const rows = loadChoices ? await loadChoices({ signal: controller.signal, retire }) : deckChoices;
      if (library !== controller || !current()) return;
      choices = rows.flatMap(row => {
        const deck = declaration(row.commander, row.matching);
        if (!summary(deck)) return [];
        if (!Object.hasOwn(row, 'listSource')) return [{ deck }];
        // A malformed link must never silently become an independent plan.
        if (!validSource(row.listSource)) return [];
        const { deckId, revision } = row.listSource;
        const estimate = Object.hasOwn(row, 'minimum') && [3, 4, 5].includes(row.minimum) ? { minimum: row.minimum } : {};
        return [{ deck, listSource: { deckId, revision }, ...estimate }];
      });
      if (page === 'table') privateChoices();
    } catch { retire(); }
  }
  function privateChoices() {
    privatePanel.replaceChildren();
    if (!choices.length) return;
    privatePanel.append(node('h4', 'Only you · My Decks'));
    const suggestion = node('div');
    const names = choices.map(({ deck }) => deck.commander.normalize().toLowerCase());
    const duplicates = new Set(names.filter((name, i) => names.indexOf(name) !== i));
    function choiceLabel(i, numbered) {
      const { deck } = choices[i];
      const duplicate = duplicates.has(names[i]);
      return (numbered || duplicate ? (i + 1) + '. ' : '') + deck.commander + (duplicate ? ' · ' + bracketAndTiming(deck) : '');
    }
    const label = node('label', 'Copy a summary'), select = node('select');
    select.autocomplete = 'off';
    const blank = node('option', 'Choose a deck');
    blank.value = ''; select.append(blank);
    choices.forEach((_, i) => {
      const option = node('option', choiceLabel(i, true));
      option.value = String(i); select.append(option);
    });
    select.value = ''; label.append(select);
    const notice = node('small'), preview = node('div');
    function previewSelection() {
      const row = choices[select.value];
      preview.replaceChildren();
      if (row) preview.append(candidatePreview(row));
      notice.textContent = row ? [privateEstimate(row), linkExplanation(row.listSource, snapshot.ownLinked, snapshot.ownLinked && !row.listSource)].filter(Boolean).join(' ') : '';
    }
    notice.setAttribute('aria-live', 'polite');
    select.addEventListener('change', () => {
      if (current() && !busy && body.contains(select)) previewSelection();
    });
    function updateSuggestion() {
      suggestion.replaceChildren();
      const pick = snapshot.others.length && evaluate(choices).suggestions.find(row => row.seat === 0);
      suggestion.hidden = !pick;
      if (!pick) return;
      const i = pick.alternative, choice = choices[i];
      suggestion.append(node('p', 'Consider ' + choiceLabel(i, false) + ' · ' + pick.label +
        ' for the group. This suggestion is private and optional. ' + privateEstimate(choice)),
      button('Preview suggested deck', () => {
        if (!body.contains(select) || choices[i] !== choice) return;
        select.value = String(i);
        previewSelection();
        preview.tabIndex = -1;
        preview.focus();
      }));
    }
    refreshChoices = () => { updateSuggestion(); previewSelection(); };
    updateSuggestion();
    privatePanel.append(suggestion);
    privatePanel.append(label, notice, preview, button('Copy to draft', () => {
      const row = choices[select.value];
      if (!row) { status.textContent = 'Choose a deck first.'; return; }
      draft = { ...structuredClone(row), copied: true, replaceLinked: snapshot.ownLinked && !row.listSource };
      editor();
    }));
  }
  function candidatePreview(candidate) {
    const result = evaluate([], candidate);
    const preview = node('section');
    preview.append(node('strong', 'With this deck · ' + result.label),
      node('p', 'Private preview · ' + snapshot.unknown + (snapshot.unknown === 1 ? ' other plan' : ' other plans') + ' unknown. Nothing has changed.'));
    if (result.pairs.some(pair => pair.a > 0 && pair.label === 'Likely power gap')) {
      preview.append(node('p', 'A power gap remains between other decks.'));
    }
    for (const pair of result.pairs) {
      if (pair.a !== 0 || pair.b > snapshot.others.length) continue;
      const details = node('details');
      details.append(node('summary', seat(pair.b) + ' · ' + snapshot.others[pair.b - 1].commander + ' · ' + pair.label
        + (compareDecks({}, snapshot.others[pair.b - 1], preferences).eligible ? '' : ' · Outside your preferences')));
      for (const reason of pair.reasons) details.append(node('p', viewerReason(reason)));
      preview.append(details);
    }
    return preview;
  }
  function evaluate(options, candidate) {
    const { own, others, unknown } = snapshot;
    // Only the local comparison sees this hint. The shared draft and list reference stay separate.
    const alternatives = options.map(({ deck, minimum }) => minimum ? { ...deck, minimum } : deck);
    const { deck, minimum } = candidate ?? { deck: own, minimum: snapshot.ownMinimum };
    const mine = minimum ? { ...deck, minimum } : deck ?? {};
    return tableFit([{ deck: mine, alternatives, preferences }, ...others.map(deck => ({ deck })),
      ...Array.from({ length: unknown }, () => ({ deck: {} }))]);
  }
  function opponentPreferences(refresh) {
    const section = node('details'), fields = node('div', '', 'social-compose');
    section.append(node('summary', 'Opponent preferences'), fields);
    fields.append(node('p', 'Private for this visit. These choices flag plans for discussion. They never hide decks or change the meetup.'));
    function select(title, key, options, rules = preferences) {
      const label = node('label', title), field = node('select');
      field.autocomplete = 'off';
      for (const [value, name] of options) {
        const option = node('option', name); option.value = String(value); field.append(option);
      }
      field.value = String(rules[key] ?? options[0][0]);
      field.addEventListener('change', () => {
        if (!current() || busy || !body.contains(field)) return;
        rules[key] = key === 'earliest' ? Number(field.value) : field.value;
        refresh();
      });
      label.append(field); fields.append(label);
    }
    select('Maximum disruption', 'maxDisruption', disruptionLimits);
    select('Earliest acceptable threat', 'earliest', turns.slice(1));
    select('Earlier threats', 'early', [['warn', 'Warn me'], ['avoid', 'Avoid']]);
    fields.append(node('small', 'Includes rare early wins. Ask about unknown estimates.'));
    select('Infinite combos', 'combos', [['allow', 'Allow'], ['avoid-easy', 'Avoid combo-focused decks'], ['avoid-all', 'Avoid all infinites']]);
    for (const [key, name] of Object.entries(types)) {
      select(name, key, [['tolerate', 'Tolerate'], ['enjoy', 'Enjoy'], ['avoid', 'Avoid']], preferences.disruption);
    }
    return section;
  }
  function compare() {
    draft = undefined;
    screen('table', 'Compare planned decks');
    const { own, others, unknown } = snapshot, fit = evaluate([]);
    const missing = unknown + Number(!own);
    const estimate = node('strong'), conflicts = node('p'), questions = node('p'), highlights = node('p'), updates = [];
    conflicts.setAttribute('role', 'status');
    questions.setAttribute('role', 'status');
    highlights.setAttribute('role', 'status');
    function update(result) {
      estimate.textContent = 'Table estimate · ' + result.label;
      // An empty viewer deck isolates preference conflicts from power gaps, even before sharing a plan.
      const outside = [], warnings = [], incomplete = [], welcomed = [];
      const enjoyed = Object.keys(types).filter(key => preferences.disruption[key] === 'enjoy');
      others.forEach((deck, i) => {
        const name = seat(i + 1) + ' · ' + deck.commander;
        if (!compareDecks({}, deck, preferences).eligible) outside.push(name);
        const matches = enjoyed.filter(key => deck.disruption.includes(key)).map(key => types[key]);
        if (matches.length) welcomed.push(name + ' (' + matches.join(', ') + ')');
        const topics = missingPreferenceDetails(deck, preferences);
        if (enjoyed.length && !deck.disruption.length && !topics.includes('disruption categories')) topics.push('disruption categories');
        if (topics.length) incomplete.push(name + ' (' + topics.join(', ') + ')');
        const turn = deck.earliest || deck.pace;
        if (preferences.early === 'warn' && turn && turn < preferences.earliest) warnings.push(name + ' (turn ' + turn + ')');
      });
      conflicts.hidden = !outside.length && !warnings.length;
      conflicts.textContent = [outside.length && 'Outside your preferences · ' + outside.join(', '),
        warnings.length && 'Earlier threats · ' + warnings.join(', ')].filter(Boolean).join('. ');
      questions.hidden = !incomplete.length;
      questions.textContent = incomplete.length ? 'Ask about missing details · ' + incomplete.join('. ') : '';
      highlights.hidden = !welcomed.length;
      highlights.textContent = welcomed.length ? 'Categories you enjoy · ' + welcomed.join('. ') : '';
      for (const refresh of updates) refresh(result);
    }
    body.append(estimate,
      node('p', 'Every pair counts. These are voluntary estimates for discussion. Seats and games stay unchanged.'),
      node('p', 'Plans not shared · ' + missing + (own ? '' : ' (including yours)')),
      opponentPreferences(() => { update(evaluate([])); refreshChoices?.(); }), conflicts, questions, highlights);
    update(fit);
    if (own) body.append(node('h4', 'Your plan · ' + own.commander), node('p', description(own)));
    if (snapshot.ownMinimum) body.append(node('p', 'Only you · Your private list suggests bracket ' + snapshot.ownMinimum
      + ' or higher. Other players see your declared bracket and may see a different table estimate.'));
    if (snapshot.ownLinked) body.append(node('p', linkExplanation(null, true)));
    body.append(button(own ? 'Edit my plan' : 'Add my plan', () => {
      draft = { deck: own ? structuredClone(own) : declaration(), minimum: snapshot.ownMinimum };
      editor();
    }, true));
    if (snapshot.ownLinked) body.append(button('Plan a different deck', () => {
      draft = { deck: declaration(), replaceLinked: true };
      editor();
    }));
    if (own) body.append(button('Withdraw my plan', withdraw));
    privatePanel = node('div', '', 'social-compose');
    body.append(privatePanel);
    privateChoices();
    others.forEach((deck, index) => body.append(node('h4', seat(index + 1) + ' · ' + deck.commander), node('p', description(deck))));
    const known = fit.pairs.filter(pair => (pair.a > 0 || own) && pair.b <= others.length);
    const missingPairs = fit.pairs.length - known.length;
    if (missingPairs) body.append(node('p', missingPairs === 1 ? '1 pairing needs a missing plan.' : missingPairs + ' pairings need missing plans.'));
    if (known.length) body.append(node('h4', 'Deck comparisons · ' + known.length));
    for (const pair of known.sort((a, b) => Number(a.eligible) - Number(b.eligible))) {
      const details = node('details'), first = seat(pair.a), second = seat(pair.b);
      const title = node('summary'), reasons = node('div');
      details.append(title, reasons);
      let comparison = pair;
      function renderPair() {
        title.textContent = first + ' and ' + second + ' · ' + comparison.label;
        reasons.replaceChildren();
        if (!details.open) return;
        for (const reason of comparison.reasons) reasons.append(node('p', viewerReason(reason).replace('Your deck', first)
          .replace('Their deck', second).replace('you ', first + ' ').replace('them ', second + ' ')));
      }
      renderPair();
      details.addEventListener('toggle', () => {
        if (body.contains(details) && details.open && !reasons.children.length) renderPair();
      });
      if (pair.a === 0) updates.push(result => {
        comparison = result.pairs.find(row => row.a === 0 && row.b === pair.b);
        renderPair();
      });
      body.append(details);
    }
    body.append(button('Refresh plans', () => load()));
  }
  function manage() {
    screen('mine', 'My planned decks');
    body.append(node('p', 'Only you can see this list. Earlier plans may no longer be visible at the meetup. You can still withdraw them.'));
    if (!snapshot.declarations.length) body.append(node('p', 'You have no saved plans.'));
    for (const row of snapshot.declarations) {
      const card = node('article', '', 'social-post');
      card.append(node('strong', row.deck.commander), node('small', reference(row)),
        node('p', description(row.deck)), button('Withdraw plan', () => withdraw(row)));
      body.append(card);
    }
    body.append(button('Refresh plans', () => load()));
  }
  function reference(row) {
    return 'Plan ' + row.postId.slice(-12).toUpperCase().match(/.{4}/g).join('-');
  }
  function editor() {
    screen('editor', 'Your planned deck');
    const { deck } = draft;
    const link = linkExplanation(draft.listSource, snapshot.ownLinked, draft.replaceLinked);
    if (draft.minimum) body.append(node('p', privateEstimate(draft)));
    if (link) body.append(node('p', link));
    const form = node('form', '', 'social-compose');
    const label = node('label', 'Commander'), input = node('input');
    input.value = deck.commander;
    input.autocomplete = 'off'; input.maxLength = 160; input.required = true;
    input.addEventListener('input', () => { if (body.contains(form)) deck.commander = input.value; });
    label.append(input);
    form.append(node('p', 'Give your own estimates. Leave any uncertain details unknown.'), label);
    function select(title, key, options) {
      const group = node('label', title), field = node('select');
      field.autocomplete = 'off';
      for (const [value, name] of options) {
        const option = node('option', name); option.value = String(value); field.append(option);
      }
      field.value = String(deck[key] ?? '');
      field.addEventListener('change', () => {
        if (!body.contains(form)) return;
        if ((key === 'disruptionLevel' || key === 'playstyle') && !field.value) delete deck[key];
        else deck[key] = typeof deck[key] === 'number' ? Number(field.value) : field.value;
      });
      group.append(field); form.append(group);
    }
    select('Commander bracket', 'bracket', numbers(5));
    select('Usual win threat', 'pace', turns);
    select('Earliest possible threat', 'earliest', turns);
    select('Consistency', 'consistency', Object.entries({ unknown: 'Unknown', low: 'Low', medium: 'Medium', high: 'High' }));
    select('Infinite combo plan', 'combo', Object.entries(combo));
    select('Playstyle', 'playstyle', [['', 'Unspecified'], ...Object.entries(playstyleLabels)]);
    select('Overall disruption', 'disruptionLevel', [['', 'Unspecified'], ...Object.entries(disruptionLevels)]);
    const group = node('fieldset');
    group.append(node('legend', 'Disruption · optional'));
    for (const [key, name] of Object.entries(types)) {
      const label = node('label', name, 'nearby-check'), field = node('input');
      field.type = 'checkbox'; field.checked = deck.disruption.includes(key);
      field.addEventListener('change', () => {
        if (!body.contains(form)) return;
        deck.disruption = Object.keys(types).filter(tag => tag === key ? field.checked : deck.disruption.includes(tag));
      });
      label.append(field); group.append(label);
    }
    const review = node('button', 'Review plan', 'primary-action');
    review.type = 'submit';
    form.append(group, review, button('Cancel', back));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!current() || busy || !body.contains(form)) return;
      deck.commander = input.value.normalize('NFC').trim();
      if (!summary(deck)) {
        status.textContent = deck.pace && deck.earliest > deck.pace ? 'Earliest threat cannot follow your usual turn.'
          : 'Use a plain commander name up to 80 characters without links. Check the estimates.';
        focusDraft();
        return;
      }
      screen('preview', 'Review your plan');
      if (draft.minimum) body.append(node('p', privateEstimate(draft)));
      body.append(node('h4', deck.commander), node('p', description(deck)), candidatePreview(draft), node('p', audience),
        node('p', link || 'This snapshot replaces your previous plan here. Later changes to My Decks won’t update it. You can withdraw it.'),
        button('Keep editing', editor), button(draft.replaceLinked ? 'Replace linked plan' : 'Share my plan', () => save(deck), true));
    });
    body.append(form);
  }
  function withdraw(row) {
    const deck = mine ? row.deck : snapshot.own;
    screen('withdraw', 'Withdraw this plan?');
    body.append(node('strong', deck.commander));
    if (mine) body.append(node('small', reference(row)));
    body.append(node('p', description(deck)), node('p', 'Your deck summary will be removed. This won’t change attendance or My Decks.'),
      button('Keep plan', back), button('Confirm withdrawal', () => save(null, row)));
  }
  async function save(deck, row, retry = false) {
    if (!current() || busy || !!pending !== retry) return;
    const source = row ?? snapshot;
    const change = retry ? undefined : { podId: row?.podId ?? podId, postId: row?.postId ?? postId,
      revision: source.revision, token: source.token, deck,
      ...(deck && draft?.replaceLinked ? { replaceLinked: true } : {}),
      ...(deck && draft?.copied && draft.listSource ? { listSource: draft.listSource } : {}) };
    busy = true;
    clear();
    status.textContent = 'Saving…';
    try {
      if (retry) await handle.retry();
      else await handle.update(change);
    } catch (error) {
      busy = false;
      if (!current()) return unavailable();
      pending = handle.hasUncertain();
      if (pending) {
        status.textContent = messages.UNKNOWN;
        body.append(button('Retry same change', () => save(undefined, undefined, true)),
          button('Leave without checking', () => { pending = false; onBack?.(); }));
      } else disconnected(error.message || messages.UNAVAILABLE);
      return;
    }
    busy = pending = false;
    if (!current()) return unavailable();
    await load('Plan updated.');
  }
  return { ready: load(), close, canClose, back, hasDrafts, focusDraft };
}
