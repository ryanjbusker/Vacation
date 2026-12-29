/**
 * Search ranking helpers, itinerary pacing, cost/flights, and weight→focus.
 * Run: node planner/server/scoring-improve.test.mjs
 */
import assert from 'node:assert/strict';
import {
  buildItinerary,
  estimateTripCost,
  budgetComparison,
  HARD_HIKE_MI,
  isHardHike,
} from '../src/lib/scoring.js';
import { scorePlaceSuggestion as scoreWiki, QUERY_PLACE_ALIASES } from './wikidata.js';

{
  assert.ok(QUERY_PLACE_ALIASES.glacier?.length);
  assert.ok(QUERY_PLACE_ALIASES.yosemite?.length);
  const glacier = {
    title: 'Glacier National Park (U.S.)',
    description: 'national park in Montana',
    kind: 'park',
  };
  const concept = {
    title: 'Glacier',
    description: 'persistent body of dense ice',
    kind: 'other',
  };
  const g = scoreWiki(glacier, 'glacier', {
    instances: ['national park', 'protected area'],
    aliasTitles: QUERY_PLACE_ALIASES.glacier,
  });
  const c = scoreWiki(concept, 'glacier', {
    instances: ['glacier'],
    aliasTitles: QUERY_PLACE_ALIASES.glacier,
  });
  assert.ok(g > c, `place (${g}) should rank above concept (${c})`);
  console.log('ok: glacier place ranks above glacier concept', g, '>', c);
}

{
  const yose = scoreWiki(
    { title: 'Yosemite National Park', description: 'national park in California', kind: 'park' },
    'yosemite',
    { instances: ['national park'], aliasTitles: QUERY_PLACE_ALIASES.yosemite },
  );
  const sam = scoreWiki(
    { title: 'Yosemite Sam', description: 'Looney Tunes character', kind: 'other' },
    'yosemite',
    { instances: ['fictional character'], aliasTitles: QUERY_PLACE_ALIASES.yosemite },
  );
  assert.ok(yose > sam, `Yosemite NP (${yose}) > Yosemite Sam (${sam})`);
  console.log('ok: Yosemite NP ranks above Yosemite Sam');
}

{
  // Cost includes flights from IAH by default
  const dest = {
    name: 'Yosemite National Park',
    country: 'US',
    lat: 37.8651,
    lon: -119.5383,
    nightlyLodging: 160,
    dailyFood: 55,
    dailyActivities: 40,
    transportIn: 120,
  };
  const cost = estimateTripCost(dest, 4, { homeAirport: 'IAH' });
  assert.ok(cost.flights > 0, 'expected flight estimate');
  assert.equal(cost.homeAirport, 'IAH');
  assert.ok(cost.total > cost.subtotalGround);
  const under = budgetComparison(cost, cost.total + 500);
  assert.ok(under.status === 'under' || under.status === 'fits');
  const over = budgetComparison(cost, Math.max(200, cost.total - 800));
  assert.ok(over.status === 'over' || over.status === 'well_over');
  console.log('ok: trip cost includes IAH flights', cost.flights, 'total', cost.total);
}

