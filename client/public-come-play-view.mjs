let sequence = 0;
const sameCard = (left, right) => ['id', 'kind', 'title', 'startsAt', 'timeZone', 'venueCaption'].every(key => left[key] === right[key]);
export function mountPublicComePlay({ root, handle, source, id, reports, mountSeatView, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument, panel = doc.createElement('section'); panel.className = 'nearby-view come-play-view'; root.append(panel);
  const fixedSource = source && Object.freeze(structuredClone(source));
  let closed = false, epoch = 0, busy = false, writing = false, uncertain, preview, revision, published = false, allowClose = false;
  let reportProbe, childView, seatsEnabled = false;
  let tournament = false, hostBlocked = false;
  let viewerOpen = false, refreshOnReturn = false, cardUnavailable = false;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const button = (label, action) => { const el = node('button', label); el.type = 'button'; el.addEventListener('click', action); return el; };
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  const status = node('p'); status.id = 'come-play-status-' + ++sequence; status.setAttribute('role', 'status');
  const retry = button('Retry same change', () => void save(uncertain, true)); retry.hidden = true;
  const discard = button('Discard pending change and go back', () => { allowClose = true; onBack?.(false, uncertain?.operation === 'block'); }); discard.hidden = true; discard.setAttribute('aria-describedby', status.id);
  const body = node('div'); panel.append(status, retry, discard, body);
  function controls() { for (const el of body.querySelectorAll('button')) el.disabled = busy || !!uncertain; retry.hidden = !uncertain; retry.disabled = busy; if (!writing && !uncertain) discard.hidden = true; }
  function heading(title) { body.replaceChildren(); const el = node('h3', title); el.tabIndex = -1; body.append(el); if (!doc.hidden) el.focus({ preventScroll: true }); }
  function fail(error) {
    if (!attached()) return;
    if (['COME_PLAY_AUTH', 'COME_PLAY_STALE'].includes(error?.code) || !handle.isCurrent()) { close(); onUnavailable?.(error?.code); return; }
    if (error?.code === 'COME_PLAY_BLOCK_FULL') { status.textContent = error.message; return; }
    heading(fixedSource ? 'Review come-play card' : 'Come-play card'); preview = undefined; published = false;
    status.textContent = error.message; body.append(node('p', 'The card is unavailable or has changed.'), button('Refresh card', () => void load()));
    if (!fixedSource && cardUnavailable && seatsEnabled && !tournament) offerSeats('Check an existing seat');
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
  function showLink(cardId) {
    const label = node('label', 'Come-play link'), link = node('input'); label.className = 'select-field'; link.readOnly = true; link.setAttribute('aria-label', 'Come-play link');
    link.value = doc.defaultView.location.origin + doc.defaultView.location.pathname + '#come-play=' + cardId;
    link.addEventListener('focus', () => link.select());
    label.append(link); body.append(label);
  }
  function renderOwner() {
    heading('Review come-play card'); showCard(preview.card);
    body.append(node('p', published ? 'Currently published.' : 'Review these public fields before publishing.'));
    if (published) {
      body.append(button('Withdraw card', () => void save({ operation: 'withdraw', body: Object.freeze({ id: preview.card.id, expectedRevision: revision }) })));
      showLink(preview.card.id);
    } else body.append(button('Publish card', () => void save({ operation: 'publish', body: Object.freeze({ ...fixedSource, expectedRevision: preview.expectedRevision, previewDigest: preview.previewDigest }) })));
    body.append(button('Refresh card', () => void load())); controls();
  }
  async function offerReport(card, visit, restoreFocus) {
    if (!reports) return;
    let probe;
    try {
      probe = reports.probe(); reportProbe = probe;
      if (!await probe.opened || !current() || visit !== epoch) return;
      const context = await probe.context(card.id);
      if (!current() || visit !== epoch || !context.canReport || !sameCard(context.card, card)) return;
      const trigger = button('Report announcement', () => openReport(context, trigger));
      body.append(trigger);
      if (restoreFocus && !doc.hidden && doc.activeElement === body.querySelector('h3')) trigger.focus({ preventScroll: true });
    } catch { /* The optional report lookup leaves ordinary card access available. */ }
    finally { probe?.close(); if (reportProbe === probe) reportProbe = undefined; }
  }
  function offerSeats(label) {
    const trigger = button(label, () => openChild(trigger, options => mountSeatView({ ...options, reference: { inviteId: id } })));
    body.append(trigger);
  }
  function reviewBlock(blockVersion) {
    if (!current() || busy || childView || uncertain) return;
    epoch++; reportProbe?.close();
    heading('Block this host?');
    const actions = node('div'); actions.className = 'nearby-actions';
    actions.append(button('Cancel', () => void load()),
      button('Confirm block', () => void save({ operation: 'block', body: { id, blockVersion } })));
    body.append(node('p', 'Hide each other in discovery and stop direct contact. You will no longer see each other’s posts, replies or plans in shared Pods.'),
      ...(tournament ? [] : [node('p', 'Blocking won’t cancel a seat. Use this link to withdraw it.')]), actions);
    showLink(id);
  }
  function openReport(context, trigger) {
    openChild(trigger, options => reports.mount({ ...options, source: { comePlayId: context.card.id, publicationRevision: context.publicationRevision } }));
  }
  function openChild(trigger, mount) {
    if (!current() || busy || childView) return;
    const child = node('div'), visit = epoch;
    const scroller = root.closest('#competitionContent'), scrollTop = scroller?.scrollTop;
    body.hidden = status.hidden = true; panel.append(child);
    const here = () => current() && child.parentNode === panel && visit === epoch;
    const restore = () => {
      if (!here()) return;
      childView?.close(); childView = undefined; child.remove(); body.hidden = status.hidden = false;
      if (scroller) scroller.scrollTop = scrollTop;
      if (refreshOnReturn) void load(true);
      else if (!doc.hidden) trigger.focus({ preventScroll: true });
    };
    if (scroller) scroller.scrollTop = 0;
    try {
      const mounted = mount({ root: child, isCurrent: here, onBack: restore, onUnavailable: restore });
      if (here()) childView = mounted; else mounted.close();
    } catch { restore(); }
  }
  async function load(restoreReportFocus = false) {
    if (!current() || busy || uncertain || childView) return; const visit = ++epoch; busy = true;
    refreshOnReturn = false;
    reportProbe?.close(); reportProbe = undefined;
    heading(fixedSource ? 'Review come-play card' : 'Come-play card'); status.textContent = 'Opening card…'; controls();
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
        const data = await handle.read(id);
        if (!current() || visit !== epoch || refreshOnReturn) return;
        tournament = data.card.kind === 'tournament';
        showCard(data.card);
        if (seatsEnabled && data.canRequestSeat !== false && !tournament) {
          body.append(node('p', 'The host approves each request. Keep the game link to check or withdraw your seat.'));
          offerSeats('Check seats or request one');
          showLink(data.card.id);
        }
        body.append(button('Refresh card', () => void load()));
        if (seatsEnabled && data.canRequestSeat !== false && handle.block) body.append(button('Block host', () => reviewBlock(data.blockVersion ?? 0)));
        viewerOpen = true; cardUnavailable = false;
        void offerReport(data.card, visit, restoreReportFocus);
      }
      status.textContent = '';
    } catch (error) {
      if (visit === epoch) {
        viewerOpen = false;
        if (!fixedSource && !refreshOnReturn && error?.status === 404) cardUnavailable = true;
        fail(error);
      }
    } finally {
      if (visit === epoch) {
        busy = false;
        if (current() && refreshOnReturn && !doc.hidden) void load(restoreReportFocus);
        else if (current()) controls();
      }
    }
  }
  async function save(job, retrying = false) {
    if (!current() || busy || !job) return; const visit = ++epoch; busy = writing = true; controls(); status.textContent = job.operation === 'block' ? 'Blocking host…' : 'Saving public card…';
    try {
      const data = await (retrying ? handle.retry() : handle[job.operation](job.body)); if (!current() || visit !== epoch) return;
      if (job.operation === 'block') {
        uncertain = undefined; viewerOpen = false; cardUnavailable = hostBlocked = true;
        heading('Host blocked'); status.textContent = '';
        body.append(node('p', 'You can unblock Game host ' + id.slice(-8) + ' in your account settings.'));
        if (!tournament) offerSeats('Check an existing seat');
        return;
      }
      if (job.operation === 'publish' && !sameCard(data.card, preview.card)) throw Object.assign(new Error('The public card differs from the reviewed card. Refresh before continuing.'), { code: 'COME_PLAY_CONFLICT' });
      uncertain = undefined; revision = data.revision; published = job.operation === 'publish';
      if (published) { renderOwner(); status.textContent = 'Card published.'; }
      else { preview = undefined; heading('Review come-play card'); status.textContent = 'Card withdrawn.'; body.append(button('Review card again', () => void load())); }
    } catch (error) {
      if (visit !== epoch) return;
      if (error.code === 'COME_PLAY_UNKNOWN') { uncertain = job; status.textContent = error.message; }
      else { uncertain = undefined; fail(error); }
    } finally { if (visit === epoch) { busy = writing = false; if (current()) controls(); } }
  }
  function canClose() {
    if (childView) return childView.canClose();
    if (allowClose || !writing && !uncertain) return true;
    status.textContent = 'This change may have worked. Retry the same change, or discard this pending local change and go back. Reopen to check the public state.';
    discard.hidden = false; discard.focus({ preventScroll: true }); return false;
  }
  function onVisibility() {
    if (doc.hidden || !current()) return;
    if (busy || childView) refreshOnReturn = true;
    else if (viewerOpen || refreshOnReturn) void load();
  }
  if (!fixedSource) doc.addEventListener('visibilitychange', onVisibility);
  function close() {
    if (closed) return; closed = true; epoch++; preview = uncertain = undefined;
    if (!fixedSource) doc.removeEventListener('visibilitychange', onVisibility);
    reportProbe?.close(); childView?.close(); handle.close(); panel.remove();
  }
  const ready = (async () => { try { const capability = await handle.opened; if (!attached()) return; if (!capability) { close(); onUnavailable?.('COME_PLAY_UNAVAILABLE'); return; } seatsEnabled = capability.syntheticOnly === false && !!mountSeatView; await load(); } catch (error) { fail(error); } })();
  return { ready, close, canClose, hasDrafts: () => writing || !!uncertain, focusDraft: () => { canClose(); },
    back() { if (childView) return childView.back(); if (canClose()) onBack?.(cardUnavailable, hostBlocked); return true; } };
}
