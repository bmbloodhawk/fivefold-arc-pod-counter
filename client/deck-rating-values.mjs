const fields = ['schema', 'engine', 'power', 'interaction', 'modeled', 'by5', 'by8', 'confidence'];
const exact = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v))
  && Reflect.ownKeys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const integer = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const count = v => integer(v, 0, 100);
const list = (v, n, check) => Array.isArray(v) && v.length === n && Reflect.ownKeys(v).length === n + 1
  && v.every((item, i) => Object.hasOwn(v, i) && check(item, i));
const card = name => typeof name === 'string' && name.length <= 160 && name.trim() === name
  && /\p{L}/u.test(name) && !/[<>\p{Cc}\p{Cf}\p{Cs}]/u.test(name);
const caps = [70, 10, 10, 5, 5];

function explained({ explanation: e, power, modeled, by5, by8 }) {
  if (!exact(e, ['votes', 'mana4', 'support', 'eligibleTutors', 'disruption', 'pairs', 'points'])
    || !list(e.votes, 5, v => integer(v, 1, 5)) || !count(e.mana4) || !count(e.support)
    || !count(e.eligibleTutors) || !list(e.disruption, 4, count)
    || !list(e.points, 5, (p, i) => Number.isFinite(p) && p >= 0 && p <= caps[i] && Number(p.toFixed(3)) === p)
    || Math.abs(e.points.reduce((a, b) => a + b, 0) - power) > 0.503
    || !modeled && (by5 || by8 || e.eligibleTutors || e.points[2])) return false;
  return list(e.pairs, Math.min(3, modeled), (pair, i) => {
    if (!list(pair, 2, card) || pair[0] >= pair[1]) return false;
    const prev = e.pairs[i - 1];
    return !i || prev[0] < pair[0] || prev[0] === pair[0] && prev[1] < pair[1];
  });
}

export function validRating(value) {
  if (value === null) return true;
  if (value?.schema !== 1) return false;
  if (exact(value, ['schema', 'reason'])) return ['commander', 'size', 'unknown', 'unsupported'].includes(value.reason);
  const extra = Object.hasOwn(value, 'explanation');
  return exact(value, extra ? [...fields, 'explanation'] : fields)
    && typeof value.engine === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value.engine)
    && count(value.power) && integer(value.interaction, 1, 5) && integer(value.modeled, 0, 1000)
    && count(value.by5) && integer(value.by8, value.by5, 100) && ['limited', 'partial'].includes(value.confidence)
    && (!extra || explained(value));
}
