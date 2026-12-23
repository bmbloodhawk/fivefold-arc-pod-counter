import { normalizeTrackerDefinition, createTrackerPreview } from './tracker-profile-preview.js';

const copy = value => structuredClone(value);
const sameScope = (a, b) => !!a && !!b && a.accountId === b.accountId && a.deckId === b.deckId && a.openGeneration === b.openGeneration;
const opaque = prefix => `${prefix}-${crypto.randomUUID()}`;
const emptyDraft = () => ({ name: '', trackers: [] });
const rawDraft = profile => profile ? { name: profile.name, trackers: profile.trackers.map(row => ({ ...copy(row), defaults: Object.fromEntries(Object.entries(row.defaults).map(([key, value]) => [key, String(value)])) })) } : emptyDraft();
const equalDefinition = (a, b) => a === null || b === null ? a === b
  : JSON.stringify(normalizeTrackerDefinition(a)) === JSON.stringify(normalizeTrackerDefinition(b));
function dataRecord(value, required = null, optional = []) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError('Expected a plain data record.');
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string') || required && (required.some(key => !keys.includes(key)) || keys.some(key => !required.includes(key) && !optional.includes(key)))) throw new TypeError('Unexpected callback fields.');
  return Object.fromEntries(keys.map(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new TypeError('Callback accessors are not data.');
    return [key, descriptor.value];
  }));
}

/** UNUSED fixture. The host owns verified identity, acknowledgements and transport.
 * writeBarrier is REQUIRED for saving: get(scope) -> 'ready'|'unconfirmed',
 * begin({scope,requestToken}) -> true, release(the exact same marker) -> true.
 * It must atomically retain opaque unresolved attempts across close/dispose/new UI.
 * A current read or a new generation cannot release it. This is no durable resolver.
 * Known invalid/denied/conflict callback outcomes promise that attempt did not write.
 * Acknowledged explicitly means the trusted host validated THAT operation's receipt;
 * scope/token/revision/definition checks below validate that assertion, not prove it.
 */
