/**
 * No generic fillers; full-day long hikes; evenings; stay distance.
 * Run: node planner/server/filler-blocks.test.mjs
 */
import assert from 'node:assert/strict';
import { buildItinerary, placesNearAnchor, FULL_DAY_HIKE_MI } from '../src/lib/scoring.js';
import { isPlaceholderItem, explorePoolNames, SAME_AREA_MAX_MI } from '../src/lib/stopKinds.js';
import {
  scrubItineraryPlaceholders,
  resolveStayAmenities,
  applyStayAwareItinerary,
} from '../src/lib/stayAmenities.js';
import {
  parkStayProximityScore,
  stayDriveWarning,
  pickBudgetTargetStay,
  rankStaysForBudget,
} from '../src/lib/lodging.js';
import { buildGroundedRoutes, buildGroundedIdeas } from './trails.js';
import { DESTINATIONS } from '../src/data/destinations.js';
import { flattenBlocksToItems } from '../src/lib/itineraryRefine.js';

function allBlockTexts(itinerary) {
  const out = [];
  for (const d of itinerary || []) {
    for (const slot of ['morning', 'afternoon', 'evening']) {
      for (const e of d.blocks?.[slot] || []) {
        out.push({ day: d.day, slot, text: typeof e === 'string' ? e : e?.text || '' });
      }
    }
    for (const it of d.items || []) out.push({ day: d.day, slot: 'items', text: String(it) });
  }
  return out;
}

function assertNoFillers(itinerary, destName) {
  for (const { day, slot, text } of allBlockTexts(itinerary)) {
    const departure = day === itinerary.length;
    assert.equal(
      isPlaceholderItem(text, { destName, allowDepartPackUp: departure && slot !== 'evening' }),
      false,
      `filler on D${day} ${slot}: ${text}`,
    );
    assert.doesNotMatch(text, /Museum or landmark visit in/i);
    assert.doesNotMatch(text, /Cool-down swim or viewpoint near/i);
    assert.doesNotMatch(text, /Continue exploring around/i);
    if (!(departure && /pack up and depart/i.test(text))) {
      assert.doesNotMatch(text, /\bnear\s+[A-Z][A-Za-z].*National Park/i);
    }
  }
}

// --- placeholder detector ---
assert.equal(isPlaceholderItem('Museum or landmark visit in Big Bend National Park.'), true);
assert.equal(isPlaceholderItem('Window Trail near Big Bend National Park.'), true);
assert.equal(isPlaceholderItem('Grinnell Glacier Trail near Glacier National Park (U.S.).'), true);
assert.equal(isPlaceholderItem('Pack up and depart from Big Bend'), true);
assert.equal(isPlaceholderItem('Pack up and depart from Big Bend', { allowDepartPackUp: true }), false);
assert.equal(isPlaceholderItem('Lost Mine Trail — 4.8 mi'), false);
assert.equal(isPlaceholderItem('Full day: Emory Peak (10.5 mi, about 6-7 h)'), false);

console.log('ok: placeholder detector');

const bb = DESTINATIONS.find((d) => d.id === 'big-bend');
const gFeatures = { trails: [], scenicDrives: [], trailheads: [], camps: [], attractions: [], attractionMeta: {} };
const bbRoutes = buildGroundedRoutes(bb, gFeatures, 4);
const bbIdeas = buildGroundedIdeas(bb, gFeatures, bbRoutes.routes);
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

const chisos = {
  name: 'Chisos Mountains Lodge',
  tier: 'mid',
  area: 'Chisos Basin (in-park)',
  lat: 29.27,
  lon: -103.3,
  nightly: 220,
};
const gage = {
  name: 'Gage Hotel',
  tier: 'luxury',
  area: 'Marathon',
  lat: 30.207,
  lon: -103.245,
  nightly: 350,
  description: 'Historic West Texas hotel ~90 minutes from the park entrance.',
};

assert.ok(parkStayProximityScore(chisos, bb) > parkStayProximityScore(gage, bb));
assert.match(stayDriveWarning(gage, bb) || '', /from the park each way/i);
assert.equal(stayDriveWarning(chisos, bb), null);

const bbPlan = buildItinerary(bbDest, {
  nights: 4,
  budget: 2800,
  weights: { hiking: 40, sightseeing: 30, outdoors: 20, city: 10, backpacking: 0, beach: 0 },
  selectedHotel: chisos,
});

console.log(
  'Big Bend M/A/E:',
  bbPlan.map((d) => ({
    focus: d.focus,
    title: d.title,
    m: (d.blocks?.morning || []).map((e) => e.text || e),
    a: (d.blocks?.afternoon || []).map((e) => e.text || e),
    e: (d.blocks?.evening || []).map((e) => e.text || e),
  })),
);

assertNoFillers(bbPlan, bb.name);
assert.equal(bbPlan[0].focus, 'travel');
assert.equal(bbPlan.at(-1).focus, 'travel');

// Long hike → Full day once in morning; afternoon stays empty (not duplicated).
const longDay = bbPlan.find((d) =>
  /Full day:\s*(Emory Peak|South Rim)/i.test(
    JSON.stringify(d.blocks || d.items),
  ),
);
assert.ok(longDay, 'need a Full day long-hike block');
assert.match(JSON.stringify(longDay.blocks?.morning), /Full day:/i);
assert.equal(
  (longDay.blocks?.afternoon || []).length,
  0,
  'Full day must not duplicate into afternoon',
);
assert.doesNotMatch(JSON.stringify(longDay.blocks?.afternoon || []), /Full day:/i);

