import { nearbyFixtureAreas } from './nearby-areas.mjs?v=2';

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
  panel.append(form, status, results); root.append(panel, child);
  let closed = false, available = false, busy = false, shownArea, opened;
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  const focus = element => { if (!doc.hidden) element.focus({ preventScroll: true }); };
  function close() {
    if (closed) return;
    closed = true; opened?.close(); handle.close(); panel.remove(); child.remove();
  }
  function fail(error) {
    if (!attached()) return;
    if (['COME_PLAY_AUTH', 'COME_PLAY_STALE'].includes(error?.code) || !handle.isCurrent()) { close(); onUnavailable?.(); return; }
    status.textContent = 'Could not open upcoming events. Try again.';
  }
  function clear() { results.replaceChildren(); shownArea = undefined; status.textContent = ''; }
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
      article.remove();
      if (!sibling) {
        status.textContent = 'No upcoming events in this area.';
        if (scroller) scroller.scrollTop = 0;
      }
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
  function add(card) {
    const article = node('article'), title = node('h4', card.title), openButton = node('button', 'Open ' + card.title);
    const date = node('time', new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: card.timeZone }).format(card.startsAt)
      + ' · ' + card.timeZone);
    article.className = 'nearby-card'; date.dateTime = new Date(card.startsAt).toISOString(); openButton.type = 'button';
    openButton.addEventListener('click', () => open(card, openButton, article));
    if (card.kind === 'tournament') article.append(node('p', 'Tournament'));
    article.append(title, date);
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
      status.textContent = data.cards.length ? '' : 'No upcoming events in this area.';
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
