import { captureGameStory, renderGameStory } from './pod-game-story.mjs?v=4';

let sequence = 0;
export function createPersonalMomentComposer({ doc, handle, podName, live, canSubmit, submit, createId }) {
  const node = (tag, text) => { const value = doc.createElement(tag); if (text !== undefined) value.textContent = text; return value; };
  const form = node('form'), text = node('textarea'), attach = node('input'), picker = node('select'), sources = node('div'), status = node('p'), preview = node('section'), post = node('button', 'Review post');
  form.hidden = true; form.className = 'pod-feed-form pod-game-story-composer'; form.setAttribute('aria-label', 'Share My moment'); status.setAttribute('role', 'status');
  const label = (title, input, parent = form) => { const value = node('label', title); input.id = 'moment-input-' + ++sequence; value.htmlFor = input.id; value.setAttribute('for', input.id); parent.append(value, input); };
  text.name = 'momentCaption'; text.value = ''; text.required = true; text.maxLength = 8192; text.rows = 3; label('Caption (required)', text);
  attach.type = 'checkbox'; attach.name = 'momentAttach'; attach.checked = false;
  const choice = node('fieldset'); choice.append(node('legend', 'Optional earned card')); const choiceLabel = node('label'); choiceLabel.append(attach, node('span', 'Attach my whole earned moment card')); choice.append(choiceLabel); form.append(choice);
  picker.name = 'momentGame'; label('Choose a preserved moment', picker, sources); sources.hidden = true;
  preview.setAttribute('aria-label', 'My moment preview'); preview.tabIndex = -1; preview.hidden = true; post.type = 'submit';
  form.append(sources, node('p', 'Only cards preserved when a completed game was first saved are available. Your caption is a separate Pod post.'), status, preview, post);
  let closed = false, blocked = false, loading = false, loaded = false, items = [], trail = [null], nextCursor = null, review = null;
  const controls = [post, attach, picker];
  const model = { form, submit: post, kind: 'post', inputs: { text, game: picker }, composing: false, version: 0,
    get hasDrafts() { return model.composing || Boolean(text.value || attach.checked); }, controls: updateControls, close,
    reveal() { form.hidden = false; text.focus(); } };
  const current = () => !closed && live();
  function button(title, action) { const value = node('button', title); value.type = 'button'; value.addEventListener('click', () => { if (current() && !blocked && !loading && canSubmit()) void action(); }); controls.push(value); return value; }
  const nav = node('div'); nav.className = 'competition-actions';
  const newer = button('Newer moments', () => load(trail.slice(0, -1))), refresh = button('Refresh moments', () => load([null])), older = button('Older moments', () => load([...trail, nextCursor].slice(-20))); nav.append(newer, refresh, older); sources.append(nav);
  function updateControls(value = blocked) { blocked = value; if (closed) return; for (const control of controls) control.disabled = blocked || loading;
    newer.hidden = trail.length < 2; older.hidden = nextCursor === null; picker.required = attach.checked; }
  function invalidate() { model.version++; review = null; preview.replaceChildren(); preview.hidden = true; post.textContent = 'Review post'; text.removeAttribute('aria-invalid'); picker.removeAttribute('aria-invalid'); }
  async function load(nextTrail) {
    if (!current() || loading || blocked || !canSubmit()) return; loading = true; updateControls(); status.textContent = 'Loading your preserved moments…';
    try { const page = await handle.personalMomentSources({ limit: 20, cursor: nextTrail.at(-1) }); if (!current()) return;
      items = page.data.items; trail = nextTrail; nextCursor = page.data.nextCursor; loaded = true; picker.replaceChildren();
      const empty = node('option', 'Choose a preserved moment'); empty.value = ''; picker.append(empty);
      for (const item of items) { const option = node('option', item.moment.title + (item.completedAt ? ' · ' + new Date(item.completedAt).toLocaleDateString() : '')); option.value = item.gameId; picker.append(option); }
      picker.value = ''; invalidate(); status.textContent = items.length ? 'Choose the card you want to attach.' : 'No preserved moments on this page.';
    } catch { if (current()) status.textContent = 'Could not load moments. Choose Refresh moments.'; }
    finally { loading = false; if (current()) updateControls(); }
  }
  attach.addEventListener('change', () => { if (!current()) return; invalidate(); sources.hidden = !attach.checked; picker.required = attach.checked;
    if (attach.checked && !loaded) void load([null]); else if (attach.checked) picker.focus(); });
  form.addEventListener('input', invalidate); form.addEventListener('change', invalidate);
  form.addEventListener('compositionstart', () => { model.composing = true; invalidate(); }); form.addEventListener('compositionend', () => { model.composing = false; invalidate(); });
  const signature = () => JSON.stringify([text.value, attach.checked, attach.checked ? picker.value : null]);
  form.addEventListener('submit', event => {
    event.preventDefault(); if (!current() || blocked || loading || model.composing || !canSubmit()) return;
    if (!text.value.trim()) { status.textContent = 'Write your own caption before posting.'; text.setAttribute('aria-invalid', 'true'); text.focus(); return; }
    const selected = attach.checked ? items.find(item => item.gameId === picker.value) : undefined;
    if (attach.checked && !selected) { status.textContent = 'Choose one of your preserved moments.'; picker.setAttribute('aria-invalid', 'true'); picker.focus(); return; }
    if (!review || review.signature !== signature()) {
      const story = captureGameStory({ kind: 'personal-moment', ...(selected ? { attachment: selected.moment } : {}) });
      preview.replaceChildren(node('h3', 'Posting to ' + podName), node('p', text.value), renderGameStory(doc, story), node('p', 'This is a separate copy in ' + podName + '. Removing the saved game does not remove this post. You can remove the post separately.'));
      review = { signature: signature(), text: text.value, story: { kind: 'personal-moment', ...(selected ? { selection: { gameId: selected.gameId } } : {}) } };
      preview.hidden = false; post.textContent = 'Post to ' + podName; preview.focus();
      const height = form.closest?.('.competition-content')?.clientHeight ?? doc.defaultView?.innerHeight;
      if (height && preview.getBoundingClientRect().height + post.getBoundingClientRect().height + 32 <= height) post.scrollIntoView({ block: 'nearest' }); return;
    }
    const captured = review, version = model.version, input = { kind: 'post', createRequestId: createId(), content: { text: captured.text }, story: captured.story };
    submit({ operation: 'create', composer: model, preview: captured.text, send: () => handle.create(input), canReveal: () => model.version === version && !model.composing && form.contains(doc.activeElement),
      done: () => { if (!current() || model.version !== version || model.composing || signature() !== captured.signature) return;
        text.value = ''; attach.checked = false; picker.value = ''; sources.hidden = true; invalidate(); updateControls(); status.textContent = 'My moment posted.'; } });
  });
  function close() { closed = true; items = []; review = null; text.value = ''; attach.checked = false; picker.value = ''; picker.replaceChildren(); preview.replaceChildren(); form.replaceChildren(); }
  updateControls(); return model;
}
