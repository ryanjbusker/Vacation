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
  applyBudgetTargetStays,
} from '../src/lib/scoring.js';
import { knownPlacePoints, cityOutdoorGuide } from './classicRoutes.js';
import {
  groqChatJson,
  getAiStatus,
  resolvePolishModel,
  slimFactsPayload,
  factsPayloadChars,
  extractFirstJsonObject,
  GROQ_POLISH_TIMEOUT_MS,
} from './groq.js';
import {
  buildPolishSkeleton,
  polishSystemPrompt,
  compactPolishPlan,
  polishMaxTokens,
  validateAiPolish,
  applyAiPolish,
  attachPolishIds,
  extractCachedRewrites,
  POLISH_PROMPT_VERSION,
} from './aiPolish.js';
import { filterVisitableNames } from './poiFilter.js';
import { discoverDriveCandidates } from './nearby.js';
import { DEFAULT_HOME, withinMaxDriveHours } from '../src/lib/drive.js';
import { dedupeByProximity } from '../src/lib/explore.js';
import { enrichAttractionMedia } from './poiMedia.js';
import { resolveArrivalAirport } from './airports.js';
import { enrichDestinationLodging } from './lodging.js';
import { applyLodgingRates } from '../src/lib/lodging.js';
import { resolveStayAmenities } from '../src/lib/stayAmenities.js';
import {
  readEnrichCache,
  writeEnrichCache,
  stopsHash,
} from './enrichCache.js';
import {
  polishCacheVersion,
  readPolishCache,
  writePolishCache,
} from './polishCache.js';

