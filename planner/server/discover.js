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
  searchPlaceSuggestions,
  resolvePlaceCandidate,
  foldPlace,
  USER_AGENT,
} from './wikidata.js';
import {
  gatherPlaceFeatures,
  buildGroundedRoutes,
  buildGroundedIdeas,
} from './trails.js';
import {
  buildItinerary,
  suggestPrefsForDestination,
  defaultPrefs,
  attachMapStops,
  isHardHike,
} from '../src/lib/scoring.js';
import { knownPlacePoints } from './classicRoutes.js';
import { groqChatJson, getAiStatus, resolveGroqModelCandidates, pickBestGroqModel } from './groq.js';

export { getAiStatus };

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
    placePoints: features.points || {},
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
    placePoints: features.points || {},
    },
    noVerifiedBackpacking,
    noVerifiedRouteNote: note,
  };

  return { destination: enriched, features, noVerifiedBackpacking };
}

function buildAiFacts(dest, prefs, baseItinerary, features) {
  const usesTrek = baseItinerary.some((d) => d.segment);
  const bpRoute = usesTrek ? (dest.routes || []).find((r) => r.activity === 'backpacking') : null;
  const weights = normalizeWeights(prefs.weights || {});
  const orderedFocus = Object.entries(weights)
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, w]) => ({ focus: k, weightPct: Math.round(w) }));
  return {
    destination: dest.name,
    region: dest.region,
    nights: prefs.nights,
    dayCount: baseItinerary.length,
    /** User-set interest weights — day focus MUST follow these, not a generic park profile. */
    userWeights: weights,
    orderedFocus,
    transport: dest.transportBlurb || features?.transport || null,
    backpackingRoute: bpRoute
      ? {
          name: bpRoute.name,
          segments: (bpRoute.segments || []).map((s) => ({
            title: s.title,
            start: s.start,
            end: s.end,
            distanceMi: s.distanceMi,
            elevationFt: s.elevationFt,
            sleep: s.sleep,
          })),
          distanceMi: bpRoute.distanceMi,
          elevationFt: bpRoute.elevationFt,
        }
      : null,
    dayHikes: (dest.routes || [])
      .filter((r) => r.activity === 'hiking')
      .slice(0, 6)
      .map((r) => ({ name: r.name, distanceMi: r.distanceMi, elevationFt: r.elevationFt })),
    attractions: [...new Set(dest.itineraryIdeas?.sightseeing || features?.attractions || [])].slice(0, 24),
    ideasByFocus: Object.fromEntries(
      orderedFocus.map(({ focus }) => [focus, (dest.itineraryIdeas?.[focus] || []).slice(0, 12)]),
    ),
    dayThemes: dest.dayThemes || features?.themes || null,
    draft: baseItinerary.map((d) => ({
      day: d.day,
      title: d.title,
      focus: d.focus,
      pacing: d.pacing || 'normal',
      items: (d.items || []).slice(0, 5),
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
}

function itinerarySystemPrompt(dayCount) {
  return `You compose the final day-by-day vacation itinerary from retrieved facts only.
Rules:
- Honor userWeights / orderedFocus: heavy hiking or backpacking → trail days; heavy city or sightseeing → museums, neighborhoods, culture; heavy outdoors → scenic/nature days that are not necessarily long hikes.
- Keep each draft day's focus exactly; fill that day with ideasByFocus items for that focus.
- Keep each draft day's pacing. On rest, travel, and light days do not add long hikes. Schedule at most one day hike per day and never two hard hikes (≥10 mi) on consecutive days.
- Use ONLY place names, trails, camps, and attractions present in the facts for THIS destination.
- Do not invent Camp 1/Camp 2 or landmarks outside the lists.
- Never borrow trails from another park (e.g. do not use Yosemite's Mist Trail / Glacier Point when the destination is Glacier National Park).
- Each attraction may appear on at most one day.
- For city/sightseeing-weighted trips, give each day a distinct theme/neighborhood title.
- For backpacking days that include a segment, keep start/end/sleep/distance/elevation from that segment; you may improve titles and tips.
- Transport tips: at most 1 short line using the provided transport blurb (airport IATA + drive/shuttle).
- Return ONLY valid JSON (no markdown): { "days": [ { "day":1, "title":"", "focus":"", "items":[""], "tips":[""] } ] }
- The "days" array MUST have exactly ${dayCount} entries (day 1..${dayCount}).`;
}

function mergeAiDays(parsed, baseItinerary, dest = {}) {
  const hikes = (dest.routes || []).filter((r) => r.activity === 'hiking' && r.name);
  const hikesIn = (items) => {
    const text = (items || []).join(' ').toLowerCase();
    return hikes.filter((h) => text.includes(String(h.name).toLowerCase()));
  };
  if (!Array.isArray(parsed?.days) || !parsed.days.length) {
    return { itinerary: null, error: 'groq_missing_days_array' };
  }

  const daysIn = parsed.days.slice(0, baseItinerary.length);
  while (daysIn.length < baseItinerary.length) {
    const i = daysIn.length;
    daysIn.push({
      day: i + 1,
      title: baseItinerary[i]?.title,
      focus: baseItinerary[i]?.focus,
      items: baseItinerary[i]?.items,
      tips: baseItinerary[i]?.tips,
    });
  }

  const itinerary = daysIn.map((d, i) => {
    const base = baseItinerary[i];
    let items = Array.isArray(d.items) && d.items.length ? d.items : base?.items;
    let title = d.title || base?.title;
    // Enforce pacing: the AI may reword, but may not add hikes the plan ruled out.
    if (!base?.segment) {
      const allowed = new Set(hikesIn(base?.items).map((h) => h.name));
      if (base?.route) allowed.add(base.route.name);
      const extra = hikesIn(items).filter((h) => !allowed.has(h.name));
      const restricted = ['rest', 'travel', 'light'].includes(base?.pacing);
      const offFocus = base?.focus === 'city' || base?.focus === 'sightseeing';
      if (extra.length && (restricted || offFocus || extra.some((h) => isHardHike(h)) || hikesIn(items).length > 1)) {
        items = base.items;
        title = base.title;
      }
    }
    const { stops, ...rest } = base || {};
    return {
      ...rest,
      title,
      items,
      tips: Array.isArray(d.tips) ? d.tips : base?.tips,
      day: i + 1,
      segment: base?.segment || null,
      route: base?.route || null,
      routeMeta: base?.routeMeta || null,
      focus: base?.focus || d.focus || 'sightseeing',
    };
  });

  const notes = [];
  if (parsed.days.length !== baseItinerary.length) {
    notes.push(`day_count_adjusted (${parsed.days.length}→${baseItinerary.length})`);
  }
  return { itinerary, error: notes.length ? notes.join('; ') : null };
}

/**
 * When GROQ_API_KEY or OPENAI_API_KEY is set, AI does final itinerary composition
 * from the retrieved, cleaned facts (routes, segments, attractions, transport).
 *
 * Returns { itinerary, error, model }. error is a safe public reason (never includes secrets).
 */
export async function maybeAiEnrichItinerary(dest, prefs, baseItinerary, features = null) {
  const key = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) return { itinerary: null, error: null, model: null };

  const useGroq = Boolean(process.env.GROQ_API_KEY);
  const aiTimeoutMs = Number(process.env.AI_TIMEOUT_MS) || 12000;
  const facts = buildAiFacts(dest, prefs, baseItinerary, features);
  const messages = [
    { role: 'system', content: itinerarySystemPrompt(baseItinerary.length) },
    { role: 'user', content: JSON.stringify(facts) },
  ];

  if (useGroq) {
    const result = await groqChatJson({ messages, timeoutMs: aiTimeoutMs });
    if (!result.ok) {
      return { itinerary: null, error: result.error, model: result.model };
    }
    const merged = mergeAiDays(result.parsed, baseItinerary, dest);
    const notes = [result.note, merged.error].filter(Boolean);
    return {
      itinerary: merged.itinerary,
      error: notes.length ? notes.join('; ') : null,
      model: result.model,
    };
  }

  // OpenAI path (optional)
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), aiTimeoutMs);
  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        response_format: { type: 'json_object' },
        messages,
      }),
      signal: ctrl.signal,
    });
    const rawText = await res.text();
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errJson = JSON.parse(rawText);
        const msg = errJson?.error?.message || errJson?.message;
        if (msg) detail = `HTTP ${res.status}: ${String(msg).slice(0, 160)}`;
      } catch {
        if (rawText) detail = `HTTP ${res.status}: ${rawText.slice(0, 120)}`;
      }
      return { itinerary: null, error: `openai_request_failed (${model}): ${detail}`, model };
    }
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return { itinerary: null, error: 'openai_response_not_json', model };
    }
    const text = data.choices?.[0]?.message?.content || '';
    if (!text) return { itinerary: null, error: 'openai_empty_content', model };
    let parsed;
    try {
      parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim());
    } catch {
      return { itinerary: null, error: 'openai_content_json_parse_failed', model };
    }
    const merged = mergeAiDays(parsed, baseItinerary, dest);
    return { itinerary: merged.itinerary, error: merged.error, model };
  } catch (err) {
    const reason =
      err?.name === 'AbortError'
        ? `openai_timeout (${aiTimeoutMs}ms)`
        : `openai_exception: ${String(err.message || err).slice(0, 160)}`;
    return { itinerary: null, error: reason, model };
  } finally {
    clearTimeout(timer);
  }
}

