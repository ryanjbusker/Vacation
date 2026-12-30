/**
 * Ground live itineraries in real named trails & attractions from
 * OSM Overpass, Wikidata, Wikipedia, and Wikivoyage.
 */

import { USER_AGENT, fetchJson, runSparql } from './wikidata.js';
import { fetchOsmTrailFeatures, fetchOsmTourismFeatures, haversineMi } from './osm.js';
import {
  findClassicCorridor,
  classicRouteForNights,
  classicTransportBlurb,
  cityDayThemes,
  cityOutdoorGuide,
  knownPlacePoints,
  nameBelongsToOtherPark,
  normalizePlaceKey,
  milesBetween,
} from './classicRoutes.js';
import { isVisitablePoi, filterVisitableNames, isVisitablePoiTitle } from './poiFilter.js';
import {
  isScenicDriveName,
  isTrailStopName,
  isHeadlineScenicDrive,
  isPlaceholderItem,
} from '../src/lib/stopKinds.js';
import {
  resolveArrivalAirport,
  extractDestinationIata,
  buildArrivalTransportTip,
  needsInterIslandTransfer,
  CURATED_ARRIVAL_AIRPORTS,
  isOriginHubCode,
} from './airports.js';

const WIKI_API = 'https://en.wikipedia.org/w/api.php';
const VOYAGE_API = 'https://en.wikivoyage.org/w/api.php';
const VOYAGE_SUMMARY = 'https://en.wikivoyage.org/api/rest_v1/page/summary';

/** Re-export fetchJson if not exported — add thin wrapper */
async function getJson(url, timeoutMs = 15000) {
  if (typeof fetchJson === 'function') {
    try {
      return await fetchJson(url, { timeoutMs });
    } catch {
      /* fall through */
    }
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  } finally {
    clearTimeout(t);
  }
}

/**
 * Wikidata: hiking trails located in / part of the place, or whose label
 * contains the full place phrase (not a single ambiguous token like "Glacier").
 */