{
  // Pacing: after multi-day trek, first post day is rest — no hard hike
  const dest = {
    name: 'Yosemite National Park',
    country: 'US',
    scores: { sightseeing: 40, hiking: 90, outdoors: 95, city: 10, backpacking: 80 },
    nightlyLodging: 160,
    dailyFood: 55,
    dailyActivities: 40,
    transportIn: 120,
    highlights: ['Valley'],
    itineraryIdeas: {
      sightseeing: ['Valley View', 'Museum'],
      outdoors: ['Meadow stroll'],
      hiking: [],
      city: ['Gateway town dinner'],
      backpacking: [],
    },
    routes: [
      {
        id: 'jmt-lite',
        name: 'High Sierra Loop',
        activity: 'backpacking',
        nights: 2,
        distanceMi: 28,
        elevationFt: 4000,
        difficulty: 'strenuous',
        summary: 'Classic loop',
        transport: { toTrailhead: 'Drive', fromTrailhead: 'Drive' },
        segments: [
          {
            title: 'Day 1',
            start: 'TH',
            end: 'Camp A',
            distanceMi: 10,
            elevationFt: 2000,
            sleep: 'Camp A',
            notes: '',
          },
          {
            title: 'Day 2',
            start: 'Camp A',
            end: 'Camp B',
            distanceMi: 11,
            elevationFt: 1500,
            sleep: 'Camp B',
            notes: '',
          },
          {
            title: 'Day 3',
            start: 'Camp B',
            end: 'TH',
            distanceMi: 7,
            elevationFt: 500,
            sleep: 'Town',
            notes: '',
          },
        ],
      },
      {
        id: 'clouds-rest',
        name: 'Clouds Rest',
        activity: 'hiking',
        distanceMi: 14.5,
        elevationFt: 3000,
        difficulty: 'strenuous',
        summary: 'Long hard day hike',
        transport: { toTrailhead: 'Drive', fromTrailhead: 'Drive' },
      },
      {
        id: 'mist',
        name: 'Mist Trail',
        activity: 'hiking',
        distanceMi: 5.5,
        elevationFt: 1000,
        difficulty: 'moderate',
        summary: 'Falls hike',
        transport: { toTrailhead: 'Shuttle', fromTrailhead: 'Shuttle' },
      },
    ],
  };

  const days = buildItinerary(dest, {
    nights: 5,
    budget: 3000,
    region: 'US',
    weights: { backpacking: 50, hiking: 30, outdoors: 15, sightseeing: 5, city: 0 },
  });
  assert.ok(days.length >= 5, `expected >=5 days, got ${days.length}`);
  const trekEndIdx = days.findLastIndex((d) => d.segment);
  assert.ok(trekEndIdx >= 0, 'expected trek segments');
  if (trekEndIdx < days.length - 1) {
    const next = days[trekEndIdx + 1];
    const hardInNext = (next.items || []).some(
      (it) => /clouds rest/i.test(it) || isHardHike({ distanceMi: HARD_HIKE_MI + 1 }),
    );
    assert.equal(next.pacing === 'rest' || !/clouds rest/i.test(JSON.stringify(next)), true);
    assert.ok(!hardInNext || next.pacing === 'rest' || !/Clouds Rest/i.test(JSON.stringify(next)));
    assert.ok(
      !/Clouds Rest/i.test(JSON.stringify(next)),
      `rest day after trek must not include Clouds Rest: ${JSON.stringify(next)}`,
    );
  }
  console.log('ok: rest after trek — no Clouds Rest on recovery day');
}

{
  // Same place, different weights → meaningfully different day focus
  const dest = {
    name: 'Kyoto',
    country: 'INTL',
    scores: { sightseeing: 90, hiking: 40, outdoors: 45, city: 85, backpacking: 5 },
    nightlyLodging: 140,
    dailyFood: 50,
    dailyActivities: 45,
    transportIn: 80,
    highlights: ['Gion', 'Fushimi'],
    dayThemes: [
      { title: 'Temples east', items: ['Kiyomizu-dera', 'Sannenzaka'] },
      { title: 'Arashiyama', items: ['Bamboo grove', 'Tenryu-ji'] },
      { title: 'Downtown', items: ['Nishiki Market', 'Pontocho'] },
    ],
    itineraryIdeas: {
      sightseeing: ['Fushimi Inari', 'Kinkaku-ji', 'Philosopher Path'],
      hiking: ['Kurama to Kibune', 'Daimonji'],
      outdoors: ['Arashiyama bamboo', 'Botanical garden'],
      city: ['Nishiki Market', 'Gion evening', 'Pontocho alleys', 'Downtown cafe hop'],
      backpacking: [],
    },
    routes: [
      {
        id: 'kurama',
        name: 'Kurama to Kibune',
        activity: 'hiking',
        distanceMi: 5,
        elevationFt: 1200,
        difficulty: 'moderate',
        summary: 'Forest traverse',
        transport: { toTrailhead: 'Train', fromTrailhead: 'Train' },
      },
    ],
  };

  const hikeDays = buildItinerary(dest, {
    nights: 4,
    budget: 2500,
    region: 'INTL',
    weights: { hiking: 55, outdoors: 25, sightseeing: 15, city: 5, backpacking: 0 },
  });
  const cityDays = buildItinerary(dest, {
    nights: 4,
    budget: 2500,
    region: 'INTL',
    weights: { city: 50, sightseeing: 35, outdoors: 10, hiking: 5, backpacking: 0 },
  });

  const hikeFocus = hikeDays.map((d) => d.focus);
  const cityFocus = cityDays.map((d) => d.focus);
  const hikeTrailish = hikeFocus.filter((f) => f === 'hiking' || f === 'outdoors').length;
  const cityUrban = cityFocus.filter((f) => f === 'city' || f === 'sightseeing').length;
  assert.ok(
    hikeTrailish >= 2 || hikeFocus.join() !== cityFocus.join(),
    `hike focus should differ: hike=${hikeFocus} city=${cityFocus}`,
  );
  assert.ok(cityUrban >= 2, `city weights should yield city/sightseeing days: ${cityFocus}`);
  assert.notDeepEqual(hikeFocus, cityFocus, 'focus sequences must differ by weights');
  console.log('ok: same place different weights → different focus', hikeFocus, 'vs', cityFocus);
}

console.log('\nAll scoring-improve tests passed.');
