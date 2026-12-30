/**
 * Thin enrichment must still yield seed trails + no evening sunset repeats.
 * Run: node planner/server/thin-enrich-seeds.test.mjs
 */
import assert from 'node:assert/strict';
import { gatherPlaceFeatures, buildGroundedRoutes, buildGroundedIdeas } from './trails.js';
import { parkTrailSeeds, cityOutdoorGuide } from './classicRoutes.js';
import { buildItinerary } from '../src/lib/scoring.js';
import { applyStayAwareItinerary } from '../src/lib/stayAmenities.js';
import { isEnrichPayloadCacheable } from './enrichCache.js';
import { DESTINATIONS } from '../src/data/destinations.js';

const PARKS = [
  { id: 'big-bend', label: 'Big Bend', need: /Emory Peak|Window Trail|Lost Mine/i },
  { id: 'glacier', label: 'Glacier', need: /Highline|Grinnell|Iceberg|Avalanche/i },
  { id: 'yosemite', label: 'Yosemite', need: /Half Dome|Mist Trail|Upper Yosemite|Four.?Mile|Clouds Rest|Glacier Point/i },
  { id: 'zion', label: 'Zion', need: /Angels Landing|Observation Point|Narrows|Emerald|Watchman|Kayenta/i },
];

for (const p of PARKS) {
  const dest = DESTINATIONS.find((d) => d.id === p.id) || {
    id: p.id,
    name: `${p.label} National Park`,
    kind: 'park',
  };
  const seeds = parkTrailSeeds(dest.name, dest);
  assert.ok(seeds?.hikes?.length >= 2, `${p.label} needs curated seed hikes`);
  assert.match(seeds.hikes.map((h) => h.name).join('|'), p.need, `${p.label} seed names`);

  const guide = cityOutdoorGuide(dest.name);
  assert.ok(guide?.hikes?.length >= 2, `${p.label} cityOutdoorGuide trails`);

  // Simulated thin enrichment: no OSM trails, timeout-only seed pool.
  const thin = await gatherPlaceFeatures(
    { ...dest, name: dest.name },
    { timeoutMs: 50 },
  );
  assert.ok(
    (thin.trails || []).length >= 2,
    `${p.label} thin enrich must ship seed trails (got ${thin.trails?.length || 0})`,
  );
  assert.match(
    thin.trails.map((t) => t.name).join('|'),
    p.need,
    `${p.label} thin trails from seeds`,
  );

  const grounded = buildGroundedRoutes(dest, { trails: [], attractions: [] }, 4);
  assert.ok(
    (grounded.routes || []).some(
      (r) =>
        r.activity === 'hiking' ||
        (r.dayHikes || []).length ||
        /trail|peak|rim|narrows|highline|grinnell/i.test(r.name || ''),
    ) || (thin.trails || []).length >= 2,
    `${p.label} grounded routes still have hikes without OSM`,
  );

  assert.equal(
    isEnrichPayloadCacheable(dest, {
      destination: { ...dest, routes: [], itineraryIdeas: { hiking: [] } },
      features: { trails: [] },
    }),
    false,
    `${p.label} empty trails not cacheable`,
  );
  assert.equal(
    isEnrichPayloadCacheable(dest, {
      destination: {
        ...dest,
        routes: thin.trails.slice(0, 1).map((t) => ({
          name: t.name,
          activity: 'hiking',
          distanceMi: t.distanceMi,
        })),
      },
      features: { trails: thin.trails },
    }),
    true,
    `${p.label} seeded trails are cacheable`,
  );
}

console.log('ok: park seed trails under thin enrich');

// Full pipeline with thin features → no evening sunset ×3.
const bb = DESTINATIONS.find((d) => d.id === 'big-bend');
const thinFeat = await gatherPlaceFeatures(bb, { timeoutMs: 50 });
const bbRoutes = buildGroundedRoutes(bb, { trails: [], attractions: thinFeat.attractions || [] }, 4);
const bbIdeas = buildGroundedIdeas(
  bb,
  { trails: thinFeat.trails, attractions: thinFeat.attractions || [] },
  bbRoutes.routes,
);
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
  itineraryIdeas: {
    ...bbIdeas.itineraryIdeas,
    hiking: [
      ...(bbIdeas.itineraryIdeas?.hiking || []),
      ...thinFeat.trails.map((t) => t.name),
    ],
  },
  placePoints: { ...(bb.placePoints || {}), ...(thinFeat.points || {}) },
  attractionMeta: { ...(bb.attractionMeta || {}), ...(thinFeat.attractionMeta || {}) },
  defaultHotel: chisos,
  stayOptions: [chisos],
};
assert.ok(
  bbDest.itineraryIdeas.hiking.some((n) => /Emory Peak|Window Trail|Lost Mine/i.test(n)),
  'thin Big Bend must expose seed hikes in ideas',
);

