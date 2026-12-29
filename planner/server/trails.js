/**
 * Ground live itineraries in real named trails & attractions from
 * OSM Overpass, Wikidata, Wikipedia, and Wikivoyage.
 */

import { USER_AGENT, fetchJson, runSparql } from './wikidata.js';
import { fetchOsmTrailFeatures, haversineMi } from './osm.js';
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
export async function fetchWikidataTrails(placeName) {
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
    const data = await runSparql(query, 28000);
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

/**
 * Wikipedia search for trails / attractions near a place.
 * Queries are scoped to the place name only — no cross-park keywords (JMT, High Sierra).
 */
export async function fetchWikipediaTrailMentions(placeName) {
  const place = (placeName || '').trim();
  if (place.length < 3) return [];
  const queries = [
    `"${place}" (trail OR hike OR hiking)`,
    `"${place}" (backpacking OR trek OR overlook OR lake)`,
  ];
  const tokens = placeRelevanceTokens(place);
  const seen = new Set();
  const out = [];
  for (const qRaw of queries) {
    try {
      const data = await getJson(
        `${WIKI_API}?action=query&list=search&srsearch=${encodeURIComponent(qRaw)}&srlimit=12&format=json&origin=*`,
      );
      for (const s of data.query?.search || []) {
        if (seen.has(s.title)) continue;
        seen.add(s.title);
        if (/disambiguation|list of|^hiking$/i.test(s.title)) continue;
        if (nameBelongsToOtherPark(s.title, place)) continue;
        const blob = `${s.title} ${(s.snippet || '').replace(/<[^>]+>/g, '')}`.toLowerCase();
        // Require at least one distinctive place token in title or snippet
        if (tokens.length && !tokens.some((t) => blob.includes(t))) continue;
        out.push({
          source: 'wikipedia',
          name: s.title,
          kind: /trail|hike|path|walk|trek|circuit|route|overlook|lake/i.test(s.title)
            ? 'trail'
            : 'attraction',
          snippet: (s.snippet || '').replace(/<[^>]+>/g, ''),
          wikiTitle: s.title,
          distanceMi: null,
          elevationFt: null,
        });
      }
    } catch (err) {
      console.warn('wiki trail search failed', err.message);
    }
  }
  return out;
}

/**
 * Wikivoyage: transport blurb + see/do names from page summary / parse.
 */
export async function fetchWikivoyage(placeName) {
  const title = placeName.split(/[,(]/)[0].trim();
  const out = { transport: null, see: [], sleep: [], eat: [], title: null };
  try {
    const summary = await getJson(`${VOYAGE_SUMMARY}/${encodeURIComponent(title.replace(/ /g, '_'))}`, 12000);
    if (summary?.title && summary.type !== 'disambiguation') {
      out.title = summary.title;
      out.extract = summary.extract || '';
    }
  } catch {
    /* optional */
  }

  try {
    // Pull "Get in" + "See" section indexes
    const sections = await getJson(
      `${VOYAGE_API}?action=parse&page=${encodeURIComponent(out.title || title)}&prop=sections&format=json`,
      12000,
    );
    const secs = sections.parse?.sections || [];
    const getIn = secs.find((s) => /get in|arrive/i.test(s.line));
    const see = secs.find((s) => /^see$/i.test(s.line) || /see and do|attractions/i.test(s.line));
    const doSec = secs.find((s) => /^do$/i.test(s.line) || /hike|outdoor/i.test(s.line));

    if (getIn) {
      const parsed = await getJson(
        `${VOYAGE_API}?action=parse&page=${encodeURIComponent(out.title || title)}&prop=wikitext&section=${getIn.index}&format=json`,
        12000,
      );
      const wt = parsed.parse?.wikitext?.['*'] || '';
      out.transport = summarizeTransport(wt, title);
    }

    for (const sec of [see, doSec].filter(Boolean)) {
      const parsed = await getJson(
        `${VOYAGE_API}?action=parse&page=${encodeURIComponent(out.title || title)}&prop=wikitext&section=${sec.index}&format=json`,
        12000,
      );
      const wt = parsed.parse?.wikitext?.['*'] || '';
      out.see.push(...extractListingNames(wt).slice(0, 8));
    }
  } catch (err) {
    console.warn('wikivoyage parse failed', err.message);
  }

  out.see = [...new Set(out.see)].slice(0, 10);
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

const IATA_HINTS = [
  { re: /dubrovnik|dbv\b/i, code: 'DBV', label: 'Dubrovnik Airport (DBV)' },
  { re: /yosemite|fresno|fat\b/i, code: 'FAT', label: 'Fresno Yosemite (FAT) or Mammoth (MMH)' },
  { re: /smoky|knoxville|tys\b/i, code: 'TYS', label: 'Knoxville (TYS) or Asheville (AVL)' },
  { re: /zion|st\.?\s*george|sgu\b/i, code: 'SGU', label: 'St. George (SGU) or Las Vegas (LAS)' },
  { re: /glacier national|kalispell|flathead|fca\b/i, code: 'FCA', label: 'Glacier Park International / Kalispell (FCA)' },
  { re: /prague|prg\b/i, code: 'PRG', label: 'Prague (PRG)' },
  { re: /barcelona|bcn\b/i, code: 'BCN', label: 'Barcelona (BCN)' },
  { re: /banff|calgary|yyc\b/i, code: 'YYC', label: 'Calgary (YYC)' },
];

/**
 * Return 1–2 clean transport lines: airport (IATA), drive/shuttle, entrance.
 * Never return airline lists, landing-strip trivia, or wiki markup.
 */
function summarizeTransport(wikitext, place) {
  const classic = classicTransportBlurb(place);
  if (classic) return classic;

  const blob = stripWikiMarkup(wikitext);
  const iataMatch = blob.match(/\b([A-Z]{3})\b/);
  const hint = IATA_HINTS.find((h) => h.re.test(place) || h.re.test(blob));
  const airportLine = hint
    ? `Fly into ${hint.label}.`
    : iataMatch
      ? `Fly into ${iataMatch[1]}.`
      : `Fly into the nearest major airport serving ${place}.`;

  const lines = String(wikitext || '')
    .split('\n')
    .map((l) => stripWikiMarkup(l.replace(/^[*#:;\s]+/, '')))
    .filter((l) => l.length > 30);

  const junk = (l) =>
    /landing strip|airline|seasonal\)|aer lingus|aeroflot|bmibaby|no gas\/petrol|thumb|your own boat|marina|immi?grat/i.test(
      l,
    ) || (l.split(',').length >= 4 && /air/i.test(l));

  const shuttle = lines.find(
    (l) => /shuttle|transfer|bus from the airport|airport bus|taxi to/i.test(l) && !junk(l),
  );
  const road = lines.find(
    (l) => /highway|entrance|drive|route \d|road to|visitor center|pile gate|old town/i.test(l) && !junk(l),
  );

  const second = shuttle
    ? `${shuttle.slice(0, 120).replace(/\.$/, '')}.`
    : road
      ? `${road.slice(0, 120).replace(/\.$/, '')}.`
      : `Drive or take a shuttle to the main entrance or old town for ${place}.`;

  return `${airportLine} ${second}`;
}

function extractListingNames(wikitext) {
  const names = [];
  const re = /\{\{\s*(?:see|do|listing|sleep|eat)[\s\S]*?\|\s*name\s*=\s*([^}|\n]+)/gi;
  let m;
  while ((m = re.exec(wikitext))) {
    const n = m[1].trim();
    if (n && n.length < 80) names.push(n);
  }
  // Also [[Link]] headings
  const linkRe = /'''\[\[([^\]|]+)(?:\|[^\]]+)?\]\]'''/g;
  while ((m = linkRe.exec(wikitext))) {
    names.push(m[1].trim());
  }
  return names;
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

export async function gatherPlaceFeatures(dest, { timeoutMs = 8000 } = {}) {
  const lat = dest.lat ?? null;
  const lon = dest.lon ?? null;
  const name = dest.name;
  const hasClassic = Boolean(findClassicCorridor(name, dest));

  // Classic corridors already ship named camps/trails/transport — skip network I/O.
  if (hasClassic) {
    const corridor = findClassicCorridor(name, dest);
    return {
      trails: [],
      trailheads: [],
      camps: [],
      attractions: (corridor.sights || []).map((s) => s.name),
      points: knownPlacePoints(name, dest),
      transport: classicTransportBlurb(name, dest),
      osmError: null,
      voyageTitle: null,
      themes: cityDayThemes(name),
      classic: true,
    };
  }

  const guide = cityOutdoorGuide(name);
  if (guide) {
    return {
      trails: guide.hikes.map((h) => ({ ...h, source: 'guide', kind: 'trail' })),
      trailheads: [],
      camps: [],
      attractions: (cityDayThemes(name) || []).flatMap((th) => th.items),
      transport: classicTransportBlurb(name, dest),
      osmError: null,
      voyageTitle: null,
      themes: cityDayThemes(name),
      points: knownPlacePoints(name, dest),
    };
  }

  const tasks = [
    fetchOsmTrailFeatures({ lat, lon, nameHint: name, timeoutMs }),
    fetchWikidataTrails(name),
    fetchWikipediaTrailMentions(name),
    fetchWikivoyage(name),
  ];

  const settled = await Promise.allSettled(
    tasks.map((p) =>
      Promise.race([
        p,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`feature gather timeout ${timeoutMs}ms`)), timeoutMs + 500),
        ),
      ]),
    ),
  );

  const osm = settledValue(settled[0], { routes: [], trailheads: [], camps: [], error: 'osm-timeout' });
  const wdTrails = settledValue(settled[1], []);
  const wikiMentions = settledValue(settled[2], []);
  const voyage = settledValue(settled[3], { transport: null, see: [], title: null });

  const trailMap = new Map();
  const addTrail = (t) => {
    if (!t?.name) return;
    if (nameBelongsToOtherPark(t.name, name, dest)) return;
    if (!nearDestination(t, dest, 30)) return;
    const key = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!key) return;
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
    ...(osm.routes || []).filter((t) => nearDestination(t, dest, 25)),
    ...wdTrails,
    ...wikiMentions.filter((x) => x.kind === 'trail'),
  ].forEach(addTrail);

  // Filter out the park itself as a "trail"
  const placeKey = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  let trails = [...trailMap.values()].filter((t) => {
    const k = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    return k !== placeKey && !/^list of/i.test(t.name);
  });

  // Prefer items that look like trails
  trails.sort((a, b) => {
    const score = (t) =>
      (/trail|path|loop|creek|falls|dome|rim|trek|lake|overlook/i.test(t.name) ? 5 : 0) +
      (t.distanceMi ? 3 : 0) +
      (t.source?.includes('osm') ? 2 : 0) +
      (t.source?.includes('wikidata') ? 2 : 0);
    return score(b) - score(a);
  });

  const noiseAttraction = (n) =>
    /picnic area|landscape viewing|dalmatinerbahn|scenery stop|gateway town dinner|stargazing|recovery|\boffice\b|\bprefecture\b|\bagency\b|\buniversity\b|\brailway station\b/i.test(
      n,
    ) || n.toLowerCase().replace(/[^a-z0-9]+/g, '') === placeKey;

  const attractions = [
    ...voyage.see,
    ...wikiMentions.filter((x) => x.kind === 'attraction').map((x) => x.name),
  ]
    .map((n) => stripWikiMarkup(n).replace(/[,;:.\s]+$/, ''))
    .filter((n) => n && n.length > 2 && n.length < 80 && !noiseAttraction(n))
    .filter((n) => !nameBelongsToOtherPark(n, name, dest))
    .filter((n, i, arr) => arr.findIndex((x) => x.toLowerCase() === n.toLowerCase()) === i);

  const transport = classicTransportBlurb(name, dest) || voyage.transport;

  return {
    trails: trails.slice(0, 12),
    trailheads: (osm.trailheads || []).filter((t) => nearDestination(t, dest, 25)),
    camps: (osm.camps || []).filter((c) => nearDestination(c, dest, 25)),
    attractions: attractions.slice(0, 16),
    transport,
    osmError: osm.error || null,
    voyageTitle: voyage.title,
    themes: cityDayThemes(name),
    points: Object.fromEntries(
      [...trails, ...(osm.trailheads || []), ...(osm.camps || [])]
        .filter((f) => f.name && f.lat != null && f.lon != null)
        .map((f) => [f.name, { lat: f.lat, lon: f.lon }]),
    ),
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
    (t) => !nameBelongsToOtherPark(t.name, dest.name, dest) && nearDestination(t, dest, 30),
  );
  const trailhead = pickTrailhead(features, dest.name, dest);
  const transportIn =
    features.transport ||
    `Travel to the gateway for ${dest.name}, then shuttle or vehicle to ${trailhead}.`;
  const routes = [];

  const corridor = findClassicCorridor(dest.name, dest);
  const trailNights = Math.min(Math.max(2, nights - 1), 5);

  // Classic corridor first — matched by id/alias + location, never substring bleed
  const classic = classicRouteForNights(corridor, trailNights, dest.name);
  if (classic) {
    routes.push(classic);
    for (const dh of classic.dayHikes || []) {
      routes.push({
        id: `${dest.id}-${slug(dh.name)}`,
        name: dh.name,
        activity: 'hiking',
        nights: 0,
        distanceMi: dh.distanceMi,
        elevationFt: dh.elevationFt,
        lat: dh.lat,
        lon: dh.lon,
        difficulty: dh.distanceMi >= 10 ? 'Hard' : dh.distanceMi >= 4 ? 'Moderate' : 'Easy',
        summary: `Named day hike associated with ${dest.name}.`,
        transport: {
          toTrailhead: `Drive or take the park shuttle to the ${dh.name} trailhead.`,
          fromTrailhead: 'Return to your lodging by the same route.',
          notes: 'Start early; carry water.',
        },
        verified: true,
        sources: ['classic-corridor'],
      });
    }
  } else {
    // Try a proximity-valid OSM camp chain (camps already location-filtered)
    const dayHikeNames = trails.filter(
      (t) =>
        (t.distanceMi == null || t.distanceMi <= 16) &&
        (t.source === 'guide' || /trail|hike|path|falls|dome|loop|creek|rim|walk|lake|overlook/i.test(t.name)),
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
        summary: `Named day hike near ${dest.name}.`,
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
  const trails = (features.trails || []).map((t) => t.name);
  const attractions = (features.attractions || []).filter(Boolean);
  const dayHikes = (routes || []).filter((r) => r.activity === 'hiking').map((r) => r.name);
  const themes = features.themes || cityDayThemes(dest.name);

  const hikeList = [...new Set([...dayHikes, ...trails])].slice(0, 8);
  // Flatten themed items first so we have more unique attractions
  const themedItems = themes ? themes.flatMap((t) => t.items) : [];
  const sightList = [...new Set([...themedItems, ...attractions])].slice(0, 24);
  const guide = cityOutdoorGuide(dest.name);
  const pick = (re, fallback) => {
    const hits = sightList.filter((s) => re.test(s));
    return hits.length >= 2 ? hits : fallback;
  };
  const cityList = guide?.city || pick(/museum|market|gallery|district|quarter|old town|street|neighbo|plaza|square|night|food|caf|village/i, sightList);
  const outdoorList = guide?.outdoors || pick(/lake|park|garden|river|falls|meadow|beach|grove|forest|island|cove|canyon|view/i, sightList.slice(0, 6));

  return {
    highlights: [...sightList.slice(0, 2), ...hikeList.slice(0, 2)].slice(0, 3),
    dayThemes: themes,
    itineraryIdeas: {
      sightseeing: sightList,
      hiking: hikeList.length ? hikeList : [`Day hike near ${dest.name}`],
      outdoors: outdoorList,
      city: cityList,
      backpacking: hikeList.slice(0, 2),
    },
    noVerifiedRouteNote: null,
  };
}
