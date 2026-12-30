#!/usr/bin/env node
/**
 * Smoke-test AI polish against Gray's Antigua settings.
 *
 * Usage:
 *   GROQ_API_KEY=... node scripts/ai-smoke.mjs [N]
 *
 * Calls buildGroundedItinerary directly (same path as the Netlify handler).
 * Prints polishKept, discardReason, aiMs, totalMs, and stop lists before/after.
 */
import { buildGroundedItinerary, maybeAiEnrichItinerary } from '../planner/server/discover.js';
import { buildItinerary, defaultPrefs, attachMapStops } from '../planner/src/lib/scoring.js';
import { attachPolishIds } from '../planner/server/aiPolish.js';
import { DESTINATIONS } from '../planner/src/data/destinations.js';

const N = Math.max(1, Math.min(20, Number(process.argv[2]) || 3));

const GRAY_WEIGHTS = {
  sightseeing: 29,
  hiking: 29,
  outdoors: 5,
  city: 14,
  backpacking: 0,
  beach: 24,
};

function findAntigua() {
  return (
    DESTINATIONS.find((d) => /antigua/i.test(d.name) && !/guatemala/i.test(d.name)) || {
      id: 'antigua',
      name: 'Antigua',
      region: 'Caribbean',
      lat: 17.0608,
      lon: -61.7964,
      kind: 'island',
      tags: ['beach', 'sightseeing'],
    }
  );
}

function stopList(itinerary) {
  return (itinerary || []).map((d) => ({
    day: d.day,
    title: d.title,
    focus: d.focus,
    items: (d.items || []).slice(0, 4),
  }));
}

async function oneRun(i, dest) {
  const prefs = {
    ...defaultPrefs(dest, {
      nights: 5,
      budget: 8000,
      occasion: 'honeymoon',
      weights: GRAY_WEIGHTS,
    }),
    debug: true,
  };

  // Build deterministic base first so we can show before/after polish.
  const base = attachPolishIds(buildItinerary(dest, prefs));
  const before = stopList(base);

  const aiStarted = Date.now();
  const polish = await maybeAiEnrichItinerary(dest, prefs, base, null);
  const aiMs = polish.aiMs ?? Date.now() - aiStarted;

  // Full grounded path (enrichment + polish) for totalMs / production-like timing.
  const full = await buildGroundedItinerary(dest, prefs);
  const after = stopList(full.itinerary);
  const diag = full.aiDiagnostics || {
    aiAttempted: polish.aiAttempted,
    aiMs,
    polishKept: polish.polishKept,
    discardReason: polish.discardReason,
    totalMs: full.elapsedMs,
  };

  console.log(`\n=== run ${i + 1}/${N} ===`);
  console.log(
    JSON.stringify(
      {
        polishKept: diag.polishKept,
        discardReason: diag.discardReason,
        aiMs: diag.aiMs,
        totalMs: diag.totalMs,
        aiAttempted: diag.aiAttempted,
        fullPathAiUsed: full.aiUsed,
      },
      null,
      2,
    ),
  );
  console.log('stops before polish:');
  console.log(JSON.stringify(before, null, 2));
  console.log('stops after polish (grounded result):');
  console.log(JSON.stringify(after, null, 2));
  // Also show the direct polish delta when kept
  if (polish.polishKept && polish.itinerary) {
    console.log('direct polish stops:');
    console.log(JSON.stringify(stopList(attachMapStops(dest, polish.itinerary)), null, 2));
  }

  return diag;
}

async function main() {
  if (!process.env.GROQ_API_KEY && !process.env.OPENAI_API_KEY) {
    console.error('GROQ_API_KEY (or OPENAI_API_KEY) is required');
    process.exit(1);
  }
  const dest = findAntigua();
  console.log(`AI smoke: ${dest.name}, N=${N}, honeymoon 5 nights $8000`);
  console.log(`weights: ${JSON.stringify(GRAY_WEIGHTS)}`);
  const results = [];
  for (let i = 0; i < N; i++) {
    results.push(await oneRun(i, dest));
  }
  console.log('\n=== summary ===');
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    console.log(
      `run ${i + 1}: polishKept=${r.polishKept} discardReason=${r.discardReason} aiMs=${r.aiMs} totalMs=${r.totalMs}`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
