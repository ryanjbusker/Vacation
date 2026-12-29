/**
 * Forward/reverse geocoding via Nominatim + nearest home airport.
 */

import { USER_AGENT } from './wikidata.js';
import { HOME_AIRPORTS } from '../src/lib/scoring.js';
import { driveHaversineMi, DEFAULT_HOME } from '../src/lib/drive.js';

const cache = new Map();
const CACHE_TTL_MS = 1000 * 60 * 60 * 6;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 400) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
}

async function nominatimFetch(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
    });
    if (!res.ok) throw new Error(`Nominatim ${res.status}`);
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Geocode a free-text place to { label, lat, lon, nearAirport }.
 */
export async function geocodePlace(query, { timeoutMs = 8000 } = {}) {
  const q = String(query || '').trim();
  if (!q) {
    return { ...DEFAULT_HOME, source: 'default' };
  }
  if (/^katy,?\s*tx$/i.test(q) || /^katy$/i.test(q)) {
    return { ...DEFAULT_HOME, label: 'Katy, TX', source: 'default' };
  }
  const key = `fwd:${q.toLowerCase()}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const url =
    `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q=` +
    encodeURIComponent(q);
  try {
    const data = await nominatimFetch(url, timeoutMs);
    const hit = Array.isArray(data) ? data[0] : null;
    if (!hit?.lat || !hit?.lon) {
      return { ...DEFAULT_HOME, label: q, source: 'fallback', error: 'no_results' };
    }
    const lat = Number(hit.lat);
    const lon = Number(hit.lon);
    const nearAirport = nearestHomeAirport(lat, lon);
    const label =
      hit.display_name?.split(',').slice(0, 3).join(',').trim() ||
      q;
    const out = {
      label,
      lat,
      lon,
      nearAirport: nearAirport?.code || DEFAULT_HOME.nearAirport,
      nearAirportCity: nearAirport?.city || null,
      source: 'nominatim',
    };
    cacheSet(key, out);
    return out;
  } catch (err) {
    return {
      ...DEFAULT_HOME,
      label: q,
      source: 'fallback',
      error: err.message || 'geocode_failed',
    };
  }
}

/**
 * Reverse geocode lat/lon → town/city name.
 */
export async function reverseGeocode(lat, lon, { timeoutMs = 8000 } = {}) {
  if (lat == null || lon == null) return null;
  const key = `rev:${Number(lat).toFixed(3)},${Number(lon).toFixed(3)}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const url =
    `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}` +
    `&lon=${encodeURIComponent(lon)}&zoom=10&addressdetails=1`;
  try {
    const data = await nominatimFetch(url, timeoutMs);
    const addr = data?.address || {};
    // Prefer real settlements — skip county/highway labels (agents treat those as bad stop towns).
    const name =
      addr.city ||
      addr.town ||
      addr.village ||
      addr.hamlet ||
      addr.municipality ||
      addr.suburb ||
      null;
    const state = addr.state || addr.region || '';
    let label = name ? (state ? `${name}, ${state}` : name) : null;
    if (!label && data?.name && !/county|township|precinct|parish|highway|interstate/i.test(data.name)) {
      label = state ? `${data.name}, ${state}` : data.name;
    }
    const out = label
      ? { name: label, lat: Number(lat), lon: Number(lon), raw: name, state }
      : null;
    if (out) cacheSet(key, out);
    return out;
  } catch {
    return null;
  }
}

export function nearestHomeAirport(lat, lon) {
  let best = null;
  let bestMi = Infinity;
  for (const a of Object.values(HOME_AIRPORTS)) {
    const mi = driveHaversineMi({ lat, lon }, a);
    if (mi != null && mi < bestMi) {
      bestMi = mi;
      best = a;
    }
  }
  return best ? { ...best, distanceMi: Math.round(bestMi) } : null;
}

/**
 * Sample a GeoJSON LineString at fractions along its length (approx by point index).
 */
export function sampleGeometryAtFractions(geometry, fractions = []) {
  const coords = geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return [];
  return fractions.map((frac) => {
    const t = Math.min(1, Math.max(0, Number(frac) || 0));
    const idx = Math.min(coords.length - 1, Math.round(t * (coords.length - 1)));
    const [lon, lat] = coords[idx];
    return { lat, lon, fractionAlong: t };
  });
}

