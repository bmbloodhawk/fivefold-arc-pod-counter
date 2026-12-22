// Zero means no declaration. These are player choices, never inferred from a private deck.
const standard = ['bracket', 'pace', 'consistency'];
const extended = [...standard, 'earliest', 'combo', 'disruption'];
const categories = ['chaos', 'control', 'stax', 'resource-denial'];
const turn = value => Number.isInteger(value) && value >= 0 && value <= 20;

export function validMatching(value, deckDetails = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const count = Reflect.ownKeys(value).length;
  const keys = deckDetails && count === extended.length ? extended : standard;
  if (count !== keys.length || !keys.every(key => Object.hasOwn(value, key))
    || !Number.isInteger(value.bracket) || value.bracket < 0 || value.bracket > 5
    || !turn(value.pace) || !['unknown', 'low', 'medium', 'high'].includes(value.consistency)) return false;
  if (keys === standard) return true;
  const { earliest, combo, disruption } = value;
  return turn(earliest) && (!value.pace || earliest <= value.pace)
    && ['unknown', 'none', 'incidental', 'supported'].includes(combo)
    && Array.isArray(disruption) && disruption.length <= categories.length
    && new Set(disruption).size === disruption.length
    && [...disruption].every(category => categories.includes(category));
}
