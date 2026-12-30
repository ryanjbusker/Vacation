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

/**
 * Canonical key for dedupe. Aliases of the same place share one key.
 */
export function placeCanonicalKey(name) {
  const core = normalizePlaceCore(name);
  if (!core) return '';
  for (const group of PLACE_ALIAS_GROUPS) {
    const canon = attractionKey(group[0]);
    for (const alias of group) {
      const a = attractionKey(alias);
      if (!a) continue;
      if (core === a || core.includes(a) || a.includes(core)) return canon;
    }
  }
  return core;
}

export function placesAreSame(a, b) {
  const ka = placeCanonicalKey(a);
  const kb = placeCanonicalKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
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
