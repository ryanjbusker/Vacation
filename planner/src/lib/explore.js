/**
 * Build-your-own: activity cards, proximity re-ranking, day clustering.
 */

import { driveHaversineMi } from './drive.js';

const CATEGORY_ALIASES = {
  beach: ['beach', 'coast', 'snorkel', 'swim', 'cove', 'bay'],
  trail: ['trail', 'hike', 'hiking', 'trek', 'backpacking', 'path'],
  sight: ['sight', 'fort', 'dockyard', 'museum', 'viewpoint', 'lookout', 'ruin', 'historic', 'monument', 'plantation'],
  food: ['food', 'restaurant', 'cafe', 'café', 'dining', 'market', 'cuisine', 'bakery'],
  tour: ['tour', 'excursion', 'boat', 'cruise', 'guided', 'catamaran'],
  nightlife: ['nightlife', 'bar', 'club', 'pub', 'music', 'evening', 'nightclub'],
  outdoors: ['outdoors', 'park', 'nature', 'wildlife', 'camp', 'garden', 'reserve'],
  water: ['water', 'kayak', 'paddle', 'surf', 'dive', 'marina', 'reef', 'aquarium', 'snorkel'],
};

export function normalizeCategory(raw = '') {
  const s = String(raw).toLowerCase();
  // Historic / named sights before short tokens like "bar" inside Barrington.
  if (/\b(fort|dockyard|castle|palace|cathedral|plantation|museum|monument|ruin)\b/.test(s)) {
    return 'sight';
  }
  if (/\b(restaurant|cafe|café|marketplace|bakery|dining|cuisine)\b/.test(s)) return 'food';
  if (/\b(nightclub|nightlife|pub|biergarten)\b/.test(s) || /(^|[\s&])bars?\b/.test(s)) {
    return 'nightlife';
  }
  if (/\b(beach|cove)\b/.test(s) || (/\bbay\b/.test(s) && !/\brestaurant/.test(s))) return 'beach';
  if (/\b(marina|snorkel|dive|kayak|reef|aquarium)\b/.test(s)) return 'water';
  if (/\b(boat|tour|cruise|catamaran|excursion|zip\s*line)\b/.test(s)) return 'tour';
  if (/\b(trail|hike|hiking|trek|path)\b/.test(s)) return 'trail';
  if (/\b(park|garden|nature|viewpoint|lookout|outdoors|wildlife|reserve)\b/.test(s)) return 'outdoors';
  for (const [cat, keys] of Object.entries(CATEGORY_ALIASES)) {
    if (keys.some((k) => (k.length <= 3 ? new RegExp(`\\b${k}\\b`, 'i').test(s) : s.includes(k)))) {
      return cat;
    }
  }
  return 'sight';
}

export function categoryFromStop(stop = {}) {
  const blob = `${stop.name || ''} ${stop.type || ''} ${stop.kind || ''} ${stop.category || ''}`.toLowerCase();
  return normalizeCategory(blob);
}

export function focusFromStops(stops = [], fallback = 'sightseeing') {
  const blob = stops
    .map((s) => `${s.name || ''} ${s.type || ''} ${s.kind || ''} ${s.category || ''}`)
    .join(' ')
    .toLowerCase();
  if (/\bbackpacking\b/.test(blob)) return 'backpacking';
  if (/\b(fort|dockyard|museum|ruin|historic|monument|castle)\b/.test(blob)) return 'sightseeing';
  if (/\b(beach|cove|bay|snorkel)\b/.test(blob)) return 'beach';
  if (/\b(trail|hike|hiking)\b/.test(blob)) return 'hiking';
  if (/\b(outdoors|nature|park|viewpoint|lookout|bridge)\b/.test(blob)) return 'outdoors';
  if (/\b(relax|spa|resort)\b/.test(blob)) return 'relax';
  if (/\b(food|restaurant|market)\b/.test(blob)) return 'food';
  return fallback;
}

