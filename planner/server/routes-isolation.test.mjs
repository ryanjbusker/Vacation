/**
 * Ensure Glacier itineraries never pull Yosemite routes (and vice versa).
 * Run: node planner/server/routes-isolation.test.mjs
 */
import assert from 'node:assert/strict';
import {
  findClassicCorridor,
  placeAliasMatches,
  nameBelongsToOtherPark,
  classicRouteForNights,
} from './classicRoutes.js';
import {
  buildGroundedRoutes,
  fetchWikipediaTrailMentions,
  gatherPlaceFeatures,
} from './trails.js';
import { buildGroundedItinerary } from './discover.js';

const YOSEMITE_MARKERS = [
  /mist trail/i,
  /vernal fall/i,
  /half dome/i,
  /happy isles/i,
  /glacier point/i,
  /little yosemite/i,
  /tuolumne/i,
  /john muir/i,
  /ostrander/i,
  /taft point/i,
  /panorama trail/i,
];

const GLACIER_MARKERS = [
  /highline/i,
  /grinnell/i,
  /iceberg lake/i,
  /avalanche lake/i,
  /hidden lake/i,
  /logan pass/i,
  /many glacier/i,
];

function routeBlob(routes) {
  return JSON.stringify(routes || []);
}

{
  assert.equal(placeAliasMatches('Yosemite National Park', 'yosemite'), true);
  assert.equal(placeAliasMatches('Glacier National Park', 'glacier national park'), true);
  assert.equal(placeAliasMatches('Glacier National Park', 'yosemite'), false);
  // Bare "glacier" must not be used as a classic alias match against random text
  assert.equal(placeAliasMatches('Yosemite National Park Glacier Point', 'glacier national park'), false);
  console.log('ok: placeAliasMatches word-boundary aliases');
}

{
  const glacier = findClassicCorridor('Glacier National Park (U.S.)', {
    id: 'live-glacier-national-park',
    lat: 48.76,
    lon: -113.79,
  });
  assert.ok(glacier, 'expected Glacier classic corridor');
  assert.match(glacier.id, /glacier/i);
  assert.ok(glacier.dayHikes.some((h) => /Highline/i.test(h.name)));
  assert.ok(glacier.dayHikes.some((h) => /Grinnell/i.test(h.name)));

  const yose = findClassicCorridor('Yosemite National Park', {
    id: 'live-yosemite-national-park',
    lat: 37.87,
    lon: -119.54,
  });
  assert.ok(yose);
  assert.match(yose.id, /yosemite/i);

  // Location guard: Glacier coords must not accept Yosemite corridor
  const wrong = findClassicCorridor('Yosemite National Park', {
    id: 'nope',
    name: 'Yosemite National Park',
    lat: 48.76,
    lon: -113.79,
  });
  assert.equal(wrong, null, 'Yosemite alias + Glacier lat/lon must not match');

  console.log('ok: findClassicCorridor id/alias + latLon guard');
}

{
  assert.equal(
    nameBelongsToOtherPark('Mist Trail to Vernal Fall', 'Glacier National Park'),
    true,
  );
  assert.equal(
    nameBelongsToOtherPark('Glacier Point', 'Glacier National Park'),
    true,
  );
  assert.equal(
    nameBelongsToOtherPark('Highline Trail (Glacier National Park)', 'Glacier National Park', {
      id: 'live-glacier-national-park',
      lat: 48.76,
      lon: -113.79,
    }),
    false,
  );
  assert.equal(
    nameBelongsToOtherPark('Mist Trail to Vernal Fall', 'Yosemite National Park', {
      id: 'live-yosemite-national-park',
    }),
    false,
  );
  console.log('ok: nameBelongsToOtherPark cross-park rejection');
}

