/**
 * Ground live itineraries in real named trails & attractions from
 * OSM Overpass, Wikidata, Wikipedia, and Wikivoyage.
 */

import { USER_AGENT, fetchJson, runSparql } from './wikidata.js';
import { fetchOsmTrailFeatures } from './osm.js';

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
 * Wikidata: hiking trails whose English label mentions the place, or are
 * notable trails commonly associated via Wikipedia search.
 */
export async function fetchWikidataTrails(placeName) {
  const token = (placeName || '').split(/[,(]/)[0].trim();
  if (!token || token.length < 3) return [];
  const safe = token.replace(/"/g, '');
  // Trails whose label mentions the place, OR trails located in / part of the place entity.
  const query = `
SELECT DISTINCT ?item ?itemLabel ?len ?wiki WHERE {
  {
    ?item wdt:P31/wdt:P279* wd:Q628179 .
    ?item rdfs:label ?label . FILTER(LANG(?label) = "en")
    FILTER(CONTAINS(LCASE(?label), LCASE("${safe}")))
  } UNION {
    ?place rdfs:label "${safe}"@en .
    ?item wdt:P31/wdt:P279* wd:Q628179 .
    { ?item wdt:P276 ?place } UNION { ?item wdt:P131 ?place } UNION { ?item wdt:P361 ?place }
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
      .filter((t) => t.name);
  } catch (err) {
    console.warn('wikidata trails failed', err.message);
    return [];
  }
}

/**
 * Wikipedia search for trails / attractions near a place.
 */
export async function fetchWikipediaTrailMentions(placeName) {
  const queries = [
    `${placeName} trail OR hike OR hiking`,
    `${placeName} (backpacking OR "john muir" OR "high sierra" OR trek OR circuit)`,
  ];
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
        if (/disambiguation|list of/i.test(s.title)) continue;
        out.push({
          source: 'wikipedia',
          name: s.title,
          kind: /trail|hike|path|walk|muir|trek|circuit|route/i.test(s.title)
            ? 'trail'
            : 'attraction',
          snippet: (s.snippet || '').replace(/<[^>]+>/g, ''),
          wikiTitle: s.title,
          distanceMi: /john muir trail/i.test(s.title) ? 211 : null,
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

function summarizeTransport(wikitext, place) {
  const rawLines = String(wikitext || '')
    .split('\n')
    .map((l) => stripWikiMarkup(l.replace(/^[*#:;\s]+/, '')))
    .filter(
      (l) =>
        l.length > 45 &&
        !/^(get in|by car|by plane|by bus|by train|see also)/i.test(l) &&
        !/^thumb\b/i.test(l),
    );
  const isAirlineList = (l) =>
    /\([^)]*seasonal\)/.test(l) || (l.split(',').length >= 4 && /airlines|airways|aer /i.test(l));
  const road = rawLines.find((l) => /highway|road|route \d|entrance|drive|rv/i.test(l) && !isAirlineList(l));
  const shuttle = rawLines.find(
    (l) => /shuttle|transfer|bus station|from the airport/i.test(l) && !isAirlineList(l),
  );
  const airport = rawLines.find(
    (l) => /airport|fly|plane/i.test(l) && !isAirlineList(l) && !/airline list/i.test(l),
  );
  const bus = rawLines.find((l) => /bus|train|rail|ferry/i.test(l) && !isAirlineList(l));
  const parts = [];
  if (road) parts.push(road.slice(0, 220));
  if (shuttle && !parts.includes(shuttle)) parts.push(shuttle.slice(0, 180));
  else if (airport && !parts.length) parts.push(airport.slice(0, 220));
  else if (bus && !parts.includes(bus)) parts.push(bus.slice(0, 180));
  if (!parts.length) {
    const fallback = rawLines.find((l) => !isAirlineList(l)) || rawLines[0];
    if (fallback) parts.push(fallback.slice(0, 220));
  }
  const cleaned = [...new Set(parts.map(stripWikiMarkup).filter(Boolean))];
  return cleaned.length
    ? cleaned.join(' ')
    : `Travel via the nearest commercial airport or regional transit gateway for ${place}; confirm seasonal shuttles.`;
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

/**
 * Aggregate real features for a destination.
 */
export async function gatherPlaceFeatures(dest) {
  const lat = dest.lat ?? null;
  const lon = dest.lon ?? null;
  const name = dest.name;

  const [osm, wdTrails, wikiMentions, voyage] = await Promise.all([
    fetchOsmTrailFeatures({ lat, lon, nameHint: name }),
    fetchWikidataTrails(name),
    fetchWikipediaTrailMentions(name),
    fetchWikivoyage(name),
  ]);

  const trailMap = new Map();
  const addTrail = (t) => {
    if (!t?.name) return;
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

  [...(osm.routes || []), ...wdTrails, ...wikiMentions.filter((x) => x.kind === 'trail')].forEach(addTrail);

  // Filter out the park itself as a "trail"
  const placeKey = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  let trails = [...trailMap.values()].filter((t) => {
    const k = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    return k !== placeKey && !/^list of/i.test(t.name);
  });

  // Prefer items that look like trails
  trails.sort((a, b) => {
    const score = (t) =>
      (/trail|path|loop|creek|falls|dome|rim|muir|high route|trek/i.test(t.name) ? 5 : 0) +
      (t.distanceMi ? 3 : 0) +
      (t.source?.includes('osm') ? 2 : 0) +
      (t.source?.includes('wikidata') ? 2 : 0);
    return score(b) - score(a);
  });

  const attractions = [
    ...voyage.see,
    ...wikiMentions.filter((x) => x.kind === 'attraction').map((x) => x.name),
  ].filter((n, i, arr) => arr.findIndex((x) => x.toLowerCase() === n.toLowerCase()) === i);

  return {
    trails: trails.slice(0, 12),
    trailheads: osm.trailheads || [],
    camps: osm.camps || [],
    attractions: attractions.slice(0, 12),
    transport: voyage.transport,
    osmError: osm.error || null,
    voyageTitle: voyage.title,
  };
}

function pickTrailhead(features, placeName) {
  // Prefer well-known valley / visitor trailheads when present
  const preferred = (features.trailheads || []).find((t) =>
    /happy isles|mist trail|valley|visitor|tunnel|glacier point|whitney|cable/i.test(t.name),
  );
  if (preferred) return preferred.name;
  if (features.trailheads?.length) return features.trailheads[0].name;
  return `${placeName} trailhead / park entrance`;
}

function pickCampsNearTrails(features) {
  const camps = features.camps || [];
  // Prefer backpacker / wilderness / high-country names over distant car campgrounds
  const ranked = [...camps].sort((a, b) => {
    const score = (c) =>
      (/backpack|wilderness|high sierra|little yosemite|sunrise|cathedral|lyell|vogelsang|merced lake/i.test(
        c.name,
      )
        ? 10
        : 0) + (/campground/i.test(c.name) ? -2 : 0);
    return score(b) - score(a);
  });
  return ranked.map((c) => c.name);
}

function estimateElevation(distanceMi) {
  // Plausible class-1/2 trail gain ~250–450 ft per mile for mountain parks
  if (!distanceMi) return 800;
  return Math.round(Math.min(4500, Math.max(400, distanceMi * 320)));
}

/**
 * Build backpacking routes from real named trails, or declare no verified route.
 */
export function buildGroundedRoutes(dest, features, nights) {
  const trails = features.trails || [];
  const camps = features.camps || [];
  const trailhead = pickTrailhead(features, dest.name);
  const transportIn =
    features.transport ||
    `Travel to the gateway community for ${dest.name}, then park shuttle or private vehicle to ${trailhead}.`;
  const routes = [];

  const dayHikes = trails.filter((t) => (t.distanceMi == null || t.distanceMi <= 16) && /trail|path|falls|dome|loop|creek|rim|walk/i.test(t.name));
  const longTrails = trails.filter((t) => (t.distanceMi != null && t.distanceMi >= 12) || /muir|high route|jmt|pct|trek|circuit|traverse/i.test(t.name));

  // Day hikes from real names
  for (const t of dayHikes.slice(0, 4)) {
    const mi = t.distanceMi || 5;
    routes.push({
      id: `${dest.id}-${slug(t.name)}`,
      name: t.name,
      activity: 'hiking',
      nights: 0,
      distanceMi: mi,
      elevationFt: t.elevationFt || estimateElevation(mi),
      difficulty: t.difficulty || (mi >= 8 ? 'Hard' : 'Moderate'),
      summary: `Named trail from open data (${t.source}). Verify current conditions with the park or land manager.`,
      transport: {
        toTrailhead: `Access via ${trailhead}. ${transportIn}`,
        fromTrailhead: `Return to ${trailhead}.`,
        notes: 'Start early; carry water and check weather.',
      },
      verified: true,
      sources: [t.source],
    });
  }

  // Multi-night only when open data supports a long route or named camps + trail.
  // Otherwise leave backpacking empty and let the UI say no verified multi-night route.
  const trailNights = Math.min(Math.max(2, nights - 1), 5);
  const usableLong =
    longTrails[0] ||
    trails.find((t) => (t.distanceMi != null && t.distanceMi >= 20)) ||
    null;
  const canStitch = Boolean(usableLong) || (dayHikes.length >= 1 && camps.length >= 2);

  if (canStitch) {
    const primary = usableLong || dayHikes[0] || trails[0];
    const secondary =
      dayHikes.find((t) => t.name !== primary.name) ||
      trails.find((t) => t.name !== primary.name) ||
      primary;
    const campNames = pickCampsNearTrails(features);
    const segments = buildBackpackingSegments({
      placeName: dest.name,
      primary,
      secondary,
      trailhead,
      campNames,
      trailNights,
      transportIn,
    });
    const totalMi = segments.reduce((a, s) => a + s.distanceMi, 0);
    const totalElev = segments.reduce((a, s) => a + s.elevationFt, 0);
    routes.unshift({
      id: `${dest.id}-grounded-trek`,
      name: `${primary.name} multi-night plan`,
      activity: 'backpacking',
      nights: trailNights,
      distanceMi: Math.round(totalMi * 10) / 10,
      elevationFt: totalElev,
      difficulty: trailNights >= 4 ? 'Hard' : 'Moderate–Hard',
      summary: `Built from named trails in OSM/Wikidata/Wikipedia (${primary.name}${secondary && secondary.name !== primary.name ? `, ${secondary.name}` : ''}). Distances/elevation use tagged values when present, otherwise plausible estimates — confirm on official maps and permits.`,
      transport: {
        toTrailhead: transportIn,
        fromTrailhead: `Return from ${trailhead} to your gateway town via shuttle or private vehicle.`,
        notes: 'Wilderness permits may be required. Segment pacing is a planning estimate using real place names.',
      },
      segments,
      verified: Boolean(usableLong) || camps.length >= 2,
      estimated: true,
      sources: [...new Set([primary.source, secondary?.source, 'osm', 'wikidata'].filter(Boolean))],
    });
  }

  return {
    routes,
    hasVerifiedBackpacking: routes.some((r) => r.activity === 'backpacking'),
    hasVerifiedDayHikes: routes.some((r) => r.activity === 'hiking'),
    trailhead,
    transportIn,
  };
}

function buildBackpackingSegments({ placeName, primary, secondary, trailhead, campNames, trailNights, transportIn }) {
  const days = trailNights + 1;
  const primaryMi = primary.distanceMi || 10;
  // Cap daily mileage for planning; long trails are sampled as a section, not the full length.
  const daily = Math.min(12, Math.max(6, Math.min(primaryMi, 40) / Math.max(trailNights, 1)));
  const segments = [];
  const overnightAt = (idx) => {
    if (!campNames.length) {
      // Distinct, honest labels — never "Camp 1"
      return `${primary.name} backcountry (night ${idx + 1})`;
    }
    return campNames[idx % campNames.length];
  };

  for (let i = 0; i < days; i++) {
    const isFirst = i === 0;
    const isLast = i === days - 1;
    const hikeName = i % 2 === 0 ? primary.name : secondary.name;
    const sleepTonight = overnightAt(i);
    const sleptLast = i === 0 ? trailhead : overnightAt(i - 1);

    if (isFirst) {
      segments.push({
        title: `${trailhead} → ${sleepTonight} via ${hikeName}`,
        start: trailhead,
        end: sleepTonight,
        distanceMi: Math.round(daily * 10) / 10,
        elevationFt: primary.elevationFt ? Math.round(primary.elevationFt / days) : estimateElevation(daily),
        sleep: sleepTonight,
        notes: `Start at ${trailhead}. Follow ${hikeName}. ${transportIn.slice(0, 160)}`,
      });
    } else if (isLast) {
      segments.push({
        title: `${sleptLast} → ${trailhead} via ${hikeName}`,
        start: sleptLast,
        end: trailhead,
        distanceMi: Math.round(daily * 10) / 10,
        elevationFt: estimateElevation(daily * 0.7),
        sleep: `Gateway lodging near ${placeName}`,
        notes: `Hike out on ${hikeName} to ${trailhead}; return by shuttle or vehicle.`,
      });
    } else {
      segments.push({
        title: `${sleptLast} → ${sleepTonight} via ${hikeName}`,
        start: sleptLast,
        end: sleepTonight,
        distanceMi: Math.round(daily * 10) / 10,
        elevationFt: estimateElevation(daily),
        sleep: sleepTonight,
        notes: `Continue on ${hikeName}. Overnight stops use named OSM camps when available.`,
      });
    }
  }
  return segments;
}

function slug(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

/**
 * Build itinerary ideas from real attraction/trail names.
 */
export function buildGroundedIdeas(dest, features, routes) {
  const trails = (features.trails || []).map((t) => t.name);
  const attractions = features.attractions || [];
  const dayHikes = (routes || []).filter((r) => r.activity === 'hiking').map((r) => r.name);

  const hikeList = [...new Set([...dayHikes, ...trails])].slice(0, 6);
  const sightList = [...new Set(attractions)].slice(0, 6);

  return {
    highlights: [...sightList.slice(0, 2), ...hikeList.slice(0, 2)].slice(0, 3),
    itineraryIdeas: {
      sightseeing: sightList.length
        ? sightList
        : [`${dest.name} visitor center`, `${dest.name} main overlook`, 'Sunset viewpoint'],
      hiking: hikeList.length
        ? hikeList
        : [`Signature trail near ${dest.name}`, 'Shorter nature walk'],
      outdoors: [
        sightList[0] || `${dest.name} scenery stop`,
        hikeList[0] || 'Landscape viewing',
        'Picnic area',
      ],
      city: sightList.length
        ? sightList.slice(0, 3)
        : ['Gateway town dinner', 'Old town / main street stroll', 'Local market'],
      backpacking: hikeList.slice(0, 2),
    },
    noVerifiedRouteNote: null,
  };
}
