#!/usr/bin/env node
/**
 * Prewarm destination enrichment cache for popular places.
 *
 * Usage:
 *   node scripts/prewarm.mjs
 *   node scripts/prewarm.mjs --base https://deploy-preview-XX--site.netlify.app
 *   PREWARM_BASE=https://… node scripts/prewarm.mjs
 *
 * Writes enrich payloads via the live itinerary endpoint (server fills Blobs).
 * Safe to run as a Netlify scheduled function or cron.
 */
import { DESTINATIONS } from '../planner/src/data/destinations.js';

const BASE =
  process.env.PREWARM_BASE ||
  process.argv.find((a) => a.startsWith('--base='))?.slice('--base='.length) ||
  process.argv[process.argv.indexOf('--base') + 1] ||
  'http://127.0.0.1:8888';

const POPULAR = [
  { name: 'Antigua', region: 'Antigua and Barbuda', kind: 'city', lat: 17.085, lon: -61.8 },
  { name: 'Big Bend National Park', id: 'big-bend' },
  { name: 'Glacier National Park', id: 'glacier' },
  { name: 'Yosemite National Park', id: 'yosemite' },
];

function resolveDest(entry) {
  if (entry.id) {
    const curated = DESTINATIONS.find((d) => d.id === entry.id);
    if (curated) return curated;
  }
  return entry;
}

async function warmOne(dest) {
  const body = {
    destination: {
      name: dest.name,
      region: dest.region || '',
      country: dest.country || '',
      kind: dest.kind || 'park',
      lat: dest.lat,
      lon: dest.lon,
      qid: dest.qid || null,
      id: dest.id || null,
    },
    prefs: {
      nights: 4,
      budget: 4000,
      weights: { hiking: 35, sightseeing: 25, outdoors: 20, city: 10, backpacking: 0, beach: 10 },
      debug: 1,
    },
  };
  const url = `${BASE.replace(/\/$/, '')}/.netlify/functions/itinerary?debug=1`;
  const started = Date.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const ms = Date.now() - started;
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const diag = json?.aiDiagnostics || {};
  return {
    name: dest.name,
    ok: res.ok,
    status: res.status,
    ms,
    enrichCache: diag.enrichCache ?? null,
    enrichMs: diag.enrichMs ?? null,
    stopsHash: diag.stopsHash ?? null,
    elapsedMs: json?.elapsedMs ?? ms,
  };
}

async function main() {
  console.log(`Prewarming against ${BASE}`);
  const results = [];
  for (const entry of POPULAR) {
    const dest = resolveDest(entry);
    try {
      const row = await warmOne(dest);
      results.push(row);
      console.log(
        `${row.ok ? '✓' : '✗'} ${row.name}: ${row.elapsedMs}ms enrichCache=${row.enrichCache} stopsHash=${row.stopsHash}`,
      );
    } catch (err) {
      results.push({ name: dest.name, ok: false, error: String(err?.message || err) });
      console.error(`✗ ${dest.name}:`, err?.message || err);
    }
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    console.error(`Prewarm finished with ${failed.length} failure(s)`);
    process.exitCode = 1;
  } else {
    console.log('Prewarm complete');
  }
}

main();