export async function buildGroundedItinerary(destination, prefs = {}) {
  const safePrefs = defaultPrefs(destination, prefs);
  const nights = safePrefs.nights;
  const started = Date.now();
  let dest = destination;
  let features = null;

  if (dest?.live) {
    // Cap enrichment so Groq still has budget inside Netlify's ~26–30s limit.
    const enrich = enrichDestinationWithTrails(dest, nights);
    let timer;
    const timed = await Promise.race([
      enrich.then((v) => ({ ok: true, v })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false }), 10000); }),
    ]);
    clearTimeout(timer);
    if (timed.ok) {
      dest = timed.v.destination;
      features = timed.v.features;
    } else {
      console.warn('enrichDestinationWithTrails timed out; using destination as-is');
    }
  }

  if (!dest.placePoints) {
    const points = knownPlacePoints(dest.name, dest);
    if (Object.keys(points).length) dest = { ...dest, placePoints: points };
  }
  const base = buildItinerary(dest, safePrefs);
  const itinerary = [...base];
  if (dest.noVerifiedRouteNote && itinerary[0]) {
    itinerary[0] = {
      ...itinerary[0],
      tips: [dest.noVerifiedRouteNote, ...(itinerary[0].tips || [])],
    };
  }

  const remainingMs = Math.max(3000, 20000 - (Date.now() - started));
  const prevTimeout = process.env.AI_TIMEOUT_MS;
  if (!prevTimeout) process.env.AI_TIMEOUT_MS = String(Math.min(12000, remainingMs));

  const wantsTrek = (safePrefs.weights.backpacking || 0) >= 15;
  const routeNote = wantsTrek ? dest.noVerifiedRouteNote || null : null;
  if (!wantsTrek && dest.noVerifiedRouteNote && itinerary[0]) {
    itinerary[0] = { ...itinerary[0], tips: (itinerary[0].tips || []).filter((x) => x !== dest.noVerifiedRouteNote) };
  }

  const aiResult = await maybeAiEnrichItinerary(dest, safePrefs, itinerary, features);
  if (!prevTimeout) delete process.env.AI_TIMEOUT_MS;

  const aiDays = aiResult?.itinerary || null;
  const aiUsed = Boolean(aiDays);
  // Surface failure reasons only when AI did not compose; never include secrets.
  const aiError = aiUsed ? null : aiResult?.error || null;

  let aiModel = aiResult?.model || null;
  if (!aiModel && process.env.GROQ_API_KEY) {
    try {
      const { candidates, available } = await resolveGroqModelCandidates();
      aiModel = pickBestGroqModel(candidates, available);
    } catch {
      aiModel = process.env.GROQ_MODEL || null;
    }
  } else if (!aiModel && process.env.OPENAI_API_KEY) {
    aiModel = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  }

  return {
    destination: dest,
    itinerary: aiDays ? attachMapStops(dest, aiDays) : itinerary,
    aiUsed,
    aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
    aiError,
    aiModel,
    noVerifiedRouteNote: routeNote,
    elapsedMs: Date.now() - started,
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

const CURATED_STOP = new Set([
  'national',
  'park',
  'the',
  'and',
  'of',
  'de',
  'del',
  'la',
  'el',
  'san',
  'santa',
  'mount',
  'mountain',
  'mountains',
  'city',
  'coast',
]);

function findCuratedMatch(queryOrTitle) {
  const q = String(queryOrTitle || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!q) return null;

  const scored = CURATED.map((d) => {
    const name = d.name.toLowerCase();
    const region = String(d.region || '').toLowerCase();
    let score = 0;
    if (name === q) score = 100;
    else if (name.startsWith(q) || q.startsWith(name)) score = 90;
    else if (name.includes(q) || q.includes(name)) score = 80;
    else {
      const tokens = q.split(' ').filter((t) => t.length > 2 && !CURATED_STOP.has(t));
      if (!tokens.length) return { dest: d, score: 0 };
      const hits = tokens.filter((t) => name.includes(t)).length;
      // Require at least one distinctive token hit (not only "national"/"park")
      if (hits === tokens.length && hits >= 1) score = 75;
      else if (hits >= 1) score = 50 + hits * 10;
      // Region-only hits are not enough to claim a curated match
      if (!hits && tokens.some((t) => region.includes(t))) score = 20;
    }
    return { dest: d, score };
  })
    .filter((x) => x.score >= 70)
    .sort((a, b) => b.score - a.score);

  return scored[0]?.dest || null;
}

/**
 * POST /api/lookup
 * - { query, suggestOnly: true } → { suggestions }
 * - { query } | { wikiTitle } → { destination, suggested, meta } (discover-shaped destination)
 */
export async function handleLookupRequest(body = {}) {
  const started = Date.now();
  const query = String(body.query || '').trim();
  const wikiTitle = String(body.wikiTitle || '').trim();
  const nights = Math.max(1, Math.min(14, Number(body.nights) || 4));
  const suggestOnly = Boolean(body.suggestOnly);

  if (!query && !wikiTitle) {
    return { error: 'Missing query', suggestions: [], destinations: [] };
  }

  if (suggestOnly || (query && !wikiTitle && query.length < 3 && !body.resolve)) {
    const suggestions = await searchPlaceSuggestions(query || wikiTitle, {
      limit: 5,
      timeoutMs: 8000,
    });
    // Also surface curated name hits at the top (still cap at 5 place results)
    const curatedHits = CURATED.filter((d) =>
      d.name.toLowerCase().includes((query || '').toLowerCase()),
    )
      .slice(0, 3)
      .map((d) => ({
        title: d.name,
        wikiTitle: d.name,
        description: d.short || d.region,
        kind: d.kind || (d.scores?.city >= 70 ? 'city' : 'park'),
        curatedId: d.id,
      }));

    const merged = [];
    const seen = new Set();
    for (const s of [...curatedHits, ...suggestions]) {
      const key = foldPlace(s.wikiTitle || s.title || '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(s);
    }

    return {
      suggestions: merged.slice(0, 5),
      meta: { elapsedMs: Date.now() - started, mode: 'suggest' },
    };
  }

  // Prefer curated when the typed name clearly matches a seed place
  const curated = CURATED.find((d) => d.id === body.curatedId) || findCuratedMatch(wikiTitle || query);
  let destination = null;

  if (curated && (body.curatedId === curated.id || !wikiTitle || curated.name.toLowerCase().includes(wikiTitle.toLowerCase().split(',')[0]) || wikiTitle.toLowerCase().includes(curated.name.toLowerCase().split(',')[0]))) {
    destination = { ...curated, live: false, source: 'curated' };
  }

  if (!destination) {
    const candidate = await resolvePlaceCandidate({
      query: wikiTitle ? undefined : query,
      wikiTitle: wikiTitle || undefined,
      qid: body.qid || null,
      kind: body.kind || null,
    });
    if (!candidate) {
      return {
        error: 'No matching place found',
        suggestions: await searchPlaceSuggestions(query || wikiTitle, { limit: 5, timeoutMs: 8000 }),
        destinations: [],
        meta: { elapsedMs: Date.now() - started },
      };
    }
    destination = await mapCandidateToDestination(candidate);
    if (!destination) {
      return {
        error: 'Could not enrich that place',
        suggestions: [],
        destinations: [],
        meta: { elapsedMs: Date.now() - started },
      };
    }
  }

  const suggested = suggestPrefsForDestination(destination, nights, body.homeAirport || 'IAH');

  return {
    destination,
    destinations: [destination],
    suggested,
    meta: {
      elapsedMs: Date.now() - started,
      source: destination.source || (destination.live ? 'live' : 'curated'),
      aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
    },
  };
}
