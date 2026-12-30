/**
 * Glacier lake / lodge-lakeshore aliases count as one stop.
 * Big Bend and Antigua hashes stay unchanged.
 * Run: node planner/server/glacier-aliases.test.mjs
 */
import assert from 'node:assert/strict';
import { placeCanonicalKey, placesAreSame } from '../src/lib/placeNames.js';
import { buildItinerary } from '../src/lib/scoring.js';
import { buildGroundedRoutes, buildGroundedIdeas } from './trails.js';
import { stopsHash } from './enrichCache.js';
import { DESTINATIONS } from '../src/data/destinations.js';

const ALIASES = [
  'Swiftcurrent Lake',
  'Lakeshore walk along Swiftcurrent Lake',
  'Sunset along Swiftcurrent Lake',
  'Swiftcurrent Lake shoreline stroll',
  'Many Glacier Hotel lakeshore',
];

for (const a of ALIASES) {
  for (const b of ALIASES) {
    assert.ok(placesAreSame(a, b), `${a} should match ${b}`);
    assert.equal(placeCanonicalKey(a), placeCanonicalKey(b), `${a} key === ${b} key`);
  }
}
assert.equal(placesAreSame('Lake McDonald at Apgar', 'Sunset at Lake McDonald'), false);
assert.equal(placesAreSame("Nelson's Dockyard", 'Antigua Naval Dockyard'), true);

function texts(itinerary) {
  const out = [];
  for (const d of itinerary || []) {
    for (const slot of ['morning', 'afternoon', 'evening']) {
      for (const e of d.blocks?.[slot] || []) {
        out.push({ day: d.day, slot, text: typeof e === 'string' ? e : e?.text || '' });
      }
    }
  }
  return out;
}

function aliasHits(itinerary) {
  return texts(itinerary).filter(({ text }) =>
    ALIASES.some((a) => placesAreSame(a, String(text).split('—')[0].trim()) || new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(text)),
  );
}

const gl = {
  id: 'glacier',
  name: 'Glacier National Park',
  lat: 48.76,
  lon: -113.787,
  kind: 'park',
};
const gFeatures = { trails: [], scenicDrives: [], trailheads: [], camps: [], attractions: [], attractionMeta: {} };
const glRoutes = buildGroundedRoutes(gl, gFeatures, 4);
const glIdeas = buildGroundedIdeas(gl, gFeatures, glRoutes.routes);
const glDest = {
  ...gl,
  routes: glRoutes.routes,
  itineraryIdeas: glIdeas.itineraryIdeas,
  placePoints: {
    'Highline Trail (Logan Pass toward Granite Park)': { lat: 48.6953, lon: -113.7181 },
    'Grinnell Glacier Trail': { lat: 48.7569, lon: -113.7281 },
    'Lake McDonald at Apgar': { lat: 48.5267, lon: -113.9875 },
    'Many Glacier Hotel lakeshore': { lat: 48.7969, lon: -113.6572 },
    'Avalanche Lake Trail': { lat: 48.6556, lon: -113.7853 },
    'Swiftcurrent Lake': { lat: 48.7967, lon: -113.6556 },
  },
};
const mg = {
  name: 'Many Glacier Hotel',
  tier: 'luxury',
  area: 'Many Glacier',
  lat: 48.7969,
  lon: -113.657,
};
const glPlan = buildItinerary(glDest, {
  nights: 4,
  budget: 4000,
  weights: { hiking: 40, sightseeing: 25, outdoors: 25, city: 10, backpacking: 0, beach: 0 },
  selectedHotel: mg,
});

const hits = aliasHits(glPlan);
assert.ok(hits.length <= 1, `Swiftcurrent / lodge lakeshore must appear once, got ${JSON.stringify(hits)}`);

for (const d of glPlan.slice(0, -1)) {
  assert.ok((d.blocks?.evening || []).length > 0, `Glacier D${d.day} evening after alias dedupe`);
}
for (const d of glPlan.slice(1, -1)) {
  const morning = JSON.stringify(d.blocks?.morning || []);
  if (/\bFull day:/i.test(morning)) continue;
  assert.ok((d.blocks?.morning || []).length > 0, `D${d.day} morning`);
  assert.ok((d.blocks?.afternoon || []).length > 0, `D${d.day} afternoon`);
}

