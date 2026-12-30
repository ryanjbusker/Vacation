/**
 * Stay amenities + stay-aware itinerary shaping.
 * Curated resorts get real amenity lists; others get a generic fallback
 * (production can layer AI on top via enrichStayAmenities).
 */

import { driveHaversineMi } from './drive.js';
import { placeCanonicalKey, placesAreSame } from './placeNames.js';
import { allocateInterestSlots } from './weightAlloc.js';
import {
  blockEntry,
  ensureItineraryBlocks,
  finalDedupeItinerary,
  flattenBlocksToItems,
  formatBlockEntry,
  stripItemLabel,
} from './itineraryRefine.js';

export { allocateInterestSlots };

function tripDayCount(nights) {
  return Math.max(1, Number(nights) || 1) + 1;
}

function normalizeWeights(weights = {}) {
  const entries = Object.entries(weights || {});
  const sum = entries.reduce((a, [, v]) => a + Number(v || 0), 0);
  if (sum <= 0) {
    return Object.fromEntries(entries.map(([k]) => [k, 100 / Math.max(entries.length, 1)]));
  }
  return Object.fromEntries(entries.map(([k, v]) => [k, (Number(v) / sum) * 100]));
}

function foldStayName(n) {
  return String(n || '')
    .toLowerCase()
    .replace(/\b(hotel|resort|spa|inn|lodge|&|and|the)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 48);
}

/** Shared Caribbean resort amenity templates. */
const CARIB_RESORT_CORE = [
  { id: 'beach-time', label: 'Beach time at the resort beach', category: 'beach', durationHours: 3 },
  { id: 'pool-cabanas', label: 'Pool / beach cabanas and loungers', category: 'relax', durationHours: 2 },
  { id: 'spa', label: 'Spa treatment at the resort spa', category: 'spa', durationHours: 2 },
  { id: 'watersports', label: 'Non-motorized water sports (kayak / paddleboard / snorkel from shore)', category: 'water', durationHours: 2 },
  { id: 'yoga', label: 'Morning yoga or fitness class', category: 'relax', durationHours: 1 },
  { id: 'sunset', label: 'Sunset cocktails overlooking the bay', category: 'nightlife', durationHours: 1.5 },
];

function withRestaurant(name, restaurants = []) {
  const dining = (restaurants || []).map((r, i) => ({
    id: `dining-${i}`,
    label: `Dinner at ${r}`,
    category: 'food',
    durationHours: 2,
  }));
  return [...CARIB_RESORT_CORE, ...dining];
}

/**
 * Curated amenity packs keyed by folded hotel name.
 * sourceUrl points at a public page describing the property.
 */
