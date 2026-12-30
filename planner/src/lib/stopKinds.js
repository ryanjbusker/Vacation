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

/** Summit / peak day-hike names (Emory Peak, etc.) — not roads. */
const PEAK_HIKE_RE = /\b(peak|summit)\b/i;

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

/** Generic planner filler — never schedule as a stop. */
export const PLACEHOLDER_ITEM_RE =
  /^(scenic drive near|named day hike (near|associated)|open-air afternoon in the parks)/i;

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

export function isPlaceholderItem(text) {
  const bare = String(text || '')
    .split('—')[0]
    .trim();
  return !bare || PLACEHOLDER_ITEM_RE.test(bare);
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
  return label;
}
