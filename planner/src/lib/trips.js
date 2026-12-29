/**
 * Saved trips (localStorage) + shareable URL hash payloads.
 * Capacitor-ready: same API can later swap to Preferences / filesystem.
 */

const STORAGE_KEY = 'wanderweight.trips.v1';

function safeParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function listTrips() {
  if (typeof localStorage === 'undefined') return [];
  const data = safeParse(localStorage.getItem(STORAGE_KEY), []);
  return Array.isArray(data) ? data : [];
}

export function saveTrip(trip) {
  const trips = listTrips();
  const id = trip.id || `trip-${Date.now()}`;
  const entry = {
    id,
    savedAt: new Date().toISOString(),
    name: trip.name || trip.dest?.name || 'Trip',
    dest: trip.dest,
    prefs: trip.prefs,
    itinerary: trip.itinerary,
    match: trip.match,
    cost: trip.cost,
    aiUsed: Boolean(trip.aiUsed),
  };
  const next = [entry, ...trips.filter((t) => t.id !== id)].slice(0, 40);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return entry;
}

export function getTrip(id) {
  return listTrips().find((t) => t.id === id) || null;
}

export function deleteTrip(id) {
  const next = listTrips().filter((t) => t.id !== id);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

/** Compact share payload in location.hash (#trip=base64url…) */
export function encodeShareHash({ dest, prefs, itinerary, match, cost }) {
  const payload = {
    v: 1,
    dest: {
      id: dest?.id,
      name: dest?.name,
      region: dest?.region,
      country: dest?.country,
      lat: dest?.lat,
      lon: dest?.lon,
      image: dest?.image,
      short: dest?.short,
    },
    prefs,
    itinerary: (itinerary || []).map((d) => ({
      day: d.day,
      title: d.title,
      focus: d.focus,
      items: d.items,
      tips: d.tips,
      pacing: d.pacing,
      segment: d.segment
        ? {
            start: d.segment.start,
            end: d.segment.end,
            distanceMi: d.segment.distanceMi,
            elevationFt: d.segment.elevationFt,
            sleep: d.segment.sleep,
          }
        : null,
    })),
    match,
    cost,
  };
  const json = JSON.stringify(payload);
  const b64 =
    typeof btoa === 'function'
      ? btoa(unescape(encodeURIComponent(json)))
      : Buffer.from(json, 'utf8').toString('base64');
  return `#trip=${b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export function decodeShareHash(hash = typeof location !== 'undefined' ? location.hash : '') {
  const m = String(hash || '').match(/#trip=([A-Za-z0-9_-]+)/);
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const json =
      typeof atob === 'function'
        ? decodeURIComponent(escape(atob(b64 + pad)))
        : Buffer.from(b64 + pad, 'base64').toString('utf8');
    const data = JSON.parse(json);
    if (!data?.dest?.name || !Array.isArray(data.itinerary)) return null;
    return data;
  } catch {
    return null;
  }
}

export function shareUrlForTrip(trip) {
  const hash = encodeShareHash(trip);
  if (typeof location === 'undefined') return hash;
  return `${location.origin}${location.pathname}${hash}`;
}
