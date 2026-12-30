/**
 * Mixed-weight trips must keep proportional day/block shares (Gray's Antigua bug).
 * Run: node planner/server/proportional-weights.test.mjs
 */
import assert from 'node:assert/strict';
import { buildItinerary, applyBudgetTargetStays, normalizeWeights } from '../src/lib/scoring.js';
import {
  allocateInterestSlots,
  countResortDays,
  ANTIGUA_HIKE_CATALOG,
} from '../src/lib/stayAmenities.js';
import { placesAreSame, placeCanonicalKey } from '../src/lib/placeNames.js';

/** Gray's production slider set (Antigua honeymoon 5n $8k). */
const GRAY_WEIGHTS = {
  sightseeing: 29,
  hiking: 29,
  outdoors: 5,
  city: 14,
  backpacking: 0,
  beach: 24,
};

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
    beach: ['Half Moon Bay', 'Darkwood Beach', 'Hawksbill Bay', 'Deep Bay', 'Yepton Beach'],
    sightseeing: ["Nelson's Dockyard", 'Shirley Heights Lookout', "Betty's Hope"],
    outdoors: ["Devil's Bridge", 'Fig Tree Drive'],
    city: ["St. John's", 'Fort James', 'Jolly Harbour'],
    hiking: ANTIGUA_HIKE_CATALOG.map((h) => h.name),
  },
  routes: [
    ...ANTIGUA_HIKE_CATALOG.map((h) => ({
      name: h.name,
      activity: 'hiking',
      distanceMi: h.distanceMi,
      elevationFt: 400,
      difficulty: h.difficulty,
      lat: 17.05,
      lon: -61.8,
    })),
    // Duplicate OSM name for the same summit — must collapse via aliases
    {
      name: 'Mount Obama Trail',
      activity: 'hiking',
      distanceMi: 3.2,
      elevationFt: 1319,
      difficulty: 'Moderate',
      lat: 17.04,
      lon: -61.86,
    },
  ],
  placePoints: {
    'Half Moon Bay': { lat: 17.05, lon: -61.68 },
    "Nelson's Dockyard": { lat: 17.01, lon: -61.76 },
    'Shirley Heights Lookout': { lat: 17.0, lon: -61.75 },
    "Devil's Bridge": { lat: 17.1, lon: -61.68 },
    'Signal Hill / Mt Obama': { lat: 17.04, lon: -61.86 },
    'Mount Obama Trail': { lat: 17.04, lon: -61.86 },
    'Boggy Peak': { lat: 17.04, lon: -61.86 },
    'Middle Ground Trail': { lat: 17.02, lon: -61.78 },
    "St. John's": { lat: 17.12, lon: -61.85 },
    'Fort James': { lat: 17.13, lon: -61.87 },
  },
  attractionMeta: {
    'Half Moon Bay': { lat: 17.05, lon: -61.68, kind: 'beach' },
    "Nelson's Dockyard": { lat: 17.01, lon: -61.76, kind: 'sight' },
    'Signal Hill / Mt Obama': { lat: 17.04, lon: -61.86, kind: 'trail' },
    'Mount Obama Trail': { lat: 17.04, lon: -61.86, kind: 'trail' },
    'Middle Ground Trail': { lat: 17.02, lon: -61.78, kind: 'trail' },
  },
};

function planTitles(itinerary) {
  return itinerary.map((d) => d.title);
}

function midDays(itinerary) {
  if (itinerary.length < 3) return itinerary;
  return itinerary.slice(1, -1);
}

function hikeBlocks(itinerary) {
  const mid = midDays(itinerary);
  let fullDays = 0;
  let mornings = 0;
  for (const d of mid) {
    if (d.resortDay) continue;
    const items = d.items || [];
    const morning = (d.blocks?.morning || []).map((b) => (typeof b === 'string' ? b : b.text || '')).join(' ');
    const blob = items.join(' ');
    const hikeRe =
      /\b(trail|hike|signal hill|mt obama|mount obama|boggy peak|pillars of hercules|rendezvous|middle ground|\d+(\.\d+)?\s*mi)\b/i;
    const morningHike = hikeRe.test(morning) || (d.focus === 'hiking' && hikeRe.test(blob));
    const dayHike = hikeRe.test(blob) || d.focus === 'hiking' || Boolean(d.route?.name);
    if (dayHike && (d.focus === 'hiking' || (morningHike && hikeRe.test(blob)))) {
      // Count as full hiking day when morning+title are trail-forward
      if (morningHike && (d.focus === 'hiking' || /trail|hike|obama|signal|middle ground|pillars|rendezvous/i.test(d.title || ''))) {
        fullDays += 1;
      } else if (morningHike) {
        mornings += 1;
      } else if (dayHike) {
        mornings += 1;
      }
    } else if (morningHike) {
      mornings += 1;
    }
  }
  return { fullDays, mornings, total: fullDays + mornings };
}

