import { nearbyFixtureAreas, fixtureAreaFromCoordinates } from './nearby-areas.mjs?v=1';

const fields = ['discoverable', 'acceptChallenges', 'areaId', 'displayName', 'introduction', 'deckExpectations', 'availability'];
const desired = profile => Object.fromEntries(fields.map(key => [key, structuredClone(profile[key])]));
const clean = value => value.normalize('NFC').trim();
const preferenceOptions = {
  deckExpectations: [['precon', 'Precons'], ['upgraded', 'Upgraded'], ['high-power', 'High power']],
  availability: [['fri-evening', 'Friday evening'], ['sat-afternoon', 'Saturday afternoon'], ['sun-afternoon', 'Sunday afternoon']],
};
let fieldSequence = 0;

// One editor owns one observed profile revision and one frozen uncertain PUT.
export function mountNearbyPublication({ root, handle, podId, isCurrent = () => true, onBack, onSaved, onUnavailable }) {
  const doc = root.ownerDocument, win = doc.defaultView, panel = doc.createElement('section');
  panel.className = 'nearby-view nearby-publication'; root.append(panel);
  let closed = false, base, draft, busy = false, uncertain, locationEpoch = 0, locationPending = false, locationReady = false, preview = false, allowLeave = false;
  let nativeLocation = false;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const button = (text, action) => { const el = node('button', text); el.type = 'button'; el.addEventListener('click', action); return el; };
  const attached = () => !closed && isCurrent();
  const current = () => attached() && handle.isCurrent();
  const retired = error => {
    if (!attached()) return true;
    if (['NEARBY_AUTH', 'NEARBY_STALE'].includes(error?.code) || !handle.isCurrent()) { close(); onUnavailable?.(); return true; }
    return false;
  };
  const changed = () => !!base && JSON.stringify(desired(base)) !== JSON.stringify(draft);
  const message = node('p'); message.setAttribute('role', 'status');
  const body = node('div'), retry = button('Retry same change', () => void save(uncertain, true)); retry.hidden = true;
  const leave = button('Discard draft and return', () => {
    locationEpoch++; allowLeave = true;
    if (uncertain) { handle.close(); onUnavailable?.(); } else onBack?.();
  }); leave.hidden = true;
  panel.append(message, retry, leave, body);
  function controls() {
    for (const el of body.querySelectorAll('button,input,textarea,select')) {
      if (el.tagName === 'BUTTON' || el.tagName === 'SELECT' || el.type === 'checkbox') el.disabled = busy || !!uncertain;
      else el.readOnly = busy || !!uncertain;
    }
    retry.hidden = !uncertain; retry.disabled = busy;
  }
  function heading(text) { const el = node('h3', text); el.tabIndex = -1; body.append(el); if (!doc.hidden) el.focus({ preventScroll: true }); }
  function field(form, label, key, max, multiline = false) {
    const holder = node('label', label), input = node(multiline ? 'textarea' : 'input'); holder.className = 'select-field';
    input.id = 'nearby-public-' + ++fieldSequence; holder.htmlFor = input.id; input.maxLength = max; input.value = draft[key];
    if (multiline) input.rows = 3;
    input.addEventListener('input', () => { draft[key] = input.value; }); holder.append(input); form.append(holder); return input;
  }
  function checkbox(parent, label, key, action) {
    const holder = node('label'), input = node('input'); input.type = 'checkbox'; input.checked = draft[key]; holder.className = 'nearby-check';
    input.addEventListener('change', () => { draft[key] = input.checked; action?.(input); }); holder.append(input, doc.createTextNode(label)); parent.append(holder); return input;
  }
  const read = () => podId ? handle.ownPod(podId) : handle.profile();
  async function reload() {
    if (!current() || busy || uncertain) return;
    busy = true; controls();
    try { const data = await read(); if (!current()) return; base = data.profile; draft = desired(base); preview = false; locationReady = base.discoverable; locationEpoch++; render(); }
    catch (error) { if (!retired(error)) message.textContent = error.message; }
    finally { busy = false; if (current()) controls(); }
  }
  async function save(change, retrying = false) {
    if (!current() || busy || !change) return;
    const previous = uncertain; busy = true; controls(); message.textContent = 'Saving…';
    try {
      const data = await (retrying ? handle.retry() : podId ? handle.savePodProfile(podId, change) : handle.saveProfile(change));
      if (!current()) return;
      uncertain = null; base = data.profile; draft = desired(base); preview = false; locationReady = base.discoverable; locationEpoch++;
      busy = false; render(); message.textContent = base.discoverable ? base.acceptChallenges ? 'Listing published. Visible in Nearby.' : 'Listing saved. Hidden from Nearby while receiving challenges is off.' : 'Saved privately. Your listing is withdrawn.'; onSaved?.(structuredClone(base));
    } catch (error) {
      if (retired(error)) return;
      uncertain = error.code === 'NEARBY_UNKNOWN' ? change : previous;
      message.textContent = error.message;
      if (error.code === 'NEARBY_CONFLICT') {
        const refresh = button('Reload saved listing', () => {
          if (!changed()) { void reload(); return; }
          message.textContent = 'Your draft is still here. Discard it before reloading saved settings.';
          body.append(button('Discard draft and reload', () => void reload()));
        });
        body.append(refresh);
      }
    } finally { busy = false; if (current()) controls(); }
  }
  function render() {
    body.replaceChildren(); leave.hidden = true; leave.textContent = 'Discard draft and return'; message.textContent = '';
    heading(preview ? 'Preview' : podId ? 'Pod public listing' : 'My public listing');
    if (preview) {
      const labels = key => preferenceOptions[key].filter(([tag]) => draft[key].includes(tag)).map(([, label]) => label).join(', ') || 'None';
      body.append(node('p', draft.discoverable ? 'Public fields chosen for this listing:' : 'These settings stay private.'), node('h4', draft.displayName || 'No public name'),
        node('p', draft.introduction), node('p', 'Area: ' + (nearbyFixtureAreas.find(row => row.id === draft.areaId)?.label ?? 'None')),
        node('p', 'Deck expectations: ' + labels('deckExpectations')), node('p', 'Usually free (provisional): ' + labels('availability')),
        node('p', draft.acceptChallenges ? 'Receive new challenges: on' : 'Receive new challenges: off'),
        node('p', 'Your private account details, Pod roster, history and precise location are not included.'));
      if (draft.discoverable && !draft.acceptChallenges) body.append(node('p', 'This listing will stay hidden from Nearby while receiving challenges is off.'));
      const change = { expectedRevision: base.revision, ...structuredClone(draft) };
      body.append(button(draft.discoverable ? 'Publish listing' : 'Save private settings', () => void save(change)), button('Back to edit', () => { preview = false; render(); })); controls(); return;
    }
    body.append(node('p', 'Fictional local preview. Only your chosen public name, short introduction, coarse playing area, deck expectations and usual times are published. Receiving challenges is a separate choice.'));
    body.append(node('p', base.discoverable ? base.acceptChallenges ? 'Currently visible in Nearby.' : 'Publication is on. Hidden from Nearby while receiving challenges is off.' : 'Currently private. Your listing is withdrawn.'));
    const form = node('form'); form.setAttribute('aria-label', 'Public listing settings'); body.append(form);
    if (!podId) form.append(node('p', 'Turning on discoverability uses one device location reading in this local preview. Only its fictional coarse area ID is sent.'));
    const discoverable = checkbox(form, 'Be discoverable', 'discoverable', input => {
      locationEpoch++; locationPending = false;
      if (!input.checked) {
        if (base.discoverable) void save({ expectedRevision: base.revision, ...desired(base), discoverable: false });
        else message.textContent = '';
      } else if (!podId) {
        locationReady = false;
        requestLocation();
      }
    });
    const areaLabel = node('p');
    function requestLocation() {
      if (!current()) return;
      const epoch = locationEpoch; locationPending = true; message.textContent = 'Finding a fictional coarse area…';
      const valid = () => current() && epoch === locationEpoch && locationPending && draft.discoverable;
      const denied = () => { if (!valid()) return; locationPending = false; locationReady = false; draft.discoverable = false; discoverable.checked = false; updateLocation(); message.textContent = 'A usable area was not found. You remain private. Choose a city or ZIP in Nearby to browse privately.'; };
      const { hostname, pathname, search } = win.location;
      // Fictional coordinates are for the loopback app only.
      if (!nativeLocation || hostname !== '127.0.0.1' || !['/', '/index.html'].includes(pathname) || search) { denied(); return; }
      try {
        win.navigator.geolocation.getCurrentPosition(position => {
          if (!valid()) return;
          const areaId = fixtureAreaFromCoordinates(position?.coords?.latitude, position?.coords?.longitude);
          if (!areaId) { denied(); return; }
          draft.areaId = areaId; locationPending = false; locationReady = true; updateLocation(); message.textContent = 'Coarse area selected. Preview your public fields before publishing.';
        }, denied, { enableHighAccuracy: false, maximumAge: 0, timeout: 10000 });
      } catch { denied(); }
    }
    function updateLocation() {
      areaLabel.textContent = 'Playing area: ' + (nearbyFixtureAreas.find(row => row.id === draft.areaId)?.label ?? 'Not selected');
    }
    if (podId) {
      const holder = node('label', 'Public playing area'), select = node('select'); holder.className = 'select-field'; select.setAttribute('aria-label', 'Public playing area');
      select.append(new Option('Choose a fictional area', '')); for (const area of nearbyFixtureAreas) select.append(new Option(area.label, area.id)); select.value = draft.areaId ?? '';
      select.addEventListener('change', () => { draft.areaId = select.value || null; }); holder.append(select); form.append(holder);
    } else {
      form.append(areaLabel); updateLocation();
    }
    checkbox(form, 'Receive new challenges', 'acceptChallenges');
    field(form, 'Public name', 'displayName', 64); field(form, 'Short introduction', 'introduction', 160, true);
    for (const [key, title] of [['deckExpectations', 'Deck expectations'], ['availability', 'Usually free (provisional)']]) {
      const options = preferenceOptions[key];
      const group = node('fieldset'); group.append(node('legend', title));
      for (const [value, label] of options) {
        const holder = node('label'), input = node('input'); input.type = 'checkbox'; input.checked = draft[key].includes(value);
        input.addEventListener('change', () => { draft[key] = options.map(([tag]) => tag).filter(tag => tag === value ? input.checked : draft[key].includes(tag)); });
        holder.append(input, doc.createTextNode(label)); group.append(holder);
      }
      form.append(group);
    }
    let composing = false; form.addEventListener('compositionstart', () => { composing = true; }); form.addEventListener('compositionend', () => { composing = false; });
    form.addEventListener('submit', event => {
      event.preventDefault(); if (composing || busy || uncertain || !current()) return;
      draft.displayName = clean(draft.displayName); draft.introduction = clean(draft.introduction);
      if (draft.discoverable && (!draft.displayName || !draft.areaId || !podId && !locationReady)) { message.textContent = 'Choose a public name and a usable playing area before Preview.'; return; }
      if (/[\p{Cc}\p{Cf}]/u.test(draft.displayName + draft.introduction)) { message.textContent = 'Use plain text without hidden formatting in public fields.'; return; }
      preview = true; locationEpoch++; locationPending = false; render();
    });
    const submit = node('button', 'Preview listing'); submit.type = 'submit'; form.append(submit);
    if (base.discoverable) body.append(button('Withdraw listing', () => { locationEpoch++; void save({ expectedRevision: base.revision, ...desired(base), discoverable: false }); }));
    controls();
  }
  function canClose() {
    if (allowLeave || !changed() && !busy && !uncertain) return true;
    message.textContent = uncertain ? 'This change may have worked. Retry the same change, or discard this device’s draft and leave.' : 'Your listing draft is still here. Return to editing, or discard it.';
    leave.hidden = false; leave.focus({ preventScroll: true }); return false;
  }
  function close() { if (closed) return; closed = true; locationEpoch++; uncertain = null; draft = null; base = null; panel.remove(); }
  const ready = (async () => {
    try {
      const playerCapability = await handle.opened;
      const capability = podId ? await handle.podCapability() : playerCapability; if (!current()) return;
      if (!capability?.syntheticOnly) { onUnavailable?.(); return; }
      nativeLocation = !podId && playerCapability?.nativeLocation === true;
      await reload();
    } catch (error) { if (!retired(error)) { message.textContent = error.message; onUnavailable?.(); } }
  })();
  return { ready, close, canClose, back() { if (preview && !busy && !uncertain) { preview = false; render(); } else if (canClose()) onBack?.(); return true; }, isDirty: changed };
}
