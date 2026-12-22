// Zero means no deck declaration. Player skill is optional and never inferred from a deck.
// A broad self-description, independent of both disruption and win timing.
export const playstyleLabels = Object.freeze({
  aggro: 'Aggro', midrange: 'Midrange', control: 'Control', combo: 'Combo', ramp: 'Ramp',
  tempo: 'Tempo', politics: 'Politics', hybrid: 'Hybrid', other: 'Other',
});
export const disruptionLevels = Object.freeze({ light: 'Light', moderate: 'Moderate', heavy: 'Heavy' });
export const disruptionLimits = [['any', 'Any amount'], ['moderate', 'Up to moderate'], ['light', 'Light only']];
export const playModeLabels = Object.freeze({ 'in-person': 'In person', remote: 'Remote', both: 'In person or remote' });
export const playerSkillLabels = ['New', 'Learning', 'Comfortable', 'Experienced', 'Expert'];
const standard = ['bracket', 'pace', 'consistency'];
const extended = [...standard, 'earliest', 'combo', 'disruption'];
const categories = ['chaos', 'control', 'stax', 'resource-denial'];
const turn = value => Number.isInteger(value) && value >= 0 && value <= 20;

export function validRosterCommander(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 160 && [...value].length <= 80
    && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
    && !/(?:[a-z][a-z0-9+.-]*:\S|\/\/\S|www\.|[\p{L}\d-]+\.[\p{L}\d-]+)/iu.test(value);
}

export function validMatching(value, deckDetails = false, deckRoster = false, playerSkill = false, playMode = false, levels = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.hasOwn(value, 'playMode')) {
    const { playMode: mode, ...rest } = value;
    return deckDetails && deckRoster && playerSkill && playMode && typeof mode === 'string'
      && Object.hasOwn(playModeLabels, mode) && validMatching(rest, deckDetails, deckRoster, playerSkill, false, levels);
  }
  if (Object.hasOwn(value, 'skill')) {
    const { skill, ...summary } = value;
    return deckDetails && deckRoster && playerSkill && Number.isInteger(skill) && skill >= 1 && skill <= 5
      && validMatching(summary, deckDetails, deckRoster, false, false, levels);
  }
  if (!Object.hasOwn(value, 'roster')) return validSummary(value, deckDetails, levels);
  if (!deckDetails || !deckRoster) return false;
  const { roster, ...general } = value;
  return validSummary(general, true, levels) && Array.isArray(roster) && roster.length > 0 && roster.length <= 6
    && [...roster].every(entry => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Reflect.ownKeys(entry).length !== extended.length + 1 + Number(Object.hasOwn(entry, 'disruptionLevel'))
          + Number(Object.hasOwn(entry, 'playstyle')) || !Object.hasOwn(entry, 'commander')) return false;
      const { commander, ...summary } = entry;
      return validRosterCommander(commander) && validSummary(summary, true, levels);
    });
}

function validSummary(value, deckDetails, levels) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.hasOwn(value, 'playstyle')) {
    const { playstyle, ...summary } = value;
    return levels === 'traits' && deckDetails && typeof playstyle === 'string' && Object.hasOwn(playstyleLabels, playstyle)
      && Object.hasOwn(summary, 'disruption') && validSummary(summary, true, true);
  }
  if (Object.hasOwn(value, 'disruptionLevel')) {
    const { disruptionLevel, ...summary } = value;
    return levels && deckDetails && typeof disruptionLevel === 'string' && Object.hasOwn(disruptionLevels, disruptionLevel)
      && Object.hasOwn(summary, 'disruption') && validSummary(summary, true, false);
  }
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
