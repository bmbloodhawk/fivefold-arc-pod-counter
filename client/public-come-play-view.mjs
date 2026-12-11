let sequence = 0;
const sameCard = (left, right) => ['id', 'kind', 'title', 'startsAt', 'timeZone', 'venueCaption'].every(key => left[key] === right[key]);
export function mountPublicComePlay({ root, handle, source, id, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument, panel = doc.createElement('section'); panel.className = 'nearby-view come-play-view'; root.append(panel);
  const fixedSource = source && Object.freeze(structuredClone(source));
  let closed = false, epoch = 0, busy = false, writing = false, uncertain, preview, revision, published = false, allowClose = false;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const button = (label, action) => { const el = node('button', label); el.type = 'button'; el.addEventListener('click', action); return el; };
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  const status = node('p'); status.id = 'come-play-status-' + ++sequence; status.setAttribute('role', 'status');
  const retry = button('Retry same change', () => void save(uncertain, true)); retry.hidden = true;
  const discard = button('Discard pending change and go back', () => { allowClose = true; onBack?.(); }); discard.hidden = true; discard.setAttribute('aria-describedby', status.id);
  const body = node('div'); panel.append(status, retry, discard, body);
  function controls() { for (const el of body.querySelectorAll('button')) el.disabled = busy || !!uncertain; retry.hidden = !uncertain; retry.disabled = busy; if (!writing && !uncertain) discard.hidden = true; }
  function heading(title) { body.replaceChildren(); const el = node('h3', title); el.tabIndex = -1; body.append(el); if (!doc.hidden) el.focus({ preventScroll: true }); }
  function fail(error) {
    if (!attached()) return;
    if (['COME_PLAY_AUTH', 'COME_PLAY_STALE'].includes(error?.code) || !handle.isCurrent()) { close(); onUnavailable?.(error?.code); return; }
    heading(fixedSource ? 'Review come-play card' : 'Come-play card'); preview = undefined; published = false;
    status.textContent = error.message; body.append(node('p', 'The card is unavailable or has changed.'), button('Refresh card', () => void load()));
    if (fixedSource) body.append(node('p', 'Return to Discussions and refresh the meetup before reopening its public card.'), button('Back to meetup', () => onBack?.()));
  }
  function showCard(card) {
    if (card.kind === 'tournament') body.append(node('p', 'Tournament'));
    body.append(node('h4', card.title)); const time = node('time', new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: card.timeZone }).format(card.startsAt) + ' · ' + card.timeZone);
    time.dateTime = new Date(card.startsAt).toISOString(); body.append(time); if (card.venueCaption) body.append(node('p', card.venueCaption));
    const disclosure = fixedSource ? 'People who can open the link see these fields.' : 'These are the fields the host chose to publish.';
    if (card.kind === 'tournament') {
      body.append(node('p', disclosure));
      if (!fixedSource) body.append(node('p', 'To enter, use an invite from the tournament host in Tournaments.'));
    } else body.append(node('p', disclosure + ' The host and confirmed players see private logistics in the meetup.'));
  }
  function renderOwner() {
    heading('Review come-play card'); showCard(preview.card);
    body.append(node('p', published ? 'Currently published.' : 'Review these public fields before publishing.'));
    if (published) {
      body.append(button('Withdraw card', () => void save({ operation: 'withdraw', body: Object.freeze({ id: preview.card.id, expectedRevision: revision }) })));
      const label = node('label', 'Come-play link'), link = node('input'); label.className = 'select-field'; link.readOnly = true; link.setAttribute('aria-label', 'Come-play link');
      link.value = doc.defaultView.location.origin + doc.defaultView.location.pathname + '#come-play=' + preview.card.id; label.append(link); body.append(label);
    } else body.append(button('Publish card', () => void save({ operation: 'publish', body: Object.freeze({ ...fixedSource, expectedRevision: preview.expectedRevision, previewDigest: preview.previewDigest }) })));
    body.append(button('Refresh card', () => void load())); controls();
  }
  async function load() {
    if (!current() || busy || uncertain) return; const visit = ++epoch; busy = true; heading(fixedSource ? 'Review come-play card' : 'Come-play card'); status.textContent = 'Opening card…'; controls();
    try {
      if (fixedSource) {
        let next = await handle.preview(fixedSource); if (!current() || visit !== epoch) return;
        let active = false;
        if (next.expectedRevision > 0) {
          try { const opened = await handle.read(next.card.id); if (!sameCard(opened.card, next.card)) throw Object.assign(new Error('The card changed. Refresh the meetup.'), { code: 'COME_PLAY_CONFLICT' }); active = true; }
          catch (error) {
            if (error.status !== 404) throw error;
            if (!current() || visit !== epoch) return;
            const confirmed = await handle.preview(fixedSource); if (!current() || visit !== epoch) return;
            if (confirmed.expectedRevision !== next.expectedRevision || !sameCard(confirmed.card, next.card)) {
              throw Object.assign(new Error('The public card changed. Refresh before continuing.'), { code: 'COME_PLAY_CONFLICT' });
            }
            next = confirmed;
          }
        }
        if (!current() || visit !== epoch) return; preview = next; revision = next.expectedRevision; published = active; renderOwner();
      } else {
        const data = await handle.read(id); if (!current() || visit !== epoch) return; showCard(data.card); body.append(button('Refresh card', () => void load()));
      }
      status.textContent = '';
    } catch (error) { if (visit === epoch) fail(error); }
    finally { if (visit === epoch) { busy = false; if (current()) controls(); } }
  }
  async function save(job, retrying = false) {
    if (!current() || busy || !job) return; const visit = ++epoch; busy = writing = true; controls(); status.textContent = 'Saving public card…';
    try {
      const data = await (retrying ? handle.retry() : handle[job.operation](job.body)); if (!current() || visit !== epoch) return;
      if (job.operation === 'publish' && !sameCard(data.card, preview.card)) throw Object.assign(new Error('The public card differs from the reviewed card. Refresh before continuing.'), { code: 'COME_PLAY_CONFLICT' });
      uncertain = undefined; revision = data.revision; published = job.operation === 'publish';
      if (published) { renderOwner(); status.textContent = 'Card published.'; }
      else { preview = undefined; heading('Review come-play card'); status.textContent = 'Card withdrawn.'; body.append(button('Review card again', () => void load())); }
    } catch (error) {
      if (visit !== epoch) return;
      if (error.code === 'COME_PLAY_UNKNOWN') { uncertain = job; status.textContent = error.message; }
      else fail(error);
    } finally { if (visit === epoch) { busy = writing = false; if (current()) controls(); } }
  }
  function canClose() {
    if (allowClose || !writing && !uncertain) return true;
    status.textContent = 'This change may have worked. Retry the same change, or discard this pending local change and go back. Reopen to check the public state.';
    discard.hidden = false; discard.focus({ preventScroll: true }); return false;
  }
  function close() { if (closed) return; closed = true; epoch++; preview = uncertain = undefined; handle.close(); panel.remove(); }
  const ready = (async () => { try { const capability = await handle.opened; if (!attached()) return; if (!capability) { close(); onUnavailable?.('COME_PLAY_UNAVAILABLE'); return; } await load(); } catch (error) { fail(error); } })();
  return { ready, close, canClose, hasDrafts: () => writing || !!uncertain, focusDraft: () => { canClose(); }, back() { if (canClose()) onBack?.(); return true; } };
}
