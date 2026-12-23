import { validRating } from './deck-rating-values.mjs?v=1';
import { appendReferencePairs } from './deck-reference-pairs.mjs?v=1';
import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=10';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import { normalizePrivateDeckList, privateDeckListBytes } from './community-private-deck-values.mjs?v=2';
import { parseDeckTextExport } from './community-deck-text-export.mjs?v=2';
import { parseDeckCsv, deckCsvBytes } from './community-deck-csv.mjs?v=2';
import { inspectDeckList } from './deck-match.mjs?v=15';

const messages = {
  AUTH: 'Sign in to open your private lists.', STALE: 'Your account changed. Reopen your private lists.',
  BUSY: 'Finish the current action first.', INPUT: 'Check the list format and try again.',
  CONFLICT: 'The list changed or reached a limit. Check the saved version before trying again.',
  UNKNOWN: 'The change may have been saved. Retry the same action to check.',
  UNAVAILABLE: 'The private list could not be opened.',
};
const failure = key => Object.assign(new Error(messages[key]), { code: 'COMMUNITY_SOCIAL_' + key });
const id = value => typeof value === 'string' && /^deck_[A-Za-z0-9-]{1,80}$/.test(value);
const version = value => Number.isSafeInteger(value) && value >= 0;

export function createPrivateDeckListsRequest(options) {
  const transport = createPublicCardRequest(options, { route: '/api/community/social', prefix: 'COMMUNITY_SOCIAL', messages,
    otherDefinitive: ['COMMUNITY_SOCIAL_LIMIT'], resolveRetryConflict: true,
    projectResponse: (data, response) => response.headers.get('x-fivefold-rating') === '1'
      ? { ...data, ratingAvailable: true } : data });
  return { close: transport.close, open() {
    const { call, ...handle } = transport.open();
    function revisionRead(operation, input) {
      if (!exact(input, ['deckId', 'revision']) || !id(input.deckId) || !version(input.revision) || !input.revision) throw failure('INPUT');
      const { deckId, revision } = input, marking = operation === 'deck-observation';
      const date = n => version(n) && n > 0 && n <= 8640000000000000;
      return call(operation, { deckId, revision }, data => {
        if (operation === 'deck-rating') {
          if (!exact(data, ['deckId', 'revision', 'rating']) || data.deckId !== deckId
            || data.revision !== revision || !validRating(data.rating)) throw failure('UNAVAILABLE');
          return;
        }
        if (!exact(data, ['deckId', 'revision', ...(marking ? ['observedAt'] : ['games', 'hasMore'])])
          || data.deckId !== deckId || data.revision !== revision) throw failure('UNAVAILABLE');
        if (marking) {
          if (!date(data.observedAt)) throw failure('UNAVAILABLE');
          return;
        }
        if (!Array.isArray(data.games) || data.games.length > 20 || typeof data.hasMore !== 'boolean'
          || !data.games.every(game => exact(game, ['gameId', 'startedAt', 'completedAt', 'outcome'])
            && typeof game.gameId === 'string' && /^game_[A-Za-z0-9-]{1,80}$/.test(game.gameId)
            && date(game.startedAt) && date(game.completedAt) && game.completedAt > game.startedAt
            && ['win', 'tie', 'loss', 'shared-win'].includes(game.outcome))
          || new Set(data.games.map(game => game.gameId)).size !== data.games.length) throw failure('UNAVAILABLE');
      });
    }
    return { ...handle,
      rating: input => revisionRead('deck-rating', input),
      observe: input => revisionRead('deck-observation', input),
      results: input => revisionRead('deck-results', input),
      read(body, watch) {
        if (!exact(body, ['deckId']) || !id(body.deckId) || !watch?.signal || typeof watch.retire !== 'function') throw failure('INPUT');
        const { deckId } = body;
        return call('deck-list', body, data => {
          if (!exact(data, ['deckId', 'revision', 'text']) || data.deckId !== deckId || !version(data.revision)
            || data.text !== null && (!data.revision || normalizePrivateDeckList(data.text) !== data.text)) throw failure('UNAVAILABLE');
        }, false, { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
      },
      set(body) {
        const save = body?.action === 'save';
        if (!exact(body, ['deckId', 'revision', 'action', ...(save ? ['text'] : [])]) || !id(body.deckId)
          || !version(body.revision) || !save && body.action !== 'clear') throw failure('INPUT');
        const { deckId, revision, action } = body;
        const input = { deckId, revision, action };
        if (save) {
          try { input.text = normalizePrivateDeckList(body.text); } catch { throw failure('INPUT'); }
        }
        return call('set-deck-list', input, data => {
          if (!exact(data, ['deckId', 'revision']) || data.deckId !== deckId || !version(data.revision)
            || ![revision, revision + 1].includes(data.revision) || save && !data.revision) throw failure('UNAVAILABLE');
        }, true);
      },
    };
  } };
}

async function inspect(text) {
  const canonical = normalizePrivateDeckList(text);
  const index = await import('./deck-match-index.mjs?v=1').catch(() => null);
  const report = inspectDeckList(canonical, index?.cards, index?.spellbook);
  if (report.skipped || index && !report.matched) throw new Error('No reliable card matches. Check names and list format.');
  return { canonical, report, date: index?.date };
}

// Rounded simulation percentages cannot distinguish zero from very rare setups.
const simulatedPercent = value => value ? value + '%' : 'less than 1%';

export function ratingSummary(rating) {
  if (!rating?.explanation) return '';
  const { votes, support, mana4, eligibleTutors } = rating.explanation;
  const high = Math.max(...votes), low = Math.min(...votes);
  const strengths = [
    'Cards on the Game Changers list contribute strongly to this score',
    'Your mana base scores well',
    'Your deck has strong support for finding specific cards',
    'The model sees a clear path to winning',
    'Your spells tend to cost less mana',
  ];
  const limits = [
    'cards on the Game Changers list contribute little to this score',
    'your mana base is a weak point in this estimate',
    'the model found relatively few cards that search for spells',
    'the model is less certain about how your deck can win',
    'your spells tend to cost more mana',
  ];
  const mana = 'The deck had at least five mana on turn 4 in ' + simulatedPercent(mana4) + ' of simulations.';
  const theme = 'The model found ' + support + ' cards that fit your commander’s themes.';
  const lines = [];
  if (high >= 4) {
    const best = [1, 4, 2, 3, 0].find(i => votes[i] === high);
    const weak = [4, 1, 3, 2, 0].find(i => votes[i] === low);
    lines.push(strengths[best] + (low <= 2 ? ', but ' + limits[weak] : '') + '.');
  } else {
    lines.push(support >= 6 ? theme : mana);
  }
  if (rating.modeled && eligibleTutors) {
    const count = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'][eligibleTutors] || eligibleTutors;
    lines.push(count + (eligibleTutors === 1 ? ' card' : ' cards') + ' can search for a piece of ' +
      (rating.modeled === 1 ? 'the combo we tested.' : 'at least one combo we tested.'));
  } else if (rating.modeled) {
    lines.push('By turn 8, ' + simulatedPercent(rating.by8) +
      ' of simulations had the cards and mana for at least one tested pair.');
  } else if (high >= 4) {
    lines.push(support >= 6 ? theme : mana);
  }
  return lines.join(' ');
}

export function mountPrivateDeckLists({ root, handle, isCurrent = () => true, onBack, onUnavailable, decks, gameNotes }) {
  const doc = root.ownerDocument, choices = new Map();
  for (const { deckId, name, commanderName, archived } of decks) {
    if (!archived && id(deckId)) choices.set(deckId, [name, commanderName].filter(value =>
      typeof value === 'string' && value.trim()).join(' / ') || 'Unnamed deck');
  }
  const panel = node('section', '', 'community-social'), body = node('div', '', 'community-social');
  const status = node('p', '', 'social-status');
  status.setAttribute('role', 'status');
  panel.append(status, body);
  root.append(panel);
  let closed = false, pending = false, writing = false, selected, draft, watch, timer, generation = 0, cancel;
  const current = () => !closed && isCurrent() && handle.isCurrent();
  function node(tag, text, style) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  function button(text, action, style = 'secondary-action') {
    const el = node('button', text, style);
    el.type = 'button';
    el.addEventListener('click', () => {
      if (current() && !writing && !el.disabled && root.contains(el)) action();
    });
    return el;
  }
  function actions(...elements) {
    const row = node('div', '', 'social-actions');
    row.append(...elements);
    return row;
  }
  function reset() {
    clearTimeout(timer);
    generation++;
    const old = watch;
    cancel = watch = undefined;
    old?.abort();
    body.replaceChildren();
  }
  function close() {
    if (closed) return;
    closed = true;
    reset();
    draft = selected = undefined;
    choices.clear();
    handle.close();
    panel.remove();
  }
  function unavailable() {
    if (closed) return;
    close();
    if (isCurrent()) onUnavailable?.();
  }
  function canClose() {
    if (writing) status.textContent = 'Wait for the change to finish.';
    else if (pending) status.textContent = messages.UNKNOWN;
    else if (draft) status.textContent = 'Save or discard your edits before leaving.';
    else return true;
    status.tabIndex = -1;
    status.focus();
    return false;
  }
  function back() {
    if (!current()) unavailable();
    else if (cancel) cancel();
    else if (canClose()) {
      if (selected) picker();
      else onBack?.();
    }
    return true;
  }
  function picker() {
    reset();
    selected = undefined;
    status.textContent = '';
    body.append(node('p', 'Only you can read these lists. Draft checks run on this device. Saved lists stay in your account and may receive a private server estimate. Nothing is posted or shared.'));
    if (!choices.size) {
      body.append(node('p', 'Add an active deck in My Decks first.'));
      return;
    }
    const label = node('label', 'My Decks', 'select-field'), select = node('select');
    select.autocomplete = 'off';
    for (const [deckId, name] of choices) {
      const option = node('option', name);
      option.value = deckId;
      select.append(option);
    }
    select.value = choices.keys().next().value;
    label.append(select);
    body.append(label, button('Open list', () => {
      if (!choices.has(select.value)) return;
      selected = select.value;
      void load();
    }, 'primary-action'));
  }
  function discard() {
    return button('Discard edits', () => { draft = undefined; void load(); }, 'text-action');
  }
  function disconnected(message) {
    reset();
    status.textContent = message;
    body.append(button('Check saved version', () => load()));
    if (draft) body.append(discard());
  }
  async function load(notice = '') {
    reset();
    status.textContent = 'Checking saved list…';
    const controller = new AbortController();
    watch = controller;
    function retire() {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      disconnected('The list changed or disconnected. Check the saved version to continue.');
    }
    try {
      const saved = await handle.read({ deckId: selected }, { signal: controller.signal, retire });
      if (controller !== watch) return;
      if (!current()) return unavailable();
      status.textContent = notice;
      if (draft && draft.revision !== saved.revision && draft.text !== saved.text) {
        body.append(node('h4', choices.get(selected)), node('p', 'Another version was saved. Compare before replacing it.'),
          node('strong', 'Saved version'), node('p', saved.text || 'Empty list', 'pod-group-text'),
          node('strong', 'Your unsaved edits'), node('p', draft.text || 'Empty draft', 'pod-group-text'),
          actions(button('Edit my draft', () => editor(saved)), discard()));
      } else editor(saved);
    } catch (error) {
      if (controller !== watch) return;
      if (!current()) return unavailable();
      disconnected(error.message || messages.UNAVAILABLE);
    }
  }
  async function write(input) {
    if (!current() || writing || pending && input) return;
    writing = true;
    reset();
    status.textContent = 'Saving…';
    try {
      if (pending) await handle.retry();
      else await handle.set(input);
    } catch (error) {
      writing = false;
      if (!current()) return unavailable();
      pending = handle.hasUncertain();
      if (!pending) return disconnected(error.message || messages.UNAVAILABLE);
      status.textContent = messages.UNKNOWN;
      body.append(actions(button('Retry same action', () => write()), button('Leave without checking', () => {
        close();
        onBack?.();
      }, 'text-action')));
      return;
    }
    writing = pending = false;
    draft = undefined;
    if (!current()) return unavailable();
    gameNotes?.clear(selected);
    await load('Change saved.');
  }
  function showReport(result, { report, date }) {
    const { matched, lands, count, average, hits, signals, opening } = report;
    result.replaceChildren(node('strong', count + (count === 1 ? ' card' : ' cards')));
    if (matched === undefined) result.append(node('p', 'Local card index unavailable. Only formatting and basic hints were checked.'));
    else {
      result.append(node('p', 'Matched ' + matched + ' of ' + count + ' · MTGJSON ' + date),
        node('p', lands + ' front-face lands' + (average === null ? '' : ' · Average nonland mana value ' + average)));
      if (matched < count) result.append(node('p', 'Some names were not recognized. Stats cover matched cards only.'));
      if (signals.cards.length) result.append(node('p', 'Game Changer hints · ' + signals.cards.join(', ')));
      if (opening) {
        const odds = opening.probabilities.slice(2, 5).reduce((a, b) => a + b, 0);
        result.append(node('p', 'Opening seven · ' + (100 * odds).toFixed(1) +
          '% chance of 2–4 front-face lands before mulligans. Assumes a random shuffle.'));
      }
    }
    if (report.landDraws?.length) {
      const odds = node('details'), table = node('table'), heading = node('tr');
      const percent = chance => (100 * chance).toFixed(1) + '%';
      for (const label of ['Turn', 'Keep', 'Redraw']) heading.append(node('th', label));
      table.append(heading);
      for (const { turn, keep, redraw } of report.landDraws) {
        const row = node('tr');
        row.append(node('th', String(turn)), node('td', percent(keep)), node('td', percent(redraw)));
        table.append(row);
      }
      odds.append(node('summary', 'Land drops through turn six'),
        node('p', 'Chance of making every land drop through each turn. Start with seven cards and draw one before each drop.'),
        node('p', 'Keep always uses the first seven. Redraw keeps the first hand if it has 2–4 lands. Otherwise, reshuffle the full library once and keep a fresh seven.'),
        table, node('small', 'Illustration using front-face lands only. Ignores mana colors, tapped lands, acceleration and extra draws. It does not rate power or predict wins.'));
      result.append(odds);
    }
    if (report.pactWarning) result.append(node('p', report.pactWarning));
    appendReferencePairs(result, node, report.references);
    if (report.pairDraws?.length) {
      const odds = node('details');
      const byTurn = chances => node('p', chances.map(({ turn, probability }) =>
        'By turn ' + turn + ' · ' + (100 * probability).toFixed(1) + '%').join(' / '));
      odds.append(node('summary', 'How often could I draw the combo pieces?'),
        node('p', 'Natural draws assume seven opening cards and one draw each turn. Counts commanders as available. Only the labeled scenarios include a redraw or tutors.'));
      if (report.references) odds.append(node('p', 'These draw chances cover only the built-in pairs listed below. Other reference matches are excluded.'));
      if (report.anyPairDraws?.length) {
        odds.append(node('strong', 'At least one recognized pair'), byTurn(report.anyPairDraws),
          node('p', 'Exact chance of drawing all remaining pieces for at least one pair. Shared cards count once. Percentages are rounded.'));
      }
      for (const { pair, needed, chances } of report.pairDraws) {
        odds.append(node('strong', pair.join(' + ')),
          node('p', needed === 2 ? 'Draw both pieces' : needed === 1 ? 'Draw the other piece' : 'Both in the command zone'),
          byTurn(chances));
      }
      function showLandOdds(rows) {
        for (const { turn, probability, redraw } of rows) {
          odds.append(node('p', 'Turn ' + turn + ' · Keep ' + (100 * probability).toFixed(2) + '% · Redraw ' + (100 * redraw).toFixed(2) + '%'));
        }
      }
      if (report.pairLandDraws?.length) {
        odds.append(node('strong', 'Pair plus every land drop'),
          node('p', 'Count hands with a recognized pair available and a front-face land for every turn so far.'),
          node('p', 'Keep uses your first seven. Redraw keeps hands with 2–4 lands. Otherwise, shuffle back once and keep a fresh seven, even if the first hand had combo pieces.'));
        showLandOdds(report.pairLandDraws);
        odds.append(node('small', 'Turn six requires more lands, so the chance can drop. This does not check mana colors, tapped lands or whether you can cast the pair.'));
      }
      if (report.tutorDraws) {
        const { tutors, chances, landDrops } = report.tutorDraws;
        odds.append(node('strong', 'What if each tutor found one missing piece?'),
          node('p', 'Chance of drawing enough pieces and tutors for at least one recognized pair. Includes natural draws.'),
          byTurn(chances), node('p', 'Counted here · ' + tutors.join(', ')),
          node('small', 'Only four unrestricted tutors are supported. Assumes each drawn tutor resolves, regardless of mana or other costs.'));
        if (landDrops) {
          odds.append(node('strong', 'With tutors and every land drop'),
            node('p', 'Same keep and redraw rules as above. Drawing enough lands still doesn’t mean you can cast the tutors.'));
          showLandOdds(landDrops);
        }
      }
      odds.append(node('small', 'Draw odds ignore mana, timing and opponents. They cannot predict a win or its timing.'));
      result.append(odds);
    }
    if (hits.length) {
      const details = node('details');
      details.append(node('summary', 'Card roles and possible combos'));
      for (const [label, names] of hits) details.append(node('p', label + ' · ' + names.join(', ')));
      result.append(details);
    }
    result.append(node('small', 'Hints may miss cards or combos. They do not establish legality, bracket, power or win speed.'));
  }
  function compareLists(target, before, after, label) {
    if (!before?.trim()) return;
    let previous;
    try { previous = normalizePrivateDeckList(before); }
    catch {
      target.append(node('p', 'The current draft has invalid lines. Review the full replacement below.'));
      return;
    }
    // Keep distinct printings and unknown names visible. A move between
    // Commander and Deck counts once in each section, even for the same card.
    const changes = new Map();
    for (const [list, sign] of [[previous, -1], [after, 1]]) {
      let section = 'Deck';
      for (const line of list.split('\n')) {
        if (line === 'Commander' || line === 'Deck') { section = line; continue; }
        const split = line.indexOf(' '), name = line.slice(split + 1);
        const id = section + '\n' + name.normalize('NFC').toLowerCase();
        const row = changes.get(id) ?? { section, name, count: 0 };
        row.count += sign * Number(line.slice(0, split));
        changes.set(id, row);
      }
    }
    const added = [], removed = [];
    let plus = 0, minus = 0;
    for (const { section, name, count } of changes.values()) {
      if (!count) continue;
      const line = (section === 'Commander' ? 'Commander · ' : '') + Math.abs(count) + ' ' + name;
      if (count > 0) { plus += count; added.push(line); }
      else { minus -= count; removed.push(line); }
    }
    if (!plus && !minus) {
      target.append(node('p', label + ' · Same quantities and names in each section.'));
      return;
    }
    const details = node('details');
    details.append(node('summary', label + ' · ' + plus + ' added · ' + minus + ' removed'),
      node('p', 'Compares names as entered. Moving a card between sections counts as removing and adding it.'));
    for (const [heading, entries] of [['Removed', removed], ['Added', added]]) {
      if (!entries.length) continue;
      const lines = node('p', entries.join('\n'), 'pod-group-text');
      details.append(node('strong', heading), lines);
    }
    target.append(details);
  }
  function historyPanel(deckId, revision) {
    const panel = node('details'), content = node('div'), message = node('p');
    message.setAttribute('role', 'status');
    panel.append(node('summary', 'Games with this deck'), node('p',
      'Results are linked to your saved deck. Only you can confirm which list you played. Notes use this browser tab’s session storage. Saving a new list clears them. They never affect matching.'),
      message, content);
    const valid = () => current() && root.contains(panel) && selected === deckId;
    const when = ms => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const labels = { win: 'Win', loss: 'Loss', tie: 'Tie', 'shared-win': 'Shared win' };
    const failed = 'Could not update notes. Check browser storage and try again.';
    async function request(mark) {
      content.replaceChildren();
      message.textContent = 'Checking the saved list…';
      try {
        const data = await (mark ? handle.observe : handle.results)({ deckId, revision });
        if (!valid()) return;
        if (mark) {
          message.textContent = gameNotes.mark(deckId, revision, data.observedAt)
            ? 'Marked revision ' + revision + '. After saving a game with this deck, check recent results here.' : failed;
          draw();
        } else {
          message.textContent = '';
          draw(data);
        }
      } catch {
        if (!valid()) return;
        message.textContent = 'Could not check this revision. Reopen the saved list and try again.';
        draw();
      }
    }
    function draw(data) {
      const { observedAt, gameIds } = gameNotes.read(deckId, revision);
      content.replaceChildren();
      if (observedAt) content.append(node('p', 'Revision ' + revision + ' marked ' + when(observedAt)));
      content.append(node('small', 'Mark before playing. You can confirm games started afterward and completed within 24 hours. Marking again restarts the window for unconfirmed games.'),
        actions(button(observedAt ? 'Restart window' : 'Mark before play', () => request(true)),
          button('Check recent results', () => request(false))));
      if (observedAt || gameIds.length) content.append(button('Clear notes for this deck', () => {
        message.textContent = gameNotes.clear(deckId) ? 'Notes cleared. Game history stays unchanged.' : failed;
        draw();
      }, 'text-action'));
      if (!data) return;
      content.append(node('p', data.games.length ? 'Saved results · newest first' : 'No verified results for this deck in the recent records checked.'));
      if (data.hasMore) content.append(node('small', 'Checked the latest 20 game records across your decks. Older records are excluded.'));
      let count = 0;
      for (const game of data.games) {
        const confirmed = gameIds.includes(game.gameId);
        if (confirmed) count++;
        const row = node('div');
        row.append(node('strong', labels[game.outcome] + ' · ' + when(game.startedAt)),
          node('p', confirmed ? 'You confirmed revision ' + revision : 'List version unknown'));
        if (confirmed || observedAt && game.startedAt > observedAt && game.completedAt <= observedAt + 86400000) {
          row.append(button(confirmed ? 'Undo confirmation' : 'I played revision ' + revision, () => {
            message.textContent = gameNotes.confirm(deckId, revision, game, !confirmed)
              ? confirmed ? 'Confirmation removed.' : 'Saved in this tab.' : failed;
            draw(data);
          }, 'text-action'));
        }
        content.append(row);
      }
      if (count) content.append(node('p', count + ' confirmed here. Results reflect the players and opponents too. These results do not affect the deck estimate.'));
    }
    draw();
    return panel;
  }
  function ratingDetails(rating) {
    const { explanation, modeled, by5, by8, engine } = rating;
    const { votes, mana4, support, eligibleTutors, disruption, pairs, points } = explanation;
    const labels = ['Game Changers', 'Mana base', 'Nonland tutor density', 'Win-line confidence', 'Mana efficiency (lower average cost scores higher)'];
    const factors = ['Deck structure', 'Acceleration', 'Combo access', 'Commander support', 'Strategy'];
    const maximum = [70, 10, 10, 5, 5];
    const details = node('details', '', 'rating-details');
    const content = node('div', '', 'rating-evidence');
    details.append(node('summary', 'Why this rating?'), content);
    content.append(node('p', ratingSummary(rating), 'rating-summary'));
    function breakdown(names, values) {
      const list = node('dl');
      names.forEach((name, i) => list.append(node('dt', name), node('dd', values[i])));
      return list;
    }
    const high = Math.max(...votes), low = Math.min(...votes);
    const grade = n => labels.filter((_, i) => votes[i] === n).join(', ') + ' ' + n + '/5';
    if (high !== low) {
      content.append(breakdown(['Strongest grade', 'Lowest grade'], [grade(high), grade(low)]));
    } else content.append(node('p', 'All five structure grades are ' + high + '/5.'));
    content.append(node('strong', 'Power points'),
      breakdown(factors, points.map((value, i) => Math.round(value * 10) / 10 + '/' + maximum[i])),
      node('small', 'Figures are rounded. Structure grades include ' +
        labels.map((label, i) => label.toLowerCase() + ' ' + votes[i] + '/5').join(', ') + '.'),
      node('small', 'Cards matching commander themes ' + support),
      node('strong', 'Speed in simulations'),
      node('p', 'Five or more mana on turn 4 in ' + simulatedPercent(mana4) + ' of runs.'));
    if (modeled) {
      content.append(node('p', 'The deck had the cards and mana for at least one tested pair by turn 5 in ' + simulatedPercent(by5) + ' of runs and by turn 8 in ' + simulatedPercent(by8) + '.'),
        node('small', 'Having both cards does not guarantee a win. Extra steps may be needed. Simulations assume no opponents respond. Percentages are rounded.'),
        node('strong', 'Modeled pairs ' + modeled + (modeled > pairs.length ? ' (first three shown)' : '')));
      for (const pair of pairs) content.append(node('p', pair.join(' + ')));
      content.append(node('small', 'Eligible tutors ' + eligibleTutors + ' · Can search for a combo piece.'));
    } else content.append(node('p', 'No combos modeled. Combo speed is unknown. Other ways to win may be missed.'));
    content.append(node('strong', 'Interaction is rated separately'),
      node('small', 'These card text counts are separate from the interaction grade.'),
      breakdown(['Counterspells', 'Spot removal', 'Sweepers', 'Denial'], disruption.map(String)),
      node('small', 'Counts can overlap or miss effects. Interaction adds no direct power points. Model ' + engine + '.'));
    return details;
  }
  function editor({ deckId, text, revision, ratingAvailable }) {
    const estimate = node('div');
    estimate.hidden = true;
    estimate.setAttribute('aria-live', 'polite');
    let savedRating, reviewingFile = false;
    function renderEstimate() {
      estimate.replaceChildren();
      estimate.hidden = true;
      if (!savedRating || reviewingFile || field.value !== text) return;
      const { reason, power, interaction, confidence, modeled, by5, by8 } = savedRating;
      const guidance = {
        commander: 'Your list is saved. Check that your commander cards are under “Commander” and the other cards are under “Deck”.',
        size: 'A Commander estimate needs 100 cards including the commander.',
        unknown: 'Some cards could not be identified for this estimate.',
        unsupported: 'No estimate available. Check commander eligibility, deck colors and duplicate cards.',
      };
      const card = node('section', '', 'social-friend');
      card.append(node('strong', 'Experimental rating · Only you'));
      if (reason) card.append(node('small', guidance[reason]));
      else {
        card.append(node('p', 'Power ' + power + '/100 · Interaction ' + interaction + '/5'),
          node('small', (confidence === 'limited' ? 'Limited' : 'Partial') + ' confidence. Does not affect matchmaking.'));
        if (savedRating.explanation) {
          if (!modeled) card.append(node('small', 'Combo speed unknown.'));
          card.append(ratingDetails(savedRating));
        } else if (modeled) card.append(node('small', 'The deck had the cards and mana for a tested pair by turn 5 in ' + simulatedPercent(by5) +
          ' of simulations and by turn 8 in ' + simulatedPercent(by8) + '. These rounded estimates assume no opponents respond and do not predict wins.'));
        else card.append(node('small', 'No combos modeled. Combo speed is unknown.'));
      }
      estimate.append(card);
      estimate.hidden = false;
    }
    async function loadEstimate() {
      const source = watch;
      try {
        const data = await handle.rating({ deckId, revision });
        if (source !== watch || !body.contains(estimate)) return;
        if (!current()) return unavailable();
        if (data.deckId !== deckId || data.revision !== revision) return;
        savedRating = data.rating;
        renderEstimate();
      } catch {
        if (source === watch && !current()) unavailable();
      }
    }
    const field = node('textarea'), label = node('label', 'Private list', 'select-field');
    field.rows = 8; field.autocomplete = 'off'; field.spellcheck = false;
    field.placeholder = '1 Sol Ring\n36 Forest';
    field.value = draft?.text ?? text ?? '';
    label.append(field);
    const files = node('input'), fileLabel = node('label', 'Load text or CSV file', 'select-field');
    files.type = 'file'; files.accept = '.txt,.dec,.csv,text/plain,text/csv'; fileLabel.append(files);
    const info = node('p'), preview = node('div'), result = node('div', '', 'community-social'), controls = actions();
    info.setAttribute('role', 'status');
    const save = button('Save list', () => write({ deckId, revision, action: 'save', text: checked }), 'primary-action');
    const undo = discard();
    let checked;
    function buttons() {
      cancel = undefined;
      controls.replaceChildren(save, undo);
      if (text !== null) controls.append(button('Clear saved list', () => {
        cancel = buttons;
        const keep = button('Cancel', buttons);
        controls.replaceChildren(node('p', 'Clear the saved card list and any edits? The deck stays in My Decks.'),
          keep, button('Confirm clear', () => write({ deckId, revision, action: 'clear' })));
        keep.focus();
      }, 'text-action'));
    }
    function updateDraft() {
      draft = field.value === (text ?? '') ? undefined : { revision, text: field.value };
      undo.hidden = !draft;
      renderEstimate();
    }
    function start() {
      clearTimeout(timer);
      reviewingFile = false;
      if (cancel) buttons();
      preview.replaceChildren();
      estimate.replaceChildren();
      estimate.hidden = true;
      save.disabled = true;
      checked = undefined;
      return ++generation;
    }
    function show(analysis) {
      checked = analysis.canonical;
      save.disabled = checked === text;
      info.textContent = save.disabled ? 'Matches the saved version.' : 'Ready to save privately.';
      if (!save.disabled) compareLists(preview, text, checked, 'Since last save');
      showReport(result, analysis);
      if (text && field.value === text && gameNotes) result.append(historyPanel(deckId, revision));
    }
    function reviewImport(ticket, analysis, parsed, csv, source) {
      cancel = () => { analyze(); source.focus(); };
      function apply() {
        if (ticket !== generation) return;
        start();
        field.value = analysis.canonical;
        updateDraft();
        show(analysis);
      }
      info.textContent = csv ? 'Review CSV import' : 'Review text import';
      const converted = node('textarea'), convertedLabel = node('label', 'Converted list', 'select-field');
      converted.readOnly = true;
      converted.rows = 8;
      converted.value = analysis.canonical;
      convertedLabel.append(converted);
      const { count, matched } = analysis.report;
      const metadata = csv ? ' · ' + parsed.ignoredColumns +
        (parsed.ignoredColumns === 1 ? ' metadata column ignored' : ' metadata columns ignored') : '';
      preview.append(node('p', count + (count === 1 ? ' card' : ' cards') + metadata));
      if (matched == null) preview.append(node('p', 'Card names could not be checked offline.'));
      else if (count !== matched) preview.append(node('p', 'Unrecognized cards · ' + (count - matched) + '. Check names before saving.'));
      if (parsed?.annotatedRows) {
        preview.append(node('p', 'Export details removed from ' + parsed.annotatedRows +
          (parsed.annotatedRows === 1 ? ' line.' : ' lines.') + ' Check the commander and card names.'));
      }
      if (source === files) compareLists(preview, field.value, analysis.canonical, 'Compared with current list');
      else compareLists(preview, text, analysis.canonical, 'Since last save');
      preview.append(convertedLabel, node('p', 'Using this list replaces your draft, including unsaved edits. Nothing uploads until you choose Save list.'));
      controls.replaceChildren(button('Use imported list', apply), button('Cancel', cancel));
      converted.focus();
    }
    function analyze(warning = '') {
      if (!current() || !body.contains(field)) return;
      const ticket = start();
      updateDraft();
      result.replaceChildren();
      info.textContent = warning || (field.value.trim() ? 'Checking cards…' : 'Enter one quantity and card name per line.');
      if (field.value.trim()) timer = setTimeout(async () => {
        try {
          const parsed = field.value === text ? null : parseDeckTextExport(field.value);
          const analysis = await inspect(parsed?.text ?? field.value);
          if (parsed && current() && ticket === generation) {
            info.textContent = warning || 'Review the pasted export before saving.';
            preview.append(button('Review pasted export', () => {
              if (ticket !== generation) return;
              preview.replaceChildren();
              reviewImport(ticket, analysis, parsed, false, field);
            }));
            return;
          }
          if (current() && ticket === generation) {
            show(analysis);
            if (warning) info.textContent = warning;
          }
        } catch (error) {
          if (current() && ticket === generation) info.textContent = warning || error.message;
        }
      }, 250);
    }
    field.addEventListener('input', () => analyze());
    files.addEventListener('change', async () => {
      if (!current() || !body.contains(files)) return;
      const file = files.files?.[0];
      if (!file) return;
      files.value = '';
      const ticket = start();
      result.replaceChildren();
      reviewingFile = true;
      info.textContent = 'Checking file…';
      const csv = /\.csv$/i.test(file.name);
      cancel = () => { analyze(); files.focus(); };
      controls.replaceChildren(button('Cancel', cancel));
      try {
        if (csv ? file.size > deckCsvBytes : !/\.(txt|dec)$/i.test(file.name) || file.size > privateDeckListBytes) throw new Error();
        const content = await file.text();
        if (!current() || ticket !== generation) return;
        const parsed = csv ? parseDeckCsv(content) : parseDeckTextExport(content);
        const analysis = await inspect(parsed?.text ?? content);
        if (!current() || ticket !== generation) return;
        reviewImport(ticket, analysis, parsed, csv, files);
      } catch {
        if (!current() || ticket !== generation) return;
        analyze(csv ? 'File not loaded. Check the CSV headers, quantities, card names and board values. Your list is unchanged.'
          : 'File not loaded. Use plain text up to 16 KB with one quantity and card name per line. Your list is unchanged.');
      }
    });
    body.replaceChildren(node('h4', choices.get(deckId)), node('small', 'Saved revision ' + revision), estimate,
      node('p', 'Use one card per line, such as 1 Sol Ring. Text exports with set codes and collector numbers work too. Links are unsupported.'),
      node('p', ratingAvailable
        ? 'You can save without headings. For a rating, put “Commander” on its own line before your commander cards and “Deck” before the rest.'
        : 'Commander and Deck headings are optional.'),
      label, fileLabel,
      node('small', 'TXT or DEC up to 16 KB. CSV up to ' + Math.floor(deckCsvBytes / 1024) +
        ' KB needs Quantity and Name headers. Board and Commander are optional. Review before replacing your draft.'),
      info, preview, controls, result);
    buttons();
    analyze();
    if (text && ratingAvailable && handle.rating) void loadEstimate();
  }
  const ready = (async () => {
    try {
      if (!await handle.opened || !current()) return unavailable();
      picker();
    } catch { unavailable(); }
  })();
  return { ready, close, canClose, back };
}