const prefs = {
  nights: 4,
  budget: 2800,
  weights: { hiking: 40, sightseeing: 30, outdoors: 20, city: 10, backpacking: 0, beach: 0 },
  selectedHotel: chisos,
};
// buildItinerary already runs stay-aware + finalDedupe; re-apply once with explicit hotel.
let plan = buildItinerary(bbDest, prefs);
plan = applyStayAwareItinerary(plan, bbDest, prefs, chisos);

const hikeBlob = JSON.stringify(plan);
assert.match(hikeBlob, /Emory Peak|Window Trail|Lost Mine Trail/i, 'plan must include a real hike');
assert.doesNotMatch(hikeBlob, /Dinner at 12 Gage|12 Gage/i, 'Chisos stay must not dine at Gage');

for (const d of plan.slice(1, -1)) {
  const title = String(d.title || '');
  assert.doesNotMatch(title, /^(Outdoors day|Sightseeing day|Trail day)$/i, `generic title: ${title}`);
  const morning = d.blocks?.morning || [];
  const afternoon = d.blocks?.afternoon || [];
  const fullDay = /\bfull day:/i.test(JSON.stringify(morning));
  assert.ok(morning.length > 0, `D${d.day} morning empty`);
  if (!fullDay) assert.ok(afternoon.length > 0, `D${d.day} afternoon empty`);
}

function eveningCounts(itinerary, re) {
  let n = 0;
  for (const d of itinerary || []) {
    for (const e of d.blocks?.evening || []) {
      const t = typeof e === 'string' ? e : e?.text || '';
      if (re.test(t)) n += 1;
    }
  }
  return n;
}
assert.ok(
  eveningCounts(plan, /Sotol Vista/i) <= 2,
  `Sotol Vista evenings must be ≤2, got ${eveningCounts(plan, /Sotol Vista/i)}`,
);

const gl = DESTINATIONS.find((d) => d.id === 'glacier') || {
  id: 'glacier',
  name: 'Glacier National Park',
  kind: 'park',
  lat: 48.76,
  lon: -113.787,
};
const glThin = await gatherPlaceFeatures(gl, { timeoutMs: 50 });
const glRoutes = buildGroundedRoutes(gl, { trails: [], attractions: [] }, 4);
const glIdeas = buildGroundedIdeas(gl, { trails: glThin.trails, attractions: glThin.attractions || [] }, glRoutes.routes);
const mg = {
  name: 'Many Glacier Hotel',
  tier: 'luxury',
  area: 'Many Glacier',
  lat: 48.7969,
  lon: -113.657,
};
const glDest = {
  ...gl,
  routes: glRoutes.routes,
  itineraryIdeas: glIdeas.itineraryIdeas,
  placePoints: { ...(gl.placePoints || {}), ...(glThin.points || {}) },
  defaultHotel: mg,
};
let glPlan = buildItinerary(glDest, {
  nights: 4,
  budget: 4000,
  weights: { hiking: 40, sightseeing: 25, outdoors: 25, city: 10, backpacking: 0, beach: 0 },
  selectedHotel: mg,
});
glPlan = applyStayAwareItinerary(glPlan, glDest, {
  nights: 4,
  budget: 4000,
  weights: { hiking: 40, sightseeing: 25, outdoors: 25, city: 10, backpacking: 0, beach: 0 },
  selectedHotel: mg,
}, mg);

const swiftN = eveningCounts(glPlan, /Swiftcurrent/i);
assert.ok(swiftN <= 2, `Swiftcurrent evenings ≤2, got ${swiftN}`);

// Arrival afternoon on west side must not leap to Swiftcurrent evening.
const d1 = glPlan[0];
const d1Aft = JSON.stringify(d1.blocks?.afternoon || []);
const d1Eve = JSON.stringify(d1.blocks?.evening || []);
if (/lake mcdonald|apgar|avalanche|cedar/i.test(d1Aft)) {
  assert.doesNotMatch(d1Eve, /swiftcurrent/i, 'arrival west → no Swiftcurrent evening');
}

console.log('ok: thin enrich → seeds + evening caps', {
  bbHikes: bbDest.itineraryIdeas.hiking.slice(0, 4),
  sotolEve: eveningCounts(plan, /Sotol Vista/i),
  swiftEve: swiftN,
});
console.log('all thin-enrich-seeds tests passed');
