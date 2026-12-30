/**
 * Canonical place keys so aliases count as one stop
 * (e.g. Nelson's Dockyard ≈ Antigua Naval Dockyard …).
 */

/** Known alias groups — first entry is the preferred display key. */
export const PLACE_ALIAS_GROUPS = [
  ['nelsons dockyard', 'antigua naval dockyard', 'naval dockyard and related', 'english harbour dockyard'],
  ['shirley heights lookout', 'shirley heights'],
  ['half moon bay', 'half moon bay beach', 'mill reef half moon bay', 'mill reef–half moon bay', 'mill reef-half moon bay'],
  ['devils bridge', 'devil bridge'],
  ['stingray city', 'sting ray city'],
  // Same Antigua summit under several OSM / local names
  [
    'signal hill / mt obama',
    'signal hill',
    'mount obama trail',
    'mt obama trail',
    'mount obama',
    'mt obama',
    'boggy peak',
    'boggy peak trail',
  ],
  // Glacier: Swiftcurrent Lake and the Many Glacier lodge lakeshore are one stop.
  [
    'swiftcurrent lake',
    'lakeshore walk along swiftcurrent lake',
    'sunset along swiftcurrent lake',
    'swiftcurrent lake shoreline stroll',
    'many glacier hotel lakeshore',
    'many glacier lakeshore',
  ],
];

export function attractionKey(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Strip noisy UNESCO / disambiguator tails before matching. */
export function normalizePlaceCore(name) {
  let k = attractionKey(name);
  k = k
    .replace(/andrelatedarchaeologicalsites$/i, '')
    .replace(/relatedarchaeologicalsites$/i, '')
    .replace(/archaeologicalsites$/i, '')
    .replace(/antiguaandbarbuda$/i, '')
    .replace(/nationalpark$/i, '')
    .replace(/worldheritagesite$/i, '');
  return k;
}

/** Trail/hike activity marker — lookout trail ≠ lookout dinner viewpoint. */
function trailActivityCore(core) {
  const s = String(core || '');
  // Match trail/hike even when distance junk follows (e.g. ...trail15mieasy)
  if (/(trail|hike|hiking|walk)(?=$|\d|mi|ft|easy|moderate|hard|strenuous)/i.test(s)) {
    const base = s.replace(/(trail|hike|hiking|walk).*$/i, '');
    return { base, trail: true };
  }
  return { base: s, trail: false };
}

/**
 * Canonical key for dedupe. Aliases of the same place share one key.
 * "Shirley Heights Lookout Trail" stays distinct from "Shirley Heights Lookout"
 * so a daytime hike and a sunset visit can both appear.
 */
export function placeCanonicalKey(name) {
  const core = normalizePlaceCore(name);
  if (!core) return '';
  const coreTrail = trailActivityCore(core);
  for (const group of PLACE_ALIAS_GROUPS) {
    const canon = attractionKey(group[0]);
    for (const alias of group) {
      const a = attractionKey(alias);
      if (!a) continue;
      if (core === a) return canon;
      const aliasTrail = trailActivityCore(a);
      // Do not collapse a trail/hike name into a non-trail alias (or the reverse)
      if (coreTrail.trail !== aliasTrail.trail) continue;
      if (core.includes(a) || a.includes(core)) return canon;
    }
  }
  return core;
}

export function placesAreSame(a, b) {
  const ka = placeCanonicalKey(a);
  const kb = placeCanonicalKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const aTrail = trailActivityCore(ka);
  const bTrail = trailActivityCore(kb);
  // Trail/hike names stay distinct from the non-trail viewpoint of the same hill
  if (aTrail.trail !== bTrail.trail) return false;
  // Containment for long UNESCO titles vs short local names
  if (ka.length >= 8 && kb.length >= 8 && (ka.includes(kb) || kb.includes(ka))) return true;
  return false;
}

/**
 * Prefer the shorter, cleaner label when two names refer to the same place.
 */
export function preferredPlaceName(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  const score = (s) =>
    (s.length <= 40 ? 5 : 0) +
    (/naval dockyard and related|archaeological sites|antigua and barbuda/i.test(s) ? -8 : 0) +
    (/nelson/i.test(s) ? 3 : 0);
  return score(sa) >= score(sb) ? sa : sb;
}
