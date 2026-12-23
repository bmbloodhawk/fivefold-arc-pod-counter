import { manaNames, manaSymbol, manaIdentity } from './mana-symbols.js?v=1';

export function matchesColors(colors, selected, inclusive = false) {
  if (!selected) return true;
  if (!Array.isArray(colors)) return false;
  if (selected === 'C') return colors.length === 0;
  return (inclusive || colors.length === selected.length) && [...selected].every(code => colors.includes(code));
}

export function mountColorFilters(host, changed) {
  host.dataset.selected = '';
  host.dataset.inclusive = 'false';
  host.innerHTML = `<div class="mana-row" role="group" aria-label="Filter by color identity">
    ${Object.entries(manaNames).map(([code, name]) => `<button type="button" data-filter="${code}" aria-label="${name}" aria-pressed="false">${manaSymbol(code)}</button>`).join('')}
    </div><div class="mana-options" hidden><label><input type="checkbox"> Include more colors</label>
    <button type="button" class="text-action">Clear colors</button></div>`;
  const options = host.querySelector('.mana-options'), include = options.querySelector('input');
  const buttons = host.querySelectorAll('[data-filter]');
  function update(selected) {
    host.dataset.selected = selected;
    options.hidden = !selected;
    include.parentElement.hidden = selected === 'C' || selected.length === 5;
    if (!selected || selected === 'C') include.checked = false;
    host.dataset.inclusive = String(include.checked);
    for (const button of buttons) button.setAttribute('aria-pressed', String(selected.includes(button.dataset.filter)));
    changed();
  }
  for (const button of buttons) button.onclick = () => {
    const code = button.dataset.filter, prior = host.dataset.selected || '';
    if (prior.includes(code)) update(prior.replace(code, ''));
    else update(code === 'C' || prior === 'C' ? code : prior + code);
  };
  include.onchange = () => update(host.dataset.selected);
  options.querySelector('button').onclick = () => update('');
}

export function deckMatchesSearch(deck, query) {
  const terms = String(query || '').normalize('NFKC').trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const names = [deck.name || '', deck.commanderName || '', ...(deck.commanderNames || [])]
    .join(' ').normalize('NFKC').toLowerCase();
  return terms.every(term => names.includes(term));
}

export function renderDeckLibrary({ content, status }, { decks, query, editorOpen, escapeHtml }) {
  const searchQuery = query.trim();
  const filter = content.closest?.('#deckLibraryView')?.querySelector('.mana-filters')?.dataset;
  const visibleDecks = decks.filter(deck => matchesColors(deck.colors, filter?.selected, filter?.inclusive === 'true') && deckMatchesSearch(deck, searchQuery));
  content.innerHTML = visibleDecks.length ? `<div class="box-grid">${visibleDecks.map(deck => {
    const id = escapeHtml(deck.deckId);
    return `<details class="deck-box"><summary>${boxFace(deck, escapeHtml)}</summary>
      <div class="box-actions">${deck.notes ? `<p>${escapeHtml(deck.notes)}</p>` : ''}
      <button type="button" data-edit-deck="${id}">Edit</button>
      <button type="button" data-toggle-favorite="${id}">${deck.favorite ? 'Unfavorite' : 'Favorite'}</button>
      <button type="button" data-toggle-archive="${id}">${deck.archived ? 'Restore' : 'Archive'}</button>
      <button type="button" data-export-deck="${id}">Export deck</button>
      <button type="button" data-remove-deck="${id}">Remove</button></div></details>`;
  }).join('')}</div>${credits}` : '';
  if (visibleDecks.length && content.querySelectorAll) void loadArt().then(() => paintArt(content));
  content.hidden = !visibleDecks.length;
  if (!editorOpen) status.textContent = !decks.length ? 'No saved decks yet. Choose Add deck to save your first deck.'
    : filter?.selected && !visibleDecks.length ? 'No matches. Try clearing the color filter or search.'
    : !visibleDecks.length ? `No decks match “${searchQuery}”. Try a deck or commander name.`
      : searchQuery || filter?.selected ? `${visibleDecks.length} of ${decks.length} saved decks` : `${visibleDecks.length} saved deck${visibleDecks.length === 1 ? '' : 's'}`;
}