function beachOrResortDays(itinerary) {
  return midDays(itinerary).filter(
    (d) =>
      d.resortDay ||
      d.focus === 'beach' ||
      /beach|snorkel|resort day/i.test(`${d.title} ${(d.items || []).join(' ')}`),
  ).length;
}

function departureHasLongHike(itinerary) {
  const last = itinerary[itinerary.length - 1];
  if (!last) return false;
  const text = `${last.title} ${(last.items || []).join(' ')}`;
  return /\b(middle ground|signal hill|mt obama|rendezvous|pillars|trail|hike)\b/i.test(text);
}

{
  assert.ok(placesAreSame('Signal Hill / Mt Obama', 'Mount Obama Trail'));
  assert.ok(placesAreSame('Boggy Peak', 'Mt Obama'));
  assert.equal(
    placeCanonicalKey('Mount Obama Trail'),
    placeCanonicalKey('Signal Hill / Mt Obama'),
  );
  console.log('ok: Mt Obama / Signal Hill / Boggy Peak aliases');
}

{
  // 8 half-slots on 4 mid days; ≥15% interests must appear
  const slots = allocateInterestSlots(GRAY_WEIGHTS, 8, { minPct: 15 });
  assert.equal(slots.length, 8);
  const counts = Object.fromEntries(
    ['hiking', 'sightseeing', 'beach', 'city', 'outdoors'].map((k) => [
      k,
      slots.filter((s) => s === k).length,
    ]),
  );
  assert.ok(counts.hiking >= 2, `hiking ~29% of 8 slots → ≥2, got ${counts.hiking}`);
  assert.ok(counts.sightseeing >= 2, `sightseeing ≥2, got ${counts.sightseeing}`);
  assert.ok(counts.beach >= 1, `beach ≥1, got ${counts.beach}`);
  assert.ok(counts.beach <= 3, `beach 24% should not dominate, got ${counts.beach}`);
  console.log('ok: Gray weight half-slot allocation', counts);
}

{
  const resortN = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: GRAY_WEIGHTS,
    resortBalance: 'balanced',
    isResort: true,
  });
  assert.equal(resortN, 1, `beach 24% → ~1 resort day, got ${resortN}`);
  console.log('ok: resort days follow beach share, not honeymoon override', { resortN });
}

