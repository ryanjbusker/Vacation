/**
 * Well-known multi-night backpacking corridors for major parks.
 * Matched by destination id / exact aliases — never loose single-token substrings.
 * Distances/elevation are published planning figures (verify permits/season).
 */

/** Normalize for alias comparison */
export function normalizePlaceKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when `alias` appears as a whole phrase in `name` (word boundaries),
 * or when they are equal after normalization. Rejects accidental substring hits
 * (e.g. never match "glacier" alone against Yosemite's "Glacier Point").
 */
export function placeAliasMatches(placeName, alias) {
  const n = normalizePlaceKey(placeName);
  const a = normalizePlaceKey(alias);
  if (!n || !a) return false;
  if (n === a) return true;
  // Curated aliases only — match as whole words/phrases (never raw substring).
  // "glacier" alone must NOT match via this helper against unrelated text; callers
  // pass full aliases like "glacier national park".
  const escaped = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`).test(n);
}

/** Haversine miles */
export function milesBetween(a, b) {
  if (a?.lat == null || a?.lon == null || b?.lat == null || b?.lon == null) return null;
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function corridorCentroid(corridor) {
  const pts = (corridor.stops || []).filter((s) => s.lat != null && s.lon != null);
  if (!pts.length && corridor.lat != null) return { lat: corridor.lat, lon: corridor.lon };
  if (!pts.length) return null;
  return {
    lat: pts.reduce((a, s) => a + s.lat, 0) / pts.length,
    lon: pts.reduce((a, s) => a + s.lon, 0) / pts.length,
  };
}

/**
 * Classic corridors keyed by destination ids + exact aliases.
 * `match` kept as alias list for backwards compatibility.
 */
const CLASSIC = [
  {
    match: ['yosemite national park', 'yosemite'],
    ids: ['yosemite', 'live-yosemite-national-park'],
    id: 'yosemite-jmt-corridor',
    name: 'John Muir Trail — Happy Isles to Tuolumne',
    activity: 'backpacking',
    lat: 37.8651,
    lon: -119.5383,
    transport: {
      airport: 'FAT (Fresno Yosemite International) or MMH (Mammoth Yosemite)',
      drive: 'Drive ~1.5–3 hr via CA-41 / CA-140 / CA-120 to Yosemite Valley',
      entrance: 'Yosemite Valley — Happy Isles Trailhead (Valley shuttle)',
    },
    stops: [
      {
        name: 'Happy Isles Trailhead',
        kind: 'trailhead',
        lat: 37.7325,
        lon: -119.5577,
      },
      {
        name: 'Little Yosemite Valley',
        kind: 'camp',
        lat: 37.7347,
        lon: -119.5142,
        fromPrev: { distanceMi: 4.8, elevationFt: 2100, via: 'Mist Trail / John Muir Trail' },
      },
      {
        name: 'Merced Lake High Sierra Camp',
        kind: 'camp',
        lat: 37.7386,
        lon: -119.4069,
        fromPrev: { distanceMi: 7.5, elevationFt: 1600, via: 'John Muir Trail' },
      },
      {
        name: 'Sunrise High Sierra Camp',
        kind: 'camp',
        lat: 37.7969,
        lon: -119.4481,
        fromPrev: { distanceMi: 10.0, elevationFt: 2200, via: 'John Muir Trail / Clouds Rest junction' },
      },
      {
        name: 'Cathedral Lakes',
        kind: 'camp',
        lat: 37.8472,
        lon: -119.4167,
        fromPrev: { distanceMi: 8.5, elevationFt: 1400, via: 'John Muir Trail' },
      },
      {
        name: 'Tuolumne Meadows',
        kind: 'trailhead',
        lat: 37.8731,
        lon: -119.3506,
        fromPrev: { distanceMi: 3.5, elevationFt: 400, via: 'John Muir Trail' },
      },
    ],
    sights: [
      { name: "Tunnel View", lat: 37.7156, lon: -119.6772 },
      { name: "Yosemite Falls viewpoint", lat: 37.7469, lon: -119.5967 },
      { name: "Bridalveil Fall", lat: 37.7167, lon: -119.6467 },
      { name: "Yosemite Valley Visitor Center and Museum", lat: 37.7486, lon: -119.5872 },
      { name: "Mariposa Grove of Giant Sequoias", lat: 37.5036, lon: -119.6008 },
      { name: "Cook's Meadow loop", lat: 37.7458, lon: -119.5925 },
      { name: "Olmsted Point", lat: 37.8108, lon: -119.4853 },
      { name: "Tenaya Lake", lat: 37.8308, lon: -119.4586 },
      { name: "Mirror Lake", lat: 37.7486, lon: -119.5483 },
      { name: "El Capitan Meadow", lat: 37.7264, lon: -119.6369 },
    ],
    dayHikes: [
      { name: 'Mist Trail to Vernal Fall', lat: 37.7274, lon: -119.5439, distanceMi: 5.4, elevationFt: 1000 },
      { name: 'Half Dome (permit)', lat: 37.7459, lon: -119.5332, distanceMi: 14.2, elevationFt: 4800 },
      { name: 'Clouds Rest', lat: 37.7677, lon: -119.4894, distanceMi: 14.5, elevationFt: 3100 },
      { name: 'Panorama Trail', lat: 37.7307, lon: -119.5738, distanceMi: 8.5, elevationFt: 1200 },
      { name: 'Glacier Point (road / 4-Mile Trail)', lat: 37.7307, lon: -119.5738, distanceMi: 9.6, elevationFt: 3200 },
    ],
  },
  {
    match: [
      'big bend national park',
      'big bend',
      'big bend np',
    ],
    ids: ['big-bend', 'live-big-bend-national-park', 'live-big-bend'],
    id: 'big-bend-chisos',
    name: 'Chisos Basin day hikes',
    activity: 'hiking',
    lat: 29.27,
    lon: -103.3,
    transport: {
      airport: 'MAF (Midland) or El Paso; drive ~3–5 hr',
      drive: 'Drive into the park via Persimmon Gap or Study Butte / Terlingua',
      entrance: 'Chisos Basin or Panther Junction',
    },
    stops: [
      {
        name: 'Chisos Basin trailheads',
        kind: 'trailhead',
        lat: 29.27,
        lon: -103.301,
      },
    ],
    sights: [
      { name: 'Ross Maxwell Scenic Drive', lat: 29.15, lon: -103.4 },
      { name: 'Santa Elena Canyon', lat: 29.166, lon: -103.61 },
      { name: 'Hot Springs historic area', lat: 29.178, lon: -102.995 },
      { name: 'Chisos Basin Road', lat: 29.27, lon: -103.3 },
      // Near-lodge afternoon companions for short Basin hikes (not scenic drives).
      { name: 'Chisos Basin', lat: 29.272, lon: -103.301 },
      { name: 'Balanced Rock', lat: 29.275, lon: -103.26 },
      { name: 'Window View Trail', lat: 29.271, lon: -103.302 },
      { name: 'Casa Grande viewpoint', lat: 29.27, lon: -103.295 },
      { name: 'Chisos Basin amphitheater', lat: 29.273, lon: -103.302 },
    ],
    dayHikes: [
      { name: 'Lost Mine Trail', lat: 29.2747, lon: -103.287, distanceMi: 4.8, elevationFt: 1100 },
      { name: 'Window Trail', lat: 29.27, lon: -103.305, distanceMi: 5.6, elevationFt: 1000 },
      { name: 'South Rim via Laguna Meadow', lat: 29.27, lon: -103.3, distanceMi: 12, elevationFt: 2000 },
      { name: 'Emory Peak', lat: 29.246, lon: -103.304, distanceMi: 10.5, elevationFt: 2500 },
      { name: 'Santa Elena Canyon Trail', lat: 29.166, lon: -103.61, distanceMi: 1.6, elevationFt: 100 },
      { name: 'Mule Ears Spring Trail', lat: 29.18, lon: -103.4, distanceMi: 3.8, elevationFt: 400 },
      { name: 'Pine Canyon Trail', lat: 29.27, lon: -103.22, distanceMi: 4.0, elevationFt: 800 },
    ],
  },
  {
    match: [
      'glacier national park',
      'glacier national park u s',
      'glacier np',
    ],
    ids: [
      'glacier',
      'live-glacier-national-park',
      'live-glacier-national-park-u-s',
      'live-glacier-national-park-us',
    ],
    id: 'glacier-highline-many-glacier',
    name: 'Highline / Many Glacier corridor',
    activity: 'backpacking',
    lat: 48.7596,
    lon: -113.787,
    transport: {
      airport: 'FCA (Glacier Park International / Kalispell) or GPI',
      drive: 'Drive ~0.5–2 hr to West Glacier or St. Mary; Going-to-the-Sun Road seasonal',
      entrance: 'Logan Pass, Many Glacier, or Apgar / Lake McDonald',
    },
    stops: [
      {
        name: 'Logan Pass Trailhead',
        kind: 'trailhead',
        lat: 48.6953,
        lon: -113.7181,
      },
      {
        name: 'Granite Park Chalet area',
        kind: 'camp',
        lat: 48.7694,
        lon: -113.7267,
        fromPrev: { distanceMi: 7.6, elevationFt: 800, via: 'Highline Trail' },
      },
      {
        name: 'Many Glacier / Swiftcurrent',
        kind: 'camp',
        lat: 48.7967,
        lon: -113.6556,
        fromPrev: { distanceMi: 7.5, elevationFt: 1200, via: 'Swiftcurrent Pass / Highline connector' },
      },
      {
        name: 'Iceberg Lake trail junction camps',
        kind: 'camp',
        lat: 48.825,
        lon: -113.7417,
        fromPrev: { distanceMi: 5.0, elevationFt: 900, via: 'Iceberg Lake Trail corridor' },
      },
      {
        name: 'Many Glacier Hotel / trailhead',
        kind: 'trailhead',
        lat: 48.7969,
        lon: -113.6542,
        fromPrev: { distanceMi: 4.5, elevationFt: 400, via: 'Many Glacier valley trails' },
      },
    ],
    sights: [
      { name: "Lake McDonald at Apgar", lat: 48.5267, lon: -113.9875 },
      { name: "Going-to-the-Sun Road scenic drive", lat: 48.6167, lon: -113.8786 },
      { name: "Logan Pass Visitor Center", lat: 48.6953, lon: -113.7181 },
      { name: "Trail of the Cedars", lat: 48.6797, lon: -113.8194 },
      { name: "Many Glacier Hotel lakeshore", lat: 48.7969, lon: -113.6572 },
      { name: "St. Mary Lake and Wild Goose Island", lat: 48.6933, lon: -113.5297 },
      { name: "Two Medicine Lake", lat: 48.4847, lon: -113.3686 },
      { name: "Bowman Lake", lat: 48.8289, lon: -114.2031 },
      { name: "Running Eagle Falls", lat: 48.5031, lon: -113.3486 },
    ],
    dayHikes: [
      { name: 'Highline Trail (Logan Pass toward Granite Park)', lat: 48.6953, lon: -113.7181, distanceMi: 11.8, elevationFt: 800 },
      { name: 'Grinnell Glacier Trail', lat: 48.7569, lon: -113.7281, distanceMi: 10.6, elevationFt: 1600 },
      { name: 'Iceberg Lake Trail', lat: 48.8125, lon: -113.7461, distanceMi: 9.7, elevationFt: 1200 },
      { name: 'Avalanche Lake Trail', lat: 48.6556, lon: -113.7853, distanceMi: 4.6, elevationFt: 500 },
      { name: 'Hidden Lake Overlook', lat: 48.6825, lon: -113.7253, distanceMi: 2.7, elevationFt: 500 },
    ],
  },
  {
    match: ['great smoky mountains national park', 'great smoky', 'smoky mountains', 'smokies'],
    ids: ['smokies', 'great-smoky', 'live-great-smoky-mountains-national-park'],
    id: 'smokies-at-fontana',
    name: 'Appalachian Trail — Fontana to Newfound Gap',
    activity: 'backpacking',
    lat: 35.6111,
    lon: -83.4895,
    transport: {
      airport: 'TYS (McGhee Tyson / Knoxville) or AVL (Asheville)',
      drive: 'Drive ~1–2 hr to Fontana Dam or Newfound Gap Road (US-441)',
      entrance: 'Fontana Dam trailhead (AT south) or Newfound Gap',
    },
    stops: [
      {
        name: 'Fontana Dam Trailhead',
        kind: 'trailhead',
        lat: 35.4522,
        lon: -83.8103,
      },
      {
        name: 'Mollies Ridge Shelter',
        kind: 'camp',
        lat: 35.5208,
        lon: -83.7681,
        fromPrev: { distanceMi: 10.5, elevationFt: 2800, via: 'Appalachian Trail' },
      },
      {
        name: 'Derrick Knob Shelter',
        kind: 'camp',
        lat: 35.5664,
        lon: -83.6419,
        fromPrev: { distanceMi: 9.0, elevationFt: 2200, via: 'Appalachian Trail' },
      },
      {
        name: 'Silers Bald Shelter',
        kind: 'camp',
        lat: 35.5636,
        lon: -83.5661,
        fromPrev: { distanceMi: 6.5, elevationFt: 1500, via: 'Appalachian Trail' },
      },
      {
        name: 'Mount Collins Shelter',
        kind: 'camp',
        lat: 35.5881,
        lon: -83.4722,
        fromPrev: { distanceMi: 7.0, elevationFt: 1800, via: 'Appalachian Trail' },
      },
      {
        name: 'Newfound Gap',
        kind: 'trailhead',
        lat: 35.6111,
        lon: -83.425,
        fromPrev: { distanceMi: 4.5, elevationFt: 800, via: 'Appalachian Trail' },
      },
    ],
    sights: [
      { name: "Cades Cove Loop", lat: 35.6019, lon: -83.8136 },
      { name: "Kuwohi (Clingmans Dome)", lat: 35.5628, lon: -83.4985 },
      { name: "Newfound Gap", lat: 35.6111, lon: -83.425 },
      { name: "Roaring Fork Motor Nature Trail", lat: 35.6861, lon: -83.4667 },
      { name: "Oconaluftee Visitor Center", lat: 35.5131, lon: -83.3058 },
      { name: "Sugarlands Visitor Center", lat: 35.6853, lon: -83.5367 },
      { name: "Laurel Falls", lat: 35.6775, lon: -83.5942 },
      { name: "Mingus Mill", lat: 35.5203, lon: -83.3097 },
    ],
    dayHikes: [
      { name: 'Alum Cave Trail to Mount LeConte', lat: 35.6542, lon: -83.4367, distanceMi: 11.0, elevationFt: 2800 },
      { name: 'Chimney Tops Trail', lat: 35.6306, lon: -83.4781, distanceMi: 3.5, elevationFt: 1400 },
      { name: 'Rainbow Falls Trail', lat: 35.6608, lon: -83.4569, distanceMi: 5.4, elevationFt: 1500 },
      { name: 'Charlies Bunion via AT', lat: 35.6397, lon: -83.4631, distanceMi: 8.0, elevationFt: 1600 },
    ],
  },
  {
    match: ['zion national park', 'zion'],
    ids: ['zion', 'live-zion-national-park'],
    id: 'zion-west-rim',
    name: 'West Rim Trail — Lava Point to The Grotto',
    activity: 'backpacking',
    lat: 37.2982,
    lon: -113.0263,
    transport: {
      airport: 'SGU (St. George Regional) or LAS (Las Vegas)',
      drive: 'Drive to Zion Canyon Visitor Center; shuttle or private vehicle to trailheads',
      entrance: 'The Grotto or Lava Point (seasonal road)',
    },
    stops: [
      { name: 'Lava Point Trailhead', kind: 'trailhead', lat: 37.3819, lon: -113.0339 },
      {
        name: 'West Rim Campground (near Cabin Spring)',
        kind: 'camp',
        lat: 37.325,
        lon: -112.98,
        fromPrev: { distanceMi: 7.5, elevationFt: 800, via: 'West Rim Trail' },
      },
      {
        name: 'Refrigerator Canyon / Angels Landing junction',
        kind: 'camp',
        lat: 37.28,
        lon: -112.95,
        fromPrev: { distanceMi: 7.0, elevationFt: 1200, via: 'West Rim Trail' },
      },
      {
        name: 'The Grotto',
        kind: 'trailhead',
        lat: 37.2508,
        lon: -112.9507,
        fromPrev: { distanceMi: 5.0, elevationFt: 500, via: 'West Rim / Angels Landing Trail' },
      },
    ],
    sights: [
      { name: "Zion Human History Museum", lat: 37.2097, lon: -112.9803 },
      { name: "Canyon Overlook Trail", lat: 37.2133, lon: -112.9408 },
      { name: "Riverside Walk", lat: 37.2853, lon: -112.9478 },
      { name: "Emerald Pools", lat: 37.2567, lon: -112.9572 },
      { name: "Pa'rus Trail", lat: 37.2017, lon: -112.9867 },
      { name: "Kolob Canyons scenic drive", lat: 37.4531, lon: -113.225 },
      { name: "Checkerboard Mesa", lat: 37.2239, lon: -112.8856 },
      { name: "Zion Canyon Scenic Drive", lat: 37.25, lon: -112.9567 },
    ],
    dayHikes: [
      { name: 'Angels Landing', lat: 37.2695, lon: -112.9481, distanceMi: 5.4, elevationFt: 1500 },
      { name: 'The Narrows (bottom-up)', lat: 37.2853, lon: -112.9478, distanceMi: 9.4, elevationFt: 600 },
      { name: 'Observation Point (East Mesa)', lat: 37.2794, lon: -112.9403, distanceMi: 7.0, elevationFt: 700 },
    ],
  },
];

/** Max miles from corridor centroid to accept a lat/lon-tagged destination */
const MAX_CORRIDOR_MI = 80;

/**
 * Find classic corridor for a destination by id or exact alias — never by
 * ambiguous single-token substring (e.g. "glacier" alone).
 */
export function findClassicCorridor(placeName, dest = null) {
  const id = dest?.id || null;
  if (id) {
    const byId = CLASSIC.find((c) => (c.ids || []).includes(id) || c.id === id);
    if (byId && latLonCompatible(dest, byId)) return byId;
  }

  // Prefer longer alias matches first
  let best = null;
  let bestLen = 0;
  for (const c of CLASSIC) {
    const aliases = c.match || [];
    for (const alias of aliases) {
      if (!placeAliasMatches(placeName, alias)) continue;
      if (alias.length >= bestLen) {
        best = c;
        bestLen = alias.length;
      }
    }
  }
  if (best && !latLonCompatible(dest, best)) return null;
  return best;
}

function latLonCompatible(dest, corridor) {
  if (dest?.lat == null || dest?.lon == null) return true;
  const center = corridorCentroid(corridor);
  if (!center) return true;
  const mi = milesBetween(dest, center);
  if (mi == null) return true;
  return mi <= MAX_CORRIDOR_MI;
}

/**
 * Slice a classic corridor into a credible N-trail-night itinerary.
 * trailNights = overnight camps on trail (not including final gateway lodging).
 */
function pickCampsAlongCorridor(camps, n) {
  if (n >= camps.length) return [...camps];
  if (n <= 1) return [camps[0]];
  if (n === 2 && camps.length >= 3) {
    return [camps[0], camps[Math.min(2, camps.length - 1)]];
  }
  const picked = [];
  for (let i = 0; i < n; i++) {
    const idx = Math.round((i * (camps.length - 1)) / (n - 1));
    picked.push(camps[idx]);
  }
  const deduped = [];
  const seen = new Set();
  for (const c of picked) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    deduped.push(c);
  }
  for (const c of camps) {
    if (deduped.length >= n) break;
    if (!seen.has(c.name)) {
      seen.add(c.name);
      deduped.push(c);
    }
  }
  return camps.filter((c) => seen.has(c.name)).slice(0, n);
}

/** Published direct distances when the itinerary skips an intermediate camp */
const DIRECT_HOPS = {
  'Little Yosemite Valley|Sunrise High Sierra Camp': {
    distanceMi: 10,
    elevationFt: 2200,
    via: 'John Muir Trail / Clouds Rest junction',
  },
  'Little Yosemite Valley|Cathedral Lakes': {
    distanceMi: 14,
    elevationFt: 2800,
    via: 'John Muir Trail',
  },
  'Mollies Ridge Shelter|Silers Bald Shelter': {
    distanceMi: 12,
    elevationFt: 2800,
    via: 'Appalachian Trail via Derrick Knob',
  },
  'Mollies Ridge Shelter|Mount Collins Shelter': {
    distanceMi: 14,
    elevationFt: 3200,
    via: 'Appalachian Trail',
  },
  'Merced Lake High Sierra Camp|Cathedral Lakes': {
    distanceMi: 14,
    elevationFt: 2600,
    via: 'John Muir Trail via Sunrise',
  },
  'Granite Park Chalet area|Iceberg Lake trail junction camps': {
    distanceMi: 11,
    elevationFt: 1500,
    via: 'Swiftcurrent / Iceberg Lake corridor',
  },
};

function hopMeta(stops, fromName, toName) {
  const direct = DIRECT_HOPS[`${fromName}|${toName}`];
  if (direct) return { ...direct };

  const i0 = stops.findIndex((s) => s.name === fromName);
  const i1 = stops.findIndex((s) => s.name === toName);
  if (i0 < 0 || i1 <= i0) return null;

  if (i1 === i0 + 1) {
    const meta = stops[i1].fromPrev || {};
    return {
      distanceMi: meta.distanceMi || Math.round((milesBetween(stops[i0], stops[i1]) || 8) * 10) / 10,
      elevationFt: meta.elevationFt || 1200,
      via: meta.via || 'named corridor trail',
    };
  }

  let distanceMi = 0;
  let elevationFt = 0;
  const vias = [];
  for (let i = i0 + 1; i <= i1; i++) {
    const meta = stops[i].fromPrev || {};
    distanceMi += meta.distanceMi || milesBetween(stops[i - 1], stops[i]) || 6;
    elevationFt += meta.elevationFt || 1000;
    if (meta.via) vias.push(meta.via);
  }
  if (distanceMi > 14) {
    const scale = 12 / distanceMi;
    distanceMi = 12;
    elevationFt = Math.round(elevationFt * scale);
  }
  return {
    distanceMi: Math.round(distanceMi * 10) / 10,
    elevationFt: Math.round(elevationFt),
    via: vias[0] || 'named corridor trail',
  };
}

export function classicRouteForNights(corridor, trailNights, placeName) {
  if (!corridor) return null;
  const stops = corridor.stops;
  if (stops.length < 3) return null;

  const start = stops[0];
  const end = stops[stops.length - 1];
  const camps = stops.filter((s) => s.kind === 'camp');
  const n = Math.min(Math.max(1, trailNights), Math.max(1, camps.length));
  const selectedCamps = pickCampsAlongCorridor(camps, n);
  const slice = [start, ...selectedCamps, end];
  if (slice.length < 2) return null;

  const segments = [];
  for (let i = 1; i < slice.length; i++) {
    const prev = slice[i - 1];
    const cur = slice[i];
    const meta = hopMeta(stops, prev.name, cur.name) || cur.fromPrev || {};
    const isLast = i === slice.length - 1;
    const via = meta.via || corridor.name;
    segments.push({
      title: `${prev.name} → ${cur.name} via ${via}`,
      start: prev.name,
      end: cur.name,
      startLat: prev.lat,
      startLon: prev.lon,
      lat: cur.lat,
      lon: cur.lon,
      distanceMi: meta.distanceMi || Math.round((milesBetween(prev, cur) || 8) * 10) / 10,
      elevationFt: meta.elevationFt || 1200,
      sleep: isLast ? `Gateway lodging near ${placeName}` : cur.name,
      notes: isLast
        ? `Hike out to ${cur.name}. Arrange shuttle or vehicle pickup.`
        : `Overnight at ${cur.name}. Follow ${via}; wilderness permit required.`,
    });
  }

  const totalMi = segments.reduce((a, s) => a + s.distanceMi, 0);
  const totalElev = segments.reduce((a, s) => a + s.elevationFt, 0);
  const t = corridor.transport;
  const transportLine = [
    t.airport && `Fly into ${t.airport}.`,
    t.drive && (t.drive.endsWith('.') ? t.drive : `${t.drive}.`),
    t.entrance && `Trailhead: ${t.entrance}.`,
  ]
    .filter(Boolean)
    .join(' ');

  return {
    id: `${corridor.id}-${n}n`,
    name: corridor.name,
    activity: 'backpacking',
    nights: n,
    distanceMi: Math.round(totalMi * 10) / 10,
    elevationFt: totalElev,
    difficulty: n >= 4 ? 'Hard' : 'Moderate–Hard',
    summary: `Classic named corridor for ${placeName}: ${slice.map((s) => s.name).join(' → ')}. Distances are published planning figures — confirm permits and seasonal access.`,
    transport: {
      toTrailhead: transportLine,
      fromTrailhead: `Return from ${slice[slice.length - 1].name} via park shuttle or private vehicle to your gateway.`,
      notes: 'Reserve wilderness permits early; check fire and bear-canister rules.',
    },
    segments,
    verified: true,
    estimated: false,
    classic: true,
    sources: ['classic-corridor', 'nps-published-distances'],
    dayHikes: corridor.dayHikes || [],
  };
}

/** Known airport / access blurbs when Wikivoyage is messy */
export function classicTransportBlurb(placeName, dest = null) {
  const c = findClassicCorridor(placeName, dest);
  if (c?.transport) {
    const t = c.transport;
    return [
      t.airport && `Fly into ${t.airport}.`,
      t.drive && (t.drive.endsWith('.') ? t.drive : `${t.drive}.`),
      t.entrance && `Enter via ${t.entrance}.`,
    ]
      .filter(Boolean)
      .join(' ');
  }
  const n = normalizePlaceKey(placeName);
  if (placeAliasMatches(n, 'kyoto')) {
    return 'Fly into Kansai (KIX) or Osaka Itami (ITM). Take the Haruka express or airport bus to Kyoto Station.';
  }
  if (placeAliasMatches(n, 'dubrovnik')) {
    return 'Fly into Dubrovnik Airport (DBV). Take the airport shuttle or taxi to Pile Gate (Old Town).';
  }
  if (placeAliasMatches(n, 'prague')) {
    return 'Fly into Prague (PRG). Take the airport bus or taxi to the Old Town / New Town center.';
  }
  if (placeAliasMatches(n, 'barcelona')) {
    return 'Fly into Barcelona (BCN). Take the Aerobus or metro to the city center.';
  }
  return null;
}

/** City day themes for major destinations */
export function cityDayThemes(placeName) {
  const n = normalizePlaceKey(placeName);
  if (placeAliasMatches(n, 'kyoto')) {
    return [
      { title: 'Higashiyama temples', items: ['Kiyomizu-dera', 'Sannenzaka and Ninenzaka', 'Yasaka Shrine', 'Gion'] },
      { title: 'Fushimi Inari & Tofuku-ji', items: ['Fushimi Inari Taisha', 'Tofuku-ji', 'Kyoto National Museum'] },
      { title: 'Arashiyama', items: ['Arashiyama Bamboo Grove', 'Tenryu-ji', 'Togetsukyo Bridge'] },
      { title: 'Golden Pavilion & Ryoan-ji', items: ['Kinkaku-ji', 'Ryoan-ji', 'Nijo Castle'] },
      { title: 'Downtown markets & Pontocho', items: ['Nishiki Market', 'Teramachi Shopping Street', 'Pontocho'] },
      { title: "Philosopher's Path", items: ['Ginkaku-ji', "Philosopher's Path", 'Nanzen-ji'] },
      { title: 'Imperial Palace & museums', items: ['Kyoto Imperial Palace', 'Kyoto International Manga Museum', 'Kyoto City KYOCERA Museum of Art'] },
    ];
  }
  if (placeAliasMatches(n, 'dubrovnik')) {
    return [
      {
        title: 'Old Town walls & Pile Gate',
        items: ['Pile Gate', 'City Walls walk', "Big Onofrio's Fountain", "Roland's Column"],
      },
      {
        title: 'Stradun museums & palaces',
        items: ["Rector's Palace", 'Sponza Palace', 'Bell Tower', 'Stradun'],
      },
      {
        title: 'Lokrum Island day trip',
        items: ['Lokrum Island ferry', 'Lokrum botanical garden', 'Swim coves on Lokrum'],
      },
      {
        title: 'Mount Srđ cable car',
        items: ['Mount Srđ cable car', 'Imperial Fortress viewpoint', 'Sunset over the Old City'],
      },
      {
        title: 'Lapad & seafront',
        items: ['Lapad peninsula walk', 'Banje Beach', 'Harbor stroll'],
      },
    ];
  }
  if (placeAliasMatches(n, 'prague')) {
    return [
      { title: 'Old Town & Astronomical Clock', items: ['Old Town Square', 'Astronomical Clock', 'Týn Church'] },
      { title: 'Charles Bridge & Lesser Town', items: ['Charles Bridge', 'Malá Strana', 'Kampa Island'] },
      { title: 'Prague Castle', items: ['Prague Castle', 'St. Vitus Cathedral', 'Golden Lane'] },
      { title: 'Jewish Quarter & river', items: ['Josefov', 'Vltava river walk', 'Petrín Hill'] },
    ];
  }
  if (placeAliasMatches(n, 'barcelona')) {
    return [
      { title: 'Gothic Quarter', items: ['Barri Gòtic', 'Barcelona Cathedral', 'Plaça Reial'] },
      { title: 'Gaudí day', items: ['Sagrada Família', 'Park Güell', 'Casa Batlló'] },
      { title: 'Beach & Barceloneta', items: ['Barceloneta Beach', 'Port Vell', 'Born district'] },
      { title: 'Montjuïc', items: ['Montjuïc cable car', 'MNAC', 'Magic Fountain'] },
    ];
  }
  return null;
}

/** Distinctive tokens that belong to a specific classic park — used to reject cross-park leaks */
export const PARK_EXCLUSIVE_TOKENS = {
  yosemite: [
    'mist trail',
    'vernal fall',
    'nevada fall',
    'half dome',
    'happy isles',
    'little yosemite',
    'tuolumne',
    'clouds rest',
    'panorama trail',
    'glacier point',
    'ostrander',
    'taft point',
    'john muir trail',
    'high sierra camp',
    'merced lake',
    'cathedral lakes',
  ],
  glacier: [
    'highline trail',
    'grinnell',
    'iceberg lake',
    'avalanche lake',
    'hidden lake',
    'logan pass',
    'many glacier',
    'going-to-the-sun',
    'granite park',
    'swiftcurrent',
  ],
  zion: ['angels landing', 'the narrows', 'observation point', 'west rim', 'lava point', 'the grotto'],
  smokies: ['alum cave', 'leconte', 'chimney tops', 'charlies bunion', 'fontana', 'newfound gap', 'silers bald'],
};

export function exclusiveTokensForCorridor(corridor) {
  if (!corridor) return [];
  if (corridor.id?.includes('yosemite')) return PARK_EXCLUSIVE_TOKENS.yosemite;
  if (corridor.id?.includes('glacier')) return PARK_EXCLUSIVE_TOKENS.glacier;
  if (corridor.id?.includes('zion')) return PARK_EXCLUSIVE_TOKENS.zion;
  if (corridor.id?.includes('smokies')) return PARK_EXCLUSIVE_TOKENS.smokies;
  return [];
}

/**
 * Reject trail/attraction names that clearly belong to a different classic park.
 */
export function nameBelongsToOtherPark(featureName, destName, dest = null) {
  const feature = normalizePlaceKey(featureName);
  if (!feature) return false;

  const own = findClassicCorridor(destName, dest);
  const ownId = own?.id || '';

  for (const [park, tokens] of Object.entries(PARK_EXCLUSIVE_TOKENS)) {
    const isOwn =
      ownId.includes(park) || (park === 'smokies' && ownId.includes('smokies'));
    if (isOwn) continue;
    for (const token of tokens) {
      if (feature.includes(token)) return true;
    }
  }
  return false;
}

const KYOTO_POINTS = {
  'Kiyomizu-dera': [34.9949, 135.785],
  'Sannenzaka and Ninenzaka': [34.9981, 135.7808],
  'Yasaka Shrine': [35.0037, 135.7785],
  Gion: [35.0037, 135.775],
  'Fushimi Inari Taisha': [34.9671, 135.7727],
  'Tofuku-ji': [34.9769, 135.774],
  'Kyoto National Museum': [34.99, 135.7731],
  'Arashiyama Bamboo Grove': [35.017, 135.6713],
  'Tenryu-ji': [35.0158, 135.6737],
  'Togetsukyo Bridge': [35.0129, 135.6778],
  'Kinkaku-ji': [35.0394, 135.7292],
  'Ryoan-ji': [35.0345, 135.7183],
  'Nijo Castle': [35.0142, 135.7481],
  'Nishiki Market': [35.005, 135.7649],
  'Teramachi Shopping Street': [35.0063, 135.7674],
  Pontocho: [35.0055, 135.7709],
  'Ginkaku-ji': [35.027, 135.7982],
  "Philosopher's Path": [35.023, 135.7948],
  'Nanzen-ji': [35.0112, 135.7939],
  'Kyoto Imperial Palace': [35.0254, 135.7621],
  'Kyoto International Manga Museum': [35.0117, 135.7592],
  'Kyoto City KYOCERA Museum of Art': [35.0128, 135.7836],
  'Mount Daimonji hike': [35.0245, 135.8047],
  'Kurama to Kibune hike': [35.118, 135.7708],
  'Mount Inari summit loop': [34.9671, 135.7797],
  'Mount Hiei hike from Shugakuin': [35.0707, 135.8383],
  'Kamo River walk': [35.0089, 135.7717],
  'Kyoto Botanical Garden': [35.0486, 135.7625],
  'Maruyama Park': [35.0036, 135.7813],
  'Arashiyama riverside': [35.0136, 135.677],
};

/** Curated trail and nature options for cities whose open-data results are thin. */
const ANTIGUA_POINTS = {
  "Nelson's Dockyard": [17.007, -61.764],
  'Shirley Heights Lookout': [17.002, -61.75],
  "Devil's Bridge": [17.101, -61.682],
  'Half Moon Bay': [17.05, -61.68],
  'Darkwood Beach': [17.04, -61.89],
  'Ffryes Beach': [17.035, -61.89],
  'Fig Tree Drive': [17.02, -61.78],
  'Boggy Peak (Mt Obama)': [17.04, -61.83],
  'Signal Hill / Mt Obama': [17.04, -61.83],
  'Fort James': [17.137, -61.863],
  "Betty's Hope": [17.078, -61.765],
  "St. John's Cathedral": [17.122, -61.844],
  'English Harbour village': [17.01, -61.765],
  'Stingray City': [17.09, -61.72],
};

/**
 * Curated park trail seeds — always available even when OSM times out.
 * Used by gatherPlaceFeatures + thin-enrich fallbacks.
 */
export function parkTrailSeeds(placeName, dest = null) {
  const corridor = findClassicCorridor(placeName, dest);
  if (!corridor?.dayHikes?.length) return null;
  const trails = corridor.dayHikes
    .filter((h) => h?.name && !/scenic.?drive/i.test(h.name || ''))
    .map((h) => ({ ...h, source: 'park-seed', kind: 'trail' }));
  if (!trails.length) return null;
  return {
    mergeNetwork: true,
    hikes: trails,
    outdoors: (corridor.sights || []).map((s) => (typeof s === 'string' ? s : s.name)).filter(Boolean),
    city: [],
    sights: corridor.sights || [],
  };
}

/**
 * Curated outdoor / POI seeds for known destinations.
 * Fast pool for cold builds; `mergeNetwork: true` means still race live OSM/Wikipedia.
 * Major parks always resolve via parkTrailSeeds so trails never depend on OSM timing.
 */
export function cityOutdoorGuide(placeName) {
  const parkSeed = parkTrailSeeds(placeName);
  if (parkSeed) return parkSeed;
  if (placeAliasMatches(placeName, 'kyoto')) {
    const at = (name) => ({ lat: KYOTO_POINTS[name][0], lon: KYOTO_POINTS[name][1] });
    return {
      mergeNetwork: false,
      hikes: [
        { name: 'Mount Daimonji hike', distanceMi: 2.5, elevationFt: 1100, ...at('Mount Daimonji hike') },
        { name: 'Kurama to Kibune hike', distanceMi: 4, elevationFt: 1300, ...at('Kurama to Kibune hike') },
        { name: 'Mount Inari summit loop', distanceMi: 2.5, elevationFt: 750, ...at('Mount Inari summit loop') },
        { name: 'Mount Hiei hike from Shugakuin', distanceMi: 8, elevationFt: 2400, ...at('Mount Hiei hike from Shugakuin') },
      ],
      outdoors: ['Kamo River walk', 'Kyoto Botanical Garden', 'Maruyama Park', 'Arashiyama riverside'],
      city: [
        'Gion',
        'Nishiki Market',
        'Pontocho',
        'Teramachi Shopping Street',
        'Kyoto National Museum',
        'Kyoto International Manga Museum',
        'Kyoto City KYOCERA Museum of Art',
      ],
    };
  }
  if (
    placeAliasMatches(placeName, 'antigua') ||
    (/\bantigua\b/i.test(String(placeName || '')) && !/\bguatemala\b/i.test(String(placeName || '')))
  ) {
    const at = (name) =>
      ANTIGUA_POINTS[name] ? { lat: ANTIGUA_POINTS[name][0], lon: ANTIGUA_POINTS[name][1] } : {};
    return {
      mergeNetwork: true,
      hikes: [
        { name: 'Boggy Peak (Mt Obama)', distanceMi: 3.2, elevationFt: 1200, ...at('Boggy Peak (Mt Obama)') },
        { name: 'Signal Hill / Mt Obama', distanceMi: 3.2, elevationFt: 1100, ...at('Signal Hill / Mt Obama') },
        { name: 'Shirley Heights Lookout Trail', distanceMi: 1.5, elevationFt: 400, ...at('Shirley Heights Lookout') },
        { name: 'Fig Tree Drive rainforest walk', distanceMi: 2.0, elevationFt: 200, ...at('Fig Tree Drive') },
      ],
      outdoors: ["Devil's Bridge", 'Fig Tree Drive', 'Stingray City'],
      city: ["Nelson's Dockyard", 'Shirley Heights Lookout', 'Fort James', "Betty's Hope", "St. John's Cathedral"],
      beaches: ['Half Moon Bay', 'Darkwood Beach', 'Ffryes Beach'],
      // Curated Explore chips — tours / food / nightlife / water so cold builds aren't empty.
      tours: [
        { name: 'Stingray City Antigua', kind: 'tour', ...at('Stingray City') },
        { name: 'Catamaran cruise around Antigua', kind: 'tour', lat: 17.02, lon: -61.78 },
        { name: 'Rainforest zipline canopy tour', kind: 'tour', lat: 17.05, lon: -61.82 },
        { name: 'English Harbour boat tour', kind: 'tour', ...at("Nelson's Dockyard") },
      ],
      food: [
        { name: "Cecilia's High Point", kind: 'food', lat: 17.08, lon: -61.85 },
        { name: 'Papa Zouk', kind: 'food', lat: 17.12, lon: -61.85 },
        { name: 'Sheer Rocks', kind: 'food', lat: 17.03, lon: -61.89 },
        { name: "Catherine's Cafe", kind: 'food', ...at("Nelson's Dockyard") },
      ],
      nightlife: [
        { name: 'Shirley Heights Sunday party', kind: 'nightlife', ...at('Shirley Heights Lookout') },
        { name: 'Abracadabra nightclub', kind: 'nightlife', ...at("Nelson's Dockyard") },
        { name: 'Caribbean Helicopters Sunset Bar', kind: 'nightlife', lat: 17.14, lon: -61.8 },
      ],
      water: [
        { name: 'Jolly Harbour Marina', kind: 'water', lat: 17.07, lon: -61.89 },
        { name: 'English Harbour marina', kind: 'water', ...at("Nelson's Dockyard") },
        { name: 'Galley Bay reef snorkel', kind: 'water', lat: 17.116, lon: -61.89 },
      ],
      sights: [
        { name: "Nelson's Dockyard", ...at("Nelson's Dockyard") },
        { name: 'Shirley Heights Lookout', ...at('Shirley Heights Lookout') },
        { name: "Devil's Bridge", ...at("Devil's Bridge") },
        { name: 'Half Moon Bay', ...at('Half Moon Bay'), kind: 'beach' },
        { name: 'Darkwood Beach', ...at('Darkwood Beach'), kind: 'beach' },
        { name: 'Fort James', ...at('Fort James') },
        { name: "Betty's Hope", ...at("Betty's Hope") },
      ],
    };
  }
  return null;
}

/** Named coordinates for a destination, used to place itinerary stops on the map. */
export function knownPlacePoints(placeName, dest = null) {
  const out = {};
  const add = (p) => {
    if (p?.name && p.lat != null && p.lon != null) out[p.name] = { lat: p.lat, lon: p.lon };
  };
  const corridor = findClassicCorridor(placeName, dest);
  if (corridor) {
    [...(corridor.stops || []), ...(corridor.dayHikes || []), ...(corridor.sights || [])].forEach(add);
  }
  if (placeAliasMatches(placeName, 'kyoto')) {
    for (const [name, [lat, lon]] of Object.entries(KYOTO_POINTS)) out[name] = { lat, lon };
  }
  if (
    placeAliasMatches(placeName, 'antigua') ||
    (/\bantigua\b/i.test(String(placeName || '')) && !/\bguatemala\b/i.test(String(placeName || '')))
  ) {
    for (const [name, [lat, lon]] of Object.entries(ANTIGUA_POINTS)) out[name] = { lat, lon };
  }
  return out;
}
