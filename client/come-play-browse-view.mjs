import { nearbyFixtureAreas } from './nearby-areas.mjs?v=3';

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const periods = ['Night · 00:00–05:59', 'Morning · 06:00–11:59', 'Afternoon · 12:00–17:59', 'Evening · 18:00–23:59'];

export function mountComePlayBrowse({ root, handle, mountCard, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument, node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const panel = node('section'), form = node('form'), field = node('div'), label = node('label', 'Area'), area = node('select');
  const status = node('p'), results = node('div'), submit = node('button', 'Find events'), child = node('div');
  const scroller = root.closest('#competitionContent');
  panel.className = 'nearby-view';
  form.action = '/api/community/come-play/browse/list'; form.method = 'post'; form.hidden = true;
  field.className = 'select-field'; area.id = 'comePlayBrowseArea'; label.htmlFor = area.id;
  area.name = 'areaId'; area.required = true;
  const prompt = node('option', 'Choose an area'); prompt.value = ''; prompt.disabled = true; prompt.selected = true;
  area.append(prompt);
  field.append(label, area); form.append(field, submit);
  status.setAttribute('role', 'status'); status.textContent = 'Opening Come Play…';
  results.className = 'nearby-cards';
  child.id = 'comePlaySurface';
  // Keep the comparison outside the search form and scoped to this visit.
  const compare = node('details'), fields = node('div'), times = new Map();
  compare.hidden = true;
  fields.className = 'nearby-filters';
  compare.append(node('summary', 'Compare start times'),
    node('p', 'Choose which clock to use. Your choices stay private for this visit. All events remain visible.'), fields);
  const deviceZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = preference('comePlayBrowseZone', 'Compare using', 'Event time', ['Device time · ' + deviceZone]);
  const day = preference('comePlayBrowseDay', 'Preferred day', 'Any day', weekdays);
  const period = preference('comePlayBrowseTime', 'Preferred start time', 'Any time', periods);
  panel.append(form, compare, status, results); root.append(panel, child);
  let closed = false, available = false, busy = false, shownArea, opened;
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  const focus = element => { if (!doc.hidden) element.focus({ preventScroll: true }); };
  function preference(id, title, any, options) {
    const group = node('div'), select = node('select'), label = node('label', title);
    group.className = 'select-field'; select.autocomplete = 'off';
    select.id = id;
    label.htmlFor = select.id;
    for (const name of [any, ...options]) {
      const option = node('option', name);
      option.value = name === any ? '' : name;
      select.append(option);
    }
    select.value = '';
    select.addEventListener('change', () => { if (current() && !opened && !busy) compareTimes(); });
    group.append(label, select); fields.append(group);
    return select;
  }
  function compareTimes() {
    compare.hidden = !times.size;
    const active = !!(day.value || period.value);
    let count = 0;
    for (const { local, device, converted, notice } of times.values()) {
      const slot = zone.value ? device : local;
      converted.hidden = !zone.value;
      const match = (!day.value || day.value === slot.day) && (!period.value || period.value === slot.period);
      notice.hidden = !active;
      notice.textContent = active ? match ? 'Matches your time' : 'Outside your time' : '';
      if (match) count++;
    }
    status.textContent = !times.size ? 'No upcoming events in this area.'
      : active ? 'Events matching your time · ' + count + ' of ' + times.size : '';
  }
  function close() {
    if (closed) return;
    closed = true; times.clear(); opened?.close(); handle.close(); panel.remove(); child.remove();
  }
  function fail(error) {
    if (!attached()) return;
    if (['COME_PLAY_AUTH', 'COME_PLAY_STALE'].includes(error?.code) || !handle.isCurrent()) { close(); onUnavailable?.(); return; }
    status.textContent = 'Could not open upcoming events. Try again.';
  }
  function clear() { times.clear(); compare.hidden = true; results.replaceChildren(); shownArea = undefined; status.textContent = ''; }
  function open(card, trigger, article) {
    if (!current() || opened || busy) return;
    const scrollTop = scroller?.scrollTop;
    const restore = (unavailable = false, reload = false) => {
      opened?.close(); opened = undefined; panel.hidden = false;
      if (scroller) scroller.scrollTop = scrollTop;
      if (!current()) return;
      // Other listings may belong to the same blocked host. The browser
      // deliberately has no owner IDs, so ask for a fresh filtered list.
      if (reload) { focus(area); void browse(); return; }
      if (!unavailable) { focus(trigger); return; }
      const sibling = article.nextElementSibling ?? article.previousElementSibling;
      article.remove(); times.delete(article); compareTimes();
      if (!sibling && scroller) scroller.scrollTop = 0;
      focus(sibling?.querySelector('button') ?? area);
    };
    panel.hidden = true;
    if (scroller) scroller.scrollTop = 0;
    try {
      opened = mountCard({ root: child, id: card.id, isCurrent: current, onBack: restore, onUnavailable: code => {
        if (['COME_PLAY_AUTH', 'COME_PLAY_STALE'].includes(code)) { close(); onUnavailable?.(); }
        else restore();
      } });
    } catch (error) { restore(); fail(error); }
  }
  const deviceDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short', timeZone: deviceZone });
  function clock(instant, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', { weekday: 'long', hour: 'numeric', hourCycle: 'h23', timeZone })
      .formatToParts(instant);
    const day = parts.find(part => part.type === 'weekday').value;
    const hour = Number(parts.find(part => part.type === 'hour').value);
    return { day, period: periods[Math.floor(hour / 6)] };
  }
  function add(card) {
    const article = node('article'), title = node('h4', card.title), openButton = node('button', 'Open ' + card.title);
    const date = node('time', new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short', timeZone: card.timeZone }).format(card.startsAt)
      + ' · ' + card.timeZone);
    article.className = 'nearby-card'; date.dateTime = new Date(card.startsAt).toISOString(); openButton.type = 'button';
    openButton.addEventListener('click', () => open(card, openButton, article));
    if (card.kind === 'tournament') article.append(node('p', 'Tournament'));
    const notice = node('p'), converted = node('p', 'Device time · ' + deviceDate.format(card.startsAt) + ' · ' + deviceZone);
    times.set(article, { local: clock(card.startsAt, card.timeZone), device: clock(card.startsAt, deviceZone), converted, notice });
    article.append(title, date, converted, notice);
    if (card.venueCaption) {
      const caption = node('p', card.venueCaption); caption.className = 'pod-group-text'; article.append(caption);
    }
    article.append(openButton); results.append(article);
  }
  area.addEventListener('change', () => { if (area.value !== shownArea) clear(); });
  form.addEventListener('submit', event => { event.preventDefault(); void browse(); });
  async function browse() {
    if (!current() || !available || busy || !area.value) return;
    const selected = area.value;
    busy = area.disabled = submit.disabled = true; clear(); status.textContent = 'Finding upcoming events…';
    try {
      const data = await handle.list(selected);
      if (!current()) return;
      shownArea = selected;
      data.cards.forEach(add);
      compareTimes();
    } catch (error) { fail(error); }
    finally { busy = area.disabled = submit.disabled = false; }
  }
  const ready = (async () => {
    try {
      const capability = await handle.opened;
      if (!current()) return;
      available = !!capability;
      for (const choice of capability?.areas ?? nearbyFixtureAreas) {
        const option = node('option', choice.label); option.value = choice.id; area.append(option);
      }
      form.hidden = !available;
      status.textContent = available ? '' : 'Upcoming event browsing is unavailable.';
    } catch (error) { fail(error); }
  })();
  return { ready, close, canClose: () => opened?.canClose?.() !== false,
    back() { if (opened) return opened.back(); onBack?.(); return true; } };
}
