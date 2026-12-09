const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
import { personalMomentValue } from '../../client/personal-moment-values.mjs';
export { personalMomentValue } from '../../client/personal-moment-values.mjs';

const exact = (value, keys) => plain(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => {
  const own = Object.getOwnPropertyDescriptor(value, key); return own?.enumerable && Object.hasOwn(own, 'value');
});
const invalid = () => new TypeError('Invalid My moment copy.');
export function captureMomentIntent(value) {
  if (!plain(value) || value.kind !== 'personal-moment') throw invalid();
  if (exact(value, ['kind'])) return { kind: 'personal-moment' };
  if (!exact(value, ['kind', 'selection']) || !exact(value.selection, ['gameId'])
    || typeof value.selection.gameId !== 'string' || !/^game_[A-Za-z0-9-]{1,80}$/.test(value.selection.gameId)) throw invalid();
  return { kind: 'personal-moment', selection: { gameId: value.selection.gameId } };
}
export function captureStoredMoment(value) {
  if (exact(value, ['kind']) && value.kind === 'personal-moment') return { kind: value.kind };
  if (!exact(value, ['kind', 'attachment']) || value.kind !== 'personal-moment' || !exact(value.attachment, ['selection', 'snapshot'])) throw invalid();
  const { selection } = captureMomentIntent({ kind: value.kind, selection: value.attachment.selection }), snapshot = personalMomentValue(value.attachment.snapshot);
  if (!snapshot) throw invalid(); return { kind: value.kind, attachment: { selection, snapshot } };
}
export function publicMoment(value) {
  const saved = captureStoredMoment(value); return { kind: saved.kind, ...(saved.attachment ? { attachment: saved.attachment.snapshot } : {}) };
}

const slug = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const completionIds = new Set(['arc-complete', 'pod-company', 'turn-order', 'table-chronicle', 'format-finish',
  'starting-line', 'clock-record', 'result-recorded', 'finish-call', 'closing-total', 'turn-logged', 'place-recorded']);

// The caller supplies only a server-selected completion moment and verified
// mechanics. Do not use this to validate client-supplied card copy or artwork.
export function preservePersonalMoment(moment, game) {
  if (!plain(moment) || moment.kind !== 'accolade' || typeof moment.art !== 'string') return null;
  let fact = moment.fact;
  if (moment.id === 'commander-magnet') {
    const damage = game?.achievementFacts?.largestCommanderDamage;
    if (!Number.isSafeInteger(damage) || damage < 10) return null;
    fact = damage + ' commander damage from one commander';
  } else if (completionIds.has(moment.id) && typeof fact === 'string') {
    // Only fixed completion templates use seat labels. Do not perform broad
    // replacement on arbitrary card text or named facts.
    fact = moment.id === 'arc-complete' && /^Seat [1-8] · Game finished$/.test(fact) ? 'Game finished'
      : fact.replace(/ · Seat [1-8]$/, '');
  }
  return personalMomentValue({ schemaVersion: 1, id: moment.id, category: moment.category, title: moment.title,
    variant: moment.variant, line: moment.line, fact, art: slug(moment.art) });
}
