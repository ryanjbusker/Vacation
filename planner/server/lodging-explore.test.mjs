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
  pickBudgetTargetStay,
  rankStaysForBudget,
  resolveLodgingNightly,
  lodgingAllowanceFromBudget,
  LODGING_MARKETS,
} from '../src/lib/lodging.js';
import {
  estimateTripCost,
  applyBudgetTargetStays,
  budgetComparison,
  budgetUsageLabel,
} from '../src/lib/scoring.js';
import { filterCardsByCategory, buildActivityCards } from '../src/lib/explore.js';

const antiguaBase = {
  name: 'Antigua',
  region: 'Island in Antigua and Barbuda',
  country: 'INTL',
  kind: 'city',
  lat: 17.085,
  lon: -61.8,
  dailyActivities: 40,
  transportIn: 80,
};

{
  const market = inferLodgingMarket(antiguaBase);
  assert.equal(market.id, 'caribbean_resort');
  assert.ok(market.luxury.typical >= 850, 'Caribbean luxury nightly must be resort-realistic');

  const mid = applyLodgingRates(antiguaBase, { budget: 2500, nights: 5 });
  assert.equal(mid.lodgingTier, 'mid');
  assert.ok(mid.nightlyLodging >= 300, `mid Antigua lodging too low: ${mid.nightlyLodging}`);

  const lux = applyLodgingRates(antiguaBase, { budget: 9000, nights: 5 });
  assert.equal(lux.lodgingTier, 'luxury');
  assert.ok(lux.nightlyLodging >= 850, `luxury Antigua lodging too low: ${lux.nightlyLodging}`);
  assert.ok(lux.lodgingAllInclusive, 'luxury Caribbean should flag all-inclusive');
  assert.equal(lux.dailyFood, 0);

  const catalog = buildStayOptions(antiguaBase, { budget: 8000, nights: 5 });
  const names = catalog.hotels.map((h) => h.name).join(' | ');
  assert.ok(/jumby bay/i.test(names), 'catalog should include Jumby Bay');
  assert.ok(/hermitage bay/i.test(names), 'catalog should include Hermitage Bay');
  assert.ok(/galley bay/i.test(names), 'catalog should include Galley Bay');
  assert.ok(/curtain bluff/i.test(names), 'catalog should include Curtain Bluff');
  assert.ok(/carlisle bay/i.test(names), 'catalog should include Carlisle Bay');
  assert.ok(/sugar ridge/i.test(names), 'catalog should include Sugar Ridge');
  assert.ok(/cocobay/i.test(names), 'catalog should include Cocobay');
  assert.ok(/blue waters/i.test(names), 'catalog should include Blue Waters');
  console.log('ok: Antigua expanded stay catalog', catalog.hotels.length);
}

{
  // Budget is a TARGET — higher budgets must pick clearly nicer resorts and land near the number.
  const rows = [];
  for (const budget of [4000, 8000, 12000]) {
    const dest = applyBudgetTargetStays(antiguaBase, {
      budget,
      nights: 5,
      travelMode: 'fly',
      homeAirport: 'IAH',
    });
    const pick = dest.defaultHotel;
    assert.ok(pick, `expected default hotel for $${budget}`);
    assert.ok(pick.bestFit, 'default hotel should be tagged best fit');
    assert.equal(dest.stayOptions[0].id, pick.id, 'best fit should sort first');
    const cost = estimateTripCost(dest, 5, {
      selectedHotel: pick,
      travelMode: 'fly',
      homeAirport: 'IAH',
      allInclusive: pick.allInclusive,
      foodDaily: pick.allInclusive ? 0 : undefined,
    });
    const pct = cost.total / budget;
    assert.ok(
      pct >= 0.85 && pct <= 1.02,
      `$${budget} pick ${pick.name} total ${cost.total} should be ~90–100% of budget (got ${(pct * 100).toFixed(1)}%)`,
    );
    rows.push({ budget, pick: pick.name, nightly: pick.nightly, total: cost.total, pct });
  }
  assert.ok(rows[1].nightly > rows[0].nightly, '\$8k nightly should exceed \$4k');
  assert.ok(rows[2].nightly > rows[1].nightly, '\$12k nightly should exceed \$8k');
  assert.ok(/jumby|hermitage/i.test(rows[2].pick), `\$12k should be ultra luxury, got ${rows[2].pick}`);
  assert.ok(
    !/ocean inn|siboney/i.test(rows[1].pick),
    `\$8k should not lowball mid boutique, got ${rows[1].pick}`,
  );
  console.log('ok: Antigua budget-target picks', rows);
}

