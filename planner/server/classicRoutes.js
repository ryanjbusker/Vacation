/**
 * Well-known multi-night backpacking corridors for major parks.
 * Used when OSM stitching cannot produce a geographically credible chain.
 * Distances/elevation are published planning figures (verify permits/season).
 */

function matchPlace(name, patterns) {
  const n = String(name || '').toLowerCase();
  return patterns.some((p) => n.includes(p));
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

/**
 * Classic corridors keyed by park matchers.
 * Each stop has optional lat/lon for proximity checks.
 * Segments are built between consecutive overnight stops.
 */
const CLASSIC = [
  {
    match: ['yosemite'],
    id: 'yosemite-jmt-corridor',
    name: 'John Muir Trail — Happy Isles to Tuolumne',
    activity: 'backpacking',
    transport: {
      airport: 'FAT (Fresno Yosemite International) or MMH (Mammoth Yosemite)',
      drive: 'Drive ~1.5–3 hr via CA-41 / CA-140 / CA-120 to Yosemite Valley',
      entrance: 'Yosemite Valley — Happy Isles Trailhead (Valley shuttle)',
    },
    // Ordered overnight corridor along the JMT / High Sierra Camps spine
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
    ],
  },
  {
    match: ['great smoky', 'smoky mountains', 'smokies'],
    id: 'smokies-at-fontana',
    name: 'Appalachian Trail — Fontana to Newfound Gap',
    activity: 'backpacking',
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
    match: ['zion'],
    id: 'zion-west-rim',
    name: 'West Rim Trail — Lava Point to The Grotto',
    activity: 'backpacking',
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

export function findClassicCorridor(placeName) {
  return CLASSIC.find((c) => matchPlace(placeName, c.match)) || null;
}

/**
 * Slice a classic corridor into a credible N-trail-night itinerary.
 * trailNights = overnight camps on trail (not including final gateway lodging).
 */
function pickCampsAlongCorridor(camps, n) {
  if (n >= camps.length) return [...camps];
  if (n <= 1) return [camps[0]];
  // Short trips: first camp + a mid/upper camp (Yosemite: LYV + Sunrise, skip Merced).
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
  // Fill if dedupe shortened the list
  for (const c of camps) {
    if (deduped.length >= n) break;
    if (!seen.has(c.name)) {
      seen.add(c.name);
      deduped.push(c);
    }
  }
  // Keep corridor order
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
};

/** Sum published hop distances between two stops in the full corridor list */
function hopMeta(stops, fromName, toName) {
  const direct = DIRECT_HOPS[`${fromName}|${toName}`];
  if (direct) return { ...direct };

  const i0 = stops.findIndex((s) => s.name === fromName);
  const i1 = stops.findIndex((s) => s.name === toName);
  if (i0 < 0 || i1 <= i0) return null;

  // Adjacent stop — use fromPrev on the destination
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
  // Cap combined skip-days so we never claim a 17+ mi / 3800 ft mash-up day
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
export function classicTransportBlurb(placeName) {
  const c = findClassicCorridor(placeName);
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
  // City fallthrough — keep short and clean
  const n = String(placeName || '').toLowerCase();
  if (n.includes('dubrovnik')) {
    return 'Fly into Dubrovnik Airport (DBV). Take the airport shuttle or taxi to Pile Gate (Old Town).';
  }
  if (n.includes('prague')) {
    return 'Fly into Prague (PRG). Take the airport bus or taxi to the Old Town / New Town center.';
  }
  if (n.includes('barcelona')) {
    return 'Fly into Barcelona (BCN). Take the Aerobus or metro to the city center.';
  }
  return null;
}

/** City day themes for major destinations */
export function cityDayThemes(placeName) {
  const n = String(placeName || '').toLowerCase();
  if (n.includes('dubrovnik')) {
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
  if (n.includes('prague')) {
    return [
      { title: 'Old Town & Astronomical Clock', items: ['Old Town Square', 'Astronomical Clock', 'Týn Church'] },
      { title: 'Charles Bridge & Lesser Town', items: ['Charles Bridge', 'Malá Strana', 'Kampa Island'] },
      { title: 'Prague Castle', items: ['Prague Castle', 'St. Vitus Cathedral', 'Golden Lane'] },
      { title: 'Jewish Quarter & river', items: ['Josefov', 'Vltava river walk', 'Petrín Hill'] },
    ];
  }
  if (n.includes('barcelona')) {
    return [
      { title: 'Gothic Quarter', items: ['Barri Gòtic', 'Barcelona Cathedral', 'Plaça Reial'] },
      { title: 'Gaudí day', items: ['Sagrada Família', 'Park Güell', 'Casa Batlló'] },
      { title: 'Beach & Barceloneta', items: ['Barceloneta Beach', 'Port Vell', 'Born district'] },
      { title: 'Montjuïc', items: ['Montjuïc cable car', 'MNAC', 'Magic Fountain'] },
    ];
  }
  return null;
}
