/**
 * Scheduled / on-demand prewarm for popular destination enrich cache.
 * Configure in Netlify UI as a scheduled function (e.g. daily) or invoke via POST.
 *
 * Local: node scripts/prewarm.mjs --base http://127.0.0.1:8888
 */
import { DESTINATIONS } from '../../planner/src/data/destinations.js';
import { buildGroundedItinerary } from '../../planner/server/discover.js';
import { clearEnrichMemoryCache } from '../../planner/server/enrichCache.js';

const POPULAR = [
  { name: 'Antigua', region: 'Antigua and Barbuda', kind: 'city', lat: 17.085, lon: -61.8 },
  { id: 'big-bend' },
  { id: 'glacier' },
  { id: 'yosemite' },
];

function resolveDest(entry) {
  if (entry.id) return DESTINATIONS.find((d) => d.id === entry.id) || entry;
  return entry;
}

export async function handler(event) {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' };
  }
  const results = [];
  for (const entry of POPULAR) {
    const dest = resolveDest(entry);
    const started = Date.now();
    try {
      clearEnrichMemoryCache();
      const payload = await buildGroundedItinerary(dest, {
        nights: 4,
        budget: 4000,
        weights: { hiking: 35, sightseeing: 25, outdoors: 20, city: 10, backpacking: 0, beach: 10 },
        debug: true,
      });
      results.push({
        name: dest.name,
        ok: true,
        elapsedMs: payload.elapsedMs ?? Date.now() - started,
        enrichCache: payload.aiDiagnostics?.enrichCache ?? null,
        stopsHash: payload.aiDiagnostics?.stopsHash ?? null,
        attractionMeta: Object.keys(payload.destination?.attractionMeta || {}).length,
      });
    } catch (err) {
      results.push({ name: dest?.name || entry.id, ok: false, error: String(err?.message || err) });
    }
  }
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ prewarmed: results }),
  };
}
