/**
 * OpenStreetMap Overpass helpers — named hiking routes, trailheads, camps.
 * Uses multiple public mirrors with backoff (no API key).
 */

import { USER_AGENT } from './wikidata.js';

const OVERPASS_MIRRORS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

function bboxAround(lat, lon, padDeg = 0.18) {
  return {
    south: lat - padDeg,
    west: lon - padDeg,
    north: lat + padDeg,
    east: lon + padDeg,
  };
}

/** Miles between two WGS84 points */
export function haversineMi(a, b) {
  if (a?.lat == null || b?.lat == null) return Infinity;
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function padForPlace(nameHint = '') {
  const n = nameHint.toLowerCase();
  // Keep OSM pulls inside ~10–15 mi of the park/city center
  if (n.includes('yosemite')) return 0.16; // ~11 mi
  if (n.includes('smoky') || n.includes('smokies')) return 0.2;
  if (n.includes('zion') || n.includes('banff')) return 0.18;
  return 0.14;
}

async function postOverpass(query, timeoutMs = 8000) {
  let lastErr;
  // One pass over mirrors with a hard per-call timeout (Netlify budget is tight).
  for (const mirror of OVERPASS_MIRRORS) {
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
      const text = await res.text();
      if (!res.ok) {
        lastErr = new Error(`Overpass ${res.status} @ ${mirror}`);
        continue;
      }
      if (/^\s*</.test(text)) {
        lastErr = new Error(`Overpass HTML @ ${mirror}`);
        continue;
      }
      try {
        return JSON.parse(text);
      } catch {
        lastErr = new Error(`Overpass non-JSON @ ${mirror}`);
        continue;
      }
    } catch (err) {
      lastErr = err.name === 'AbortError' ? new Error(`Overpass timeout ${timeoutMs}ms @ ${mirror}`) : err;
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr || new Error('All Overpass mirrors failed');
}

const osmCache = new Map();
const OSM_CACHE_TTL_MS = 10 * 60 * 1000;

function parseDistanceKm(raw) {
  if (raw == null) return null;
  const s = String(raw).trim().toLowerCase();
  const m = s.match(/([\d.]+)/);
  if (!m) return null;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (s.includes('mi')) n *= 1.60934;
  return n;
}

function parseAscentM(raw) {
  if (raw == null) return null;
  const s = String(raw).trim().toLowerCase();
  const m = s.match(/([\d.]+)/);
  if (!m) return null;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (s.includes('ft')) n *= 0.3048;
  return n;
}

/**
 * Query OSM around a lat/lon for hiking routes, path ways, trailheads, camps.
 */
export async function fetchOsmTrailFeatures({ lat, lon, nameHint = '', timeoutMs = 8000 } = {}) {
  if (lat == null || lon == null) return { routes: [], trailheads: [], camps: [] };
  const cacheKey = `${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}:${nameHint}`;
  const cached = osmCache.get(cacheKey);
  if (cached && Date.now() - cached.at < OSM_CACHE_TTL_MS) {
    return cached.value;
  }
  const origin = { lat: Number(lat), lon: Number(lon) };
  const hint = String(nameHint || '').toLowerCase();
  const wide =
    /\b(yosemite|glacier|antigua|barbuda|caribbean|island|big bend|zion|smoky)\b/.test(hint);
  const maxMi = wide ? 22 : 16;
  const pad = Math.max(padForPlace(nameHint), wide ? 0.28 : 0.18);
  const b = bboxAround(origin.lat, origin.lon, pad);
  const box = `${b.south},${b.west},${b.north},${b.east}`;
  // Keep Overpass query timeout aligned with our fetch abort (~8s).
  const overpassTimeoutSec = Math.max(5, Math.floor(timeoutMs / 1000) - 1);

  const routeQuery = `
[out:json][timeout:${overpassTimeoutSec}];
(
  relation["route"="hiking"]["name"](${box});
  relation["route"="foot"]["name"](${box});
  way["highway"~"path|footway"]["name"]["sac_scale"](${box});
  way["highway"~"path|footway"]["name"]["foot"~"yes|designated"](${box});
  way["highway"="path"]["name"](${box});
  node["leisure"="nature_reserve"]["name"](${box});
  way["leisure"="nature_reserve"]["name"](${box});
);
out tags center 100;
`;
  const accessQuery = `
[out:json][timeout:${overpassTimeoutSec}];
(
  node["highway"="trailhead"]["name"](${box});
  node["information"="trailhead"]["name"](${box});
  node["tourism"="camp_site"]["name"](${box});
  node["tourism"="alpine_hut"]["name"](${box});
  node["tourism"="wilderness_hut"]["name"](${box});
);
out tags center 60;
`;

  try {
    const [routeData, accessData] = await Promise.all([
      postOverpass(routeQuery, timeoutMs),
      postOverpass(accessQuery, timeoutMs),
    ]);
    const elements = [...(routeData.elements || []), ...(accessData.elements || [])];
    const routes = [];
    const trailheads = [];
    const camps = [];

    for (const el of elements) {
      const tags = el.tags || {};
      const n = tags['name:en'] || tags.name;
      if (!n) continue;
      const center = el.center || { lat: el.lat, lon: el.lon };
      if (el.type === 'relation' || tags.route === 'hiking' || tags.route === 'foot') {
        const km = parseDistanceKm(tags.distance || tags.length);
        const ascentM = parseAscentM(tags.ascent || tags.ele);
        routes.push({
          source: 'osm',
          name: n,
          kind: 'route',
          distanceMi: km != null ? Math.round((km / 1.60934) * 10) / 10 : null,
          elevationFt: ascentM != null ? Math.round(ascentM / 0.3048) : null,
          difficulty: tags.sac_scale || tags.difficulty || null,
          lat: center.lat,
          lon: center.lon,
          osmId: el.id,
        });
      } else if (tags.highway === 'path' || tags.highway === 'footway') {
        routes.push({
          source: 'osm',
          name: n,
          kind: 'path',
          distanceMi: null,
          elevationFt: null,
          difficulty: tags.sac_scale || null,
          lat: center.lat,
          lon: center.lon,
          osmId: el.id,
        });
      } else if (tags.leisure === 'nature_reserve') {
        routes.push({
          source: 'osm',
          name: n,
          kind: 'trail',
          distanceMi: null,
          elevationFt: null,
          difficulty: null,
          lat: center.lat,
          lon: center.lon,
          osmId: el.id,
        });
      } else if (tags.highway === 'trailhead' || tags.information === 'trailhead') {
        trailheads.push({ source: 'osm', name: n, lat: center.lat, lon: center.lon });
      } else if (
        tags.tourism === 'camp_site' ||
        tags.tourism === 'alpine_hut' ||
        tags.tourism === 'wilderness_hut'
      ) {
        camps.push({
          source: 'osm',
          name: n,
          kind: tags.tourism,
          lat: center.lat,
          lon: center.lon,
        });
      }
    }

    const dedupe = (arr) => {
      const seen = new Set();
      return arr.filter((x) => {
        const k = x.name.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    };

    const near = (arr) =>
      dedupe(arr)
        .map((x) => ({ ...x, distanceFromCenterMi: haversineMi(origin, x) }))
        .filter((x) => x.distanceFromCenterMi <= maxMi)
        .sort((a, b) => a.distanceFromCenterMi - b.distanceFromCenterMi);

    const value = {
      routes: near(routes).sort((a, b) => (b.distanceMi || 0) - (a.distanceMi || 0)),
      trailheads: near(trailheads),
      camps: near(camps),
      attractions: [],
      origin,
      maxMi,
    };
    osmCache.set(cacheKey, { at: Date.now(), value });
    return value;
  } catch (err) {
    console.warn('OSM fetch failed', err.message);
    if (cached?.value) return cached.value;
    return { routes: [], trailheads: [], camps: [], attractions: [], error: err.message };
  }
}

/**
 * Query OSM for beaches, viewpoints, museums, forts, marinas, and tourist attractions.
 */
export async function fetchOsmTourismFeatures({ lat, lon, nameHint = '', timeoutMs = 8000 } = {}) {
  if (lat == null || lon == null) return { attractions: [], points: {} };
  const origin = { lat: Number(lat), lon: Number(lon) };
  const hint = String(nameHint || '').toLowerCase();
  const coastalWide = /\b(antigua|barbuda|island|caribbean|barbados|jamaica|bahamas|beach|coast)\b/.test(hint);
  const pad = coastalWide ? 0.42 : 0.22;
  const maxMi = coastalWide ? 32 : 18;
  const b = bboxAround(origin.lat, origin.lon, pad);
  const box = `${b.south},${b.west},${b.north},${b.east}`;
  const overpassTimeoutSec = Math.max(5, Math.floor(timeoutMs / 1000) - 1);
  // Prefer a dedicated beach/reserve query so we get many named beaches, then general POIs.
  const beachQuery = `
[out:json][timeout:${overpassTimeoutSec}];
(
  node["natural"="beach"]["name"](${box});
  way["natural"="beach"]["name"](${box});
  relation["natural"="beach"]["name"](${box});
  node["leisure"="nature_reserve"]["name"](${box});
  way["leisure"="nature_reserve"]["name"](${box});
);
out tags center 120;
`;
  const query = `
[out:json][timeout:${overpassTimeoutSec}];
(
  node["tourism"~"attraction|viewpoint|museum|artwork|zoo|aquarium|theme_park"]["name"](${box});
  way["tourism"~"attraction|viewpoint|museum"]["name"](${box});
  node["historic"~"fort|castle|ruins|monument|archaeological_site"]["name"](${box});
  way["historic"~"fort|castle|ruins|monument|archaeological_site"]["name"](${box});
  node["leisure"~"park|marina|garden|water_park"]["name"](${box});
  way["leisure"="marina"]["name"](${box});
  node["amenity"~"restaurant|cafe|marketplace|bar|pub|nightclub|biergarten"]["name"](${box});
  node["shop"~"boat|travel_agency"]["name"](${box});
  node["office"="travel_agent"]["name"](${box});
  node["tourism"="tour"]["name"](${box});
  node["route"="ferry"]["name"](${box});
  node["sport"~"scuba_diving|surfing|sailing"]["name"](${box});
);
out tags center 120;
`;
  try {
    const [beachData, poiData] = await Promise.all([
      postOverpass(beachQuery, timeoutMs),
      postOverpass(query, timeoutMs),
    ]);
    const attractions = [];
    const points = {};
    const seen = new Set();
    const pushEl = (el) => {
      const tags = el.tags || {};
      const n = tags['name:en'] || tags.name;
      if (!n || n.length < 3) return;
      const key = n.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const center = el.center || { lat: el.lat, lon: el.lon };
      if (center.lat == null || center.lon == null) return;
      const mi = haversineMi(origin, center);
      if (mi > maxMi) return;
      let kind =
        tags.natural === 'beach'
          ? 'beach'
          : tags.leisure === 'nature_reserve'
            ? 'outdoors'
            : tags.tourism === 'viewpoint'
              ? 'viewpoint'
              : tags.tourism || tags.historic || tags.leisure || tags.amenity || tags.sport || 'attraction';
      if (/\b(restaurant|cafe|marketplace|bakery)\b/i.test(String(tags.amenity || ''))) kind = 'food';
      // Only explicit drink/nightlife amenities — not substring "bar" inside names like Barrington.
      if (/\b(pub|nightclub|biergarten)\b/i.test(String(tags.amenity || '')) || tags.amenity === 'bar') {
        kind = 'nightlife';
      }
      if (/marina|aquarium|water_park|scuba|surfing|sailing/i.test(`${tags.leisure || ''} ${tags.tourism || ''} ${tags.sport || ''}`)) {
        kind = 'water';
      }
      if (
        tags.tourism === 'tour' ||
        tags.shop === 'travel_agency' ||
        tags.office === 'travel_agent' ||
        tags.shop === 'boat' ||
        /\b(boat|tour|excursion|catamaran|cruise|zip\s*line|stingray)\b/i.test(
          `${n} ${tags.tourism || ''} ${tags.shop || ''} ${tags.office || ''}`,
        )
      ) {
        kind = 'tour';
      }
      // Historic forts/castles stay sights even if another tag raced first.
      if (/\b(fort|castle|ruins|monument|archaeological_site)\b/i.test(String(tags.historic || ''))) {
        kind = 'sight';
      }
      attractions.push({
        source: 'osm',
        name: n,
        kind,
        lat: center.lat,
        lon: center.lon,
        osmTags: tags,
        distanceFromCenterMi: mi,
        description: tags.description || tags.note || null,
      });
      points[n] = { lat: center.lat, lon: center.lon, kind };
    };
    for (const el of beachData.elements || []) pushEl(el);
    for (const el of poiData.elements || []) pushEl(el);
    // Prefer beaches / reserves first, then by distance
    attractions.sort((a, b) => {
      const score = (x) => (x.kind === 'beach' ? 0 : x.kind === 'outdoors' ? 1 : 2) * 1000 + x.distanceFromCenterMi;
      return score(a) - score(b);
    });
    return { attractions: attractions.slice(0, 80), points };
  } catch (err) {
    console.warn('OSM tourism fetch failed', err.message);
    return { attractions: [], points: {}, error: err.message };
  }
}
