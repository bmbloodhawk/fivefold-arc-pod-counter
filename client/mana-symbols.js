export const manaNames = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };

export function manaSymbol(code) {
  if (!Object.hasOwn(manaNames, code)) return '';
  return `<span class="mana-symbol" data-mana="${code}" role="img" aria-label="${manaNames[code]}" title="${manaNames[code]}"></span>`;
}

export function manaIdentity(colors) {
  if (!Array.isArray(colors)) return '';
  if (!colors.length) return manaSymbol('C');
  return [...'WUBRG'].filter(code => colors.includes(code)).map(manaSymbol).join('');
}

// Deck notes retain the full color names in text, including for assistive readers.
export function appendManaIcons(doc, parent, colors) {
  for (const code of colors.length ? colors : ['C']) {
    const icon = doc.createElement('span');
    icon.className = 'mana-symbol';
    icon.setAttribute('data-mana', code);
    icon.setAttribute('aria-hidden', 'true');
    parent.append(icon);
  }
}
