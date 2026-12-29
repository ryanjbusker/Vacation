/**
 * Prefer defaults when /api/itinerary prefs omit weights/region.
 * Run: node planner/server/prefs.test.mjs
 */
import assert from 'node:assert/strict';
import { defaultPrefs, normalizeWeights, buildItinerary } from '../src/lib/scoring.js';
import { buildGroundedItinerary } from './discover.js';

{
  assert.deepEqual(normalizeWeights(null).sightseeing > 0, true);
  assert.deepEqual(normalizeWeights(undefined).hiking > 0, true);
  assert.equal(Object.keys(normalizeWeights({})).length >= 5, true);
  console.log('ok: normalizeWeights tolerates null/undefined/empty');
}

{
  const dest = {
    name: 'Yosemite National Park',
    country: 'US',
    scores: { sightseeing: 70, hiking: 95, outdoors: 98, city: 15, backpacking: 85 },
    nightlyLodging: 160,
    dailyFood: 55,
    dailyActivities: 40,
    transportIn: 120,
    routes: [],
    itineraryIdeas: { sightseeing: ['Half Dome'], hiking: [], outdoors: [], city: [], backpacking: [] },
  };
  const prefs = defaultPrefs(dest, { nights: 4, budget: 2000 });
  assert.ok(prefs.weights);
  assert.ok(prefs.weights.outdoors >= prefs.weights.city);
  assert.equal(prefs.region, 'US');
  assert.equal(prefs.nights, 4);
  assert.equal(prefs.budget, 2000);
  // Must not throw
  const days = buildItinerary(dest, prefs);
  assert.ok(days.length >= 4);
  console.log('ok: defaultPrefs from destination scores', prefs.weights);
}

{
  const prefs = defaultPrefs(null, { nights: 3, budget: 1500 });
  assert.equal(prefs.region, 'ANY');
  assert.ok(prefs.weights.sightseeing > 0 && prefs.weights.beach > 0);
  console.log('ok: defaultPrefs even split without destination');
}

{
  // Reproduces production 500: prefs with nights+budget and no weights
  const dest = {
    id: 'live-yosemite-national-park',
    name: 'Yosemite National Park',
    live: false,
    country: 'US',
    region: 'California',
    short: 'Granite cliffs and waterfalls',
    scores: { sightseeing: 70, hiking: 95, outdoors: 98, city: 15, backpacking: 85 },
    nightlyLodging: 160,
    dailyFood: 55,
    dailyActivities: 40,
    transportIn: 120,
    tags: ['hiking', 'outdoors'],
    routes: [],
    itineraryIdeas: {
      sightseeing: ['Half Dome'],
      hiking: ['Mist Trail'],
      outdoors: [],
      city: [],
      backpacking: [],
    },
  };

  const out = await buildGroundedItinerary(dest, { nights: 4, budget: 2000 });
  assert.ok(out.itinerary?.length >= 4, 'expected itinerary days');
  assert.equal(
    String(out.aiError || out.error || '').includes('Cannot convert undefined'),
    false,
  );
  console.log('ok: buildGroundedItinerary without weights →', out.itinerary.length, 'days');
}

console.log('\nAll prefs tests passed.');
