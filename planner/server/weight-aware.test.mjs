/**
 * Weights must change stay-shaped itineraries (not a fixed Dockyard template).
 * Also asserts AI prompt compaction for Netlify timeouts.
 * Run: node planner/server/weight-aware.test.mjs
 */
import assert from 'node:assert/strict';
import { buildItinerary, applyBudgetTargetStays } from '../src/lib/scoring.js';
import { countResortDays, ANTIGUA_HIKE_CATALOG } from '../src/lib/stayAmenities.js';
import { buildAiFacts, slimFactsPayload, factsPayloadChars } from './discover.js';

const antigua = {
  name: 'Antigua',
  region: 'Antigua and Barbuda',
  country: 'INTL',
  kind: 'city',
  lat: 17.085,
  lon: -61.8,
  dailyActivities: 40,
  transportIn: 80,
  itineraryIdeas: {
    beach: ['Half Moon Bay', 'Darkwood Beach', 'Hawksbill Bay', 'Deep Bay'],
    sightseeing: ["Nelson's Dockyard", 'Shirley Heights Lookout', "Betty's Hope"],
    outdoors: ["Devil's Bridge", 'Fig Tree Drive'],
    city: ["St. John's", 'Fort James', 'Jolly Harbour'],
    hiking: ANTIGUA_HIKE_CATALOG.map((h) => h.name),
  },
  routes: ANTIGUA_HIKE_CATALOG.map((h) => ({
    name: h.name,
    activity: 'hiking',
    distanceMi: h.distanceMi,
    elevationFt: 400,
    difficulty: h.difficulty,
    lat: 17.05,
    lon: -61.8,
  })),
  placePoints: {
    'Half Moon Bay': { lat: 17.05, lon: -61.68 },
    "Nelson's Dockyard": { lat: 17.01, lon: -61.76 },
    'Shirley Heights Lookout': { lat: 17.0, lon: -61.75 },
    "Devil's Bridge": { lat: 17.1, lon: -61.68 },
    'Signal Hill / Mt Obama': { lat: 17.04, lon: -61.86 },
    'Middle Ground Trail': { lat: 17.02, lon: -61.78 },
    "St. John's": { lat: 17.12, lon: -61.85 },
    'Fort James': { lat: 17.13, lon: -61.87 },
  },
  attractionMeta: {
    'Half Moon Bay': { lat: 17.05, lon: -61.68, kind: 'beach' },
    "Nelson's Dockyard": { lat: 17.01, lon: -61.76, kind: 'sight' },
    'Signal Hill / Mt Obama': { lat: 17.04, lon: -61.86, kind: 'trail' },
    'Middle Ground Trail': { lat: 17.02, lon: -61.78, kind: 'trail' },
  },
};

function planTitles(itinerary) {
  return itinerary.map((d) => d.title);
}

function hikeCount(itinerary) {
  return itinerary.filter((d) => {
    if (d.resortDay) return false;
    // Ignore pure departure fillers with no named trail
    const text = (d.items || []).join(' ');
    if (/check out|depart for home/i.test(text) && !/\d+(\.\d+)?\s*mi/i.test(text)) return false;
    if (d.route?.name) return true;
    return (d.items || []).some((i) =>
      /\b(trail|hike|signal hill|mt obama|pillars of hercules|rendezvous bay hike|lost mine|window trail|south rim|\d+(\.\d+)?\s*mi)\b/i.test(
        i,
      ) && !/ask the visitor center|guided or self-paced day hike near/i.test(i),
    );
  }).length;
}

function beachishCount(itinerary) {
  return itinerary.filter(
    (d) =>
      d.resortDay ||
      d.focus === 'beach' ||
      (d.items || []).some((i) => /\bbeach|snorkel|cabana|resort\b/i.test(i)),
  ).length;
}

{
  const hikingN = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: { hiking: 55, outdoors: 25, beach: 5, sightseeing: 10, city: 5, backpacking: 0 },
    resortBalance: 'balanced',
    isResort: true,
  });
  const beachN = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 55, hiking: 0, outdoors: 10, sightseeing: 15, city: 10, backpacking: 0 },
    resortBalance: 'balanced',
    isResort: true,
  });
  assert.ok(hikingN < beachN || hikingN === 0, `hiking-heavy resort days (${hikingN}) should be < beach-heavy (${beachN})`);
  console.log('ok: resort day count responds to weights', { hikingN, beachN });
}