const credits = `<p class="box-credit">Card art via <a href="https://scryfall.com" target="_blank" rel="noreferrer">Scryfall</a>. Fivefold Arc is unofficial fan content under the <a href="https://company.wizards.com/en/legal/fancontentpolicy" target="_blank" rel="noreferrer">Fan Content Policy</a>. Wizards of the Coast does not approve or endorse it. Portions © Wizards of the Coast LLC.</p>`;
let catalog = [], loading;
const byName = new Map();
const key = name => name.trim().normalize('NFKC').toLowerCase();
async function loadArt() {
  if (catalog.length) return;
  loading ??= fetch('./commander-art.json?v=1').then(async response => {
    if (!response.ok) throw new Error();
    const rows = await response.json();
    catalog = rows.map(([commanderName, colors, artist, path]) => {
      const card = { commanderName, colors, artist, path };
      byName.set(key(commanderName), card);
      byName.set(key(commanderName.split(' // ')[0]), card);
      return card;
    });
  }).catch(() => { loading = null; });
  return loading;
}

function boxFace(deck, escape) {
  const commander = deck.commanderName || deck.commanderNames?.join(' / ') || '';
  const first = deck.commanderNames?.[0] || commander;
  const colors = deck.colors || [];
  return `<span class="box-art" data-art="${escape(first)}"></span>
    <span class="box-info"><strong>${escape(deck.name || commander)}</strong>
    ${deck.name ? `<span>${escape(commander)}</span>` : ''}
    ${deck.archived ? '<em>Archived</em>' : ''}
    <span class="box-colors" data-colors="${escape(colors.join(' '))}">${manaIdentity(deck.colors)}</span>
    </span>${deck.favorite ? `<span class="box-badge" aria-label="★ ${escape(commander)}">★</span>` : ''}`;
}

function paintArt(root) {
  for (const slot of root.querySelectorAll('[data-art]')) {
    const card = byName.get(key(slot.dataset.art));
    if (!card || slot.firstChild) continue;
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    const credit = document.createElement('small');
    credit.textContent = card.artist;
    img.onerror = () => slot.replaceChildren();
    img.src = 'https://cards.scryfall.io/art_crop/front/' + card.path;
    slot.append(img, credit);
  }
}

const guestKey = 'fivefold-arc:guest-commander-stars';
export function lastPlayedDecks(decks, games) {
  const time = game => game.completedAt ?? game.savedAt;
  const ids = new Set([...games].sort((a, b) => time(b) - time(a)).map(game => game.deckId));
  const byId = new Map(decks.map(deck => [deck.deckId, deck]));
  return [...ids].map(id => byId.get(id)).filter(Boolean);
}