{
  const glacierDest = {
    id: 'live-glacier-national-park',
    name: 'Glacier National Park',
    lat: 48.7596,
    lon: -113.787,
    live: true,
  };
  const features = await gatherPlaceFeatures(glacierDest, { timeoutMs: 8000 });
  const { routes } = buildGroundedRoutes(glacierDest, features, 4);
  const blob = routeBlob(routes);
  for (const re of YOSEMITE_MARKERS) {
    assert.equal(re.test(blob), false, `Glacier routes must not include ${re}: ${blob.slice(0, 400)}`);
  }
  assert.ok(
    GLACIER_MARKERS.some((re) => re.test(blob)),
    `expected Glacier classics in routes: ${blob.slice(0, 500)}`,
  );
  console.log(
    'ok: Glacier grounded routes →',
    routes.map((r) => r.name).slice(0, 6).join('; '),
  );
}

{
  const yoseDest = {
    id: 'live-yosemite-national-park',
    name: 'Yosemite National Park',
    lat: 37.8651,
    lon: -119.5383,
    live: true,
  };
  const features = await gatherPlaceFeatures(yoseDest, { timeoutMs: 8000 });
  const { routes } = buildGroundedRoutes(yoseDest, features, 4);
  const blob = routeBlob(routes);
  assert.ok(/mist trail|happy isles|john muir/i.test(blob), blob.slice(0, 400));
  for (const re of [/highline trail/i, /grinnell glacier/i, /iceberg lake/i, /avalanche lake/i]) {
    assert.equal(re.test(blob), false, `Yosemite must not include ${re}`);
  }
  console.log(
    'ok: Yosemite grounded routes →',
    routes.map((r) => r.name).slice(0, 6).join('; '),
  );
}

{
  // Wikipedia mentions for Glacier must not surface Mist Trail / Glacier Point
  const mentions = await fetchWikipediaTrailMentions('Glacier National Park');
  const titles = mentions.map((m) => m.name).join(' | ');
  assert.equal(/mist trail/i.test(titles), false, titles);
  assert.equal(/glacier point/i.test(titles), false, titles);
  assert.equal(/ostrander|taft point|panorama trail/i.test(titles), false, titles);
  console.log('ok: Wikipedia Glacier mentions filtered →', titles.slice(0, 200));
}

{
  // End-to-end itinerary (no AI key required)
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENAI_API_KEY;
  const out = await buildGroundedItinerary(
    {
      id: 'live-glacier-national-park',
      name: 'Glacier National Park',
      live: true,
      country: 'US',
      region: 'Montana',
      short: 'Alpine lakes and Going-to-the-Sun Road',
      scores: { sightseeing: 75, hiking: 95, outdoors: 98, city: 10, backpacking: 85 },
      nightlyLodging: 160,
      dailyFood: 55,
      dailyActivities: 40,
      transportIn: 140,
      lat: 48.7596,
      lon: -113.787,
      tags: ['hiking', 'outdoors'],
      routes: [],
      itineraryIdeas: { sightseeing: [], hiking: [], outdoors: [], city: [], backpacking: [] },
    },
    { nights: 3, budget: 2000, region: 'US', weights: { hiking: 40, outdoors: 30, backpacking: 20, sightseeing: 10, city: 0 } },
  );

  const text = JSON.stringify(out.itinerary) + JSON.stringify(out.destination?.routes || []);
  for (const re of YOSEMITE_MARKERS) {
    assert.equal(re.test(text), false, `itinerary leaked ${re}`);
  }
  assert.ok(
    /highline|grinnell|iceberg|avalanche|hidden lake|logan|many glacier/i.test(text),
    text.slice(0, 600),
  );
  console.log('ok: Glacier itinerary end-to-end has no Yosemite hikes');
}

{
  const corridor = findClassicCorridor('Yosemite National Park');
  const route = classicRouteForNights(corridor, 2, 'Yosemite National Park');
  assert.ok(/happy isles|little yosemite|mist trail/i.test(JSON.stringify(route)));
  console.log('ok: Yosemite classic corridor still intact');
}

console.log('\nAll route-isolation tests passed.');
