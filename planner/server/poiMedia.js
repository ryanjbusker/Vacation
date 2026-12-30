/**
 * Attach Wikipedia/Commons thumbnails + short descriptions to attractionMeta.
 */

import { USER_AGENT } from './wikidata.js';
import { geocodePlace } from './geocode.js';

function cleanImageUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return String(url).split('?')[0];
  }
}

async function fetchJson(url, { timeoutMs = 5000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function commonsThumb(query) {
  try {
    const searchUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=4` +
      `&prop=imageinfo&iiprop=url|mime&iiurlwidth=800&format=json`;
    const data = await fetchJson(searchUrl, { timeoutMs: 4000 });
    for (const p of Object.values(data.query?.pages || {})) {
      const ii = (p.imageinfo || [])[0];
      if (!ii || !String(ii.mime || '').startsWith('image/')) continue;
      if (/svg|djvu|pdf/i.test(ii.mime || '')) continue;
      const url = cleanImageUrl(ii.thumburl || ii.url);
      if (url) return url;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Batch Wikipedia pageimages + extracts for titles.
 */
export async function fetchWikipediaMedia(titles, { timeoutMs = 6000 } = {}) {
  const list = [...new Set((titles || []).map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 20);
  if (!list.length) return {};
  const out = {};
  try {
    const url =
      `https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*` +
      `&prop=pageimages|extracts&exintro=1&explaintext=1&exchars=220` +
      `&piprop=thumbnail&pithumbsize=640&redirects=1` +
      `&titles=${encodeURIComponent(list.join('|'))}`;
    const data = await fetchJson(url, { timeoutMs });
    for (const page of Object.values(data.query?.pages || {})) {
      if (!page || page.missing != null || page.invalid != null) continue;
      const title = page.title;
      out[title] = {
        image: cleanImageUrl(page.thumbnail?.source) || null,
        description: String(page.extract || '').trim().slice(0, 220) || null,
      };
      // Also key by original requested titles via redirects
    }
    for (const r of data.query?.redirects || []) {
      if (out[r.to] && r.from) out[r.from] = out[r.to];
    }
    for (const n of data.query?.normalized || []) {
      if (out[n.to] && n.from) out[n.from] = out[n.to];
    }
  } catch (err) {
    console.warn('fetchWikipediaMedia failed', err.message);
  }
  return out;
}

function mapKindToExplore(kind = '', name = '') {
  const blob = `${kind} ${name}`.toLowerCase();
  // Historic forts / dockyards before substring "bar" (Barrington) or "bay" restaurants.
  if (/\b(fort|dockyard|museum|ruin|historic|monument|plantation|castle|palace|cathedral)\b/.test(blob)) {
    return 'sight';
  }
  if (/\b(restaurant|cafe|café|marketplace|bakery|food|dining)\b/.test(blob)) return 'food';
  if (/\b(nightclub|nightlife|pub|biergarten)\b/.test(blob) || /(^|[\s&])bars?\b/.test(blob)) {
    return 'nightlife';
  }
  if (/\b(beach|cove)\b/.test(blob) || (/\bbay\b/.test(blob) && !/\brestaurant/.test(blob))) return 'beach';
  if (/\b(marina|snorkel|dive|kayak|reef|aquarium|water)\b/.test(blob)) return 'water';
  if (/\b(boat|tour|cruise|catamaran|excursion|zip\s*line)\b/.test(blob)) return 'tour';
  if (/\b(trail|hike)\b/.test(blob)) return 'trail';
  if (/\b(park|garden|nature|viewpoint|lookout)\b/.test(blob)) return 'outdoors';
  if (['food', 'nightlife', 'beach', 'water', 'tour', 'trail', 'outdoors', 'sight'].includes(kind)) {
    return kind;
  }
  return 'sight';
}

/**
 * Enrich attractionMeta with images, descriptions, and geocoded coords when missing.
 */
export async function enrichAttractionMedia(attractionMeta = {}, { placeName = '', points = {} } = {}) {
  const entries = Object.entries(attractionMeta || {});
  if (!entries.length) return {};

  const titles = entries.map(([name]) => name);
  // Prefer "Name, Place" for disambiguation on Wikipedia
  const titled = titles.map((n) => (placeName ? `${n}, ${placeName.split(/&|,/)[0].trim()}` : n));
  // Prefer beaches + trails for media fetch so Explore chips stay rich under title caps.
  const rankedEntries = [...entries].sort(([nameA, infoA], [nameB, infoB]) => {
    const score = (name, info) => {
      const k = String(info?.kind || info?.category || '');
      if (k === 'beach' || /\bbeach\b/i.test(name)) return 0;
      if (k === 'trail' || k === 'path') return 1;
      return 2;
    };
    return score(nameA, infoA) - score(nameB, infoB);
  });
  const mediaTitles = rankedEntries.map(([name]) => name);
  // Cap media fan-out so cold Antigua stays near ~12s without shrinking the stop pool.
  const mediaByTitle = await fetchWikipediaMedia(
    [...mediaTitles, ...mediaTitles.map((n) => (placeName ? `${n}, ${placeName.split(/&|,/)[0].trim()}` : n))].slice(0, 20),
  );
  const placeShort = placeName.split(/&|,/)[0].trim();

  // Parallelize geocode + commons fallbacks (bounded) so Netlify stays under the enrich budget.
  // Prefer curated seed coords; only geocode a few missing ones under a tight budget.
  const needGeo = rankedEntries
    .filter(([name, info]) => (info.lat ?? points[name]?.lat) == null || (info.lon ?? points[name]?.lon) == null)
    .slice(0, 4);
  const needCommons = rankedEntries
    .filter(([name, info]) => {
      const media = mediaByTitle[name] || mediaByTitle[`${name}, ${placeShort}`] || {};
      return !(info.image || media.image);
    })
    .slice(0, 3);

  const geoResults = await Promise.all(
    needGeo.map(async ([name]) => {
      try {
        const geo = await geocodePlace(`${name}, ${placeShort || placeName}`, { timeoutMs: 2500 });
        if (geo?.source === 'nominatim' && geo.lat != null) {
          return [name, { lat: geo.lat, lon: geo.lon }];
        }
      } catch {
        /* ignore */
      }
      return [name, null];
    }),
  );
  const geoByName = Object.fromEntries(geoResults.filter(([, v]) => v));

  const commonsResults = await Promise.all(
    needCommons.map(async ([name]) => {
      const url = await commonsThumb(`${name} ${placeShort}`.trim());
      return [name, url];
    }),
  );
  const commonsByName = Object.fromEntries(commonsResults.filter(([, v]) => v));

  const out = {};
  for (const [name, info] of entries) {
    const media =
      mediaByTitle[name] ||
      mediaByTitle[`${name}, ${placeShort}`] ||
      {};
    const geo = geoByName[name];
    const lat = info.lat ?? points[name]?.lat ?? geo?.lat ?? null;
    const lon = info.lon ?? points[name]?.lon ?? geo?.lon ?? null;
    const image = info.image || media.image || commonsByName[name] || null;
    const kind = mapKindToExplore(info.kind || info.category, name);
    out[name] = {
      ...info,
      lat,
      lon,
      image,
      thumbnail: info.thumbnail || image || null,
      description:
        info.description ||
        media.description ||
        `${name} in ${placeShort || placeName || 'this destination'}.`,
      kind,
      category: kind,
      source: info.source || 'poi',
    };
  }
  return out;
}