// Short hike days still need a real afternoon companion
const shortHike = bbPlan.find((d) => /Window Trail/i.test(JSON.stringify(d.blocks?.morning || [])));
if (shortHike) {
  assert.ok((shortHike.blocks?.afternoon || []).length > 0, 'short hike needs afternoon POI');
  assert.doesNotMatch(
    JSON.stringify(shortHike.blocks?.afternoon),
    /Window Trail near/i,
  );
}

// Non-departure evenings filled
for (const d of bbPlan.slice(0, -1)) {
  assert.ok((d.blocks?.evening || []).length > 0, `D${d.day} needs evening`);
}

// Gage dinner should not appear when staying at Chisos
assert.ok(!JSON.stringify(bbPlan).includes('12 Gage'));

console.log('ok: Big Bend fillers / full-day / evenings');

// Glacier
const gl = {
  id: 'glacier',
  name: 'Glacier National Park',
  lat: 48.76,
  lon: -113.787,
  kind: 'park',
};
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

console.log(
  'Glacier M/A/E:',
  glPlan.map((d) => ({
    focus: d.focus,
    title: d.title,
    m: (d.blocks?.morning || []).map((e) => e.text || e),
    a: (d.blocks?.afternoon || []).map((e) => e.text || e),
    e: (d.blocks?.evening || []).map((e) => e.text || e),
  })),
);

assertNoFillers(glPlan, gl.name);
assert.ok(!/water sports/i.test(JSON.stringify(glPlan)));
// Arrival west (Lake McDonald) must not leap to Swiftcurrent / Many Glacier evening.
const glD1Aft = JSON.stringify(glPlan[0].blocks?.afternoon || []);
const glD1Eve = JSON.stringify(glPlan[0].blocks?.evening || []);
if (/lake mcdonald|apgar/i.test(glD1Aft)) {
  assert.doesNotMatch(glD1Eve, /swiftcurrent|many glacier hotel dining|historic lobby/i);
  assert.match(glD1Eve, /lake mcdonald|apgar/i);
}
const swiftMentions = glPlan.flatMap((d) =>
  ['morning', 'afternoon', 'evening'].flatMap((slot) =>
    (d.blocks?.[slot] || []).filter((e) =>
      /swiftcurrent|many glacier hotel lakeshore/i.test(typeof e === 'string' ? e : e?.text || ''),
    ),
  ),
).length;
assert.ok(swiftMentions <= 1, `Swiftcurrent / lodge lakeshore ≤1, got ${swiftMentions}`);
for (const d of glPlan.slice(0, -1)) {
  assert.ok((d.blocks?.evening || []).length > 0, `Glacier D${d.day} evening`);
}
for (const d of glPlan.slice(1, -1)) {
  const morningText = JSON.stringify(d.blocks?.morning || []);
  if (/\bFull day:/i.test(morningText)) {
    assert.equal((d.blocks?.afternoon || []).length, 0, `Full day D${d.day} afternoon empty`);
    continue;
  }
  assert.ok((d.blocks?.afternoon || []).length > 0, `Glacier D${d.day} afternoon`);
}
// Afternoon refill must not re-use a Full day trail from another day
assert.doesNotMatch(
  JSON.stringify(glPlan[2].blocks?.afternoon),
  /Highline Trail|Grinnell Glacier Trail/i,
);

// Mid days must not mix Lake McDonald (west) with Many Glacier (east)
for (const d of glPlan.slice(1, -1)) {
  const blob = JSON.stringify(d.blocks);
  if (/Lake McDonald|Apgar/i.test(blob)) {
    assert.ok(
      !/Many Glacier|Swiftcurrent|Grinnell/i.test(blob),
      `D${d.day} mixes west + east Glacier valleys`,
    );
  }
}
// Arrival may start west / central and end at the stay
assert.ok((glPlan[0].blocks?.evening || []).length > 0, 'arrival evening at stay');

const highline = glPlan.find((d) => /highline|grinnell/i.test(JSON.stringify(d)));
assert.ok(highline, 'need marquee hike day');
assert.match(JSON.stringify(highline.blocks), /Full day:/i);

console.log('ok: Glacier fillers / full-day / area');

// Antigua still scrub-clean (dynamic dest — not in DESTINATIONS catalog)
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
const agPlan = buildItinerary(antigua, {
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
});
assertNoFillers(agPlan, antigua.name);
assert.doesNotMatch(
  JSON.stringify(agPlan),
  /market stroll or a named restaurant/i,
  'St. John’s evenings must name a real venue, not market-stroll filler',
);
assert.ok(
  /Dinner at /i.test(JSON.stringify(agPlan)),
  'Antigua should name dinner venues',
);
console.log(
  'Antigua M/A/E:',
  agPlan.map((d) => ({
    focus: d.focus,
    title: d.title,
    m: (d.blocks?.morning || []).map((e) => e.text || e),
    a: (d.blocks?.afternoon || []).map((e) => e.text || e),
    e: (d.blocks?.evening || []).map((e) => e.text || e),
  })),
);

// Scan several destinations for fillers
for (const dest of [bbDest, glDest, antigua]) {
  const plan = buildItinerary(dest, {
    nights: 4,
    budget: 3500,
    weights: { hiking: 35, sightseeing: 25, outdoors: 20, city: 10, backpacking: 0, beach: 10 },
  });
  assertNoFillers(plan, dest.name);
}
console.log('ok: multi-destination filler scan');

console.log('all filler-blocks tests passed');
