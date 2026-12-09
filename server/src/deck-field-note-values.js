import { captureDeckNoteIntent, captureDeckNoteSnapshot, capturePublicDeckNote } from '../../client/deck-field-note-values.mjs';

const invalid = () => new TypeError('Invalid stored Deck field note.');
const exact = (value, keys) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === keys.length
  && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
  });

// Native RTDB drops empty arrays. Only this private storage codec accepts an
// empty string for an explicitly colorless deck. Public facts always carry [].
export function storeDeckNote(intent, snapshot) {
  const { kind, selection } = captureDeckNoteIntent(intent);
  if (!selection) return { kind };
  const copy = captureDeckNoteSnapshot(snapshot, selection.fields);
  if (Array.isArray(copy.facts.colors) && copy.facts.colors.length === 0) copy.facts.colors = '';
  return { kind, attachment: { selection, snapshot: copy } };
}

function decode(value) {
  if (exact(value, ['kind'])) return { stored: captureDeckNoteIntent(value) };
  if (!exact(value, ['kind', 'attachment']) || !exact(value.attachment, ['selection', 'snapshot'])) throw invalid();
  const { kind, selection } = captureDeckNoteIntent({ kind: value.kind, selection: value.attachment.selection });
  const { snapshot } = value.attachment;
  if (!exact(snapshot, ['kind', 'schemaVersion', 'facts']) || !exact(snapshot.facts, selection.fields)) throw invalid();
  const facts = { ...snapshot.facts };
  if (facts.colors === '') facts.colors = [];
  else if (Array.isArray(facts.colors) && facts.colors.length === 0) throw invalid();
  const attachment = captureDeckNoteSnapshot({ ...snapshot, facts }, selection.fields);
  return { stored: storeDeckNote({ kind, selection }, attachment), attachment };
}

export const captureStoredDeckNote = value => decode(value).stored;
export function publicDeckNote(value) {
  const { stored, attachment } = decode(value);
  return capturePublicDeckNote({ kind: stored.kind, ...(attachment ? { attachment } : {}) });
}