export const STAY_AMENITIES = {
  [foldStayName('Jumby Bay Island')]: {
    kind: 'resort',
    allInclusiveTypical: true,
    restaurants: ['Estate House', 'The Beach House', 'Veranda'],
    amenities: [
      ...withRestaurant('Jumby Bay', ['Estate House', 'The Beach House']),
      { id: 'bike', label: 'Complimentary bikes around the private island', category: 'outdoors', durationHours: 1.5 },
      { id: 'snorkel-trip', label: 'Resort-arranged snorkel outing', category: 'water', durationHours: 3 },
      { id: 'tennis', label: 'Tennis on resort courts', category: 'outdoors', durationHours: 1.5 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Jumby_Bay',
  },
  [foldStayName('Hermitage Bay')]: {
    kind: 'resort',
    allInclusiveTypical: true,
    restaurants: ['Hermitage Bay Restaurant', 'Treehouse Bar'],
    amenities: [
      ...withRestaurant('Hermitage Bay', ['Hermitage Bay Restaurant']),
      { id: 'cottage-deck', label: 'Private cottage deck / plunge-pool time', category: 'relax', durationHours: 2 },
      { id: 'sail', label: 'Resort sailing or sunset cruise tip', category: 'tour', durationHours: 3 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Antigua',
  },
  [foldStayName('Galley Bay Resort & Spa')]: {
    kind: 'resort',
    allInclusiveTypical: true,
    restaurants: ['Sea Grape Restaurant', 'Gauguin Restaurant', 'Beach Bar'],
    amenities: [
      ...withRestaurant('Galley Bay', ['Sea Grape Restaurant', 'Gauguin Restaurant']),
      { id: 'couple-spa', label: 'Couples spa treatment at Galley Bay Spa', category: 'spa', durationHours: 2 },
      { id: 'snorkel', label: 'Shore snorkel on Galley Bay reef patches', category: 'water', durationHours: 2 },
      { id: 'sailing', label: 'Resort-arranged sailing / catamaran tip', category: 'tour', durationHours: 3 },
      { id: 'beach-dinner', label: 'Barefoot beach dinner at Gauguin', category: 'food', durationHours: 2 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Galley_Bay',
  },
  [foldStayName('Curtain Bluff')]: {
    kind: 'resort',
    allInclusiveTypical: true,
    restaurants: ['The Pavilion', 'The Beach Bar'],
    amenities: [
      ...withRestaurant('Curtain Bluff', ['The Pavilion']),
      { id: 'two-beaches', label: 'Split the day between the calm bay and the surf beach', category: 'beach', durationHours: 3 },
      { id: 'squash', label: 'Squash or tennis at the resort', category: 'outdoors', durationHours: 1.5 },
      { id: 'dive', label: 'Resort dive / snorkel desk outing', category: 'water', durationHours: 3 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Curtain_Bluff',
  },
  [foldStayName('Carlisle Bay')]: {
    kind: 'resort',
    allInclusiveTypical: false,
    restaurants: ['Indigo on the Beach', 'Ottos', '89 Degrees'],
    amenities: [
      ...withRestaurant('Carlisle Bay', ['Indigo on the Beach', 'Ottos']),
      { id: 'kids-club', label: 'Kids club / family pool time (if traveling with children)', category: 'relax', durationHours: 2 },
      { id: 'cinema', label: 'Open-air cinema or evening at the resort', category: 'nightlife', durationHours: 2 },
      { id: 'paddle', label: 'Paddleboard on the sheltered bay', category: 'water', durationHours: 1.5 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Antigua',
  },
  [foldStayName('Hammock Cove')]: {
    kind: 'resort',
    allInclusiveTypical: true,
    restaurants: ['Cove Restaurant', 'Pool Bar'],
    amenities: [
      ...withRestaurant('Hammock Cove', ['Cove Restaurant']),
      { id: 'suite-pool', label: 'Private suite plunge-pool afternoon', category: 'relax', durationHours: 2 },
      { id: 'devils-bridge', label: 'Short outing to Devil’s Bridge from the east coast', category: 'outdoors', durationHours: 2 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Antigua',
  },
  [foldStayName('Blue Waters Resort & Spa')]: {
    kind: 'resort',
    allInclusiveTypical: false,
    restaurants: ['The Palm Restaurant', 'The Cove'],
    amenities: [
      ...withRestaurant('Blue Waters', ['The Palm Restaurant']),
      { id: 'multi-beach', label: 'Explore the resort’s multiple beach coves', category: 'beach', durationHours: 3 },
      { id: 'spa-blue', label: 'Spa afternoon at Blue Waters', category: 'spa', durationHours: 2 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Antigua',
  },
  [foldStayName('Cocobay Resort')]: {
    kind: 'resort',
    allInclusiveTypical: false,
    restaurants: ['Sheer Rocks', 'Coco Beach Bar'],
    amenities: [
      ...withRestaurant('Cocobay', ['Sheer Rocks']),
      { id: 'cliff-pool', label: 'Hilltop cliff-edge pool time', category: 'relax', durationHours: 2 },
      { id: 'valley-church', label: 'Walk down to Valley Church Beach', category: 'beach', durationHours: 2 },
      { id: 'sheer-rocks', label: 'Sunset drinks / dinner at Sheer Rocks', category: 'food', durationHours: 2 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Antigua',
  },
  [foldStayName('Sugar Ridge')]: {
    kind: 'resort',
    allInclusiveTypical: false,
    restaurants: ['Carmichael’s', 'Carmichael’s Bar'],
    amenities: [
      ...withRestaurant('Sugar Ridge', ["Carmichael's"]),
      { id: 'ridge-pool', label: 'Infinity-pool afternoon with harbour views', category: 'relax', durationHours: 2 },
      { id: 'jolly', label: 'Short hop to Jolly Harbour / beach', category: 'beach', durationHours: 2 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Antigua',
  },
  [foldStayName('Siboney Beach Club')]: {
    kind: 'resort',
    allInclusiveTypical: false,
    restaurants: ['Coconut Grove'],
    amenities: [
      { id: 'dickenson', label: 'Beach day on Dickenson Bay', category: 'beach', durationHours: 3 },
      { id: 'pool', label: 'Resort pool and garden lounging', category: 'relax', durationHours: 2 },
      { id: 'coconut-grove', label: 'Dinner at Coconut Grove on the beach', category: 'food', durationHours: 2 },
      { id: 'snorkel-bay', label: 'Snorkel or swim off Dickenson Bay', category: 'water', durationHours: 1.5 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Dickenson_Bay',
  },
  [foldStayName('Catamaran Hotel')]: {
    kind: 'resort',
    allInclusiveTypical: false,
    restaurants: ['Catamaran Hotel Restaurant'],
    amenities: [
      { id: 'harbour', label: 'Falmouth Harbour swim / lounge', category: 'beach', durationHours: 2 },
      { id: 'dockyard-walk', label: 'Walk to Nelson’s Dockyard', category: 'sight', durationHours: 2 },
      { id: 'dinner', label: 'Dinner at the hotel restaurant overlooking the harbour', category: 'food', durationHours: 2 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/English_Harbour',
  },
  [foldStayName('Gage Hotel')]: {
    kind: 'lodge',
    allInclusiveTypical: false,
    restaurants: ['12 Gage'],
    amenities: [
      { id: '12gage', label: 'Dinner at the hotel’s 12 Gage restaurant', category: 'food', durationHours: 2 },
      { id: 'courtyard', label: 'Evening in the Gage courtyard / White Buffalo Bar', category: 'nightlife', durationHours: 1.5 },
      { id: 'pool', label: 'Pool break after a park day', category: 'relax', durationHours: 1 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Marathon,_Texas',
  },
  [foldStayName('Chisos Mountains Lodge')]: {
    kind: 'lodge',
    allInclusiveTypical: false,
    restaurants: ['Chisos Mountains Lodge Restaurant'],
    amenities: [
      { id: 'lodge-dinner', label: 'Dinner at the Chisos Mountains Lodge restaurant', category: 'food', durationHours: 1.5 },
      { id: 'basin-sunset', label: 'Sunset from the Basin lodge area', category: 'outdoors', durationHours: 1 },
      { id: 'window-view', label: 'Window View Trail stroll from the lodge', category: 'trail', durationHours: 1 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Chisos_Mountains',
  },
  [foldStayName('Hotel El Paso')]: {
    kind: 'city_hotel',
    allInclusiveTypical: false,
    restaurants: [],
    amenities: [
      { id: 'marathon-evening', label: 'Quiet evening in Marathon after the park', category: 'relax', durationHours: 1.5 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Marathon,_Texas',
  },
  [foldStayName('The Ritz-Carlton Kyoto')]: {
    kind: 'city_hotel',
    allInclusiveTypical: false,
    restaurants: ['Mizuki', 'Tonshin'],
    amenities: [
      { id: 'kaiseki', label: 'Kaiseki dinner at Mizuki', category: 'food', durationHours: 2.5 },
      { id: 'spa-ritz', label: 'Spa afternoon at The Ritz-Carlton Spa', category: 'spa', durationHours: 2 },
      { id: 'river', label: 'Kamogawa riverside stroll from the hotel', category: 'outdoors', durationHours: 1 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/The_Ritz-Carlton',
  },
  [foldStayName('Hiiragiya Ryokan')]: {
    kind: 'city_hotel',
    allInclusiveTypical: false,
    restaurants: ['Hiiragiya dinner service'],
    amenities: [
      { id: 'kaiseki-ryokan', label: 'Multi-course kaiseki dinner at the ryokan', category: 'food', durationHours: 2.5 },
      { id: 'onsen', label: 'Private onsen / bath time', category: 'spa', durationHours: 1 },
      { id: 'garden', label: 'Quiet time in the ryokan garden', category: 'relax', durationHours: 1 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Hiiragiya',
  },
};

export function genericStayAmenities(hotel = {}, { aiAmenities = null } = {}) {
  if (Array.isArray(aiAmenities) && aiAmenities.length) {
    return {
      kind: hotel.tier === 'luxury' ? 'resort' : 'city_hotel',
      allInclusiveTypical: Boolean(hotel.allInclusive),
      restaurants: [],
      amenities: aiAmenities,
      sourceUrl: null,
      source: 'ai',
    };
  }
  const name = hotel.name || 'your hotel';
  const resortLike =
    Boolean(hotel.allInclusive) ||
    /\b(resort|spa|bay|bluff|cove)\b/i.test(name) ||
    hotel.tier === 'luxury';
  if (resortLike) {
    return {
      kind: 'resort',
      allInclusiveTypical: Boolean(hotel.allInclusive),
      restaurants: [`${name} main restaurant`],
      amenities: [
        { id: 'beach', label: `Beach or pool time at ${name}`, category: 'beach', durationHours: 3 },
        { id: 'spa', label: `Spa or wellness time at ${name}`, category: 'spa', durationHours: 2 },
        { id: 'watersports', label: 'Non-motorized water sports if offered', category: 'water', durationHours: 2 },
        { id: 'dinner', label: `Dinner at the ${name} restaurant`, category: 'food', durationHours: 2 },
        { id: 'sunset', label: 'Sunset drinks on property', category: 'nightlife', durationHours: 1.5 },
      ],
      sourceUrl: null,
      source: 'fallback',
    };
  }
  return {
    kind: /\b(lodge|inn)\b/i.test(name) ? 'lodge' : 'city_hotel',
    allInclusiveTypical: false,
    restaurants: [],
    amenities: [
      { id: 'dinner', label: `Dinner at ${name}`, category: 'food', durationHours: 2 },
      { id: 'evening', label: `Evening by the pool or lounge at ${name}`, category: 'relax', durationHours: 1.5 },
      { id: 'start', label: `Start the day from ${name}`, category: 'outdoors', durationHours: 0.5 },
    ],
    sourceUrl: null,
    source: 'fallback',
  };
}

export function resolveStayAmenities(hotel, opts = {}) {
  if (!hotel?.name) return genericStayAmenities({ name: 'your stay' }, opts);
  const key = foldStayName(hotel.name);
  const curated = STAY_AMENITIES[key];
  if (curated) {
    return {
      ...curated,
      amenities: curated.amenities.map((a) => ({ ...a })),
      restaurants: [...(curated.restaurants || [])],
      source: 'catalog',
      hotelName: hotel.name,
    };
  }
  // Fuzzy: match if folded name contains a curated key or vice versa
  for (const [k, pack] of Object.entries(STAY_AMENITIES)) {
    if (key.includes(k) || k.includes(key)) {
      return {
        ...pack,
        amenities: pack.amenities.map((a) => ({ ...a })),
        restaurants: [...(pack.restaurants || [])],
        source: 'catalog',
        hotelName: hotel.name,
      };
    }
  }
  return { ...genericStayAmenities(hotel, opts), hotelName: hotel.name };
}

export function isResortStay(hotel, amenities = null) {
  const pack = amenities || resolveStayAmenities(hotel);
  if (pack.kind === 'resort') return true;
  if (hotel?.allInclusive) return true;
  return /\b(resort|spa)\b/i.test(hotel?.name || '');
}

/**
 * How many mid-trip "Resort day" blocks to schedule.
 * Proportional to beach weight share — occasion softens tone, it does not override sliders.
 */
export function countResortDays({
  nights = 4,
  days = null,
  occasion = null,
  weights = {},
  resortBalance = 'balanced',
  isResort = false,
} = {}) {
  if (!isResort) return 0;
  const dayCount = days ?? tripDayCount(nights);
  const mid = Math.max(0, dayCount - (dayCount >= 3 ? 2 : 0));
  if (mid <= 0) return 0;
  const w = normalizeWeights(weights);
  const beach = w.beach || 0;
  const trail = (w.hiking || 0) + (w.outdoors || 0) + (w.backpacking || 0);
  const urban = (w.sightseeing || 0) + (w.city || 0);

  // Beach share of mid days (24% of 4 ≈ 1). Occasion never forces above this.
  let n = Math.round((beach / 100) * mid);
  if (beach >= 15 && n < 1) n = 1;
  if (beach < 12) n = 0;

  // Soft occasion nudge only when beach already owns a clear share
  if (occasion === 'honeymoon' && beach >= 35 && n < 1) n = 1;

  if (trail >= 40 && beach < 20) n = 0;
  else if (trail >= beach && trail >= 25 && beach < 30) n = Math.min(n, beach >= 20 ? 1 : 0);
  if (urban >= 40 && beach < 20) n = Math.min(n, beach >= 15 ? 1 : 0);

  if (resortBalance === 'more_resort') {
    n = Math.min(mid, Math.max(n + 1, beach >= 15 ? Math.min(2, n + 1) : n));
  } else if (resortBalance === 'more_explore') {
    n = Math.max(0, n - 1);
    if (beach < 35) n = 0;
  } else {
    n = Math.min(nights <= 5 ? 2 : 3, n);
  }

  return Math.min(mid, n);
}

/** Curated Antigua trail picks when Explore / OSM routes are thin. */
export const ANTIGUA_HIKE_CATALOG = [
  { name: 'Signal Hill / Mt Obama', distanceMi: 3.2, difficulty: 'Moderate', durationHours: 3 },
  { name: 'Middle Ground Trail', distanceMi: 2.4, difficulty: 'Moderate', durationHours: 2.5 },
  { name: 'Shirley Heights Lookout Trail', distanceMi: 1.5, difficulty: 'Easy', durationHours: 1.5 },
  { name: 'Pillars of Hercules hike', distanceMi: 1.2, difficulty: 'Easy', durationHours: 1.5 },
  { name: 'Rendezvous Bay hike', distanceMi: 4.0, difficulty: 'Moderate', durationHours: 3.5 },
  { name: 'Fig Tree Drive rainforest walk', distanceMi: 2.0, difficulty: 'Easy', durationHours: 2 },
];

const ANTIGUA_CITY_SIGHTS = [
  "St. John's",
  'Fort James',
  "Betty's Hope",
  'Antigua Cathedral',
  'Museum of Antigua & Barbuda',
  'English Harbour village',
];

/** Destination must-see anchors that should survive beach-heavy weights. */
const DEST_ANCHORS = [
  {
    match: /antigua/i,
    /** Always keep these unless sightseeing weight is near zero. */
    must: [
      { name: "Nelson's Dockyard", kind: 'sightseeing', pairWith: 'Shirley Heights Lookout' },
      { name: 'Shirley Heights Lookout', kind: 'sightseeing', evening: true },
    ],
    /** Preferred excursion fillers (used by preferAnchors after musts). */
    anchors: [
      { name: "Nelson's Dockyard", kind: 'sightseeing', pairWith: 'Shirley Heights Lookout' },
      { name: 'Shirley Heights Lookout', kind: 'sightseeing', evening: true },
      { name: "Devil's Bridge", kind: 'outdoors', pairWith: 'Half Moon Bay' },
      { name: 'Stingray City', kind: 'tour' },
    ],
  },
];

const ANTIGUA_EVENINGS = [
  "Catherine's Cafe",
  'Sheer Rocks',
  "Cecilia's High Point",
  'Shirley Heights Lookout',
  'Cove Restaurant',
  'Sea Grape Restaurant',
  'Gauguin Restaurant',
];

function destAnchorPack(dest) {
  const blob = `${dest?.name || ''} ${dest?.region || ''} ${dest?.country || ''}`;
  return DEST_ANCHORS.find((d) => d.match.test(blob)) || null;
}

function amenityByCategory(pack, categories, used = new Set()) {
  for (const a of pack.amenities || []) {
    if (used.has(a.id)) continue;
    if (categories.includes(a.category)) {
      used.add(a.id);
      return a;
    }
  }
  return null;
}

function travelNoteFor(dest, hotel, placeName) {
  const origin = { lat: hotel?.lat ?? dest?.lat, lon: hotel?.lon ?? dest?.lon };
  const pt = dest?.placePoints?.[placeName] || dest?.attractionMeta?.[placeName];
  if (origin.lat == null || pt?.lat == null) {
    return hotel?.name ? `from ${hotel.name}` : null;
  }
  const mi = driveHaversineMi(origin, pt);
  if (mi == null) return hotel?.name ? `from ${hotel.name}` : null;
  const dist = mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`;
  return `${dist} from ${hotel?.name || 'your stay'}`;
}

function markUsedName(used, name) {
  const bare = stripItemLabel(name);
  const key = placeCanonicalKey(bare) || bare.toLowerCase();
  if (key) used.add(key);
  used.add(bare.toLowerCase());
}

function nameAlreadyUsed(used, name) {
  const bare = stripItemLabel(name);
  const key = placeCanonicalKey(bare) || bare.toLowerCase();
  if (key && used.has(key)) return true;
  if (used.has(bare.toLowerCase())) return true;
  for (const u of used) {
    if (placesAreSame(u, bare)) return true;
  }
  return false;
}

function kindWeightScore(kind, weights = {}) {
  const w = normalizeWeights(weights);
  const k = String(kind || '').toLowerCase();
  if (/trail|hike|hiking/.test(k)) return (w.hiking || 0) * 2 + (w.outdoors || 0);
  if (/beach|snorkel|water|coast/.test(k)) return (w.beach || 0) * 2;
  if (/city|town|fort|museum|dockyard|plantation|sightseeing|sight/.test(k)) {
    return (w.sightseeing || 0) * 1.5 + (w.city || 0) * 2;
  }
  if (/outdoors|nature|rainforest|bridge|drive|viewpoint|lookout/.test(k)) {
    return (w.outdoors || 0) * 2 + (w.hiking || 0) * 0.5;
  }
  if (/tour|boat|catamaran|stingray/.test(k)) return (w.outdoors || 0) + (w.beach || 0);
  return 5;
}

/**
 * Collect unique nearby excursion POIs. Dedupes by canonical name while building
 * the candidate list. Scores by user weights, then distance.
 */
export function nearbyExcursionIdeas(
  dest,
  hotel,
  { limit = 3, used = new Set(), weights = {}, preferKinds = null } = {},
) {
  const origin = {
    lat: hotel?.lat ?? dest?.lat,
    lon: hotel?.lon ?? dest?.lon,
  };
  const candidates = [];
  const seenCand = new Set();
  const prefer = Array.isArray(preferKinds) && preferKinds.length ? preferKinds : null;

  const push = (name, kind, extra = {}) => {
    if (!name) return;
    const bare = stripItemLabel(name);
    if (nameAlreadyUsed(used, bare) || nameAlreadyUsed(seenCand, bare)) return;
    markUsedName(seenCand, bare);
    const pt = dest.placePoints?.[bare] || dest.attractionMeta?.[bare];
    let mi = null;
    if (origin.lat != null && pt?.lat != null) {
      mi = driveHaversineMi(origin, { lat: pt.lat, lon: pt.lon });
    }
    const affinity = kindWeightScore(kind, weights);
    const kindL = String(kind || '').toLowerCase();
    const matchesPrefer =
      prefer &&
      prefer.some((p) => {
        const pl = String(p).toLowerCase();
        if (kindL.includes(pl) || pl.includes(kindL)) return true;
        // hiking focus must beat high sightseeing affinity on "sight" forts
        if (/hike|trail|hiking/.test(pl) && /trail|hike|hiking|peak|summit/.test(kindL)) return true;
        return false;
      });
    // Strong boost so an allocated hiking morning still wins when sightseeing % is higher
    const preferBoost = matchesPrefer ? 120 : 0;
    candidates.push({
      name: bare,
      kind,
      mi: mi ?? 999,
      score: affinity + preferBoost - Math.min(mi ?? 40, 40) * 0.4,
      ...extra,
      isHike: Boolean(extra.isHike) || /hike|trail|hiking/.test(kindL),
    });
  };

  for (const [name, p] of Object.entries(dest.attractionMeta || {})) {
    push(name, p.kind || p.category || 'sight');
  }
  for (const key of ['hiking', 'sightseeing', 'outdoors', 'beach', 'city', 'tour']) {
    for (const name of dest.itineraryIdeas?.[key] || []) push(name, key);
  }
  for (const name of dest.highlights || []) push(name, 'sight');
  for (const r of dest.routes || []) {
    if (r.activity === 'hiking' || r.activity === 'trail') {
      push(r.name, 'hiking', {
        distanceMi: r.distanceMi,
        difficulty: r.difficulty,
        durationHours: r.durationHours || Math.max(1.5, (r.distanceMi || 2) * 0.75),
        isHike: true,
      });
    }
  }
  if (destAnchorPack(dest)) {
    for (const h of ANTIGUA_HIKE_CATALOG) {
      push(h.name, 'hiking', {
        distanceMi: h.distanceMi,
        difficulty: h.difficulty,
        durationHours: h.durationHours,
        isHike: true,
      });
    }
    for (const name of ANTIGUA_CITY_SIGHTS) push(name, 'city');
  }

  const w = normalizeWeights(weights);
  const trailHeavy = (w.hiking || 0) >= 15 || (w.hiking || 0) + (w.outdoors || 0) >= 30;
  const urbanHeavy = (w.city || 0) + (w.sightseeing || 0) >= 35 && (w.beach || 0) < 20;
  const beachHeavy = (w.beach || 0) >= 35 && (w.hiking || 0) < 15;

  candidates.sort((a, b) => b.score - a.score || a.mi - b.mi);
  const out = [];
  for (const c of candidates) {
    if (out.length >= limit) break;
    if (/food|nightlife/.test(String(c.kind))) continue;
    if (nameAlreadyUsed(used, c.name)) continue;
    const isHike = Boolean(c.isHike) || /hike|trail|hiking/.test(String(c.kind));
    // Drop weight-mismatched kinds before marking used, so filters don't starve later picks
    if (isHike && !trailHeavy && (w.hiking || 0) < 15) continue;
    if (
      urbanHeavy &&
      (/beach|snorkel|stingray|tour|water/i.test(String(c.kind) + c.name) ||
        /half moon|hawksbill|deep bay|darkwood|beach/i.test(c.name))
    ) {
      continue;
    }
    if (beachHeavy && isHike) continue;
    markUsedName(used, c.name);
    out.push({
      name: c.name,
      kind: c.kind,
      mi: c.mi,
      travelNote: travelNoteFor(dest, hotel, c.name),
      distanceMi: c.distanceMi,
      difficulty: c.difficulty,
      durationHours: c.durationHours,
      isHike,
    });
  }
  return out;
}

/** Format a hike pick with distance / difficulty for morning heat avoidance. */
export function formatHikePick(pick) {
  if (!pick?.name) return null;
  if (pick.distanceMi != null || pick.difficulty) {
    const bits = [
      pick.name,
      pick.distanceMi != null ? `${pick.distanceMi} mi` : null,
      pick.difficulty || null,
    ].filter(Boolean);
    return bits.join(' — ');
  }
  return pick.name;
}

function pickAnchorExcursions(dest, used, limit = 2) {
  const pack = destAnchorPack(dest);
  if (!pack) return [];
  const out = [];
  for (const a of pack.anchors) {
    if (out.length >= limit) break;
    if (nameAlreadyUsed(used, a.name)) continue;
    markUsedName(used, a.name);
    out.push(a);
    if (a.pairWith && !nameAlreadyUsed(used, a.pairWith) && out.length < limit) {
      markUsedName(used, a.pairWith);
      // Keep pair as a daytime stop (evening flag is only for dedicated sunset anchors).
      out.push({ name: a.pairWith, kind: 'sightseeing' });
    }
  }
  return out;
}

/**
 * Inject must-see anchors only when sightseeing weight is meaningful.
 * High sightseeing → full Dockyard + Shirley day; moderate → half-day Dockyard only.
 * Never overwrite a hiking-focused day.
 */
function ensureDestinationAnchors(out, dest, hotel, pack, prefs = {}) {
  const anchors = destAnchorPack(dest);
  if (!anchors || !hotel) return out;
  const w = normalizeWeights(prefs.weights || {});
  const sight = (w.sightseeing || 0) + (w.city || 0) * 0.5;
  // Keep anchors only when sightseeing is meaningful
  if (sight < 12) return out;

  const blob = out.map((d) => (d.items || []).join(' ')).join(' | ');
  const mustList = anchors.must || anchors.anchors.slice(0, 2);
  const missing = mustList.filter((a) => {
    if (new RegExp(a.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(blob)) return false;
    const key = placeCanonicalKey(a.name);
    return !key || !placeCanonicalKey(blob).includes(key);
  });
  if (!missing.length) return out;

  let target = out.findIndex(
    (d, i) =>
      !d.resortDay &&
      i > 0 &&
      i < out.length - 1 &&
      d.focus !== 'hiking' &&
      !d.route &&
      !/dockyard|shirley|nelson|trail|hike/i.test(`${d.title} ${(d.items || []).join(' ')}`),
  );
  if (target < 0) {
    target = out.findIndex(
      (d, i) => !d.resortDay && i > 0 && i < out.length - 1 && d.focus !== 'hiking' && !d.route,
    );
  }
  if (target < 0) return out;

  const day = out[target];
  const halfDay = sight < 25;
  const inject = halfDay ? missing.slice(0, 1) : missing.slice(0, 2);
  const morning = inject[0]
    ? [blockEntry(inject[0].name, { durationHours: 2.5, travelNote: travelNoteFor(dest, hotel, inject[0].name) })]
    : day.blocks?.morning || [];
  let afternoon;
  if (inject[1]) {
    afternoon = [
      blockEntry(inject[1].name, { durationHours: 2.5, travelNote: travelNoteFor(dest, hotel, inject[1].name) }),
    ];
  } else if (halfDay && day.blocks?.afternoon?.length) {
    afternoon = day.blocks.afternoon;
  } else if (inject[0]) {
    afternoon = [
      blockEntry(`Continue around ${inject[0].name}`, {
        durationHours: 2,
        travelNote: travelNoteFor(dest, hotel, inject[0].name),
      }),
    ];
  } else {
    afternoon = day.blocks?.afternoon || [];
  }
  const evening = day.blocks?.evening?.length
    ? day.blocks.evening
    : [
        eveningForStay(hotel, pack, dest, new Set(), {
          preferShirley: !halfDay && inject.some((x) => /shirley|dockyard/i.test(x.name)),
        }),
      ];
  const blocks = { morning, afternoon, evening };
  out[target] = {
    ...day,
    title: inject.map((x) => x.name).join(' + ') || day.title,
    focus: 'sightseeing',
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
  };
  return out;
}

function eveningForStay(hotel, pack, dest, usedNames, { preferShirley = false } = {}) {
  if (preferShirley && !nameAlreadyUsed(usedNames, 'Shirley Heights Lookout')) {
    markUsedName(usedNames, 'Shirley Heights Lookout');
    return blockEntry('Sunset and dinner vibe at Shirley Heights Lookout', {
      durationHours: 2.5,
      travelNote: travelNoteFor(dest, hotel, 'Shirley Heights Lookout'),
    });
  }
  const restaurant =
    (pack.restaurants || []).find((r) => !nameAlreadyUsed(usedNames, r)) ||
    ANTIGUA_EVENINGS.find((r) => !nameAlreadyUsed(usedNames, r) && destAnchorPack(dest));
  if (restaurant) {
    markUsedName(usedNames, restaurant);
    return blockEntry(`Dinner at ${restaurant}`, {
      durationHours: 2,
      travelNote: /shirley|sheer rocks|catherine|cecilia/i.test(restaurant)
        ? travelNoteFor(dest, hotel, restaurant)
        : `at ${hotel.name}`,
    });
  }
  const sunset = amenityByCategory(pack, ['nightlife', 'food'], new Set());
  if (sunset) {
    return blockEntry(sunset.label, { durationHours: sunset.durationHours || 1.5 });
  }
  return blockEntry(`Sunset dinner at ${hotel.name}`, { durationHours: 2 });
}

function buildResortDayBlocks({ dayNum, hotel, pack, usedAmenities, dest }) {
  const morningA =
    amenityByCategory(pack, ['water', 'beach'], usedAmenities) ||
    amenityByCategory(pack, ['relax'], usedAmenities);
  const morningB = amenityByCategory(pack, ['relax', 'outdoors'], usedAmenities);
  const afternoonA =
    amenityByCategory(pack, ['spa', 'relax'], usedAmenities) ||
    amenityByCategory(pack, ['beach'], usedAmenities);
  const afternoonB = amenityByCategory(pack, ['beach', 'water', 'outdoors'], usedAmenities);

  const morning = [];
  if (morningA) {
    morning.push(blockEntry(morningA.label, { durationHours: morningA.durationHours || 2, travelNote: 'on property' }));
  } else {
    morning.push(blockEntry(`Morning snorkel or kayak from ${hotel.name}`, { durationHours: 2, travelNote: 'on property' }));
  }
  if (morningB && morning.length < 2) {
    morning.push(blockEntry(morningB.label, { durationHours: morningB.durationHours || 1, travelNote: 'on property' }));
  }

  const afternoon = [];
  if (afternoonA) {
    afternoon.push(
      blockEntry(afternoonA.label, { durationHours: afternoonA.durationHours || 2, travelNote: 'on property' }),
    );
  } else {
    afternoon.push(blockEntry(`Spa or cabana / pool time at ${hotel.name}`, { durationHours: 2.5, travelNote: 'on property' }));
  }
  if (afternoonB && afternoon.length < 2) {
    afternoon.push(
      blockEntry(afternoonB.label, { durationHours: afternoonB.durationHours || 1.5, travelNote: 'on property' }),
    );
  }

  // Rotate restaurants across resort days when the property lists more than one.
  const diningOptions = pack.restaurants?.length
    ? pack.restaurants
    : [`${hotel.name} restaurant`];
  const dinnerName = diningOptions[(dayNum - 1) % diningOptions.length];
  const evening = [
    blockEntry(
      pack.allInclusiveTypical || hotel?.allInclusive
        ? `Dinner at ${dinnerName} (included)`
        : `Dinner at ${dinnerName}`,
      { durationHours: 2, travelNote: 'on property' },
    ),
    blockEntry(`Nightcap or beach sunset at ${hotel.name}`, { durationHours: 1, travelNote: 'on property' }),
  ];

  const blocks = { morning, afternoon, evening };
  const tips = [
    `Full resort day at ${hotel.name}${hotel.area ? ` (${hotel.area})` : ''}.`,
    hotel?.allInclusive || pack.allInclusiveTypical
      ? 'All-inclusive: meals and many activities stay on property.'
      : 'Keep the afternoon unhurried — spa, cabana, or pool.',
  ];

  return {
    day: dayNum,
    title: `Resort day at ${hotel.name}`,
    focus: 'resort',
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
    route: null,
    segment: null,
    routeMeta: null,
    tips: tips.slice(0, 4),
    pacing: 'relax',
    resortDay: true,
    stayName: hotel.name,
  };
}

function buildArrivalDay({ hotel, pack, dest, usedNames, usedAmenities, seedItems = [] }) {
  // IAH → ANU typically lands mid-afternoon — no morning block.
  const settle =
    amenityByCategory(pack, ['beach', 'relax'], usedAmenities) ||
    amenityByCategory(pack, ['water'], usedAmenities);
  const afternoon = [
    blockEntry(`Check in at ${hotel.name}`, { durationHours: 1, travelNote: 'from ANU / resort transfer' }),
  ];
  if (settle) {
    afternoon.push(
      blockEntry(settle.label, { durationHours: settle.durationHours || 2, travelNote: 'on property' }),
    );
  } else {
    afternoon.push(
      blockEntry(`Beach stroll near ${hotel.name}`, { durationHours: 1.5, travelNote: 'on property' }),
    );
  }

  // At most one nearby sight if seed had one — never flood with nearest-beach fills
  for (const it of seedItems) {
    if (afternoon.length >= 2) break;
    const bare = stripItemLabel(it);
    if (/check in|yoga|all meals/i.test(bare)) continue;
    if (nameAlreadyUsed(usedNames, bare)) continue;
    markUsedName(usedNames, bare);
    afternoon.push(
      blockEntry(bare, { durationHours: 1.5, travelNote: travelNoteFor(dest, hotel, bare) }),
    );
  }

  const evening = [eveningForStay(hotel, pack, dest, usedNames)];
  const blocks = { morning: [], afternoon, evening };
  return {
    title: `Arrival and settle at ${hotel.name}`,
    focus: 'beach',
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
    tips: [
      'Typical IAH→ANU arrivals are mid-afternoon — plan a soft landing day.',
      `Settle at ${hotel.name}${hotel.area ? ` (${hotel.area})` : ''}.`,
    ],
    pacing: 'travel',
    arrivalPartial: true,
    stayName: hotel.name,
    resortDay: false,
  };
}

function buildDepartureDay({ hotel, pack, dest, usedNames, usedAmenities, seedItems = [] }) {
  const morningAct =
    amenityByCategory(pack, ['beach', 'relax', 'water'], usedAmenities) ||
    amenityByCategory(pack, ['outdoors'], usedAmenities);
  const morning = [
    morningAct
      ? blockEntry(morningAct.label, { durationHours: morningAct.durationHours || 1.5, travelNote: 'on property' })
      : blockEntry(`Easy morning at ${hotel.name}`, { durationHours: 1.5, travelNote: 'on property' }),
  ];
  const origin = { lat: hotel?.lat ?? dest?.lat, lon: hotel?.lon ?? dest?.lon };
  for (const it of seedItems) {
    if (morning.length >= 2) break;
    const bare = stripItemLabel(it);
    if (/depart|check out|flight/i.test(bare)) continue;
    // Keep hikes off departure mornings unless short + close to the stay
    const looksHike = /\b(trail|hike|mi\b|summit|peak|obama|signal hill|boggy)\b/i.test(bare);
    if (looksHike) {
      const distMatch = String(it).match(/([\d.]+)\s*mi/i);
      const catalog = ANTIGUA_HIKE_CATALOG.find((h) => placesAreSame(h.name, bare));
      const distMi = distMatch ? Number(distMatch[1]) : catalog?.distanceMi;
      const pt = dest?.placePoints?.[bare] || dest?.attractionMeta?.[bare];
      let driveMi = null;
      if (origin.lat != null && pt?.lat != null) {
        driveMi = driveHaversineMi(origin, { lat: pt.lat, lon: pt.lon });
      }
      if ((distMi != null && distMi > 2.5) || (driveMi != null && driveMi > 6) || (distMi == null && driveMi == null)) {
        continue;
      }
    }
    if (nameAlreadyUsed(usedNames, bare)) continue;
    markUsedName(usedNames, bare);
    morning.push(blockEntry(bare, { durationHours: 1.5, travelNote: travelNoteFor(dest, hotel, bare) }));
  }
  const afternoon = [
    blockEntry(`Check out and transfer to the airport`, {
      durationHours: 2,
      travelNote: hotel?.name ? `from ${hotel.name}` : null,
    }),
  ];
  const blocks = { morning, afternoon, evening: [] };
  return {
    title: `Departure from ${hotel.name}`,
    focus: 'travel',
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
    tips: [`Leave buffer for the ANU transfer from ${hotel.name}.`],
    pacing: 'travel',
    departurePartial: true,
    stayName: hotel.name,
    resortDay: false,
  };
}

function preferKindsForFocus(focus, weights = {}) {
  const w = normalizeWeights(weights);
  if (focus === 'hiking' || focus === 'backpacking') return ['hiking', 'trail', 'outdoors'];
  if (focus === 'beach') return ['beach', 'water', 'tour'];
  if (focus === 'city') return ['city', 'sightseeing', 'sight'];
  if (focus === 'sightseeing') return ['sightseeing', 'sight', 'city'];
  if (focus === 'outdoors') return ['outdoors', 'hiking', 'beach'];
  // Fall back to top weight
  const top = Object.entries(w).sort((a, b) => b[1] - a[1])[0]?.[0];
  return preferKindsForFocus(top || 'sightseeing', weights);
}

function buildExcursionDayBlocks({
  day,
  dest,
  hotel,
  pack,
  usedNames,
  preferAnchors = false,
  dayIndex = 0,
  weights = {},
  morningFocus = null,
  afternoonFocus = null,
}) {
  const w = normalizeWeights(weights);
  const focus = day.focus || morningFocus || afternoonFocus || 'sightseeing';
  const amFocus = morningFocus || focus;
  const pmFocus = afternoonFocus || focus;
  // Meaningful hiking share (≥15%) or an allocated hiking block must keep trails
  const wantsHikes =
    amFocus === 'hiking' ||
    amFocus === 'backpacking' ||
    pmFocus === 'hiking' ||
    pmFocus === 'backpacking' ||
    (w.hiking || 0) >= 15;
  const trailHeavy =
    wantsHikes || (w.hiking || 0) + (w.outdoors || 0) >= 30 || focus === 'hiking' || focus === 'backpacking';
  const picks = [];

  // Preserve a draft hike / route when this day (or hiking weight) asks for it
  if (
    (trailHeavy || amFocus === 'hiking') &&
    day.route?.name &&
    !nameAlreadyUsed(usedNames, day.route.name)
  ) {
    markUsedName(usedNames, day.route.name);
    picks.push({
      name: day.route.name,
      kind: 'hiking',
      isHike: true,
      distanceMi: day.route.distanceMi,
      difficulty: day.route.difficulty,
      durationHours: Math.max(2, (day.route.distanceMi || 2) * 0.75),
      travelNote: travelNoteFor(dest, hotel, day.route.name),
      slot: 'morning',
    });
  }

  // Seed only real hike-looking draft items — never promote beach draft filler to a "hike"
  if (trailHeavy || amFocus === 'hiking' || amFocus === 'backpacking') {
    for (const it of day.items || []) {
      if (picks.length >= 2) break;
      const bare = stripItemLabel(it);
      if (!bare || /check in|resort day|all meals|yoga|nightcap|dinner/i.test(bare)) continue;
      const looksHike = /\b(trail|hike|\d+(\.\d+)?\s*mi|ft gain|summit|peak)\b/i.test(it);
      if (!looksHike) continue;
      if (nameAlreadyUsed(usedNames, bare)) continue;
      markUsedName(usedNames, bare);
      const distMatch = String(it).match(/([\d.]+)\s*mi/i);
      const diffMatch = String(it).match(/\b(Easy|Moderate|Hard|Difficult|Strenuous)\b/i);
      picks.push({
        name: bare.split('—')[0].trim(),
        kind: 'hiking',
        isHike: true,
        distanceMi: distMatch ? Number(distMatch[1]) : null,
        difficulty: diffMatch ? diffMatch[1] : null,
        durationHours: 3,
        travelNote: travelNoteFor(dest, hotel, bare.split('—')[0].trim()),
        slot: 'morning',
      });
    }
  }

  // Morning focus pick — always fill a hiking morning from the trail catalog when needed
  const needMorningHike = amFocus === 'hiking' || amFocus === 'backpacking';
  if (!picks.some((p) => p.slot === 'morning' && (p.isHike || !needMorningHike))) {
    const morningPick = nearbyExcursionIdeas(dest, hotel, {
      limit: 1,
      used: usedNames,
      weights: w,
      preferKinds: preferKindsForFocus(amFocus, w),
    })[0];
    if (morningPick) {
      if (needMorningHike && !morningPick.isHike) {
        // Prefer a real trail over a mismatched first hit
        const hike = nearbyExcursionIdeas(dest, hotel, {
          limit: 1,
          used: usedNames,
          weights: w,
          preferKinds: ['hiking', 'trail'],
        })[0];
        picks.push({ ...(hike || morningPick), slot: 'morning' });
      } else {
        picks.push({ ...morningPick, slot: 'morning' });
      }
    }
  }

  if (preferAnchors && amFocus !== 'hiking' && pmFocus !== 'hiking' && (w.sightseeing || 0) + (w.city || 0) >= 12) {
    const stillNeed = Math.max(0, 2 - picks.length);
    if (stillNeed > 0) {
      picks.push(
        ...pickAnchorExcursions(dest, usedNames, stillNeed).map((p) => ({
          ...p,
          slot: picks.some((x) => x.slot === 'morning') ? 'afternoon' : 'morning',
        })),
      );
    }
  }

  if (picks.length < 2) {
    const preferKinds = preferKindsForFocus(pmFocus || focus, w);
    const nearby = nearbyExcursionIdeas(dest, hotel, {
      limit: 3 - picks.length,
      used: usedNames,
      weights: w,
      preferKinds,
    });
    for (const n of nearby) picks.push({ ...n, slot: picks.some((p) => p.slot === 'morning') ? 'afternoon' : 'morning' });
  }

  const urbanShare = (w.city || 0) + (w.sightseeing || 0);
  for (const it of day.items || []) {
    if (picks.length >= 3) break;
    const bare = stripItemLabel(it).split('—')[0].trim();
    if (!bare || /check in|resort day|all meals|yoga|nightcap|dinner/i.test(bare)) continue;
    if (
      urbanShare >= 35 &&
      (w.beach || 0) < 20 &&
      /beach|snorkel|stingray|cabana|half moon|hawksbill|deep bay|darkwood/i.test(bare)
    ) {
      continue;
    }
    if (!wantsHikes && (w.hiking || 0) < 15 && /\b(trail|hike|mi,|ft gain)\b/i.test(bare)) continue;
    if (nameAlreadyUsed(usedNames, bare)) continue;
    markUsedName(usedNames, bare);
    picks.push({ name: bare, kind: pmFocus || focus || 'sight', slot: 'afternoon' });
  }

  if (!picks.length) {
    const fallback = nearbyExcursionIdeas(dest, hotel, {
      limit: 2,
      used: usedNames,
      weights: w,
      preferKinds: preferKindsForFocus(focus, w),
    });
    picks.push(...fallback.map((n, i) => ({ ...n, slot: i === 0 ? 'morning' : 'afternoon' })));
  }

  // Hikes in the morning to avoid heat
  if (wantsHikes || trailHeavy) {
    picks.sort((a, b) => Number(Boolean(b.isHike)) - Number(Boolean(a.isHike)));
  }

  const morning = [];
  const afternoon = [];
  const daytime = picks.filter((p) => !p.evening);
  const sunsetAnchor = picks.find((p) => p.evening);
  const main = daytime[0] || picks[0];
  const second = daytime.find((p) => p !== main) || null;

  if (main) {
    const label = main.isHike ? formatHikePick(main) : main.name;
    morning.push(
      blockEntry(label, {
        durationHours: main.durationHours || (main.isHike ? 3 : 2.5),
        travelNote: main.travelNote || travelNoteFor(dest, hotel, main.name),
      }),
    );
  }
  if (second) {
    const label = second.isHike ? formatHikePick(second) : second.name;
    afternoon.push(
      blockEntry(label, {
        durationHours: second.durationHours || 2.5,
        travelNote: second.travelNote || travelNoteFor(dest, hotel, second.name),
      }),
    );
  } else if (main) {
    if (main.isHike) {
      afternoon.push(
        blockEntry(`Cool-down swim or viewpoint near ${main.name}`, {
          durationHours: 2,
          travelNote: travelNoteFor(dest, hotel, main.name),
        }),
      );
    } else {
      afternoon.push(
        blockEntry(`Continue exploring around ${main.name}`, {
          durationHours: 2,
          travelNote: travelNoteFor(dest, hotel, main.name),
        }),
      );
    }
  }

  const wantShirley =
    Boolean(sunsetAnchor) ||
    (preferAnchors && (w.sightseeing || 0) >= 15) ||
    picks.some((p) => /dockyard|shirley/i.test(p.name));
  const evening = [
    eveningForStay(hotel, pack, dest, usedNames, {
      preferShirley:
        wantShirley && destAnchorPack(dest) && !nameAlreadyUsed(usedNames, 'Shirley Heights Lookout'),
    }),
  ];
  evening.push(
    blockEntry(`Nightcap back at ${hotel.name}`, { durationHours: 1, travelNote: 'on property' }),
  );

  const blocks = { morning, afternoon, evening };
  const blob = flattenBlocksToItems(blocks).join(' ').toLowerCase();
  let shownFocus = focus;
  if (picks.some((p) => p.isHike) || /\b(trail|hike|\d+(\.\d+)?\s*mi|ft gain)\b/.test(blob)) {
    shownFocus = 'hiking';
  } else if (/\b(dockyard|fort|museum|betty|st\.?\s*john'?s?)\b/.test(blob)) {
    shownFocus = focus === 'city' ? 'city' : 'sightseeing';
  } else if (/\b(beach|snorkel|stingray)\b/.test(blob)) {
    shownFocus = 'beach';
  } else if (/\b(bridge|rainforest|zip|drive)\b/.test(blob)) {
    shownFocus = 'outdoors';
  }

  const titleBits = picks.slice(0, 2).map((p) => p.name);
  return {
    ...day,
    title: titleBits.length ? titleBits.join(' + ') : day.title || `Explore from ${hotel.name}`,
    focus: shownFocus,
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
    tips: [
      `Excursions from ${hotel.name}${hotel.area ? ` · ${hotel.area}` : ''}.`,
      main?.isHike ? 'Hike in the morning to avoid midday heat; carry water.' : null,
      ...(day.tips || []).filter((t) => !/start from|based at/i.test(t)),
    ]
      .filter(Boolean)
      .slice(0, 4),
    stayName: hotel.name,
    resortDay: false,
    route: shownFocus === 'hiking' ? day.route || null : null,
    routeMeta:
      shownFocus === 'hiking'
        ? day.routeMeta ||
          (main?.isHike
            ? { name: main.name, kind: 'day-hike', difficulty: main.difficulty || null }
            : null)
        : null,
  };
}

function lightHotelTouchBlocks(day, hotel, pack, { foodUsed = { value: false } } = {}) {
  const arrivalPartial = day.pacing === 'travel' && day.day === 1;
  const departurePartial = day.pacing === 'travel' && day.day > 1;
  const isEveningish = (t) => /\b(dinner|evening|sunset|nightcap)\b/i.test(String(t));
  const blocks = {
    morning: [],
    afternoon: [],
    evening: [],
  };
  const raw = [...(day.items || [])];
  const dinners = raw.filter(isEveningish);
  const daytime = raw.filter((t) => !isEveningish(t));
  if (!foodUsed.value && pack.restaurants?.[0] && day.pacing !== 'travel') {
    if (!dinners.some((t) => new RegExp(pack.restaurants[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(t))) {
      dinners.push(`Dinner at ${pack.restaurants[0]}`);
    }
    foodUsed.value = true;
  }
  const mid = Math.ceil(daytime.length / 2) || 1;
  if (arrivalPartial) {
    blocks.afternoon = daytime.map((t) => blockEntry(t, { durationHours: 2 }));
    blocks.evening = (dinners.length ? dinners : pack.restaurants?.[0] ? [`Dinner at ${pack.restaurants[0]}`] : []).map(
      (t) => blockEntry(t, { durationHours: 2 }),
    );
  } else if (departurePartial) {
    blocks.morning = daytime.slice(0, 2).map((t) => blockEntry(t, { durationHours: 1.5 }));
    blocks.afternoon = [blockEntry('Depart for home', { durationHours: 2 })];
  } else {
    blocks.morning = daytime.slice(0, Math.min(2, mid)).map((t) => blockEntry(t, { durationHours: 2.5 }));
    blocks.afternoon = daytime.slice(mid, mid + 2).map((t) => blockEntry(t, { durationHours: 2.5 }));
    if (!blocks.afternoon.length && daytime[1]) {
      blocks.afternoon = [blockEntry(daytime[1], { durationHours: 2 })];
    }
    blocks.evening = (dinners.length ? dinners.slice(0, 2) : []).map((t) =>
      blockEntry(t, { durationHours: 2 }),
    );
  }
  const tips = [`Based at ${hotel.name}${hotel.area ? ` · ${hotel.area}` : ''}.`, ...(day.tips || [])];
  return {
    ...day,
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
    tips: tips.slice(0, 4),
    stayName: hotel.name,
  };
}

/**
 * Rebuild / adjust an itinerary around the chosen stay.
 * Mid-trip mornings/afternoons are allocated by weight share (largest-remainder).
 * Occasion softens tone; it does not override the sliders.
 */
export function applyStayAwareItinerary(itinerary, dest, prefs = {}, hotel = null) {
  if (!hotel?.name) {
    return finalDedupeItinerary(ensureItineraryBlocks(itinerary || []), dest);
  }
  const pack = resolveStayAmenities(hotel, { aiAmenities: prefs.aiAmenities || hotel.aiAmenities });
  const resort = isResortStay(hotel, pack);
  const days = itinerary?.length || tripDayCount(prefs.nights);
  const balance = prefs.resortBalance || 'balanced';
  const resortN = countResortDays({
    nights: prefs.nights,
    days,
    occasion: prefs.occasion,
    weights: prefs.weights,
    resortBalance: balance,
    isResort: resort,
  });

  const usedAmenities = new Set();
  const usedNames = new Set();
  let out = (itinerary || []).map((d) => ({
    ...d,
    items: [...(d.items || [])],
    tips: [...(d.tips || [])],
    blocks: d.blocks ? { ...d.blocks } : undefined,
  }));

  const midIdx = [];
  for (let i = 0; i < out.length; i++) {
    if (out.length >= 3 && (i === 0 || i === out.length - 1)) continue;
    midIdx.push(i);
  }
  // Half-day slots (morning + afternoon) across mid days — proportional to weights
  const halfSlots = allocateInterestSlots(prefs.weights || {}, Math.max(0, midIdx.length * 2), {
    minPct: 15,
  });
  const daySlots = midIdx.map((dayIndex, k) => ({
    dayIndex,
    morning: halfSlots[k * 2] || 'sightseeing',
    afternoon: halfSlots[k * 2 + 1] || halfSlots[k * 2] || 'sightseeing',
  }));

  // Resort days consume a beach-paired mid day (never a hiking morning)
  const resortPicks = new Set();
  if (resort && resortN > 0) {
    const beachDays = daySlots.filter(
      (s) =>
        (s.morning === 'beach' || s.afternoon === 'beach') &&
        s.morning !== 'hiking' &&
        s.afternoon !== 'hiking',
    );
    const pool = beachDays.length ? beachDays : daySlots.filter((s) => s.morning !== 'hiking');
    for (let r = 0; r < resortN && r < pool.length; r++) {
      const pick = pool[Math.min(pool.length - 1, Math.floor(((r + 0.5) * pool.length) / resortN))];
      resortPicks.add(pick.dayIndex);
    }
  }

  const foodUsed = { value: false };
  const w = normalizeWeights(prefs.weights || {});
  const sightScore = (w.sightseeing || 0) + (w.city || 0) * 0.5;
  const wantAnchors = Boolean(destAnchorPack(dest)) && sightScore >= 12;
  const slotByDay = new Map(daySlots.map((s) => [s.dayIndex, s]));
  const anchorIdx = wantAnchors
    ? daySlots.find(
        (s) =>
          !resortPicks.has(s.dayIndex) &&
          (s.morning === 'sightseeing' ||
            s.morning === 'city' ||
            s.afternoon === 'sightseeing' ||
            s.afternoon === 'city'),
      )?.dayIndex ??
      daySlots.find((s) => !resortPicks.has(s.dayIndex) && s.morning !== 'hiking')?.dayIndex ??
      -1
    : -1;

  out = out.map((day, i) => {
    const isFirst = i === 0;
    const isLast = i === out.length - 1;

    if (resort && resortPicks.has(i)) {
      return buildResortDayBlocks({
        dayNum: i + 1,
        hotel,
        pack,
        usedAmenities,
        dest,
      });
    }

    if (resort && isFirst) {
      return {
        ...day,
        ...buildArrivalDay({
          hotel,
          pack,
          dest,
          usedNames,
          usedAmenities,
          seedItems: day.items || [],
        }),
        day: i + 1,
      };
    }

    if (resort && isLast) {
      return {
        ...day,
        ...buildDepartureDay({
          hotel,
          pack,
          dest,
          usedNames,
          usedAmenities,
          seedItems: day.items || [],
        }),
        day: i + 1,
      };
    }

    if (resort) {
      const slots = slotByDay.get(i) || { morning: day.focus, afternoon: day.focus };
      const primary =
        slots.morning === slots.afternoon
          ? slots.morning
          : slots.morning === 'hiking' || slots.afternoon === 'hiking'
            ? 'hiking'
            : slots.morning;
      return buildExcursionDayBlocks({
        day: { ...day, day: i + 1, focus: primary },
        dest,
        hotel,
        pack,
        usedNames,
        preferAnchors: wantAnchors && i === anchorIdx,
        dayIndex: i,
        weights: prefs.weights || {},
        morningFocus: slots.morning,
        afternoonFocus: slots.afternoon,
      });
    }

    return lightHotelTouchBlocks({ ...day, day: i + 1 }, hotel, pack, { foodUsed });
  });

  out = ensureDestinationAnchors(out, dest, hotel, pack, prefs);

  out = out.map((d, i) => ({ ...d, day: i + 1 }));
  out = ensureItineraryBlocks(out, { nights: prefs.nights });
  out = finalDedupeItinerary(out, dest, { thresholdM: 300 });
  // Re-flatten items after dedupe
  return out.map((d) => ({
    ...d,
    items: d.blocks ? flattenBlocksToItems(d.blocks).map(formatBlockEntry) : d.items,
  }));
}

/**
 * Build Explore cards for on-property amenities.
 */
export function buildResortActivityCards(hotel) {
  if (!hotel?.name) return [];
  const pack = resolveStayAmenities(hotel);
  return (pack.amenities || []).map((a) => ({
    id: `resort-${foldStayName(hotel.name)}-${a.id}`,
    name: a.label,
    category: 'resort',
    description: `At ${hotel.name}${hotel.area ? ` · ${hotel.area}` : ''}${pack.sourceUrl ? '' : ''}`,
    image: hotel.image || null,
    durationHours: a.durationHours || 2,
    lat: hotel.lat ?? null,
    lon: hotel.lon ?? null,
    source: pack.source || 'stay',
    resortAmenity: true,
    stayName: hotel.name,
    amenityId: a.id,
  }));
}

export { foldStayName, finalDedupeItinerary, ensureItineraryBlocks, flattenBlocksToItems };
