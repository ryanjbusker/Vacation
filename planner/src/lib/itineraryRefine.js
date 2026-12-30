/**
 * Final itinerary polish: cross-day dedupe + Morning / Afternoon / Evening blocks.
 */

import { driveHaversineMi } from './drive.js';
import { placeCanonicalKey, placesAreSame, preferredPlaceName } from './placeNames.js';

const BLOCK_ORDER = ['morning', 'afternoon', 'evening'];

/** Strip drive notes / duration suffixes so names can be compared. */
export function stripItemLabel(raw) {
  return String(raw || '')
    .replace(/\s*\(~?[\d.]+ mi[^)]*\)\s*$/i, '')
    .replace(/\s*—\s*[\d.]+ ?h(ours?)?\b.*$/i, '')
    .replace(/\s*—\s*[\d.]+ ?mi\b.*$/i, '')
    .replace(/\s*—\s*(Easy|Moderate|Hard|Difficult|Strenuous)\b.*$/i, '')
    .replace(/\s*\([\d.]+ ?h(ours?)?[^)]*\)\s*$/i, '')
    .replace(/\s*\([^)]*(?:from|drive|travel)[^)]*\)\s*$/i, '')
    .trim();
}

function findPlacePoint(dest, name) {
  if (!dest || !name) return null;
  const bare = stripItemLabel(name);
  const pts = dest.placePoints || {};
  const meta = dest.attractionMeta || {};
  if (pts[bare]) return pts[bare];
  if (meta[bare]) return meta[bare];
  for (const [k, p] of Object.entries(pts)) {
    if (placesAreSame(k, bare)) return p;
  }
  for (const [k, p] of Object.entries(meta)) {
    if (placesAreSame(k, bare)) return p;
  }
  return null;
}

function metersBetween(dest, a, b) {
  const pa = findPlacePoint(dest, a);
  const pb = findPlacePoint(dest, b);
  if (pa?.lat == null || pb?.lat == null) return null;
  const mi = driveHaversineMi(pa, pb);
  if (mi == null) return null;
  return mi * 1609.344;
}

/**
 * Drop duplicate POIs across the whole trip (normalized name + ~300 m).
 * Keeps the first occurrence; preferred shorter alias when merging labels.
 */
export function finalDedupeItinerary(itinerary, dest = null, { thresholdM = 300 } = {}) {
  const seenKeys = [];
  const seenCoords = [];
  /** Sunset / stargaze spots: at most twice (one deliberate return). Never ×3. */
  const sunsetCounts = new Map();
  const SUNSET_MAX = 2;

  const isSunsetish = (bare, text = '') =>
    !/\bsunset and dinner vibe at\b/i.test(text) &&
    /\b(sunset|stargaz|night-?sky|sotol vista)\b/i.test(`${bare} ${text}`);

  const isDup = (bare) => {
    const key = placeCanonicalKey(bare);
    if (key && seenKeys.some((k) => k === key || placesAreSame(k, bare))) return true;
    const pt = findPlacePoint(dest, bare);
    if (pt?.lat != null) {
      for (const prev of seenCoords) {
        const mi = driveHaversineMi(prev, pt);
        if (mi != null && mi * 1609.344 <= thresholdM) return true;
      }
    }
    // Also compare against prior names by proximity when both resolve
    for (const prevName of seenKeys) {
      const m = metersBetween(dest, bare, prevName);
      if (m != null && m <= thresholdM) return true;
    }
    return false;
  };

  const mark = (bare) => {
    const key = placeCanonicalKey(bare) || bare.toLowerCase();
    if (key) seenKeys.push(key);
    const pt = findPlacePoint(dest, bare);
    if (pt?.lat != null) seenCoords.push({ lat: pt.lat, lon: pt.lon, name: bare });
  };

  const scrubList = (list) => {
    const out = [];
    for (const raw of list || []) {
      const text = typeof raw === 'string' ? raw : raw?.text || '';
      if (!text) continue;
      const bare = stripItemLabel(text);
      // Soft / non-POI lines — allow repeats across days (stay dinner, yoga, nightcap).
      // Shirley Heights "sunset and dinner vibe" stays soft (intentional resort ritual).
      // Other sunset / stargaze spots are capped (never Sotol×3 / Swiftcurrent×3).
      const soft =
        /^(check in|check-out|check out|depart|flight|all meals|morning yoga|transfer|arrive|nightcap|easy morning|spa or cabana|continue exploring|continue |full day:)/i.test(
          bare,
        ) ||
        /\bfull day:/i.test(text) ||
        /\b(dinner at|lunch at|breakfast at|nightcap|yoga or fitness|pool \/ beach|all meals)\b/i.test(bare) ||
        /\bsunset and dinner vibe at\b/i.test(text);
      const sunset = isSunsetish(bare, text);
      if (sunset) {
        let sk = placeCanonicalKey(bare) || bare.toLowerCase();
        for (const existing of sunsetCounts.keys()) {
          if (placesAreSame(existing, bare) || placesAreSame(existing, sk)) {
            sk = existing;
            break;
          }
        }
        // Also treat "Swiftcurrent Lake" / "Sunset along Swiftcurrent Lake" as one spot.
        if (sk === (placeCanonicalKey(bare) || bare.toLowerCase())) {
          for (const existing of sunsetCounts.keys()) {
            const a = existing.replace(/\b(sunset|along|at|stargazing|night-?sky)\b/gi, '').trim();
            const b = bare.replace(/\b(sunset|along|at|stargazing|night-?sky)\b/gi, '').trim();
            if (a && b && placesAreSame(a, b)) {
              sk = existing;
              break;
            }
          }
        }
        const n = sunsetCounts.get(sk) || 0;
        if (n >= SUNSET_MAX) continue;
        sunsetCounts.set(sk, n + 1);
        mark(bare);
        out.push(raw);
        continue;
      }
      if (!soft && isDup(bare)) continue;
      if (
        soft &&
        out.some(
          (x) =>
            stripItemLabel(typeof x === 'string' ? x : x.text).toLowerCase() === bare.toLowerCase(),
        )
      ) {
        continue;
      }
      if (!soft) mark(bare);
      out.push(raw);
    }
    return out;
  };

  return (itinerary || []).map((day) => {
    const next = { ...day };
    // Soft labels (e.g. same dinner) must not repeat across blocks on one day
    const softSeen = new Set();
    const scrubDayList = (list) => {
      const out = [];
      for (const raw of scrubList(list)) {
        const text = typeof raw === 'string' ? raw : raw?.text || '';
        const bare = stripItemLabel(text).toLowerCase();
        const soft =
          /^(check in|check-out|check out|depart|flight|all meals|morning yoga|transfer|arrive|nightcap|easy morning|full day:)/i.test(
            bare,
          ) ||
          /\bfull day:/i.test(bare) ||
          /\b(dinner at|lunch at|breakfast at|nightcap)\b/i.test(bare);
        if (soft && softSeen.has(bare)) continue;
        if (soft) softSeen.add(bare);
        out.push(raw);
      }
      return out;
    };
    if (day.blocks) {
      const blocks = {};
      for (const slot of BLOCK_ORDER) {
        const entries = (day.blocks[slot] || []).map((e) =>
          typeof e === 'string' ? { text: e } : { ...e },
        );
        blocks[slot] = scrubDayList(entries).map((e) => (typeof e === 'string' ? { text: e } : e));
      }
      next.blocks = blocks;
      next.items = flattenBlocksToItems(blocks);
    } else {
      next.items = scrubDayList(day.items || []).map((x) => (typeof x === 'string' ? x : x.text));
    }
    return next;
  });
}

