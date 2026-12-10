let fieldId = 0;
export function mountPublicIntroduction({ root, handle, introductionId, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument, panel = doc.createElement('section'); panel.className = 'nearby-view'; root.append(panel);
  let closed = false, base, draft, busy = false, uncertain, review = false, allowClose = false;
  const node = (tag, value) => { const el = doc.createElement(tag); if (value !== undefined) el.textContent = value; return el; };
  const button = (label, action) => { const el = node('button', label); el.type = 'button'; el.addEventListener('click', action); return el; };
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  const dirty = () => !!base && ['displayName', 'introduction', 'locationLabel'].some(key => draft[key] !== base[key]);
  const status = node('p'); status.setAttribute('role', 'status');
  const body = node('div'), retry = button('Retry same change', () => void save(uncertain, true)); retry.hidden = true;
  const discard = button('Discard draft and close', () => { allowClose = true; if (uncertain) { close(); onUnavailable?.(); } else onBack?.(); }); discard.hidden = true;
  panel.append(status, retry, discard, body);
  function controls() {
    for (const el of body.querySelectorAll('button,input,textarea')) {
      if (el.tagName === 'BUTTON') el.disabled = busy || !!uncertain;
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
  function field(form, label, key, max, multiline = false) {
    const holder = node('label', label), input = node(multiline ? 'textarea' : 'input'); holder.className = 'select-field'; input.id = 'introduction-field-' + ++fieldId; holder.htmlFor = input.id;
    input.value = draft[key]; input.maxLength = max; if (multiline) input.rows = 3;
    input.addEventListener('input', () => { draft[key] = input.value; }); holder.append(input); form.append(holder); return input;
  }
  async function load() {
    if (!current() || busy || uncertain) return; busy = true; controls(); status.textContent = 'Opening introduction…';
    try {
      if (introductionId) {
        heading('Public introduction'); const data = await handle.read(introductionId); if (!current()) return;
        const row = data.introduction; body.append(node('h4', row.displayName), node('p', row.introduction)); if (row.locationLabel) body.append(node('p', row.locationLabel));
        body.append(node('p', 'These are the fields this person chose to publish. Viewing grants no contact, membership or Updates.'), button('Refresh introduction', () => void load()));
      } else { const data = await handle.profile(); if (!current()) return; base = data.profile; draft = { published: base.published, displayName: base.displayName, introduction: base.introduction, locationLabel: base.locationLabel }; review = false; render(); }
      status.textContent = '';
    } catch (error) { failed(error); }
    finally { busy = false; if (current()) controls(); }
  }
  async function save(change, retrying = false) {
    if (!current() || busy || !change) return; busy = true; controls(); status.textContent = 'Saving…';
    try {
      const data = await (retrying ? handle.retry() : handle.save(change)); if (!current()) return;
      uncertain = null; base = data.profile; draft = { published: base.published, displayName: base.displayName, introduction: base.introduction, locationLabel: base.locationLabel }; review = false;
      busy = false; render(); status.textContent = base.published ? 'Introduction published.' : 'Introduction withdrawn. It is private.';
    } catch (error) {
      if (error.code === 'INTRODUCTION_UNKNOWN') uncertain = change;
      failed(error);
      if (current() && error.code === 'INTRODUCTION_CONFLICT') body.append(button('Discard draft and reload', () => void load()));
    } finally { busy = false; if (current()) controls(); }
  }
  function render() {
    heading(review ? 'Review introduction' : 'My public introduction'); discard.hidden = true; status.textContent = '';
    if (review) {
      body.append(node('p', 'Only these chosen fields will be public:'), node('h4', draft.displayName), node('p', draft.introduction)); if (draft.locationLabel) body.append(node('p', draft.locationLabel));
      body.append(node('p', 'Your account details, memberships, roster, history and plans stay private. This grants no contact or Updates.'));
      const change = { expectedRevision: base.revision, ...structuredClone(draft), published: true };
      body.append(button('Publish introduction', () => void save(change)), button('Back to edit', () => { review = false; render(); })); controls(); return;
    }
    body.append(node('p', 'Fictional local preview. Choose what to publish. City or region is optional and entered manually; no device location is requested.'),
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
    if (introductionId) return true;
    if (allowClose || !dirty() && !busy && !uncertain) return true;
    status.textContent = uncertain ? 'This change may have worked. Retry it, or discard this device’s draft and close.' : 'Your draft is still here. Use Back to keep editing, or discard it.';
    discard.hidden = false; discard.focus({ preventScroll: true }); return false;
  }
  function close() { if (closed) return; closed = true; base = null; draft = null; uncertain = null; handle.close(); panel.remove(); }
  const ready = (async () => { try { const capability = await handle.opened; if (!attached()) return; if (!capability) { close(); onUnavailable?.(); return; } await load(); } catch (error) { failed(error); } })();
  return { ready, close, canClose, back() { if (review && !busy && !uncertain) { review = false; render(); } else if (canClose()) onBack?.(); return true; } };
}
