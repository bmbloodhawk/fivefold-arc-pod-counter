// Keep the two fictional areas separate from real postal towns.
export const nearbyFixtureAreas = Object.freeze([
  Object.freeze({ id: 'fixture-salem', label: 'Salem (Fixture North)', zip: '00001' }),
  Object.freeze({ id: 'fixture-salem-south', label: 'Salem (Fixture South)', zip: '00002' }),
]);
export function resolveFixtureArea(input) {
  if (typeof input !== 'string') return [];
  const key = input.normalize('NFC').trim().toLowerCase();
  return nearbyFixtureAreas.filter(row => key === row.label.toLowerCase() || key === row.zip || key === 'salem');
}
export function fixtureAreaFromCoordinates(latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || longitude < 20 || longitude >= 21) return null;
  if (latitude >= 10 && latitude < 11) return 'fixture-salem';
  if (latitude >= -11 && latitude < -10) return 'fixture-salem-south';
  return null;
}

export const validNearbyAreaId = value => typeof value === 'string' && value.length <= 64
  && /^(?:fixture|us-[a-z]{2})-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);

const coordinates = (lat, lon) => Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180;
export function validNearbyAreas(areas, synthetic) {
  return Array.isArray(areas) && areas.length > 0 && areas.length <= 8 && new Set(areas.map(a => a?.id)).size === areas.length
    && areas.every(area => {
      if (!validNearbyAreaId(area?.id) || Object.keys(area).length !== 3) return false;
      if (synthetic) return nearbyFixtureAreas.some(a => a.id === area.id && a.label === area.label && a.zip === area.zip);
      return synthetic === false && area.id.startsWith('us-') && typeof area.label === 'string' && area.label.length > 0 && area.label.length <= 80
        && Array.isArray(area.points) && area.points.length > 0 && area.points.length <= 320
        && area.points.every(p => Array.isArray(p) && p.length === 3 && typeof p[0] === 'string'
          && /^\d{5}$/.test(p[0]) && coordinates(p[1], p[2]));
    });
}

export function findPlayingAreas(areas, value) {
  if (typeof value !== 'string') return [];
  const key = value.normalize('NFC').trim().toLowerCase().replace(/,?\s+/g, ' ');
  return areas.filter(area => {
    if (!area.points) return resolveFixtureArea(value).some(a => a.id === area.id);
    const label = area.label.toLowerCase();
    return label.replace(', ', ' ') === key || label.split(', ')[0] === key || area.points.some(([zip]) => zip === key);
  });
}

// Compare a one-time reading with nearby postal centers on this device. Do
// not assign a distant town when the current region has no local coverage.
export function nearestPlayingArea(areas, latitude, longitude) {
  if (!coordinates(latitude, longitude)) return null;
  const radians = Math.PI / 180, cos = Math.cos(latitude * radians);
  let nearest = null, bestKm = 25;
  for (const area of areas) {
    for (const [, lat, lon] of area.points) {
      const h = Math.sin((lat - latitude) * radians / 2) ** 2
        + cos * Math.cos(lat * radians) * Math.sin((lon - longitude) * radians / 2) ** 2;
      const km = 12742 * Math.asin(Math.sqrt(h));
      if (km < bestKm) { bestKm = km; nearest = area.id; }
    }
  }
  return nearest;
}

export function appendAreaCredit(parent) {
  const doc = parent.ownerDocument, note = doc.createElement('small');
  note.className = 'nearby-help';
  function link(label, href) { const a = doc.createElement('a'); a.textContent = label; a.href = href; a.target = '_blank'; a.rel = 'noreferrer'; return a; }
  note.append('Town data adapted from ', link('GeoNames', 'https://www.geonames.org/'), ' (', link('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'), ').');
  parent.append(note);
}
