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

async function fetchJson(url, { timeoutMs = 8000 } = {}) {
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

/**
 * Batch Wikipedia pageimages + extracts for titles.
 */
export async function fetchWikipediaMedia(titles, { timeoutMs = 10000 } = {}) {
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
  if (/beach|bay|cove/.test(blob)) return 'beach';
  if (/restaurant|cafe|café|marketplace|bakery|food/.test(blob)) return 'food';
  if (/bar|pub|nightclub|nightlife/.test(blob)) return 'nightlife';
  if (/marina|snorkel|dive|kayak|reef|aquarium|water/.test(blob)) return 'water';
  if (/boat|tour|cruise|catamaran|excursion/.test(blob)) return 'tour';
  if (/trail|hike/.test(blob)) return 'trail';
  if (/park|garden|nature|viewpoint|lookout/.test(blob)) return 'outdoors';
  if (/fort|dockyard|museum|ruin|historic|monument|plantation/.test(blob)) return 'sight';
  return kind || 'sight';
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
  const mediaByTitle = await fetchWikipediaMedia([...titles, ...titled].slice(0, 24));

  const out = {};
  for (const [name, info] of entries) {
    const media =
      mediaByTitle[name] ||
      mediaByTitle[`${name}, ${placeName.split(/&|,/)[0].trim()}`] ||
      {};
    let lat = info.lat ?? points[name]?.lat ?? null;
    let lon = info.lon ?? points[name]?.lon ?? null;

    // Geocode missing coordinates (best-effort, capped)
    if ((lat == null || lon == null) && Object.keys(out).length < 12) {
      try {
        const geo = await geocodePlace(`${name}, ${placeName}`);
        if (geo?.source === 'nominatim' && geo.lat != null) {
          lat = geo.lat;
          lon = geo.lon;
        }
      } catch {
        /* ignore */
      }
    }

    out[name] = {
      ...info,
      lat,
      lon,
      image: info.image || media.image || null,
      thumbnail: info.thumbnail || media.image || null,
      description:
        info.description ||
        media.description ||
        `${name} — a place to visit in ${placeName || 'this destination'}.`,
      kind: mapKindToExplore(info.kind || info.category, name),
      category: mapKindToExplore(info.kind || info.category, name),
      source: info.source || 'poi',
    };
  }
  return out;
}