export function distanceMeters(a, b) {
  const mi = driveHaversineMi(a, b);
  if (mi == null) return Infinity;
  return mi * 1609.344;
}

export function dedupeByProximity(places, { thresholdM = 300, nameKey = 'name' } = {}) {
  const out = [];
  for (const p of places || []) {
    if (!p) continue;
    const lat = p.lat ?? p.latitude;
    const lon = p.lon ?? p.longitude ?? p.lng;
    const name = String(p[nameKey] || '').toLowerCase().trim();
    const dup = out.find((o) => {
      const oLat = o.lat ?? o.latitude;
      const oLon = o.lon ?? o.longitude ?? o.lng;
      if (lat != null && lon != null && oLat != null && oLon != null) {
        if (distanceMeters({ lat, lon }, { lat: oLat, lon: oLon }) <= thresholdM) return true;
      }
      if (name && String(o[nameKey] || '').toLowerCase().trim() === name) return true;
      return false;
    });
    if (!dup) {
      out.push({
        ...p,
        lat: lat ?? p.lat,
        lon: lon ?? p.lon,
      });
    }
  }
  return out;
}

function slug(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

function estimateDuration(cat) {
  const c = normalizeCategory(cat);
  if (c === 'trail' || c === 'outdoors') return 4;
  if (c === 'beach' || c === 'water') return 3;
  if (c === 'tour') return 3.5;
  if (c === 'nightlife') return 2.5;
  if (c === 'food') return 1.5;
  return 2;
}

/**
 * Map interest weights → categories that should remain after filtering.
 * High weight (≥20) keeps matching categories; if nothing qualifies, keep all.
 */
export function categoriesFromWeights(weights = {}) {
  const w = weights || {};
  const cats = new Set();
  if ((w.beach || 0) >= 15) {
    cats.add('beach');
    cats.add('water');
  }
  if ((w.hiking || 0) >= 10 || (w.outdoors || 0) >= 15 || (w.backpacking || 0) >= 10) {
    cats.add('trail');
    cats.add('outdoors');
  }
  if ((w.sightseeing || 0) >= 15 || (w.culture || 0) >= 15) {
    cats.add('sight');
    cats.add('tour');
  }
  if ((w.city || 0) >= 15 || (w.food || 0) >= 15) {
    cats.add('food');
    cats.add('nightlife');
    cats.add('sight');
  }
  if ((w.nightlife || 0) >= 15) cats.add('nightlife');
  if ((w.relax || 0) >= 20) {
    cats.add('beach');
    cats.add('water');
  }
  return cats;
}

export function filterCardsByWeights(cards, weights = {}) {
  const allowed = categoriesFromWeights(weights);
  if (!allowed.size) return cards;
  const filtered = (cards || []).filter((c) => allowed.has(c.category));
  // If weights wipe everything, fall back to full list
  return filtered.length ? filtered : cards;
}

export function filterCardsByCategory(cards, category = 'all') {
  if (!category || category === 'all') return cards;
  if (category === 'water') {
    return (cards || []).filter((c) => c.category === 'water' || c.category === 'beach');
  }
  if (category === 'tour' || category === 'tours') {
    return (cards || []).filter(
      (c) => c.category === 'tour' || /\b(tour|cruise|catamaran|boat|zip\s*line|excursion)\b/i.test(c.name),
    );
  }
  if (category === 'nightlife') {
    return (cards || []).filter(
      (c) => c.category === 'nightlife' || /(^|[\s&])bars?\b|\b(pub|nightclub|nightlife)\b/i.test(c.name),
    );
  }
  return (cards || []).filter((c) => c.category === category);
}

/**
 * Build activity cards from destination ideas, routes, attractionMeta, and features.
 */
export function buildActivityCards(
  dest,
  { features = [], weights = {}, attractionMeta = null, filterByWeights = true } = {},
) {
  const cards = [];
  const push = (card) => {
    if (!card?.name) return;
    const lat = card.lat ?? null;
    const lon = card.lon ?? null;
    cards.push({
      id: card.id || `act-${cards.length}-${slug(card.name)}`,
      name: card.name,
      category: normalizeCategory(card.category || card.type || card.kind || card.name),
      description: card.description || card.extract || card.tip || '',
      image: card.image || card.thumbnail || null,
      durationHours: card.durationHours ?? estimateDuration(card.category || card.type),
      lat,
      lon,
      source: card.source || 'curated',
      needsGeocode: lat == null || lon == null,
    });
  };

  const meta = attractionMeta || dest?.attractionMeta || {};
  for (const [name, info] of Object.entries(meta)) {
    if (!info || typeof info !== 'object') continue;
    push({
      name,
      category: info.kind || info.category || name,
      description: info.description || info.extract || `Point of interest in ${dest?.name || 'this place'}`,
      image: info.image || info.thumbnail || null,
      lat: info.lat,
      lon: info.lon,
      source: info.source || 'poi',
      durationHours: info.durationHours,
    });
  }

  for (const f of features || []) {
    push({
      name: f.name || f.title,
      category: f.type || f.category || f.kind || 'sight',
      description: f.description || f.extract || '',
      image: f.thumbnail || f.image,
      lat: f.lat,
      lon: f.lon,
      source: f.source || 'poi',
      durationHours: f.durationHours,
    });
  }

  const ideas = dest?.itineraryIdeas;
  if (Array.isArray(ideas)) {
    for (const idea of ideas) {
      const pt = dest.placePoints?.[idea];
      const m = meta[idea];
      push({
        name: idea,
        category: idea,
        description: m?.description || `Suggested for ${dest.name}`,
        image: m?.image || null,
        durationHours: 2.5,
        lat: pt?.lat ?? m?.lat ?? null,
        lon: pt?.lon ?? m?.lon ?? null,
        source: 'idea',
      });
    }
  } else if (ideas && typeof ideas === 'object') {
    for (const [cat, list] of Object.entries(ideas)) {
      for (const idea of list || []) {
        const pt = dest.placePoints?.[idea];
        const m = meta[idea];
        push({
          name: idea,
          category: cat,
          description: m?.description || `Suggested for ${dest.name}`,
          image: m?.image || pt?.image || null,
          durationHours: estimateDuration(cat),
          lat: pt?.lat ?? m?.lat ?? null,
          lon: pt?.lon ?? m?.lon ?? null,
          source: 'idea',
        });
      }
    }
  }

  for (const route of dest?.routes || []) {
    for (const stop of route.stops || []) {
      push({
        name: stop.name,
        category: stop.type || route.kind || 'outdoors',
        description: stop.tip || `${route.name} stop`,
        durationHours: stop.type === 'backpacking' ? 6 : 3,
        lat: stop.lat,
        lon: stop.lon,
        source: 'route',
      });
    }
  }

  for (const h of dest?.highlights || []) {
    const pt = dest.placePoints?.[h];
    const m = meta[h];
    push({
      name: h,
      category: h,
      description: m?.description || `Highlight in ${dest.name}`,
      image: m?.image || null,
      lat: pt?.lat ?? m?.lat ?? null,
      lon: pt?.lon ?? m?.lon ?? null,
      source: 'highlight',
    });
  }

  // Prefer cards with coordinates; keep need-geocode ones for later enrichment
  let deduped = dedupeByProximity(cards, { thresholdM: 300 });
  // Merge better descriptions/images onto name duplicates already handled by proximity
  deduped = scoreAndSortCards(deduped, weights);
  // Explore chips need full category coverage — weight filter only for ranking-sensitive flows.
  return filterByWeights ? filterCardsByWeights(deduped, weights) : deduped;
}

export function scoreAndSortCards(cards, weights = {}) {
  const w = {
    beach: Number(weights.beach) || 0,
    hiking: Number(weights.hiking) || 0,
    outdoors: Number(weights.outdoors) || 0,
    culture: Number(weights.culture) || Number(weights.sightseeing) || 0,
    food: Number(weights.food) || Number(weights.city) || 0,
    nightlife: Number(weights.nightlife) || 0,
    relax: Number(weights.relax) || 0,
    sightseeing: Number(weights.sightseeing) || 0,
    city: Number(weights.city) || 0,
  };
  return [...cards]
    .map((c) => {
      let score = 40;
      const cat = c.category;
      if (cat === 'beach' || cat === 'water') score += w.beach * 8 + w.relax * 3;
      if (cat === 'trail') score += w.hiking * 10 + w.outdoors * 5;
      if (cat === 'outdoors') score += w.outdoors * 8 + w.hiking * 4;
      if (cat === 'sight') score += w.sightseeing * 8 + w.culture * 4;
      if (cat === 'food') score += w.food * 10 + w.city * 4;
      if (cat === 'nightlife') score += w.nightlife * 10 + w.city * 3;
      if (cat === 'tour') score += w.sightseeing * 3 + w.outdoors * 3 + w.beach * 2;
      if (c.image) score += 8;
      if (c.description && c.description.length > 40) score += 5;
      if (c.lat != null) score += 4;
      return { ...c, score };
    })
    .sort((a, b) => b.score - a.score);
}

export function rerankByProximity(candidates, picks, { maxNearMi = 25 } = {}) {
  if (!picks?.length) {
    return {
      near: [],
      rest: [...(candidates || [])],
      all: [...(candidates || [])],
    };
  }

  const pickCoords = picks.filter((p) => p.lat != null && p.lon != null);
  const scored = (candidates || []).map((c) => {
    if (c.lat == null || c.lon == null || !pickCoords.length) {
      return { ...c, distMi: null, nearPicks: false };
    }
    let minMi = Infinity;
    for (const p of pickCoords) {
      const mi = driveHaversineMi(c, p);
      if (mi != null && mi < minMi) minMi = mi;
    }
    return {
      ...c,
      distMi: Number.isFinite(minMi) ? Math.round(minMi * 10) / 10 : null,
      nearPicks: Number.isFinite(minMi) && minMi <= maxNearMi,
    };
  });

  scored.sort((a, b) => {
    if (a.distMi == null && b.distMi == null) return (b.score || 0) - (a.score || 0);
    if (a.distMi == null) return 1;
    if (b.distMi == null) return -1;
    if (a.distMi !== b.distMi) return a.distMi - b.distMi;
    return (b.score || 0) - (a.score || 0);
  });

  const near = scored.filter((c) => c.nearPicks);
  const rest = scored.filter((c) => !c.nearPicks);
  return { near, rest, all: scored };
}

export function clusterPicksIntoDays(picks, nights) {
  const list = (picks || []).filter(Boolean);
  const n = Math.max(1, Math.min(Number(nights) || 1, Math.max(1, list.length)));
  if (!list.length) return [];

  const withCoords = list.filter((p) => p.lat != null && p.lon != null);
  const without = list.filter((p) => p.lat == null || p.lon == null);
  const seeds = [];
  if (withCoords.length) {
    seeds.push(withCoords[0]);
    while (seeds.length < Math.min(n, withCoords.length)) {
      let best = null;
      let bestMin = -1;
      for (const p of withCoords) {
        if (seeds.includes(p)) continue;
        const minD = Math.min(...seeds.map((s) => driveHaversineMi(p, s) ?? 0));
        if (minD > bestMin) {
          bestMin = minD;
          best = p;
        }
      }
      if (!best) break;
      seeds.push(best);
    }
  }

  const clusters = seeds.map((s) => [s]);
  const assigned = new Set(seeds);

  for (const p of withCoords) {
    if (assigned.has(p)) continue;
    let bestI = 0;
    let bestD = Infinity;
    for (let i = 0; i < clusters.length; i++) {
      const seed = clusters[i][0];
      const d = driveHaversineMi(p, seed) ?? Infinity;
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    clusters[bestI].push(p);
    assigned.add(p);
  }

  without.forEach((p, i) => {
    const idx = clusters.length ? i % clusters.length : 0;
    if (!clusters[idx]) clusters[idx] = [];
    clusters[idx].push(p);
  });

  while (clusters.length > n) {
    const last = clusters.pop();
    clusters[clusters.length - 1].push(...last);
  }
  while (clusters.length < n) {
    clusters.push([]);
  }

  return clusters.map((items, i) => ({
    day: i + 1,
    title: `Day ${i + 1} · My picks`,
    focus: focusFromStops(items, 'sightseeing'),
    items: orderByNearestNeighbor(items).map((p) => p.name),
    tips: [],
    pacing: 'custom',
    stops: orderByNearestNeighbor(items)
      .filter((p) => p.lat != null)
      .map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, type: p.category })),
    picks: orderByNearestNeighbor(items),
  }));
}

