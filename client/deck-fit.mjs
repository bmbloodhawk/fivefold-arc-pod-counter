// Both pilots supply these estimates. Card lists and private deck data do not enter this comparison.
export function deckFit(mine, theirs) {
  let gap = false, discuss = false, comparable = 0;
  const reasons = [];
  function compare(field, max, title, unit = '') {
    const values = [mine?.[field], theirs?.[field]];
    if (!values.every(value => Number.isInteger(value) && value >= 1 && value <= max)) return;
    comparable++;
    const difference = Math.abs(values[0] - values[1]);
    gap ||= difference >= (field === 'bracket' ? 2 : 3);
    discuss ||= difference >= (field === 'bracket' ? 1 : 2);
    reasons.push(title + ' • you ' + unit + values[0] + ', them ' + unit + values[1]);
  }
  compare('bracket', 5, 'Declared bracket');
  compare('pace', 20, 'Estimated win threat', 'turn ');
  const levels = ['low', 'medium', 'high'];
  const a = mine?.consistency, b = theirs?.consistency;
  const known = levels.includes(a) && levels.includes(b);
  if (known) {
    discuss ||= a !== b;
    reasons.push('Self-reported consistency • you ' + a + ', them ' + b);
  }
  if (!comparable) {
    reasons.push('No shared bracket or win timing estimates. Ask how each deck usually wins.');
    return { label: 'Unrated', reasons };
  }
  if (comparable < 2 || !known) reasons.push('Some pilot estimates are missing. Check expectations before playing.');
  const label = gap ? 'Likely power gap' : discuss || comparable < 2 || !known ? 'Talk first' : 'Good fit';
  return { label, reasons };
}
