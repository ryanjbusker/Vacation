/**
 * Search ranking, itinerary pacing, costs, weight-driven focus, and sharing.
 * Run: node planner/server/scoring-improve.test.mjs
 */
import assert from 'node:assert/strict';
import {
  buildItinerary,
  estimateTripCost,
  budgetComparison,
  allocateDayFocus,
  isHardHike,
  rankDestinations,
  EASY_HIKE_MI,
} from '../src/lib/scoring.js';
import { scorePlaceSuggestion, QUERY_PLACE_ALIASES, foldPlace } from './wikidata.js';
import { buildGroundedItinerary, maybeAiEnrichItinerary } from './discover.js';
import { resetGroqCaches } from './groq.js';
import { DESTINATIONS } from '../src/data/destinations.js';
import { encodeShareHash, decodeShareHash } from '../src/lib/trips.js';

delete process.env.GROQ_API_KEY;
delete process.env.OPENAI_API_KEY;

const rank = (items, q) =>
  items
    .map((i) => ({ ...i, score: scorePlaceSuggestion(i, q, { instances: i.instances || [], aliasTitles: QUERY_PLACE_ALIASES[q] || [], order: i.order ?? null }) }))
    .sort((a, b) => b.score - a.score)
    .map((i) => i.title);

{
  const cases = [
    ['glacier', 'Glacier National Park (U.S.)', 'Glacier', 'large persistent body of ice'],
    ['zion', 'Zion National Park', 'Zion', 'Wikimedia disambiguation page'],
    ['banff', 'Banff National Park', 'Banff', 'general term'],
    ['smoky', 'Great Smoky Mountains National Park', 'Smoky', 'general term'],
  ];
  for (const [q, place, concept, desc] of cases) {
    const order = rank([
      { title: concept, description: desc, order: 0 },
      { title: place, description: 'national park', order: 3 },
    ], q);
    assert.equal(order[0], place, `${q}: ${order}`);
  }
  const yose = rank([
    { title: 'Yosemite Sam', description: 'Looney Tunes character', order: 0 },
    { title: 'Yosemite National Park', description: 'national park in California', order: 1 },
  ], 'yosemite');
  assert.equal(yose[0], 'Yosemite National Park');
  const full = rank([
    { title: 'Yosemite National Park MPS', description: 'multiple listing', order: 0 },
    { title: 'Yosemite National Park', description: 'national park', order: 1 },
  ], 'yosemite national park');
  assert.equal(full[0], 'Yosemite National Park');
  const paris = rank([
    { title: 'Paris, Texas', description: 'city in Texas', instances: ['Q1093829'], order: 1 },
    { title: 'Paris', description: 'capital of France', instances: ['Q515'], order: 0 },
  ], 'paris');
  assert.equal(paris[0], 'Paris');
  assert.equal(foldPlace('Kyōto'), 'kyoto');
  assert.doesNotThrow(() => scorePlaceSuggestion({ title: 'x' }, '(a'));
  console.log('ok: search ranking puts travel destinations first');
}

const costs = { nightlyLodging: 160, dailyFood: 55, dailyActivities: 40, transportIn: 120 };

{
  const dest = { name: 'Yosemite', country: 'US', lat: 37.8651, lon: -119.5383, ...costs };
  const iah = estimateTripCost(dest, 4);
  const sfo = estimateTripCost(dest, 4, { homeAirport: 'SFO' });
  assert.equal(iah.homeAirport, 'IAH');
  assert.ok(iah.flights > sfo.flights, 'home airport drives flight estimate');
  assert.equal(iah.total, iah.flights + iah.lodging + iah.food + iah.activities + iah.transport);
  assert.equal(budgetComparison(iah, iah.total + 100).status, 'under');
  assert.equal(budgetComparison(iah, iah.total - 100).status, 'over');
  const ranked = rankDestinations(DESTINATIONS, { nights: 4, budget: 3000, region: 'ANY', homeAirport: 'DEN', weights: { hiking: 50, city: 50 } });
  assert.equal(ranked.length, DESTINATIONS.length);
  assert.ok(ranked.every((r) => r.cost.homeAirport === 'DEN' && r.dest.lat != null));
  console.log('ok: cost breakdown and budget comparison');
}

const yosemite = {
  id: 'live-yosemite-national-park',
  name: 'Yosemite National Park',
  live: true,
  kind: 'park',
  country: 'US',
  region: 'California',
  lat: 37.8651,
  lon: -119.5383,
  scores: { sightseeing: 70, hiking: 95, outdoors: 98, city: 15, backpacking: 85 },
  tags: ['hiking'],
  routes: [],
  itineraryIdeas: {},
  ...costs,
};

{
  const out = await buildGroundedItinerary(yosemite, {
    nights: 7,
    budget: 3000,
    weights: { backpacking: 50, hiking: 30, outdoors: 15, sightseeing: 5, city: 0 },
  });
  const days = out.itinerary;
  assert.equal(days.length, 8);
  const lastTrek = days.findLastIndex((d) => d.segment);
  assert.ok(lastTrek >= 0 && lastTrek < days.length - 1, 'trek followed by a recovery day');
  assert.equal(days[lastTrek + 1].pacing, 'rest');
  for (const d of days.slice(lastTrek + 1)) {
    const text = JSON.stringify(d.items);
    assert.doesNotMatch(text, /Clouds Rest|Half Dome|Panorama Trail/, text);
    if (d.route) assert.ok(d.route.distanceMi <= EASY_HIKE_MI);
  }
  for (const d of days.filter((x) => x.segment)) {
    assert.ok(d.segment.distanceMi <= 14);
    assert.equal(d.stops?.length, 2, 'trek segment has mapped endpoints');
  }
  console.log('ok: rest after trek and no big hikes afterwards');
}

