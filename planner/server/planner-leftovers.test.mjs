/**
 * Regression: Big Bend trail share, travel focus, lodge amenities, Glacier marquees.
 * Run: node planner/server/planner-leftovers.test.mjs
 */
import assert from 'node:assert/strict';
import { buildItinerary } from '../src/lib/scoring.js';
import {
  isHeadlineScenicDrive,
  isScenicDriveName,
  isTrailStopName,
  isPlaceholderItem,
} from '../src/lib/stopKinds.js';
import {
  resolveStayAmenities,
  isResortStay,
  applyStayAwareItinerary,
  genericStayAmenities,
} from '../src/lib/stayAmenities.js';
import { buildGroundedRoutes, buildGroundedIdeas } from './trails.js';
import { DESTINATIONS } from '../src/data/destinations.js';
import { findClassicCorridor } from './classicRoutes.js';

const BB_WEIGHTS = { hiking: 40, sightseeing: 30, outdoors: 20, city: 10, backpacking: 0, beach: 0 };
const GL_WEIGHTS = { hiking: 40, sightseeing: 25, outdoors: 25, city: 10, backpacking: 0, beach: 0 };

// --- stopKinds helpers ---
assert.equal(isHeadlineScenicDrive('Ross Maxwell Scenic Drive'), true);
assert.equal(isHeadlineScenicDrive('Chisos Basin Road'), true);
assert.equal(isHeadlineScenicDrive('Going-to-the-Sun Road'), true);
assert.equal(isScenicDriveName('Croton Spring Road'), true);
assert.equal(isHeadlineScenicDrive('Croton Spring Road'), false, 'minor spur is not a headline');
assert.equal(isTrailStopName('Emory Peak'), true);
assert.equal(isPlaceholderItem('Scenic drive near Big Bend National Park.'), true);
assert.equal(isPlaceholderItem('Ross Maxwell Scenic Drive'), false);

console.log('ok: headline / placeholder / Emory Peak');

// --- Big Bend classic corridor ---
const bbDest = DESTINATIONS.find((d) => d.id === 'big-bend');
assert.ok(bbDest);
const corridor = findClassicCorridor(bbDest.name, bbDest);
assert.ok(corridor, 'Big Bend needs a classic corridor');
assert.ok(corridor.dayHikes.some((h) => /lost mine/i.test(h.name)));
assert.ok(corridor.dayHikes.some((h) => /window/i.test(h.name)));
assert.ok(corridor.dayHikes.some((h) => /emory/i.test(h.name)));

const features = {
  trails: [
    { name: 'Croton Spring Road', source: 'osm', kind: 'trail' },
    { name: 'Juniper Canyon Trail', source: 'osm', distanceMi: 6, lat: 29.25, lon: -103.2 },
  ],
  scenicDrives: [{ name: 'Croton Spring Road', source: 'osm' }],
  trailheads: [],
  camps: [],
  attractions: ['Croton Spring Road', 'Hot Springs'],
  attractionMeta: {},
};
const grounded = buildGroundedRoutes(bbDest, features, 4);
assert.ok(
  !grounded.routes.some((r) => /croton spring/i.test(r.name)),
  'Croton Spring Road must not be a scenic_drive route',
);
assert.ok(
  grounded.routes.some((r) => /ross maxwell/i.test(r.name) && r.activity === 'scenic_drive'),
  'Ross Maxwell should be preferred scenic drive',
);
assert.ok(grounded.routes.filter((r) => r.activity === 'hiking').length >= 4, 'need marquee Big Bend hikes');
assert.ok(grounded.routes.some((r) => /lost mine/i.test(r.name)));
assert.ok(grounded.routes.some((r) => /window/i.test(r.name)));
assert.ok(grounded.routes.some((r) => /emory/i.test(r.name)));
assert.ok(
  !grounded.routes.some((r) => /Scenic drive near/i.test(r.summary || '')),
  'no placeholder scenic-drive summary',
);

