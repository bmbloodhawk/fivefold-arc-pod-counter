// Browser-safe definition validation. These provisional engineering guards match the server oracle.
export const TRACKER_DEFINITION_LIMITS = Object.freeze({ rows: 64, bytes: 32 * 1024 });
const invalid = () => Object.assign(new Error('Choose valid manual tracker labels, types and starting amounts.'), { code: 'INVALID_TRACKER_PROFILE' });
function fields(value, keys) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid();
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || keys.some(key => !Object.hasOwn(value, key)
    || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'))) throw invalid();
}
function label(value, max) {
  if (typeof value !== 'string' || value.length > max * 4 || !value.isWellFormed()
    || /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw invalid();
  const clean = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!clean || [...clean].length > max) throw invalid();
  return clean;
}
function amounts(value, keys, min = 0) {
  fields(value, keys);
  return Object.fromEntries(keys.map(key => {
    const amount = value[key];
    if (!Number.isSafeInteger(amount) || amount < min) throw invalid();
    return [key, amount === 0 ? 0 : amount];
  }));
}
export function normalizeTrackerDefinition(input) {
  fields(input, ['name', 'trackers']);
  const rows = input.trackers;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > TRACKER_DEFINITION_LIMITS.rows
    || Reflect.ownKeys(rows).length !== rows.length + 1) throw invalid();
  const ids = new Set(); let hasMana = false; const trackers = [];
  for (let index = 0; index < rows.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(rows, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw invalid();
    const row = descriptor.value;
    if (!row || typeof row !== 'object') throw invalid();
    const kind = Object.getOwnPropertyDescriptor(row, 'kind')?.value;
    if (!['count', 'token', 'mana'].includes(kind)) throw invalid();
    fields(row, kind === 'token' ? ['id', 'kind', 'label', 'splitTapped', 'defaults'] : ['id', 'kind', 'label', 'defaults']);
    if (typeof row.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9-]{0,47}$/.test(row.id) || ids.has(row.id)) throw invalid();
    ids.add(row.id);
    let defaults;
    if (kind === 'mana') {
      if (hasMana) throw invalid();
      hasMana = true; defaults = amounts(row.defaults, ['W', 'U', 'B', 'R', 'G', 'C']);
    } else if (kind === 'token') {
      if (typeof row.splitTapped !== 'boolean') throw invalid();
      defaults = amounts(row.defaults, row.splitTapped ? ['ready', 'tapped'] : ['count']);
    } else defaults = amounts(row.defaults, ['count'], Number.MIN_SAFE_INTEGER);
    trackers.push({ id: row.id, kind, label: label(row.label, 60), ...(kind === 'token' ? { splitTapped: row.splitTapped } : {}), defaults });
  }
  const profile = { name: label(input.name, 80), trackers };
  if (new TextEncoder().encode(JSON.stringify(profile)).byteLength > TRACKER_DEFINITION_LIMITS.bytes) throw invalid();
  return profile;
}

const copy = value => structuredClone(value);
const startingValues = definition => Object.fromEntries(definition.trackers.map(row => [row.id, { ...row.defaults }]));
const fieldName = key => ({ W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless', count: 'Count', ready: 'Ready', tapped: 'Tapped' })[key];
let nextPreviewId = 0;

// All mutations here affect only this detached local preview, never editor defaults.
export function createTrackerPreview({ container = null, onStatus = () => {} } = {}) {
  if (container && (!container.ownerDocument?.createElement || !container.replaceChildren)) throw new TypeError('Supply an explicit preview container.');
  let definition = null, values = {}, stale = false, staleNotice = null;
  const controls = new Map(), prefix = `tracker-preview-${++nextPreviewId}`;
  const getState = () => copy({ definition, values, stale });
  const notify = message => { if (typeof onStatus === 'function') onStatus(message); };
  function element(tag, text) {
    const node = container.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, callback, accessibleName) {
    const node = element('button', text); node.setAttribute('type', 'button');
    if (accessibleName) node.setAttribute('aria-label', accessibleName);
    node.addEventListener('click', callback); return node;
  }
  function update() {
    for (const [id, fields] of controls) for (const [key, control] of fields) {
      const amount = values[id][key]; control.output.textContent = String(amount);
      control.down.disabled = amount <= control.min; control.up.disabled = amount >= Number.MAX_SAFE_INTEGER;
    }
    if (staleNotice) staleNotice.textContent = stale ? 'This preview uses an earlier draft. Choose Preview changes to apply your edits.' : '';
  }
  function render() {
    if (!container) return;
    controls.clear();
    const region = element('section'); region.setAttribute('class', 'tracker-profile-preview');
    const heading = element('h3', 'Local preview — does not change your game.');
    heading.setAttribute('id', `${prefix}-heading`); region.setAttribute('aria-labelledby', `${prefix}-heading`);
    staleNotice = element('p'); region.append(heading, staleNotice);
    if (!definition) region.append(element('p', 'Choose Preview changes to try your starting values locally.'));
    else {
      region.append(button('Reset preview', reset));
      for (const row of definition.trackers) {
        const rowId = row.id, group = element('fieldset'), legend = element('legend', row.label);
        const amounts = element('div'); amounts.setAttribute('class', 'tracker-preview-amounts'); group.append(legend, amounts);
        const rowControls = new Map(); controls.set(rowId, rowControls);
        for (const key of Object.keys(row.defaults)) {
          const name = fieldName(key), wrapper = element('div'), caption = element('label', name), output = element('output');
          if (row.kind === 'mana') caption.setAttribute('data-mana', key);
          wrapper.setAttribute('class', 'tracker-preview-control');
          const id = `${prefix}-${rowId}-${key}`; output.setAttribute('id', id); caption.setAttribute('for', id);
          const down = button('−', () => adjust(rowId, key, -1), `Decrease ${row.label}: ${name}`);
          const up = button('+', () => adjust(rowId, key, 1), `Increase ${row.label}: ${name}`);
          wrapper.append(caption, down, output, up); amounts.append(wrapper);
          rowControls.set(key, { output, down, up, min: row.kind === 'count' ? Number.MIN_SAFE_INTEGER : 0 });
        }
        if (row.kind === 'mana') group.append(button('Clear mana', clearMana));
        region.append(group);
      }
    }
    container.replaceChildren(region); update();
  }
  function apply(input) {
    const next = normalizeTrackerDefinition(input);
    definition = next; values = startingValues(next); stale = false; render();
    notify('Local preview starts from this draft’s defaults.'); return getState();
  }
  function reset() {
    if (definition) { values = startingValues(definition); update(); notify('Local preview reset to its previewed defaults.'); }
    return getState();
  }
  function adjust(id, key, delta) {
    const row = definition?.trackers.find(item => item.id === id);
    if (!row || !Object.hasOwn(values[id], key) || ![-1, 1].includes(delta)) return false;
    const next = values[id][key] + delta;
    if (!Number.isSafeInteger(next) || (row.kind !== 'count' && next < 0)) return false;
    values[id][key] = next; update(); return true;
  }
  function clearMana() {
    const row = definition?.trackers.find(item => item.kind === 'mana');
    if (!row) return false;
    values[row.id] = Object.fromEntries(Object.keys(row.defaults).map(key => [key, 0])); update();
    notify('Only local preview Mana was cleared.'); return true;
  }
  function markStale() { if (!definition) return false; stale = true; update(); return true; }
  function clear() {
    definition = null; values = {}; stale = false; staleNotice = null; controls.clear();
    container?.replaceChildren();
  }
  render();
  return { apply, reset, adjust, clearMana, markStale, clear, getState };
}