export { getAiStatus, slimFactsPayload, factsPayloadChars, stopsHash, POLISH_PROMPT_VERSION };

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
  // Features + lodging in parallel — biggest cold-path win without shrinking the stop pool.
  const featureTimeoutMs = Number(prefs.featureTimeoutMs) || 5500;
  const lodgingPromise = enrichDestinationLodging(dest, { ...prefs, nights }).catch((err) => {
    console.warn('lodging enrich failed', err?.message || err);
    return applyLodgingRates(dest, { budget: prefs.budget, nights });
  });

  const features = await gatherPlaceFeatures(dest, { timeoutMs: featureTimeoutMs });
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

  const [attractionMeta, lodgingBase] = await Promise.all([
    enrichAttractionMedia(rawMeta, {
      placeName: dest.name,
      points: features.points || {},
    }),
    lodgingPromise,
  ]);

  // Merge curated day hikes / ideas with live grounded data so parks keep marquee trails
  // (Lost Mine, Window, Highline, etc.) even when OSM returns spur roads or thin coverage.
  const mergeRoutes = (curated = [], live = []) => {
    const out = [];
    const seen = new Set();
    const push = (r) => {
      if (!r?.name) return;
      const key = String(r.name).toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(r);
    };
    for (const r of curated || []) push(r);
    for (const r of live || []) push(r);
    return out;
  };
  const mergeIdeaLists = (a = [], b = []) => {
    const seen = new Set();
    const out = [];
    for (const n of [...(a || []), ...(b || [])]) {
      const s = String(n || '').trim();
      if (!s) continue;
      const key = s.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
    return out;
  };
  const mergedIdeas = { ...(dest.itineraryIdeas || {}) };
  for (const [k, list] of Object.entries(ideas.itineraryIdeas || {})) {
    mergedIdeas[k] = mergeIdeaLists(dest.itineraryIdeas?.[k], list);
  }

  const enriched = {
    ...lodgingBase,
    ...dest,
    // Lodging fields from parallel enrich win over bare dest.
    stayOptions: lodgingBase.stayOptions || dest.stayOptions,
    defaultHotel: lodgingBase.defaultHotel || dest.defaultHotel,
    lodgingNightly: lodgingBase.lodgingNightly ?? dest.lodgingNightly,
    lodgingTiers: lodgingBase.lodgingTiers || dest.lodgingTiers,
    lodgingMarket: lodgingBase.lodgingMarket || dest.lodgingMarket,
    lodgingAllowance: lodgingBase.lodgingAllowance ?? dest.lodgingAllowance,
    lodgingTopOfMarket: lodgingBase.lodgingTopOfMarket ?? dest.lodgingTopOfMarket,
    lodgingAllInclusive: lodgingBase.lodgingAllInclusive ?? dest.lodgingAllInclusive,
    nightlyLodging: lodgingBase.nightlyLodging ?? dest.nightlyLodging,
    nightlyLodgingMin: lodgingBase.nightlyLodgingMin ?? dest.nightlyLodgingMin,
    nightlyLodgingMax: lodgingBase.nightlyLodgingMax ?? dest.nightlyLodgingMax,
    dailyFood: lodgingBase.dailyFood ?? dest.dailyFood,
    routes: mergeRoutes(dest.routes, grounded.routes),
    itineraryIdeas: mergedIdeas,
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

  return { destination: enriched, features: { ...features, attractionMeta }, noVerifiedBackpacking };
}

export function buildAiFacts(dest, prefs, baseItinerary, features) {
  const usesTrek = baseItinerary.some((d) => d.segment);
  const bpRoute = usesTrek ? (dest.routes || []).find((r) => r.activity === 'backpacking') : null;
  const weights = normalizeWeights(prefs.weights || {});
  const orderedFocus = Object.entries(weights)
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, w]) => ({ focus: k, weightPct: Math.round(w) }));
  // Top-N candidates per focus — never dump full OSM/Wikidata catalogs into the prompt
  const topFocus = orderedFocus.slice(0, 3).map((o) => o.focus);
  const focusNames = topFocus.flatMap((f) => (dest.itineraryIdeas?.[f] || []).slice(0, 5));
  const hikeNames = (dest.routes || [])
    .filter((r) => r.activity === 'hiking')
    .slice(0, 5)
    .map((r) => r.name);
  const allowedPlaces = filterVisitableNames([
    ...focusNames,
    ...hikeNames,
    ...(dest.itineraryIdeas?.beach || []).slice(0, 4),
    ...(dest.itineraryIdeas?.sightseeing || []).slice(0, 4),
    ...(features?.attractions || []).slice(0, 8),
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
    /** Weights listed first — the model MUST vary days by these. */
    userWeights: weights,
    orderedFocus,
    selectedStay: stay
      ? {
          name: stay.name,
          area: stay.area || null,
          tier: stay.tier || null,
          nightly: stay.nightly || null,
          allInclusive: Boolean(stay.allInclusive),
          kind: amenitiesPack?.kind || null,
          amenities: (amenitiesPack?.amenities || []).slice(0, 6).map((a) => a.label),
          restaurants: (amenitiesPack?.restaurants || []).slice(0, 3),
        }
      : null,
    transport:
      typeof (dest.transportBlurb || features?.transport) === 'string'
        ? String(dest.transportBlurb || features?.transport).slice(0, 160)
        : null,
    arrivalAirport: dest.arrivalAirport || features?.arrivalAirport
      ? {
          code: (dest.arrivalAirport || features?.arrivalAirport)?.code || null,
          label:
            (dest.arrivalAirport || features?.arrivalAirport)?.label ||
            (dest.arrivalAirport || features?.arrivalAirport)?.name ||
            null,
        }
      : null,
    allowedPlaces: allowedPlaces.slice(0, 18),
    backpackingRoute: bpRoute
      ? {
          name: bpRoute.name,
          segments: (bpRoute.segments || []).slice(0, 6).map((s) => ({
            title: s.title,
            start: s.start,
            end: s.end,
            distanceMi: s.distanceMi,
            sleep: s.sleep,
          })),
        }
      : null,
    dayHikes: (dest.routes || [])
      .filter((r) => r.activity === 'hiking')
      .slice(0, 5)
      .map((r) => ({
        name: r.name,
        distanceMi: r.distanceMi,
        elevationFt: r.elevationFt,
        difficulty: r.difficulty || null,
      })),
    ideasByFocus: Object.fromEntries(
      orderedFocus.slice(0, 4).map(({ focus }) => [focus, (dest.itineraryIdeas?.[focus] || []).slice(0, 5)]),
    ),
    draft: baseItinerary.map((d) => ({
      day: d.day,
      title: d.title,
      focus: d.focus,
      pacing: d.pacing || 'normal',
      resortDay: Boolean(d.resortDay),
      items: (d.items || []).slice(0, 4),
      segment: d.segment
        ? {
            start: d.segment.start,
            end: d.segment.end,
            distanceMi: d.segment.distanceMi,
            sleep: d.segment.sleep,
          }
        : null,
    })),
  };
}

/**
 * Fast deterministic itinerary for handler fallbacks (no AI, minimal enrich).
 */
