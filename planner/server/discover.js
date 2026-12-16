/**
 * Destination discovery orchestrator.
 * Merges live Wikidata/Wikipedia results with the curated seed set.
 * Itineraries for live places are grounded via OSM + Wikipedia/Wikivoyage.
 */

import { DESTINATIONS as CURATED } from '../src/data/destinations.js';
import {
  discoverParks,
  discoverHeritage,
  cityCandidates,
  parkSeedCandidates,
  mapCandidateToDestination,
  USER_AGENT,
} from './wikidata.js';
import {
  gatherPlaceFeatures,
  buildGroundedRoutes,
  buildGroundedIdeas,
} from './trails.js';
import { buildItinerary } from '../src/lib/scoring.js';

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
 * Attach real OSM/Wikipedia trails & attractions to a destination.
 */
export async function enrichDestinationWithTrails(dest, nights = 4) {
  if (!dest?.live) {
    return {
      destination: dest,
      features: null,
      noVerifiedBackpacking: false,
    };
  }

  const features = await gatherPlaceFeatures(dest);
  const grounded = buildGroundedRoutes(dest, features, nights);
  const ideas = buildGroundedIdeas(dest, features, grounded.routes);

  const noVerifiedBackpacking = !grounded.hasVerifiedBackpacking;
  let note = null;
  if (noVerifiedBackpacking) {
    if (grounded.hasVerifiedDayHikes) {
      note = 'No verified multi-night route found; here are real day hikes from open data.';
    } else if (dest.kind === 'city' || dest.kind === 'heritage') {
      note = features.attractions?.length
        ? null
        : 'Attractions are drawn from Wikivoyage/Wikipedia when available.';
    } else {
      note =
        'No verified multi-night route found in OSM/Wikidata for this place — day plan uses Wikipedia/Wikivoyage attractions when available.';
    }
  }

  const enriched = {
    ...dest,
    routes: grounded.routes,
    itineraryIdeas: ideas.itineraryIdeas,
    dayThemes: ideas.dayThemes || null,
    highlights: ideas.highlights.length ? ideas.highlights : dest.highlights,
    transportBlurb: grounded.transportIn,
    trailhead: grounded.trailhead,
    featuresSummary: {
      trailCount: features.trails.length,
      campCount: features.camps.length,
      attractionCount: features.attractions.length,
      trailNames: features.trails.slice(0, 8).map((t) => t.name),
      attractionNames: features.attractions.slice(0, 8),
      dayThemes: ideas.dayThemes || null,
    },
    noVerifiedBackpacking,
    noVerifiedRouteNote: note,
  };

  return { destination: enriched, features, noVerifiedBackpacking };
}

/**
 * When GROQ_API_KEY or OPENAI_API_KEY is set, AI does final itinerary composition
 * from the retrieved, cleaned facts (routes, segments, attractions, transport).
 */