export function openDeckBoxes({ dialog, decks, choose, history, escapeHtml, guest = false }) {
  const gallery = !decks.length;
  let stars = new Set();
  if (guest) {
    try { stars = new Set(JSON.parse(localStorage.getItem(guestKey) || '[]')); } catch {}
  }
  let tab = 0, limit = 24, recent, historyError = false;
  dialog.innerHTML = `<div class="box-head"><header class="deck-library-header">
    <h2>${choose ? 'Choose a deck' : 'Commander gallery'}</h2><button type="button" class="text-action" autofocus>Close</button></header>
    <input type="search" aria-label="Search decks or commanders" placeholder="Search deck or commander" autocomplete="off">
    <nav aria-label="Deck filters"></nav><div class="mana-filters"></div></div>
    ${choose ? '<button class="text-action box-manual" type="button">Enter commanders manually</button>' : ''}
    <div class="box-status" role="status"></div><div class="box-grid"></div>
    <button type="button" class="secondary-action box-more">Show more</button>${credits}`;
  const grid = dialog.querySelector('.box-grid'), input = dialog.querySelector('input');
  const status = dialog.querySelector('[role=status]'), more = dialog.querySelector('.box-more');
  const nav = dialog.querySelector('nav');
  const filters = dialog.querySelector('.mana-filters');
  mountColorFilters(filters, () => { limit = 24; dialog.scrollTop = 0; draw(); });
  dialog.querySelector('header button').onclick = () => dialog.close();
  if (choose) dialog.querySelector('.box-manual').onclick = () => { dialog.close(); choose(null); };
  const labels = gallery ? ['Commanders'] : ['All decks', '★ Favorites', 'Last played', 'Browse'];
  if (guest) labels.push('★ Favorites');
  const live = () => dialog.open && dialog.contains(grid);
  function draw() {
    if (!live()) return;
    const browse = gallery || tab === 3;
    const source = browse ? catalog : tab === 2 ? recent || [] : decks;
    const query = input.value;
    const matches = source.filter(deck => {
      if (tab === 1 && !(guest ? stars.has(deck.commanderName) : deck.favorite)) return false;
      return matchesColors(deck.colors, filters.dataset.selected, filters.dataset.inclusive === 'true') && deckMatchesSearch(deck, query);
    });
    Array.from(nav.children).forEach((button, index) => button.setAttribute('aria-pressed', String(index === tab)));
    status.textContent = browse && !catalog.length ? (loading ? 'Loading commanders…' : 'Art unavailable. Close and enter a commander manually.')
      : tab === 2 && !recent ? (historyError ? 'Game history unavailable.' : 'Checking saved games…')
      : filters.dataset.selected && !matches.length ? 'No matches. Try clearing the color filter or search.'
      : !matches.length ? (tab === 1 ? 'No matching favorites.' : tab === 2 ? 'No matching decks in saved games.' : 'No matches. Try another name.')
      : guest ? 'Favorites are visible to anyone using this browser. Tap a star to save or remove one.'
      : tab === 3 ? 'Choose a commander without linking a deck.' : '';
    if (filters.dataset.selected && matches.length) status.textContent = `${matches.length} match${matches.length === 1 ? '' : 'es'}. ` + status.textContent;
    more.hidden = matches.length <= limit;
    grid.replaceChildren();
    for (const deck of matches.slice(0, limit)) {
      const box = document.createElement('div');
      box.className = 'deck-box';
      const face = document.createElement('button');
      face.type = 'button';
      face.className = 'box-pick';
      face.innerHTML = boxFace(deck, escapeHtml);
      face.onclick = () => {
        if (!choose) return toggle();
        dialog.close();
        choose(deck);
      };
      box.append(face);
      function toggle() {
        const name = deck.commanderName;
        if (stars.has(name)) stars.delete(name); else stars.add(name);
        try { localStorage.setItem(guestKey, JSON.stringify([...stars])); }
        catch { status.textContent = 'Browser storage unavailable. Favorites only last while this window is open.'; }
        if (tab === 1) draw(); else updateStar();
      }
      const star = document.createElement('button');
      function updateStar() {
        const saved = stars.has(deck.commanderName);
        star.textContent = saved ? '★' : '☆';
        star.setAttribute('aria-pressed', String(saved));
        star.setAttribute('aria-label', 'Favorite ' + deck.commanderName);
      }
      if (guest) {
        star.type = 'button';
        star.className = 'box-badge';
        star.onclick = toggle;
        updateStar();
        box.append(star);
      }
      grid.append(box);
    }
    paintArt(grid);
  }
  labels.forEach((label, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = async () => {
      tab = index;
      limit = 24;
      dialog.scrollTop = 0;
      draw();
      if (index !== 2 || recent) return;
      try {
        const games = await history();
        if (!live()) return;
        recent = lastPlayedDecks(decks, games);
      } catch { historyError = true; }
      draw();
    };
    nav.append(button);
  });
  input.oninput = () => { limit = 24; dialog.scrollTop = 0; draw(); };
  more.onclick = () => { limit += 24; draw(); };
  dialog.onclose = () => { if (!dialog.open) dialog.replaceChildren(); };
  dialog.showModal();
  dialog.scrollTop = 0;
  const ready = loadArt();
  draw();
  void ready.then(() => { if (gallery || tab === 3) draw(); else if (live()) paintArt(grid); });
}
