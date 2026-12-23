import { disruptionLevels, playstyleLabels, playModeLabels, playerSkillLabels, validMatching, validRosterCommander } from './nearby-matching.mjs?v=7';
import { appendNearbyPreferences, nearbyOptions } from './nearby-preferences.mjs?v=2';
import { nearbyFixtureAreas, fixtureAreaFromCoordinates, nearestPlayingArea, appendAreaCredit } from './nearby-areas.mjs?v=3';

const fields = ['discoverable', 'acceptChallenges', 'areaId', 'displayName', 'introduction', 'deckExpectations', 'availability'];
const desired = profile => ({ ...Object.fromEntries(fields.map(key => [key, structuredClone(profile[key])])),
  ...(profile.matching ? { matching: structuredClone(profile.matching) } : {}) });
const comboLabels = { unknown: 'Unknown', none: 'None', incidental: 'Incidental', supported: 'Built to find it' };
const disruptionLabels = { chaos: 'Chaos', control: 'Control', stax: 'Stax', 'resource-denial': 'Resource denial' };
const turns = Array.from({ length: 21 }, (_, i) => i);
const clean = value => value.normalize('NFC').trim();
let fieldSequence = 0;

// One editor owns one observed profile revision and one frozen uncertain PUT.
export function mountNearbyPublication({ root, handle, podId, publicFromVersion, deckChoices = [], reviewReceipts, rosterEnabled = false, isCurrent = () => true, onBack, onSaved, onUnavailable }) {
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
  // Provenance stays local and follows a row through edits and reordering.
  // Saved profiles are fresh objects, so they never inherit this warning.
  const copiedRows = new WeakSet(), copyNotice = node('p');
  let deckPicker, choicesRetired = false;
  copyNotice.setAttribute('role', 'status');
  copyNotice.hidden = true;
  const links = new WeakMap(), reminders = node('div');
  let savedLinks = [], pendingLinks;
  panel.append(message, retry, leave, copyNotice, reminders, body);
  const draftLinks = () => (draft?.matching?.roster ?? []).map(row => links.get(row) ?? null);
  const dirty = () => changed() || draftLinks().some((link, i) => link !== (savedLinks[i] ?? null));
  function bindLinks() {
    draft.matching?.roster?.forEach((row, i) => {
      if (savedLinks[i]) links.set(row, savedLinks[i]);
    });
  }
  function restoreLinks() {
    savedLinks = [];
    const size = draft.matching?.roster?.length;
    if (!reviewReceipts || !size) return;
    try {
      const saved = reviewReceipts.read(base.revision, size);
      if (saved?.length === size) savedLinks = saved.map(source => source ? { source } : null);
      bindLinks();
    } catch { /* A private device preference must not prevent editing. */ }
  }
  function storeLinks(next) {
    if (!savedLinks.some(Boolean) && !next.some(Boolean)) return true;
    try { return reviewReceipts.write(base.revision, next.map(link => link?.source ?? null)) === true; }
    catch { return false; }
  }
  function copySummary(commander, source) {
    // Copy only the reviewed summary fields. Keep the private selection,
    // card list, calculated minimum and library metadata off the listing.
    const row = { commander, bracket: source.bracket ?? 0, pace: source.pace ?? 0,
      consistency: source.consistency ?? 'unknown', earliest: source.earliest ?? 0,
      combo: source.combo ?? 'unknown', disruption: [...(source.disruption ?? [])] };
    if (typeof source.disruptionLevel === 'string' && Object.hasOwn(disruptionLevels, source.disruptionLevel)) {
      row.disruptionLevel = source.disruptionLevel;
    }
    if (typeof source.playstyle === 'string' && Object.hasOwn(playstyleLabels, source.playstyle)) {
      row.playstyle = source.playstyle;
    }
    return row;
  }
  function compareSummary(row) {
    const turn = value => value ? 'turn ' + value : 'unknown';
    return [row.commander || 'No commander', 'Bracket ' + (row.bracket || 'unknown'),
      'Usual threat ' + turn(row.pace), 'Earliest ' + turn(row.earliest), 'Consistency ' + row.consistency,
      'Combo ' + comboLabels[row.combo], 'Playstyle ' + (playstyleLabels[row.playstyle] ?? 'unspecified'),
      'Disruption ' + (disruptionLevels[row.disruptionLevel] ?? 'unspecified'),
      row.disruption.map(tag => disruptionLabels[tag]).sort().join(', ') || 'No categories specified'].join(' · ');
  }
  function offerRefresh(row, index, link, slot) {
    if (preview || conflict || uncertain || choicesRetired || slot < 0 || !link.source.deckId) return;
    // A saved slot may point to an excluded deck or one outside Tonight.
    // Only the current selection can supply a new copy, never the reminder.
    function locate() {
      try {
        const choices = deckChoices.filter(choice => reviewReceipts.source(choice)?.deckId === link.source.deckId);
        if (choices.length !== 1) return;
        const source = reviewReceipts.source(choices[0]);
        if (reviewReceipts.status(source) === 'current') return { source, choice: choices[0] };
      } catch { /* A disconnected selection cannot refresh a summary. */ }
    }
    const match = locate();
    if (!match) return;
    const { source, choice } = match;
    const details = node('details');
    const title = node('summary', 'Review changes to deck ' + (index + 1));
    const replacement = copySummary(choice.commander, choice.matching);
    const before = JSON.stringify(row);
    const same = compareSummary(row) === compareSummary(replacement)
      && compareSummary(base.matching.roster[slot]) === compareSummary(replacement);
    const use = button(same ? 'Mark reviewed on this device' : 'Replace deck ' + (index + 1) + ' in draft', () => {
      if (!current() || busy || uncertain || conflict || preview || choicesRetired || !reminders.contains(use)
        || links.get(row) !== link || draft.matching?.roster?.[index] !== row) return;
      if (locate()?.choice !== choice || before !== JSON.stringify(row)) {
        showReminders();
        return showError('The selection or draft changed. Review the summary again.');
      }
      const next = { source };
      if (same) {
        const updated = savedLinks.slice();
        updated[slot] = next;
        if (!storeLinks(updated)) return showError('Could not save this reminder on this device.');
        savedLinks = updated;
        links.set(row, next);
        showReminders();
        return showError('Reviewed on this device. Your listing and matches are unchanged.');
      }
      copiedRows.add(replacement);
      links.set(replacement, next);
      draft.matching.roster[index] = replacement;
      render();
      showError('Deck ' + (index + 1) + ' updated in the draft. Check the estimates before publishing.');
    });
    details.append(title, node('strong', 'Current draft'), node('p', compareSummary(row)),
      node('strong', 'My Decks'), node('p', compareSummary(replacement)),
      node('p', same ? 'The summaries agree. You can refresh this reminder without publishing.'
        : 'Replacing this draft also replaces its estimates, including any now marked unknown. Publishing changes clears interests and matches.'), use);
    reminders.append(details);
  }
  function showReminders() {
    reminders.replaceChildren();
    if (!reviewReceipts) return;
    draft?.matching?.roster?.forEach((row, index) => {
      const link = links.get(row);
      if (!link) return;
      const slot = savedLinks.indexOf(link);
      let state;
      if (!choicesRetired) {
        try { state = reviewReceipts.status(link.source); } catch { /* Show unavailable. */ }
      }
      const note = state === 'changed' ? 'My Decks changed. Review this snapshot.'
        : state === 'missing' ? 'The original deck is unavailable. Review this snapshot.'
        : state !== 'current' ? 'Cannot check My Decks right now.'
        : slot < 0 ? 'Reminder starts after saving.' : 'No changes detected.';
      const forget = button('Forget reminder', () => {
        if (!current() || busy || uncertain || conflict || !reminders.contains(forget)) return;
        if (slot >= 0) {
          const next = savedLinks.slice();
          next[slot] = null;
          if (!storeLinks(next)) return showError('Could not forget this reminder on this device.');
          savedLinks = next;
        }
        links.delete(row);
        updateCopyNotice();
        message.textContent = 'Reminder removed on this device. The listing is unchanged.';
      });
      forget.className = 'text-action';
      forget.setAttribute('aria-label', 'Forget reminder for deck ' + (index + 1));
      forget.disabled = busy || !!uncertain || conflict;
      reminders.append(node('p', 'Private reminder · Deck ' + (index + 1) + ' · ' + note), forget);
      if (state === 'changed') offerRefresh(row, index, link, slot);
    });
  }
  function updateCopyNotice() {
    showReminders();
    const affected = choicesRetired && draft?.matching?.roster?.some(row => copiedRows.has(row) || links.has(row));
    copyNotice.hidden = !affected;
    copyNotice.textContent = affected
      ? 'My Decks is no longer connected. Copied summaries are snapshots and may be out of date. Review them before publishing.' : '';
    return affected;
  }
  function removePicker() {
    deckPicker?.querySelector('select')?.replaceChildren();
    deckPicker?.remove();
    deckPicker = undefined;
  }
  function retireDeckChoices() {
    if (choicesRetired || closed) return;
    choicesRetired = true;
    deckChoices = [];
    removePicker();
    // Keep the editor and any in-flight or unconfirmed change intact.
    if (updateCopyNotice() && preview && current() && !busy && !uncertain && !conflict) {
      preview = false;
      render();
    }
  }
  function controls() {
    for (const el of body.querySelectorAll('button,input,textarea,select')) {
      if (el.tagName === 'BUTTON' || el.tagName === 'SELECT' || el.type === 'checkbox') el.disabled = busy || !!uncertain || (conflict && el === visibilityToggle);
      else el.readOnly = busy || !!uncertain;
    }
    for (const el of reminders.querySelectorAll('button')) el.disabled = busy || !!uncertain || conflict;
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
    try { const data = await read(); if (!current()) return; base = data.profile; draft = desired(base); restoreLinks(); conflict = false; preview = false; locationReady = base.discoverable; locationEpoch++; render(); }
    catch (error) { if (!retired(error)) message.textContent = error.message; }
    finally { busy = false; if (current()) controls(); }
  }
  async function save(change, retrying = false) {
    if (!current() || busy || conflict || !change || !!uncertain !== retrying) return;
    const withdrawing = base.discoverable && !change.discoverable && !preview;
    const hadChoices = !choicesRetired;
    if (!retrying) pendingLinks = withdrawing ? savedLinks : draftLinks();
    const previous = uncertain; busy = true; controls(); message.textContent = 'Saving…';
    try {
      const data = await (retrying ? handle.retry() : podId ? handle.savePodProfile(podId, change) : handle.saveProfile(change));
      if (!current()) return;
      // Withdrawal sends only the last published fields. Keep edits on this
      // device until the player explicitly previews and saves them.
      uncertain = null; base = data.profile;
      const stored = storeLinks(pendingLinks);
      savedLinks = stored ? pendingLinks : [];
      pendingLinks = undefined;
      if (withdrawing) draft.discoverable = false;
      else { draft = desired(base); bindLinks(); }
      preview = false; locationReady = base.discoverable; locationEpoch++;
      busy = false; render();
      message.textContent = base.discoverable
        ? base.acceptChallenges || base.matching ? 'Listing published. Visible in Nearby.' : 'Listing saved. Hidden from Nearby while receiving challenges is off.'
        : changed() ? 'Listing withdrawn. Your edits are still here and haven’t been saved.' : 'Saved privately. Your listing is withdrawn.';
      if (!stored) message.textContent += ' Could not update private reminders on this device.';
      onSaved?.(structuredClone(base));
    } catch (error) {
      if (retired(error)) return;
      uncertain = error.code === 'NEARBY_UNKNOWN' ? change : previous;
      if (!uncertain) pendingLinks = undefined;
      if (withdrawing) draft.discoverable = base.discoverable;
      conflict = error.code === 'NEARBY_CONFLICT' && !uncertain;
      const reReview = hadChoices && preview && !conflict && !uncertain && updateCopyNotice();
      if (reReview) preview = false;
      if (withdrawing || conflict || uncertain || reReview) render();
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
  function publicChoice(parent, key, title, options, help, target = draft.matching) {
    const label = node('label', title), field = node('select');
    label.className = 'select-field';
    field.autocomplete = 'off';
    for (const [value, text] of [['', 'Do not share'], ...options]) {
      const option = node('option', text);
      option.value = value;
      field.append(option);
    }
    field.value = String(target[key] ?? '');
    field.addEventListener('change', () => {
      if (!current() || !body.contains(field) || busy || uncertain) return;
      if (field.value === '') delete target[key];
      else target[key] = key === 'skill' ? Number(field.value) : field.value;
    });
    label.append(field);
    parent.append(label, node('p', help));
  }
  function editRoster(parent, select, deckTraits) {
    const section = node('section');
    parent.append(section);
    const matching = draft.matching;
    const turnLabels = turns.map(value => value ? 'Turn ' + value : 'Unknown');
    function action(title, run) {
      const control = button(title, () => {
        if (current() && !busy && !uncertain && body.contains(control)) run();
      });
      return control;
    }
    function append(commander = '', source = {}, copied = false, reminder) {
      if (matching.roster?.length >= 6) return;
      const row = copySummary(commander, source);
      if (copied) copiedRows.add(row);
      if (reminder) links.set(row, { source: reminder });
      (matching.roster ??= []).push(row);
      draw(row);
    }
    function draw(open) {
      removePicker();
      updateCopyNotice();
      const rows = matching.roster ?? [];
      section.replaceChildren(node('h4', 'Public deck summaries · ' + rows.length + ' of 6'),
        node('p', 'Optional. Nearby players can see the commanders and estimates you add. Newer versions match these decks instead of the general estimate above. Your card lists stay private.'));
      rows.forEach((row, i) => {
        const n = i + 1, card = node('details'), title = node('summary');
        const update = () => { title.textContent = 'Deck ' + n + ' · ' + (row.commander || 'Enter commander'); };
        card.open = row === open;
        update();
        const label = node('label', 'Commander ' + n), input = node('input');
        label.className = 'select-field';
        input.value = row.commander; input.maxLength = 160; input.autocomplete = 'off';
        input.addEventListener('input', () => {
          if (!body.contains(input) || busy || uncertain) return;
          if (clean(input.value) !== clean(row.commander) && links.delete(row)) updateCopyNotice();
          row.commander = input.value; update();
        });
        label.append(input); card.append(title, label);
        select('bracket', 'Commander bracket · deck ' + n, [0, 1, 2, 3, 4, 5], card, null, row);
        select('pace', 'Usual threat · deck ' + n, turns, card, turnLabels, row);
        select('consistency', 'Consistency · deck ' + n, ['unknown', 'low', 'medium', 'high'], card, null, row);
        select('earliest', 'Earliest threat · deck ' + n, turns, card, turnLabels, row);
        select('combo', 'Infinite combo plan · deck ' + n, Object.keys(comboLabels), card, comboLabels, row);
        deckTraits(card, row);
        function move(to) {
          rows.splice(i, 1);
          rows.splice(to, 0, row);
          draw(row);
        }
        if (i > 0) card.append(action('Move deck ' + n + ' up', () => move(i - 1)));
        if (n < rows.length) card.append(action('Move deck ' + n + ' down', () => move(i + 1)));
        card.append(action('Remove deck ' + n, () => {
          rows.splice(i, 1);
          if (!rows.length) delete matching.roster;
          draw();
        }));
        section.append(card);
        if (card.open && !doc.hidden) title.focus();
      });
      if (rows.length >= 6) return;
      section.append(action('Add deck summary', () => append()));
      if (!deckChoices?.length) return;
      const label = node('label', 'Copy from My Decks'), picker = node('select');
      label.className = 'select-field'; picker.autocomplete = 'off';
      const empty = node('option', 'Choose a deck'); empty.value = ''; picker.append(empty);
      deckChoices.forEach(({ commander }, i) => {
        const option = node('option', (i + 1) + '. ' + (commander || 'Enter commander'));
        option.value = String(i); picker.append(option);
      });
      picker.value = '';
      label.append(picker);
      deckPicker = node('div');
      section.append(deckPicker);
      deckPicker.append(label, node('p', 'Copy a snapshot to review. Later changes in My Decks won’t update your listing.'));
      const optIn = node('input');
      if (reviewReceipts) {
        const prompt = node('label');
        prompt.className = 'nearby-check';
        optIn.type = 'checkbox'; optIn.checked = false; optIn.autocomplete = 'off';
        picker.addEventListener('change', () => { optIn.checked = false; });
        prompt.append(optIn, doc.createTextNode('Flag later changes on this device'));
        deckPicker.append(prompt, node('small', 'Check for changes when you reopen this editor. No automatic updates or alerts.'));
      }
      deckPicker.append(action('Copy to draft', () => {
          const choice = deckChoices[picker.value];
          if (!choice) return showError('Choose a deck to copy first.');
          let reminder;
          if (reviewReceipts && optIn.checked) {
            try { reminder = reviewReceipts.source(choice); } catch { /* No reliable source. */ }
            if (!reminder) return showError('Cannot track this deck. Uncheck the reminder to copy without it.');
          }
          message.textContent = '';
          append(choice.commander, choice.matching, true, reminder);
        }));
    }
    draw();
  }
  function render() {
    removePicker();
    updateCopyNotice();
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
        function showDeckTraits(summary) {
          if (!rosterEnabled) return;
          if (summary.playstyle) body.append(node('p', 'Playstyle · ' + playstyleLabels[summary.playstyle]));
          if (summary.disruptionLevel) {
            body.append(node('p', 'Overall disruption · ' + disruptionLevels[summary.disruptionLevel]));
          }
        }
        showDeckTraits(draft.matching);
        if (draft.matching.roster) {
          body.append(node('h4', 'Deck summaries for matching'),
            node('p', 'These replace the general estimate for matching in newer versions. They stay as shown until you edit this listing.'));
          draft.matching.roster.forEach((deck, i) => {
            const turn = n => n ? 'turn ' + n : 'unknown';
            body.append(node('h4', (i + 1) + '. ' + deck.commander),
              node('p', 'Bracket ' + (deck.bracket || 'unknown') + ' · Usual threat ' + turn(deck.pace)
                + ' · Consistency ' + deck.consistency + ' · Earliest threat ' + turn(deck.earliest)
                + ' · Combo ' + comboLabels[deck.combo] + ' · Disruption '
                + (deck.disruption.map(tag => disruptionLabels[tag]).join(', ') || 'not specified')));
            showDeckTraits(deck);
          });
        }
        if (!draft.acceptChallenges && draft.discoverable) body.append(node('p', 'Only mutual matches can send new Nearby requests.'));
      }
      if (draft.matching?.skill) body.append(node('p', 'Player experience · ' + playerSkillLabels[draft.matching.skill - 1] + ' (self-declared)'));
      else if (base.matching?.skill) body.append(node('p', 'Player experience removed from this draft.'));
      if (draft.matching?.playMode) body.append(node('p', 'Play mode · ' + playModeLabels[draft.matching.playMode]));
      else if (base.matching?.playMode) body.append(node('p', 'Play mode removed from this draft.'));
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
    if (!podId && handle.matchingEnabled === true) {
      const holder = node('label'), toggle = node('input'), preferences = node('div');
      toggle.type = 'checkbox'; toggle.checked = !!draft.matching; holder.className = 'nearby-check';
      holder.append(toggle, doc.createTextNode('Allow mutual matching'));
      form.append(holder, node('p', 'Interest stays private until you both choose it. For matches only, turn off Receive new challenges. Editing or withdrawing your listing clears matches.'), preferences);
      function editMatching() {
        removePicker();
        updateCopyNotice();
        preferences.replaceChildren();
        if (!draft.matching) return;
        preferences.append(node('p', 'Optional public deck estimates. Leave any unknown.'));
        function select(key, label, values, parent = preferences, labels, target = draft.matching) {
          const wrapper = node('label', label), field = node('select');
          wrapper.className = 'select-field';
          for (const value of values) {
            const option = node('option', labels?.[value] ?? String(value || 'Unknown'));
            option.value = String(value); field.append(option);
          }
          field.value = String(target[key]);
          field.addEventListener('change', () => {
            if (body.contains(field)) target[key] = ['consistency', 'combo'].includes(key) ? field.value : Number(field.value);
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
          deckTraits(details, draft.matching);
        }
        function deckTraits(parent, target) {
          if (rosterEnabled) {
            publicChoice(parent, 'playstyle', 'Playstyle', Object.entries(playstyleLabels),
              'Choose the style that best describes how this deck plays.', target);
            publicChoice(parent, 'disruptionLevel', 'Overall disruption', Object.entries(disruptionLevels),
              'Estimate how often this deck disrupts other players. This is separate from deck power.', target);
          }
          const group = node('fieldset');
          group.append(node('legend', 'Disruption this deck uses'), node('p', 'Leave unchecked to skip.'));
          for (const [tag, title] of Object.entries(disruptionLabels)) {
            const option = node('label'), input = node('input');
            option.className = 'nearby-check';
            input.type = 'checkbox'; input.checked = target.disruption.includes(tag);
            input.addEventListener('change', () => {
              if (!body.contains(input) || busy || uncertain) return;
              target.disruption = Object.keys(disruptionLabels).filter(key =>
                key === tag ? input.checked : target.disruption.includes(key));
            });
            option.append(input, doc.createTextNode(title)); group.append(option);
          }
          parent.append(group);
        }
        share.addEventListener('change', () => {
          if (!body.contains(share)) return;
          if (share.checked) Object.assign(draft.matching, { earliest: 0, combo: 'unknown', disruption: [] });
          else {
            delete draft.matching.earliest;
            delete draft.matching.combo;
            delete draft.matching.disruption;
            delete draft.matching.disruptionLevel;
            delete draft.matching.playstyle;
          }
          editDetails();
        });
        editDetails();
        if (rosterEnabled) {
          publicChoice(preferences, 'skill', 'Public player experience',
            playerSkillLabels.map((label, index) => [String(index + 1), label]),
            'Optional. Choose how you describe your own experience. Anyone who sees your listing can see this choice.');
          publicChoice(preferences, 'playMode', 'Public play mode', Object.entries(playModeLabels),
            'Optional. Show how you want to play. Even remote listings show your chosen playing area.');
          editRoster(preferences, select, deckTraits);
        }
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
      event.preventDefault(); if (composing || busy || uncertain || !current() || !body.contains(form)) return;
      draft.displayName = clean(draft.displayName); draft.introduction = clean(draft.introduction);
      if (draft.discoverable && (!draft.displayName || !areas.some(area => area.id === draft.areaId) || !manual && !locationReady)) { showError(!draft.displayName ? 'Enter a public name before Preview.' : 'Choose a playing area before Preview.'); return; }
      if (/[\p{Cc}\p{Cf}]/u.test(draft.displayName + draft.introduction)) { showError('Use plain text without hidden formatting in public fields.'); return; }
      if (draft.matching?.pace && draft.matching.earliest > draft.matching.pace) {
        showError('The earliest win threat cannot be later than the usual turn. Check both turns or choose Unknown.');
        return;
      }
      if (draft.matching?.roster) {
        const rows = draft.matching.roster;
        for (const [i, deck] of rows.entries()) {
          deck.commander = clean(deck.commander);
          if (!validRosterCommander(deck.commander)) return showError('Deck ' + (i + 1) + ' needs a plain commander name up to 80 characters, without links.');
          if (deck.pace && deck.earliest > deck.pace) return showError('Deck ' + (i + 1) + ' has an earliest threat later than its usual turn.');
        }
      }
      if (draft.matching && ['roster', 'skill', 'playMode', 'disruptionLevel', 'playstyle'].some(key => Object.hasOwn(draft.matching, key))
        && (!rosterEnabled || !validMatching(draft.matching, true, true, true, true, 'traits'))) {
        return showError('Check your player experience, play mode and deck estimates before continuing.');
      }
      preview = true; locationEpoch++; locationPending = false; render();
    });
    const submit = node('button', 'Preview listing'); submit.type = 'submit'; form.append(submit);
    if (!conflict && base.discoverable) {
      const withdraw = button('Withdraw listing', () => {
        if (!current() || busy || uncertain || !body.contains(withdraw)) return;
        locationEpoch++;
        void save({ expectedRevision: base.revision, ...desired(base), discoverable: false });
      });
      body.append(withdraw);
    }
    controls();
  }
  function canClose() {
    if (postDraft && busy) return false;
    if (allowLeave || !dirty() && !busy && !uncertain) return true;
    message.textContent = uncertain ? 'This change may have worked. Retry the same change, or discard this device’s draft and leave.' : postDraft ? 'Your public post draft is still here. Return to editing, or discard it.' : 'Your listing draft is still here. Return to editing, or discard it.';
    leave.hidden = false; leave.focus({ preventScroll: true }); return false;
  }
  function close() { if (closed) return; closed = true; removePicker(); deckChoices = []; savedLinks = []; pendingLinks = undefined; locationEpoch++; uncertain = null; postDraft = null; draft = null; base = null; panel.remove(); }
  const ready = (async () => {
    try {
      const playerCapability = await handle.opened;
      const capability = podId ? await handle.podCapability() : playerCapability; if (!current()) return;
      if (!capability?.enabled || !playerCapability?.enabled) { onUnavailable?.(); return; }
      areas = playerCapability.areas ?? nearbyFixtureAreas;
      fictional = playerCapability.syntheticOnly !== false;
      rosterEnabled = rosterEnabled === true && !podId && playerCapability.syntheticOnly === true;
      if (!rosterEnabled) reviewReceipts = undefined;
      // A scoped staging exercise uses fictional towns without reading the participant's location.
      manual = Boolean(podId) || Boolean(fictional && playerCapability.areas);
      nativeLocation = !podId && playerCapability?.nativeLocation === true;
      await reload();
    } catch (error) { if (!retired(error)) { message.textContent = error.message; onUnavailable?.(); } }
  })();
  return { ready, close, canClose, retireDeckChoices, back() { if (postDraft?.preview && !busy && !uncertain) { postDraft.preview = false; composePost(); } else if (preview && !busy && !uncertain) { preview = false; render(); } else if (canClose()) onBack?.(); return true; }, isDirty: dirty };
}