export async function maybeAiEnrichItinerary(dest, prefs, baseItinerary, features = null) {
  const key = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) return null;

  const useGroq = Boolean(process.env.GROQ_API_KEY);
  const endpoint = useGroq
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : 'https://api.openai.com/v1/chat/completions';
  const model = useGroq
    ? process.env.GROQ_MODEL || 'llama-3.1-8b-instant'
    : process.env.OPENAI_MODEL || 'gpt-4o-mini';

  const bpRoute = (dest.routes || []).find((r) => r.activity === 'backpacking');
  const facts = {
    destination: dest.name,
    region: dest.region,
    nights: prefs.nights,
    dayCount: baseItinerary.length,
    transport: dest.transportBlurb || features?.transport || null,
    backpackingRoute: bpRoute
      ? {
          name: bpRoute.name,
          segments: bpRoute.segments,
          distanceMi: bpRoute.distanceMi,
          elevationFt: bpRoute.elevationFt,
        }
      : null,
    dayHikes: (dest.routes || [])
      .filter((r) => r.activity === 'hiking')
      .map((r) => ({ name: r.name, distanceMi: r.distanceMi, elevationFt: r.elevationFt })),
    attractions: [...new Set(dest.itineraryIdeas?.sightseeing || features?.attractions || [])].slice(0, 20),
    dayThemes: dest.dayThemes || features?.themes || null,
    draft: baseItinerary.map((d) => ({
      day: d.day,
      title: d.title,
      focus: d.focus,
      items: d.items,
      segment: d.segment
        ? {
            start: d.segment.start,
            end: d.segment.end,
            distanceMi: d.segment.distanceMi,
            elevationFt: d.segment.elevationFt,
            sleep: d.segment.sleep,
          }
        : null,
    })),
  };

  const prompt = {
    model,
    temperature: 0.35,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: `You compose the final day-by-day vacation itinerary from retrieved facts only.
Rules:
- Use ONLY place names, trails, camps, and attractions present in the facts.
- Do not invent Camp 1/Camp 2 or landmarks outside the lists.
- Each attraction may appear on at most one day.
- For city trips, give each day a distinct theme/neighborhood title.
- For backpacking days that include a segment, keep start/end/sleep/distance/elevation from that segment; you may improve titles and tips.
- Transport tips: at most 1 short line using the provided transport blurb (airport IATA + drive/shuttle).
- Return JSON: { "days": [ { "day":1, "title":"", "focus":"", "items":[""], "tips":[""] } ] } with exactly the same number of days as the draft.`,
      },
      {
        role: 'user',
        content: JSON.stringify(facts),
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
    if (!Array.isArray(parsed.days) || parsed.days.length !== baseItinerary.length) return null;
    return parsed.days.map((d, i) => ({
      ...baseItinerary[i],
      title: d.title || baseItinerary[i]?.title,
      items: Array.isArray(d.items) && d.items.length ? d.items : baseItinerary[i]?.items,
      tips: Array.isArray(d.tips) ? d.tips : baseItinerary[i]?.tips,
      day: i + 1,
      segment: baseItinerary[i]?.segment || null,
      route: baseItinerary[i]?.route || null,
      routeMeta: baseItinerary[i]?.routeMeta || null,
      focus: d.focus || baseItinerary[i]?.focus || 'sightseeing',
    }));
  } catch (err) {
    console.warn('AI enrich skipped', err.message);
    return null;
  }
}

export async function buildGroundedItinerary(destination, prefs = {}) {
  const nights = Math.max(1, Number(prefs.nights) || 4);
  let dest = destination;
  let features = null;

  if (dest.live) {
    const enriched = await enrichDestinationWithTrails(dest, nights);
    dest = enriched.destination;
    features = enriched.features;
  }

  const base = buildItinerary(dest, prefs);
  // Annotate when we fell back to day hikes only
  if (dest.noVerifiedRouteNote) {
    base.unshift?.(); // no-op guard
  }
  const itinerary = [...base];
  if (dest.noVerifiedRouteNote && itinerary[0]) {
    itinerary[0] = {
      ...itinerary[0],
      tips: [dest.noVerifiedRouteNote, ...(itinerary[0].tips || [])],
    };
  }

  const aiDays = await maybeAiEnrichItinerary(dest, prefs, itinerary, features);
  return {
    destination: dest,
    itinerary: aiDays || itinerary,
    aiUsed: Boolean(aiDays),
    aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
    noVerifiedRouteNote: dest.noVerifiedRouteNote || null,
  };
}

export async function discoverDestinations(prefs = {}) {
  const region = prefs.region || 'ANY';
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

  if (outdoorsy || wants(weights, 'backpacking', 15) || !candidates.length) {
    candidates = parkSeedCandidates({ region }).concat(candidates);
  }

  if (wants(weights, 'city', 15) || wants(weights, 'sightseeing', 25)) {
    const cities = cityCandidates({ region });
    candidates = wants(weights, 'city', 30) ? cities.concat(candidates) : candidates.concat(cities);
  }

  if (!candidates.length) {
    candidates = parkSeedCandidates({ region }).concat(
      await discoverParks({ region: region === 'ANY' ? 'US' : region, limit: 12 }).catch(() => []),
    );
  }

  candidates = candidates.filter((c) => c.wikiTitle || c.name);
  candidates.sort((a, b) => Number(b.source === 'seed') - Number(a.source === 'seed'));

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
    if (region === 'US' && dest.country !== 'US') return null;
    if (region === 'INTL' && dest.country !== 'INTL') return null;
    return dest;
  });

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
      sources: ['wikidata', 'wikipedia', 'openstreetmap', 'wikivoyage', 'curated-fallback'],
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
