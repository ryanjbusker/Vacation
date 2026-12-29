/**
 * Resolve the real arrival airport for a destination.
 * Prefer Wikidata aerodromes in/near the place, then a curated map for
 * common islands and parks. Never invent a drive from a mainland hub to an island.
 */

import { runSparql, USER_AGENT } from './wikidata.js';
import { haversineMi } from './osm.js';

/** Curated IATA for islands / parks where Wikidata may be slow or ambiguous. */
export const CURATED_ARRIVAL_AIRPORTS = [
  {
    // Caribbean Antigua & Barbuda only — not Antigua Guatemala
    re: /\bantigua and barbuda\b|\bbarbuda\b|(?:\bantigua\b(?![^\n]{0,40}\bguatemala\b))/i,
    code: 'ANU',
    name: 'V. C. Bird International Airport',
    lat: 17.1367,
    lon: -61.7931,
    island: true,
  },
  {
    re: /\bst\.?\s*john'?s\b.*(?:antigua and barbuda|antigua)|english harbour/i,
    code: 'ANU',
    name: 'V. C. Bird International Airport',
    lat: 17.1367,
    lon: -61.7931,
    island: true,
  },
  {
    re: /\bantigua guatemala\b|\bguatemala\b.*\bantigua\b/i,
    code: 'GUA',
    name: 'La Aurora International Airport (GUA)',
    lat: 14.5833,
    lon: -90.5275,
    island: false,
  },
  {
    re: /\bbarbados|\bbridgetown\b/i,
    code: 'BGI',
    name: 'Grantley Adams International Airport',
    lat: 13.0746,
    lon: -59.4925,
    island: true,
  },
  {
    re: /\bjamaica|\bkingston\b|\bmontego\b/i,
    code: 'MBJ',
    name: 'Sangster International Airport',
    lat: 18.5037,
    lon: -77.9134,
    island: true,
  },
  {
    re: /\byosemite\b/i,
    code: 'FAT',
    name: 'Fresno Yosemite International (FAT) or Mammoth (MMH)',
    lat: 36.7762,
    lon: -119.7181,
    island: false,
  },
  {
    re: /\bglacier national\b|\bkalispell\b/i,
    code: 'FCA',
    name: 'Glacier Park International / Kalispell (FCA)',
    lat: 48.3105,
    lon: -114.256,
    island: false,
  },
  {
    re: /\bzion\b|\bst\.?\s*george\b/i,
    code: 'SGU',
    name: 'St. George (SGU) or Las Vegas (LAS)',
    lat: 37.0364,
    lon: -113.5103,
    island: false,
  },
  {
    re: /\bsmoky|\bsmokies\b|\bknoxville\b/i,
    code: 'TYS',
    name: 'Knoxville (TYS) or Asheville (AVL)',
    lat: 35.811,
    lon: -83.994,
    island: false,
  },
  {
    re: /\bbanff\b|\bcalgary\b/i,
    code: 'YYC',
    name: 'Calgary (YYC)',
    lat: 51.1215,
    lon: -114.0076,
    island: false,
  },
  {
    re: /\bdubrovnik\b/i,
    code: 'DBV',
    name: 'Dubrovnik Airport (DBV)',
    lat: 42.5614,
    lon: 18.2682,
    island: false,
  },
  {
    re: /\bkyoto\b|\bosaka\b/i,
    code: 'KIX',
    name: 'Kansai International (KIX) or Itami (ITM)',
    lat: 34.4347,
    lon: 135.244,
    island: false,
  },
  {
    re: /\bprague\b/i,
    code: 'PRG',
    name: 'Prague (PRG)',
    lat: 50.1008,
    lon: 14.26,
    island: false,
  },
  {
    re: /\bbarcelona\b/i,
    code: 'BCN',
    name: 'Barcelona (BCN)',
    lat: 41.2971,
    lon: 2.0785,
    island: false,
  },
];

/** Origin / airline-hub codes that must never be treated as the destination airport. */
const ORIGIN_HUB_CODES = new Set([
  'JFK',
  'EWR',
  'LGA',
  'ATL',
  'ORD',
  'DFW',
  'IAH',
  'LAX',
  'SFO',
  'MIA',
  'BOS',
  'SEA',
  'DEN',
  'CLT',
  'PHX',
  'LAS',
  'MCO',
  'YYZ',
  'YUL',
  'LGW',
  'LHR',
  'FRA',
  'CDG',
  'AMS',
  'MAD',
  'FCO',
]);

