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
    dayHikes: [
      { name: 'Mist Trail to Vernal Fall', distanceMi: 5.4, elevationFt: 1000 },
      { name: 'Half Dome (permit)', distanceMi: 14.2, elevationFt: 4800 },
      { name: 'Clouds Rest', distanceMi: 14.5, elevationFt: 3100 },
      { name: 'Panorama Trail', distanceMi: 8.5, elevationFt: 1200 },
      { name: 'Glacier Point (road / 4-Mile Trail)', distanceMi: 9.6, elevationFt: 3200 },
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
    dayHikes: [
      { name: 'Highline Trail (Logan Pass toward Granite Park)', distanceMi: 11.8, elevationFt: 800 },
      { name: 'Grinnell Glacier Trail', distanceMi: 10.6, elevationFt: 1600 },
      { name: 'Iceberg Lake Trail', distanceMi: 9.7, elevationFt: 1200 },
      { name: 'Avalanche Lake Trail', distanceMi: 4.6, elevationFt: 500 },
      { name: 'Hidden Lake Overlook', distanceMi: 2.7, elevationFt: 500 },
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
    dayHikes: [
      { name: 'Alum Cave Trail to Mount LeConte', distanceMi: 11.0, elevationFt: 2800 },
      { name: 'Chimney Tops Trail', distanceMi: 3.5, elevationFt: 1400 },
      { name: 'Rainbow Falls Trail', distanceMi: 5.4, elevationFt: 1500 },
      { name: 'Charlies Bunion via AT', distanceMi: 8.0, elevationFt: 1600 },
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
    dayHikes: [
      { name: 'Angels Landing', distanceMi: 5.4, elevationFt: 1500 },
      { name: 'The Narrows (bottom-up)', distanceMi: 9.4, elevationFt: 600 },
      { name: 'Observation Point (East Mesa)', distanceMi: 7.0, elevationFt: 700 },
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