{
  // Labels + neutral budget framing
  const dest = applyBudgetTargetStays(antiguaBase, {
    budget: 8000,
    nights: 5,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  assert.ok(dest.stayOptions.some((h) => /under budget|over|On budget/i.test(h.budgetFitLabel || '')));
  assert.ok(dest.stayOptions.filter((h) => !h.bestFit).length >= 2, 'should still show alternatives');
  const cost = estimateTripCost(dest, 5, {
    selectedHotel: dest.defaultHotel,
    travelMode: 'fly',
    homeAirport: 'IAH',
    allInclusive: dest.defaultHotel.allInclusive,
  });
  const label = budgetUsageLabel(cost, 8000);
  assert.ok(/^Uses \$/.test(label), `expected Uses $ framing, got ${label}`);
  assert.ok(!/you save|under budget/i.test(label), `neutral label must not say save/under: ${label}`);
  const cmp = budgetComparison(cost, 8000);
  assert.ok(/^Uses \$/.test(cmp.label));
  console.log('ok: budget usage framing', label);
}

{
  const allowance = lodgingAllowanceFromBudget(8000, 5, 800);
  assert.equal(allowance, 1440);
  const scored = [
    { hotel: { id: 'a', name: 'Cheap', tier: 'budget', nightly: 200 }, tripTotal: 3000 },
    { hotel: { id: 'b', name: 'Nice', tier: 'luxury', nightly: 1200 }, tripTotal: 7600 },
    { hotel: { id: 'c', name: 'Over', tier: 'luxury', nightly: 2000 }, tripTotal: 11000 },
  ];
  const pick = pickBudgetTargetStay(scored, { budget: 8000 });
  assert.equal(pick.hotel.id, 'b');
  const ranked = rankStaysForBudget(
    scored.map((s) => s.hotel),
    {
      budget: 8000,
      nights: 5,
      costForHotel: (h) => ({ total: scored.find((s) => s.hotel.id === h.id).tripTotal }),
    },
  );
  assert.equal(ranked.defaultHotel.id, 'b');
  assert.equal(ranked.hotels[0].id, 'b');
  console.log('ok: pickBudgetTargetStay prefers closest under without exceeding');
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
  assert.equal(inferLodgingMarket(bigBend).id, 'us_park');
  const dest = applyBudgetTargetStays(bigBend, {
    budget: 2800,
    nights: 4,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  assert.ok(dest.stayOptions.some((h) => /chisos|gage|marathon|terlingua|study butte/i.test(h.name)));
  const pick = dest.defaultHotel;
  assert.match(
    pick?.name || '',
    /chisos|terlingua|study butte|big bend resort/i,
    `Big Bend default must be in/near park, not Gage — got ${pick?.name}`,
  );
  assert.doesNotMatch(pick?.name || '', /gage/i);
  const cost = estimateTripCost(dest, 4, {
    selectedHotel: pick,
    travelMode: 'fly',
    homeAirport: 'IAH',
  });
  assert.ok(cost.total > 0, `Big Bend total ${cost.total}`);
  const nightly = resolveLodgingNightly(bigBend, { budget: 2800, nights: 4, selectedHotel: pick });
  assert.equal(nightly.hotelName, pick.name);
  console.log('ok: Big Bend budget-target', pick.name, cost.total);
}

{
  const kyoto = {
    name: 'Kyoto',
    region: 'Japan',
    country: 'INTL',
    kind: 'city',
    lat: 35.01,
    lon: 135.77,
    dailyActivities: 45,
    transportIn: 100,
  };
  assert.equal(inferLodgingMarket(kyoto).id, 'intl_city');
  const stay = buildStayOptions(kyoto, { budget: 4000, nights: 4, tier: 'luxury' });
  assert.ok(stay.hotels.some((h) => /ritz|hiiragiya|granvia/i.test(h.name)));
  console.log('ok: Kyoto stay catalog');
}

{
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
  // Legacy pickDefaultHotel still works with bestFit
  const midStay = buildStayOptions(antiguaBase, { budget: 2500, nights: 5, tier: 'mid' });
  assert.ok(pickDefaultHotel(midStay, 'mid'));
  console.log('ok: budget → lodging tier mapping');
}

console.log('all lodging-explore tests passed');
