/**
 * Stay-aware itinerary: resort days, amenities, hotel touches.
 * Run: node planner/server/stay-aware.test.mjs
 */
import assert from 'node:assert/strict';
import {
  resolveStayAmenities,
  countResortDays,
  isResortStay,
  applyStayAwareItinerary,
  buildResortActivityCards,
} from '../src/lib/stayAmenities.js';
import { buildItinerary, applyBudgetTargetStays, estimateTripCost } from '../src/lib/scoring.js';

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
    beach: ['Half Moon Bay', 'Darkwood Beach', 'Ffryes Beach', 'Dickenson Bay'],
    sightseeing: ["Nelson's Dockyard", 'Shirley Heights'],
    outdoors: ["Devil's Bridge", 'Fig Tree Drive'],
  },
  placePoints: {
    'Half Moon Bay': { lat: 17.05, lon: -61.68, kind: 'beach' },
    'Darkwood Beach': { lat: 17.04, lon: -61.89, kind: 'beach' },
    "Nelson's Dockyard": { lat: 17.01, lon: -61.76, kind: 'sight' },
  },
};

{
  const galley = resolveStayAmenities({ name: 'Galley Bay Resort & Spa', allInclusive: true });
  assert.equal(galley.kind, 'resort');
  assert.ok(galley.amenities.length >= 5);
  assert.ok(galley.amenities.some((a) => /spa/i.test(a.label)));
  assert.ok(galley.amenities.some((a) => /water|snorkel|kayak|paddle/i.test(a.label)));
  assert.ok(galley.restaurants.some((r) => /sea grape|gauguin/i.test(r)));
  assert.ok(galley.sourceUrl);

  for (const name of [
    'Jumby Bay Island',
    'Hermitage Bay',
    'Curtain Bluff',
    'Carlisle Bay',
    'Hammock Cove',
    'Blue Waters Resort & Spa',
    'Cocobay Resort',
    'Sugar Ridge',
    'Siboney Beach Club',
  ]) {
    const pack = resolveStayAmenities({ name });
    assert.ok(pack.amenities.length >= 3, `${name} should have amenities`);
    assert.equal(pack.source, 'catalog', `${name} should be curated`);
  }

  const fallback = resolveStayAmenities({ name: 'Mystery Motel', tier: 'budget' });
  assert.ok(fallback.amenities.length >= 2);
  assert.equal(fallback.source, 'fallback');
  console.log('ok: curated + fallback stay amenities');
}

{
  const n = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 50, sightseeing: 20, outdoors: 15, city: 10, hiking: 5, backpacking: 0 },
    resortBalance: 'balanced',
    isResort: true,
  });
  assert.ok(n >= 1 && n <= 2, `honeymoon balanced should be 1–2 resort days, got ${n}`);

  const low = countResortDays({
    nights: 5,
    occasion: null,
    weights: { beach: 10, sightseeing: 40, outdoors: 20, city: 20, hiking: 10, backpacking: 0 },
    isResort: true,
  });
  assert.ok(low <= n);

  const more = countResortDays({
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 50, sightseeing: 20, outdoors: 15, city: 10, hiking: 5, backpacking: 0 },
    resortBalance: 'more_resort',
    isResort: true,
  });
  assert.ok(more >= n);

  assert.equal(
    countResortDays({ nights: 5, isResort: false, weights: { beach: 80 } }),
    0,
  );
  console.log('ok: resort day counts', { honeymoon: n, low, more });
}

