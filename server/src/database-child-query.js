import { databaseKeyCompare } from './database-key-page.js';

const invalid = () => new TypeError('Invalid bounded child query.');
export const childKey = key => typeof key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(key);
export const childValue = value => value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value);
const rank = value => value === null ? 0 : value === false ? 1 : value === true ? 2 : 3;
export const childCompare = (left, right) => rank(left.value) - rank(right.value)
  || (typeof left.value === 'number' ? left.value - right.value : 0) || databaseKeyCompare(left.key, right.key);
export function childQueryRequest(path, options = {}) {
  if (typeof path !== 'string' || path.length > 2048 || !/^[\w-]+(?:\/[\w-]+)*\.json$/.test(path)
    || !options || typeof options !== 'object' || Array.isArray(options)) throw invalid();
  const { orderBy, limit, boundary = null, equalTo } = options;
  if (Object.keys(options).some(key => !['orderBy', 'limit', 'boundary', 'equalTo'].includes(key))
    || !Number.isInteger(limit) || limit < 1 || limit > 21 || !['completedAt', 'gameId'].includes(orderBy)) throw invalid();
  const query = new URLSearchParams({ orderBy: JSON.stringify(orderBy) });
  if (orderBy === 'gameId') {
    if (boundary !== null || limit !== 2 || typeof equalTo !== 'string' || !/^game_[A-Za-z0-9-]{1,80}$/.test(equalTo)) throw invalid();
    query.set('equalTo', JSON.stringify(equalTo)); query.set('limitToFirst', '2');
  } else {
    if (equalTo !== undefined || boundary !== null && (!boundary || Object.keys(boundary).length !== 3 || !childKey(boundary.key)
      || !childValue(boundary.value) || typeof boundary.inclusive !== 'boolean')) throw invalid();
    query.set('limitToLast', String(limit));
    // Excludes malformed string/object dates while retaining undated records.
    if (boundary === null) query.set('endAt', '8640000000000000');
    else query.set(boundary.inclusive ? 'endAt' : 'endBefore', JSON.stringify(boundary.value) + ',' + JSON.stringify(boundary.key));
  }
  return { path: path + '?' + query, orderBy, limit, boundary, equalTo };
}
export function childQueryResult(value, request) {
  if (value !== null && (typeof value !== 'object' || ![Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value)))) throw invalid();
  const rows = Object.entries(value ?? {}).filter(([, value]) => value !== null).map(([key, value]) => ({ key, value }));
  if (rows.length > request.limit || rows.some(row => !childKey(row.key) || !row.value || typeof row.value !== 'object' || Array.isArray(row.value))) throw invalid();
  if (request.orderBy === 'gameId') {
    if (rows.some(row => row.value.gameId !== request.equalTo)) throw invalid();
    return rows.sort((left, right) => databaseKeyCompare(left.key, right.key));
  }
  const position = row => ({ key: row.key, value: row.value.completedAt ?? null });
  for (const row of rows) {
    const point = position(row);
    if (!childValue(point.value) || typeof point.value === 'number' && point.value > 8_640_000_000_000_000
      || request.boundary && (childCompare(point, request.boundary) > 0 || !request.boundary.inclusive && childCompare(point, request.boundary) === 0)) throw invalid();
  }
  return rows.sort((left, right) => -childCompare(position(left), position(right)));
}
