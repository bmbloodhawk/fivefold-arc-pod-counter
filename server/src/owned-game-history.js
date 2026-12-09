import { createHash } from 'node:crypto';
import { childCompare } from './database-child-query.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && /^game_[A-Za-z0-9-]{1,80}$/.test(value);
const date = value => value === undefined || value === null || Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
const root = account => `account-history/verified-progress/${account}`;
const branchPath = (account, branch) => root(account) + (branch === 'native' ? '/games' : '/appearanceRecovery/games');
const position = row => ({ value: row.value.completedAt ?? null, key: row.key });
const checked = (store, account) => {
  if (!/^acct_[A-Za-z0-9_-]{1,100}$/.test(account) || typeof store.queryChildren !== 'function' || typeof store.readShallow !== 'function') throw new TypeError('Bounded owned game storage is unavailable.');
};
async function eligible(store, account, branch, row) {
  const game = row.value;
  if (game.completionVerified !== true || !validId(game.gameId) || !date(game.completedAt)) return null;
  const base = root(account), removed = await store.read(base + '/removed/' + row.key + '.json');
  if (removed) return null;
  if (branch === 'recovered') {
    if (typeof game.sourceGameId !== 'string' || !game.sourceGameId) return null;
    const [native, closed, legacy] = await Promise.all([
      store.read(base + '/games/' + row.key + '.json'), store.read(base + '/removedLegacy/' + hash(game.sourceGameId) + '.json'),
      store.read(`account-history/games/${account}/${game.gameId}.json`),
    ]);
    if (native !== null || closed || legacy?.gameId !== game.gameId || legacy.sourceGameId !== game.sourceGameId) return null;
  }
  return { game: structuredClone(game), position: { branch, ...position(row) } };
}
export async function ownedGame(store, account, id) {
  checked(store, account); if (!validId(id)) throw new TypeError('Invalid owned game.');
  const branches = ['native', 'recovered'], sets = await Promise.all(branches.map(branch => store.queryChildren(branchPath(account, branch) + '.json', { orderBy: 'gameId', equalTo: id, limit: 2 })));
  // Two matches may hide additional corruption beyond the bounded query.
  if (sets.some(rows => rows.length > 1)) return null;
  const candidates = await Promise.all(sets.flatMap((rows, index) => rows.map(row => eligible(store, account, branches[index], row))));
  const active = candidates.filter(Boolean); return active.length === 1 ? active[0] : null;
}
export async function ownedGamePage(store, account, { limit, positions }) {
  checked(store, account); const branches = ['native', 'recovered'];
  const sets = await Promise.all(branches.map(branch => positions[branch] === false ? [] : store.queryChildren(branchPath(account, branch) + '.json', {
    orderBy: 'completedAt', limit: limit + 1, boundary: positions[branch],
  })));
  const consumed = [0, 0], candidates = [], next = { ...positions };
  // Spend the bound on physical candidates, not visible rows. Never refill.
  for (let count = 0; count < limit; count++) {
    const left = sets[0][consumed[0]], right = sets[1][consumed[1]]; if (!left && !right) break;
    const index = !left ? 1 : !right ? 0 : childCompare(position(left), position(right)) >= 0 ? 0 : 1;
    const row = sets[index][consumed[index]++], branch = branches[index]; next[branch] = { ...position(row), inclusive: false };
    if (validId(row.value.gameId)) candidates.push({ row, branch });
  }
  const ids = [...new Set(candidates.map(({ row }) => row.value.gameId))], cache = new Map(); let index = 0;
  const results = await Promise.allSettled(Array.from({ length: Math.min(4, ids.length) }, async () => {
    while (index < ids.length) { const id = ids[index++]; cache.set(id, await ownedGame(store, account, id)); }
  }));
  const failed = results.find(result => result.status === 'rejected'); if (failed) throw failed.reason;
  const items = candidates.flatMap(({ row, branch }) => {
    const current = cache.get(row.value.gameId);
    return current?.position.branch === branch && current.position.key === row.key && current.position.value === (row.value.completedAt ?? null) ? [current] : [];
  });
  for (let index = 0; index < branches.length; index++) {
    const branch = branches[index];
    if (sets[index].length === consumed[index] && sets[index].length < limit + 1) next[branch] = false;
    else if (!consumed[index] && sets[index].length && positions[branch] === null) next[branch] = { ...position(sets[index][0]), inclusive: true };
  }
  return { items, positions: next.native === false && next.recovered === false ? null : next };
}