export function createTrackerProfileEditor({ container, loadSetup, saveSetup, reconcileSave, writeBarrier } = {}) {
  if (!container?.ownerDocument || container.closest('form, dialog')) throw new TypeError('Supply a neutral container outside a form or dialog.');
  const document = container.ownerDocument;
  let scope = null, draft = null, acknowledged = null, dirty = false, draftGeneration = 0;
  let pending = null, uncertain = null, loadToken = null, disposed = false, status = '', deckName = '';
  let form, statusNode, saveButton, rowsNode, previewNode, discardNode, reconcileButton, availabilityNode;
  const fields = new Map();
  let previewView = null;
  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.setAttribute('class', className);
    return node;
  }
  function erase(node) {
    if (!node) return;
    for (const child of [...node.children]) erase(child);
    if ('value' in node) node.value = '';
    node.textContent = '';
  }
  function listen(node, type, callback) {
    const capturedScope = copy(scope);
    node.addEventListener(type, event => {
      let ancestor = node;
      while (ancestor && ancestor !== container) ancestor = ancestor.parentElement;
      if (ancestor === container && sameScope(scope, capturedScope)) callback(event);
    });
  }
  function action(text, callback, parent) {
    const node = element('button', text); node.setAttribute('type', 'button');
    listen(node, 'click', callback); parent.append(node); return node;
  }
  function barrierState() {
    try {
      if (!scope || !writeBarrier || !['get', 'begin', 'release'].every(key => typeof writeBarrier[key] === 'function')) return 'unavailable';
      const state = writeBarrier.get(copy(scope));
      return ['ready', 'unconfirmed'].includes(state) ? state : 'unavailable';
    } catch { return 'unavailable'; }
  }
  const blocked = () => !!uncertain || barrierState() !== 'ready' || acknowledged?.writeState === 'unconfirmed';
  const canSave = () => !!scope && !!acknowledged && typeof saveSetup === 'function' && barrierState() !== 'unavailable';
  function announce(message) { status = message; if (statusNode) statusNode.textContent = message; updateControls(); }
  function updateControls() {
    if (availabilityNode) availabilityNode.textContent = !canSave() ? 'Preview only — saving unavailable' : blocked() && !pending ? 'A save is unconfirmed. Saving remains blocked until the host verifies its outcome.' : '';
    if (saveButton) saveButton.disabled = !canSave() || !!pending || blocked();
    if (reconcileButton) { reconcileButton.hidden = !uncertain || typeof reconcileSave !== 'function'; reconcileButton.disabled = !!pending; }
  }
  function clearError(field) {
    field.input.setAttribute('aria-invalid', 'false'); field.input.removeAttribute('aria-describedby'); field.error.textContent = '';
  }
  function fieldError(key, message) {
    const field = fields.get(key); if (!field) return;
    field.input.setAttribute('aria-invalid', 'true'); field.input.setAttribute('aria-describedby', field.error.getAttribute('id')); field.error.textContent = message;
  }
  function changed() {
    dirty = true; draftGeneration++; previewView?.markStale(); updateControls();
  }
  function field(parent, key, label, value, onInput, numeric = false) {
    const wrapper = element('div', undefined, 'tracker-profile-field');
    const id = opaque('field'), labelNode = element('label', label), input = element('input'), error = element('p', '', 'tracker-profile-error');
    if (numeric && /\.[WUBRGC]$/.test(key)) labelNode.setAttribute('data-mana', key.at(-1));
    labelNode.setAttribute('for', id); input.setAttribute('id', id); input.setAttribute('name', key);
    input.setAttribute('type', 'text'); input.setAttribute('aria-invalid', 'false'); input.setAttribute('required', ''); input.value = value;
    if (numeric) input.setAttribute('inputmode', key.endsWith('.count') && label.includes('signed') ? 'text' : 'numeric');
    error.setAttribute('id', `${id}-error`); let edited = false;
    listen(input, 'input', () => { onInput(input.value); edited = true; changed(); if (validField(key)) clearError(fields.get(key)); });
    listen(input, 'blur', () => { if (edited) validate(false, key); });
    wrapper.append(labelNode, input, error); parent.append(wrapper); fields.set(key, { input, error });
    return input;
  }
  function validField(key) { return !validation().errors.has(key); }
  function validation() {
    const errors = new Map(); const value = copy(draft ?? emptyDraft());
    function text(key, textValue, max) {
      try { const probe = { name: key === 'name' ? textValue : 'Setup', trackers: [{ id: 'r', kind: 'count', label: key === 'name' ? 'Count' : textValue, defaults: { count: 0 } }] }; normalizeTrackerDefinition(probe); }
      catch { errors.set(key, `Enter a name of 1–${max} characters without control or direction marks.`); }
    }
    text('name', value.name, 80);
    for (const row of value.trackers) {
      text(`${row.id}.label`, row.label, 60);
      for (const [key, amount] of Object.entries(row.defaults)) {
        if (typeof amount !== 'string' || !/^-?\d+$/.test(amount) || !Number.isSafeInteger(Number(amount)) || (row.kind !== 'count' && Number(amount) < 0)) errors.set(`${row.id}.${key}`, row.kind === 'count' ? 'Enter a whole signed amount within safe integer bounds.' : 'Enter a nonnegative whole amount within safe integer bounds.');
        else row.defaults[key] = Number(amount);
      }
    }
    let definition = null;
    if (!errors.size) { try { definition = normalizeTrackerDefinition(value); } catch { errors.set('name', 'Add at least one valid tracker, unique row IDs and at most one Mana pool; keep this setup within the fixture capacity.'); } }
    return { errors, definition };
  }
  function validate(focus = true, onlyKey = null) {
    const result = validation();
    for (const [key, field] of fields) { if (onlyKey && key !== onlyKey) continue; clearError(field); if (result.errors.has(key)) fieldError(key, result.errors.get(key)); }
    if (onlyKey && result.errors.has(onlyKey)) announce(result.errors.get(onlyKey));
    if (!onlyKey && result.errors.size) { announce('Check the highlighted setup fields.'); if (focus) fields.get(result.errors.keys().next().value)?.input.focus(); }
    return result.definition;
  }
  function renderRows() {
    for (const key of fields.keys()) if (key !== 'name') fields.delete(key);
    erase(rowsNode); rowsNode.replaceChildren();
    if (!draft.trackers.length) rowsNode.append(element('p', 'No trackers yet. Choose Add tracker.'));
    draft.trackers.forEach((row, index) => {
      const group = element('fieldset', undefined, 'tracker-profile-row'); group.append(element('legend', `Tracker ${index + 1}`));
      field(group, `${row.id}.label`, 'Tracker name (required)', row.label, value => { row.label = value; });
      const typeId = opaque('type'), label = element('label', 'Tracker type'), select = element('select');
      label.setAttribute('for', typeId); select.setAttribute('id', typeId); select.setAttribute('name', `${row.id}.type`);
      const type = row.kind === 'token' && row.splitTapped ? 'split' : row.kind;
      for (const [value, text] of [['count', 'Custom count'], ['token', 'Token count'], ['split', 'Tokens: ready / tapped'], ['mana', 'Mana pool']]) { const option = element('option', text); option.setAttribute('value', value); select.append(option); }
      select.value = type;
      listen(select, 'change', () => { const next = select.value; select.value = type; if (next === type) return; replacement(group, row, next); });
      group.append(label, select);
      const amounts = element('div', undefined, 'tracker-profile-amounts');
      for (const [key, amount] of Object.entries(row.defaults)) field(amounts, `${row.id}.${key}`, row.kind === 'mana' ? `Starting ${key === 'C' ? 'Colorless' : key}` : `Starting ${key}${row.kind === 'count' ? ' (signed)' : ''}`, amount, value => { row.defaults[key] = value; }, true);
      group.append(amounts); const actions = element('div', undefined, 'tracker-profile-actions');
      const move = direction => { const next = index + direction; [draft.trackers[index], draft.trackers[next]] = [draft.trackers[next], draft.trackers[index]]; changed(); renderRows(); fields.get(`${row.id}.label`)?.input.focus(); };
      action('Move up', () => move(-1), actions).disabled = index === 0;
      action('Move down', () => move(1), actions).disabled = index === draft.trackers.length - 1;
      action('Remove tracker', () => { draft.trackers.splice(index, 1); changed(); renderRows(); }, actions);
      group.append(actions); rowsNode.append(group);
    });
  }
  function newRow(type) {
    const kind = type === 'split' ? 'token' : type;
    if (kind === 'mana' && draft.trackers.some(row => row.kind === 'mana')) { announce('This setup already has a Mana pool.'); return null; }
    return { id: opaque('r'), kind, label: kind === 'mana' ? 'Mana' : '', ...(kind === 'token' ? { splitTapped: type === 'split' } : {}), defaults: Object.fromEntries((kind === 'mana' ? ['W', 'U', 'B', 'R', 'G', 'C'] : type === 'split' ? ['ready', 'tapped'] : ['count']).map(key => [key, '0'])) };
  }
  function replacement(group, row, type) {
    const confirmation = element('div', undefined, 'tracker-profile-notice'); confirmation.append(element('p', 'Replace this tracker type and its starting fields? The existing tracker stays until you confirm.'));
    action('Replace tracker', () => { const next = newRow(type); if (!next) return; const index = draft.trackers.indexOf(row); if (index < 0) return; draft.trackers[index] = next; changed(); renderRows(); }, confirmation);
    action('Keep tracker', () => { confirmation.replaceChildren(); }, confirmation); group.append(confirmation);
  }
  function render() {
    fields.clear(); erase(form); erase(statusNode); erase(availabilityNode); container.replaceChildren(); container.setAttribute('class', 'tracker-profile-editor');
    const heading = element('h2', 'Tracker setup'), headingId = opaque('heading'); heading.setAttribute('id', headingId);
    container.append(element('p', deckName), heading); form = element('form'); form.setAttribute('aria-labelledby', headingId); form.noValidate = true;
    listen(form, 'submit', event => { event.preventDefault(); void save(); });
    listen(form, 'keydown', event => { if (event.key === 'Enter' && event.isComposing) event.preventDefault(); });
    field(form, 'name', 'Setup name (required)', draft.name, value => { draft.name = value; });
    rowsNode = element('div'); form.append(rowsNode); renderRows();
    action('Add tracker', () => { if (draft.trackers.length >= 64) { announce('This fixture supports at most 64 rows; no data was removed.'); return; } const row = newRow('count'); draft.trackers.push(row); changed(); renderRows(); fields.get(`${row.id}.label`)?.input.focus(); }, form);
    const actions = element('div', undefined, 'tracker-profile-actions'); action('Preview changes', applyPreview, actions);
    saveButton = element('button', 'Save setup'); saveButton.setAttribute('type', 'submit'); actions.append(saveButton); form.append(actions);
    reconcileButton = action('Check unconfirmed save', () => { void reconcile(); }, form);
    action('Close setup', () => close(), form);
    discardNode = element('div', undefined, 'tracker-profile-notice'); discardNode.hidden = true; discardNode.append(element('p', 'Discard unsaved setup changes?'));
    action('Discard changes', () => close({ discard: true }), discardNode); action('Continue editing', () => { discardNode.hidden = true; fields.get('name')?.input.focus(); }, discardNode); form.append(discardNode);
    statusNode = element('p', status); statusNode.setAttribute('role', 'status'); statusNode.setAttribute('aria-live', 'polite');
    availabilityNode = element('p', '', 'tracker-profile-notice');
    container.append(form, availabilityNode, statusNode);
    if (!previewNode) { previewNode = element('section'); previewView = createTrackerPreview({ container: previewNode, onStatus: announce }); }
    container.append(previewNode);
    updateControls();
  }
  function applyPreview() {
    if (!scope) return false; const definition = validate(); if (!definition) return false;
    previewView.apply(definition); announce('Local preview updated.'); return true;
  }
  function normalizeSnapshot(value) {
    value = dataRecord(value, ['accountId', 'deckId', 'revision', 'definition', 'writeState']);
    if (!value || value.accountId !== scope.accountId || value.deckId !== scope.deckId || !Number.isSafeInteger(value.revision) || value.revision < 0 || !['ready', 'unconfirmed'].includes(value.writeState)) throw Error('Invalid fixture snapshot');
    return { accountId: value.accountId, deckId: value.deckId, revision: value.revision, definition: value.definition === null ? null : normalizeTrackerDefinition(value.definition), writeState: value.writeState };
  }
  function monotonicSnapshot(next) {
    return !acknowledged || next.revision > acknowledged.revision
      || next.revision === acknowledged.revision && equalDefinition(next.definition, acknowledged.definition);
  }
  function callbackOutcome(value, reconciling = false) {
    // Inspect descriptors before reading any callback-controlled value.
    const envelope = dataRecord(value);
    const required = envelope.kind === 'acknowledged' && !reconciling ? ['kind', 'scope', 'requestToken', 'snapshot']
      : envelope.kind === 'resolved' && reconciling ? ['kind', 'scope', 'requestToken', 'attemptToken', 'resolution', 'snapshot']
        : (reconciling ? ['still-unknown'] : ['invalid', 'denied', 'conflict', 'unknown']).includes(envelope.kind) ? ['kind'] : null;
    if (!required) throw new TypeError('Unrecognized callback outcome.');
    const result = dataRecord(value, required, ['fieldErrors', 'message']);
    if (Object.hasOwn(result, 'message') && typeof result.message !== 'string') throw new TypeError('Invalid callback message.');
    if (Object.hasOwn(result, 'fieldErrors')) {
      result.fieldErrors = dataRecord(result.fieldErrors);
      if (Object.values(result.fieldErrors).some(message => typeof message !== 'string' || !message || message.length > 500)) throw new TypeError('Invalid field errors.');
    }
    if (Object.hasOwn(result, 'scope')) result.scope = dataRecord(result.scope, ['accountId', 'deckId', 'openGeneration']);
    if (Object.hasOwn(result, 'snapshot')) result.snapshot = normalizeSnapshot(result.snapshot);
    return result;
  }
  function clearPrivate() {
    if (pending) pending.definition = null; if (uncertain) uncertain.definition = null;
    scope = null; draft = null; acknowledged = null; pending = null; uncertain = null; loadToken = null; dirty = false; draftGeneration++;
    status = ''; deckName = ''; fields.clear(); erase(container); previewView?.clear(); previewView = null;
    container.replaceChildren(); form = statusNode = saveButton = rowsNode = previewNode = discardNode = reconcileButton = availabilityNode = null;
  }
  function close({ discard = false } = {}) {
    if (scope && (dirty || pending) && !discard) { discardNode.hidden = false; announce('Unsaved changes remain. Choose discard or continue editing.'); return false; }
    clearPrivate(); return true;
  }
  async function open(binding) {
    if (disposed) return false;
    if (!binding || typeof binding.accountId !== 'string' || !binding.accountId || typeof binding.deckId !== 'string' || !binding.deckId) throw new TypeError('Supply explicit account and deck IDs.');
    if (scope?.accountId !== binding.accountId) clearPrivate();
    if (scope && !close({ discard: binding.discard === true })) return false;
    scope = { accountId: binding.accountId, deckId: binding.deckId, openGeneration: opaque('g') }; deckName = typeof binding.deckName === 'string' ? binding.deckName : 'Selected deck';
    draft = emptyDraft(); status = 'Preview only — saving unavailable';
    if (binding.snapshot) { try { acknowledged = normalizeSnapshot(binding.snapshot); draft = rawDraft(acknowledged.definition); } catch { status = 'Setup could not be read. Saving unavailable.'; } }
    render(); if (canSave()) announce(blocked() ? 'An earlier save is unconfirmed. Saving is blocked until the host verifies its outcome.' : 'Setup ready.');
    if (typeof loadSetup !== 'function') return true;
    const requestScope = copy(scope), token = opaque('load'), version = draftGeneration; loadToken = token; announce('Loading setup…');
    try {
      const result = await loadSetup({ scope: copy(requestScope), requestToken: token });
      if (!sameScope(scope, requestScope) || loadToken !== token) return false;
      const next = normalizeSnapshot(result);
      if (!monotonicSnapshot(next)) { announce('Loaded state was older or inconsistent. Your known setup and draft are kept.'); return false; }
      if (draftGeneration !== version || dirty || pending) { announce('Loaded setup was not applied because your draft changed. Close and explicitly discard to review it.'); return false; }
      if (acknowledged?.writeState === 'unconfirmed') next.writeState = 'unconfirmed';
      previewView?.markStale(); acknowledged = next; draft = rawDraft(next.definition); render(); announce(blocked() ? 'An earlier save is unconfirmed. Saving remains blocked.' : canSave() ? 'Setup ready.' : 'Preview only — saving unavailable');
    } catch { if (sameScope(scope, requestScope) && loadToken === token) announce('Setup could not be read. Your draft is kept.'); }
    return true;
  }
  function current(attempt) { return pending === attempt && sameScope(scope, attempt.scope); }
  function release(attempt) { try { return writeBarrier.release({ scope: copy(attempt.scope), requestToken: attempt.requestToken }) === true; } catch { return false; } }
  function validAck(result, attempt) {
    if (result?.kind !== 'acknowledged' || result.requestToken !== attempt.requestToken || !sameScope(result.scope, attempt.scope)) return null;
    try { const next = normalizeSnapshot(result.snapshot); return next.writeState === 'ready' && next.revision > attempt.revision && equalDefinition(next.definition, attempt.definition) ? next : null; } catch { return null; }
  }
  async function save() {
    if (!scope || pending) return false;
    if (!canSave()) { announce('Preview only — saving unavailable'); return false; }
    if (blocked()) { announce('Save outcome is unconfirmed. Saving remains blocked until the host verifies it.'); return false; }
    const definition = validate(); if (!definition) return false;
    const attempt = { scope: copy(scope), requestToken: opaque('save'), revision: acknowledged.revision, definition: copy(definition), draftGeneration };
    let began = false; try { began = writeBarrier.begin({ scope: copy(attempt.scope), requestToken: attempt.requestToken }) === true; } catch { /* Fail closed. */ }
    if (!began || barrierState() !== 'unconfirmed') { announce('Saving unavailable: the host could not establish a write barrier.'); return false; }
    pending = attempt; loadToken = null; announce('Saving setup…'); let result;
    try { result = await saveSetup({ scope: copy(attempt.scope), requestToken: attempt.requestToken, revision: attempt.revision, definition: copy(attempt.definition) }); } catch { result = null; }
    if (!current(attempt)) return false;
    try { result = callbackOutcome(result); } catch { result = null; }
    const next = validAck(result, attempt);
    if (next) {
      const released = release(attempt);
      // Host release may synchronously retire this UI or start another attempt.
      if (!current(attempt)) return false;
      if (released) {
        acknowledged = next; dirty = draftGeneration !== attempt.draftGeneration; pending = null; uncertain = null;
        announce(dirty ? 'Setup saved. Newer unsaved changes remain.' : 'Setup saved.'); return true;
      }
    }
    if (result && ['invalid', 'denied', 'conflict'].includes(result.kind)) {
      const released = release(attempt);
      if (!current(attempt)) return false;
      if (released) {
        pending = null; uncertain = null;
        if (draftGeneration === attempt.draftGeneration && result.kind === 'invalid' && result.fieldErrors && typeof result.fieldErrors === 'object') {
          for (const [key, message] of Object.entries(result.fieldErrors)) if (fields.has(key) && typeof message === 'string' && message.length > 0 && message.length <= 500) fieldError(key, message);
        }
        announce(result.kind === 'conflict' ? 'Setup changed elsewhere. Your draft is kept; explicitly review the latest setup before saving again.' : result.kind === 'denied' ? 'Saving was not permitted. Your draft is kept.' : 'Saving was rejected. Check the setup fields.');
        return false;
      }
    }
    pending = null; uncertain = attempt; announce('Save outcome is unconfirmed. Your draft is kept; saving is blocked until the host verifies this exact attempt.'); return false;
  }
  async function reconcile() {
    if (!scope || pending || !uncertain || typeof reconcileSave !== 'function') return false;
    const attempt = uncertain, requestScope = copy(scope), requestToken = opaque('reconcile'); pending = attempt; announce('Checking unconfirmed save…'); let result;
    // Only a trusted exact-attempt resolution/fence can release this barrier.
    try { result = await reconcileSave({ scope: copy(requestScope), requestToken, submitted: { scope: copy(attempt.scope), requestToken: attempt.requestToken, revision: attempt.revision, definition: copy(attempt.definition) } }); } catch { result = null; }
    if (!current(attempt) || !sameScope(scope, requestScope)) return false;
    try { result = callbackOutcome(result, true); } catch { result = null; }
    let next = null;
    try { if (result?.kind === 'resolved' && result.requestToken === requestToken && sameScope(result.scope, requestScope) && result.attemptToken === attempt.requestToken && ['acknowledged', 'write-fenced'].includes(result.resolution)) { next = normalizeSnapshot(result.snapshot); if (!monotonicSnapshot(next) || next.revision < attempt.revision || next.writeState !== 'ready' || result.resolution === 'acknowledged' && (next.revision <= attempt.revision || !equalDefinition(next.definition, attempt.definition))) next = null; } } catch { next = null; }
    if (!next) { pending = null; announce('Save outcome is still unconfirmed. Saving remains blocked.'); return false; }
    const released = release(attempt);
    if (!current(attempt) || uncertain !== attempt || !sameScope(scope, requestScope)) return false;
    pending = null;
    if (!released) { announce('Save outcome is still unconfirmed. Saving remains blocked.'); return false; }
    if (result.resolution === 'acknowledged') dirty = draftGeneration !== attempt.draftGeneration;
    else {
      const currentDefinition = validation().definition;
      dirty = dirty || draftGeneration !== attempt.draftGeneration || !currentDefinition || !equalDefinition(currentDefinition, next.definition);
    }
    acknowledged = next; uncertain = null;
    announce(result.resolution === 'acknowledged' ? dirty ? 'Setup saved. Newer unsaved changes remain.' : 'Setup saved.' : 'The host confirmed a write fence. Your draft is kept.'); return true;
  }
  return {
    open, close, clearPrivate, save, reconcile, preview: applyPreview,
    setDraft(definition) { if (!scope) return false; draft = rawDraft(normalizeTrackerDefinition(definition)); changed(); render(); return true; },
    getState() { return copy({ scope, draft, acknowledged, dirty, pending: !!pending, blocked: scope ? blocked() : false, status, preview: previewView?.getState() ?? { definition: null, values: {}, stale: false } }); },
    dispose() { clearPrivate(); disposed = true; },
  };
}
