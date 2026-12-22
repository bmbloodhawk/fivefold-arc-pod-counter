// Private reminders only. The caller supplies the current verified game rows.
// Neither these local references nor the device clock prove a deck was played.
const key = accountId => 'fivefold-arc:deck-game-notes:v1:' + accountId;
const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const deck = value => typeof value === 'string' && /^deck_[A-Za-z0-9-]{1,80}$/.test(value);
const game = value => typeof value === 'string' && /^game_[A-Za-z0-9-]{1,80}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const day = 24 * 60 * 60 * 1000;
const clockSkew = 5 * 60 * 1000;
const maxDecks = 32, maxGames = 100;

function valid(notes, now) {
  if (!record(notes) || Object.keys(notes).length > maxDecks) return false;
  const confirmed = new Set();
  for (const [id, row] of Object.entries(notes)) {
    if (!deck(id) || !record(row) || Object.keys(row).length !== 3 || !positive(row.revision)
      || !positive(row.observedAt) || row.observedAt > now + clockSkew || !record(row.games)
      || Object.keys(row.games).length > maxGames) return false;
    for (const [gameId, observedAt] of Object.entries(row.games)) {
      if (!game(gameId) || confirmed.has(gameId) || !positive(observedAt) || observedAt > row.observedAt) return false;
      confirmed.add(gameId);
    }
  }
  return true;
}

export function clearDeckGameNotes(accountId, win = window) {
  if (!account(accountId)) return false;
  try { win.sessionStorage.removeItem(key(accountId)); return true; }
  catch { return false; }
}

export function createDeckGameNotes({ accountId, isCurrent }, win = window) {
  const current = () => account(accountId) && isCurrent() === true;
  function load() {
    if (!current()) return null;
    const raw = win.sessionStorage.getItem(key(accountId));
    if (raw == null) return {};
    if (typeof raw !== 'string' || raw.length > 512 * 1024) return null;
    const notes = JSON.parse(raw);
    return valid(notes, Date.now()) && current() ? notes : null;
  }
  function change(id, edit) {
    try {
      const notes = deck(id) && load();
      if (!notes || !edit(notes) || !valid(notes, Date.now()) || !current()) return false;
      if (Object.keys(notes).length) win.sessionStorage.setItem(key(accountId), JSON.stringify(notes));
      else win.sessionStorage.removeItem(key(accountId));
      return true;
    } catch { return false; }
  }
  return {
    read(id, revision) {
      try {
        const row = deck(id) && positive(revision) && load()?.[id];
        if (row && row.revision === revision) return { observedAt: row.observedAt, gameIds: Object.keys(row.games) };
      } catch { /* Private notes are optional. */ }
      return { observedAt: null, gameIds: [] };
    },
    mark(id, revision, observedAt) {
      return change(id, notes => {
        const previous = notes[id];
        if (previous && (revision < previous.revision || observedAt < previous.observedAt)) return false;
        notes[id] = { revision, observedAt, games: previous?.revision === revision ? previous.games : {} };
        return true;
      });
    },
    confirm(id, revision, input, enabled) {
      return change(id, notes => {
        const row = notes[id];
        if (!row || row.revision !== revision || typeof enabled !== 'boolean' || !record(input)
          || Object.keys(input).length !== 4) return false;
        const { gameId, startedAt, completedAt, outcome } = input;
        if (!game(gameId) || !positive(startedAt) || !positive(completedAt) || completedAt <= startedAt
          || completedAt > Date.now() + clockSkew || !['win', 'shared-win', 'tie', 'loss'].includes(outcome)) return false;
        // Re-marking the same deck must not move a previous game's pregame boundary.
        const observedAt = row.games[gameId] ?? row.observedAt;
        if (startedAt <= observedAt || completedAt - observedAt > day) return false;
        if (enabled) row.games[gameId] = observedAt;
        else delete row.games[gameId];
        return true;
      });
    },
    clear(id) {
      return change(id, notes => delete notes[id]);
    },
  };
}