export function flattenBlocksToItems(blocks = {}) {
  const items = [];
  for (const slot of BLOCK_ORDER) {
    for (const e of blocks[slot] || []) {
      const text = typeof e === 'string' ? e : e?.text;
      if (text) items.push(text);
    }
  }
  return items;
}

export function blockEntry(text, { durationHours = null, travelNote = null } = {}) {
  const entry = { text: String(text) };
  if (durationHours != null) entry.durationHours = durationHours;
  if (travelNote) entry.travelNote = travelNote;
  return entry;
}

/** Format a block entry for list/share display. */
export function formatBlockEntry(entry) {
  if (typeof entry === 'string') return entry;
  const bits = [entry.text];
  const meta = [];
  if (entry.durationHours != null) {
    meta.push(`~${entry.durationHours}h`);
  }
  if (entry.travelNote) meta.push(entry.travelNote);
  if (meta.length) bits.push(`(${meta.join(' · ')})`);
  return bits.join(' ');
}

/**
 * Build Morning / Afternoon / Evening blocks from a flat item list (fallback path).
 */
export function structureTimeBlocks(day, { arrivalPartial = false, departurePartial = false } = {}) {
  if (day?.blocks?.morning || day?.blocks?.afternoon || day?.blocks?.evening) {
    return {
      morning: [...(day.blocks.morning || [])],
      afternoon: [...(day.blocks.afternoon || [])],
      evening: [...(day.blocks.evening || [])],
    };
  }

  const raw = (day.items || []).map((t) => (typeof t === 'string' ? blockEntry(t) : { ...t }));
  const morning = [];
  const afternoon = [];
  const evening = [];

  const isEvening = (t) =>
    /\b(dinner|sunset|nightcap|cocktail|shirley heights|evening|bonfire|drinks)\b/i.test(t);
  const isMorning = (t) =>
    /\b(morning|yoga|breakfast|check out|depart|hike|snorkel|kayak|paddle)\b/i.test(t);
  const isArrival = (t) => /\b(check in|arrive|flight|transfer from)\b/i.test(t);

  for (const e of raw) {
    const t = e.text || '';
    if (isEvening(t)) evening.push(e);
    else if (isArrival(t) || (!arrivalPartial && !departurePartial && afternoon.length <= morning.length)) {
      if (arrivalPartial && isArrival(t)) afternoon.push(e);
      else if (departurePartial && /depart|check out|flight home/i.test(t)) afternoon.push(e);
      else if (isMorning(t) && !arrivalPartial) morning.push(e);
      else if (afternoon.length < 2) afternoon.push(e);
      else if (morning.length < 2 && !arrivalPartial) morning.push(e);
      else evening.push(e);
    } else if (isMorning(t) && !arrivalPartial) morning.push(e);
    else afternoon.push(e);
  }

  // Arrival: no morning plan (mid-afternoon landings like IAH→ANU)
  if (arrivalPartial) {
    while (morning.length) afternoon.unshift(morning.pop());
  }
  // Departure: keep morning light activity, empty evening
  if (departurePartial) {
    evening.length = 0;
  }

  return { morning, afternoon, evening };
}

/**
 * Ensure every day has blocks + flat items (for UI / share / print).
 */
export function ensureItineraryBlocks(itinerary, { nights = null } = {}) {
  const days = itinerary || [];
  return days.map((day, i) => {
    const arrivalPartial = i === 0 && days.length >= 2;
    const departurePartial = i === days.length - 1 && days.length >= 2;
    const blocks = structureTimeBlocks(day, { arrivalPartial, departurePartial });
    // Drop empty morning on arrival / empty evening on departure already handled
    const items = flattenBlocksToItems(blocks).map(formatBlockEntry);
    return {
      ...day,
      blocks,
      items: items.length ? items : day.items || [],
      arrivalPartial: arrivalPartial || undefined,
      departurePartial: departurePartial || undefined,
    };
  });
}
