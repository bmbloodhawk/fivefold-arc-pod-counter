import assert from 'node:assert/strict';
import test from 'node:test';
import { nearbyFixtureAreas, resolveFixtureArea, fixtureAreaFromCoordinates } from './nearby-areas.mjs';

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
