/**
 * Saved trips (localStorage) and shareable URL hash payloads.
 */

import { DEFAULT_HOME, DEFAULT_MPG, DEFAULT_GAS_PRICE } from './drive.js';

const STORAGE_KEY = 'wanderweight.trips.v1';

function storage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export function listTrips() {
  try {
    const data = JSON.parse(storage()?.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(data) ? data.filter((t) => t?.id && t.dest?.name) : [];
  } catch {
    return [];
  }
}

function writeTrips(trips) {
  storage()?.setItem(STORAGE_KEY, JSON.stringify(trips));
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
    myPlan: Array.isArray(trip.myPlan) ? trip.myPlan : [],
  };
  writeTrips([entry, ...trips.filter((t) => t.id !== id)].slice(0, 40));
  return entry;
}

export function getTrip(id) {
  return listTrips().find((t) => t.id === id) || null;
}

export function deleteTrip(id) {
  const next = listTrips().filter((t) => t.id !== id);
  writeTrips(next);
  return next;
}

const DEST_FIELDS = [
  'id', 'name', 'region', 'country', 'lat', 'lon', 'image', 'imageFallback', 'short', 'tags',
  'scores', 'nightlyLodging', 'dailyFood', 'dailyActivities', 'transportIn', 'kind', 'live',
];

const str = (v) => (v == null ? '' : String(v));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const list = (v) => (Array.isArray(v) ? v.map(str) : []);

function normalizeMyPlan(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 40).map((p, i) => ({
    id: str(p.id || `pick-${i}`),
    name: str(p.name),
    category: str(p.category || 'sight'),
    description: str(p.description || ''),
    image: str(p.image || ''),
    durationHours: num(p.durationHours) || 2,
    lat: p.lat == null ? null : num(p.lat),
    lon: p.lon == null ? null : num(p.lon),
    source: str(p.source || 'pick'),
  })).filter((p) => p.name);
}

function normalizePrefs(p = {}) {
  const travelMode = ['fly', 'drive', 'either'].includes(p.travelMode) ? p.travelMode : 'fly';
  return {
    nights: Math.max(1, Math.min(14, num(p.nights) || 1)),
    budget: num(p.budget),
    region: ['US', 'INTL', 'ANY'].includes(p.region) ? p.region : 'ANY',
    homeAirport: str(p.homeAirport || 'IAH'),
    occasion: ['honeymoon', 'family', 'adventure', 'friends'].includes(p.occasion) ? p.occasion : null,
    weights: Object.fromEntries(Object.entries(p.weights || {}).map(([k, v]) => [k, num(v)])),
    travelMode,
    home: {
      label: str(p.home?.label || DEFAULT_HOME.label),
      lat: p.home?.lat != null ? num(p.home.lat) : DEFAULT_HOME.lat,
      lon: p.home?.lon != null ? num(p.home.lon) : DEFAULT_HOME.lon,
      nearAirport: str(p.home?.nearAirport || DEFAULT_HOME.nearAirport),
    },
    mpg: num(p.mpg) || DEFAULT_MPG,
    gasPrice: num(p.gasPrice) || DEFAULT_GAS_PRICE,
    maxDriveHours: Math.max(3, Math.min(24, num(p.maxDriveHours) || 12)),
  };
}