console.log(
  'Glacier M/A/E:',
  glPlan.map((d) => ({
    day: d.day,
    title: d.title,
    m: (d.blocks?.morning || []).map((e) => e.text || e),
    a: (d.blocks?.afternoon || []).map((e) => e.text || e),
    e: (d.blocks?.evening || []).map((e) => e.text || e),
  })),
);

// Unchanged hashes vs main for Big Bend + Antigua (alias group is Glacier-only).
const bb = DESTINATIONS.find((d) => d.id === 'big-bend');
const bbPrefs = {
  nights: 4,
  budget: 2800,
  weights: { hiking: 40, sightseeing: 30, outdoors: 20, city: 10, backpacking: 0, beach: 0 },
};
assert.equal(stopsHash(buildItinerary(bb, bbPrefs)), 's444bcfe7');

const bbRoutes = buildGroundedRoutes(bb, gFeatures, 4);
const bbIdeas = buildGroundedIdeas(bb, gFeatures, bbRoutes.routes);
const chisos = {
  name: 'Chisos Mountains Lodge',
  tier: 'mid',
  area: 'Chisos Basin (in-park)',
  lat: 29.27,
  lon: -103.3,
  nightly: 220,
};
const bbDest = {
  ...bb,
  routes: bbRoutes.routes,
  itineraryIdeas: bbIdeas.itineraryIdeas,
  placePoints: {
    ...(bb.placePoints || {}),
    'Emory Peak': { lat: 29.246, lon: -103.304 },
    'Window Trail': { lat: 29.27, lon: -103.305 },
    'Sotol Vista sunset': { lat: 29.15, lon: -103.45 },
    'Chisos Basin stargazing': { lat: 29.27, lon: -103.3 },
    'Hot Springs historic area': { lat: 29.178, lon: -102.995 },
  },
};
assert.equal(stopsHash(buildItinerary(bbDest, { ...bbPrefs, selectedHotel: chisos })), 'sce12ed96');

const antigua = {
  name: 'Antigua',
  region: 'Antigua and Barbuda',
  country: 'INTL',
  kind: 'city',
  lat: 17.085,
  lon: -61.8,
  itineraryIdeas: {
    beach: ['Half Moon Bay', 'Darkwood Beach', 'Ffryes Beach'],
    sightseeing: ["Nelson's Dockyard", 'Shirley Heights Lookout'],
    outdoors: ["Devil's Bridge", 'Fig Tree Drive'],
    city: ['English Harbour'],
    hiking: ['Boggy Peak (Mt Obama)', 'Shirley Heights Lookout'],
    backpacking: [],
  },
  placePoints: {
    'Half Moon Bay': { lat: 17.05, lon: -61.68 },
    'Darkwood Beach': { lat: 17.04, lon: -61.89 },
    "Nelson's Dockyard": { lat: 17.01, lon: -61.76 },
    "Devil's Bridge": { lat: 17.1, lon: -61.68 },
    'Shirley Heights Lookout': { lat: 17.0, lon: -61.75 },
  },
  routes: [
    {
      name: 'Boggy Peak (Mt Obama)',
      activity: 'hiking',
      distanceMi: 3.2,
      elevationFt: 1200,
      difficulty: 'Moderate',
    },
  ],
};
assert.equal(
  stopsHash(
    buildItinerary(antigua, {
      nights: 5,
      budget: 8000,
      occasion: 'honeymoon',
      weights: { sightseeing: 29, hiking: 29, outdoors: 5, city: 14, backpacking: 0, beach: 24 },
      selectedHotel: {
        name: 'Galley Bay Resort & Spa',
        tier: 'luxury',
        allInclusive: true,
        area: 'Five Islands',
        lat: 17.116,
        lon: -61.89,
      },
    }),
  ),
  's3fe04eb7',
);

console.log('ok: Glacier aliases unique; Big Bend + Antigua hashes unchanged');
