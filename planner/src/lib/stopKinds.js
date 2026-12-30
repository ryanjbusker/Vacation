/**
 * Classify itinerary stops: scenic drives vs real trails vs other POIs.
 * Roads must never be labeled as hikes / "Trail day".
 */

/** OSM highway=* values that are roads (not foot paths). */
const OSM_ROAD_HIGHWAYS = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'service',
  'living_street',
  'road',
  'track', // often park access roads; still not a hiking trail
]);

const OSM_FOOT_HIGHWAYS = new Set(['path', 'footway', 'steps', 'bridleway', 'pedestrian']);

/** Clear trail / hike wording — wins over Road/Drive in the name. */
const TRAIL_NAME_RE =
  /\b(trail|hike|hiking|trek|trekking|footpath|walkway|boardwalk|path|loop trail|nature walk|rainforest walk|rim walk)\b/i;

/** Summit / peak / rim / dome day-hike names (Emory Peak, Half Dome, Clouds Rest, South Rim) — not roads. */
const PEAK_HIKE_RE =
  /\b(peak|summit|dome|clouds rest|south rim|north rim|east rim|west rim|panorama trail)\b/i;

/** Scenic / vehicular drive naming (user-facing labels). */
const SCENIC_DRIVE_NAME_RE =
  /\b(scenic\s+drive|byway|parkway|highway|hwy\.?)\b/i;

/** Road / Drive suffixes — never treat these as trails unless trail wording wins. */
const ROAD_SUFFIX_RE = /\b(road|rd\.?|drive|dr\.?)\b/i;

/**
 * Named park scenic drives worth a day title. Minor access roads
 * (Croton Spring Road, spur roads) stay classifiable as drives but are not headlines.
 */
const HEADLINE_SCENIC_DRIVE_RE =
  /\b(scenic\s+drive|byway|parkway|highway|hwy\.?|going[- ]to[- ]the[- ]sun|ross\s+maxwell(?:\s+scenic\s+drive)?|chisos\s+basin\s+road|fig\s+tree\s+drive|tioga|beartooth|trail\s+ridge)\b/i;

/** Generic planner filler — never schedule as a stop (except allowed departure pack-up). */
export const PLACEHOLDER_ITEM_RE =
  /^(scenic drive near|named day hike (near|associated)|open-air afternoon|guided or self-paced|museum or landmark visit|neighborhood wandering|beach morning and a sunset|trail-skills or overnight|cool-down swim or viewpoint near|continue exploring around|settle in and ease into)/i;

/** Soft evening templates that never name a real venue. */
export const MARKET_STROLL_FILLER_RE =
  /\bevening\s*[—–-]\s*market stroll or a named restaurant\b/i;

/** "Window Trail near Big Bend National Park." / "Grinnell … near Glacier…" */
export const NEAR_DEST_FILLER_RE =
  /\bnear\s+[A-Z][\w'’.-]*(?:\s+[A-Z][\w'’.-]*)*(?:\s*\([^)]*\))?\s*\.?$/;