export async function fetchWikidataTrails(placeName, { timeoutMs = 6000 } = {}) {
  const full = (placeName || '').split(/[,(]/)[0].trim();
  if (!full || full.length < 3) return [];
  const safe = full.replace(/"/g, '');
  // Prefer the distinctive multi-word park name; never search on a lone common noun.
  const phrase =
    /\bnational park\b/i.test(safe) || /\bpark\b/i.test(safe) || safe.split(/\s+/).length >= 2
      ? safe
      : null;
  if (!phrase) return [];

  const query = `
SELECT DISTINCT ?item ?itemLabel ?len ?wiki WHERE {
  {
    ?place rdfs:label "${safe}"@en .
    ?item wdt:P31/wdt:P279* wd:Q628179 .
    { ?item wdt:P276 ?place } UNION { ?item wdt:P131* ?place } UNION { ?item wdt:P361 ?place }
  } UNION {
    ?item wdt:P31/wdt:P279* wd:Q628179 .
    ?item rdfs:label ?label . FILTER(LANG(?label) = "en")
    FILTER(CONTAINS(LCASE(?label), LCASE("${safe}")))
  }
  OPTIONAL { ?item wdt:P2043 ?len . }
  OPTIONAL {
    ?wiki schema:about ?item ;
          schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 20
`;
  try {
    const data = await runSparql(query, timeoutMs);
    return (data.results?.bindings || [])
      .map((b) => {
        const km = b.len?.value != null ? Number(b.len.value) : null;
        return {
          source: 'wikidata',
          name: b.itemLabel?.value,
          kind: 'trail',
          distanceMi: km != null && Number.isFinite(km) ? Math.round((km / 1.60934) * 10) / 10 : null,
          elevationFt: null,
          wikiTitle: b.wiki?.value
            ? decodeURIComponent(b.wiki.value.split('/wiki/').pop().replace(/_/g, ' '))
            : null,
        };
      })
      .filter((t) => t.name)
      .filter((t) => !nameBelongsToOtherPark(t.name, placeName));
  } catch (err) {
    console.warn('wikidata trails failed', err.message);
    return [];
  }
}

/** Significant tokens from a place name for relevance checks (drop stopwords). */
function placeRelevanceTokens(placeName) {
  const stop = new Set([
    'national',
    'park',
    'the',
    'and',
    'of',
    'mountains',
    'mountain',
    'state',
    'provincial',
    'area',
    'preserve',
    'u',
    's',
    'us',
  ]);
  return normalizePlaceKey(placeName)
    .split(/\s+/)
    .filter((t) => t.length > 2 && !stop.has(t));
}

function isCoastalPlace(placeName = '') {
  const s = String(placeName || '');
  if (/\bguatemala\b/i.test(s)) return false;
  return (
    /\b(antigua and barbuda|barbuda|barbados|jamaica|caribbean|island|archipelago|beach|coast|maldives|hawaii|fiji|bahamas)\b/i.test(
      s,
    ) ||
    (/\bantigua\b/i.test(s) && !/\bguatemala\b/i.test(s))
  );
}

/**
 * Wikipedia search for trails / attractions near a place.
 * Queries are scoped to the place name only — no cross-park keywords (JMT, High Sierra).
 * Coastal places search beaches/harbours instead of lake/trek (which matched people named Lake).
 */
export async function fetchWikipediaTrailMentions(placeName) {
  const place = (placeName || '').trim();
  if (place.length < 3) return [];
  const short = place.split(/[,(]/)[0].trim();
  // Prefer the main island name for archipelagic countries (Antigua and Barbuda → Antigua)
  const searchPlace =
    /\bantigua and barbuda\b/i.test(place) ? 'Antigua' : short.length >= 3 ? short : place;
  const coastal = isCoastalPlace(place);
  const queries = coastal
    ? [
        `"${searchPlace}" (beach OR bay OR harbour OR harbor OR dockyard OR lookout OR fort)`,
        `"${searchPlace}" (reef OR "devil's bridge" OR "fig tree" OR stingray OR "half moon" OR plantation)`,
      ]
    : [
        `"${searchPlace}" (trail OR hike OR hiking)`,
        `"${searchPlace}" (backpacking OR trek OR overlook OR waterfall)`,
      ];
  const tokens = placeRelevanceTokens(searchPlace);
  const seen = new Set();
  const out = [];
  // Run Wikipedia searches in parallel — sequential doubled cold latency.
  const batches = await Promise.all(
    queries.map(async (qRaw) => {
      try {
        return await getJson(
          `${WIKI_API}?action=query&list=search&srsearch=${encodeURIComponent(qRaw)}&srlimit=12&format=json&origin=*`,
          6000,
        );
      } catch (err) {
        console.warn('wiki trail search failed', err.message);
        return null;
      }
    }),
  );
  for (const data of batches) {
    for (const s of data?.query?.search || []) {
      if (seen.has(s.title)) continue;
      seen.add(s.title);
      if (/disambiguation|list of|^hiking$/i.test(s.title)) continue;
      if (!isVisitablePoiTitle(s.title)) continue;
      if (nameBelongsToOtherPark(s.title, place)) continue;
      const blob = `${s.title} ${(s.snippet || '').replace(/<[^>]+>/g, '')}`.toLowerCase();
      if (tokens.length && !tokens.some((t) => blob.includes(t))) continue;
      const kind = /trail|hike|path|walk|trek|circuit|route|overlook/i.test(s.title)
        ? 'trail'
        : 'attraction';
      if (!isVisitablePoi(s.title, { kind })) continue;
      out.push({
        source: 'wikipedia',
        name: s.title,
        kind,
        snippet: (s.snippet || '').replace(/<[^>]+>/g, ''),
        wikiTitle: s.title,
        distanceMi: null,
        elevationFt: null,
      });
    }
  }
  return out;
}

/**
 * Wikidata tourist attractions / beaches / landmarks located in or part of the place.
 */
export async function fetchWikidataAttractions(placeName, { qid = null, timeoutMs = 10000 } = {}) {
  const full = (placeName || '').split(/[,(]/)[0].trim();
  if (!full || full.length < 3) return [];
  const safe = full.replace(/"/g, '');
  // Prefer Antigua over "Antigua and Barbuda" for label contains
  const phrase = /\bantigua and barbuda\b/i.test(safe) ? 'Antigua' : safe;

  const placeClause = qid
    ? `{ ?item wdt:P131* wd:${qid} } UNION { ?item wdt:P276 wd:${qid} } UNION { ?item wdt:P17 wd:${qid} }`
    : `{
    ?place rdfs:label "${phrase}"@en .
    { ?item wdt:P131* ?place } UNION { ?item wdt:P276 ?place } UNION { ?item wdt:P361 ?place }
  } UNION {
    ?item rdfs:label ?label . FILTER(LANG(?label) = "en")
    FILTER(CONTAINS(LCASE(?label), LCASE("${phrase}")))
  }`;

  const query = `
SELECT DISTINCT ?item ?itemLabel ?coord ?type WHERE {
  ${placeClause}
  ?item wdt:P31/wdt:P279* ?type .
  VALUES ?type {
    wd:Q570116 wd:Q40080 wd:Q22698 wd:Q839954 wd:Q33506 wd:Q23413
    wd:Q18247357 wd:Q2972118 wd:Q44782 wd:Q57821 wd:Q12518 wd:Q1778821
    wd:Q46169 wd:Q179049 wd:Q4989906
  }
  OPTIONAL { ?item wdt:P625 ?coord . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 30
`;
  try {
    const data = await runSparql(query, timeoutMs);
    const rows = data?.results?.bindings || [];
    const out = [];
    const seen = new Set();
    for (const r of rows) {
      const name = r.itemLabel?.value;
      if (!name || seen.has(name.toLowerCase())) continue;
      if (!isVisitablePoi(name)) continue;
      seen.add(name.toLowerCase());
      let lat = null;
      let lon = null;
      const m = String(r.coord?.value || '').match(/Point\(([-\d.]+)\s+([-\d.]+)\)/);
      if (m) {
        lon = Number(m[1]);
        lat = Number(m[2]);
      }
      out.push({
        source: 'wikidata',
        name,
        kind: 'attraction',
        lat,
        lon,
        qid: (r.item?.value || '').split('/').pop() || null,
      });
    }
    return out;
  } catch (err) {
    console.warn('fetchWikidataAttractions failed', err.message);
    return [];
  }
}

/** Prefer a more useful Wikivoyage page when the destination is a country/archipelago. */
function voyagePageTitle(placeName) {
  const raw = String(placeName || '').split(/[,(]/)[0].trim();
  if (/\bantigua and barbuda\b/i.test(raw)) return 'Antigua';
  if (/\bst\.?\s*kitts and nevis\b/i.test(raw)) return 'Saint Kitts';
  return raw;
}

/**
 * Wikivoyage: transport blurb + see/do names from page summary / parse.
 */
export async function fetchWikivoyage(placeName, { arrivalAirport = null } = {}) {
  const title = voyagePageTitle(placeName);
  const out = { transport: null, see: [], sleep: [], eat: [], title: null, getInWikitext: null };
  const VOYAGE_MS = 5000;
  try {
    const summary = await getJson(`${VOYAGE_SUMMARY}/${encodeURIComponent(title.replace(/ /g, '_'))}`, VOYAGE_MS);
    if (summary?.title && summary.type !== 'disambiguation') {
      out.title = summary.title;
      out.extract = summary.extract || '';
    }
  } catch {
    /* optional */
  }

  try {
    // Pull "Get in" + "See" / "Do" section indexes
    const sections = await getJson(
      `${VOYAGE_API}?action=parse&page=${encodeURIComponent(out.title || title)}&prop=sections&format=json`,
      VOYAGE_MS,
    );
    const secs = sections.parse?.sections || [];
    const getIn = secs.find((s) => /get in|arrive/i.test(s.line));
    const see = secs.find((s) => /^see$/i.test(s.line) || /see and do|attractions/i.test(s.line));
    const doSec = secs.find((s) => /^do$/i.test(s.line));

    const sectionFetches = [getIn, see, doSec].filter(Boolean).map(async (sec) => {
      const parsed = await getJson(
        `${VOYAGE_API}?action=parse&page=${encodeURIComponent(out.title || title)}&prop=wikitext&section=${sec.index}&format=json`,
        VOYAGE_MS,
      );
      return { sec, wt: parsed.parse?.wikitext?.['*'] || '' };
    });
    const sectionRows = await Promise.all(sectionFetches);
    for (const { sec, wt } of sectionRows) {
      if (getIn && sec.index === getIn.index) {
        out.getInWikitext = wt;
        out.transport = summarizeTransport(wt, placeName, arrivalAirport);
      } else {
        out.see.push(...extractListingNames(wt).slice(0, 12));
      }
    }
  } catch (err) {
    console.warn('wikivoyage parse failed', err.message);
  }

  out.see = filterVisitableNames([...new Set(out.see)]).slice(0, 16);
  return out;
}

function stripWikiMarkup(text) {
  return String(text || '')
    .replace(/\{\{[^}]+\}\}/g, ' ')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/'{2,}/g, '')
    .replace(/={2,}[^=]+={2,}/g, ' ')
    .replace(/\bthumb\|[^\n]*/gi, ' ')
    .replace(/<\/?[^>]+>/g, ' ')
    .replace(/\[https?:\/\/[^\s\]]+\s+([^\]]+)\]/gi, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\|+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Return 1–2 clean transport lines: airport (IATA), drive/shuttle, entrance.
 * Never invent a drive from a mainland hub (JFK, LHR, …) to an island.
 */
export function summarizeTransport(wikitext, place, arrivalAirport = null) {
  const classic = classicTransportBlurb(place);
  if (classic) return classic;

  const curated = CURATED_ARRIVAL_AIRPORTS.find((a) => a.re.test(String(place || '')));
  const iataFromWiki = extractDestinationIata(wikitext);
  let airport = arrivalAirport;
  if (!airport && curated) {
    airport = {
      code: curated.code,
      name: curated.name,
      label: `${curated.name} (${curated.code})`,
      island: curated.island,
    };
  }
  if (!airport && iataFromWiki && !isOriginHubCode(iataFromWiki)) {
    airport = { code: iataFromWiki, name: iataFromWiki, label: iataFromWiki, island: false };
  }

  const lines = String(wikitext || '')
    .split('\n')
    .map((l) => stripWikiMarkup(l.replace(/^[*#:;\s]+/, '')))
    .filter((l) => l.length > 30);

  const junk = (l) =>
    /landing strip|airline|seasonal\)|aer lingus|aeroflot|bmibaby|jetblue|british airways|no gas\/petrol|thumb|your own boat|immi?grat|from the us|from canada|from europe|new york-jfk|london gatwick/i.test(
      l,
    ) || (l.split(',').length >= 4 && /air/i.test(l));

  const shuttle = lines.find(
    (l) => /shuttle|transfer|bus from the airport|airport bus|taxi to|taxi or/i.test(l) && !junk(l),
  );
  const road = lines.find(
    (l) => /highway|entrance|drive|route \d|road to|visitor center|pile gate|old town/i.test(l) && !junk(l),
  );
  const localHint = shuttle || road || null;
  return buildArrivalTransportTip({ name: place }, airport, {
    localHint: localHint ? localHint.slice(0, 120) : null,
  });
}

function extractListingNames(wikitext) {
  const names = [];
  const push = (n) => {
    const clean = stripWikiMarkup(String(n || ''))
      .replace(/[,;:.\s]+$/, '')
      .trim();
    if (clean && clean.length >= 3 && clean.length < 80) names.push(clean);
  };

  const re = /\{\{\s*(?:see|do|listing|sleep|eat)[\s\S]*?\|\s*name\s*=\s*([^}|\n]+)/gi;
  let m;
  while ((m = re.exec(wikitext))) push(m[1]);

  // {{marker|type=see|name=…}}
  const markerRe = /\{\{\s*marker[^}]*\|\s*name\s*=\s*([^}|\n]+)/gi;
  while ((m = markerRe.exec(wikitext))) push(m[1]);

  // '''[[Link]]''' or '''[[Link|Label]]'''
  const linkRe = /'''\[\[([^\]|]+)(?:\|([^\]]+))?\]\]'''/g;
  while ((m = linkRe.exec(wikitext))) push(m[2] || m[1]);

  // '''Plain bold name''' (Nelson's Dockyard, Shirley Heights Lookout, …)
  const boldRe = /'''([^'\n[\]]{3,70})'''/g;
  while ((m = boldRe.exec(wikitext))) {
    const n = m[1].trim();
    // Skip section-ish or activity verbs alone
    if (/^(scuba diving|sailing|party|hike|cricket|carnival)$/i.test(n)) {
      // Keep activity nouns that map to places when followed by place cues in same line — skip bare verbs
      continue;
    }
    push(n);
  }

  // Capitalized place cues: Shirley Heights Lookout, Fig Tree Drive, Devil's Bridge
  const placeCueRe =
    /\b([A-Z][A-Za-z'.-]+(?:\s+[A-Z][A-Za-z'.-]+){0,3}\s+(?:Beach|Bay|Harbour|Harbor|Dockyard|Lookout|Heights|Drive|Point|Bridge|Park|Garden|Fort|Museum|Plantation|Reef|Marina|Hope))\b/g;
  while ((m = placeCueRe.exec(wikitext))) push(m[1]);

  // "Darkwood beach" style (proper name + lowercase beach/bay)
  const softBeachRe = /\b([A-Z][A-Za-z'.-]+(?:\s+[A-Z][A-Za-z'.-]+)?)\s+(beach|bay)\b/g;
  while ((m = softBeachRe.exec(wikitext))) {
    push(`${m[1]} ${m[2].charAt(0).toUpperCase()}${m[2].slice(1)}`);
  }

  return filterVisitableNames(names).filter((n) => {
    if (/^(is|of|the|a|an|and|not|while|good|party|snorkeling|recommended|locals|small|southern|historic|old|british|views)\b/i.test(n)) {
      return false;
    }
    if (/\b(recommended|snorkeling|fragment|southern end|while the|good views|party at|historic english)\b/i.test(n)) {
      return false;
    }
    if ((n.match(/\s+/g) || []).length > 5) return false;
    return true;
  });
}

function settledValue(result, fallback) {
  return result.status === 'fulfilled' ? result.value : fallback;
}

/**
 * Aggregate real features for a destination.
 * Classic-corridor parks skip slow OSM/Wikidata and stay under the Netlify budget.
 */
/** Keep OSM features within maxMi of the destination center. */
function nearDestination(feature, dest, maxMi = 25) {
  if (dest?.lat == null || dest?.lon == null) return true;
  if (feature?.lat == null || feature?.lon == null) return true;
  const mi = milesBetween(dest, feature);
  return mi == null || mi <= maxMi;
}

function featuresFromGuide(dest, guide, airport) {
  const name = dest.name;
  const named = (list, kind) =>
    (list || []).map((s) => {
      if (typeof s === 'string') return { name: s, kind, source: 'seed' };
      return { ...s, kind: s.kind || kind, source: s.source || 'seed' };
    });
  const seedPois = [
    ...named(guide.sights, 'sight'),
    ...named(guide.beaches, 'beach'),
    ...named(guide.outdoors, 'outdoors'),
    ...named(guide.city, 'sight'),
    ...named(guide.tours, 'tour'),
    ...named(guide.food, 'food'),
    ...named(guide.nightlife, 'nightlife'),
    ...named(guide.water, 'water'),
  ];
  const attractions = [
    ...seedPois.map((s) => s.name),
    ...(cityDayThemes(name) || []).flatMap((th) => th.items),
  ].filter(Boolean);
  const points = { ...knownPlacePoints(name, dest) };
  for (const p of seedPois) {
    if (p?.name && p.lat != null && p.lon != null) {
      points[p.name] = { lat: p.lat, lon: p.lon, kind: p.kind };
    }
  }
  const attractionMeta = Object.fromEntries(
    seedPois
      .filter((p) => p?.name)
      .map((p) => [
        p.name,
        {
          name: p.name,
          kind: p.kind || 'attraction',
          category: p.kind || 'attraction',
          lat: p.lat ?? points[p.name]?.lat ?? null,
          lon: p.lon ?? points[p.name]?.lon ?? null,
          description: p.description || `${p.name} in ${name}.`,
          source: 'seed',
        },
      ]),
  );
  return {
    trails: (guide.hikes || []).map((h) => ({ ...h, source: 'guide', kind: 'trail' })),
    trailheads: [],
    camps: [],
    attractions,
    attractionMeta,
    scenicDrives: [],
    transport: classicTransportBlurb(name, dest) || buildArrivalTransportTip(dest, airport),
    arrivalAirport: airport,
    osmError: null,
    voyageTitle: null,
    themes: cityDayThemes(name),
    points,
    seeded: true,
  };
}

export async function gatherPlaceFeatures(dest, { timeoutMs = 5500 } = {}) {
  const lat = dest.lat ?? null;
  const lon = dest.lon ?? null;
  const name = dest.name;
  const hasClassic = Boolean(findClassicCorridor(name, dest));
  const guide = cityOutdoorGuide(name);

  // Seed-only fast pool (timeoutMs ≤ 100): return curated POIs without waiting on OSM/wiki.
  if (timeoutMs <= 100 && guide) {
    const airport = await resolveArrivalAirport(dest, { timeoutMs: 800 }).catch(() => null);
    return featuresFromGuide(dest, guide, airport);
  }

  // Classic corridors already ship named camps/trails/transport — skip network I/O.
  // Always materialize dayHikes as trails so cache validation + Explore never see an empty pool.
  if (hasClassic) {
    const corridor = findClassicCorridor(name, dest);
    const airport = await resolveArrivalAirport(dest, { timeoutMs: 3000 }).catch(() => null);
    const trails = (corridor.dayHikes || [])
      .filter((h) => h?.name && !isScenicDriveName(h.name))
      .map((h) => ({ ...h, source: 'classic-corridor', kind: 'trail' }));
    const attractionMeta = Object.fromEntries(
      trails.map((t) => [
        t.name,
        {
          name: t.name,
          kind: 'trail',
          category: 'trail',
          lat: t.lat ?? null,
          lon: t.lon ?? null,
          description:
            t.distanceMi != null ? `Hiking route ~${t.distanceMi} mi.` : `Trail near ${name}.`,
          source: 'classic-corridor',
        },
      ]),
    );
    return {
      trails,
      trailheads: [],
      camps: [],
      attractions: (corridor.sights || []).map((s) => (typeof s === 'string' ? s : s.name)),
      attractionMeta,
      points: knownPlacePoints(name, dest),
      transport: classicTransportBlurb(name, dest) || buildArrivalTransportTip(dest, airport),
      arrivalAirport: airport,
      osmError: null,
      voyageTitle: null,
      themes: cityDayThemes(name),
      classic: true,
      seeded: true,
    };
  }

  // Pure curated guides (e.g. Kyoto) skip network; mergeNetwork seeds still race OSM/wiki.
  if (guide && guide.mergeNetwork === false) {
    const airport = await resolveArrivalAirport(dest, { timeoutMs: 3000 }).catch(() => null);
    return featuresFromGuide(dest, guide, airport);
  }

  const airportPromise = resolveArrivalAirport(dest, { timeoutMs: Math.min(timeoutMs, 4000) });
  const seedPromise = guide
    ? airportPromise.then((airport) => featuresFromGuide(dest, guide, airport)).catch(() => null)
    : Promise.resolve(null);

  const tasks = [
    fetchOsmTrailFeatures({ lat, lon, nameHint: name, timeoutMs }),
    fetchOsmTourismFeatures({ lat, lon, nameHint: name, timeoutMs }),
    fetchWikidataTrails(name, { timeoutMs }),
    fetchWikidataAttractions(name, { qid: dest.qid, timeoutMs }),
    fetchWikipediaTrailMentions(name),
    airportPromise.then((airport) => fetchWikivoyage(name, { arrivalAirport: airport })),
    airportPromise,
    seedPromise,
  ];

  const settled = await Promise.allSettled(
    tasks.map((p) =>
      Promise.race([
        p,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`feature gather timeout ${timeoutMs}ms`)), timeoutMs + 800),
        ),
      ]),
    ),
  );

  const osm = settledValue(settled[0], { routes: [], trailheads: [], camps: [], error: 'osm-timeout' });
  const osmTourism = settledValue(settled[1], { attractions: [], points: {} });
  const wdTrails = settledValue(settled[2], []);
  const wdAttractions = settledValue(settled[3], []);
  const wikiMentions = settledValue(settled[4], []);
  const voyage = settledValue(settled[5], { transport: null, see: [], title: null });
  const arrivalAirport = settledValue(settled[6], null);
  const seedFeatures = settledValue(settled[7], null);

  const trailMap = new Map();
  const scenicDriveMap = new Map();
  const addTrail = (t) => {
    if (!t?.name) return;
    if (!isVisitablePoi(t.name, { kind: 'trail' })) return;
    if (nameBelongsToOtherPark(t.name, name, dest)) return;
    if (!nearDestination(t, dest, 30)) return;
    const key = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!key) return;
    // Roads / scenic drives are not hiking trails.
    if (isScenicDriveName(t.name, t.osmTags || t.tags)) {
      if (!scenicDriveMap.has(key)) scenicDriveMap.set(key, { ...t, kind: 'scenic_drive' });
      return;
    }
    const prev = trailMap.get(key);
    if (!prev) trailMap.set(key, { ...t });
    else {
      trailMap.set(key, {
        ...prev,
        ...t,
        distanceMi: t.distanceMi ?? prev.distanceMi,
        elevationFt: t.elevationFt ?? prev.elevationFt,
        source: `${prev.source}+${t.source}`,
      });
    }
  };

  [
    // Curated seeds first so timeouts still leave a rich stop pool.
    ...(seedFeatures?.trails || []),
    ...(osm.routes || []).filter((t) => nearDestination(t, dest, 25)),
    ...wdTrails,
    ...wikiMentions.filter((x) => x.kind === 'trail'),
  ].forEach(addTrail);

  const placeKey = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  let trails = [...trailMap.values()].filter((t) => {
    const k = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    return (
      k !== placeKey &&
      !/^list of/i.test(t.name) &&
      isVisitablePoi(t.name, { kind: 'trail' }) &&
      !isScenicDriveName(t.name, t.osmTags || t.tags)
    );
  });

  trails.sort((a, b) => {
    const score = (t) =>
      (/trail|path|loop|creek|falls|dome|rim|trek|lake|overlook/i.test(t.name) ? 5 : 0) +
      (t.distanceMi ? 3 : 0) +
      (t.source?.includes('osm') ? 2 : 0) +
      (t.source?.includes('wikidata') ? 2 : 0);
    return score(b) - score(a);
  });

  const noiseAttraction = (n) =>
    /picnic area|landscape viewing|dalmatinerbahn|scenery stop|gateway town dinner|stargazing|recovery|\boffice\b|\bprefecture\b|\bagency\b|\buniversity\b|\brailway station\b|^cricket$|^scuba diving$|^sailing$|^party$|^carnival$/i.test(
      n,
    ) || n.toLowerCase().replace(/[^a-z0-9]+/g, '') === placeKey;

  const attractionEntries = [];
  const pushAttr = (nameOrObj, extra = {}) => {
    const n = typeof nameOrObj === 'string' ? nameOrObj : nameOrObj?.name;
    if (!n) return;
    const clean = stripWikiMarkup(n).replace(/[,;:.\s]+$/, '');
    if (!clean || noiseAttraction(clean)) return;
    if (!isVisitablePoi(clean, { osmTags: extra.osmTags || nameOrObj?.osmTags })) return;
    if (nameBelongsToOtherPark(clean, name, dest)) return;
    const ferry = needsInterIslandTransfer(name, clean);
    attractionEntries.push({
      name: clean,
      lat: extra.lat ?? nameOrObj?.lat ?? null,
      lon: extra.lon ?? nameOrObj?.lon ?? null,
      kind: extra.kind || nameOrObj?.kind || 'attraction',
      description: extra.description || nameOrObj?.description || null,
      image: extra.image || nameOrObj?.image || null,
      interIsland: ferry.needed ? ferry.tip : null,
      source: extra.source || nameOrObj?.source || 'mixed',
    });
  };

  for (const [seedName, seedInfo] of Object.entries(seedFeatures?.attractionMeta || {})) {
    pushAttr(seedName, {
      source: 'seed',
      kind: seedInfo.kind || seedInfo.category || 'attraction',
      lat: seedInfo.lat ?? seedFeatures?.points?.[seedName]?.lat ?? null,
      lon: seedInfo.lon ?? seedFeatures?.points?.[seedName]?.lon ?? null,
      description: seedInfo.description || null,
    });
  }
  for (const a of seedFeatures?.attractions || []) {
    if (seedFeatures?.attractionMeta?.[a]) continue;
    const pts = seedFeatures?.points?.[a];
    const beachish = /\b(beach|bay|cove)\b/i.test(String(a));
    pushAttr(a, {
      source: 'seed',
      kind: beachish ? 'beach' : 'attraction',
      lat: pts?.lat ?? null,
      lon: pts?.lon ?? null,
    });
  }
  for (const a of osmTourism.attractions || []) pushAttr(a, { osmTags: a.osmTags, source: 'osm' });
  for (const a of wdAttractions) pushAttr(a, { source: 'wikidata' });
  for (const n of voyage.see || []) {
    const label = typeof n === 'string' ? n : n?.name;
    const beachish = /\b(beach|bay|cove)\b/i.test(label || '');
    pushAttr(n, { source: 'wikivoyage', kind: beachish ? 'beach' : undefined });
  }
  for (const x of wikiMentions.filter((m) => m.kind === 'attraction')) {
    const beachish = /\b(beach|bay|cove)\b/i.test(x.name || '');
    pushAttr(x.name, { source: 'wikipedia', kind: beachish ? 'beach' : undefined });
  }

  const preferMainIsland =
    /\bantigua and barbuda\b/i.test(name) ||
    (/\bantigua\b/i.test(name) && !/\bguatemala\b/i.test(name));
  const deduped = [];
  const seenAttr = new Set();
  const foldAttr = (n) =>
    String(n)
      .toLowerCase()
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .replace(/\b(lookout|antigua and barbuda|antigua|barbuda)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, '');
  for (const a of attractionEntries) {
    const key = a.name.toLowerCase();
    const folded = foldAttr(a.name);
    if (seenAttr.has(key) || (folded && seenAttr.has(`~${folded}`))) continue;
    if (preferMainIsland && /^barbuda$/i.test(a.name)) continue;
    // Prefer cleaner titles over "X, Antigua and Barbuda" / long UNESCO names when a short form exists later
    if (/,\s*antigua and barbuda$/i.test(a.name) && attractionEntries.some((o) => foldAttr(o.name) === folded && o.name.length < a.name.length)) {
      continue;
    }
    seenAttr.add(key);
    if (folded) seenAttr.add(`~${folded}`);
    // Strip trailing country disambiguator for day items
    const cleaned = {
      ...a,
      name: a.name.replace(/\s*\(Antigua and Barbuda\)\s*$/i, '').replace(/,\s*Antigua and Barbuda\s*$/i, '').trim(),
    };
    deduped.push(cleaned);
  }

  const coastal = isCoastalPlace(name);
  deduped.sort((a, b) => {
    const score = (x) =>
      (/beach|bay|dockyard|lookout|heights|reef|harbour|harbor|bridge|drive|fort|stingray|plantation|windmill/i.test(
        x.name,
      )
        ? 10
        : 0) +
      (x.kind === 'beach' ? 8 : 0) +
      (x.kind === 'viewpoint' || x.kind === 'attraction' ? 3 : 0) +
      (x.source === 'wikivoyage' ? 4 : 0) +
      (x.source === 'wikidata' ? 3 : 0) +
      (x.lat != null ? 2 : 0) +
      (x.source === 'osm' ? 1 : 0) -
      (/restaurant|cafe|café|beach club|by the sea|abracadabra|pillars$|sun ra/i.test(x.name) ? 6 : 0) -
      (x.interIsland ? 5 : 0);
    return score(b) - score(a);
  });

  // Keep many beaches + a broad POI mix for Explore (10–20+ per category when available).
  const beaches = deduped.filter((a) => a.kind === 'beach' || /\bbeach|bay\b/i.test(a.name));
  const nonBeach = deduped.filter((a) => !(a.kind === 'beach' || /\bbeach\b/i.test(a.name)));
  const mixed = [...beaches.slice(0, 24), ...nonBeach].slice(0, coastal ? 48 : 36);
  const attractions = mixed.map((a) => a.name);

  // Pull scenic drives out of attractions / corridor sights into their own bucket.
  for (const a of mixed) {
    if (!isScenicDriveName(a.name, a.osmTags)) continue;
    const key = a.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (key && !scenicDriveMap.has(key)) {
      scenicDriveMap.set(key, { ...a, kind: 'scenic_drive' });
    }
  }
  const corridorSights = findClassicCorridor(name, dest)?.sights || [];
  for (const s of corridorSights) {
    const sn = typeof s === 'string' ? s : s?.name;
    if (!sn || !isScenicDriveName(sn)) continue;
    const key = sn.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (key && !scenicDriveMap.has(key)) {
      scenicDriveMap.set(key, {
        name: sn,
        lat: s?.lat ?? null,
        lon: s?.lon ?? null,
        kind: 'scenic_drive',
        source: 'classic-corridor',
      });
    }
  }
  const scenicDrives = [...scenicDriveMap.values()].filter((d) =>
    isHeadlineScenicDrive(d.name, d.osmTags || d.tags),
  );

  // Fold hiking routes into attractionMeta so Explore Trails chip is populated.
  const trailMetaEntries = trails.slice(0, 20).map((t) => [
    t.name,
    {
      name: t.name,
      kind: 'trail',
      category: 'trail',
      lat: t.lat ?? null,
      lon: t.lon ?? null,
      description:
        t.distanceMi != null
          ? `Hiking route ~${t.distanceMi} mi${t.difficulty ? ` · ${t.difficulty}` : ''}.`
          : `Trail / path near ${name}.`,
      source: t.source || 'osm',
      distanceMi: t.distanceMi ?? null,
    },
  ]);

  const driveMetaEntries = scenicDrives
    .filter((d) => isHeadlineScenicDrive(d.name, d.osmTags || d.tags))
    .slice(0, 12)
    .map((d) => [
      d.name,
      {
        name: d.name,
        kind: 'scenic_drive',
        category: 'outdoors',
        lat: d.lat ?? null,
        lon: d.lon ?? null,
        description: `${d.name} overlooks and pullouts.`,
        source: d.source || 'mixed',
      },
    ]);

  const attractionMeta = {
    ...Object.fromEntries(mixed.map((a) => [a.name, a])),
    ...Object.fromEntries(trailMetaEntries),
    ...Object.fromEntries(driveMetaEntries),
  };

  const transport =
    classicTransportBlurb(name, dest) ||
    voyage.transport ||
    buildArrivalTransportTip(dest, arrivalAirport);

  const points = {
    ...(seedFeatures?.points || {}),
    ...(osmTourism.points || {}),
    ...Object.fromEntries(
      [...trails, ...(osm.trailheads || []), ...(osm.camps || []), ...mixed]
        .filter((f) => f.name && f.lat != null && f.lon != null)
        .map((f) => [f.name, { lat: f.lat, lon: f.lon, kind: f.kind || 'attraction' }]),
    ),
  };

  return {
    trails: trails.slice(0, 20),
    scenicDrives: scenicDrives.slice(0, 12),
    trailheads: (osm.trailheads || []).filter((t) => nearDestination(t, dest, 30)),
    camps: (osm.camps || []).filter((c) => nearDestination(c, dest, 30)),
    attractions,
    attractionMeta,
    transport,
    arrivalAirport,
    osmError: osm.error || osmTourism.error || null,
    voyageTitle: voyage.title,
    themes: cityDayThemes(name),
    points,
  };
}

function pickTrailhead(features, placeName, dest = null) {
  const corridor = findClassicCorridor(placeName, dest);
  // Only prefer corridor-specific trailhead names when this destination owns that corridor
  let preferred = null;
  if (corridor?.id?.includes('yosemite')) {
    preferred = (features.trailheads || []).find((t) => /happy isles|mist trail/i.test(t.name));
  } else if (corridor?.id?.includes('smokies')) {
    preferred = (features.trailheads || []).find((t) => /fontana|newfound gap/i.test(t.name));
  } else if (corridor?.id?.includes('zion')) {
    preferred = (features.trailheads || []).find((t) => /grotto|lava point/i.test(t.name));
  } else if (corridor?.id?.includes('glacier')) {
    preferred = (features.trailheads || []).find((t) => /logan pass|many glacier|apgar/i.test(t.name));
  } else {
    preferred = (features.trailheads || []).find((t) => /visitor|trailhead/i.test(t.name));
  }
  if (preferred) return preferred.name;
  if (features.trailheads?.length) return features.trailheads[0].name;
  return `${placeName} trailhead / park entrance`;
}

function estimateElevation(distanceMi) {
  if (!distanceMi) return 800;
  return Math.round(Math.min(4500, Math.max(400, distanceMi * 280)));
}

/**
 * Chain OSM camps only when each hop is within maxHopMi of the previous stop
 * AND within maxFromCenter of the park origin. Prefer backpacker-named sites.
 */
function chainOsmCamps(features, trailheadName, trailNights, dest = null, maxHopMi = 14) {
  const origin = features.trailheads?.[0]
    ? { lat: features.trailheads[0].lat, lon: features.trailheads[0].lon }
    : dest?.lat != null
      ? { lat: dest.lat, lon: dest.lon }
      : null;
  const corridor = findClassicCorridor(dest?.name, dest);
  // Generic backpacking camp names — avoid Yosemite-only tokens unless this is Yosemite
  const campRe = corridor?.id?.includes('yosemite')
    ? /backpack|shelter|high sierra|little yosemite|sunrise|cathedral|merced lake|wilderness|ridge/i
    : corridor?.id?.includes('smokies')
      ? /backpack|shelter|bald|leconte|wilderness|ridge/i
      : corridor?.id?.includes('glacier')
        ? /backpack|shelter|chalet|granite park|swiftcurrent|wilderness|camp/i
        : /backpack|shelter|wilderness|ridge|camp|chalet|hut/i;

  const camps = [...(features.camps || [])]
    .filter((c) => c.lat != null && c.lon != null)
    .filter((c) => nearDestination(c, dest, 30))
    .filter((c) => !nameBelongsToOtherPark(c.name, dest?.name, dest))
    .filter((c) => campRe.test(c.name))
    .sort((a, b) => (a.distanceFromCenterMi || 99) - (b.distanceFromCenterMi || 99));

  if (!camps.length) return null;

  const headPrefer = corridor?.id?.includes('yosemite')
    ? /happy isles/
    : corridor?.id?.includes('smokies')
      ? /fontana|newfound/
      : corridor?.id?.includes('zion')
        ? /grotto|lava/
        : corridor?.id?.includes('glacier')
          ? /logan|many glacier|apgar/
          : /trailhead|visitor/;

  const head =
    (features.trailheads || []).find((t) => headPrefer.test(t.name)) ||
    features.trailheads?.[0] ||
    { name: trailheadName, lat: origin?.lat, lon: origin?.lon };

  const chain = [{ ...head, kind: 'trailhead' }];
  const used = new Set([head.name?.toLowerCase()]);
  let cursor = head;

  for (let i = 0; i < trailNights; i++) {
    const next = camps
      .filter((c) => !used.has(c.name.toLowerCase()))
      .map((c) => ({ c, d: haversineMi(cursor, c) }))
      .filter((x) => x.d != null && x.d > 0.8 && x.d <= maxHopMi)
      .sort((a, b) => a.d - b.d)[0];
    if (!next) return null; // cannot build credible chain
    used.add(next.c.name.toLowerCase());
    chain.push(next.c);
    cursor = next.c;
  }

  // Exit: prefer a different trailhead nearby, else return toward start
  const exit =
    (features.trailheads || []).find(
      (t) => !used.has(t.name.toLowerCase()) && haversineMi(cursor, t) <= maxHopMi,
    ) || head;
  chain.push({ ...exit, kind: 'trailhead' });
  return chain;
}

function segmentsFromChain(chain, viaName, placeName, transportIn) {
  const segments = [];
  for (let i = 1; i < chain.length; i++) {
    const prev = chain[i - 1];
    const cur = chain[i];
    const isLast = i === chain.length - 1;
    const mi = Math.round((haversineMi(prev, cur) || 6) * 10) / 10;
    // Trail distance is typically 1.2–1.5× straight-line
    const trailMi = Math.round(Math.min(14, Math.max(2, mi * 1.35)) * 10) / 10;
    segments.push({
      title: `${prev.name} → ${cur.name} via ${viaName}`,
      start: prev.name,
      end: cur.name,
      startLat: prev.lat,
      startLon: prev.lon,
      lat: cur.lat,
      lon: cur.lon,
      distanceMi: trailMi,
      elevationFt: estimateElevation(trailMi),
      sleep: isLast ? `Gateway lodging near ${placeName}` : cur.name,
      notes: isLast
        ? `Hike out to ${cur.name}. ${transportIn}`
        : `Overnight at ${cur.name}. Follow ${viaName}; confirm permits.`,
    });
  }
  return segments;
}

/**
 * Build backpacking routes: prefer classic named corridors; only stitch OSM
 * when a proximity-valid camp chain exists. Otherwise day hikes only.
 */
export function buildGroundedRoutes(dest, features, nights) {
  const trails = (features.trails || []).filter(
    (t) =>
      !nameBelongsToOtherPark(t.name, dest.name, dest) &&
      nearDestination(t, dest, 30) &&
      !isScenicDriveName(t.name, t.osmTags || t.tags),
  );
  const trailhead = pickTrailhead(features, dest.name, dest);
  const transportIn =
    features.transport ||
    buildArrivalTransportTip(dest, features.arrivalAirport) ||
    `Travel to the gateway for ${dest.name}, then shuttle or vehicle to ${trailhead}.`;
  const routes = [];

  const corridor = findClassicCorridor(dest.name, dest);
  const trailNights = Math.min(Math.max(2, nights - 1), 5);

  const pushScenicDrive = (d) => {
    if (!d?.name || isTrailStopName(d.name)) return;
    if (!isScenicDriveName(d.name, d.osmTags || d.tags)) return;
    // Skip minor spur / access roads (Croton Spring Road) — headline drives only.
    if (!isHeadlineScenicDrive(d.name, d.osmTags || d.tags)) return;
    const id = `${dest.id}-${slug(d.name)}`;
    // Keep "Scenic Drive" in the name so classification + titles stay correct.
    const cleanName = String(d.name).replace(/\s+/g, ' ').trim();
    if (routes.some((r) => r.id === id || r.name === cleanName)) return;
    routes.push({
      id,
      name: cleanName,
      activity: 'scenic_drive',
      nights: 0,
      distanceMi: d.distanceMi || null,
      elevationFt: null,
      lat: d.lat ?? null,
      lon: d.lon ?? null,
      difficulty: 'Easy',
      summary: `${cleanName} — overlooks and pullouts.`,
      transport: {
        toTrailhead: `Drive the marked route from lodging near ${dest.name}.`,
        fromTrailhead: 'Return by the same road.',
        notes: 'Allow time for overlooks and pullouts.',
      },
      verified: true,
      sources: [d.source || 'mixed'],
    });
  };

  const pushClassicDayHike = (dh) => {
    if (!dh?.name) return;
    if (isScenicDriveName(dh.name)) {
      pushScenicDrive(dh);
      return;
    }
    const id = `${dest.id}-${slug(dh.name)}`;
    if (routes.some((r) => r.id === id || r.name === dh.name)) return;
    routes.push({
      id,
      name: dh.name,
      activity: 'hiking',
      nights: 0,
      distanceMi: dh.distanceMi,
      elevationFt: dh.elevationFt,
      lat: dh.lat,
      lon: dh.lon,
      difficulty: dh.distanceMi >= 10 ? 'Hard' : dh.distanceMi >= 4 ? 'Moderate' : 'Easy',
      summary: dh.summary || null,
      transport: {
        toTrailhead: `Drive or take the park shuttle to the ${dh.name} trailhead.`,
        fromTrailhead: 'Return to your lodging by the same route.',
        notes: 'Start early; carry water.',
      },
      verified: true,
      sources: ['classic-corridor'],
    });
  };

  // Classic corridor first — matched by id/alias + location, never substring bleed
  const classic = classicRouteForNights(corridor, trailNights, dest.name);
  if (classic) {
    routes.push(classic);
    for (const dh of classic.dayHikes || []) pushClassicDayHike(dh);
  } else {
    // Day-hike-only corridors (e.g. Big Bend) still contribute marquee trails.
    for (const dh of corridor?.dayHikes || []) pushClassicDayHike(dh);
    for (const s of corridor?.sights || []) pushScenicDrive(typeof s === 'string' ? { name: s } : s);
    // Try a proximity-valid OSM camp chain (camps already location-filtered)
    const dayHikeNames = trails.filter(
      (t) =>
        (t.distanceMi == null || t.distanceMi <= 16) &&
        !isScenicDriveName(t.name, t.osmTags || t.tags) &&
        (t.source === 'guide' ||
          isTrailStopName(t.name, t.osmTags || t.tags) ||
          /trail|hike|path|falls|dome|loop|creek|rim|walk|lake|overlook/i.test(t.name)),
    );
    const via =
      trails.find((t) => /appalachian|west rim|highline|continental divide|pct/i.test(t.name))?.name ||
      dayHikeNames[0]?.name ||
      'named park trail';

    const chain = chainOsmCamps(features, trailhead, trailNights, dest);
    if (chain && chain.length >= trailNights + 2) {
      const segments = segmentsFromChain(chain, via, dest.name, transportIn);
      const totalMi = segments.reduce((a, s) => a + s.distanceMi, 0);
      const totalElev = segments.reduce((a, s) => a + s.elevationFt, 0);
      routes.unshift({
        id: `${dest.id}-osm-chain`,
        name: `${via} multi-night plan`,
        activity: 'backpacking',
        nights: trailNights,
        distanceMi: Math.round(totalMi * 10) / 10,
        elevationFt: totalElev,
        difficulty: trailNights >= 4 ? 'Hard' : 'Moderate–Hard',
        summary: `Proximity-chained named camps from OSM along ${via}. Distances from map geometry (straight-line × trail factor).`,
        transport: {
          toTrailhead: transportIn,
          fromTrailhead: `Return from ${chain[chain.length - 1].name}.`,
          notes: 'Wilderness permits may be required.',
        },
        segments,
        verified: true,
        estimated: true,
        sources: ['osm'],
      });
    }

    for (const t of dayHikeNames.slice(0, 4)) {
      if (isScenicDriveName(t.name, t.osmTags || t.tags)) {
        pushScenicDrive(t);
        continue;
      }
      const mi = t.distanceMi || 5;
      routes.push({
        id: `${dest.id}-${slug(t.name)}`,
        name: t.name,
        activity: 'hiking',
        nights: 0,
        distanceMi: mi,
        elevationFt: t.elevationFt || estimateElevation(mi),
        lat: t.lat,
        lon: t.lon,
        difficulty: mi >= 10 ? 'Hard' : mi >= 4 ? 'Moderate' : 'Easy',
        summary: null,
        transport: {
          toTrailhead: `Take local transit or a short drive from ${dest.name} to the start of ${t.name}.`,
          fromTrailhead: `Return to ${dest.name} the same way.`,
          notes: 'Start early; carry water.',
        },
        verified: true,
        sources: [t.source],
      });
    }
  }

  for (const d of features.scenicDrives || []) pushScenicDrive(d);
  for (const s of corridor?.sights || []) pushScenicDrive(typeof s === 'string' ? { name: s } : s);
  // Curated outdoors ideas that are drives (Ross Maxwell, Fig Tree Drive, etc.)
  for (const name of dest.itineraryIdeas?.outdoors || []) {
    if (isScenicDriveName(name)) pushScenicDrive({ name, source: 'ideas' });
  }

  return {
    routes,
    hasVerifiedBackpacking: routes.some((r) => r.activity === 'backpacking'),
    hasVerifiedDayHikes: routes.some((r) => r.activity === 'hiking'),
    trailhead: classic?.segments?.[0]?.start || trailhead,
    transportIn: classic?.transport?.toTrailhead || transportIn,
  };
}

function slug(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

/**
 * Build itinerary ideas from real attraction/trail names + optional city themes.
 */
export function buildGroundedIdeas(dest, features, routes) {
  const trails = (features.trails || [])
    .map((t) => t.name)
    .filter((n) => !isScenicDriveName(n));
  const attractions = filterVisitableNames(features.attractions || []);
  const dayHikes = (routes || [])
    .filter((r) => r.activity === 'hiking' && !isScenicDriveName(r.name))
    .map((r) => r.name);
  const driveNames = [
    ...(features.scenicDrives || []).map((d) => d.name),
    ...(routes || []).filter((r) => r.activity === 'scenic_drive').map((r) => r.name),
  ].filter(Boolean);
  const themes = features.themes || cityDayThemes(dest.name);
  const meta = features.attractionMeta || {};

  const hikeList = filterVisitableNames([...new Set([...dayHikes, ...trails])], { kind: 'trail' })
    .filter(
      (n) =>
        !isScenicDriveName(n) &&
        !isPlaceholderItem(n) &&
        (isTrailStopName(n) || /trail|hike|path|loop|walk|trek|overlook|peak|summit/i.test(n)),
    )
    .slice(0, 10);
  // Flatten themed items first so we have more unique attractions
  const themedItems = themes ? themes.flatMap((t) => t.items) : [];
  const sightList = filterVisitableNames([...new Set([...themedItems, ...attractions])])
    .filter((n) => !isScenicDriveName(n) && !isPlaceholderItem(n))
    .slice(0, 24);
  const guide = cityOutdoorGuide(dest.name);
  const pick = (re, fallback) => {
    const hits = sightList.filter((s) => re.test(s));
    return hits.length >= 2 ? hits : fallback;
  };
  const cityList = guide?.city || pick(/museum|market|gallery|district|quarter|old town|street|neighbo|plaza|square|night|food|caf|village|harbour|harbor|dockyard/i, sightList);
  const outdoorBase =
    guide?.outdoors ||
    pick(/lake|park|garden|river|falls|meadow|beach|grove|forest|island|cove|canyon|view|lookout|heights/i, sightList.slice(0, 8));
  const outdoorList = [
    ...new Set([
      ...driveNames.filter((n) => isHeadlineScenicDrive(n)),
      ...outdoorBase.filter((n) => !isScenicDriveName(n) || isHeadlineScenicDrive(n)),
    ]),
  ];
  // Beach bucket: real beaches / snorkel sites only — not historic dockyards or harbours.
  const beachList = pick(
    /beach|reef|snorkel|stingray|cove|catamaran|(half moon|darkwood|galleon)\s*bay/i,
    outdoorList.filter((s) => /beach|reef|snorkel|stingray|cove/i.test(s)),
  );
  // Enrich beach list with OSM beaches tagged as such
  for (const [n, m] of Object.entries(meta)) {
    if ((m.kind === 'beach' || /beach|bay/i.test(n)) && !beachList.includes(n) && isVisitablePoi(n)) {
      beachList.push(n);
    }
  }

  // Attach ferry tips for any inter-island attractions that remain
  const ferryTips = sightList
    .map((n) => meta[n]?.interIsland || needsInterIslandTransfer(dest.name, n).tip)
    .filter(Boolean);

  return {
    highlights: [...beachList.slice(0, 2), ...sightList.slice(0, 2), ...hikeList.slice(0, 1)].filter(Boolean).slice(0, 3),
    dayThemes: themes,
    ferryTips: [...new Set(ferryTips)].slice(0, 3),
    itineraryIdeas: {
      sightseeing: sightList,
      hiking: hikeList.length
        ? hikeList
        : isCoastalPlace(dest.name)
          ? beachList.slice(0, 2)
          : [],
      outdoors: outdoorList.length ? outdoorList : beachList,
      city: cityList,
      backpacking: hikeList.slice(0, 2),
      beach: beachList.length
        ? beachList
        : outdoorList.filter((s) => /beach|reef|snorkel|stingray|cove/i.test(s)),
    },
    noVerifiedRouteNote: null,
  };
}