{
  const dest = applyBudgetTargetStays(
    {
      ...antigua,
      stayOptions: [
        {
          name: 'Hammock Cove',
          area: 'east',
          nightly: 900,
          lat: 17.1,
          lon: -61.7,
          allInclusive: true,
          tier: 'luxury',
          bestFit: true,
        },
      ],
      defaultHotel: {
        name: 'Hammock Cove',
        area: 'east',
        nightly: 900,
        lat: 17.1,
        lon: -61.7,
        allInclusive: true,
        tier: 'luxury',
        bestFit: true,
      },
    },
    { budget: 8000, nights: 5, travelMode: 'fly', homeAirport: 'IAH' },
  );
  const hotel = dest.defaultHotel;

  const hikingPlan = buildItinerary(dest, {
    nights: 5,
    occasion: 'honeymoon',
    weights: { hiking: 55, outdoors: 25, beach: 5, sightseeing: 10, city: 5, backpacking: 0 },
    selectedHotel: hotel,
    resortBalance: 'balanced',
  });
  const beachPlan = buildItinerary(dest, {
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 55, hiking: 0, outdoors: 15, sightseeing: 15, city: 5, backpacking: 0 },
    selectedHotel: hotel,
    resortBalance: 'balanced',
  });
  const cityPlan = buildItinerary(dest, {
    nights: 5,
    occasion: 'honeymoon',
    weights: { city: 40, sightseeing: 35, beach: 10, outdoors: 10, hiking: 5, backpacking: 0 },
    selectedHotel: hotel,
    resortBalance: 'balanced',
  });

  const hikeN = hikeCount(hikingPlan);
  const beachHikes = hikeCount(beachPlan);
  assert.ok(hikeN >= 2, `hiking-heavy Antigua should have >=2 hike days, got ${hikeN}: ${planTitles(hikingPlan).join(' | ')}`);
  assert.ok(beachHikes === 0 || beachHikes < hikeN, `beach-heavy should have fewer hikes (${beachHikes}) than hiking-heavy (${hikeN})`);
  assert.ok(
    beachPlan.some((d) => d.resortDay) || beachishCount(beachPlan) >= 3,
    'beach-heavy should keep resort/beach days',
  );
  assert.ok(
    !hikingPlan.some((d) => d.resortDay) || hikeN >= 3,
    'hiking-heavy should prefer trails over resort templates',
  );

  const hikeText = hikingPlan.map((d) => d.items.join(' ')).join(' ');
  assert.match(hikeText, /signal hill|mt obama|middle ground|pillars|rendezvous|fig tree|trail|hike/i);

  const cityText = cityPlan.map((d) => `${d.title} ${d.items.join(' ')}`).join(' ');
  assert.match(cityText, /st\.?\s*john|fort james|betty|dockyard|shirley/i);

  // Plans must not be identical templates
  assert.notDeepEqual(planTitles(hikingPlan), planTitles(beachPlan));
  assert.notDeepEqual(planTitles(beachPlan), planTitles(cityPlan));

  console.log('ok: Antigua weight variants differ', {
    hiking: planTitles(hikingPlan),
    beach: planTitles(beachPlan),
    city: planTitles(cityPlan),
    hikeDays: hikeN,
    beachHikeDays: beachHikes,
  });
}

