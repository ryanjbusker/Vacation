/**
 * Enrichment cache + AI-independent stopsHash.
 * Run: node planner/server/enrich-cache.test.mjs
 */
import assert from 'node:assert/strict';
import {
  enrichCacheKey,
  readEnrichCache,
  writeEnrichCache,
  clearEnrichMemoryCache,
  stopsHash,
} from './enrichCache.js';
import { buildItinerary } from '../src/lib/scoring.js';
import { DESTINATIONS } from '../src/data/destinations.js';

clearEnrichMemoryCache();

const dest = { name: 'Antigua', qid: 'Q3090', id: 'live-antigua' };
const key = enrichCacheKey(dest);
assert.match(key, /^enrich:v2:/);

const payload = {
  destination: { ...dest, routes: [{ name: 'Boggy Peak (Mt Obama)', distanceMi: 3.2 }] },
  features: { trails: [{ name: 'Boggy Peak (Mt Obama)' }], attractions: ["Nelson's Dockyard"] },
};

await writeEnrichCache(dest, payload);
const hit = await readEnrichCache(dest);
assert.equal(hit.status, 'hit');
assert.equal(hit.value.destination.name, 'Antigua');
assert.ok(hit.value.features.trails.length >= 1);

clearEnrichMemoryCache();
const miss = await readEnrichCache({ name: 'Nowhereville-xyz', id: 'nowhere-xyz' });
assert.equal(miss.status, 'miss');

const bb = DESTINATIONS.find((d) => d.id === 'big-bend');
const prefs = {
  nights: 4,
  budget: 2800,
  weights: { hiking: 40, sightseeing: 30, outdoors: 20, city: 10, backpacking: 0, beach: 0 },
};
const planA = buildItinerary(bb, prefs);
const planB = buildItinerary(bb, prefs);
const hashA = stopsHash(planA);
const hashB = stopsHash(planB);
assert.equal(hashA, hashB, 'deterministic plan must hash identically');
assert.match(hashA, /^s[0-9a-f]+$/);

// AI on/off must not change the pre-polish stop set (same deterministic builder).
const withAiFlag = stopsHash(buildItinerary(bb, { ...prefs, debug: 1 }));
const withoutAiFlag = stopsHash(buildItinerary(bb, { ...prefs }));
assert.equal(withAiFlag, withoutAiFlag);

console.log('ok: enrich cache + stopsHash', { key, hashA });
console.log('all enrich-cache tests passed');
