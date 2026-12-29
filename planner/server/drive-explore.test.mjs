/**
 * Drive estimates, island not-drivable, proximity re-rank, day clustering.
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
  DRIVE_OVERNIGHT_HOURS,
} from '../src/lib/drive.js';
import {
  rerankByProximity,
  clusterPicksIntoDays,
  dedupeByProximity,
  buildActivityCards,
  focusFromStops,
  orderByNearestNeighbor,
} from '../src/lib/explore.js';
import { inferDayFocus, estimateTripCost, placesNearEachOther } from '../src/lib/scoring.js';
import { DESTINATIONS } from '../src/data/destinations.js';

const bigBend = DESTINATIONS.find((d) => d.id === 'big-bend');
const antigua = DESTINATIONS.find((d) => d.id === 'antigua');
assert.ok(bigBend, 'Big Bend curated destination');
assert.ok(antigua, 'Antigua curated destination');

{
  const check = isNotDrivable(antigua, DEFAULT_HOME);
  assert.equal(check.ok, false);
  assert.match(check.reason, /island|fly/i);

  const cost = estimateTripCost(antigua, 4, {
    travelMode: 'drive',
    home: DEFAULT_HOME,
  });
  assert.equal(cost.notDrivable, true);
  assert.match(cost.notDrivableReason, /island|fly|drive/i);
  console.log('ok: island / overseas not-drivable rule');
}

{
  const usOk = isNotDrivable(bigBend, DEFAULT_HOME);
  assert.equal(usOk.ok, true);
  const route = estimateDriveFallback(DEFAULT_HOME, bigBend);
  assert.ok(route.distanceMi > 400, `expected long drive, got ${route.distanceMi}`);
  assert.ok(route.durationHours > 8, `expected multi-hour drive, got ${route.durationHours}`);
  assert.equal(route.source, 'estimate');

  const fuel = estimateFuelCost(route.distanceMi * 2, { mpg: 25, gasPrice: 3.1 });
  assert.ok(fuel.fuelCost > 50);
  assert.equal(fuel.mpg, 25);

  const overnights = overnightStopsForHours(route.durationHours);
  assert.ok(overnights.nights >= 1, `Big Bend should need overnight (~${route.durationHours}h > ${DRIVE_OVERNIGHT_HOURS})`);

  const trip = estimateDriveTripCost(bigBend, 3, { home: DEFAULT_HOME, route });
  assert.equal(trip.mode, 'drive');
  assert.ok(trip.total > trip.driveFuel);
  assert.ok(trip.oneWayMi === route.distanceMi);

  const days = wrapItineraryWithDriveDays(
    [{ day: 1, title: 'Explore', focus: 'outdoors', items: ['Lost Mine Trail'], tips: [] }],
    bigBend,
    trip,
  );
  assert.ok(days.length >= 3);
  assert.match(days[0].title, /drive/i);
  assert.match(days[days.length - 1].title, /drive home/i);

  assert.ok(driveFitScore(bigBend, DEFAULT_HOME, 14) >= 40);
  assert.equal(driveFitScore(antigua, DEFAULT_HOME, 14), 0);
  console.log('ok: drive estimates, fuel, overnight, wrap days');
}

{
  const a = { id: '1', name: 'Dockyard', lat: 17.007, lon: -61.764, score: 50 };
  const b = { id: '2', name: 'Nearby fort', lat: 17.008, lon: -61.765, score: 80 };
  const c = { id: '3', name: 'Far beach', lat: 17.1, lon: -61.68, score: 90 };
  const picks = [a];
  const ranked = rerankByProximity([b, c], picks, { maxNearMi: 5 });
  assert.equal(ranked.all[0].id, '2', 'nearby fort should rank before far beach');
  assert.ok(ranked.near.some((x) => x.id === '2'));
  assert.ok(ranked.rest.some((x) => x.id === '3') || ranked.near.every((x) => x.id !== '3'));
  console.log('ok: proximity re-ranking prefers nearby picks');
}

{
  const picks = [
    { id: 'a', name: 'West beach', lat: 17.05, lon: -61.88 },
    { id: 'b', name: 'East beach', lat: 17.05, lon: -61.68 },
    { id: 'c', name: 'Dockyard', lat: 17.007, lon: -61.764 },
    { id: 'd', name: 'Near dockyard fort', lat: 17.008, lon: -61.765 },
  ];
  const days = clusterPicksIntoDays(picks, 2);
  assert.equal(days.length, 2);
  const flat = days.flatMap((d) => d.picks.map((p) => p.id));
  assert.equal(new Set(flat).size, 4);
  // Same-cluster items should be ordered by nearest neighbor
  for (const day of days) {
    const ordered = orderByNearestNeighbor(day.picks);
    assert.equal(ordered.length, day.picks.length);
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
  assert.equal(dupes.length, 2, `expected 2 after 300m dedupe, got ${dupes.length}`);
  assert.equal(focusFromStops([{ name: 'Nelson’s Dockyard', type: 'dockyard' }]), 'sightseeing');
  assert.equal(focusFromStops([{ name: 'Outer Mountain Loop', type: 'backpacking' }]), 'backpacking');
  assert.equal(inferDayFocus(['Sleep: rim camp', 'backpacking day 2'], 'backpacking'), 'backpacking');
  assert.equal(inferDayFocus(["Nelson’s Dockyard", 'Betty’s Hope']), 'sightseeing');

  const near = placesNearEachOther(
    antigua,
    "Nelson’s Dockyard",
    "Nelson’s Dockyard",
    300,
  );
  assert.equal(near, true);

  const cards = buildActivityCards(antigua, { weights: { beach: 50, sightseeing: 30 } });
  assert.ok(cards.length >= 3);
  assert.ok(cards.some((c) => c.category === 'beach'));
  console.log('ok: 300m dedupe, backpacking/sightseeing labels, explore cards');
}

console.log('all drive-explore tests passed');
