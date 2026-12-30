/**
 * Itinerary M/A/E blocks + Hammock Cove duplicate regression + final dedupe.
 * Run: node planner/server/itinerary-blocks.test.mjs
 */
import assert from 'node:assert/strict';
import {
  applyStayAwareItinerary,
  countResortDays,
  finalDedupeItinerary,
  nearbyExcursionIdeas,
  resolveStayAmenities,
  isResortStay,
} from '../src/lib/stayAmenities.js';
import { placeCanonicalKey, placesAreSame } from '../src/lib/placeNames.js';
import { stripItemLabel } from '../src/lib/itineraryRefine.js';
import { buildItinerary, applyBudgetTargetStays } from '../src/lib/scoring.js';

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
    beach: ['Half Moon Bay', 'Half Moon Bay Beach', 'Darkwood Beach', 'Ffryes Beach', 'Dickenson Bay'],
    sightseeing: ["Nelson's Dockyard", 'Shirley Heights Lookout', 'Shirley Heights'],
    outdoors: ["Devil's Bridge", 'Fig Tree Drive'],
    city: ["St. John's", 'Jolly Harbour'],
  },
  attractionMeta: {
    'Half Moon Bay': { lat: 17.05, lon: -61.68, kind: 'beach' },
    'Half Moon Bay Beach': { lat: 17.051, lon: -61.681, kind: 'beach' },
    'Darkwood Beach': { lat: 17.04, lon: -61.89, kind: 'beach' },
    "Nelson's Dockyard": { lat: 17.01, lon: -61.76, kind: 'sight' },
    'Shirley Heights Lookout': { lat: 17.0, lon: -61.75, kind: 'sight' },
    "Devil's Bridge": { lat: 17.1, lon: -61.68, kind: 'outdoors' },
  },
  placePoints: {
    'Half Moon Bay': { lat: 17.05, lon: -61.68, kind: 'beach' },
    'Half Moon Bay Beach': { lat: 17.051, lon: -61.681, kind: 'beach' },
    "Nelson's Dockyard": { lat: 17.01, lon: -61.76, kind: 'sight' },
    'Shirley Heights Lookout': { lat: 17.0, lon: -61.75, kind: 'sight' },
    "Devil's Bridge": { lat: 17.1, lon: -61.68, kind: 'outdoors' },
  },
  highlights: ['Half Moon Bay Beach', "Nelson's Dockyard"],
};

{
  assert.ok(placesAreSame('Half Moon Bay', 'Half Moon Bay Beach'));
  assert.equal(placeCanonicalKey('Half Moon Bay Beach'), placeCanonicalKey('Half Moon Bay'));
  console.log('ok: Half Moon Bay aliases');
}

{
  // Root cause regression: candidate list must not emit the same beach 3×
  const hotel = {
    name: 'Hammock Cove',
    lat: 17.1,
    lon: -61.7,
    allInclusive: true,
    tier: 'luxury',
  };
  const used = new Set();
  const nearby = nearbyExcursionIdeas(antigua, hotel, { limit: 5, used });
  const names = nearby.map((n) => n.name);
  const halfMoons = names.filter((n) => /half moon/i.test(n));
  assert.equal(halfMoons.length, 1, `expected 1 Half Moon entry, got ${halfMoons.join(' | ')}`);
  console.log('ok: nearbyExcursionIdeas dedupes Half Moon Bay aliases', names);
}

