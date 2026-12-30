/**
 * Budget-aware lodging + explore beach/trail coverage helpers.
 * Run: node planner/server/lodging-explore.test.mjs
 */
import assert from 'node:assert/strict';
import {
  inferLodgingMarket,
  lodgingTierFromBudget,
  applyLodgingRates,
  buildStayOptions,
  pickDefaultHotel,
  resolveLodgingNightly,
  LODGING_MARKETS,
} from '../src/lib/lodging.js';
import { estimateTripCost } from '../src/lib/scoring.js';
import { filterCardsByCategory, buildActivityCards } from '../src/lib/explore.js';

{
  const antigua = {
    name: 'Antigua',
    region: 'Island in Antigua and Barbuda',
    country: 'INTL',
    kind: 'city',
    lat: 17.085,
    lon: -61.8,
  };
  const market = inferLodgingMarket(antigua);
  assert.equal(market.id, 'caribbean_resort');
  assert.ok(market.luxury.typical >= 850, 'Caribbean luxury nightly must be resort-realistic');

  const mid = applyLodgingRates(antigua, { budget: 2500, nights: 5 });
  assert.equal(mid.lodgingTier, 'mid');
  assert.ok(mid.nightlyLodging >= 300, `mid Antigua lodging too low: ${mid.nightlyLodging}`);
  assert.ok(mid.nightlyLodging < 800);

  const lux = applyLodgingRates(antigua, { budget: 9000, nights: 5 });
  assert.equal(lux.lodgingTier, 'luxury');
  assert.ok(lux.nightlyLodging >= 850, `luxury Antigua lodging too low: ${lux.nightlyLodging}`);
  assert.ok(lux.lodgingAllInclusive, 'luxury Caribbean should flag all-inclusive');
  assert.equal(lux.dailyFood, 0);

  const midStay = buildStayOptions(mid, { budget: 2500, nights: 5, tier: 'mid' });
  const luxStay = buildStayOptions(lux, { budget: 9000, nights: 5, tier: 'luxury' });
  assert.ok(midStay.hotels.length >= 3);
  assert.ok(luxStay.hotels.some((h) => /galley bay|curtain bluff|carlisle/i.test(h.name)));
  const midPick = pickDefaultHotel(midStay, 'mid');
  const luxPick = pickDefaultHotel(luxStay, 'luxury');
  assert.ok(luxPick.nightly > midPick.nightly, 'luxury pick must be pricier than mid');

  const midCost = estimateTripCost(
    { ...mid, stayOptions: midStay.hotels },
    5,
    { selectedHotel: midPick, travelMode: 'fly', homeAirport: 'IAH' },
  );
  const luxCost = estimateTripCost(
    { ...lux, stayOptions: luxStay.hotels, lodgingAllInclusive: true, dailyFood: 0 },
    5,
    { selectedHotel: luxPick, travelMode: 'fly', homeAirport: 'IAH', allInclusive: true },
  );
  assert.equal(midCost.lodging, midPick.nightly * 5);
  assert.ok(luxCost.lodging > midCost.lodging);
  assert.ok(luxCost.total > midCost.total);
  assert.equal(luxCost.food, 0);
  assert.ok(midCost.lodgingNightly);
  console.log(
    'ok: Antigua mid vs luxury lodging',
    midPick.name,
    midCost.lodging,
    'vs',
    luxPick.name,
    luxCost.lodging,
  );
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
  };
  const market = inferLodgingMarket(bigBend);
  assert.equal(market.id, 'us_park');
  const stay = buildStayOptions(bigBend, { budget: 2200, nights: 4 });
  assert.ok(stay.hotels.some((h) => /chisos|gage|marathon|terlingua|study butte/i.test(h.name)));
  const hotel = stay.hotels.find((h) => /gage/i.test(h.name)) || stay.hotels[0];
  const nightly = resolveLodgingNightly(bigBend, { budget: 2200, nights: 4, selectedHotel: hotel });
  assert.equal(nightly.hotelName, hotel.name);
  console.log('ok: Big Bend stay catalog', stay.hotels.map((h) => h.name).slice(0, 3));
}

{
  const kyoto = {
    name: 'Kyoto',
    region: 'Japan',
    country: 'INTL',
    kind: 'city',
    lat: 35.01,
    lon: 135.77,
  };
  assert.equal(inferLodgingMarket(kyoto).id, 'intl_city');
  const stay = buildStayOptions(kyoto, { budget: 4000, nights: 4, tier: 'luxury' });
  assert.ok(stay.hotels.some((h) => /ritz|hiiragiya|granvia/i.test(h.name)));
  console.log('ok: Kyoto stay catalog');
}

{
  // Explore beach + trail cards filter
  const beaches = Array.from({ length: 12 }, (_, i) => ({
    name: `Beach ${i + 1}`,
    kind: 'beach',
    lat: 17.1,
    lon: -61.8 - i * 0.01,
    description: `Named beach ${i + 1}`,
    image: i % 2 ? 'https://example.com/b.jpg' : null,
  }));
  const trails = [
    { name: 'Shirley Heights Lookout Trail', kind: 'trail', lat: 17.0, lon: -61.75, description: 'Lookout hike' },
    { name: 'Signal Hill', kind: 'trail', lat: 17.05, lon: -61.85, description: 'Boggy Peak / Mt Obama' },
    { name: 'Wallings Nature Reserve', kind: 'trail', lat: 17.04, lon: -61.82, description: 'Rainforest reserve' },
    { name: 'Rendezvous Bay trail', kind: 'trail', lat: 17.02, lon: -61.86, description: 'Coastal trail' },
  ];
  const meta = Object.fromEntries([...beaches, ...trails].map((p) => [p.name, p]));
  const cards = buildActivityCards(
    { name: 'Antigua', lat: 17.08, lon: -61.8, attractionMeta: meta },
    { weights: { beach: 40, hiking: 30, outdoors: 20 }, attractionMeta: meta },
  );
  const beachCards = filterCardsByCategory(cards, 'beach');
  const trailCards = filterCardsByCategory(cards, 'trail');
  assert.ok(beachCards.length >= 10, `expected 10+ beaches, got ${beachCards.length}`);
  assert.ok(trailCards.length >= 3, `expected several trails, got ${trailCards.length}`);
  console.log('ok: explore beach/trail coverage', beachCards.length, 'beaches', trailCards.length, 'trails');
}

{
  assert.equal(lodgingTierFromBudget(1200, 5, LODGING_MARKETS.caribbean_resort), 'budget');
  assert.equal(lodgingTierFromBudget(2500, 5, LODGING_MARKETS.caribbean_resort), 'mid');
  assert.equal(lodgingTierFromBudget(9000, 5, LODGING_MARKETS.caribbean_resort), 'luxury');
  assert.equal(lodgingTierFromBudget(2800, 4, LODGING_MARKETS.intl_city), 'mid');
  console.log('ok: budget → lodging tier mapping');
}

console.log('all lodging-explore tests passed');