/** "Museum or landmark visit in Big Bend National Park." */
export const VISIT_IN_DEST_FILLER_RE =
  /\b(visit|afternoon|morning|day hike|explore|wandering).*\bin\s+[A-Z][\w'’.-]/i;

export const FULL_DAY_HIKE_MI = 8;
/** Same-day companion / dinner-at-stay max haversine miles. */
export const SAME_AREA_MAX_MI = 30;

/**
 * Named park sub-areas — haversine alone misses Glacier west↔east (road time ≫ crow flies).
 * @returns {string|null} area key, or null when unknown / not a split park
 */
export function parkAreaKey(destOrName, placeName) {
  const destName =
    typeof destOrName === 'string' ? destOrName : destOrName?.name || destOrName?.id || '';
  const d = String(destName).toLowerCase();
  const n = String(placeName || '')
    .split('—')[0]
    .replace(/^Full day:\s*/i, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .toLowerCase();
  if (!n) return null;
  if (/\bglacier\b/.test(d)) {
    if (/mcdonald|apgar|avalanche|fish creek|lake mcdonald/.test(n)) return 'west';
    if (/many glacier|grinnell|swiftcurrent|iceberg|ptarmigan/.test(n)) return 'east';
    if (/logan|highline|hidden lake|going[- ]to[- ]the[- ]sun|st\.?\s*mary|jackson glacier/.test(n)) {
      return 'central';
    }
    return null;
  }
  if (/\bbig bend\b/.test(d)) {
    if (/santa elena|ross maxwell|sotol|mule ears|castolon|burro mesa/.test(n)) return 'west';
    if (/chisos|window|emory|south rim|lost mine|basin lodge|casa grande/.test(n)) return 'chisos';
    if (/hot springs|rio grande village|boquillas|mariscal/.test(n)) return 'east';
    if (/marathon|gage/.test(n)) return 'marathon';
    return null;
  }
  return null;
}

/** True when two stops share a park sub-area, or either is unzoned (fall back to caller). */
export function sameParkArea(dest, a, b) {
  const ka = parkAreaKey(dest, typeof a === 'string' ? a : a?.name || a);
  const kb = parkAreaKey(dest, typeof b === 'string' ? b : b?.name || b);
  if (!ka || !kb) return true;
  // Central Glacier pairs with either valley for a day hike; west↔east never.
  if (/\bglacier\b/i.test(dest?.name || '')) {
    if (ka === 'central' || kb === 'central') return true;
  }
  return ka === kb;
}

/**
 * True when the name (or OSM tags) describe a scenic drive / road, not a trail.
 * "Fig Tree Drive rainforest walk" → false (walk wins).
 * "Fig Tree Drive", "Ross Maxwell Scenic Drive", "Going-to-the-Sun Road",
 * "Chisos Basin Road" → true.
 */
export function isScenicDriveName(name, osmTags = null) {
  const s = String(name || '').trim();
  if (!s) return false;
  if (TRAIL_NAME_RE.test(s)) return false;

  const tags = osmTags && typeof osmTags === 'object' ? osmTags : {};
  const hw = String(tags.highway || '').toLowerCase();
  if (hw) {
    if (OSM_FOOT_HIGHWAYS.has(hw)) return false;
    if (OSM_ROAD_HIGHWAYS.has(hw)) return true;
  }
  if (String(tags.route || '').toLowerCase() === 'road') return true;

  if (SCENIC_DRIVE_NAME_RE.test(s)) return true;
  if (ROAD_SUFFIX_RE.test(s)) return true;
  return false;
}

/** True for a real hiking / walking trail stop. */
export function isTrailStopName(name, osmTags = null) {
  const s = String(name || '').trim();
  if (!s) return false;
  if (isScenicDriveName(s, osmTags)) return false;
  if (TRAIL_NAME_RE.test(s)) return true;
  // Emory Peak / similar summit day hikes
  if (PEAK_HIKE_RE.test(s) && !ROAD_SUFFIX_RE.test(s)) return true;
  const tags = osmTags && typeof osmTags === 'object' ? osmTags : {};
  const hw = String(tags.highway || '').toLowerCase();
  if (OSM_FOOT_HIGHWAYS.has(hw)) return true;
  if (String(tags.route || '').toLowerCase() === 'hiking') return true;
  if (String(tags.sac_scale || '')) return true;
  return false;
}

/**
 * True for a scenic drive that deserves a day title / primary route.
 * Minor park spur roads are scenic-drive-class but not headlines.
 */
export function isHeadlineScenicDrive(name, osmTags = null) {
  const s = String(name || '').trim();
  if (!s || !isScenicDriveName(s, osmTags)) return false;
  if (HEADLINE_SCENIC_DRIVE_RE.test(s)) return true;
  return false;
}

/**
 * @param {string} text
 * @param {{ allowDepartPackUp?: boolean, destName?: string }} [opts]
 */
export function isPlaceholderItem(text, opts = {}) {
  const raw = String(text || '').trim();
  const bare = raw.split('—')[0].trim();
  if (!bare) return true;
  if (opts.allowDepartPackUp && /^pack up and depart from\b/i.test(bare)) return false;
  if (/^pack up and depart from\b/i.test(bare) && !opts.allowDepartPackUp) return true;
  if (PLACEHOLDER_ITEM_RE.test(bare)) return true;
  if (MARKET_STROLL_FILLER_RE.test(raw) || MARKET_STROLL_FILLER_RE.test(bare)) return true;
  if (NEAR_DEST_FILLER_RE.test(bare) && !isTrailStopName(bare.replace(NEAR_DEST_FILLER_RE, '').trim())) {
    // "Window Trail near Big Bend…" — trail name + near dest = filler blurb
    if (/\bnear\b/i.test(bare)) return true;
  }
  if (/\bnear\b/i.test(bare) && opts.destName) {
    const destFold = String(opts.destName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
    const bareFold = bare.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (destFold && bareFold.includes(destFold) && /\bnear\b/i.test(bare)) return true;
  }
  if (VISIT_IN_DEST_FILLER_RE.test(bare) && /\b(museum or landmark|open-air|guided or self-paced|neighborhood wandering)\b/i.test(bare)) {
    return true;
  }
  // Summary-style echo: "<Trail Name> near <Dest>"
  if (/^.+\s+near\s+.+\.?$/i.test(bare) && !/\b(dinner|sunset|stargaz|lodge|hotel|restaurant)\b/i.test(bare)) {
    return true;
  }
  return false;
}

/** Collect real POI names from a destination for filler replacement. */
export function explorePoolNames(dest = {}) {
  const out = [];
  const seen = new Set();
  const push = (n) => {
    const s = String(n || '')
      .split('—')[0]
      .trim();
    if (!s || isPlaceholderItem(s, { destName: dest.name })) return;
    const key = s.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };
  for (const r of dest.routes || []) {
    if (r?.activity === 'hiking' || r?.activity === 'scenic_drive') push(r.name);
  }
  for (const list of Object.values(dest.itineraryIdeas || {})) {
    for (const n of list || []) push(n);
  }
  for (const n of dest.highlights || []) push(n);
  for (const n of Object.keys(dest.placePoints || {})) push(n);
  for (const n of Object.keys(dest.attractionMeta || {})) push(n);
  return out;
}

/**
 * @returns {'scenic_drive'|'trail'|'beach'|'sightseeing'|'city'|'outdoors'|'other'}
 */
export function classifyStopKind(name, meta = null) {
  const s = String(name || '').trim();
  if (!s) return 'other';
  const osmTags = meta?.osmTags || meta?.tags || null;
  const kindHint = String(meta?.kind || meta?.category || '').toLowerCase();

  if (isScenicDriveName(s, osmTags) || kindHint === 'scenic_drive' || kindHint === 'road') {
    return 'scenic_drive';
  }
  if (isTrailStopName(s, osmTags) || kindHint === 'trail' || kindHint === 'path') {
    return 'trail';
  }
  if (kindHint === 'beach' || /\b(beach|snorkel|reef|stingray)\b/i.test(s)) return 'beach';
  if (
    kindHint === 'sight' ||
    kindHint === 'sightseeing' ||
    /\b(fort|dockyard|museum|cathedral|ruins|plantation|landmark|monument)\b/i.test(s)
  ) {
    return 'sightseeing';
  }
  if (/\b(market|neighborhood|district|old town|harbour|harbor|village)\b/i.test(s)) return 'city';
  if (/\b(lookout|viewpoint|canyon|falls|garden|park|heights|hot springs)\b/i.test(s)) {
    return 'outdoors';
  }
  return 'other';
}

export function itemsHaveTrailStop(items = [], route = null) {
  if (route?.name && isTrailStopName(route.name) && route.activity !== 'scenic_drive') return true;
  if (route?.activity === 'hiking' && route?.name && !isScenicDriveName(route.name)) return true;
  for (const it of items || []) {
    const text = typeof it === 'string' ? it : it?.text || it?.name || '';
    // Strip duration suffixes for classification
    const bare = String(text).split('—')[0].trim();
    if (isTrailStopName(bare)) return true;
  }
  return false;
}

export function itemsHaveScenicDrive(items = [], route = null) {
  if (route?.name && isScenicDriveName(route.name)) return true;
  if (route?.activity === 'scenic_drive') return true;
  for (const it of items || []) {
    const text = typeof it === 'string' ? it : it?.text || it?.name || '';
    const bare = String(text).split('—')[0].trim();
    if (isScenicDriveName(bare)) return true;
  }
  return false;
}

/** Day title prefix from stop kinds. */
export function dayTitleForFocus(focus, primaryStop = '') {
  const stop = String(primaryStop || '').trim();
  if (stop && isScenicDriveName(stop)) {
    return stop.length <= 48 ? `Scenic drive: ${stop}` : `Scenic drive: ${stop.slice(0, 45)}…`;
  }
  const labels = {
    sightseeing: 'Sightseeing day',
    hiking: 'Trail day',
    outdoors: 'Outdoors day',
    city: 'Neighborhoods & culture',
    backpacking: 'Backpacking day',
    beach: 'Beach & relax',
    resort: 'Resort day',
  };
  const label = labels[focus] || 'Explore';
  if (stop && stop.length <= 48) return `${label}: ${stop}`;
  // Never return a bare generic like "Outdoors day" / "Sightseeing day" with no stop.
  if (stop) return `${label}: ${stop.slice(0, 45)}…`;
  return label === 'Explore' ? 'Explore the area' : `${label} nearby`;
}