function parseWktPoint(value) {
  if (!value || typeof value !== 'string') return null;
  const m = value.match(/Point\(([-\d.]+)\s+([-\d.]+)\)/);
  if (!m) return null;
  return { lon: Number(m[1]), lat: Number(m[2]) };
}

function curatedHit(dest) {
  const blob = `${dest?.name || ''} ${dest?.region || ''} ${dest?.wikiTitle || ''}`;
  return CURATED_ARRIVAL_AIRPORTS.find((a) => a.re.test(blob)) || null;
}

/**
 * Look up aerodromes for a country / place via Wikidata.
 */
export async function fetchWikidataAirports(dest, { timeoutMs = 8000 } = {}) {
  const name = String(dest?.name || '').split(/[,(]/)[0].trim();
  if (!name || name.length < 3) return [];
  const safe = name.replace(/"/g, '');
  const qid = dest?.qid ? String(dest.qid) : null;

  const query = qid
    ? `
SELECT DISTINCT ?airport ?airportLabel ?iata ?coord WHERE {
  ?airport wdt:P31/wdt:P279* wd:Q1248784 .
  { ?airport wdt:P17 wd:${qid} } UNION { ?airport wdt:P131* wd:${qid} } UNION { ?airport wdt:P276 wd:${qid} }
  OPTIONAL { ?airport wdt:P238 ?iata }
  OPTIONAL { ?airport wdt:P625 ?coord }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 12`
    : `
SELECT DISTINCT ?airport ?airportLabel ?iata ?coord WHERE {
  ?airport wdt:P31/wdt:P279* wd:Q1248784 ;
           rdfs:label ?alabel .
  FILTER(LANG(?alabel) = "en")
  FILTER(CONTAINS(LCASE(?alabel), LCASE("${safe.split(' ')[0]}")))
  OPTIONAL { ?airport wdt:P238 ?iata }
  OPTIONAL { ?airport wdt:P625 ?coord }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 8`;

  try {
    const data = await runSparql(query, timeoutMs);
    const rows = data?.results?.bindings || [];
    return rows
      .map((r) => {
        const pt = parseWktPoint(r.coord?.value);
        return {
          code: (r.iata?.value || '').toUpperCase() || null,
          name: r.airportLabel?.value || 'Airport',
          lat: pt?.lat ?? null,
          lon: pt?.lon ?? null,
          qid: (r.airport?.value || '').split('/').pop() || null,
          source: 'wikidata',
        };
      })
      .filter((a) => a.code || (a.lat != null && a.lon != null));
  } catch (err) {
    console.warn('fetchWikidataAirports failed', err.message);
    return [];
  }
}

/**
 * OSM aerodrome nodes near the destination.
 */
export async function fetchOsmAerodromes(dest, { timeoutMs = 7000 } = {}) {
  if (dest?.lat == null || dest?.lon == null) return [];
  const lat = Number(dest.lat);
  const lon = Number(dest.lon);
  const pad = 0.45;
  const box = `${lat - pad},${lon - pad},${lat + pad},${lon + pad}`;
  const query = `
[out:json][timeout:6];
(
  node["aeroway"="aerodrome"]["iata"](${box});
  way["aeroway"="aerodrome"]["iata"](${box});
);
out tags center 8;
`;
  const mirrors = [
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass-api.de/api/interpreter',
  ];
  for (const mirror of mirrors) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(mirror, {
        method: 'POST',
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: ctrl.signal,
      });
      if (!res.ok) continue;
      const data = await res.json();
      return (data.elements || [])
        .map((el) => {
          const tags = el.tags || {};
          const center = el.center || { lat: el.lat, lon: el.lon };
          return {
            code: String(tags.iata || '').toUpperCase() || null,
            name: tags['name:en'] || tags.name || `${tags.iata} Airport`,
            lat: center.lat,
            lon: center.lon,
            source: 'osm',
          };
        })
        .filter((a) => a.code && a.lat != null);
    } catch {
      /* try next mirror */
    } finally {
      clearTimeout(t);
    }
  }
  return [];
}

function scoreAirport(airport, dest) {
  let score = 0;
  if (airport.code && !ORIGIN_HUB_CODES.has(airport.code)) score += 40;
  if (airport.code && ORIGIN_HUB_CODES.has(airport.code)) score -= 80;
  if (/international/i.test(airport.name || '')) score += 15;
  if (dest?.lat != null && airport.lat != null) {
    const mi = haversineMi(dest, airport);
    if (mi != null && mi < 80) score += Math.max(0, 40 - mi);
    if (mi != null && mi > 200) score -= 30;
  }
  return score;
}

/**
 * Resolve the best arrival airport for tips and flight-distance estimates.
 */