{
  const out = await buildGroundedItinerary(yosemite, {
    nights: 6,
    budget: 3000,
    weights: { hiking: 80, outdoors: 10, sightseeing: 10, city: 0, backpacking: 0 },
  });
  const days = out.itinerary;
  const hikes = out.destination.routes.filter((r) => r.activity === 'hiking');
  days.forEach((d, i) => {
    const text = d.items.join(' ');
    assert.ok(hikes.filter((h) => text.includes(h.name)).length <= 1, `one hike per day: ${text}`);
    if (i > 0 && days[i - 1].route && isHardHike(days[i - 1].route)) {
      assert.ok(!d.route || !isHardHike(d.route), 'no consecutive hard hikes');
    }
  });
  assert.ok(!days[0].route || !isHardHike(days[0].route), 'arrival day stays light');
  assert.ok(!days.at(-1).route || !isHardHike(days.at(-1).route), 'departure day stays light');
  console.log('ok: daily mileage stays realistic');
}

const kyoto = {
  id: 'live-kyoto',
  name: 'Kyoto',
  live: true,
  kind: 'city',
  country: 'INTL',
  region: 'Japan',
  lat: 35.0116,
  lon: 135.7681,
  scores: { sightseeing: 90, hiking: 40, outdoors: 45, city: 85, backpacking: 5 },
  tags: ['city'],
  routes: [],
  itineraryIdeas: {},
  ...costs,
};
const hikeWeights = { hiking: 60, outdoors: 25, sightseeing: 10, city: 5, backpacking: 0 };
const cityWeights = { city: 50, sightseeing: 40, outdoors: 5, hiking: 5, backpacking: 0 };

{
  assert.deepEqual(allocateDayFocus({ hiking: 100 }, 4), ['hiking', 'hiking', 'hiking', 'hiking']);
  const hike = (await buildGroundedItinerary(kyoto, { nights: 4, budget: 2500, weights: hikeWeights })).itinerary;
  const city = (await buildGroundedItinerary(kyoto, { nights: 4, budget: 2500, weights: cityWeights })).itinerary;
  const count = (days, set) => days.filter((d) => set.includes(d.focus)).length;
  // Arrival/departure are travel — interest slots apply to the 3 mid days.
  assert.equal(hike[0].focus, 'travel');
  assert.equal(hike.at(-1).focus, 'travel');
  assert.ok(count(hike, ['hiking', 'outdoors']) >= 3, hike.map((d) => d.focus).join());
  assert.ok(count(city, ['city', 'sightseeing']) >= 3, city.map((d) => d.focus).join());
  assert.ok(hike.filter((d) => d.route).length >= 2, 'hiking weights produce trail days');
  assert.equal(city.filter((d) => d.route).length, 0, 'city weights produce no trail days');
  assert.match(city.flatMap((d) => d.items).join(' '), /Museum|Gion|Market/);
  console.log('ok: same place, different weights → different day focus');
}

{
  // AI polish cannot override the deterministic plan (reorder / inject hikes → discard).
  const out = await buildGroundedItinerary(kyoto, { nights: 4, budget: 2500, weights: cityWeights });
  const base = buildItinerary(out.destination, { nights: 4, weights: cityWeights });
  let sent = null;
  const prevFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = 'test-key-not-real';
  resetGroqCaches();
  globalThis.fetch = async (url, init) => {
    const body = String(url).includes('/models')
      ? { data: [{ id: 'openai/gpt-oss-20b' }] }
      : ((sent = JSON.parse(init.body)), {
          model: 'openai/gpt-oss-20b',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  days: base.map((d) => ({
                    day: d.day,
                    title: 'Hike',
                    focus: 'hiking',
                    items: ['Mount Hiei hike from Shugakuin'],
                    tips: [],
                  })),
                }),
              },
            },
          ],
        });
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  try {
    const ai = await maybeAiEnrichItinerary(out.destination, { nights: 4, weights: cityWeights }, base);
    const payload = JSON.parse(sent.messages[1].content);
    assert.ok(Array.isArray(payload.days), 'expects compact polish days');
    assert.ok(payload.days[0]?.stops, 'expects locked stops');
    assert.match(sent.messages[0].content, /polish|wording|rewrites|slotId/i);
    assert.equal(ai.itinerary, null, 'injecting hikes must discard AI output');
  } finally {
    globalThis.fetch = prevFetch;
    delete process.env.GROQ_API_KEY;
    resetGroqCaches();
  }
  console.log('ok: AI polish cannot override user weights / stops');
}

{
  const itinerary = buildItinerary({ ...kyoto, itineraryIdeas: { city: ['Gion'] } }, { nights: 2, weights: cityWeights });
  const hash = encodeShareHash({ dest: { ...kyoto, name: 'Kyōto' }, prefs: { nights: 2, budget: 2000, weights: cityWeights }, itinerary, match: 90 });
  const back = decodeShareHash(hash);
  assert.equal(back.dest.name, 'Kyōto');
  assert.equal(back.itinerary.length, 3);
  assert.equal(back.prefs.budget, 2000);
  assert.equal(decodeShareHash('#trip=@@@'), null);
  console.log('ok: share link round-trips');
}

console.log('\nAll scoring-improve tests passed.');
