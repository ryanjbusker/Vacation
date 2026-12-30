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
  placesNearEachOther,
} from '../src/lib/scoring.js';
import { knownPlacePoints } from './classicRoutes.js';
import {
  groqChatJson,
  getAiStatus,
  resolveGroqModelCandidates,
  pickBestGroqModel,
  slimFactsPayload,
  simplifiedItinerarySystemPrompt,
} from './groq.js';
import { isVisitablePoi, inferFocusFromItems, filterVisitableNames } from './poiFilter.js';
import { needsInterIslandTransfer } from './airports.js';
import { placeCanonicalKey, placesAreSame } from '../src/lib/placeNames.js';
import { discoverDriveCandidates } from './nearby.js';
import { DEFAULT_HOME, withinMaxDriveHours } from '../src/lib/drive.js';
import { dedupeByProximity } from '../src/lib/explore.js';
import { enrichAttractionMedia } from './poiMedia.js';
import { resolveArrivalAirport } from './airports.js';
import { enrichDestinationLodging } from './lodging.js';
import { applyLodgingRates } from '../src/lib/lodging.js';
import { applyBudgetTargetStays } from '../src/lib/scoring.js';
import { resolveStayAmenities } from '../src/lib/stayAmenities.js';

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
export async function enrichDestinationWithTrails(dest, nights = 4, prefs = {}) {
  // Curated seeds still get trails/POIs (classic corridors + OSM) so Explore isn't empty.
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

  // Build meta from attraction list if attractionMeta is sparse
  let rawMeta = { ...(features.attractionMeta || {}) };
  for (const a of features.attractions || []) {
    const name = typeof a === 'string' ? a : a?.name;
    if (!name) continue;
    if (!rawMeta[name]) {
      rawMeta[name] = typeof a === 'string' ? { name } : { ...a };
    }
  }
  // Fold hiking routes / trail features into Explore Trails (classic corridors included).
  for (const t of features.trails || []) {
    if (!t?.name || rawMeta[t.name]) continue;
    rawMeta[t.name] = {
      name: t.name,
      kind: 'trail',
      lat: t.lat ?? null,
      lon: t.lon ?? null,
      description:
        t.distanceMi != null ? `Hiking route ~${t.distanceMi} mi.` : `Trail near ${dest.name}.`,
      source: t.source || 'trail',
    };
  }
  for (const route of grounded.routes || []) {
    if (route?.name && !rawMeta[route.name] && /trail|hike|loop|path/i.test(route.name)) {
      rawMeta[route.name] = {
        name: route.name,
        kind: 'trail',
        description: route.summary || route.name,
        source: 'route',
      };
    }
    for (const stop of route.stops || []) {
      if (!stop?.name || rawMeta[stop.name]) continue;
      if (!/trail|hike|peak|pass|overlook|lookout|camp/i.test(`${stop.name} ${stop.type || ''}`)) continue;
      rawMeta[stop.name] = {
        name: stop.name,
        kind: stop.type === 'trailhead' ? 'trail' : 'trail',
        lat: stop.lat ?? null,
        lon: stop.lon ?? null,
        description: stop.tip || `Stop on ${route.name || 'trail'}`,
        source: 'route',
      };
    }
  }
  const attractionMeta = await enrichAttractionMedia(rawMeta, {
    placeName: dest.name,
    points: features.points || {},
  });

  let enriched = {
    ...dest,
    routes: grounded.routes,
    itineraryIdeas: ideas.itineraryIdeas,
    dayThemes: ideas.dayThemes || null,
    placePoints: features.points || {},
    attractionMeta,
    highlights: ideas.highlights.length ? ideas.highlights : dest.highlights,
    transportBlurb: grounded.transportIn,
    trailhead: grounded.trailhead,
    arrivalAirport: features.arrivalAirport || null,
    ferryTips: ideas.ferryTips || [],
    featuresSummary: {
      trailCount: features.trails.length,
      campCount: features.camps.length,
      attractionCount: features.attractions.length,
      beachCount: Object.values(attractionMeta).filter((v) => v?.kind === 'beach').length,
      trailNames: features.trails.slice(0, 12).map((t) => t.name),
      attractionNames: features.attractions.slice(0, 12),
      dayThemes: ideas.dayThemes || null,
      placePoints: features.points || {},
      arrivalAirport: features.arrivalAirport || null,
      attractionMeta,
    },
    noVerifiedBackpacking,
    noVerifiedRouteNote: note,
  };

  try {
    enriched = await enrichDestinationLodging(enriched, { ...prefs, nights });
  } catch (err) {
    console.warn('lodging enrich failed', err.message);
    enriched = applyLodgingRates(enriched, { budget: prefs.budget, nights });
  }

  return { destination: enriched, features: { ...features, attractionMeta }, noVerifiedBackpacking };
}