export async function resolveArrivalAirport(dest, { timeoutMs = 8000 } = {}) {
  const curated = curatedHit(dest);
  if (curated) {
    return {
      code: curated.code,
      name: curated.name,
      lat: curated.lat,
      lon: curated.lon,
      island: curated.island,
      source: 'curated',
      label: `${curated.name} (${curated.code})`,
    };
  }

  const [wd, osm] = await Promise.all([
    fetchWikidataAirports(dest, { timeoutMs: Math.min(timeoutMs, 7000) }),
    fetchOsmAerodromes(dest, { timeoutMs: Math.min(timeoutMs, 6000) }),
  ]);

  const candidates = [...wd, ...osm]
    .filter((a) => a.code && !ORIGIN_HUB_CODES.has(a.code))
    .sort((a, b) => scoreAirport(b, dest) - scoreAirport(a, dest));

  const best = candidates[0];
  if (best) {
    const blob = `${dest?.name || ''} ${dest?.region || ''} ${dest?.extract || ''}`;
    const island =
      /\bisland|archipelago|caribbean|barbuda|hawaii|maldives/i.test(blob) ||
      (/\bantigua\b/i.test(blob) && !/\bguatemala\b/i.test(blob));
    return {
      ...best,
      island,
      source: best.source || 'live',
      label: `${best.name}${best.code ? ` (${best.code})` : ''}`,
    };
  }

  return null;
}

/**
 * Extract a destination IATA from Wikivoyage / wiki transport text.
 * Prefers {{IATA|XXX}} and marker templates; ignores airline origin hubs.
 */
export function extractDestinationIata(wikitext = '') {
  const text = String(wikitext || '');
  const fromTemplate = [...text.matchAll(/\{\{\s*IATA\s*\|\s*([A-Z]{3})\s*\}\}/gi)].map((m) =>
    m[1].toUpperCase(),
  );
  const fromMarker = [
    ...text.matchAll(/\{\{marker[^}]*\|[^}]*iata\s*=\s*([A-Z]{3})/gi),
  ].map((m) => m[1].toUpperCase());
  const codes = [...fromTemplate, ...fromMarker].filter((c) => !ORIGIN_HUB_CODES.has(c));
  if (codes.length) return codes[0];

  // Fallback: first 3-letter code that is not a known origin hub
  const bare = [...text.matchAll(/\b([A-Z]{3})\b/g)].map((m) => m[1]);
  return bare.find((c) => !ORIGIN_HUB_CODES.has(c)) || null;
}

/**
 * Build a short arrival tip. Never suggests driving from a mainland hub to an island.
 */
export function buildArrivalTransportTip(dest, airport, { localHint = null } = {}) {
  const place = (dest?.name || 'your destination').split(',')[0].trim();
  if (!airport) {
    return `Fly into the nearest airport serving ${place}, then take a taxi or shuttle to your lodging.`;
  }
  const fly = `Fly into ${airport.label || `${airport.name} (${airport.code})`}.`;
  if (airport.island || /\bisland|archipelago|caribbean/i.test(`${place} ${dest?.region || ''}`)) {
    return `${fly} Take a taxi or resort shuttle to your lodging — there is no drive from mainland hubs.`;
  }
  if (localHint && localHint.length > 20 && localHint.length < 160 && !/jfk|ewr|lhr|lgw/i.test(localHint)) {
    return `${fly} ${localHint.replace(/\.$/, '')}.`;
  }
  return `${fly} Drive or take a shuttle to the main entrance or lodging for ${place}.`;
}

/**
 * Whether two named places look like separate islands that need a ferry/flight.
 */
export function needsInterIslandTransfer(destName, attractionName) {
  const dest = String(destName || '').toLowerCase();
  const attr = String(attractionName || '').toLowerCase();
  if (!dest || !attr) return false;
  // Antigua ↔ Barbuda
  if (/\bantigua\b/.test(dest) && /\bbarbuda\b/.test(attr) && !/\bantigua\b/.test(attr)) {
    return {
      needed: true,
      tip: 'Barbuda is a separate island — budget a ferry (~90 min) or short flight from Antigua, or keep the day on Antigua.',
    };
  }
  if (/\bbarbuda\b/.test(dest) && /\bantigua\b/.test(attr) && !/\bbarbuda\b/.test(attr)) {
    return {
      needed: true,
      tip: 'Antigua is a separate island — include the ferry or flight, or stay on Barbuda for the day.',
    };
  }
  return { needed: false, tip: null };
}

export function isOriginHubCode(code) {
  return ORIGIN_HUB_CODES.has(String(code || '').toUpperCase());
}
