import { appendManaIcons } from './mana-symbols.js?v=1';
import { captureDeckNoteIntent, deckNoteFactLabel } from './deck-field-note-values.mjs?v=1';
import { renderGameStory } from './pod-game-story.mjs?v=5';

let sequence = 0;
export function createDeckFieldNoteComposer({ doc, handle, podName, live, canSubmit, submit, createId, composeVisit }) {
  const node = (tag, text) => {
    const element = doc.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const form = node('form'), editor = node('div'), text = node('textarea'), attach = node('input'), sources = node('div');
  const picker = node('select'), facts = node('fieldset'), status = node('p'), preview = node('section');
  const post = node('button', 'Review post');
  form.className = 'pod-feed-form pod-game-story-composer';
  form.setAttribute('aria-label', 'Deck field note');
  form.hidden = true;
  editor.className = 'pod-deck-note-editor';
  status.setAttribute('role', 'status');
  preview.setAttribute('aria-label', 'Deck field note preview');
  preview.tabIndex = -1;
  preview.hidden = true;
  sources.hidden = true;
  facts.hidden = true;
  text.name = 'deckNote';
  text.required = true;
  text.rows = 3;
  text.maxLength = 8192;
  attach.type = 'checkbox';
  attach.name = 'deckNoteAttach';
  attach.checked = false;
  picker.name = 'deckNoteDeck';
  post.type = 'submit';
  const checks = new Map(), controls = [post, text, attach, picker];
  let closed = false, blocked = false, loading = false, loaded = false, items = [], trail = [null], nextCursor = null;
  let review = null, lastIntent = null, staleRevision = null, staleDeckId = null;
  const current = () => !closed && live();
  const canEdit = () => current() && !blocked && !loading && canSubmit();

  function label(title, input, parent, inline = false) {
    const caption = node('label', title);
    input.id = 'deck-note-input-' + ++sequence;
    caption.htmlFor = input.id;
    caption.setAttribute('for', input.id);
    if (inline) {
      caption.textContent = '';
      caption.append(input, node('span', title));
      parent.append(caption);
    } else parent.append(caption, input);
    return caption;
  }
  function button(title, action) {
    const element = node('button', title);
    element.type = 'button';
    element.addEventListener('click', () => { if (canEdit()) void action(); });
    controls.push(element);
    return element;
  }

  label('Note (required)', text, editor);
  const attachment = node('fieldset');
  attachment.append(node('legend', 'Optional saved deck facts'));
  label('Attach facts from a saved deck', attach, attachment, true);
  editor.append(attachment);
  label('Choose a saved deck', picker, sources);
  const nav = node('div');
  nav.className = 'competition-actions';
  const previous = button('Previous saved decks', () => load(trail.slice(0, -1)));
  const refresh = button('Refresh saved decks', () => load([null]));
  const next = button('Next saved decks', () => load([...trail, nextCursor]));
  nav.append(previous, refresh, next);
  sources.append(nav, facts);
  editor.append(sources);
  const edit = button('Edit note', () => {
    leaveReview();
    if (staleDeckId) refresh.focus();
    else text.focus();
  });
  edit.hidden = true;
  form.append(editor, preview, status, edit, post);

  const model = {
    form, submit: post, kind: 'post', inputs: { text, deck: picker }, composing: false,
    get hasDrafts() { return model.composing || Boolean(text.value || attach.checked); },
    controls: updateControls,
    reveal() { form.hidden = false; model.focusDraft(); },
    focusDraft() { if (!form.hidden) (review ? preview : text).focus(); },
    close,
  };
  function updateControls(value = blocked) {
    blocked = value;
    if (closed) return;
    text.required = picker.required = false;
    if (!review) {
      text.required = true;
      picker.required = attach.checked;
    }
    for (const control of [...controls, ...checks.values()]) {
      control.disabled = blocked || loading || (control === post && Boolean(review?.stale));
    }
    previous.hidden = trail.length < 2;
    next.hidden = nextCursor === null;
  }
  function leaveReview() {
    review = null;
    preview.hidden = true;
    preview.replaceChildren();
    editor.hidden = false;
    post.textContent = 'Review post';
    edit.hidden = true;
    updateControls();
  }
  function drawFacts() {
    checks.clear();
    const saved = items.find(item => item.deckId === picker.value);
    facts.replaceChildren(node('legend', 'Facts to share'));
    facts.hidden = !saved;
    if (!saved) return;
    for (const [field, value] of Object.entries(saved.facts)) {
      const input = node('input'), [name, display] = deckNoteFactLabel(field, value);
      input.type = 'checkbox';
      input.name = 'deckNoteFact_' + field;
      input.checked = false;
      const caption = label(name + ' · ' + display, input, facts, true);
      if (field === 'colors') appendManaIcons(doc, caption, value);
      checks.set(field, input);
    }
  }
  async function load(nextTrail) {
    if (!canEdit()) return;
    const visit = composeVisit(), focused = doc.activeElement;
    loading = true;
    updateControls();
    status.textContent = 'Loading your saved decks…';
    try {
      const page = await handle.deckFieldNoteSources({ limit: 20, cursor: nextTrail.at(-1) });
      if (!current()) return;
      items = page.data.items;
      nextCursor = page.data.nextCursor;
      trail = nextTrail;
      loaded = true;
      staleRevision = staleDeckId = null;
      const empty = node('option', 'Choose a saved deck');
      empty.value = '';
      picker.replaceChildren(empty);
      for (const item of items) {
        const name = item.facts.deckName ?? item.facts.commanderName ?? 'Saved deck';
        const date = item.updatedAt ? ' · ' + new Date(item.updatedAt).toLocaleDateString() : '';
        const option = node('option', name + (item.archived ? ' · Archived' : '') + date);
        option.value = item.deckId;
        picker.append(option);
      }
      picker.value = '';
      drawFacts();
      status.textContent = items.length ? '' : 'No eligible decks on this page.';
    } catch {
      if (current()) status.textContent = 'Could not load saved decks. Choose Refresh saved decks.';
    } finally {
      loading = false;
      if (current()) {
        updateControls();
        if (composeVisit() === visit && !form.hidden && attach.checked && preview.hidden
          && (doc.activeElement === focused || doc.activeElement === doc.body)) picker.focus();
      }
    }
  }
  attach.addEventListener('change', () => {
    sources.hidden = !attach.checked;
    if (attach.checked && !loaded) void load([null]);
    else if (attach.checked) picker.focus();
    else status.textContent = '';
    updateControls();
  });
  picker.addEventListener('change', () => {
    drawFacts();
    status.textContent = '';
    picker.removeAttribute('aria-invalid');
  });
  text.addEventListener('input', () => text.removeAttribute('aria-invalid'));
  form.addEventListener('compositionstart', () => { model.composing = true; });
  form.addEventListener('compositionend', () => { model.composing = false; });

  function showReview() {
    if (!text.value.trim()) {
      status.textContent = 'Write your note before sharing.';
      text.setAttribute('aria-invalid', 'true');
      text.focus();
      return;
    }
    const saved = attach.checked ? items.find(item => item.deckId === picker.value) : undefined;
    if (attach.checked && !saved) {
      status.textContent = 'Choose a saved deck or turn off the attachment.';
      picker.setAttribute('aria-invalid', 'true');
      picker.focus();
      return;
    }
    const selected = [...checks].filter(([, input]) => input.checked).map(([field]) => field);
    if (saved && !selected.length) {
      status.textContent = 'Select a fact to share or turn off the attachment.';
      checks.values().next().value?.focus();
      return;
    }
    if (saved && saved.deckId === staleDeckId && saved.revision === staleRevision) {
      status.textContent = 'Refresh saved decks to review the current facts.';
      refresh.focus();
      return;
    }
    const story = captureDeckNoteIntent({ kind: 'deck-field-note', ...(saved
      ? { selection: { deckId: saved.deckId, fields: selected, revision: saved.revision } } : {}) });
    const attachment = saved ? { kind: 'saved-deck', schemaVersion: 1,
      facts: Object.fromEntries(story.selection.fields.map(field => [field, saved.facts[field]])) } : undefined;
    const rendered = { kind: story.kind, ...(attachment ? { attachment } : {}) };
    const signature = JSON.stringify([text.value, story]);
    if (lastIntent?.signature !== signature) {
      lastIntent = { signature, input: { kind: 'post', createRequestId: createId(), content: { text: text.value }, story } };
    }
    review = { input: lastIntent.input, stale: false };
    preview.replaceChildren(node('h3', 'Posting to ' + podName), node('p', text.value), renderGameStory(doc, rendered));
    if (attachment) preview.append(node('p', 'The selected facts will be copied to ' + podName + '. You can remove the post separately from your saved deck.'));
    preview.hidden = false;
    editor.hidden = true;
    edit.hidden = false;
    post.textContent = 'Post to ' + podName;
    status.textContent = '';
    updateControls();
    preview.focus();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!canEdit() || model.composing) return;
    if (!review) { showReview(); return; }
    if (review.stale) return;
    const captured = review, { input } = captured, visit = composeVisit();
    submit({ operation: 'create', composer: model, preview: input.content.text, send: () => handle.create(input),
      canReveal: () => review === captured && !model.composing,
      failed(error) {
        if (!current() || review !== captured || !['DECK_NOTE_CONFLICT', 'DECK_NOTE_UNAVAILABLE'].includes(error?.code)) return false;
        captured.stale = true;
        staleRevision = input.story.selection?.revision;
        staleDeckId = input.story.selection?.deckId;
        status.textContent = 'The saved deck changed or is unavailable. Edit note to refresh your facts or post without them.';
        queueMicrotask(() => { if (current() && composeVisit() === visit && !form.hidden && review === captured) edit.focus(); });
        return true;
      },
      done() {
        if (!current() || review !== captured) return;
        lastIntent = null;
        staleRevision = staleDeckId = null;
        text.value = '';
        picker.value = '';
        attach.checked = false;
        sources.hidden = true;
        drawFacts();
        leaveReview();
        status.textContent = 'Deck field note posted.';
      } });
  });
  function close() {
    closed = true;
    items = [];
    lastIntent = review = null;
    checks.clear();
    text.value = '';
    picker.replaceChildren();
    preview.replaceChildren();
    form.replaceChildren();
  }
  updateControls();
  return model;
}