{
  // Exact Gray screenshot scenario: Antigua honeymoon @ Hammock Cove
  const dest = applyBudgetTargetStays(
    {
      ...antigua,
      stayOptions: [
        {
          name: 'Hammock Cove',
          area: 'Devil’s Bridge / east coast',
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
        area: 'Devil’s Bridge / east coast',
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
  const hotel = dest.stayOptions.find((h) => /hammock/i.test(h.name)) || dest.defaultHotel;
  assert.ok(hotel && /hammock/i.test(hotel.name));

  const prefs = {
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 55, sightseeing: 20, outdoors: 15, city: 5, hiking: 5, backpacking: 0 },
    selectedHotel: hotel,
    resortBalance: 'balanced',
  };

  // Simulate pre-#16 bug path: draft arrival day + double stay-aware apply
  const draft = buildItinerary(dest, prefs);
  const again = applyStayAwareItinerary(draft, dest, prefs, hotel);

  const allItems = again.flatMap((d) => d.items || []);
  const halfMoonMentions = allItems.filter((i) => /half moon/i.test(i));
  assert.equal(
    halfMoonMentions.length,
    halfMoonMentions.length ? 1 : 0,
    `Half Moon must appear at most once across the trip, got: ${halfMoonMentions.join(' || ')}`,
  );
  // If present, never three times on day 1
  const day1 = again[0];
  const day1Half = (day1.items || []).filter((i) => /half moon/i.test(i));
  assert.ok(day1Half.length <= 1, `Day 1 Half Moon ×${day1Half.length}: ${day1Half.join(' | ')}`);

  // M/A/E blocks on every day
  for (const d of again) {
    assert.ok(d.blocks, `day ${d.day} missing blocks`);
    const hasContent =
      (d.blocks.morning || []).length +
        (d.blocks.afternoon || []).length +
        (d.blocks.evening || []).length >
      0;
    assert.ok(hasContent, `day ${d.day} has empty blocks`);
  }
  // Arrival: mid-afternoon — morning empty, afternoon has check-in
  assert.equal((again[0].blocks.morning || []).length, 0, 'arrival morning should be empty');
  assert.ok(
    (again[0].blocks.afternoon || []).some((e) => /check in/i.test(e.text || e)),
    'arrival afternoon should include check-in',
  );
  assert.ok((again[0].blocks.evening || []).length >= 1, 'arrival needs evening plan');

  const resortDays = again.filter((d) => d.resortDay || d.focus === 'resort');
  assert.ok(resortDays.length <= 2, `balanced 5n: at most 2 resort days, got ${resortDays.length}`);
  assert.ok(resortDays.length >= 1, 'should still schedule resort time');

  const excursionDays = again.filter(
    (d) => !d.resortDay && d.focus !== 'resort' && d.pacing !== 'travel' && !d.arrivalPartial && !d.departurePartial,
  );
  // Count off-property days including light arrival/departure that still leave property
  const offProperty = again.filter((d) => !d.resortDay && d.focus !== 'resort');
  assert.ok(
    offProperty.length >= 3,
    `expected ~3+ excursion-capable days, got ${offProperty.length} (excursion mid=${excursionDays.length})`,
  );

  const tripText = again.map((d) => `${d.title} ${(d.items || []).join(' ')}`).join(' ');
  assert.match(tripText, /nelson|dockyard/i, 'must include Nelson’s Dockyard');
  assert.match(tripText, /shirley heights/i, 'must include Shirley Heights');

  for (const d of resortDays) {
    assert.ok((d.blocks.morning || []).length >= 1, 'resort morning');
    assert.ok((d.blocks.afternoon || []).length >= 1, 'resort afternoon');
    assert.ok((d.blocks.evening || []).some((e) => /dinner|cove|restaurant/i.test(e.text || e)), 'resort evening dinner');
  }

  console.log('ok: Hammock Cove honeymoon', {
    days: again.length,
    resort: resortDays.length,
    offProperty: offProperty.length,
    day1: again[0].items,
    titles: again.map((d) => d.title),
  });
}

{
  const n = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 50, sightseeing: 20, outdoors: 15, city: 10, hiking: 5, backpacking: 0 },
    resortBalance: 'balanced',
    isResort: true,
  });
  // beach ~50% of 4 mid days → ~2 resort days (proportional; occasion does not force extra)
  assert.equal(n, 2, `balanced beach~50% → 2 resort days, got ${n}`);

  const gray = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: { sightseeing: 29, hiking: 29, outdoors: 5, city: 14, backpacking: 0, beach: 24 },
    resortBalance: 'balanced',
    isResort: true,
  });
  assert.equal(gray, 1, `Gray beach 24% → 1 resort day, got ${gray}`);

  const more = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 50, sightseeing: 20, outdoors: 15, city: 10, hiking: 5, backpacking: 0 },
    resortBalance: 'more_resort',
    isResort: true,
  });
  assert.ok(more >= 2, `more_resort should be >=2, got ${more}`);

  const explore = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 50, sightseeing: 20, outdoors: 15, city: 10, hiking: 5, backpacking: 0 },
    resortBalance: 'more_explore',
    isResort: true,
  });
  assert.ok(explore <= 1, `more_explore should be <=1, got ${explore}`);
  console.log('ok: resort balance counts', { balanced: n, gray, more, explore });
}