const ideas = buildGroundedIdeas(bbDest, features, grounded.routes);
assert.ok(!(ideas.itineraryIdeas.hiking || []).some((n) => isScenicDriveName(n)));
assert.ok(!(ideas.itineraryIdeas.sightseeing || []).some((n) => /croton spring/i.test(n)));

const bbPlan = buildItinerary(
  { ...bbDest, routes: grounded.routes, itineraryIdeas: ideas.itineraryIdeas },
  { nights: 4, budget: 2800, weights: BB_WEIGHTS },
);

console.log(
  'Big Bend plan:',
  bbPlan.map((d) => `${d.focus}|${d.title}`),
);

assert.equal(bbPlan[0].focus, 'travel', 'arrival focus travel');
assert.equal(bbPlan[bbPlan.length - 1].focus, 'travel', 'departure focus travel');
assert.match(bbPlan[0].title, /Arrive/i);
assert.match(bbPlan[bbPlan.length - 1].title, /Departure/i);

const mid = bbPlan.slice(1, -1);
const hikeDays = mid.filter((d) => d.focus === 'hiking' || /Trail day|Lost Mine|Window|South Rim|Emory|Juniper|Pine Canyon|Mule Ears|Santa Elena Canyon Trail/i.test(d.title));
const driveDays = mid.filter(
  (d) => /Scenic drive/i.test(d.title) || (d.routeMeta?.kind === 'scenic-drive'),
);
assert.ok(
  hikeDays.length >= 2,
  `hiking 40% should yield ~2 trail days, got ${hikeDays.length}: ${hikeDays.map((d) => d.title)}`,
);
assert.ok(driveDays.length <= 1, `at most one scenic-drive day, got ${driveDays.length}`);
assert.ok(
  !bbPlan.some((d) => /croton spring/i.test(d.title) || (d.items || []).some((it) => /croton spring/i.test(it))),
  'Croton Spring must not headline',
);
assert.ok(
  !bbPlan.some((d) => (d.items || []).some((it) => /Scenic drive near/i.test(it))),
  'placeholder filler banned',
);
assert.ok(
  !bbPlan.some(
    (d) =>
      /Scenic drive/i.test(d.title) &&
      (d.items || []).some((it) => /emory peak/i.test(it)),
  ),
  'Emory Peak must not sit on a drive day',
);
for (const d of bbPlan) {
  if (d.focus === 'hiking') {
    assert.ok(
      (d.items || []).some((it) => isTrailStopName(String(it).split('—')[0].trim())) ||
        (d.route && !isScenicDriveName(d.route.name)),
      `hiking day needs a trail: ${d.title}`,
    );
  }
}

console.log('ok: Big Bend allocation + travel focus');

// --- Lodge amenities: Many Glacier must not get resort watersports ---
const mg = { name: 'Many Glacier Hotel', tier: 'luxury', area: 'Many Glacier' };
const pack = resolveStayAmenities(mg);
assert.equal(pack.kind, 'lodge');
assert.equal(isResortStay(mg, pack), false);
assert.ok(!(pack.amenities || []).some((a) => /water sports/i.test(a.label)));
assert.ok((pack.amenities || []).some((a) => /lakeshore|dining room|lobby/i.test(a.label)));

const luxuryFallback = genericStayAmenities({ name: 'Many Glacier Hotel', tier: 'luxury' });
assert.equal(luxuryFallback.kind, 'lodge');
assert.ok(!(luxuryFallback.amenities || []).some((a) => /water sports/i.test(a.label)));

const glacierDest = {
  id: 'glacier',
  name: 'Glacier National Park',
  lat: 48.76,
  lon: -113.787,
  routes: grounded.routes, // placeholder; rebuild below
  itineraryIdeas: { hiking: [], outdoors: [], sightseeing: [], city: [], backpacking: [], beach: [] },
};