{
  const dest = applyBudgetTargetStays(antigua, {
    budget: 8000,
    nights: 5,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  const hotel = dest.defaultHotel;
  assert.ok(/galley bay/i.test(hotel.name), `expected Galley Bay for $8k, got ${hotel.name}`);
  assert.ok(isResortStay(hotel));

  const itinerary = buildItinerary(dest, {
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 55, sightseeing: 15, outdoors: 15, city: 10, hiking: 5, backpacking: 0 },
    selectedHotel: hotel,
    resortBalance: 'balanced',
  });

  const resortDays = itinerary.filter((d) => d.resortDay || d.focus === 'resort');
  assert.ok(resortDays.length >= 1 && resortDays.length <= 2, `expected 1–2 resort days, got ${resortDays.length}`);
  assert.ok(
    resortDays.some((d) =>
      d.items.some((i) => /galley bay|spa|sea grape|gauguin|cabana|snorkel|kayak|paddle|pool/i.test(i)),
    ),
    'resort days should list Galley Bay amenities',
  );
  assert.ok(
    resortDays.some((d) => d.items.some((i) => /dinner|sea grape|gauguin|included/i.test(i))),
    'all-inclusive resort days should mention resort dining',
  );
  assert.ok(itinerary.every((d) => d.blocks), 'every day should have M/A/E blocks');

  const cost = estimateTripCost(dest, 5, {
    selectedHotel: hotel,
    travelMode: 'fly',
    homeAirport: 'IAH',
    allInclusive: true,
    foodDaily: 0,
  });
  assert.equal(cost.food, 0);

  const cards = buildResortActivityCards(hotel);
  assert.ok(cards.length >= 4);
  assert.ok(cards.every((c) => c.category === 'resort'));
  console.log(
    'ok: Galley Bay honeymoon itinerary',
    resortDays.map((d) => d.title),
    'food',
    cost.food,
  );
}

{
  const dest = applyBudgetTargetStays(antigua, {
    budget: 4000,
    nights: 5,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  const hotel = dest.defaultHotel;
  assert.ok(/cocobay/i.test(hotel.name), `expected Cocobay for $4k, got ${hotel.name}`);
  const itinerary = buildItinerary(dest, {
    nights: 5,
    occasion: null,
    weights: { beach: 35, sightseeing: 25, outdoors: 20, city: 15, hiking: 5, backpacking: 0 },
    selectedHotel: hotel,
    resortBalance: 'balanced',
  });
  const resortDays = itinerary.filter((d) => d.resortDay || d.focus === 'resort');
  assert.ok(resortDays.length >= 1, 'Cocobay mid beach should get at least one resort day');
  const exploring = itinerary.filter((d) => !d.resortDay && d.focus !== 'resort');
  assert.ok(exploring.length >= 1, 'should still have exploring days');
  assert.ok(
    itinerary.some((d) => (d.tips || []).some((t) => /cocobay|from/i.test(t)) || d.stayName),
    'days should reference the stay',
  );
  console.log('ok: Cocobay mix', {
    resort: resortDays.length,
    explore: exploring.length,
    pick: hotel.name,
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
      hiking: ['Lost Mine Trail', 'Window Trail'],
      outdoors: ['Ross Maxwell Scenic Drive'],
      sightseeing: ['Santa Elena Canyon'],
    },
  };
  const dest = applyBudgetTargetStays(bigBend, {
    budget: 2800,
    nights: 4,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  const hotel = dest.stayOptions.find((h) => /gage/i.test(h.name)) || dest.defaultHotel;
  const pack = resolveStayAmenities(hotel);
  assert.ok(pack.amenities.some((a) => /12 gage/i.test(a.label)));
  assert.equal(isResortStay(hotel, pack), false);

  const itinerary = buildItinerary(dest, {
    nights: 4,
    weights: { hiking: 50, outdoors: 30, sightseeing: 20, beach: 0, city: 0, backpacking: 0 },
    selectedHotel: hotel,
  });
  assert.ok(
    itinerary.some((d) => d.items.some((i) => /12 gage|gage/i.test(i)) || (d.tips || []).some((t) => /gage/i.test(t))),
    'Gage Hotel should appear as a light hotel touch',
  );
  assert.equal(itinerary.filter((d) => d.resortDay).length, 0);
  console.log('ok: Gage Hotel light touches', hotel.name);
}

{
  // Switching stay rebuilds resort content
  const dest = applyBudgetTargetStays(antigua, { budget: 12000, nights: 5, travelMode: 'fly', homeAirport: 'IAH' });
  const jumby = dest.stayOptions.find((h) => /jumby/i.test(h.name));
  assert.ok(jumby);
  const base = buildItinerary(dest, {
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 50, sightseeing: 20, outdoors: 15, city: 10, hiking: 5, backpacking: 0 },
    selectedHotel: jumby,
  });
  assert.ok(base.some((d) => /jumby/i.test(d.title) || d.items.some((i) => /jumby|estate house/i.test(i))));

  const cocobay = dest.stayOptions.find((h) => /cocobay/i.test(h.name));
  const swapped = applyStayAwareItinerary(base, dest, {
    nights: 5,
    occasion: 'honeymoon',
    weights: { beach: 50, sightseeing: 20, outdoors: 15, city: 10, hiking: 5, backpacking: 0 },
    selectedHotel: cocobay,
  }, cocobay);
  assert.ok(swapped.some((d) => /cocobay|sheer rocks/i.test(`${d.title} ${d.items.join(' ')}`)));
  console.log('ok: stay switch reshapes amenity items');
}

console.log('all stay-aware tests passed');
