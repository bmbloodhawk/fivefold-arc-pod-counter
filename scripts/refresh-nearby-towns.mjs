// Usage: node scripts/refresh-nearby-towns.mjs path/to/US.txt
// Adapted from GeoNames US.zip, https://download.geonames.org/export/zip/
// CC BY 4.0, https://creativecommons.org/licenses/by/4.0/
// Group postal places by town and state. No player data is used.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const towns = new Map();
for (const line of readFileSync(process.argv[2], 'utf8').split('\n')) {
  const [country, zip, city, , state, , , , , lat, lon] = line.split('\t');
  if (country !== 'US' || !/^\d{5}$/.test(zip) || !/^[A-Z]{2}$/.test(state) || !city || !lat || !lon
    || !(Math.abs(lat) < 90 && Math.abs(lon) < 180)) continue;
  const label = city.trim() + ', ' + state;
  const id = 'us-' + state.toLowerCase() + '-' + city.toLowerCase().normalize('NFD')
    .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const town = towns.get(id) ?? { id, label, points: [] };
  if (town.label.toLowerCase() !== label.toLowerCase()) throw Error('Ambiguous town: ' + id);
  town.points.push([zip, Math.round(Number(lat) * 100) / 100, Math.round(Number(lon) * 100) / 100]);
  towns.set(id, town);
}
if (towns.size < 10000) throw Error('Expected a complete US.txt');
const rows = [...towns.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
writeFileSync(new URL('../server/static-data/nearby-towns.json.gz', import.meta.url), gzipSync(JSON.stringify(rows)));
console.log(rows.length + ' towns, largest town ' + Math.max(...rows.map(row => row.points.length)) + ' ZIPs');
