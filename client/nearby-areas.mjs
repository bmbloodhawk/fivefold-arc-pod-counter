// Fictional TEST geography only. No coordinates leave this pure conversion.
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
