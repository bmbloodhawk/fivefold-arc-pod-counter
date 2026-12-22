import { mountIntroductionReport } from './public-introduction-report-view.mjs?v=13';

let fieldId = 0;
export function mountPublicIntroduction({ root, handle, introductionId, openReport, isCurrent = () => true, onBack, onUnavailable, createId = () => crypto.randomUUID() }) {
  const doc = root.ownerDocument, panel = doc.createElement('section'); panel.className = 'nearby-view'; root.append(panel);
  let closed = false, base, draft, busy = false, uncertain, review = false, allowClose = false;
  let mode = introductionId ? 'public' : 'owner', selectedId = introductionId, ownId, followsEnabled = false, readEpoch = 0, writing = false;
  let followingOrigin, pageCursor = null, fromSaved = false, followNeedsRefresh = false;
  let viewerHasCards = false, refreshOnReturn = false;
  let reportHandle, reporting;
  const node = (tag, value) => { const el = doc.createElement(tag); if (value !== undefined) el.textContent = value; return el; };
  const button = (label, action) => { const el = node('button', label); el.type = 'button'; el.addEventListener('click', action); return el; };
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  const dirty = () => !!base && ['displayName', 'introduction', 'locationLabel'].some(key => draft[key] !== base[key]);
  const status = node('p'); status.setAttribute('role', 'status');
  const body = node('div'), retry = button('Retry same change', () => { if (uncertain?.type === 'contact') void changeContact(uncertain, true); else void save(uncertain?.body, true); }); retry.hidden = true;
  const nav = node('nav'); nav.className = 'nearby-actions'; nav.setAttribute('aria-label', 'Introduction views'); nav.hidden = true;
  const mine = button('My introduction', () => { if (!busy && !uncertain) { mode = 'owner'; fromSaved = false; if (dirty()) render(); else void loadOwner(); } });
  const followingButton = button('Following', () => { if (!busy && !uncertain) void loadFollowing(); }); nav.append(mine, followingButton);
  const discard = button('Discard draft and close', () => { allowClose = true; if (uncertain?.type === 'publication') { close(); onUnavailable?.(); } else onBack?.(); }); discard.hidden = true;
  panel.append(nav, status, retry, discard, body);
  function controls() {
    for (const el of panel.querySelectorAll('button,input,textarea')) {
      if (el === retry || el === discard) continue;
      if (el.tagName === 'BUTTON') el.disabled = busy || !!uncertain || !!el.dataset.followAction && followNeedsRefresh;
      else el.readOnly = el.dataset.link === 'true' || busy || !!uncertain;
    }
    retry.hidden = !uncertain; retry.disabled = busy;
  }
  function failed(error) {
    if (!attached()) return;
    if (['INTRODUCTION_AUTH', 'INTRODUCTION_STALE'].includes(error?.code) || !handle.isCurrent()) { close(); onUnavailable?.(); return; }
    status.textContent = error.message;
  }
  function heading(title) { body.replaceChildren(); const el = node('h3', title); el.tabIndex = -1; body.append(el); if (!doc.hidden) el.focus({ preventScroll: true }); }
  async function addReportAction(row, epoch, restoreFocus) {
    if (!openReport || row.introductionId === ownId) return;
    const reportingCurrent = () => current() && epoch === readEpoch && mode === 'public';
    try {
      reportHandle ??= openReport();
      if (!await reportHandle.opened || !reportingCurrent()) return;
      ownId ??= (await handle.profile()).profile.introductionId;
      if (!reportingCurrent() || !ownId || row.introductionId === ownId) return;
      const action = button('Report introduction', () => {
        if (!reportingCurrent() || busy || uncertain || reporting) return;
        try {
          reportHandle ??= openReport();
          const returnToIntroduction = () => {
            reporting?.close(); reporting = undefined; reportHandle = undefined;
            panel.hidden = false; controls();
            if (!reportingCurrent()) return;
            if (refreshOnReturn) void loadPublic(row.introductionId, fromSaved, true);
            else if (!doc.hidden) action.focus({ preventScroll: true });
          };
          panel.hidden = true;
          reporting = mountIntroductionReport({ root, handle: reportHandle, source: row, isCurrent: reportingCurrent,
            onBack: returnToIntroduction, onUnavailable: returnToIntroduction });
        } catch {
          reportHandle?.close(); reportHandle = undefined; panel.hidden = false;
        }
      });
      body.append(action); controls();
      if (restoreFocus && !doc.hidden && doc.activeElement === body.querySelector('h3')) action.focus({ preventScroll: true });
    } catch { /* Keep public introduction and Follow available if reporting is unavailable. */ }
  }
  function field(form, label, key, max, multiline = false) {
    const holder = node('label', label), input = node(multiline ? 'textarea' : 'input'); holder.className = 'select-field'; input.id = 'introduction-field-' + ++fieldId; holder.htmlFor = input.id;
    input.value = draft[key]; input.maxLength = max; if (multiline) input.rows = 3;
    input.addEventListener('input', () => { draft[key] = input.value; }); holder.append(input); form.append(holder); return input;
  }
  async function loadOwner() {
    if (!current() || busy || uncertain) return; const epoch = ++readEpoch; busy = true; controls(); status.textContent = 'Opening introduction…';
    try {
      const data = await handle.profile(); if (!current() || epoch !== readEpoch) return;
      base = data.profile; ownId = base.introductionId; draft = { published: base.published, displayName: base.displayName, introduction: base.introduction, locationLabel: base.locationLabel }; review = false; mode = 'owner'; render();
      status.textContent = '';
    } catch (error) { if (epoch === readEpoch) failed(error); }
    finally { if (epoch === readEpoch) { busy = false; if (current()) controls(); } }
  }
  function finishViewerRead(epoch, refresh) {
    if (epoch !== readEpoch) return;
    busy = false;
    if (!current()) return;
    if (refreshOnReturn && !doc.hidden) void refresh();
    else controls();
  }
  async function loadPublic(id = selectedId, origin = fromSaved, restoreReportFocus = false) {
    if (!current() || busy || uncertain) return;
    const epoch = ++readEpoch; selectedId = id; fromSaved = origin; mode = 'public'; followNeedsRefresh = false;
    busy = true; refreshOnReturn = false; heading('Public introduction'); controls(); status.textContent = 'Opening introduction…';
    try {
      let unavailable, row, state, followError, offered, blockVersion;
      if (followsEnabled && id !== ownId) {
        try { offered = (await handle.read(id)).introduction; }
        catch (error) { if (['INTRODUCTION_AUTH', 'INTRODUCTION_STALE'].includes(error.code)) throw error; followError = error; }
        if (!current() || epoch !== readEpoch || refreshOnReturn) return;
        try { state = (await handle.followState(id)).state; }
        catch (error) { if (['INTRODUCTION_AUTH', 'INTRODUCTION_STALE'].includes(error.code)) throw error; followError = error; }
      }
      if (!current() || epoch !== readEpoch || refreshOnReturn) return;
      try { ({ introduction: row, blockVersion = 0 } = await handle.read(id)); }
      catch (error) { if (['INTRODUCTION_AUTH', 'INTRODUCTION_STALE'].includes(error.code)) throw error; unavailable = error; }
      if (!current() || epoch !== readEpoch || refreshOnReturn) return;
      viewerHasCards = !!row;
      const changed = row && offered && row.publicationRevision !== offered.publicationRevision;
      if (row && (!offered || changed)) state = null;
      if (unavailable) { status.textContent = unavailable.message; body.append(node('p', followsEnabled ? 'This introduction is unavailable. Any earlier Follow is inactive; republishing requires a new Follow.' : 'This introduction is unavailable.')); }
      else { body.append(node('h4', row.displayName), node('p', row.introduction)); if (row.locationLabel) body.append(node('p', row.locationLabel)); status.textContent = changed ? 'This publication changed. Refresh introduction before choosing Follow.' : followError ? 'Follow is unavailable. Refresh introduction to try again.' : ''; }
      body.append(node('p', followsEnabled ? 'Following saves an introduction privately. It grants no contact, membership or Updates.' : 'These are the fields this person chose to publish. Viewing grants no contact, membership or Updates.'));
      if (state && (row || state.revision > 0)) {
        const operation = row && !state.following ? 'follow' : 'unfollow';
        if (row) body.append(node('p', state.following ? 'Saved privately in Following.' : 'Not following this publication.'));
        const action = button(operation === 'follow' ? 'Follow' : 'Unfollow', () => {
          const input = { introductionId: id, expectedRevision: state.revision, requestId: createId(), ...(operation === 'follow' ? { publicationRevision: row.publicationRevision } : {}) };
          void changeContact({ type: 'contact', operation, input: Object.freeze(input), id });
        }); action.dataset.followAction = 'true'; body.append(action);
      }
      body.append(button('Refresh introduction', () => void loadPublic(id, origin)));
      if (row && ownId && id !== ownId && handle.block) {
        body.append(button('Block player', () => {
          if (!current() || busy || reporting || uncertain || epoch !== readEpoch) return;
          readEpoch++; reportHandle?.close(); reportHandle = undefined;
          heading('Block ' + row.displayName + '?');
          status.textContent = '';
          const input = Object.freeze({ introductionId: id, publicationRevision: row.publicationRevision, blockVersion });
          const actions = node('div'); actions.className = 'nearby-actions';
          actions.append(button('Cancel', () => void loadPublic(id, origin)),
            button('Confirm block', () => void changeContact({ type: 'contact', operation: 'block', input, id })));
          body.append(node('p', 'Hide each other in discovery and stop direct contact. You will no longer see each other’s posts, replies or plans in shared Pods.'),
            node('p', 'This player won’t appear in Following while blocked.'), actions);
        }));
      }
      if (row) void addReportAction(row, epoch, restoreReportFocus);
    } catch (error) { if (epoch === readEpoch) { viewerHasCards = false; failed(error); } }
    finally { finishViewerRead(epoch, () => loadPublic(id, origin, restoreReportFocus)); }
  }
  async function loadFollowing(cursor = null, returning = false, focusId) {
    if (!current() || busy || uncertain) return;
    if (mode !== 'following' && !returning && !fromSaved) followingOrigin = { mode, id: selectedId };
    const epoch = ++readEpoch; mode = 'following'; pageCursor = cursor; busy = true; refreshOnReturn = false;
    heading('Following'); controls(); status.textContent = 'Opening saved introductions…';
    body.append(node('p', 'Only you can see this list. Withdrawn publications disappear; republishing requires a new Follow.'));
    try {
      const data = await handle.following(cursor);
      if (!current() || epoch !== readEpoch || refreshOnReturn) return;
      viewerHasCards = data.cards.length > 0;
      for (const card of data.cards) {
        const item = node('article'); item.className = 'nearby-card'; item.dataset.introductionId = card.introductionId;
        if (card.introductionId.startsWith('pod_intro_')) {
          const unfollow = button('Unfollow Pod', () => {
            const input = { introductionId: card.introductionId, expectedRevision: card.revision, requestId: createId() };
            void changeContact({ type: 'contact', operation: 'unfollow', input: Object.freeze(input), id: card.introductionId, pod: true });
          });
          item.append(node('h4', card.introduction.displayName + ' · Pod'), node('p', card.introduction.introduction), unfollow);
          body.append(item); continue;
        }
        item.append(node('h4', card.introduction.displayName), node('p', card.introduction.introduction), button('Open introduction', () => void loadPublic(card.introductionId, true))); body.append(item);
      }
      if (!data.cards.length) body.append(node('p', 'No active followed introductions on this page.'));
      if (data.nextCursor) body.append(button('More introductions', () => void loadFollowing(data.nextCursor, true)));
      body.append(button('Refresh following', () => void loadFollowing(null, true)));
      status.textContent = '';
      if (focusId && !doc.hidden) [...body.querySelectorAll('article')].find(el => el.dataset.introductionId === focusId)?.querySelector('button')?.focus({ preventScroll: true });
    } catch (error) { if (epoch === readEpoch) { viewerHasCards = false; failed(error); } }
    finally { finishViewerRead(epoch, () => loadFollowing(cursor, true, focusId)); }
  }
  async function changeContact(job, retrying = false) {
    if (!current() || busy || !job) return; const epoch = ++readEpoch; busy = true; writing = true; controls(); status.textContent = 'Saving your private choice…';
    try {
      await (retrying ? handle.retry() : handle[job.operation](job.input)); if (!current() || epoch !== readEpoch) return;
      uncertain = null; busy = false; writing = false;
      if (job.operation === 'block') {
        viewerHasCards = false; refreshOnReturn = false;
        heading('Player blocked'); status.textContent = '';
        body.append(node('p', 'You can unblock Introduction ' + job.id.slice(-8) + ' in your account settings.'));
      } else if (job.pod) await loadFollowing(pageCursor, true);
      else await loadPublic(job.id, fromSaved);
    } catch (error) {
      if (epoch !== readEpoch) return;
      uncertain = error.code === 'INTRODUCTION_UNKNOWN' ? job : null;
      failed(error);
      if (current() && error.code !== 'INTRODUCTION_UNKNOWN' && error.code !== 'INTRODUCTION_BLOCK_FULL') {
        if (job.pod) {
          heading('Following'); status.textContent = 'Refresh your saved Pods before making another choice.';
          body.append(button('Refresh following', () => void loadFollowing(null, true))); return;
        }
        followNeedsRefresh = true; heading('Public introduction'); status.textContent = 'Refresh the introduction before making another choice.';
        body.append(node('p', 'This introduction is unavailable or has changed.'), button('Refresh introduction', () => void loadPublic(job.id, fromSaved)));
      }
    } finally { if (epoch === readEpoch) { busy = false; writing = false; if (current()) controls(); } }
  }
  async function save(change, retrying = false) {
    if (!current() || busy || !change) return; busy = true; writing = true; controls(); status.textContent = 'Saving…';
    try {
      const data = await (retrying ? handle.retry() : handle.save(change)); if (!current()) return;
      uncertain = null; base = data.profile; draft = { published: base.published, displayName: base.displayName, introduction: base.introduction, locationLabel: base.locationLabel }; review = false;
      busy = false; render(); status.textContent = base.published ? 'Introduction published.' : 'Introduction withdrawn. It is private.';
    } catch (error) {
      if (error.code === 'INTRODUCTION_UNKNOWN') uncertain = { type: 'publication', body: change };
      failed(error);
      if (current() && error.code === 'INTRODUCTION_CONFLICT') body.append(button('Discard draft and reload', () => void loadOwner()));
    } finally { busy = false; writing = false; if (current()) controls(); }
  }
  function render() {
    heading(review ? 'Review introduction' : 'My public introduction'); discard.hidden = true; status.textContent = '';
    if (review) {
      body.append(node('p', 'Only these chosen fields will be public:'), node('h4', draft.displayName), node('p', draft.introduction)); if (draft.locationLabel) body.append(node('p', draft.locationLabel));
      body.append(node('p', 'Your account details, memberships, roster, history and plans stay private. This grants no contact or Updates.'));
      const change = { expectedRevision: base.revision, ...structuredClone(draft), published: true };
      body.append(button('Publish introduction', () => void save(change)), button('Back to edit', () => { review = false; render(); })); controls(); return;
    }
    body.append(node('p', 'Choose what to share with other players. Enter a city or region only if you want it shown. This page does not use device location.'),
      node('p', base.published ? 'Currently published.' : 'Currently private.'));
    const form = node('form'); form.setAttribute('aria-label', 'Public introduction draft'); body.append(form);
    const name = field(form, 'Public name', 'displayName', 64); name.required = true;
    field(form, 'Short introduction', 'introduction', 160, true); field(form, 'City or region (optional)', 'locationLabel', 64);
    let composing = false; form.addEventListener('compositionstart', () => { composing = true; }); form.addEventListener('compositionend', () => { composing = false; });
    form.addEventListener('submit', event => {
      event.preventDefault(); if (!current() || busy || uncertain || composing) return;
      for (const key of ['displayName', 'introduction', 'locationLabel']) draft[key] = draft[key].normalize('NFC').trim();
      if (!draft.displayName || /[\p{Cc}\p{Cf}]/u.test(draft.displayName + draft.introduction + draft.locationLabel)) { status.textContent = 'Use a public name and plain text without hidden formatting.'; return; }
      review = true; render();
    });
    const submit = node('button', 'Review introduction'); submit.type = 'submit'; form.append(submit);
    if (base.published) {
      body.append(button('Withdraw introduction', () => void save({ expectedRevision: base.revision, published: false, displayName: base.displayName, introduction: base.introduction, locationLabel: base.locationLabel })));
      const label = node('label', 'Introduction link'), link = node('input'); label.className = 'select-field'; link.readOnly = true; link.dataset.link = 'true';
      link.setAttribute('aria-label', 'Introduction link'); link.value = doc.defaultView.location.origin + doc.defaultView.location.pathname + '#introduction=' + base.introductionId; label.append(link); body.append(label);
    }
    controls();
  }
  function canClose() {
    if (reporting?.canClose() === false) return false;
    if (allowClose || !dirty() && !writing && !uncertain) return true;
    const contactPending = uncertain?.type === 'contact' || writing && mode === 'public';
    discard.textContent = contactPending ? 'Discard pending change and close' : 'Discard draft and close';
    status.textContent = contactPending ? 'This change may have worked. Retry the same change, or discard this pending local change and close. Reopen to check the saved state.'
      : uncertain ? 'This change may have worked. Retry it, or discard this device’s draft and close.' : 'Your draft is still here. Use Back to keep editing, or discard it.';
    discard.hidden = false; discard.focus({ preventScroll: true }); return false;
  }
  function onVisibility() {
    if (doc.hidden || mode === 'owner' || writing || uncertain || !current()) return;
    if (busy || reporting) { refreshOnReturn = true; return; }
    if (!viewerHasCards && !refreshOnReturn) return;
    if (mode === 'following') {
      const focusId = doc.activeElement?.closest('article')?.dataset.introductionId;
      void loadFollowing(pageCursor, true, focusId);
    } else void loadPublic();
  }
  doc.addEventListener('visibilitychange', onVisibility);
  function close() {
    if (closed) return; closed = true; readEpoch++;
    doc.removeEventListener('visibilitychange', onVisibility);
    reporting?.close(); reportHandle?.close(); base = null; draft = null; uncertain = null; handle.close(); panel.remove();
  }
  const ready = (async () => { try {
    const capability = await handle.opened; if (!attached()) return; if (!capability) { close(); onUnavailable?.(); return; }
    try { followsEnabled = !!(await handle.followCapability())?.enabled; }
    catch (error) { if (['INTRODUCTION_AUTH', 'INTRODUCTION_STALE'].includes(error.code)) throw error; followsEnabled = false; }
    if (!current()) return;
    if (introductionId && (followsEnabled || handle.block)) {
      try { ownId = (await handle.profile()).profile.introductionId; }
      catch (error) { if (['INTRODUCTION_AUTH', 'INTRODUCTION_STALE'].includes(error.code)) throw error; followsEnabled = false; }
      if (!current()) return;
    }
    if (introductionId) await loadPublic(); else await loadOwner();
    if (current()) nav.hidden = !followsEnabled;
  } catch (error) { failed(error); } })();
  return { ready, close, canClose, back() {
    if (reporting) return reporting.back();
    if (writing || uncertain) { canClose(); return true; }
    if (busy) { readEpoch++; busy = false; }
    if (mode === 'following') {
      if (followingOrigin?.mode === 'public') void loadPublic(followingOrigin.id, false);
      else { mode = 'owner'; render(); if (!doc.hidden) followingButton.focus({ preventScroll: true }); }
    } else if (mode === 'public' && fromSaved) void loadFollowing(pageCursor, true, selectedId);
    else if (mode === 'owner' && review) { review = false; render(); }
    else if (canClose()) onBack?.(); return true;
  } };
}