const gFeatures = {
  trails: [
    { name: 'Trail of the Cedars', source: 'guide', distanceMi: 1, lat: 48.68, lon: -113.82 },
  ],
  scenicDrives: [],
  trailheads: [],
  camps: [],
  attractions: [],
  attractionMeta: {},
};
const gGrounded = buildGroundedRoutes(
  { id: 'glacier', name: 'Glacier National Park', lat: 48.76, lon: -113.787 },
  gFeatures,
  4,
);
assert.ok(gGrounded.routes.some((r) => /highline/i.test(r.name) && r.activity === 'hiking'));
assert.ok(gGrounded.routes.some((r) => /grinnell/i.test(r.name)));
assert.ok(gGrounded.routes.some((r) => /avalanche/i.test(r.name)));
assert.ok(gGrounded.routes.some((r) => /hidden lake/i.test(r.name)));
assert.ok(gGrounded.routes.some((r) => /iceberg/i.test(r.name)));

const gIdeas = buildGroundedIdeas(
  { id: 'glacier', name: 'Glacier National Park', lat: 48.76, lon: -113.787 },
  gFeatures,
  gGrounded.routes,
);

const gPlanBase = buildItinerary(
  {
    id: 'glacier',
    name: 'Glacier National Park',
    lat: 48.76,
    lon: -113.787,
    routes: gGrounded.routes,
    itineraryIdeas: gIdeas.itineraryIdeas,
  },
  {
    nights: 4,
    budget: 4000,
    weights: GL_WEIGHTS,
    selectedHotel: mg,
  },
);

console.log(
  'Glacier plan:',
  gPlanBase.map((d) => `${d.focus}|${d.title}`),
);

assert.equal(gPlanBase[0].focus, 'travel');
assert.equal(gPlanBase[gPlanBase.length - 1].focus, 'travel');
assert.notEqual(gPlanBase[0].focus, 'beach');
assert.notEqual(gPlanBase[0].focus, 'hiking');

const allText = gPlanBase
  .flatMap((d) => [...(d.items || []), ...Object.values(d.blocks || {}).flat().map((b) => b?.text || b)])
  .join(' | ');
assert.ok(!/water sports/i.test(allText), `lodge must not leak watersports: ${allText}`);

const gMid = gPlanBase.slice(1, -1);
const gHikeDays = gMid.filter(
  (d) =>
    d.focus === 'hiking' ||
    /highline|grinnell|iceberg|avalanche|hidden lake|trail day/i.test(`${d.title} ${(d.items || []).join(' ')}`),
);
assert.ok(gHikeDays.length >= 2, `Glacier hiking 40% needs ~2 trail days, got ${gHikeDays.length}`);
assert.ok(
  /highline|grinnell|avalanche|hidden lake|iceberg/i.test(
    gMid.map((d) => `${d.title} ${(d.items || []).join(' ')}`).join(' '),
  ),
  'should schedule marquee Glacier hikes',
);

// Stay-aware departure for lodge
const touched = applyStayAwareItinerary(gPlanBase, glacierDest, { nights: 4, weights: GL_WEIGHTS }, mg);
const dep = touched[touched.length - 1];
const depText = JSON.stringify(dep);
assert.ok(!/water sports/i.test(depText), 'departure must not offer watersports at Many Glacier');
assert.equal(dep.focus, 'travel');

console.log('ok: Glacier marquees + lodge amenities');

// --- Gray Antigua travel focus when no hotel still travel ends ---
const antigua = DESTINATIONS.find((d) => /antigua/i.test(d.name) && !/guatemala/i.test(d.name));
if (antigua) {
  const aPlan = buildItinerary(antigua, {
    nights: 5,
    budget: 8000,
    occasion: 'honeymoon',
    weights: { sightseeing: 29, hiking: 29, outdoors: 5, city: 14, backpacking: 0, beach: 24 },
  });
  assert.equal(aPlan[0].focus, 'travel');
  assert.equal(aPlan[aPlan.length - 1].focus, 'travel');
  console.log(
    'Antigua plan:',
    aPlan.map((d) => `${d.focus}|${d.title}`),
  );
}

console.log('all planner-leftovers tests passed');
