export const deckNameKey = name => name.toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ');

// Bit order is part of the generated index. Regenerate when rules change.
export const roleRules = [
  ['Mana or land search', /\badd (?:\{[wubrgc0-9]+\}|(?:one|two|three|four|five|x|an amount of) mana)|search your library for [^.\n]*\b(?:land|forest|mountain|plains|swamp|island) cards?\b/i],
  ['Card draw', /\bdraw (?:a|two|three|four|five|x|that many) cards?\b/i],
  ['Library search', /\bsearch your library for\b/i],
  ['Targeted answers', /\b(?:destroy|exile|counter) (?:up to (?:one|two|three) )?target (?:non\w+ |attacking |blocking |tapped )?(?:creature|artifact|permanent|enchantment|spell|planeswalker|land)\b/i],
  ['Mass removal', /\b(?:destroy|exile) all (?:non\w+ |other )?(?:creatures|artifacts|enchantments|permanents|lands)\b/i],
];
