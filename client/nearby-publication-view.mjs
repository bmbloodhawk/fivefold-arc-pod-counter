import { appendNearbyPreferences, nearbyOptions } from './nearby-preferences.mjs?v=2';
import { nearbyFixtureAreas, fixtureAreaFromCoordinates, nearestPlayingArea, appendAreaCredit } from './nearby-areas.mjs?v=2';

const fields = ['discoverable', 'acceptChallenges', 'areaId', 'displayName', 'introduction', 'deckExpectations', 'availability'];
const desired = profile => ({ ...Object.fromEntries(fields.map(key => [key, structuredClone(profile[key])])),
  ...(profile.matching ? { matching: structuredClone(profile.matching) } : {}) });
const comboLabels = { unknown: 'Unknown', none: 'None', incidental: 'Incidental', supported: 'Built to find it' };
const disruptionLabels = { chaos: 'Chaos', control: 'Control', stax: 'Stax', 'resource-denial': 'Resource denial' };
const turns = Array.from({ length: 21 }, (_, i) => i);
const clean = value => value.normalize('NFC').trim();
let fieldSequence = 0;

// One editor owns one observed profile revision and one frozen uncertain PUT.
export function mountNearbyPublication({ root, handle, podId, publicFromVersion, isCurrent = () => true, onBack, onSaved, onUnavailable }) {
  const doc = root.ownerDocument, win = doc.defaultView, panel = doc.createElement('section');
  panel.className = 'nearby-view nearby-publication'; root.append(panel);
  let closed = false, base, draft, busy = false, uncertain, locationEpoch = 0, locationPending = false, locationReady = false, preview = false, allowLeave = false;
  let nativeLocation = false, areas = nearbyFixtureAreas, fictional = true, manual = Boolean(podId);
  let conflict = false, visibilityToggle, postDraft = null;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const button = (text, action) => { const el = node('button', text); el.type = 'button'; el.addEventListener('click', action); return el; };
  const attached = () => !closed && isCurrent();
  const current = () => attached() && handle.isCurrent();
  const retired = error => {
    if (!attached()) return true;
    if (['NEARBY_AUTH', 'NEARBY_STALE'].includes(error?.code) || !handle.isCurrent()) { close(); onUnavailable?.(); return true; }
    return false;
  };
  const changed = () => Boolean(postDraft?.text) || !!base && JSON.stringify(desired(base)) !== JSON.stringify(draft);
  const message = node('p'); message.setAttribute('role', 'status'); message.tabIndex = -1;
  function showError(text) { message.textContent = text; if (!doc.hidden) message.focus(); }
  const body = node('div'), retry = button('Retry same change', () => postDraft ? void publishPost(true) : void save(uncertain, true)); retry.hidden = true;
  const leave = button('Discard draft and return', () => {
    locationEpoch++; allowLeave = true;
    if (uncertain) { handle.close(); onUnavailable?.(); } else onBack?.();
  }); leave.hidden = true;
  panel.append(message, retry, leave, body);
  function controls() {
    for (const el of body.querySelectorAll('button,input,textarea,select')) {
      if (el.tagName === 'BUTTON' || el.tagName === 'SELECT' || el.type === 'checkbox') el.disabled = busy || !!uncertain || (conflict && el === visibilityToggle);
      else el.readOnly = busy || !!uncertain;
    }
    retry.hidden = !uncertain; retry.disabled = busy;
  }
  function heading(text) { const el = node('h3', text); el.tabIndex = -1; body.append(el); if (!doc.hidden) el.focus(); }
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
    try { const data = await read(); if (!current()) return; base = data.profile; draft = desired(base); conflict = false; preview = false; locationReady = base.discoverable; locationEpoch++; render(); }
    catch (error) { if (!retired(error)) message.textContent = error.message; }
    finally { busy = false; if (current()) controls(); }
  }
  async function save(change, retrying = false) {
    if (!current() || busy || conflict || !change) return;
    const withdrawing = base.discoverable && !change.discoverable && !preview;
    const previous = uncertain; busy = true; controls(); message.textContent = 'Saving…';
    try {
      const data = await (retrying ? handle.retry() : podId ? handle.savePodProfile(podId, change) : handle.saveProfile(change));
      if (!current()) return;
      // Withdrawal sends only the last published fields. Keep edits on this
      // device until the player explicitly previews and saves them.
      uncertain = null; base = data.profile;
      if (withdrawing) draft.discoverable = false;
      else draft = desired(base);
      preview = false; locationReady = base.discoverable; locationEpoch++;
      busy = false; render();
      message.textContent = base.discoverable
        ? base.acceptChallenges || base.matching ? 'Listing published. Visible in Nearby.' : 'Listing saved. Hidden from Nearby while receiving challenges is off.'
        : changed() ? 'Listing withdrawn. Your edits are still here and haven’t been saved.' : 'Saved privately. Your listing is withdrawn.';
      onSaved?.(structuredClone(base));
    } catch (error) {
      if (retired(error)) return;
      uncertain = error.code === 'NEARBY_UNKNOWN' ? change : previous;
      if (withdrawing) draft.discoverable = base.discoverable;
      conflict = error.code === 'NEARBY_CONFLICT' && !uncertain;
      if (withdrawing || conflict || uncertain) render();
      message.textContent = conflict ? (withdrawing ? 'Withdrawal unconfirmed.' : 'Your changes were not saved.')
        : (withdrawing ? 'Withdrawal unconfirmed. Your listing may still be visible. ' : '') + error.message;
      message.focus();
    } finally { busy = false; if (current()) controls(); }
  }
  async function publishPost(retrying = false) {
    if (!current() || busy || !postDraft?.preview || !!uncertain !== retrying) return;
    busy = true; controls(); message.textContent = 'Publishing…';
    try {
      if (retrying) await handle.retry();
      else await handle.createPublicPodPost({ podId, publicationRevision: base.revision, publicFromVersion,
        createRequestId: postDraft.id, text: postDraft.text });
      if (!current()) return;
      postDraft = null; uncertain = null; render();
      message.textContent = 'Published to this Pod and its Nearby listing.';
    } catch (error) {
      if (retired(error)) return;
      if (error.code === 'NEARBY_UNKNOWN') uncertain = postDraft;
      showError(uncertain ? 'Publication is unconfirmed. Retry the same change before posting again.' : 'Could not publish. Reopen Pod settings to check visibility and the listing.');
    } finally { busy = false; if (current()) controls(); }
  }
  function composePost() {
    if (!current() || busy || uncertain) return;
    if (!postDraft && changed()) { showError('Save or discard your listing edits before writing a public post.'); return; }
    postDraft ??= { text: '', preview: false };
    body.replaceChildren(); message.textContent = ''; leave.hidden = true;
    heading(postDraft.preview ? 'Preview public post' : 'New public post');
    body.append(node('h4', base.displayName), node('p', 'Nearby players will see this text under the Pod name. Members will also see it in Discussions under your name. Leave out private details.'));
    if (postDraft.preview) {
      const card = node('article'), copy = node('p', postDraft.text);
      card.className = 'nearby-card'; copy.style.whiteSpace = 'pre-wrap'; card.append(copy);
      const publish = button('Publish public post', () => void publishPost());
      publish.className = 'primary-action';
      const edit = button('Edit post', () => { postDraft.preview = false; composePost(); });
      edit.className = 'secondary-action';
      body.append(card, node('p', 'Editing this post later removes it from Nearby. Replies stay in the Pod.'), publish, edit);
    } else {
      const label = node('label', 'Post text · 500 characters maximum'), input = node('textarea');
      label.className = 'select-field'; input.rows = 5; input.maxLength = 500; input.value = postDraft.text;
      input.addEventListener('input', () => { if (postDraft && !busy && !uncertain) postDraft.text = input.value; });
      label.append(input);
      const previewPost = button('Preview public post', () => {
        if (!postDraft || busy || uncertain || !current()) return;
        const text = clean(input.value);
        if (!text || text.length > 500 || /[\p{Cf}\p{Cc}]/u.test(text.replaceAll('\n', ''))) { showError('Enter plain text up to 500 characters.'); return; }
        postDraft = { text, preview: true, id: globalThis.crypto.randomUUID() }; composePost();
      });
      previewPost.className = 'primary-action';
      body.append(label, previewPost);
    }
    const discard = button('Discard post', () => { if (!busy && !uncertain) { postDraft = null; render(); } });
    discard.className = 'text-action'; body.append(discard);
    controls();
  }
  function render() {
    body.replaceChildren(); leave.hidden = true; leave.textContent = 'Discard draft and return'; message.textContent = '';
    heading(preview ? 'Preview' : podId ? 'Pod public listing' : 'My public listing');
    const confirmed = !conflict && !uncertain;
    // Back and Preview must not turn the stale profile into a visibility claim.
    if (conflict) {
      const discard = button('Discard draft and reload', () => void reload());
      discard.hidden = true;
      body.append(node('p', 'The saved listing changed. It may still be visible. Reload to check before changing visibility.'),
        button('Reload saved listing', () => {
          if (!changed()) { void reload(); return; }
          message.textContent = 'Your draft is still here. Discard it before reloading saved settings.';
          discard.hidden = false;
          discard.focus();
        }), discard);
    }
    if (preview) {
      const labels = key => nearbyOptions[key].filter(([tag]) => draft[key].includes(tag)).map(([, label]) => label).join(', ') || 'None';
      const description = confirmed ? (draft.discoverable ? 'Public fields chosen for this listing:' : 'These settings stay private.')
        : uncertain ? 'Listing changes awaiting confirmation' : 'Your unsaved draft';
      body.append(node('p', description), node('h4', draft.displayName || 'No public name'),
        node('p', draft.introduction), node('p', 'Area: ' + (areas.find(row => row.id === draft.areaId)?.label ?? 'None')),
        node('p', 'Deck expectations: ' + labels('deckExpectations')), node('p', 'Usually free: ' + labels('availability')),
        node('p', draft.acceptChallenges ? 'Receive new challenges: on' : 'Receive new challenges: off'),
        node('p', 'Your private account details, Pod roster, history and precise location are not included.'));
      if (confirmed && podId && draft.discoverable && draft.acceptChallenges) {
        body.append(node('p', 'Players can privately follow this public listing. Hiding the listing ends those follows.'));
      }
      if (draft.matching) {
        const { bracket, pace, consistency } = draft.matching;
        body.append(node('p', 'Public matching preferences: bracket ' + (bracket || 'unknown') + ', win threat ' + (pace ? 'turn ' + pace : 'unknown') + ', consistency ' + consistency + '.'));
        if (draft.matching.disruption) {
          const { earliest, combo, disruption } = draft.matching;
          body.append(node('p', 'Earliest win threat: ' + (earliest ? 'turn ' + earliest : 'unknown')
            + '. Infinite combo: ' + comboLabels[combo] + '. Disruption: '
            + (disruption.map(tag => disruptionLabels[tag]).join(', ') || 'not specified') + '.'));
        }
        if (!draft.acceptChallenges && draft.discoverable) body.append(node('p', 'Only mutual matches can send new Nearby requests.'));
      }
      if (base.matching && changed()) body.append(node('p', 'Changing your listing clears existing interests and matches. Sent requests remain separate.'));
      if (confirmed && draft.discoverable && !draft.acceptChallenges && !draft.matching) body.append(node('p', 'This listing will stay hidden from Nearby while receiving challenges is off.'));
      const change = { expectedRevision: base.revision, ...structuredClone(draft) };
      if (confirmed) {
        const publish = button(draft.discoverable ? 'Publish listing' : 'Save private settings', () => {
          if (current() && body.contains(publish)) void save(change);
        });
        body.append(publish);
      }
      body.append(button('Back to edit', () => { preview = false; render(); })); controls(); return;
    }
    body.append(node('p', (fictional ? 'Fictional playtest. ' : '') + 'Published fields include your public name, short introduction, playing area, deck preferences and usual times. Receiving challenges is a separate choice.'));
    if (confirmed) {
      const visibility = !base.discoverable ? 'Your listing was private at the last check.'
        : base.acceptChallenges || base.matching ? 'Your listing was visible in Nearby at the last check.'
        : 'Your listing was hidden at the last check because receiving challenges was off.';
      body.append(node('p', visibility));
      if (podId && Number.isSafeInteger(publicFromVersion) && publicFromVersion > 0 && typeof handle.createPublicPodPost === 'function') {
        if (base.discoverable && base.acceptChallenges) {
          const create = button('New public post', composePost);
          create.className = 'secondary-action'; body.append(create);
        }
        else body.append(node('p', 'Public posts require a visible Nearby listing. Posting is optional.'));
      }
    }
    const form = node('form'); form.setAttribute('aria-label', 'Public listing settings'); body.append(form);
    if (!manual) form.append(node('p', fictional ? 'Turning on discoverability uses one device location reading in this local preview. Only its fictional coarse area ID is sent.'
      : 'Turning on discoverability checks your location once. Only the nearest supported town is shared. Check it before publishing.'));
    if (!fictional) appendAreaCredit(form);
    const discoverable = checkbox(form, 'Be discoverable', 'discoverable', input => {
      locationEpoch++; locationPending = false;
      if (!input.checked) {
        if (base.discoverable) void save({ expectedRevision: base.revision, ...desired(base), discoverable: false });
        else message.textContent = '';
      } else if (!manual) {
        locationReady = false;
        requestLocation();
      }
    });
    const areaLabel = node('p');
    visibilityToggle = discoverable;
    function requestLocation() {
      if (!current()) return;
      const epoch = locationEpoch; locationPending = true; message.textContent = fictional ? 'Finding a fictional coarse area…' : 'Finding the nearest playing area…';
      const valid = () => current() && epoch === locationEpoch && locationPending && draft.discoverable;
      const denied = () => { if (!valid()) return; locationPending = false; locationReady = false; draft.discoverable = false; discoverable.checked = false; updateLocation(); message.textContent = 'A usable area was not found. Nothing was published by this attempt. Choose a city or ZIP in Nearby to browse privately.'; };
      const { hostname, pathname, search } = win.location;
      // Fictional coordinates are for the loopback app only.
      if (!nativeLocation || (fictional ? hostname !== '127.0.0.1' : !win.isSecureContext) || !['/', '/index.html'].includes(pathname) || search) { denied(); return; }
      try {
        win.navigator.geolocation.getCurrentPosition(position => {
          if (!valid()) return;
          const { latitude, longitude } = position?.coords ?? {};
          const areaId = fictional ? fixtureAreaFromCoordinates(latitude, longitude) : nearestPlayingArea(areas, latitude, longitude);
          if (!areaId) { denied(); return; }
          draft.areaId = areaId; locationPending = false; locationReady = true; updateLocation(); message.textContent = 'Coarse area selected. Preview your public fields before publishing.';
        }, denied, { enableHighAccuracy: false, maximumAge: 0, timeout: 10000 });
      } catch { denied(); }
    }
    function updateLocation() {
      areaLabel.textContent = 'Playing area: ' + (areas.find(row => row.id === draft.areaId)?.label ?? 'Not selected');
    }
    if (manual) {
      const holder = node('label', 'Public playing area'), select = node('select'); holder.className = 'select-field'; select.setAttribute('aria-label', 'Public playing area');
      select.append(new Option(fictional ? 'Choose a fictional area' : 'Choose a playing area', '')); for (const area of areas) select.append(new Option(area.label, area.id)); select.value = draft.areaId ?? '';
      select.addEventListener('change', () => { draft.areaId = select.value || null; }); holder.append(select); form.append(holder);
    } else {
      form.append(areaLabel); updateLocation();
    }
    checkbox(form, 'Receive new challenges', 'acceptChallenges');
    if (!podId) {
      const holder = node('label'), toggle = node('input'), preferences = node('div');
      toggle.type = 'checkbox'; toggle.checked = !!draft.matching; holder.className = 'nearby-check';
      holder.append(toggle, doc.createTextNode('Allow mutual matching'));
      form.append(holder, node('p', 'Interest stays private until you both choose it. For matches only, turn off Receive new challenges. Editing or withdrawing your listing clears matches.'), preferences);
      function editMatching() {
        preferences.replaceChildren();
        if (!draft.matching) return;
        preferences.append(node('p', 'Optional public deck estimates. Leave any unknown.'));
        function select(key, label, values, parent = preferences, labels) {
          const wrapper = node('label', label), field = node('select');
          wrapper.className = 'select-field';
          for (const value of values) {
            const option = node('option', labels?.[value] ?? String(value || 'Unknown'));
            option.value = String(value); field.append(option);
          }
          field.value = String(draft.matching[key]);
          field.addEventListener('change', () => {
            if (body.contains(field)) draft.matching[key] = ['consistency', 'combo'].includes(key) ? field.value : Number(field.value);
          });
          wrapper.append(field); parent.append(wrapper);
        }
        select('bracket', 'Commander bracket', [0, 1, 2, 3, 4, 5]);
        select('pace', 'Usual turn to threaten a win', turns);
        select('consistency', 'How consistently the deck does this', ['unknown', 'low', 'medium', 'high']);
        const label = node('label'), share = node('input'), details = node('div');
        label.className = 'nearby-check';
        share.type = 'checkbox'; share.checked = !!draft.matching.disruption;
        label.append(share, doc.createTextNode('Share extra deck details on my listing'));
        preferences.append(label, details);
        function editDetails() {
          details.replaceChildren();
          if (!share.checked) return;
          details.append(node('p', 'Anyone who sees your listing can see these estimates. Your decklist stays private.'));
          select('earliest', 'Earliest possible win threat, even if rare', turns, details);
          select('combo', 'Infinite combo plan', Object.keys(comboLabels), details, comboLabels);
          const group = node('fieldset');
          group.append(node('legend', 'Disruption this deck uses'), node('p', 'Leave unchecked to skip.'));
          for (const [tag, title] of Object.entries(disruptionLabels)) {
            const option = node('label'), input = node('input');
            option.className = 'nearby-check';
            input.type = 'checkbox'; input.checked = draft.matching.disruption.includes(tag);
            input.addEventListener('change', () => {
              if (!body.contains(input)) return;
              draft.matching.disruption = Object.keys(disruptionLabels).filter(key =>
                key === tag ? input.checked : draft.matching.disruption.includes(key));
            });
            option.append(input, doc.createTextNode(title)); group.append(option);
          }
          details.append(group);
        }
        share.addEventListener('change', () => {
          if (!body.contains(share)) return;
          if (share.checked) Object.assign(draft.matching, { earliest: 0, combo: 'unknown', disruption: [] });
          else {
            delete draft.matching.earliest;
            delete draft.matching.combo;
            delete draft.matching.disruption;
          }
          editDetails();
        });
        editDetails();
      }
      toggle.addEventListener('change', () => {
        if (!body.contains(toggle)) return;
        if (toggle.checked) draft.matching = { bracket: 0, pace: 0, consistency: 'unknown' };
        else delete draft.matching;
        editMatching();
      });
      editMatching();
    }
    field(form, 'Public name', 'displayName', 64); field(form, 'Short introduction', 'introduction', 160, true);
    appendNearbyPreferences(form, draft);
    let composing = false; form.addEventListener('compositionstart', () => { composing = true; }); form.addEventListener('compositionend', () => { composing = false; });
    form.addEventListener('submit', event => {
      event.preventDefault(); if (composing || busy || uncertain || !current()) return;
      draft.displayName = clean(draft.displayName); draft.introduction = clean(draft.introduction);
      if (draft.discoverable && (!draft.displayName || !areas.some(area => area.id === draft.areaId) || !manual && !locationReady)) { showError(!draft.displayName ? 'Enter a public name before Preview.' : 'Choose a playing area before Preview.'); return; }
      if (/[\p{Cc}\p{Cf}]/u.test(draft.displayName + draft.introduction)) { showError('Use plain text without hidden formatting in public fields.'); return; }
      if (draft.matching?.pace && draft.matching.earliest > draft.matching.pace) {
        showError('The earliest win threat cannot be later than the usual turn. Check both turns or choose Unknown.');
        return;
      }
      preview = true; locationEpoch++; locationPending = false; render();
    });
    const submit = node('button', 'Preview listing'); submit.type = 'submit'; form.append(submit);
    if (!conflict && base.discoverable) body.append(button('Withdraw listing', () => { locationEpoch++; void save({ expectedRevision: base.revision, ...desired(base), discoverable: false }); }));
    controls();
  }
  function canClose() {
    if (postDraft && busy) return false;
    if (allowLeave || !changed() && !busy && !uncertain) return true;
    message.textContent = uncertain ? 'This change may have worked. Retry the same change, or discard this device’s draft and leave.' : postDraft ? 'Your public post draft is still here. Return to editing, or discard it.' : 'Your listing draft is still here. Return to editing, or discard it.';
    leave.hidden = false; leave.focus({ preventScroll: true }); return false;
  }
  function close() { if (closed) return; closed = true; locationEpoch++; uncertain = null; postDraft = null; draft = null; base = null; panel.remove(); }
  const ready = (async () => {
    try {
      const playerCapability = await handle.opened;
      const capability = podId ? await handle.podCapability() : playerCapability; if (!current()) return;
      if (!capability?.enabled || !playerCapability?.enabled) { onUnavailable?.(); return; }
      areas = playerCapability.areas ?? nearbyFixtureAreas;
      fictional = playerCapability.syntheticOnly !== false;
      // A scoped staging exercise uses fictional towns without reading the participant's location.
      manual = Boolean(podId) || Boolean(fictional && playerCapability.areas);
      nativeLocation = !podId && playerCapability?.nativeLocation === true;
      await reload();
    } catch (error) { if (!retired(error)) { message.textContent = error.message; onUnavailable?.(); } }
  })();
  return { ready, close, canClose, back() { if (postDraft?.preview && !busy && !uncertain) { postDraft.preview = false; composePost(); } else if (preview && !busy && !uncertain) { preview = false; render(); } else if (canClose()) onBack?.(); return true; }, isDirty: changed };
}