export function encodeShareHash({ dest, prefs, itinerary, match, cost, myPlan }) {
  const payload = {
    v: 2,
    dest: Object.fromEntries(DEST_FIELDS.filter((k) => dest?.[k] != null).map((k) => [k, dest[k]])),
    prefs,
    itinerary: (itinerary || []).map((d) => ({
      day: d.day,
      title: d.title,
      focus: d.focus,
      items: d.items,
      blocks: d.blocks
        ? {
            morning: d.blocks.morning || [],
            afternoon: d.blocks.afternoon || [],
            evening: d.blocks.evening || [],
          }
        : undefined,
      tips: d.tips,
      pacing: d.pacing,
      resortDay: d.resortDay || undefined,
      segment: d.segment || null,
      route: d.route
        ? {
            name: d.route.name,
            distanceMi: d.route.distanceMi,
            elevationFt: d.route.elevationFt,
            difficulty: d.route.difficulty,
            transport: d.route.transport,
          }
        : null,
      routeMeta: d.routeMeta || null,
      stops: d.stops,
    })),
    match,
    cost,
    myPlan: normalizeMyPlan(myPlan),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `#trip=${b64}`;
}

/** Decode and normalize an untrusted share payload. */
export function decodeShareHash(hash = '') {
  const m = String(hash || '').match(/^#trip=([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    if (!data?.dest?.name || !Array.isArray(data.itinerary) || !data.itinerary.length) return null;
    const d = data.dest;
    const dest = {
      id: str(d.id || d.name),
      name: str(d.name),
      region: str(d.region),
      country: d.country === 'US' ? 'US' : 'INTL',
      lat: d.lat == null ? null : num(d.lat),
      lon: d.lon == null ? null : num(d.lon),
      image: str(d.image),
      imageFallback: str(d.imageFallback),
      short: str(d.short),
      tags: list(d.tags),
      scores: Object.fromEntries(Object.entries(d.scores || {}).map(([k, v]) => [k, num(v)])),
      nightlyLodging: num(d.nightlyLodging),
      dailyFood: num(d.dailyFood),
      dailyActivities: num(d.dailyActivities),
      transportIn: num(d.transportIn),
      kind: str(d.kind),
      live: Boolean(d.live),
      routes: [],
      itineraryIdeas: {},
    };
    const itinerary = data.itinerary.slice(0, 15).map((day, i) => ({
      day: i + 1,
      title: str(day.title),
      focus: str(day.focus || 'sightseeing'),
      items: list(day.items),
      blocks: day.blocks
        ? {
            morning: Array.isArray(day.blocks.morning) ? day.blocks.morning : [],
            afternoon: Array.isArray(day.blocks.afternoon) ? day.blocks.afternoon : [],
            evening: Array.isArray(day.blocks.evening) ? day.blocks.evening : [],
          }
        : undefined,
      tips: list(day.tips),
      pacing: str(day.pacing),
      resortDay: Boolean(day.resortDay),
      segment: day.segment
        ? {
            start: str(day.segment.start),
            end: str(day.segment.end),
            distanceMi: num(day.segment.distanceMi),
            elevationFt: num(day.segment.elevationFt),
            sleep: str(day.segment.sleep),
            notes: str(day.segment.notes),
          }
        : null,
      route: day.route
        ? {
            name: str(day.route.name),
            distanceMi: num(day.route.distanceMi),
            elevationFt: num(day.route.elevationFt),
            difficulty: str(day.route.difficulty),
            transport: {
              toTrailhead: str(day.route.transport?.toTrailhead),
              fromTrailhead: str(day.route.transport?.fromTrailhead),
            },
          }
        : null,
      routeMeta: day.routeMeta
        ? {
            name: str(day.routeMeta.name),
            kind: str(day.routeMeta.kind),
            difficulty: str(day.routeMeta.difficulty),
            transport: str(day.routeMeta.transport),
          }
        : null,
      stops: Array.isArray(day.stops)
        ? day.stops.map((s) => ({ name: str(s.name), lat: num(s.lat), lon: num(s.lon) }))
        : [],
    }));
    const prefs = normalizePrefs({
      ...data.prefs,
      nights: data.prefs?.nights || itinerary.length - 1 || 1,
    });
    return {
      dest,
      itinerary,
      match: num(data.match),
      prefs,
      myPlan: normalizeMyPlan(data.myPlan),
      cost: data.cost || null,
    };
  } catch {
    return null;
  }
}

export function shareUrlForTrip(trip) {
  const hash = encodeShareHash(trip);
  return `${location.origin}${location.pathname}${hash}`;
}
