/**
 * Explore chips: resort once, counts, hide empty.
 * Run: node planner/src/lib/explore.test.mjs
 */
import assert from 'node:assert/strict';
import {
  EXPLORE_CATEGORIES,
  buildActivityCards,
  countCardsByExploreCategory,
  exploreChipModel,
  filterCardsByCategory,
} from './explore.js';
import { buildResortActivityCards } from './stayAmenities.js';

assert.ok(!EXPLORE_CATEGORIES.some((c) => c.id === 'resort'), 'resort must not live in EXPLORE_CATEGORIES');

const dest = {
  name: 'Antigua',
  attractionMeta: {
    'Half Moon Bay': { kind: 'beach', lat: 17.05, lon: -61.68 },
    "Nelson's Dockyard": { kind: 'sight', lat: 17.007, lon: -61.764 },
    'Stingray City Antigua': { kind: 'tour', lat: 17.09, lon: -61.72 },
    'Catamaran cruise around Antigua': { kind: 'tour', lat: 17.02, lon: -61.78 },
    'Rainforest zipline canopy tour': { kind: 'tour', lat: 17.05, lon: -61.82 },
    "Cecilia's High Point": { kind: 'food', lat: 17.08, lon: -61.85 },
    'Papa Zouk': { kind: 'food', lat: 17.12, lon: -61.85 },
    'Abracadabra nightclub': { kind: 'nightlife', lat: 17.01, lon: -61.76 },
    'Jolly Harbour Marina': { kind: 'water', lat: 17.07, lon: -61.89 },
    'Boggy Peak (Mt Obama)': { kind: 'trail', lat: 17.04, lon: -61.83 },
  },
};

const activity = buildActivityCards(dest, { filterByWeights: false });
const hotel = {
  name: 'Galley Bay Resort & Spa',
  allInclusive: true,
  area: 'Five Islands',
};
const resort = buildResortActivityCards(hotel);
assert.ok(resort.length > 0, 'resort amenities expected');

const allCards = [...resort, ...activity];
const counts = countCardsByExploreCategory(allCards, { includeResort: true });
const resortRows = counts.filter((c) => c.id === 'resort');
assert.equal(resortRows.length, 1, 'At your resort chip exactly once');
assert.ok(resortRows[0].count > 0);

const tourCount = counts.find((c) => c.id === 'tour')?.count || 0;
assert.ok(tourCount >= 3, `expected tours, got ${tourCount}`);
assert.ok((counts.find((c) => c.id === 'food')?.count || 0) >= 2);
assert.ok((counts.find((c) => c.id === 'nightlife')?.count || 0) >= 1);
assert.ok((counts.find((c) => c.id === 'water')?.count || 0) >= 1);

const chips = exploreChipModel(allCards, { includeResort: true, hideEmpty: true });
assert.equal(chips.filter((c) => c.id === 'resort').length, 1);
assert.ok(chips.every((c) => c.id === 'all' || c.count > 0), 'empty categories hidden');
assert.ok(chips.every((c) => /\(\d+\)$/.test(c.label)), 'labels show counts');
assert.match(chips.find((c) => c.id === 'tour').label, /Tours \(\d+\)/);

// Empty category stays hidden
const beachOnly = [{ id: '1', name: 'Half Moon Bay', category: 'beach' }];
const thin = exploreChipModel(beachOnly, { includeResort: false, hideEmpty: true });
assert.ok(!thin.some((c) => c.id === 'tour'));
assert.ok(!thin.some((c) => c.id === 'resort'));
assert.equal(filterCardsByCategory(beachOnly, 'tour').length, 0);

console.log(
  'ok: explore chips',
  Object.fromEntries(counts.map((c) => [c.id, c.count])),
);
console.log('all explore tests passed');