function buildAiFacts(dest, prefs, baseItinerary, features) {
  const usesTrek = baseItinerary.some((d) => d.segment);
  const bpRoute = usesTrek ? (dest.routes || []).find((r) => r.activity === 'backpacking') : null;
  const weights = normalizeWeights(prefs.weights || {});
  const orderedFocus = Object.entries(weights)
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, w]) => ({ focus: k, weightPct: Math.round(w) }));
  const allowedPlaces = filterVisitableNames([
    ...(dest.itineraryIdeas?.sightseeing || []),
    ...(dest.itineraryIdeas?.outdoors || []),
    ...(dest.itineraryIdeas?.beach || []),
    ...(dest.itineraryIdeas?.city || []),
    ...(dest.itineraryIdeas?.hiking || []),
    ...(features?.attractions || []),
    ...(dest.routes || []).map((r) => r.name),
  ]);
  const stay = prefs.selectedHotel || dest.defaultHotel || null;
  const amenitiesPack = stay ? resolveStayAmenities(stay) : null;
  return {
    destination: dest.name,
    region: dest.region,
    nights: prefs.nights,
    dayCount: baseItinerary.length,
    occasion: prefs.occasion || null,
    budget: Number(prefs.budget) || null,
    resortBalance: prefs.resortBalance || 'balanced',
    selectedStay: stay
      ? {
          name: stay.name,
          area: stay.area || null,
          tier: stay.tier || null,
          nightly: stay.nightly || null,
          allInclusive: Boolean(stay.allInclusive),
          kind: amenitiesPack?.kind || null,
          amenities: (amenitiesPack?.amenities || []).slice(0, 10).map((a) => a.label),
          restaurants: amenitiesPack?.restaurants || [],
          sourceUrl: amenitiesPack?.sourceUrl || null,
        }
      : null,
    /** User-set interest weights — day focus MUST follow these, not a generic park profile. */
    userWeights: weights,
    orderedFocus,
    transport: dest.transportBlurb || features?.transport || null,
    arrivalAirport: dest.arrivalAirport || features?.arrivalAirport || null,
    ferryTips: dest.ferryTips || [],
    allowedPlaces: allowedPlaces.slice(0, 40),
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
    attractions: allowedPlaces.slice(0, 24),
    ideasByFocus: Object.fromEntries(
      orderedFocus.map(({ focus }) => [focus, (dest.itineraryIdeas?.[focus] || []).slice(0, 12)]),
    ),
    dayThemes: dest.dayThemes || features?.themes || null,
    draft: baseItinerary.map((d) => ({
      day: d.day,
      title: d.title,
      focus: d.focus,
      pacing: d.pacing || 'normal',
      resortDay: Boolean(d.resortDay),
      items: (d.items || []).slice(0, 6),
      blocks: d.blocks
        ? {
            morning: (d.blocks.morning || []).slice(0, 2),
            afternoon: (d.blocks.afternoon || []).slice(0, 2),
            evening: (d.blocks.evening || []).slice(0, 2),
          }
        : null,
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

function itinerarySystemPrompt(dayCount, occasion = null) {
  // Keep occasion guidance short and ASCII-only — long romantic prose often breaks
  // Groq json_object validation ("Failed to validate JSON" / failed_generation).
  const occasionLine =
    occasion === 'honeymoon'
      ? '- Occasion: honeymoon. Prefer unhurried beach or sunset stops and one nice dinner tip. Keep tips short.'
      : occasion === 'family'
        ? '- Occasion: family. Prefer easy shared stops and short transfers. Keep tips short.'
        : occasion === 'adventure'
          ? '- Occasion: adventure. Prefer active outdoor stops from the lists. Keep tips short.'
          : occasion === 'friends'
            ? '- Occasion: friends. Mix social evenings with beaches or viewpoints from the lists. Keep tips short.'
            : '';
  return `You compose the final day-by-day vacation itinerary from retrieved facts only.
Rules:
- Honor userWeights / orderedFocus: heavy hiking or backpacking -> trail days; heavy city or sightseeing -> museums and neighborhoods; heavy outdoors -> scenic nature days; heavy beach -> beaches, snorkel/reef, sunset spots — but keep must-see anchors (e.g. Nelson's Dockyard + Shirley Heights on Antigua) unless sightseeing weight is near zero.
- Structure EVERY day into Morning / Afternoon / Evening blocks. Each block has 1-2 concrete stops with short durationHours and optional travelNote from the stay.
- Arrival day (day 1): empty or minimal morning; afternoon check-in + light activity (IAH to ANU lands mid-afternoon); evening dinner or sunset.
- Departure day (last): morning light activity; afternoon transfer/depart; empty evening.
- Resort days: full day on property — morning water sports or beach, afternoon spa/cabana/pool, evening named resort restaurant or beach dinner. Do not replace resort draft days with sightseeing.
- Excursion balance: with selectedStay + resortBalance balanced and ~5 nights, aim for about 3 off-property excursion days and at most 2 resort days. more_resort adds resort time; more_explore reduces it.
- Evening plans need real named restaurants or experiences near the stay (from selectedStay.restaurants or allowedPlaces) — never generic "find dinner".
- Set each day's focus to match its blocks (dockyard/fort -> sightseeing, beach day -> beach, resort day -> resort).
- Keep each draft day's pacing. On rest, travel, and light days do not add long hikes. At most one day hike per day; never two hard hikes (>=10 mi) on consecutive days.
- Use ONLY place names from allowedPlaces / attractions / dayHikes / ideasByFocus / draft items / selectedStay.amenities. Never invent Wikipedia topics, people, sports teams, political offices, pandemics, or Tourism-in-X articles.
- Do not invent Camp 1/Camp 2 or landmarks outside the lists.
- Never borrow trails from another park.
- Each place at most once across the whole trip (treat aliases as the same place, e.g. Nelson's Dockyard = Antigua Naval Dockyard; Half Moon Bay = Half Moon Bay Beach).
- For backpacking days with a segment, keep start/end/sleep/distance from that segment; you may improve titles and tips.
- Transport tips: at most 1 short line from transport / arrivalAirport. Never invent a drive from a mainland hub (JFK, LHR) to an island.
- When selectedStay is present, assume the traveler is based at that hotel/resort (name + area). Weave one short arrival or return tip that references it; do not invent other hotels.
- Off-property days should note that excursions start from the selected stay; prefer nearby places when the draft already lists them.
- If selectedStay.allInclusive, do not invent separate restaurant-budget tips — meals are included.
${occasionLine}
- Output MUST be valid JSON only (no markdown fences, no trailing commentary). Use plain ASCII in strings.
- Schema: {"days":[{"day":1,"title":"","focus":"","blocks":{"morning":[{"text":"","durationHours":2,"travelNote":""}],"afternoon":[{"text":"","durationHours":2,"travelNote":""}],"evening":[{"text":"","durationHours":2,"travelNote":""}]},"items":[""],"tips":[""]}]}
- Always include both blocks and a flat items array (items = concatenated block texts) for compatibility.
- The days array MUST have exactly ${dayCount} entries (day 1..${dayCount}).`;
}

function buildAllowedPlaceKeys(dest = {}) {
  const names = [
    ...(dest.routes || []).map((r) => r.name),
    ...Object.values(dest.itineraryIdeas || {}).flat(),
    ...(dest.highlights || []),
  ];
  return new Set(
    filterVisitableNames(names)
      .map((n) =>
        String(n)
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^\p{L}\p{N}]+/gu, ''),
      )
      .filter(Boolean),
  );
}

function itemLooksAllowed(item, allowedKeys) {
  const raw = String(item || '').trim();
  if (!raw) return false;
  // Logistics / tips lines are fine
  if (/^(getting|trailhead|fly into|take a|ferry|sleep:|shower|repack|settle|reserve|confirm|build buffer)/i.test(raw)) {
    return true;
  }
  if (!isVisitablePoi(raw) && !/\bmi\b|ft gain|sleep:|→/i.test(raw)) {
    // Whole item is a non-visitable Wikipedia title
    if (/^[A-Z][^.]{2,80}$/.test(raw) && !/\d+\s*mi/.test(raw)) return false;
  }
  const key = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
  if (!allowedKeys.size) return isVisitablePoi(raw) || /\bmi\b|→|sleep:/i.test(raw);
  if ([...allowedKeys].some((a) => a.length >= 4 && (key.includes(a) || a.includes(key)))) return true;
  // Allow descriptive lines that mention an allowed place
  return false;
}

function mergeAiDays(parsed, baseItinerary, dest = {}) {
  const hikes = (dest.routes || []).filter((r) => r.activity === 'hiking' && r.name);
  const hikesIn = (items) => {
    const text = (items || []).join(' ').toLowerCase();
    return hikes.filter((h) => text.includes(String(h.name).toLowerCase()));
  };
  const allowedKeys = buildAllowedPlaceKeys(dest);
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

  const usedPlaces = new Set();
  const usedNames = new Set();
  const itinerary = daysIn.map((d, i) => {
    const base = baseItinerary[i];
    let items = Array.isArray(d.items) && d.items.length ? d.items : base?.items;
    let title = d.title || base?.title;
    // Drop non-visitable / off-list AI inventions (people, pandemics, "Tourism in X", …)
    if (!base?.segment && Array.isArray(items)) {
      const filtered = items.filter((it) => itemLooksAllowed(it, allowedKeys));
      const rejected = items.length - filtered.length;
      if (rejected > 0 && filtered.length < Math.max(1, Math.ceil(items.length / 2))) {
        items = base.items;
        title = base.title;
      } else if (rejected > 0) {
        items = filtered.length ? filtered : base.items;
      }
    }
    // Enforce pacing: the AI may reword, but may not add hikes the plan ruled out.
    if (!base?.segment) {
      const allowed = new Set(hikesIn(base?.items).map((h) => h.name));
      if (base?.route) allowed.add(base.route.name);
      const extra = hikesIn(items).filter((h) => !allowed.has(h.name));
      const restricted = ['rest', 'travel', 'light'].includes(base?.pacing);
      const offFocus = base?.focus === 'city' || base?.focus === 'sightseeing' || base?.focus === 'beach';
      if (extra.length && (restricted || offFocus || extra.some((h) => isHardHike(h)) || hikesIn(items).length > 1)) {
        items = base.items;
        title = base.title;
      }
    }
    // Dedupe places already used on earlier days (aliases + ~300 m proximity).
    if (!base?.segment && Array.isArray(items)) {
      items = items.filter((it) => {
        if (/^(getting|trailhead|fly into|take a|ferry|sleep:|shower|repack|settle)/i.test(it)) return true;
        const key = placeCanonicalKey(it);
        if (!key || key.length < 4) return true;
        if ([...usedPlaces].some((u) => placesAreSame(u, it) || u === key)) return false;
        if (
          [...usedNames].some((u) => placesNearEachOther(dest, u, it, 300))
        ) {
          return false;
        }
        usedPlaces.add(key);
        usedNames.add(String(it));
        return true;
      });
      if (!items.length) {
        items = (base?.items || []).filter((it) => {
          const key = placeCanonicalKey(it);
          if (!key || [...usedPlaces].some((u) => placesAreSame(u, it) || u === key)) return false;
          if ([...usedNames].some((u) => placesNearEachOther(dest, u, it, 300))) return false;
          usedPlaces.add(key);
          usedNames.add(String(it));
          return true;
        });
      }
    } else if (base?.segment) {
      for (const part of [base.segment.start, base.segment.end]) {
        const key = placeCanonicalKey(part);
        if (key) usedPlaces.add(key);
      }
    }
    // Island logistics: if a remaining item is on another island, attach ferry tip
    let tips = Array.isArray(d.tips) ? [...d.tips] : [...(base?.tips || [])];
    for (const it of items || []) {
      const ferry = needsInterIslandTransfer(dest.name, it);
      if (ferry.needed && ferry.tip && !tips.some((t) => /ferry|separate island/i.test(t))) {
        tips = [ferry.tip, ...tips].slice(0, 4);
      }
    }
    // Always label the day from its actual stops; keep backpacking when the base day is a trek.
    const focus = inferFocusFromItems(items, base?.focus || d.focus || 'sightseeing');
    // Don't attach hike/trail tips to beach or relax days.
    if (focus === 'beach' || focus === 'relax') {
      tips = tips.filter((t) => !/\b(trail|hike|trek|backpack|permit|elevation|bail-out)\b/i.test(t));
      if (!tips.length) {
        tips = ['Pack reef-safe sunscreen and water shoes.', 'Save late afternoon for a quiet beach or sunset lookout.'];
      }
    }
    const { stops, ...rest } = base || {};
    let blocks = null;
    if (d.blocks && typeof d.blocks === 'object') {
      const norm = (slot) =>
        (Array.isArray(d.blocks[slot]) ? d.blocks[slot] : [])
          .map((e) => {
            if (typeof e === 'string') return { text: e };
            if (e && e.text) {
              return {
                text: String(e.text),
                durationHours: e.durationHours != null ? Number(e.durationHours) : undefined,
                travelNote: e.travelNote ? String(e.travelNote) : undefined,
              };
            }
            return null;
          })
          .filter(Boolean)
          .slice(0, 2);
      blocks = {
        morning: norm('morning'),
        afternoon: norm('afternoon'),
        evening: norm('evening'),
      };
      const fromBlocks = ['morning', 'afternoon', 'evening'].flatMap((s) =>
        blocks[s].map((e) => e.text),
      );
      if (fromBlocks.length) items = fromBlocks;
    } else if (base?.blocks) {
      blocks = base.blocks;
    }
    return {
      ...rest,
      title,
      items,
      blocks: blocks || undefined,
      tips: tips.slice(0, 4),
      day: i + 1,
      segment: base?.segment || null,
      route: base?.route || null,
      routeMeta: base?.routeMeta || null,
      focus,
      resortDay: Boolean(base?.resortDay || focus === 'resort' || d.focus === 'resort'),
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
    { role: 'system', content: itinerarySystemPrompt(baseItinerary.length, prefs.occasion) },
    { role: 'user', content: JSON.stringify(facts) },
  ];
  const simplifiedMessages = [
    { role: 'system', content: simplifiedItinerarySystemPrompt(baseItinerary.length) },
    { role: 'user', content: JSON.stringify(slimFactsPayload(facts)) },
  ];

  if (useGroq) {
    const result = await groqChatJson({
      messages,
      simplifiedMessages,
      timeoutMs: aiTimeoutMs,
    });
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

  // Airport resolve is curated/fast — always race it so Explore/flight tips survive slow OSM.
  const airportPromise = resolveArrivalAirport(dest, { timeoutMs: 5000 }).catch(() => null);

  // Cap enrichment so Groq still has budget inside Netlify's ~26–30s limit.
  // Without AI keys, spend more of the budget on OSM/Wikipedia so Explore cards populate.
  // Curated seeds also run enrichment (classic corridors + OSM) for trails/beaches/stays.
  const hasAi = Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY);
  const enrichBudgetMs = hasAi ? 12000 : 22000;
  const enrich = enrichDestinationWithTrails(dest, nights, safePrefs);
  let timer;
  const timed = await Promise.race([
    enrich.then((v) => ({ ok: true, v })),
    new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false }), enrichBudgetMs); }),
  ]);
  clearTimeout(timer);
  if (timed.ok) {
    dest = timed.v.destination;
    features = timed.v.features;
  } else {
    console.warn('enrichDestinationWithTrails timed out; applying lodging rates only');
    try {
      dest = await enrichDestinationLodging(dest, safePrefs);
    } catch {
      try {
        dest = applyBudgetTargetStays(dest, { ...safePrefs, nights });
      } catch {
        dest = applyLodgingRates(dest, { budget: safePrefs.budget, nights });
      }
    }
  }

  if (!dest.placePoints) {
    const points = knownPlacePoints(dest.name, dest);
    if (Object.keys(points).length) dest = { ...dest, placePoints: points };
  }
  const fastAirport = await airportPromise;
  if (features?.arrivalAirport && !dest.arrivalAirport) {
    dest = { ...dest, arrivalAirport: features.arrivalAirport };
  } else if (fastAirport && !dest.arrivalAirport) {
    dest = { ...dest, arrivalAirport: fastAirport };
  }
  if (features?.transport && !dest.transportBlurb) {
    dest = { ...dest, transportBlurb: features.transport };
  }
  const base = buildItinerary(dest, safePrefs);
  const itinerary = [...base];
  if (dest.noVerifiedRouteNote && itinerary[0]) {
    itinerary[0] = {
      ...itinerary[0],
      tips: [dest.noVerifiedRouteNote, ...(itinerary[0].tips || [])],
    };
  }
  // Ensure arrival tip uses the resolved airport (never a mainland hub for islands).
  if (dest.transportBlurb && itinerary[0]) {
    const tips = itinerary[0].tips || [];
    const hasFly = tips.some((t) => /fly into/i.test(t)) || (itinerary[0].items || []).some((t) => /fly into/i.test(t));
    if (!hasFly) {
      itinerary[0] = {
        ...itinerary[0],
        tips: [dest.transportBlurb, ...tips].slice(0, 4),
      };
    } else {
      // Replace any tip that invents a mainland-hub drive
      itinerary[0] = {
        ...itinerary[0],
        tips: tips
          .map((t) =>
            /fly into\s+(jfk|ewr|lhr|lgw|atl)\b/i.test(t) || /drive.*(jfk|from (new york|houston|london))/i.test(t)
              ? dest.transportBlurb
              : t,
          )
          .slice(0, 4),
      };
    }
  }
  // Honeymoon / beach: nudge arrival tip toward relaxed pacing
  if (safePrefs.occasion === 'honeymoon' && itinerary[0]) {
    itinerary[0] = {
      ...itinerary[0],
      tips: [
        'Honeymoon pacing: keep the first afternoon light — beach or resort time after you land.',
        ...(itinerary[0].tips || []),
      ].slice(0, 4),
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
  const travelMode = prefs.travelMode || 'fly';
  const home = prefs.home?.lat != null ? prefs.home : DEFAULT_HOME;
  const maxDriveHours = Math.max(3, Math.min(24, Number(prefs.maxDriveHours) || 12));

  // Drive mode: prioritize nearby reachable destinations and hard-filter by hours.
  if (travelMode === 'drive') {
    const nearby = await discoverDriveCandidates(home, {
      maxDriveHours,
      region: region === 'INTL' ? 'ANY' : region || 'US',
    });
    let destinations = nearby.destinations.filter((d) => withinMaxDriveHours(d, home, maxDriveHours));
    destinations = dedupeByName(destinations);
    // Also apply proximity dedupe on destination centers (~300m collapses near-duplicates)
    destinations = dedupeByProximity(destinations, { thresholdM: 300 });
    return {
      destinations,
      meta: {
        liveCount: destinations.filter((d) => d.live).length,
        curatedCount: destinations.filter((d) => !d.live).length,
        total: destinations.length,
        region,
        travelMode: 'drive',
        maxDriveHours,
        homeLabel: home.label,
        elapsedMs: Date.now() - started,
        sources: ['nearby-wikidata', 'curated-nearby', 'osrm-estimate'],
        aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
        errors,
        userAgent: USER_AGENT,
        ...(nearby.meta || {}),
      },
    };
  }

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

  // Either mode: blend nearby driveable places into the pool
  let nearbyDests = [];
  if (travelMode === 'either') {
    try {
      const nearby = await discoverDriveCandidates(home, { maxDriveHours, region: 'US' });
      nearbyDests = nearby.destinations || [];
    } catch (e) {
      errors.push(`nearby: ${e.message}`);
    }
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

  let merged = dedupeByName([...nearbyDests, ...live, ...curated]);
  if (travelMode === 'either') {
    // Soft preference only — keep non-drivable for fly alternative
    merged = merged;
  }

  return {
    destinations: merged,
    meta: {
      liveCount: live.length,
      curatedCount: curated.length,
      nearbyCount: nearbyDests.length,
      total: merged.length,
      region,
      travelMode,
      maxDriveHours,
      elapsedMs: Date.now() - started,
      sources: ['wikidata', 'wikipedia', 'openstreetmap', 'wikivoyage', 'curated-fallback', 'nearby'],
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
    travelMode: body.travelMode || 'fly',
    home: body.home || DEFAULT_HOME,
    maxDriveHours: Number(body.maxDriveHours) || 12,
    homeAirport: body.homeAirport || 'IAH',
    mpg: body.mpg,
    gasPrice: body.gasPrice,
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

export function findCuratedMatchForTest(queryOrTitle) {
  return findCuratedMatch(queryOrTitle);
}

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
    else if (name.startsWith(q)) score = 90;
    // Do NOT treat q.startsWith(name) as a match — "antigua guatemala" must not
    // latch onto a shorter curated "Antigua" (or similar prefix collisions).
    else if (q.length >= name.length + 2 && q.startsWith(`${name} `)) score = 0;
    else if (name.includes(q) && q.length >= 4) score = 80;
    else {
      const tokens = q.split(' ').filter((t) => t.length > 2 && !CURATED_STOP.has(t));
      if (!tokens.length) return { dest: d, score: 0 };
      const nameTokens = name.split(' ').filter((t) => t.length > 2 && !CURATED_STOP.has(t));
      // Every distinctive query token must appear in the curated name
      const hits = tokens.filter((t) => name.includes(t)).length;
      if (hits === tokens.length && hits >= 1 && tokens.length >= nameTokens.length) score = 75;
      else if (hits >= 2 && hits === tokens.length) score = 72;
      else if (hits >= 1) score = 40 + hits * 8;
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

  const wikiNorm = (wikiTitle || query).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const curatedName = curated?.name?.toLowerCase() || '';
  const curatedExact =
    curated &&
    (body.curatedId === curated.id ||
      curatedName === wikiNorm ||
      curated.id === String(body.curatedId || '').toLowerCase());
  if (curatedExact) {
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

  // Proximity-dedupe known points on lookup destinations (~300 m)
  if (destination.placePoints && typeof destination.placePoints === 'object') {
    const listed = Object.entries(destination.placePoints).map(([name, p]) => ({ name, ...p }));
    const unique = dedupeByProximity(listed, { thresholdM: 300 });
    destination = {
      ...destination,
      placePoints: Object.fromEntries(unique.map((p) => [p.name, { lat: p.lat, lon: p.lon, type: p.type || p.kind }])),
    };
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