export function orderByNearestNeighbor(items) {
  const pts = [...(items || [])];
  if (pts.length <= 1) return pts;
  const withC = pts.filter((p) => p.lat != null && p.lon != null);
  const without = pts.filter((p) => p.lat == null || p.lon == null);
  if (!withC.length) return pts;

  const ordered = [withC[0]];
  const left = new Set(withC.slice(1));
  while (left.size) {
    const cur = ordered[ordered.length - 1];
    let best = null;
    let bestD = Infinity;
    for (const p of left) {
      const d = driveHaversineMi(cur, p) ?? Infinity;
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    if (!best) break;
    ordered.push(best);
    left.delete(best);
  }
  return [...ordered, ...without];
}

/** Base chips — resort is injected only when resort amenity cards exist. */
export const EXPLORE_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'beach', label: 'Beaches' },
  { id: 'trail', label: 'Trails' },
  { id: 'sight', label: 'Sights' },
  { id: 'food', label: 'Food' },
  { id: 'tour', label: 'Tours' },
  { id: 'nightlife', label: 'Nightlife' },
  { id: 'outdoors', label: 'Outdoors' },
  { id: 'water', label: 'Water' },
];

/**
 * Count cards per Explore chip (same filters as renderExplorePanel).
 * @returns {{ id: string, label: string, count: number }[]}
 */