{
  // Final dedupe pass: identical annotated strings + aliases
  const dirty = [
    {
      day: 1,
      title: 'Arrival and Beach Stroll',
      items: [
        'Half Moon Bay Beach (~4.3 mi from Hammock Cove)',
        'Half Moon Bay Beach (~4.3 mi from Hammock Cove)',
        'Half Moon Bay (~4.3 mi from Hammock Cove)',
        'Check in at Hammock Cove',
      ],
    },
    {
      day: 2,
      title: 'More beach',
      items: ['Half Moon Bay Beach', "Devil's Bridge"],
    },
  ];
  const cleaned = finalDedupeItinerary(dirty, antigua, { thresholdM: 300 });
  const all = cleaned.flatMap((d) => (d.items || []).map(stripItemLabel));
  const half = all.filter((i) => /half moon/i.test(i));
  assert.equal(half.length, 1, `dedupe should leave 1 Half Moon, got ${half.join(' | ')}`);
  assert.ok(all.some((i) => /check in/i.test(i)));
  assert.ok(all.some((i) => /devil/i.test(i)));
  console.log('ok: finalDedupeItinerary', cleaned.map((d) => d.items));
}

{
  const dest = applyBudgetTargetStays(antigua, {
    budget: 8000,
    nights: 5,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  const galley = dest.stayOptions?.find((h) => /galley/i.test(h.name)) || dest.defaultHotel;
  assert.ok(galley && /galley/i.test(galley.name), `expected Galley Bay, got ${galley?.name}`);
  const itinerary = buildItinerary(dest, {
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 55, sightseeing: 20, outdoors: 15, city: 5, hiking: 5, backpacking: 0 },
    selectedHotel: galley,
    resortBalance: 'balanced',
  });
  assert.ok(itinerary.every((d) => d.blocks));
  assert.ok(itinerary.filter((d) => d.resortDay).length <= 2);
  const text = itinerary.map((d) => d.items.join(' ')).join(' ');
  assert.match(text, /nelson|dockyard/i);
  assert.match(text, /shirley/i);
  console.log('ok: Galley Bay blocks + anchors', itinerary.map((d) => d.title));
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
      hiking: ['Lost Mine Trail', 'Window Trail'],
      outdoors: ['Ross Maxwell Scenic Drive'],
      sightseeing: ['Santa Elena Canyon'],
    },
    placePoints: {
      'Lost Mine Trail': { lat: 29.27, lon: -103.2 },
      'Window Trail': { lat: 29.27, lon: -103.3 },
    },
  };
  const dest = applyBudgetTargetStays(bigBend, {
    budget: 2800,
    nights: 4,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  const hotel = dest.stayOptions?.find((h) => /gage/i.test(h.name)) || dest.defaultHotel;
  assert.equal(isResortStay(hotel), false);
  const itinerary = buildItinerary(dest, {
    nights: 4,
    weights: { hiking: 50, outdoors: 30, sightseeing: 20, beach: 0, city: 0, backpacking: 0 },
    selectedHotel: hotel,
  });
  assert.ok(itinerary.every((d) => d.blocks), 'Big Bend days need blocks');
  assert.equal(itinerary.filter((d) => d.resortDay).length, 0);
  // Dinner touches belong in evening only — not duplicated into afternoon
  for (const d of itinerary) {
    const aft = (d.blocks.afternoon || []).map((e) => e.text || e).join(' ');
    const eve = (d.blocks.evening || []).map((e) => e.text || e).join(' ');
    if (/dinner at 12 gage/i.test(eve)) {
      assert.ok(!/dinner at 12 gage/i.test(aft), `day ${d.day} dinner should not also be in afternoon`);
    }
    const dinners = (d.items || []).filter((i) => /dinner at 12 gage/i.test(i));
    assert.ok(dinners.length <= 1, `day ${d.day} should list 12 Gage dinner at most once`);
  }
  console.log('ok: Big Bend M/A/E', itinerary.map((d) => ({ title: d.title, blocks: Object.keys(d.blocks || {}) })));
}

console.log('all itinerary-blocks tests passed');
