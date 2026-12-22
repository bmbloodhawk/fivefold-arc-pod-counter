import assert from 'node:assert/strict';
import test from 'node:test';
import { nearbyFixtureAreas, resolveFixtureArea, fixtureAreaFromCoordinates, nearestPlayingArea, playingAreasWithinMiles } from './nearby-areas.mjs';

test('fictional city labels and ZIP aliases select exact distinct coarse areas', () => {
  assert.deepEqual(resolveFixtureArea('Salem'), nearbyFixtureAreas);
  for (const [label, zip, id] of [['Salem (Fixture North)', '00001', 'fixture-salem'], ['Salem (Fixture South)', '00002', 'fixture-salem-south']]) {
    assert.deepEqual(resolveFixtureArea(label).map(row => row.id), [id]);
    assert.deepEqual(resolveFixtureArea(zip).map(row => row.id), [id]);
  }
  assert.deepEqual(resolveFixtureArea('not a fixture city'), []);
});
test('one synthetic coordinate observation yields only a coarse ID or null', () => {
  assert.equal(fixtureAreaFromCoordinates(10.5, 20.5), 'fixture-salem');
  assert.equal(fixtureAreaFromCoordinates(-10.5, 20.5), 'fixture-salem-south');
  for (const pair of [[11,20.5], [10.5,21], [NaN,20], [Infinity,20], ['10.5',20.5], [1000,1000]]) assert.equal(fixtureAreaFromCoordinates(...pair), null);
});

const town = (name, ...points) => ({ id: 'us-or-' + name, label: name, points });
const origin = town('origin', ['01234', 0, 0]);

test('ZIP radius uses the closest postal center of each town, sorted without rounding or changing inputs', () => {
  const near = town('near', ['10100', 5, 5], ['10101', 0, 0.1]);
  const medium = town('medium', ['10200', 0.2, 0]);
  const far = town('far', ['10300', 0, -0.5]);
  const outside = town('outside', ['10400', 1, 0]);
  const areas = [medium, far, origin, outside, near], before = structuredClone(areas);
  for (const [radius, expected] of [[10, [origin, near]], [25, [origin, near, medium]], [50, [origin, near, medium, far]]]) {
    const results = playingAreasWithinMiles(areas, '01234', radius);
    assert.deepEqual(results.map(row => row.area), expected);
    assert.deepEqual(results[0], { area: origin, miles: 0 });
    assert.ok(Math.abs(results[1].miles - 6.90933) < 0.00001);
  }
  assert.deepEqual(areas, before);
  const barelyOutside = town('edge', ['10110', 0.145, 0]);
  assert.deepEqual(playingAreasWithinMiles([origin, barelyOutside], '01234', 10), [{ area: origin, miles: 0 }]);
});

test('ZIP radius allows matching duplicate points and rejects conflicting latitude or longitude', () => {
  const duplicate = town('duplicate', ['01234', 0, 0], ['01234', 0, 0]);
  assert.deepEqual(playingAreasWithinMiles([origin, duplicate], '01234', 10),
    [{ area: origin, miles: 0 }, { area: duplicate, miles: 0 }]);
  for (const [lat, lon] of [[0, 0.1], [-0.1, 0]]) {
    assert.deepEqual(playingAreasWithinMiles([origin, town('other', ['01234', lat, lon])], '01234', 50), []);
  }
});

test('ZIP radius fails closed on fictional or invalid data and unsupported origins or radii', () => {
  for (const areas of [null, [], nearbyFixtureAreas, [origin, ...nearbyFixtureAreas], [origin, origin],
    [origin, town('bad', ['00001', NaN, 0])], [origin, town('bad', ['00001', 91, 0])]]) {
    assert.deepEqual(playingAreasWithinMiles(areas, '01234', 25), []);
  }
  for (const zip of [null, 1234, '1234', '012345', '01234-0000', 'Salem', '45678']) {
    assert.deepEqual(playingAreasWithinMiles([origin], zip, 10), []);
  }
  for (const radius of [null, '10', 0, -10, 25.1, Infinity, 100]) {
    assert.deepEqual(playingAreasWithinMiles([origin], '01234', radius), []);
  }
});

test('nearest playing area still returns only the nearest ID within the 25 km cutoff', () => {
  const second = town('second', ['22222', 0, 0.1]);
  assert.equal(nearestPlayingArea([origin, second], 0, 0.08), second.id);
  assert.equal(nearestPlayingArea([origin], 0, 0.22), origin.id);
  assert.equal(nearestPlayingArea([origin], 0, 0.23), null);
  assert.equal(nearestPlayingArea([origin], 0, 181), null);
});