export async function buildDeterministicFallback(destination, prefs = {}) {
  const safePrefs = defaultPrefs(destination, prefs);
  const nights = safePrefs.nights;
  let dest = { ...destination };
  try {
    dest = applyBudgetTargetStays(dest, { ...safePrefs, nights });
  } catch {
    try {
      dest = applyLodgingRates(dest, { budget: safePrefs.budget, nights });
    } catch {
      /* keep dest */
    }
  }
  if (!dest.placePoints) {
    const points = knownPlacePoints(dest.name, dest);
    if (Object.keys(points).length) dest = { ...dest, placePoints: points };
  }
  const itinerary = attachPolishIds(buildItinerary(dest, safePrefs));
  return {
    destination: dest,
    itinerary: attachMapStops(dest, itinerary),
    aiUsed: false,
    aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
    aiError: null,
    aiModel: process.env.GROQ_API_KEY ? resolvePolishModel() : null,
    noVerifiedRouteNote: null,
  };
}

/** Strip anything that looks like a secret from diagnostic strings. */
function safeDiagReason(err) {
  if (err == null) return null;
  let s = String(err).slice(0, 200);
  s = s.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  s = s.replace(/gsk_[A-Za-z0-9]+/g, '[redacted]');
  s = s.replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]');
  if (process.env.GROQ_API_KEY) s = s.split(process.env.GROQ_API_KEY).join('[redacted]');
  if (process.env.OPENAI_API_KEY) s = s.split(process.env.OPENAI_API_KEY).join('[redacted]');
  return s;
}

/**
 * When GROQ_API_KEY (or OPENAI_API_KEY) is set, AI polishes wording only.
 * Deterministic plan is source of truth — invalid / timed-out / rate-limited
 * output is discarded (itinerary: null) so the caller keeps the base plan.
 * Slot-keyed rewrites merge per day; stop-lock failures drop that day only.
 * Successful wording is cached by stopsHash + prompt/model version.
 *
 * Returns { itinerary, error, model, aiMs, polishKept, discardReason }.
 * error / discardReason are safe (never secrets); callers should not surface
 * them to end users when falling back unless debug is explicitly requested.
 */
