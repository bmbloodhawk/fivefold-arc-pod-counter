// Browser-safe shared parser for preserved privacy-safe cards. No earning or source reads.
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Reflect.ownKeys(value).length === fields.length
  && fields.every(field => { const own = Object.getOwnPropertyDescriptor(value, field); return own?.enumerable && Object.hasOwn(own, 'value'); });

const slug = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fields = ['schemaVersion', 'id', 'category', 'title', 'variant', 'line', 'fact', 'art'];
const printable = (value, limit) => typeof value === 'string' && value.length <= limit * 2
  && value.trim() === value && value.length > 0 && [...value].length <= limit && !/[\p{Cc}\p{Cf}]/u.test(value);

// These are safe fact grammars and approved art selectors, not earning rules.
// Unknown/new cards stay unavailable until their privacy representation is reviewed.
// Title/line come only from the trusted room completion, never from client input.
const n = '-?(?:0|[1-9]\\d{0,15})';
const rows = [
  ['phoenix-return', 'phoenix-return-refresh-v1', 'Lowest life: {n} · +{n} recovered'],
  ['one-more-turn', 'one-more-turn-refresh-v1', 'Lowest life: {n} · {n} actions after'],
  ['refused-to-die', 'refused-to-die', 'Lowest recorded life: 1'],
  ['comeback-kid', 'comeback-kid', 'Lowest life: {n} · +{n} recovered'],
  ['hanging-by-a-thread', 'hanging-by-a-thread', 'Lowest recorded life: {n}'],
  ['tidal-shift', 'tidal-shift-refresh-v1', '+{n} life gained'],
  ['second-serving', 'second-serving', '+{n} life gained'],
  ['back-in-the-fight', 'back-in-the-fight', '{n} turns · {n} actions after reclaim'],
  ['commander-magnet', 'commander-magnet', '{n} commander damage from one commander'],
  ['legend-collector', 'legend-collector', '{n} different commanders dealt damage'],
  ['royal-reception', 'royal-reception', '{n} commander damage · {n} needed'],
  ['commander-crossfire', 'commander-crossfire', '{n} different commanders dealt damage'],
  ['paid-in-blood', 'paid-in-blood', '{n} life lost on your turns'],
  ['held-the-line', 'held-the-line-refresh-v1', '{n} life lost on your turns'],
  ['ninth-life', 'ninth-life-refresh-v1', 'Peak poison: {n}'],
  ['hazard-pay', 'hazard-pay', '{n} poison received'],
  ['poison-snack', 'poison-snack', '{n} poison received'],
  ['health-potion-hoarder', 'health-potion-hoarder', '+{n} life gained'],
  ['power-surge', 'power-surge', '+{n} energy gained'],
  ['overflow-charge', 'overflow-charge-refresh-v1', '+{n} energy gained'],
  ['reactor-core', 'reactor-core', '+{n} energy gained'],
  ['hot-zone', 'hot-zone', '{n} radiation received'],
  ['fallout-march', 'fallout-march-refresh-v1', '{n} radiation received'],
  ['glowing-problem', 'glowing-problem', '+{n} radiation received'],
  ['all-systems-lit', 'all-systems-lit-refresh-v1', '{n} poison · +{n} energy · {n} radiation'],
  ['commander-gauntlet', 'commander-gauntlet-refresh-v1', '{n} different commanders dealt damage'],
  ['table-anchor', 'table-anchor-refresh-v1', '{n}-player table · {n} turns'],
  ['long-haul', 'long-haul-refresh-v1', '{n} recorded turns'],
  ['wide-table-veteran', 'wide-table-veteran-refresh-v1', '{n}-player table · {n} turns'],
  ['table-trilogy', 'table-trilogy', 'Game {n} at this table'],
  ['speedrunner', 'speedrunner', 'Average turn: {n} sec'],
  ['last-one-standing', 'last-one-standing', 'Last player standing'],
  ['table-victor', 'table-victor', 'Declared winner'],
  ['turning-point', 'arc-turning-point-v1', 'Lost {n} life in one turn'],
  ['clean-slate', 'arc-clean-slate-v1', 'All starting life lost in one turn'],
  ['lasting-spark', 'arc-lasting-spark-v1', 'Lowest life: {n} · +{n} · {n} actions'],
  ['blood-price', 'arc-blood-price-v1', '{n} life paid · +{n} regained'],
  ['signal-kept', 'arc-signal-kept-v1', '{n} turns · {n} actions after reclaim'],
  ['marked-trail', 'arc-marked-trail-v1', '{n} from one commander'],
  ['many-banners', 'arc-many-banners-v1', '{n} commanders dealt damage'],
  ['full-court', 'arc-full-court-v1', '10+ commander damage from each of {n} opponents'],
  ['royal-gauntlet', 'arc-royal-gauntlet-v1', '{n} commander damage'],
  ['poison-proof', 'arc-poison-proof-v1', 'Peak poison: {n} · +{n} life'],
  ['charged-and-glowing', 'arc-charged-and-glowing-v1', '+{n} energy · {n} radiation'],
  ['hazard-triad', 'arc-hazard-triad-v1', '{n} poison · +{n} energy · {n} radiation'],
  ['living-capacitor', 'arc-living-capacitor-v1', '+{n} energy'],
  ['fallout-shelter', 'arc-fallout-shelter-v1', '{n} radiation · +{n} life'],
  ['long-vigil', 'arc-long-vigil-v1', '{n} recorded turns'],
  ['deep-pod', 'arc-deep-pod-v1', '{n} players · {n} turns'],
  ['quick-study', 'arc-quick-study-v1', 'Average turn: {n} sec'],
  ['steady-hands', 'arc-steady-hands-v1', 'Average turn: {n} sec'],
  ['opening-ceremony', 'arc-opening-ceremony-v1', 'Local D20 start'],
  ['familiar-seats', 'arc-familiar-seats-v1', 'Game {n} at this table'],
  ['late-chapter', 'arc-late-chapter-v1', '{n} minutes'],
  ['arc-victor', 'arc-arc-victor-v2', 'Lowest life: {n}'],
  ['arc-victor', 'arc-victor', 'Shared win'],
  ['table-tale', 'arc-table-tale-v2', '{n}-player complete game'],
  ['second-wind', 'arc-second-wind-v2', 'Lowest life: {n} · +{n} recovered'],
  ['arc-complete', 'arc-complete', 'Game finished'],
  ['pod-company', 'pod-company', '{n}-player game'],
  ['turn-order', 'turn-order', 'Position {n} of {n} in the opening order'],
  ['table-chronicle', 'table-chronicle', 'Completed game {n} for this seat'],
  ['format-finish', 'format-finish', ['Commander', 'Casual', 'Custom']],
  ['starting-line', 'starting-line', 'Table started at {n} life'],
  ['clock-record', 'clock-record', ['{n} min recorded', 'Less than 1 min recorded']],
  ['result-recorded', 'result-recorded', ['Win recorded', 'Tie recorded', 'Participating seat']],
  ['finish-call', 'finish-call', ['Winner declared', 'Last player standing', 'Agreed tie']],
  ['closing-total', 'closing-total', '{n} life at the finish'],
  ['turn-logged', 'turn-logged', ['{n} recorded turn', '{n} recorded turns']],
  ['place-recorded', 'place-recorded', 'Place {n} of {n}'],
];
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const grammar = template => template.split('{n}').map(escape).join(n);
const catalog = new Map();
for (const [id, art, templates] of rows) {
  const options = catalog.get(id) ?? [];
  options.push({ art, pattern: new RegExp('^(?:' + (Array.isArray(templates) ? templates : [templates]).map(grammar).join('|') + ')$') });
  catalog.set(id, options);
}

export function personalMomentValue(value) {
  if (!exact(value, fields) || value.schemaVersion !== 1 || !printable(value.id, 80)
    || !printable(value.category, 80) || slug(value.category) !== value.id || !printable(value.title, 80)
    || !Number.isInteger(value.variant) || value.variant < 0 || value.variant > 2
    || !printable(value.line, 200) || !printable(value.fact, 200)) return null;
  const options = catalog.get(value.id);
  if (!options?.some(option => value.art === option.art && option.pattern.test(value.fact))
    || [...value.fact.matchAll(/-?\d+/g)].some(([number]) => !Number.isSafeInteger(Number(number)))) return null;
  return Object.fromEntries(fields.map(key => [key, value[key]]));
}