{
  const bigBend = {
    name: 'Big Bend National Park',
    region: 'Texas',
    country: 'US',
    kind: 'park',
    lat: 29.25,
    lon: -103.25,
    dailyActivities: 40,
    transportIn: 120,
    itineraryIdeas: {
      hiking: ['Lost Mine Trail', 'Window Trail', 'South Rim Trail'],
      outdoors: ['Ross Maxwell Scenic Drive', 'Hot Springs'],
      sightseeing: ['Santa Elena Canyon', 'Fossil Discovery Exhibit'],
    },
    routes: [
      { name: 'Lost Mine Trail', activity: 'hiking', distanceMi: 4.8, elevationFt: 1100, difficulty: 'Moderate', lat: 29.27, lon: -103.2 },
      { name: 'Window Trail', activity: 'hiking', distanceMi: 5.2, elevationFt: 900, difficulty: 'Moderate', lat: 29.27, lon: -103.3 },
      { name: 'South Rim Trail', activity: 'hiking', distanceMi: 12, elevationFt: 2000, difficulty: 'Hard', lat: 29.26, lon: -103.28 },
    ],
    placePoints: {
      'Lost Mine Trail': { lat: 29.27, lon: -103.2 },
      'Window Trail': { lat: 29.27, lon: -103.3 },
      'Santa Elena Canyon': { lat: 29.16, lon: -103.61 },
    },
  };
  const dest = applyBudgetTargetStays(bigBend, {
    budget: 2800,
    nights: 4,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  const hotel = dest.stayOptions?.find((h) => /gage/i.test(h.name)) || dest.defaultHotel;

  const hikingPlan = buildItinerary(dest, {
    nights: 4,
    weights: { hiking: 60, outdoors: 25, sightseeing: 15, beach: 0, city: 0, backpacking: 0 },
    selectedHotel: hotel,
  });
  const sightPlan = buildItinerary(dest, {
    nights: 4,
    weights: { sightseeing: 55, outdoors: 25, hiking: 10, beach: 0, city: 10, backpacking: 0 },
    selectedHotel: hotel,
  });

  assert.ok(hikeCount(hikingPlan) >= 2, `Big Bend hiking-heavy needs >=2 hikes, got ${hikeCount(hikingPlan)}`);
  assert.ok(
    hikeCount(hikingPlan) > hikeCount(sightPlan),
    `hiking-heavy (${hikeCount(hikingPlan)}) should beat sightseeing-heavy (${hikeCount(sightPlan)})`,
  );
  assert.notDeepEqual(planTitles(hikingPlan), planTitles(sightPlan));
  console.log('ok: Big Bend weight variants', {
    hiking: planTitles(hikingPlan),
    sightseeing: planTitles(sightPlan),
  });
}

{
  // Prompt compaction vs the pre-fix fat catalog shape (40 places + 24 attractions + themes + blocks)
  const dest = { ...antigua, defaultHotel: { name: 'Hammock Cove', allInclusive: true } };
  const draft = buildItinerary(dest, {
    nights: 5,
    weights: { beach: 40, sightseeing: 30, outdoors: 20, hiking: 10, city: 0, backpacking: 0 },
    selectedHotel: dest.defaultHotel,
  });
  const fatFeatures = {
    attractions: Array.from({ length: 80 }, (_, i) => `Attraction Place Number ${i} With A Long Title`),
    themes: [{ title: 'Theme', items: ['a', 'b', 'c', 'd'] }],
  };
  const facts = buildAiFacts(dest, { nights: 5, weights: { beach: 40 }, occasion: 'honeymoon' }, draft, fatFeatures);
  const compact = slimFactsPayload(facts);
  const legacyFat = {
    ...facts,
    allowedPlaces: Array.from({ length: 40 }, (_, i) => `Legacy Allowed Place ${i} Somewhere In Antigua`),
    attractions: fatFeatures.attractions,
    ideasByFocus: {
      beach: Array.from({ length: 12 }, (_, i) => `Beach Idea ${i}`),
      sightseeing: Array.from({ length: 12 }, (_, i) => `Sight Idea ${i}`),
      outdoors: Array.from({ length: 12 }, (_, i) => `Outdoors Idea ${i}`),
      hiking: Array.from({ length: 12 }, (_, i) => `Hike Idea ${i}`),
    },
    dayThemes: fatFeatures.themes,
    ferryTips: ['tip1', 'tip2'],
    draft: draft.map((d) => ({
      ...d,
      items: (d.items || []).concat(['extra1', 'extra2', 'extra3']),
      blocks: {
        morning: [{ text: 'm1' }, { text: 'm2' }],
        afternoon: [{ text: 'a1' }, { text: 'a2' }],
        evening: [{ text: 'e1' }, { text: 'e2' }],
      },
    })),
  };
  const legacyChars = factsPayloadChars(legacyFat);
  const compactChars = factsPayloadChars(compact);
  assert.ok(
    (compact.allowedPlaces || []).length <= 14,
    `allowedPlaces capped, got ${(compact.allowedPlaces || []).length}`,
  );
  assert.ok(!(compact.attractions), 'compact payload drops duplicate attractions list');
  assert.ok(compact.userWeights, 'weights must stay in compact payload');
  assert.ok(
    compactChars < legacyChars * 0.55,
    `compact (${compactChars}) should be <55% of legacy fat (${legacyChars})`,
  );
  console.log('ok: AI prompt compaction', {
    legacyChars,
    compactChars,
    reductionPct: Math.round((1 - compactChars / legacyChars) * 100),
  });
}

console.log('all weight-aware tests passed');