export async function maybeAiEnrichItinerary(dest, prefs, baseItinerary, features = null) {
  const daysTotal = Array.isArray(baseItinerary) ? baseItinerary.length : 0;
  const emptyDiag = {
    daysPolished: 0,
    daysTotal,
    rejectedDays: [],
    polishCache: 'miss',
  };
  const key = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) {
    return {
      itinerary: null,
      error: null,
      model: null,
      aiMs: 0,
      polishKept: false,
      discardReason: 'no_api_key',
      aiAttempted: false,
      ...emptyDiag,
    };
  }

  const useGroq = Boolean(process.env.GROQ_API_KEY);
  const envTimeout = Number(process.env.AI_TIMEOUT_MS);
  const aiTimeoutMs = Math.min(
    GROQ_POLISH_TIMEOUT_MS,
    Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : GROQ_POLISH_TIMEOUT_MS,
  );

  const skeleton = buildPolishSkeleton(baseItinerary);
  const planHash = stopsHash(attachPolishIds(baseItinerary));
  const modelForCache = useGroq
    ? resolvePolishModel()
    : process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const cacheVersion = polishCacheVersion(modelForCache);
  const plan = compactPolishPlan(skeleton);
  const promptChars = factsPayloadChars(plan);
  const maxTokens = Number(process.env.AI_MAX_TOKENS) || polishMaxTokens(skeleton);
  const messages = [
    { role: 'system', content: polishSystemPrompt(baseItinerary.length) },
    { role: 'user', content: JSON.stringify({ days: plan }) },
  ];

  const aiStarted = Date.now();
  const finish = (payload) => ({
    daysPolished: 0,
    daysTotal,
    rejectedDays: [],
    polishCache: 'miss',
    ...payload,
    aiMs: Date.now() - aiStarted,
    polishKept: Boolean(payload.itinerary),
    discardReason: payload.itinerary ? null : safeDiagReason(payload.error),
    aiAttempted: true,
  });

  const applyParsed = async (parsed, model, note = null, { skipCacheWrite = false, cacheStatus = 'miss' } = {}) => {
    const check = validateAiPolish(parsed, skeleton);
    if (!check.ok) {
      return finish({
        itinerary: null,
        error: check.error,
        model,
        promptChars,
        polishCache: cacheStatus,
      });
    }
    const applied = applyAiPolish(baseItinerary, parsed);
    if (!applied.appliedDays) {
      return finish({
        itinerary: null,
        error: applied.discarded?.[0] || 'polish_no_valid_days',
        model,
        promptChars,
        daysPolished: 0,
        daysTotal: applied.daysTotal,
        rejectedDays: applied.rejected || [],
        polishCache: cacheStatus,
      });
    }
    let polishCache = cacheStatus;
    if (!skipCacheWrite) {
      const rewrites = extractCachedRewrites(parsed, skeleton);
      if (rewrites.length) {
        // Await Blobs before returning — Netlify may freeze the isolate after the response.
        await writePolishCache(planHash, polishCacheVersion(model || modelForCache), {
          rewrites,
        });
        polishCache = 'miss';
      }
    }
    return finish({
      itinerary: applied.itinerary,
      error: note || null,
      model,
      promptChars,
      daysPolished: applied.appliedDays,
      daysTotal: applied.daysTotal,
      rejectedDays: applied.rejected || [],
      polishCache: skipCacheWrite ? 'hit' : polishCache,
    });
  };

  const serveCachedWording = async (note) => {
    try {
      const cached = await readPolishCache(planHash, cacheVersion);
      if (cached.status === 'hit' && Array.isArray(cached.value?.rewrites)) {
        return applyParsed(
          { rewrites: cached.value.rewrites },
          modelForCache,
          note,
          { skipCacheWrite: true, cacheStatus: 'hit' },
        );
      }
    } catch {
      /* ignore cache errors */
    }
    return null;
  };

  // Warm path: reuse wording for the same stop set + prompt/model version.
  const warm = await serveCachedWording('polish_cache_hit');
  if (warm?.itinerary) return warm;

  if (useGroq) {
    const result = await groqChatJson({
      messages,
      timeoutMs: aiTimeoutMs,
      maxTokens,
    });
    if (!result.ok) {
      const cached = await serveCachedWording(result.error);
      if (cached?.itinerary) return cached;
      return finish({
        itinerary: null,
        error: result.error,
        model: result.model,
        promptChars,
        polishCache: 'miss',
      });
    }
    return applyParsed(result.parsed, result.model, result.note, { cacheStatus: 'miss' });
  }

  // OpenAI path (optional) — same polish contract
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
        temperature: 0.2,
        max_tokens: maxTokens,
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
      const cached = await serveCachedWording(`openai_request_failed (${model}): ${detail}`);
      if (cached?.itinerary) return cached;
      return finish({
        itinerary: null,
        error: `openai_request_failed (${model}): ${detail}`,
        model,
      });
    }
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return finish({ itinerary: null, error: 'openai_response_not_json', model });
    }
    const text = data.choices?.[0]?.message?.content || '';
    if (!text) return finish({ itinerary: null, error: 'openai_empty_content', model });
    const parsed = extractFirstJsonObject(text);
    if (!parsed || typeof parsed !== 'object') {
      return finish({ itinerary: null, error: 'openai_content_json_parse_failed', model });
    }
    return applyParsed(parsed, model);
  } catch (err) {
    const reason =
      err?.name === 'AbortError'
        ? `openai_timeout (${aiTimeoutMs}ms)`
        : `openai_exception: ${String(err.message || err).slice(0, 160)}`;
    const cached = await serveCachedWording(reason);
    if (cached?.itinerary) return cached;
    return finish({ itinerary: null, error: reason, model });
  } finally {
    clearTimeout(timer);
  }
}

/** Same enrich budget with or without AI — stop set must not depend on keys. */
export const ENRICH_BUDGET_MS = 9000;
/** Hard wall so Netlify never 502s; polish is optional and skipped first under pressure. */
export const TOTAL_FUNCTION_BUDGET_MS = 15000;