export function countCardsByExploreCategory(cards = [], { includeResort = false } = {}) {
  const list = cards || [];
  const resortCount = list.filter((c) => c.category === 'resort' || c.resortAmenity).length;
  const nonResort = list.filter((c) => !(c.category === 'resort' || c.resortAmenity));
  const rows = [];
  for (const cat of EXPLORE_CATEGORIES) {
    if (cat.id === 'all') {
      rows.push({ id: 'all', label: cat.label, count: list.length });
      continue;
    }
    rows.push({
      id: cat.id,
      label: cat.label,
      count: filterCardsByCategory(nonResort, cat.id).length,
    });
  }
  if (includeResort || resortCount > 0) {
    // Insert after All — exactly once.
    rows.splice(1, 0, { id: 'resort', label: 'At your resort', count: resortCount });
  }
  return rows;
}

/**
 * Chips to render: hide empty categories (keep All). Resort only when count > 0.
 * Labels include counts, e.g. "Tours (6)".
 */
export function exploreChipModel(cards = [], { includeResort = false, hideEmpty = true } = {}) {
  return countCardsByExploreCategory(cards, { includeResort })
    .filter((c) => c.id === 'all' || c.count > 0 || !hideEmpty)
    .map((c) => ({
      ...c,
      label: c.id === 'all' ? `${c.label} (${c.count})` : `${c.label} (${c.count})`,
      disabled: c.id !== 'all' && c.count === 0,
    }));
}
