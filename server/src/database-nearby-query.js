import { databaseKeyCompare } from './database-key-page.js';

const invalid = () => new TypeError('Invalid bounded Nearby area query.');
export const nearbyAreaId = value => typeof value === 'string' && value.length <= 64 && /^fixture-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
export const nearbyAccountId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
export const nearbyCollectionPath = 'account-history/nearby-profiles-v1.json';
export function nearbyAreaQueryRequest(path, areaId) {
  if (![nearbyCollectionPath, 'staging/' + nearbyCollectionPath].includes(path) || !nearbyAreaId(areaId)) throw invalid();
  return { path: path + '?' + new URLSearchParams({ orderBy: '"browseAreaId"', equalTo: JSON.stringify(areaId), limitToFirst: '50' }), areaId };
}
export function nearbyAreaQueryResult(value, request) {
  if (!request || !nearbyAreaId(request.areaId) || value !== null && (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) throw invalid();
  const rows = Object.entries(value ?? {});
  if (rows.length > 50 || rows.some(([key, row]) => !nearbyAccountId(key) || !row || typeof row !== 'object' || Array.isArray(row)
    || row.browseAreaId !== request.areaId)) throw invalid();
  return rows.sort(([a], [b]) => databaseKeyCompare(a, b)).map(([key, value]) => ({ key, value }));
}