{
  const dest = applyBudgetTargetStays(
    {
      ...antigua,
      stayOptions: [
        {
          name: 'Galley Bay Resort & Spa',
          area: 'Five Islands',
          nightly: 1200,
          lat: 17.11,
          lon: -61.89,
          allInclusive: true,
          tier: 'luxury',
          bestFit: true,
        },
      ],
      defaultHotel: {
        name: 'Galley Bay Resort & Spa',
        area: 'Five Islands',
        nightly: 1200,
        lat: 17.11,
        lon: -61.89,
        allInclusive: true,
        tier: 'luxury',
        bestFit: true,
      },
    },
    { budget: 8000, nights: 5, travelMode: 'fly', homeAirport: 'IAH' },
  );
  const hotel = dest.defaultHotel;

  const asPct = buildItinerary(dest, {
    nights: 5,
    budget: 8000,
    occasion: 'honeymoon',
    weights: GRAY_WEIGHTS,
    selectedHotel: hotel,
    resortBalance: 'balanced',
  });
  const asFrac = buildItinerary(dest, {
    nights: 5,
    budget: 8000,
    occasion: 'honeymoon',
    weights: {
      sightseeing: 0.29,
      hiking: 0.29,
      outdoors: 0.05,
      city: 0.14,
      backpacking: 0,
      beach: 0.24,
    },
    selectedHotel: hotel,
    resortBalance: 'balanced',
  });

  const h = hikeBlocks(asPct);
  assert.ok(
    h.fullDays >= 1 || h.mornings >= 2,
    `Gray weights need ≥1 hiking day or 2 hiking mornings, got full=${h.fullDays} mornings=${h.mornings}: ${planTitles(asPct).join(' | ')}`,
  );
  assert.ok(!departureHasLongHike(asPct), `departure must not hold the only hike: ${planTitles(asPct).at(-1)}`);

  const beachN = beachOrResortDays(asPct);
  assert.ok(beachN <= 2, `beach 24% → ≤2 beach/resort mid-days, got ${beachN}: ${planTitles(asPct).join(' | ')}`);

  // Percentages vs fractions → same shape
  assert.deepEqual(planTitles(asPct), planTitles(asFrac));

  // Mt Obama aliases: at most one of the duplicate names in the plan
  const blob = asPct.map((d) => (d.items || []).join(' ')).join(' | ');
  const obamaHits = (blob.match(/mount obama|signal hill|boggy peak|mt obama/gi) || []).length;
  // Multiple mentions of the preferred name are ok; both alias forms shouldn't both appear as separate stops
  const hasMount = /mount obama trail/i.test(blob);
  const hasSignal = /signal hill/i.test(blob);
  assert.ok(!(hasMount && hasSignal), `Mt Obama listed under two names: ${blob.slice(0, 400)}`);

  // Gray regression: tied 29/29 sightseeing↔hiking → real landmarks, not trail-filled sight slots
  assert.match(blob, /nelson'?s?\s*dockyard/i, `Nelson's Dockyard must appear: ${blob.slice(0, 500)}`);
  let sightLandmarks = 0;
  let hikeBlocksN = 0;
  for (const d of midDays(asPct)) {
    if (d.resortDay) continue;
    for (const slot of ['morning', 'afternoon']) {
      const t = (d.blocks?.[slot] || [])
        .map((b) => (typeof b === 'string' ? b : b.text || ''))
        .join(' ');
      if (/trail|hike|obama|signal|middle ground|pillars|rendezvous/i.test(t)) {
        hikeBlocksN += 1;
      } else if (
        /dockyard|betty'?s?\s*hope|fort james|devil'?s?\s*bridge|cathedral|museum of antigua|shirley heights lookout(?!\s+trail)|english harbour village/i.test(
          t,
        )
      ) {
        sightLandmarks += 1;
      }
    }
  }
  assert.ok(
    sightLandmarks >= 2,
    `Gray weights need ≥2 sightseeing landmark blocks, got ${sightLandmarks}: ${planTitles(asPct).join(' | ')}`,
  );
  assert.ok(
    hikeBlocksN >= 2,
    `Gray weights need ≥2 hiking blocks, got ${hikeBlocksN}: ${planTitles(asPct).join(' | ')}`,
  );
  // Lookout trail and lookout sunset/viewpoint stay distinct
  assert.equal(
    placesAreSame('Shirley Heights Lookout Trail', 'Shirley Heights Lookout'),
    false,
  );

  // ≥15% hiking still gets a mid-trip trail morning (not only when hiking dominates)
  const mixedB = buildItinerary(dest, {
    nights: 5,
    budget: 8000,
    occasion: 'honeymoon',
    weights: { sightseeing: 40, city: 20, beach: 20, hiking: 15, outdoors: 5, backpacking: 0 },
    selectedHotel: hotel,
    resortBalance: 'balanced',
  });
  const mixedHikes = hikeBlocks(mixedB);
  assert.ok(
    mixedHikes.total >= 1,
    `hiking 15% needs a mid-trip hike block, got ${mixedHikes.total}: ${planTitles(mixedB).join(' | ')}`,
  );
  assert.ok(!departureHasLongHike(mixedB), '15% hiking must not land only on departure');

  console.log('ok: Gray Antigua mixed weights', {
    titles: planTitles(asPct),
    hike: h,
    sightLandmarks,
    hikeBlocksN,
    beachOrResort: beachN,
    obamaHits,
    mixedB: planTitles(mixedB),
  });
}

{
  // Property: block shares roughly track weight shares across random vectors
  const keys = ['sightseeing', 'hiking', 'outdoors', 'city', 'beach', 'backpacking'];
  let failures = 0;
  const samples = 24;
  for (let s = 0; s < samples; s++) {
    const raw = Object.fromEntries(keys.map((k) => [k, Math.random() * 100]));
    // Zero out backpacking often so mid-day mix stays terrestrial
    if (Math.random() < 0.7) raw.backpacking = 0;
    const w = normalizeWeights(raw);
    const slotCount = 8;
    const slots = allocateInterestSlots(w, slotCount, { minPct: 15 });
    const counts = Object.fromEntries(keys.map((k) => [k, slots.filter((x) => x === k).length]));

    for (const k of keys) {
      if (w[k] >= 15) {
        if (counts[k] < 1) failures += 1;
      }
      // Tighter band: within ~1.25 slots of proportional expectation
      const expected = (w[k] / 100) * slotCount;
      if (Math.abs(counts[k] - expected) > 1.25 + (w[k] >= 15 ? 0 : 0.4)) {
        if (w[k] >= 12) failures += 1;
      }
    }
  }
  assert.ok(failures <= 2, `property share tracking too loose: ${failures} failures / ${samples} samples`);

  // Tied top weights (Gray-like) must get roughly equal slot counts
  const tied = allocateInterestSlots(
    { sightseeing: 29, hiking: 29, outdoors: 5, city: 14, backpacking: 0, beach: 24 },
    8,
    { minPct: 15 },
  );
  const tiedCounts = {
    sightseeing: tied.filter((x) => x === 'sightseeing').length,
    hiking: tied.filter((x) => x === 'hiking').length,
  };
  assert.equal(tiedCounts.sightseeing, tiedCounts.hiking, `tied 29/29 → equal slots, got ${JSON.stringify(tiedCounts)}`);
  assert.ok(tiedCounts.sightseeing >= 2 && tiedCounts.sightseeing <= 3);

  console.log('ok: property — slot shares track weights', { samples, failures, tiedCounts });
}

console.log('all proportional-weight tests passed');
