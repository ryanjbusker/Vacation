/**
 * Destination discovery orchestrator.
 * Merges live Wikidata/Wikipedia results with the curated seed set.
 */

import { DESTINATIONS as CURATED } from '../src/data/destinations.js';
import {
  discoverParks,
  discoverHeritage,
  cityCandidates,
  parkSeedCandidates,
  mapCandidateToDestination,
  buildDynamicContent,
  USER_AGENT,
} from './wikidata.js';

function normalizeWeights(weights = {}) {
  const entries = Object.entries(weights);
  const sum = entries.reduce((a, [, v]) => a + Number(v || 0), 0);
  if (sum <= 0) return Object.fromEntries(entries.map(([k]) => [k, 100 / Math.max(entries.length, 1)]));
  return Object.fromEntries(entries.map(([k, v]) => [k, (Number(v) / sum) * 100]));
}

function wants(weights, key, threshold = 20) {
  return (weights[key] || 0) >= threshold;
}

async function mapWithLimit(items, limit, fn) {
  const out = [];
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      try {
        const mapped = await fn(item);
        if (mapped) out.push(mapped);
      } catch (err) {
        console.warn('map failed', err.message);
      }
    }
  });
  await Promise.all(workers);
  return out;
}

function dedupeByName(destinations) {
  const seen = new Set();
  const out = [];
  for (const d of destinations) {
    const key = (d.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/**
 * Optional AI itinerary polish (Groq or OpenAI-compatible).
 * Never required — returns null when no key is configured.
 */
export async function maybeAiEnrichItinerary(dest, prefs, baseItinerary) {
  const key = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) return null;

  const useGroq = Boolean(process.env.GROQ_API_KEY);
  const endpoint = useGroq
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : 'https://api.openai.com/v1/chat/completions';
  const model = useGroq
    ? process.env.GROQ_MODEL || 'llama-3.1-8b-instant'
    : process.env.OPENAI_MODEL || 'gpt-4o-mini';

  const prompt = {
    model,
    temperature: 0.4,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content:
          'You refine vacation day plans for REAL places only. Do not invent landmarks that do not exist. Prefer adjusting wording and pacing of the provided draft. Return JSON { "days": [ { "day":1, "title":"", "items":[""], "tips":[""] } ] }.',
      },
      {
        role: 'user',
        content: JSON.stringify({
          destination: {
            name: dest.name,
            region: dest.region,
            wikiUrl: dest.wikiUrl,
            extract: (dest.extract || dest.short || '').slice(0, 800),
          },
          prefs,
          draft: baseItinerary,
        }),
      },
    ],
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(prompt),
    });
    if (!res.ok) throw new Error(`AI HTTP ${res.status}`);
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || '';
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed.days)) return null;
    return parsed.days.map((d, i) => ({
      ...baseItinerary[i],
      ...d,
      day: i + 1,
      // Keep structured route/segment data from the grounded draft
      segment: baseItinerary[i]?.segment || null,
      route: baseItinerary[i]?.route || null,
      routeMeta: baseItinerary[i]?.routeMeta || null,
      focus: baseItinerary[i]?.focus || d.focus || 'sightseeing',
    }));
  } catch (err) {
    console.warn('AI enrich skipped', err.message);
    return null;
  }
}

export async function discoverDestinations(prefs = {}) {
  const region = prefs.region || 'ANY';
  const nights = Math.max(1, Number(prefs.nights) || 4);
  const weights = normalizeWeights(prefs.weights || {});
  const started = Date.now();
  const errors = [];

  const tasks = [];
  const outdoorsy =
    wants(weights, 'outdoors') ||
    wants(weights, 'hiking') ||
    wants(weights, 'backpacking') ||
    wants(weights, 'sightseeing', 35);

  if (outdoorsy || wants(weights, 'backpacking', 15)) {
    tasks.push(
      discoverParks({ region, limit: 16 }).catch((e) => {
        errors.push(`parks: ${e.message}`);
        return [];
      }),
    );
  }
  // Heritage SPARQL can be slow — only when sightseeing is a clear priority
  if (wants(weights, 'sightseeing', 30) && !wants(weights, 'backpacking', 40)) {
    tasks.push(
      discoverHeritage({ region, limit: 8 }).catch((e) => {
        errors.push(`heritage: ${e.message}`);
        return [];
      }),
    );
  }

  const settled = await Promise.all(tasks);
  let candidates = settled.flat();

  // Always blend reliable Wikipedia park seeds so results stay recognizable
  if (outdoorsy || wants(weights, 'backpacking', 15) || !candidates.length) {
    candidates = parkSeedCandidates({ region }).concat(candidates);
  }

  if (wants(weights, 'city', 15) || wants(weights, 'sightseeing', 25)) {
    const cities = cityCandidates({ region });
    // Prefer enriching cities first when city weight is high
    candidates = wants(weights, 'city', 30) ? cities.concat(candidates) : candidates.concat(cities);
  }

  // Always include a few parks so outdoors searches stay rich even if SPARQL is slow/empty
  if (!candidates.length) {
    candidates = parkSeedCandidates({ region }).concat(
      await discoverParks({ region: region === 'ANY' ? 'US' : region, limit: 12 }).catch(() => []),
    );
  }

  // Prefer seed titles first (reliable photos), then Wikidata hits
  candidates = candidates.filter((c) => c.wikiTitle || c.name);
  candidates.sort((a, b) => Number(b.source === 'seed') - Number(a.source === 'seed'));

  // Cap enrichment work for latency
  const enrichCap = 24;
  const toEnrich = [];
  const seenTitles = new Set();
  for (const c of candidates) {
    const key = (c.wikiTitle || c.name || '').toLowerCase();
    if (!key || seenTitles.has(key)) continue;
    seenTitles.add(key);
    toEnrich.push(c);
    if (toEnrich.length >= enrichCap) break;
  }

  const live = await mapWithLimit(toEnrich, 5, async (c) => {
    const dest = await mapCandidateToDestination(c);
    if (!dest) return null;
    // Rebuild routes using actual trip nights
    const content = buildDynamicContent(dest, nights);
    Object.assign(dest, content);
    // Region filter hard
    if (region === 'US' && dest.country !== 'US') return null;
    if (region === 'INTL' && dest.country !== 'INTL') return null;
    return dest;
  });

  // Curated seed/fallback (already rich routes)
  const curated = CURATED.filter((d) => {
    if (region === 'US' && d.country !== 'US') return false;
    if (region === 'INTL' && d.country !== 'INTL') return false;
    return true;
  }).map((d) => ({ ...d, live: false, source: 'curated' }));

  const merged = dedupeByName([...live, ...curated]);

  return {
    destinations: merged,
    meta: {
      liveCount: live.length,
      curatedCount: curated.length,
      total: merged.length,
      region,
      elapsedMs: Date.now() - started,
      sources: ['wikidata', 'wikipedia', 'curated-fallback'],
      aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
      errors,
      userAgent: USER_AGENT,
    },
  };
}

export async function handleDiscoverRequest(body = {}) {
  const prefs = {
    budget: Number(body.budget) || 2500,
    nights: Number(body.nights) || 4,
    region: body.region || 'ANY',
    weights: body.weights || {},
  };
  return discoverDestinations(prefs);
}
