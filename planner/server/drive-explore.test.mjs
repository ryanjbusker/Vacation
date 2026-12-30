/**
 * Drive estimates, island not-drivable, proximity re-rank, day clustering, wrap length.
 * Run: node planner/server/drive-explore.test.mjs
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_HOME,
  isNotDrivable,
  estimateDriveFallback,
  estimateFuelCost,
  overnightStopsForHours,
  estimateDriveTripCost,
  wrapItineraryWithDriveDays,
  driveFitScore,
  withinMaxDriveHours,
  DRIVE_OVERNIGHT_HOURS,
  suggestRoadTripStops,
} from '../src/lib/drive.js';
import {
  rerankByProximity,
  clusterPicksIntoDays,
  dedupeByProximity,
  buildActivityCards,
  focusFromStops,
  orderByNearestNeighbor,
  filterCardsByWeights,
  filterCardsByCategory,
  normalizeCategory,
} from '../src/lib/explore.js';
import { inferDayFocus, estimateTripCost, placesNearEachOther, tripDayCount } from '../src/lib/scoring.js';
import { DESTINATIONS } from '../src/data/destinations.js';
import { findCuratedMatchForTest } from './discover.js';

const bigBend = DESTINATIONS.find((d) => d.id === 'big-bend');
assert.ok(bigBend, 'Big Bend curated destination');
assert.equal(
  DESTINATIONS.find((d) => d.id === 'antigua'),
  undefined,
  'curated Antigua seed must be removed',
);

const caribbeanAntigua = {
  name: 'Antigua and Barbuda',
  region: 'Caribbean',
  country: 'INTL',
  kind: 'island',
  lat: 17.06,
  lon: -61.8,
};
const antiguaGuatemala = {
  name: 'Antigua Guatemala',
  region: 'Guatemala',
  country: 'INTL',
  kind: 'city',
  lat: 14.5611,
  lon: -90.7344,
};

{
  const check = isNotDrivable(caribbeanAntigua, DEFAULT_HOME);
  assert.equal(check.ok, false);
  assert.match(check.reason, /island|fly/i);

  const cost = estimateTripCost(caribbeanAntigua, 4, {
    travelMode: 'drive',
    home: DEFAULT_HOME,
  });
  assert.equal(cost.notDrivable, true);
  console.log('ok: island / overseas not-drivable rule');
}

{
  // Guatemala city must not be treated as Caribbean Antigua island via bare "antigua"
  const g = isNotDrivable(antiguaGuatemala, DEFAULT_HOME);
  // Still overseas INTL → not drivable from US for our product rule, but reason should mention Central America / fly — not "island"
  assert.equal(g.ok, false);
  assert.doesNotMatch(g.reason || '', /\bisland destination\b/i);
  console.log('ok: Antigua Guatemala is not labeled a Caribbean island');
}

{
  const usOk = isNotDrivable(bigBend, DEFAULT_HOME);
  assert.equal(usOk.ok, true);
  const route = estimateDriveFallback(DEFAULT_HOME, bigBend);
  assert.ok(route.distanceMi > 400, `expected long drive, got ${route.distanceMi}`);
  assert.ok(route.durationHours > 8, `expected multi-hour drive, got ${route.durationHours}`);

  const fuel = estimateFuelCost(route.distanceMi * 2, { mpg: 25, gasPrice: 3.1 });
  assert.ok(fuel.fuelCost > 50);

  const overnights = overnightStopsForHours(route.durationHours);
  assert.ok(overnights.nights >= 1, `Big Bend should need overnight (~${route.durationHours}h > ${DRIVE_OVERNIGHT_HOURS})`);

  const trip = estimateDriveTripCost(bigBend, 4, { home: DEFAULT_HOME, route });
  assert.equal(trip.mode, 'drive');
  assert.equal(trip.days, 5);

  const base = [
    { day: 1, title: 'Arrive', focus: 'outdoors', items: ['Settle in'], tips: [] },
    { day: 2, title: 'Hike', focus: 'hiking', items: ['Lost Mine Trail'], tips: [] },
    { day: 3, title: 'Canyon', focus: 'outdoors', items: ['Santa Elena Canyon'], tips: [] },
    { day: 4, title: 'Basin', focus: 'hiking', items: ['Window Trail'], tips: [] },
    { day: 5, title: 'Departure', focus: 'outdoors', items: ['Pack up'], tips: [] },
  ];
  assert.equal(base.length, tripDayCount(4));
  const towns = [{ name: 'Fort Stockton, TX', lat: 30.894, lon: -102.879, tip: 'West Texas overnight hub' }];
  const stops = suggestRoadTripStops(DEFAULT_HOME, bigBend, route.durationHours, { towns });
  assert.ok(stops.some((s) => /Fort Stockton/i.test(s.name)));
  const days = wrapItineraryWithDriveDays(base, bigBend, trip, stops);
  assert.equal(days.length, 5, `drive wrap must keep nights+1 days, got ${days.length}`);
  assert.match(days[0].title, /drive/i);
  assert.match(days[days.length - 1].title, /drive home/i);
  assert.match(days[0].items.join(' '), /Fort Stockton|Overnight/i);

  assert.ok(driveFitScore(bigBend, DEFAULT_HOME, 14) >= 40);
  assert.equal(driveFitScore(caribbeanAntigua, DEFAULT_HOME, 14), 0);
  assert.equal(withinMaxDriveHours(bigBend, DEFAULT_HOME, 6), false);
  assert.ok(withinMaxDriveHours(bigBend, DEFAULT_HOME, 14));
  console.log('ok: drive estimates, fuel, overnight, wrap keeps 5 days');
}

{
  const denver = { label: 'Denver, CO', lat: 39.7392, lon: -104.9903, nearAirport: 'DEN' };
  const fromKaty = estimateDriveFallback(DEFAULT_HOME, bigBend);
  const fromDenver = estimateDriveFallback(denver, bigBend);
  assert.notEqual(fromKaty.distanceMi, fromDenver.distanceMi);
  assert.ok(fromDenver.distanceMi > 500);
  console.log('ok: home coords change drive estimates (Katy vs Denver)');
}

{
  const a = { id: '1', name: 'Dockyard', lat: 17.007, lon: -61.764, score: 50 };
  const b = { id: '2', name: 'Nearby fort', lat: 17.008, lon: -61.765, score: 80 };
  const c = { id: '3', name: 'Far beach', lat: 17.1, lon: -61.68, score: 90 };
  const ranked = rerankByProximity([b, c], [a], { maxNearMi: 5 });
  assert.equal(ranked.all[0].id, '2');
  console.log('ok: proximity re-ranking prefers nearby picks');
}

{
  const picks = [
    { id: 'a', name: 'West beach', lat: 17.05, lon: -61.88, category: 'beach' },
    { id: 'b', name: 'East beach', lat: 17.05, lon: -61.68, category: 'beach' },
    { id: 'c', name: 'Dockyard', lat: 17.007, lon: -61.764, category: 'sight' },
    { id: 'd', name: 'Near dockyard fort', lat: 17.008, lon: -61.765, category: 'sight' },
  ];
  const days = clusterPicksIntoDays(picks, 2);
  assert.equal(days.length, 2);
  for (const day of days) {
    assert.equal(orderByNearestNeighbor(day.picks).length, day.picks.length);
  }
  console.log('ok: day clustering by proximity');
}

{
  const dupes = dedupeByProximity(
    [
      { name: 'Nelson Dockyard', lat: 17.007, lon: -61.764 },
      { name: 'Naval Dockyard', lat: 17.0071, lon: -61.7641 },
      { name: 'Half Moon Bay', lat: 17.05, lon: -61.68 },
    ],
    { thresholdM: 300 },
  );
  assert.equal(dupes.length, 2);
  assert.equal(focusFromStops([{ name: 'Nelson’s Dockyard', type: 'dockyard' }]), 'sightseeing');
  assert.equal(inferDayFocus(['Sleep: rim camp', 'backpacking day 2'], 'backpacking'), 'backpacking');

  const cards = buildActivityCards(
    {
      name: 'Antigua',
      lat: 17.06,
      lon: -61.8,
      itineraryIdeas: {
        beach: ['Half Moon Bay'],
        sightseeing: ["Nelson’s Dockyard"],
        food: ['St. John’s market'],
        water: ['Stingray City snorkel'],
        tour: ['Catamaran cruise'],
      },
      attractionMeta: {
        'Half Moon Bay': {
          lat: 17.05,
          lon: -61.68,
          kind: 'beach',
          image: 'https://example.com/bay.jpg',
          description: 'Southeast coast beach with reefs.',
        },
        "Nelson’s Dockyard": {
          lat: 17.007,
          lon: -61.764,
          kind: 'dockyard',
          image: 'https://example.com/dock.jpg',
          description: 'UNESCO naval dockyard in English Harbour.',
        },
        'St. John’s market': { lat: 17.12, lon: -61.85, kind: 'food', description: 'Local produce and street food.' },
        'Stingray City snorkel': { lat: 17.1, lon: -61.85, kind: 'water', description: 'Snorkel with rays.' },
        'Catamaran cruise': { lat: 17.01, lon: -61.77, kind: 'tour', description: 'Coastal sailing tour.' },
      },
    },
    { weights: { beach: 50, sightseeing: 30, city: 20 } },
  );
  assert.ok(cards.some((c) => c.image));
  assert.ok(cards.some((c) => /UNESCO|reef|snorkel|sail|street food/i.test(c.description)));
  const byCat = filterCardsByCategory(cards, 'food');
  assert.ok(byCat.length >= 1);
  const water = filterCardsByCategory(cards, 'water');
  assert.ok(water.length >= 1);
  const tours = filterCardsByCategory(cards, 'tour');
  assert.ok(tours.length >= 1);
  assert.ok(filterCardsByCategory(cards, 'tours').length >= 1, 'tours alias chip');
  const filtered = filterCardsByWeights(cards, { beach: 80, hiking: 0, city: 0, sightseeing: 0 });
  assert.ok(filtered.every((c) => c.category === 'beach' || c.category === 'water'));
  // "Barrington" must not become nightlife via substring "bar"
  assert.equal(normalizeCategory('Fort Barrington'), 'sight');
  assert.equal(normalizeCategory("Dan's Bar & Grill"), 'nightlife');
  console.log('ok: 300m dedupe, explore photos/descriptions, weight+chip filters');
}

{
  // findCuratedMatch must not map Antigua Guatemala → Big Bend / other seeds via prefix
  // (Antigua curated seed removed — ensure Big Bend isn't matched either)
  assert.equal(findCuratedMatchForTest('Antigua Guatemala'), null);
  assert.ok(findCuratedMatchForTest('Big Bend National Park'));
  console.log('ok: curated match rejects Antigua Guatemala prefix collision');
}

{
  const { seedPlacesWithinDrive } = await import('./nearby.js');
  const within6 = seedPlacesWithinDrive(DEFAULT_HOME, 6);
  assert.ok(within6.length >= 3, `expected nearby TX seeds within 6h, got ${within6.map((d) => d.name)}`);
  assert.ok(within6.every((d) => withinMaxDriveHours(d, DEFAULT_HOME, 6)));
  assert.ok(!within6.some((d) => /big bend/i.test(d.name)), 'Big Bend must not appear at 6h from Katy');
  const within14 = seedPlacesWithinDrive(DEFAULT_HOME, 14);
  assert.ok(within14.some((d) => /big bend/i.test(d.name)));
  console.log('ok: drive seed discovery within max hours', within6.map((d) => d.name).slice(0, 6));
}

console.log('all drive-explore tests passed');