export async function buildGroundedItinerary(destination, prefs = {}) {
  const safePrefs = defaultPrefs(destination, prefs);
  const nights = safePrefs.nights;
  const started = Date.now();
  let dest = destination;
  let features = null;

  // Only resolve airport when the cached/enriched dest lacks one — avoid a 4s Wikidata wait on warm hits.
  let airportPromise = Promise.resolve(null);

  const hasAi = Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY);
  // Enrichment budget is identical whether AI is on — never shrink the stop pool for polish.
  const enrichBudgetMs = Number(prefs.enrichBudgetMs) || ENRICH_BUDGET_MS;
  let enrichCache = 'miss';
  let enrichMs = 0;
  const enrichStarted = Date.now();

  const applySeedPool = async (baseDest) => {
    let next = baseDest;
    try {
      next = applyBudgetTargetStays(baseDest, { ...safePrefs, nights });
    } catch {
      next = applyLodgingRates(baseDest, { budget: safePrefs.budget, nights });
    }
    const seedFeatures = await gatherPlaceFeatures(baseDest, { timeoutMs: 50 });
    next = {
      ...next,
      placePoints: { ...(next.placePoints || {}), ...(seedFeatures.points || {}) },
      attractionMeta: {
        ...(next.attractionMeta || {}),
        ...(seedFeatures.attractionMeta || {}),
      },
      routes: next.routes?.length
        ? next.routes
        : (seedFeatures.trails || []).map((t) => ({
            name: t.name,
            activity: 'hiking',
            distanceMi: t.distanceMi,
            elevationFt: t.elevationFt,
          })),
      itineraryIdeas: next.itineraryIdeas || {
        beach: (seedFeatures.attractions || []).filter((n) => /\bbeach|bay\b/i.test(n)),
        sightseeing: seedFeatures.attractions || [],
        outdoors: seedFeatures.attractions || [],
        hiking: (seedFeatures.trails || []).map((t) => t.name),
        city: seedFeatures.attractions || [],
        backpacking: [],
      },
      featuresSummary: {
        trailCount: seedFeatures.trails?.length || 0,
        attractionCount: seedFeatures.attractions?.length || 0,
        attractionMeta: seedFeatures.attractionMeta || {},
        placePoints: seedFeatures.points || {},
      },
      arrivalAirport: next.arrivalAirport || seedFeatures.arrivalAirport || null,
    };
    return { destination: next, features: seedFeatures };
  };

  const cached = await readEnrichCache(dest);
  if (cached.status === 'hit' && cached.value?.destination) {
    dest = cached.value.destination;
    features = cached.value.features || null;
    enrichCache = 'hit';
    enrichMs = Date.now() - enrichStarted;
  } else if (cached.status === 'stale' && cached.value?.destination) {
    // Stale-while-revalidate: serve cached stop set now; refresh in background.
    dest = cached.value.destination;
    features = cached.value.features || null;
    enrichCache = 'hit';
    enrichMs = Date.now() - enrichStarted;
    const seed = destination;
    Promise.resolve()
      .then(async () => {
        const fresh = await enrichDestinationWithTrails(seed, nights, safePrefs);
        await writeEnrichCache(seed, {
          destination: fresh.destination,
          features: fresh.features,
        });
      })
      .catch((err) => console.warn('enrich SWR refresh failed', err?.message || err));
  } else {
    const guide = cityOutdoorGuide(destination.name);
    // Race full enrich; if it won't finish under budget, return curated seeds (do not cache
    // the thin seed payload — Netlify often kills post-response work, so the next cold
    // retries full enrich instead of getting stuck on seeds).
    const enrich = enrichDestinationWithTrails(dest, nights, safePrefs);
    let timer;
    const timed = await Promise.race([
      enrich.then((v) => ({ ok: true, v })),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false }), enrichBudgetMs);
      }),
    ]);
    clearTimeout(timer);
    enrichMs = Date.now() - enrichStarted;
    if (timed.ok) {
      dest = timed.v.destination;
      features = timed.v.features;
      enrichCache = 'miss';
      await writeEnrichCache(destination, {
        destination: dest,
        features,
      });
    } else if (guide?.mergeNetwork) {
      enrichCache = 'swr';
      console.warn('enrich timed out; serving seed pool without caching thin payload');
      try {
        const seeded = await applySeedPool(destination);
        dest = seeded.destination;
        features = seeded.features;
      } catch (err) {
        console.warn('seed pool fallback failed', err?.message || err);
        try {
          dest = applyBudgetTargetStays(destination, { ...safePrefs, nights });
        } catch {
          dest = applyLodgingRates(destination, { budget: safePrefs.budget, nights });
        }
      }
      // Best-effort: finish the in-flight enrich into cache if the runtime keeps the isolate alive.
      Promise.resolve(enrich)
        .then(async (fresh) => {
          await writeEnrichCache(destination, {
            destination: fresh.destination,
            features: fresh.features,
          });
        })
        .catch((err) => console.warn('enrich late write failed', err?.message || err));
    } else {
      enrichCache = 'timeout';
      console.warn('enrichDestinationWithTrails timed out; lodging rates only');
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
  }

  if (!dest.placePoints) {
    const points = knownPlacePoints(dest.name, dest);
    if (Object.keys(points).length) dest = { ...dest, placePoints: points };
  }
  if (!dest.arrivalAirport) {
    airportPromise = resolveArrivalAirport(dest, { timeoutMs: 1500 }).catch(() => null);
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

  const wantsTrek = (safePrefs.weights.backpacking || 0) >= 15;
  const routeNote = wantsTrek ? dest.noVerifiedRouteNote || null : null;
  if (!wantsTrek && dest.noVerifiedRouteNote && itinerary[0]) {
    itinerary[0] = { ...itinerary[0], tips: (itinerary[0].tips || []).filter((x) => x !== dest.noVerifiedRouteNote) };
  }

  // Prefer skipping polish over shrinking enrichment when the clock is tight.
  const remainingMs = TOTAL_FUNCTION_BUDGET_MS - (Date.now() - started);
  let aiResult = {
    itinerary: null,
    error: null,
    model: null,
    aiMs: 0,
    polishKept: false,
    discardReason: hasAi ? 'skipped_low_budget' : 'no_api_key',
    aiAttempted: false,
  };
  if (remainingMs >= 2500 && hasAi) {
    const prevTimeout = process.env.AI_TIMEOUT_MS;
    const polishBudget = Math.min(GROQ_POLISH_TIMEOUT_MS, Math.max(2000, remainingMs - 500));
    if (!prevTimeout) process.env.AI_TIMEOUT_MS = String(polishBudget);
    try {
      aiResult = await maybeAiEnrichItinerary(dest, safePrefs, itinerary, features);
    } catch (err) {
      aiResult = {
        itinerary: null,
        error: `ai_exception: ${String(err?.message || err).slice(0, 120)}`,
        model: null,
        aiMs: 0,
        polishKept: false,
        discardReason: safeDiagReason(err?.message || err),
        aiAttempted: true,
        daysPolished: 0,
        daysTotal: itinerary.length,
        rejectedDays: [],
        polishCache: 'miss',
      };
    }
    if (!prevTimeout) delete process.env.AI_TIMEOUT_MS;
  } else if (hasAi && remainingMs < 2500) {
    aiResult.discardReason = 'skipped_low_budget';
  }

  const aiDays = aiResult?.itinerary || null;
  const aiUsed = Boolean(aiDays);
  // Never surface AI failures to the client — deterministic plan is always fine.
  const aiError = null;
  const aiModel = aiUsed
    ? aiResult?.model || (process.env.GROQ_API_KEY ? resolvePolishModel() : process.env.OPENAI_MODEL || 'gpt-4o-mini')
    : process.env.GROQ_API_KEY
      ? resolvePolishModel()
      : process.env.OPENAI_API_KEY
        ? process.env.OPENAI_MODEL || 'gpt-4o-mini'
        : null;

  // Deterministic stop set (pre-polish) for diagnostics / cache comparisons.
  const deterministicDays = attachPolishIds(itinerary);
  const finalDays = attachPolishIds(aiDays || itinerary);
  const hash = stopsHash(deterministicDays);
  const totalMs = Date.now() - started;
  const wantDebug =
    prefs.debug === true ||
    prefs.debug === 1 ||
    prefs.debug === '1' ||
    safePrefs.debug === true ||
    safePrefs.debug === 1 ||
    safePrefs.debug === '1';

  const payload = {
    destination: dest,
    itinerary: attachMapStops(dest, finalDays),
    aiUsed,
    aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
    aiError,
    aiModel,
    noVerifiedRouteNote: routeNote,
    elapsedMs: totalMs,
  };

  if (wantDebug) {
    payload.aiDiagnostics = {
      aiAttempted: Boolean(aiResult?.aiAttempted),
      aiMs: Number(aiResult?.aiMs) || 0,
      polishKept: Boolean(aiResult?.polishKept || aiUsed),
      discardReason: aiUsed ? null : safeDiagReason(aiResult?.discardReason || aiResult?.error),
      daysPolished: Number(aiResult?.daysPolished) || 0,
      daysTotal: Number(aiResult?.daysTotal) || deterministicDays.length,
      rejectedDays: Array.isArray(aiResult?.rejectedDays) ? aiResult.rejectedDays : [],
      polishCache: aiResult?.polishCache === 'hit' ? 'hit' : 'miss',
      totalMs,
      enrichMs,
      enrichCache,
      stopsHash: hash,
    };
  }

  return payload;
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