/** Known worthwhile towns along common US road corridors (fallback when reverse geocode is thin). */
export const ROAD_TOWN_HINTS = [
  { name: 'San Antonio, TX', lat: 29.4241, lon: -98.4936, tip: 'River Walk stretch stop' },
  { name: 'Kerrville, TX', lat: 30.0474, lon: -99.1403, tip: 'Hill Country fuel and lunch' },
  { name: 'Junction, TX', lat: 30.4894, lon: -99.7717, tip: 'I-10 / US-83 junction town' },
  { name: 'Fort Stockton, TX', lat: 30.894, lon: -102.879, tip: 'West Texas overnight hub' },
  { name: 'Marathon, TX', lat: 30.2052, lon: -103.2449, tip: 'Gateway town toward Big Bend' },
  { name: 'Alpine, TX', lat: 30.3585, lon: -103.661, tip: 'Alpine main street / supplies' },
  { name: 'Fredericksburg, TX', lat: 30.2752, lon: -98.872, tip: 'Hill Country town stop' },
  { name: 'Austin, TX', lat: 30.2672, lon: -97.7431, tip: 'Capital city break' },
  { name: 'Waco, TX', lat: 31.5493, lon: -97.1467, tip: 'I-35 corridor stop' },
  { name: 'Abilene, TX', lat: 32.4487, lon: -99.7331, tip: 'West Texas overnight option' },
  { name: 'Colorado Springs, CO', lat: 38.8339, lon: -104.8214, tip: 'Front Range overnight' },
  { name: 'Pueblo, CO', lat: 38.2544, lon: -104.6091, tip: 'I-25 corridor stop' },
  { name: 'Trinidad, CO', lat: 37.1695, lon: -104.5005, tip: 'I-25 Raton Pass gateway' },
  { name: 'Raton, NM', lat: 36.9034, lon: -104.4392, tip: 'Raton Pass overnight' },
  { name: 'Santa Fe, NM', lat: 35.687, lon: -105.9378, tip: 'Plaza town overnight' },
  { name: 'Albuquerque, NM', lat: 35.0844, lon: -106.6504, tip: 'I-25 / I-40 hub' },
  { name: 'Santa Rosa, NM', lat: 34.9387, lon: -104.6825, tip: 'I-40 Route 66 stop' },
  { name: 'Roswell, NM', lat: 33.3943, lon: -104.523, tip: 'US-285 overnight toward Big Bend' },
  { name: 'Carlsbad, NM', lat: 32.4207, lon: -104.2288, tip: 'Caverns Highway overnight' },
  { name: 'Amarillo, TX', lat: 35.222, lon: -101.8313, tip: 'Panhandle overnight' },
  { name: 'Lubbock, TX', lat: 33.5779, lon: -101.8552, tip: 'South Plains overnight' },
  { name: 'Oklahoma City, OK', lat: 35.4676, lon: -97.5164, tip: 'I-40 corridor stop' },
  { name: 'Dallas, TX', lat: 32.7767, lon: -96.797, tip: 'Metroplex break' },
  { name: 'Houston, TX', lat: 29.7604, lon: -95.3698, tip: 'Gulf Coast metro stop' },
  { name: 'New Orleans, LA', lat: 29.9511, lon: -90.0715, tip: 'French Quarter overnight' },
  { name: 'Memphis, TN', lat: 35.1495, lon: -90.049, tip: 'I-40 overnight' },
  { name: 'St. Louis, MO', lat: 38.627, lon: -90.1994, tip: 'Gateway Arch overnight' },
];

/**
 * Pick the ROAD_TOWN_HINT nearest to a point that lies roughly along home→dest.
 */
export function nearestRoadTownHint(point, home, dest, { used = new Set() } = {}) {
  let best = null;
  let bestScore = Infinity;
  for (const t of ROAD_TOWN_HINTS) {
    if (used.has(t.name)) continue;
    const toHome = driveHaversineMi(home, t);
    const toDest = driveHaversineMi(dest, t);
    const direct = driveHaversineMi(home, dest);
    if (toHome == null || toDest == null || direct == null) continue;
    // Prefer towns that are between home and dest (not beyond)
    if (toHome + toDest > direct * 1.35) continue;
    const d = driveHaversineMi(point, t);
    if (d == null) continue;
    if (d < bestScore) {
      bestScore = d;
      best = t;
    }
  }
  return best && bestScore < 140 ? best : null;
}

export async function handleGeocodeRequest(body = {}) {
  if (body.reverse || (body.lat != null && body.lon != null && !body.query)) {
    const place = await reverseGeocode(body.lat, body.lon);
    return { place, mode: 'reverse' };
  }
  const home = await geocodePlace(body.query || body.q || '');
  return { home, mode: 'forward' };
}
