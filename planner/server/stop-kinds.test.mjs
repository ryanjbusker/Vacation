/**
 * Scenic drive vs trail classification + day titles.
 * Run: node planner/server/stop-kinds.test.mjs
 */
import assert from 'node:assert/strict';
import {
  isScenicDriveName,
  isTrailStopName,
  classifyStopKind,
  itemsHaveTrailStop,
  itemsHaveScenicDrive,
  dayTitleForFocus,
} from '../src/lib/stopKinds.js';
import { buildItinerary, inferDayFocus } from '../src/lib/scoring.js';
import { inferFocusFromItems } from './poiFilter.js';
import { buildGroundedRoutes, buildGroundedIdeas } from './trails.js';

function assertDrive(name, osmTags = null) {
  assert.equal(isScenicDriveName(name, osmTags), true, `expected scenic drive: ${name}`);
  assert.equal(isTrailStopName(name, osmTags), false, `must not be trail: ${name}`);
  assert.equal(classifyStopKind(name, { osmTags }), 'scenic_drive', name);
}

function assertTrail(name, osmTags = null) {
  assert.equal(isTrailStopName(name, osmTags), true, `expected trail: ${name}`);
  assert.equal(isScenicDriveName(name, osmTags), false, `must not be drive: ${name}`);
  assert.equal(classifyStopKind(name, { osmTags }), 'trail', name);
}

// --- Name / OSM classification ---
assertDrive('Chisos Basin Road');
assertDrive('Ross Maxwell Scenic Drive');
assertDrive('Fig Tree Drive');
assertDrive('Going-to-the-Sun Road');
assertDrive('Going-to-the-Sun Road scenic drive');
assertDrive('Park Loop Road');
assertDrive('Blue Ridge Parkway');
assertDrive('Beartooth Highway');
assertDrive('Tioga Rd');
assertDrive('Coastal Drive');
assertDrive('Basin Access Road', { highway: 'secondary' });

assertTrail('Lost Mine Trail');
assertTrail('Fig Tree Drive rainforest walk');
assertTrail('Highline Trail (Logan Pass toward Granite Park)');
assertTrail('Mist Trail');
assertTrail('Shirley Heights Lookout Trail');
assertTrail('Window Trail', { highway: 'path' });
assertTrail('South Rim Trail', { route: 'hiking' });

assert.equal(classifyStopKind("Nelson's Dockyard"), 'sightseeing');
assert.equal(dayTitleForFocus('hiking', 'Lost Mine Trail'), 'Trail day: Lost Mine Trail');
assert.equal(dayTitleForFocus('outdoors', 'Chisos Basin Road'), 'Scenic drive: Chisos Basin Road');
assert.equal(dayTitleForFocus('hiking', 'Chisos Basin Road'), 'Scenic drive: Chisos Basin Road');

assert.equal(itemsHaveScenicDrive(['Chisos Basin Road — overlooks']), true);
assert.equal(itemsHaveTrailStop(['Chisos Basin Road — overlooks']), false);
assert.equal(itemsHaveTrailStop(['Lost Mine Trail — 4.8 mi']), true);
assert.equal(itemsHaveTrailStop(['Fig Tree Drive rainforest walk']), true);
assert.equal(itemsHaveScenicDrive(['Fig Tree Drive rainforest walk']), false);

// --- Focus inference: roads never become hiking ---
assert.equal(inferDayFocus(['Chisos Basin Road', 'Hot Springs'], 'hiking'), 'outdoors');
assert.equal(inferDayFocus(['Ross Maxwell Scenic Drive'], 'outdoors'), 'outdoors');
assert.equal(inferDayFocus(['Lost Mine Trail — 4.8 mi'], 'hiking'), 'hiking');
assert.equal(inferDayFocus(['Fig Tree Drive'], 'outdoors'), 'outdoors');
assert.equal(inferDayFocus(['Fig Tree Drive rainforest walk'], 'hiking'), 'hiking');
assert.equal(inferFocusFromItems(['Going-to-the-Sun Road scenic drive'], 'hiking'), 'outdoors');
assert.equal(inferFocusFromItems(['Highline Trail'], 'hiking'), 'hiking');

console.log('ok: stop kind classification + focus');

// --- Big Bend itinerary must not title a road as Trail day ---
const bigBend = {
  id: 'big-bend',
  name: 'Big Bend National Park',
  region: 'Texas, USA',
  lat: 29.25,
  lon: -103.25,
  itineraryIdeas: {
    sightseeing: ['Santa Elena Canyon'],
    hiking: ['Chisos Basin Road', 'Lost Mine Trail', 'Window Trail'],
    outdoors: ['Ross Maxwell Scenic Drive', 'Hot Springs'],
    city: [],
    backpacking: [],
    beach: [],
  },
  routes: [
    {
      id: 'bb-chisos-road',
      name: 'Chisos Basin Road',
      activity: 'hiking', // mis-tagged on purpose — must still not become Trail day
      nights: 0,
      distanceMi: 6,
      elevationFt: 200,
      difficulty: 'Easy',
    },
    {
      id: 'bb-lost-mine',
      name: 'Lost Mine Trail',
      activity: 'hiking',
      nights: 0,
      distanceMi: 4.8,
      elevationFt: 1100,
      difficulty: 'Moderate',
    },
    {
      id: 'bb-ross',
      name: 'Ross Maxwell Scenic Drive',
      activity: 'scenic_drive',
      nights: 0,
      difficulty: 'Easy',
    },
  ],
};

