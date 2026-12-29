/**
 * Build-your-own: activity cards, proximity re-ranking, day clustering.
 */

import { driveHaversineMi } from './drive.js';

const CATEGORY_ALIASES = {
  beach: ['beach', 'coast', 'snorkel', 'swim', 'cove', 'bay'],
  trail: ['trail', 'hike', 'hiking', 'trek', 'backpacking', 'path'],
  sight: ['sight', 'fort', 'dockyard', 'museum', 'viewpoint', 'lookout', 'ruin', 'historic', 'monument'],
  food: ['food', 'restaurant', 'cafe', 'dining', 'market', 'cuisine'],
  tour: ['tour', 'excursion', 'boat', 'cruise', 'guided'],
  nightlife: ['nightlife', 'bar', 'club', 'music', 'evening'],
  outdoors: ['outdoors', 'park', 'nature', 'wildlife', 'camp'],
  water: ['water', 'kayak', 'paddle', 'surf', 'dive'],
};

export function normalizeCategory(raw = '') {
  const s = String(raw).toLowerCase();
  for (const [cat, keys] of Object.entries(CATEGORY_ALIASES)) {
    if (keys.some((k) => s.includes(k))) return cat;
  }
  if (/\b(fort|dockyard|castle|palace|cathedral)\b/.test(s)) return 'sight';
  if (/\bbeach|cove|bay\b/.test(s)) return 'beach';
  return 'sight';
}

export function categoryFromStop(stop = {}) {
  const blob = `${stop.name || ''} ${stop.type || ''} ${stop.kind || ''} ${stop.category || ''}`.toLowerCase();
  return normalizeCategory(blob);
}

/**
 * Infer day focus from stop types — keep backpacking when present;
 * fort/dockyard → sightseeing; beach → beach; etc.
 */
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

/**
 * Haversine meters between two lat/lon points.
 */
export function distanceMeters(a, b) {
  const mi = driveHaversineMi(a, b);
  if (mi == null) return Infinity;
  return mi * 1609.344;
}

/**
 * Deduplicate places within ~threshold meters (default 300m), not just by name.
 */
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

/**
 * Build activity cards from destination ideas, routes, AI stops, and live features.
 */
export function buildActivityCards(dest, { features = [], weights = {} } = {}) {
  const cards = [];
  const push = (card) => {
    if (!card?.name) return;
    cards.push({
      id: card.id || `act-${cards.length}-${slug(card.name)}`,
      name: card.name,
      category: normalizeCategory(card.category || card.type || card.kind || card.name),
      description: card.description || card.extract || card.tip || '',
      image: card.image || card.thumbnail || null,
      durationHours: card.durationHours ?? estimateDuration(card.category || card.type),
      lat: card.lat ?? null,
      lon: card.lon ?? null,
      source: card.source || 'curated',
    });
  };

  const ideas = dest?.itineraryIdeas;
  if (Array.isArray(ideas)) {
    for (const idea of ideas) {
      push({
        name: idea,
        category: idea,
        description: `Suggested for ${dest.name}`,
        durationHours: 2.5,
        lat: dest.lat,
        lon: dest.lon,
        source: 'idea',
      });
    }
  } else if (ideas && typeof ideas === 'object') {
    for (const [cat, list] of Object.entries(ideas)) {
      for (const idea of list || []) {
        const pt = dest.placePoints?.[idea];
        push({
          name: idea,
          category: cat,
          description: `Suggested for ${dest.name}`,
          durationHours: estimateDuration(cat),
          lat: pt?.lat ?? dest.lat,
          lon: pt?.lon ?? dest.lon,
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
    push({
      name: h,
      category: h,
      description: `Highlight in ${dest.name}`,
      lat: dest.lat,
      lon: dest.lon,
      source: 'highlight',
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

  const deduped = dedupeByProximity(cards, { thresholdM: 300 });
  return scoreAndSortCards(deduped, weights);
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

export function scoreAndSortCards(cards, weights = {}) {
  const w = {
    beach: Number(weights.beach) || 0,
    hiking: Number(weights.hiking) || 0,
    outdoors: Number(weights.outdoors) || 0,
    culture: Number(weights.culture) || 0,
    food: Number(weights.food) || 0,
    nightlife: Number(weights.nightlife) || 0,
    relax: Number(weights.relax) || 0,
  };
  return [...cards]
    .map((c) => {
      let score = 40;
      const cat = c.category;
      if (cat === 'beach' || cat === 'water') score += w.beach * 8 + w.relax * 3;
      if (cat === 'trail') score += w.hiking * 10 + w.outdoors * 5;
      if (cat === 'outdoors') score += w.outdoors * 8 + w.hiking * 4;
      if (cat === 'sight') score += w.culture * 8;
      if (cat === 'food') score += w.food * 10;
      if (cat === 'nightlife') score += w.nightlife * 10;
      if (cat === 'tour') score += w.culture * 3 + w.outdoors * 3;
      return { ...c, score };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Re-rank remaining suggestions to minimize travel from already-picked items.
 * Nearby options first; distance/drive-time from picks.
 */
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

/**
 * Cluster picks into `nights` days by proximity (greedy nearest-neighbor seed + assign).
 * Orders each day to minimize travel (nearest-neighbor tour from day centroid).
 */
export function clusterPicksIntoDays(picks, nights) {
  const list = (picks || []).filter(Boolean);
  const n = Math.max(1, Math.min(Number(nights) || 1, Math.max(1, list.length)));
  if (!list.length) return [];

  // Seed: spread picks across the map (farthest-point sampling)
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

  // Assign remaining with coords to nearest seed cluster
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

  // Round-robin place items without coords
  without.forEach((p, i) => {
    const idx = clusters.length ? i % clusters.length : 0;
    if (!clusters[idx]) clusters[idx] = [];
    clusters[idx].push(p);
  });

  // Ensure we have exactly n days (merge or pad)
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

/** Nearest-neighbor ordering starting from centroid-ish first point. */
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
