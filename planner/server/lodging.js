/**
 * Fetch lodging / hotel POIs near a destination (OSM) and merge with catalog stays.
 */

import { fetchJson as wikiFetch } from './wikidata.js';
import { USER_AGENT } from './wikidata.js';
import { haversineMi } from './osm.js';
import {
  buildStayOptions,
  applyLodgingRates,
  inferLodgingMarket,
  lodgingTierFromBudget,
} from '../src/lib/lodging.js';

async function postOverpass(query, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: `data=${encodeURIComponent(query)}`,
    });
    if (!res.ok) throw new Error(`Overpass ${res.status}`);
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

function bboxAround(lat, lon, padDeg) {
  return {
    south: lat - padDeg,
    north: lat + padDeg,
    west: lon - padDeg,
    east: lon + padDeg,
  };
}

/**
 * OSM hotels / resorts / guest houses near a place.
 */
export async function fetchOsmHotels({ lat, lon, nameHint = '', timeoutMs = 10000 } = {}) {
  if (lat == null || lon == null) return [];
  const origin = { lat: Number(lat), lon: Number(lon) };
  const island = /\b(antigua|barbuda|caribbean|island|barbados|jamaica)\b/i.test(nameHint);
  const pad = island ? 0.35 : 0.2;
  const maxMi = island ? 28 : 16;
  const b = bboxAround(origin.lat, origin.lon, pad);
  const box = `${b.south},${b.west},${b.north},${b.east}`;
  const overpassTimeoutSec = Math.max(5, Math.floor(timeoutMs / 1000) - 1);
  const query = `
[out:json][timeout:${overpassTimeoutSec}];
(
  node["tourism"~"hotel|resort|guest_house|hostel|motel|apartment|chalet"]["name"](${box});
  way["tourism"~"hotel|resort|guest_house|hostel|motel"]["name"](${box});
);
out tags center 60;
`;
  try {
    const data = await postOverpass(query, timeoutMs);
    const out = [];
    const seen = new Set();
    for (const el of data.elements || []) {
      const tags = el.tags || {};
      const n = tags['name:en'] || tags.name;
      if (!n || n.length < 3) continue;
      const key = n.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const center = el.center || { lat: el.lat, lon: el.lon };
      if (center.lat == null || center.lon == null) continue;
      const mi = haversineMi(origin, center);
      if (mi > maxMi) continue;
      const stars = tags.stars ? Number(String(tags.stars).replace(/[^0-9.]/g, '')) : null;
      out.push({
        name: n,
        area: tags['addr:suburb'] || tags['addr:city'] || tags['addr:place'] || null,
        lat: center.lat,
        lon: center.lon,
        stars: Number.isFinite(stars) ? stars : null,
        tourism: tags.tourism,
        description: tags.description || tags.note || null,
        allInclusive: /all.?inclusive/i.test(`${tags.description || ''} ${tags.operator || ''}`),
        source: 'osm',
        distanceFromCenterMi: mi,
      });
    }
    out.sort((a, b) => a.distanceFromCenterMi - b.distanceFromCenterMi);
    return out.slice(0, 24);
  } catch (err) {
    console.warn('OSM hotels fetch failed', err.message);
    return [];
  }
}

async function enrichHotelImages(hotels, placeName, { limit = 6 } = {}) {
  const slice = (hotels || []).slice(0, limit);
  await Promise.all(
    slice.map(async (h) => {
      if (h.image) return;
      try {
        const title = encodeURIComponent(h.name);
        const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${title}`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 4000);
        const res = await fetch(url, {
          signal: ctrl.signal,
          headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        });
        clearTimeout(timer);
        if (!res.ok) return;
        const data = await res.json();
        if (data.thumbnail?.source) h.image = data.thumbnail.source;
        if (!h.description && data.extract) h.description = String(data.extract).slice(0, 180);
      } catch {
        /* ignore */
      }
    }),
  );
  return hotels;
}

/**
 * Attach lodging rates + stay options onto a destination.
 */
export async function enrichDestinationLodging(dest, prefs = {}) {
  const budget = Number(prefs.budget) || 2500;
  const nights = Math.max(1, Number(prefs.nights) || 4);
  const market = inferLodgingMarket(dest);
  const tier = lodgingTierFromBudget(budget, nights, market);
  let withRates = applyLodgingRates(dest, { budget, nights, tier });

  let osmHotels = [];
  try {
    osmHotels = await fetchOsmHotels({
      lat: dest.lat,
      lon: dest.lon,
      nameHint: `${dest.name || ''} ${dest.region || ''}`,
      timeoutMs: 9000,
    });
  } catch {
    osmHotels = [];
  }

  const stay = buildStayOptions(withRates, { budget, nights, osmHotels, tier });
  await enrichHotelImages(stay.hotels, dest.name, { limit: 6 });

  return {
    ...withRates,
    stayOptions: stay.hotels,
    lodgingTier: stay.tier,
    lodgingMarket: stay.market,
  };
}

export { wikiFetch };
