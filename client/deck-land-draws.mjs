// Private what-if model. A state holds the probability of having seen k
// lands and meeting every land drop required through the previous draw.
export function landDraws(library, lands) {
  if (![98, 99].includes(library) || !Number.isInteger(lands) || lands < 0 || lands > library) {
    throw new RangeError('Use the land count of a complete Commander library.');
  }
  function draw(states, alreadySeen, required) {
    const next = Array(states.length + 1).fill(0);
    for (let k = 0; k < states.length; k++) {
      if (!states[k]) continue;
      const chance = (lands - k) / (library - alreadySeen);
      if (k >= required) next[k] += states[k] * (1 - chance);
      if (k + 1 >= required) next[k + 1] += states[k] * chance;
    }
    return next;
  }
  const total = states => Math.min(1, states.reduce((sum, value) => sum + value, 0));
  let keep = [1];
  for (let seen = 0; seen < 7; seen++) keep = draw(keep, seen, 0);

  // The second seven comes from a fully shuffled library and is always kept.
  const accepted = keep.map((chance, k) => k >= 2 && k <= 4 ? chance : 0);
  const rejected = 1 - total(accepted);
  let redraw = accepted.map((chance, k) => chance + rejected * keep[k]);
  const turns = [];
  for (let turn = 1; turn <= 6; turn++) {
    keep = draw(keep, 6 + turn, turn);
    redraw = draw(redraw, 6 + turn, turn);
    turns.push({ turn, keep: total(keep), redraw: total(redraw) });
  }
  return turns;
}
