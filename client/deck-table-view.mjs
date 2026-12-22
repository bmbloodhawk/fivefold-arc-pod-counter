import { playstyleLabels, disruptionLevels, disruptionLimits, playerSkillLabels } from './nearby-matching.mjs?v=7';
import { coordinatedTableFit, tableFit } from './deck-fit.mjs?v=12';

const turns = Array.from({ length: 20 }, (_, index) => [index + 1, 'Turn ' + (index + 1)]);
const levels = Array.from({ length: 5 }, (_, index) => [index + 1, String(index + 1)]);
const categories = [['chaos', 'Chaos'], ['control', 'Control'], ['stax', 'Stax'], ['resource-denial', 'Resource denial']];
const unknown = ['', 'Unknown'];
const seatName = index => 'Seat ' + (index + 1);

function summary(deck) {
  return [playstyleLabels[deck.playstyle], deck.bracket && 'Bracket ' + deck.bracket, deck.pace && 'Usually turn ' + deck.pace,
    deck.earliest && 'Earliest turn ' + deck.earliest, deck.consistency && deck.consistency + ' consistency']
    .filter(Boolean).join(' · ') || 'No timing or bracket yet';
}

// A scratchpad for a conversation at the table. No profile, saved deck,
// game session or storage handle is needed to mount it.
export function mountDeckTable({ root, onBack, openDeclarations, isCurrent = () => true }) {
  const doc = root.ownerDocument;
  const seats = Array.from({ length: 6 }, () => ({ deck: {}, alternatives: [], preferences: { disruption: {} } }));
  let declarations;
  let count = 4, closed = false, atHome = true;
  function node(tag, text, className) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  const panel = node('section', '', 'nearby-view');
  root.append(panel);
  const help = text => node('p', text, 'nearby-help');
  function button(text, action, primary = false) {
    const el = node('button', text, primary ? 'primary-action' : 'secondary-action');
    el.type = 'button';
    el.addEventListener('click', () => { if (!closed) action(); });
    return el;
  }
  function select(label, choices, value, apply) {
    const field = node('label', label, 'select-field'), control = node('select');
    control.autocomplete = 'off';
    for (const [key, title] of choices) {
      const option = node('option', title);
      option.value = String(key);
      control.append(option);
    }
    control.value = String(value ?? choices[0][0]);
    control.addEventListener('change', () => apply(choices.find(([key]) => String(key) === control.value)[0], control));
    field.append(control);
    return field;
  }
  function section(title) {
    const details = node('details');
    details.append(node('summary', title));
    return details;
  }
  function show(title, home = false) {
    atHome = home;
    const heading = node('h3', title);
    heading.tabIndex = -1;
    panel.replaceChildren(button(home ? 'Back to Community' : 'Back to seats', back), heading);
    heading.focus();
    panel.scrollIntoView?.({ block: 'start' });
  }
  function manage() {
    if (closed || declarations || !atHome || !isCurrent()) return;
    const owner = {};
    declarations = owner;
    panel.hidden = true;
    const current = () => !closed && declarations === owner && isCurrent();
    const restore = () => {
      if (!current()) return;
      declarations = undefined;
      owner.view?.close();
      panel.hidden = false;
      overview();
    };
    const unavailable = () => {
      if (!current()) return;
      restore();
      panel.append(help('Your planned decks are unavailable. Try again later.'));
    };
    try { owner.view = openDeclarations({ root, isCurrent: current, onBack: restore, onUnavailable: unavailable }); }
    catch { unavailable(); }
  }
  function overview() {
    show('Compare decks at the table', true);
    panel.append(help('Use the players’ estimates. Nothing is sent or saved. Leaving this tool clears the table.'),
      select('Players', levels.map(([n]) => [n + 1, String(n + 1)]), count, value => { count = value; overview(); }));
    const list = node('div', '', 'competition-list');
    seats.slice(0, count).forEach(({ deck, alternatives }, index) => {
      const edit = button(seatName(index), () => editSeat(index));
      edit.append(node('small', summary(deck) + (alternatives.length ? ' · Backup added' : '')));
      list.append(edit);
    });
    panel.append(list, button('Compare all seats', result, true), help('Leave a seat unknown if the player hasn’t decided.'));
    if (openDeclarations) panel.append(node('h4', 'Pod meetups'),
      help('To share a deck summary, open seats for your meetup in Discussions.'),
      button('Manage planned decks', manage));
  }
  function deckFields(deck) {
    const fields = node('div', '', 'competition-list');
    const timing = node('small');
    timing.setAttribute('role', 'status');
    const choose = (key, title, options) => select(title, [unknown, ...options], deck[key], (value, control) => {
      if (key === 'pace' || key === 'earliest') {
        const pace = key === 'pace' ? value : deck.pace;
        const earliest = key === 'earliest' ? value : deck.earliest;
        if (pace && earliest && earliest > pace) {
          control.value = String(deck[key] ?? '');
          timing.textContent = 'The earliest win threat cannot be later than the usual turn. Choose Unknown to reset one.';
          return;
        }
        timing.textContent = '';
      }
      if (value === '') delete deck[key];
      else deck[key] = value;
    });
    const more = section('Playstyle, power, disruption and combos');
    const power = node('input');
    power.type = 'number'; power.min = '1'; power.max = '100'; power.inputMode = 'numeric';
    power.autocomplete = 'off'; power.placeholder = 'Unknown'; power.value = String(deck.power ?? '');
    const powerField = node('label', 'Optional power estimate (1–100)', 'select-field');
    const note = node('small', 'Use only if everyone uses the same scale.');
    note.setAttribute('role', 'status');
    power.addEventListener('input', () => {
      const value = Number(power.value);
      if (Number.isInteger(value) && value >= 1 && value <= 100) deck.power = value;
      else delete deck.power;
      note.textContent = (power.value && !deck.power) || power.validity?.badInput
        ? 'Enter a whole number from 1 to 100. This value won’t count.' : 'Use only if everyone uses the same scale.';
    });
    powerField.append(power, note);
    const filters = node('div', '', 'nearby-filters'), group = node('fieldset');
    group.append(node('legend', 'Disruption this deck uses'));
    const boxes = [];
    for (const [key, title] of [...categories, ['none', 'None']]) {
      const label = node('label'), box = node('input');
      box.type = 'checkbox'; box.autocomplete = 'off';
      box.checked = deck.disruption?.includes(key) ?? false;
      boxes.push([key, box]);
      box.addEventListener('change', () => {
        if (box.checked) for (const [other, field] of boxes) {
          if (other !== key && (key === 'none' || other === 'none')) field.checked = false;
        }
        const selected = boxes.filter(([, field]) => field.checked).map(([type]) => type);
        if (selected.length) deck.disruption = selected;
        else delete deck.disruption;
      });
      label.append(box, node('span', title)); group.append(label);
    }
    filters.append(group);
    more.append(powerField, choose('playstyle', 'Playstyle', Object.entries(playstyleLabels)),
      choose('disruptionLevel', 'Overall disruption', Object.entries(disruptionLevels)),
      help('How often this deck interrupts opponents. This estimate is separate from power.'), filters, choose('combo', 'Infinite combos', [
      ['none', 'None known'], ['incidental', 'Incidental'], ['supported', 'Built to find one'],
    ]), help('These are player estimates. Ask about any lines the group wants to avoid.'));
    fields.append(choose('bracket', 'Declared bracket', levels), choose('pace', 'Usual win threat', turns),
      choose('earliest', 'Earliest possible win threat', turns), timing,
      choose('consistency', 'Consistency', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]), more);
    return fields;
  }
  function editSeat(index) {
    const row = seats[index], prefs = row.preferences;
    show(seatName(index) + ' · Planned deck');
    const alternate = node('details');
    const add = button('Add a backup', () => {
      row.alternatives.push({});
      renderBackup(true);
    });
    function renderBackup(focus = false) {
      const body = node('div');
      if (!row.alternatives.length) body.append(add);
      else body.append(deckFields(row.alternatives[0]), button('Remove backup', () => {
        row.alternatives.length = 0;
        renderBackup(true);
      }));
      const title = node('summary', row.alternatives.length ? 'Backup deck' : 'Optional backup deck');
      alternate.replaceChildren(title, body);
      if (focus) title.focus();
    }
    renderBackup();
    const settings = section('What this player wants to face');
    const choices = node('div', '', 'competition-list');
    const preference = (key, label, values, initial) => select(label, values, prefs[key] ?? initial, value => { prefs[key] = value; });
    choices.append(preference('range', 'Power range', [['close', 'Close fits'], ['wide', 'Allow larger gaps']]),
      help('Both players must widen their range to include a large gap.'),
      preference('earliest', 'Earliest acceptable threat', turns, 4),
      preference('early', 'Earlier threats', [['warn', 'Warn me'], ['avoid', 'Avoid']]),
      preference('maxDisruption', 'Maximum disruption', disruptionLimits),
      preference('combos', 'Infinite combos', [['allow', 'Allow'], ['avoid-easy', 'Avoid easy infinites'], ['avoid-all', 'Avoid all infinites']]));
    for (const [key, title] of categories) {
      choices.append(select(title, [['tolerate', 'Tolerate'], ['enjoy', 'Enjoy'], ['avoid', 'Avoid']],
        prefs.disruption[key], value => { prefs.disruption[key] = value; }));
    }
    choices.append(select('Player experience', [unknown, ...playerSkillLabels.map((label, i) => [i + 1, label])], row.skill, value => { row.skill = value; }),
      preference('similarSkill', 'Opponent skill', [[false, 'Any level'], [true, 'Similar if known']]));
    settings.append(choices);
    const actions = node('div', '', 'competition-actions');
    actions.append(button('Done', overview));
    if (index + 1 < count) actions.append(button('Next seat', () => editSeat(index + 1), true));
    else actions.append(button('Compare all seats', result, true));
    panel.append(deckFields(row.deck), alternate, settings, actions);
  }
  function appendComparisons(target, comparisons, expandCaution) {
    const pairs = [...comparisons].sort((a, b) => Number(a.eligible) - Number(b.eligible));
    const firstCaution = pairs.find(pair => !pair.eligible || pair.label === 'Talk first' || pair.label === 'Likely power gap');
    for (const pair of pairs) {
      const first = seatName(pair.a), second = seatName(pair.b);
      const detail = section(first + ' and ' + second + ' · ' + pair.label + (pair.eligible ? '' : ' · Outside preferences'));
      detail.open = expandCaution && pair === firstCaution;
      const reasons = node('ul');
      for (const reason of pair.reasons) reasons.append(node('li', reason
        .replace('Your deck', first).replace('Their deck', second).replace('you ', first + ' ').replace('them ', second + ' ')));
      detail.append(reasons);
      target.append(detail);
    }
  }
  function result() {
    const planned = seats.slice(0, count).map(({ deck, preferences, alternatives, skill }) => ({
      deck: { ...deck, skill }, preferences, alternatives: alternatives.map(option => ({ ...option, skill })),
    }));
    const fit = tableFit(planned);
    show('Table fit · ' + fit.label);
    panel.append(help('Every pair counts. Missing details need a conversation. No selections change here.'));
    if (!fit.eligible) panel.append(node('strong', 'Some seats are outside the selected preferences.'));
    const together = coordinatedTableFit(planned);
    if (together) {
      const card = node('div', '', 'nearby-card');
      card.append(node('h4', 'If these players switch together'),
        help(together.seats.length === planned.length ? 'Everyone could try their backup.'
          : 'Everyone else keeps their original deck.'));
      for (const i of together.seats) {
        card.append(node('p', seatName(i) + ' backup · ' + summary(planned[i].alternatives[0])));
      }
      const preview = section('Compare the proposed lineup');
      appendComparisons(preview, together.pairs, false);
      card.append(node('strong', 'Proposed table · ' + together.label), preview);
      panel.append(card);
    }
    if (fit.suggestions.length) {
      const card = node('div', '', 'nearby-card');
      card.append(node('h4', 'Optional swaps'), help('Consider one at a time. Each assumes everyone else keeps their planned deck.'));
      for (const suggestion of fit.suggestions) {
        const deck = planned[suggestion.seat].alternatives[suggestion.alternative];
        card.append(node('p', seatName(suggestion.seat) + ' could try the backup · ' + summary(deck)),
          help('Table after that swap · ' + suggestion.label));
      }
      if (together) {
        const solo = section('Compare one swap at a time');
        solo.append(card);
        panel.append(solo);
      } else panel.append(card);
    }
    panel.append(node('h4', together ? 'Original seat comparisons' : 'Seat comparisons'));
    appendComparisons(panel, fit.pairs, true);
    panel.append(button('Review seats', overview));
  }
  function back() {
    if (closed) return false;
    if (declarations) return declarations.view.back();
    if (atHome) { close(); onBack(); }
    else overview();
    return true;
  }
  function close() {
    if (closed) return;
    closed = true;
    declarations?.view?.close(); declarations = undefined;
    seats.length = 0;
    panel.replaceChildren();
    panel.remove();
  }
  overview();
  return { back, close, canClose: () => declarations?.view?.canClose?.() !== false };
}