const bbPlan = buildItinerary(bigBend, {
  nights: 4,
  budget: 2800,
  weights: { sightseeing: 20, hiking: 40, outdoors: 30, city: 5, backpacking: 0, beach: 5 },
});

const titles = bbPlan.map((d) => d.title);
console.log('Big Bend titles:', titles);
for (const d of bbPlan) {
  assert.doesNotMatch(
    d.title,
    /Trail day:.*\b(Road|Drive|Highway|Parkway|Byway)\b/i,
    `road must not be Trail day: ${d.title}`,
  );
  if (/Trail day/i.test(d.title)) {
    assert.ok(itemsHaveTrailStop(d.items, d.route), `Trail day needs a real trail: ${d.title}`);
  }
  if (/Chisos Basin Road/i.test(d.title) || /Ross Maxwell/i.test(d.title)) {
    assert.match(d.title, /Scenic drive/i, `drive title expected: ${d.title}`);
    assert.notEqual(d.focus, 'hiking', `drive day focus must not be hiking: ${d.title}`);
  }
}

// Hiking days need a real trail stop
for (const d of bbPlan) {
  if (d.focus === 'hiking') {
    assert.ok(itemsHaveTrailStop(d.items, d.route), `hiking day lacks trail: ${JSON.stringify(d)}`);
  }
}

console.log('ok: Big Bend day titles');

// --- Antigua: Fig Tree Drive is outdoors drive; rainforest walk is trail ---
const antigua = {
  id: 'antigua',
  name: 'Antigua',
  region: 'Caribbean',
  lat: 17.06,
  lon: -61.8,
  itineraryIdeas: {
    sightseeing: ["Nelson's Dockyard", "Betty's Hope"],
    hiking: ['Fig Tree Drive rainforest walk', 'Shirley Heights Lookout Trail'],
    outdoors: ['Fig Tree Drive', "Devil's Bridge"],
    city: ['St. John\'s'],
    backpacking: [],
    beach: ['Darkwood Beach', 'Half Moon Bay'],
  },
  routes: [],
};

const agPlan = buildItinerary(antigua, {
  nights: 5,
  budget: 8000,
  occasion: 'honeymoon',
  weights: { sightseeing: 29, hiking: 29, outdoors: 5, city: 14, backpacking: 0, beach: 24 },
});
for (const d of agPlan) {
  assert.doesNotMatch(d.title, /Trail day:\s*Fig Tree Drive$/i);
  if (/Fig Tree Drive$/i.test(String(d.items?.[0] || '')) && !/walk/i.test(String(d.items?.[0] || ''))) {
    assert.notEqual(d.focus, 'hiking');
  }
}
console.log('ok: Antigua Fig Tree Drive');

// --- Glacier: Going-to-the-Sun must be scenic_drive in grounded routes ---
const glacierDest = {
  id: 'glacier',
  name: 'Glacier National Park',
  lat: 48.76,
  lon: -113.787,
};
const glacierFeatures = {
  trails: [
    { name: 'Highline Trail', source: 'guide', distanceMi: 11, lat: 48.7, lon: -113.7 },
    { name: 'Going-to-the-Sun Road', source: 'wikipedia', kind: 'trail', lat: 48.6, lon: -113.8 },
  ],
  scenicDrives: [],
  trailheads: [],
  camps: [],
  attractions: ['Going-to-the-Sun Road scenic drive', 'Logan Pass Visitor Center'],
  attractionMeta: {},
};
const gRoutes = buildGroundedRoutes(glacierDest, glacierFeatures, 4);
const sun = gRoutes.routes.find((r) => /going-to-the-sun/i.test(r.name));
assert.ok(sun, 'Going-to-the-Sun should appear as a route');
assert.equal(sun.activity, 'scenic_drive', `expected scenic_drive, got ${sun.activity}`);
assert.ok(
  !gRoutes.routes.some((r) => r.activity === 'hiking' && /going-to-the-sun|basin road/i.test(r.name)),
  'road must not be hiking activity',
);
const gIdeas = buildGroundedIdeas(glacierDest, glacierFeatures, gRoutes.routes);
assert.ok(
  !(gIdeas.itineraryIdeas.hiking || []).some((n) => isScenicDriveName(n)),
  'hiking ideas must not include scenic drives',
);
assert.ok(
  (gIdeas.itineraryIdeas.outdoors || []).some((n) => /going-to-the-sun|sun road/i.test(n)),
  'outdoors should include the sun road',
);

console.log('ok: Glacier Going-to-the-Sun Road');
console.log('all stop-kinds tests passed');
