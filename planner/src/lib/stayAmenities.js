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
import {
  isPlaceholderItem,
  explorePoolNames,
  FULL_DAY_HIKE_MI,
  SAME_AREA_MAX_MI,
  isTrailStopName,
  isScenicDriveName,
  sameParkArea,
} from './stopKinds.js';

function reinferDayFocus(day) {
  if (!day || day.pacing === 'travel' || day.focus === 'travel' || day.resortDay) return day;
  // Don't downgrade trail / outdoors days after scrub refills.
  if (day.focus === 'hiking' || day.focus === 'outdoors' || day.focus === 'backpacking') return day;
  // Inline beach/harbour rules matching inferDayFocus (avoid circular scoring import).
  const items = day.blocks ? flattenBlocksToItems(day.blocks) : day.items || [];
  const text = items.join(' ').toLowerCase();
  if (!text.trim()) return day;
  let focus = day.focus;
  if (/\b(beach|snorkel|stingray|reef)\b/.test(text) && !/\b(fort|dockyard|naval)\b/.test(text)) {
    focus = 'beach';
  }
  return focus === day.focus ? day : { ...day, focus };
}

function coordsForPlaceLocal(dest, nameOrObj) {
  if (nameOrObj && typeof nameOrObj === 'object' && nameOrObj.lat != null) {
    return { lat: nameOrObj.lat, lon: nameOrObj.lon };
  }
  const n = String(nameOrObj || '')
    .split('—')[0]
    .replace(/^Full day:\s*/i, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();
  if (!n) return null;
  const pt =
    dest?.placePoints?.[n] ||
    dest?.attractionMeta?.[n] ||
    (dest?.routes || []).find((r) => placesAreSame(r.name, n) || r.name === n);
  if (pt?.lat != null) return { lat: pt.lat, lon: pt.lon };
  return null;
}

function placesNearAnchor(dest, placeName, anchor, maxMi = SAME_AREA_MAX_MI) {
  if (!sameParkArea(dest, placeName, anchor)) return false;
  const a = coordsForPlaceLocal(dest, anchor) || (anchor?.lat != null ? anchor : null);
  const b = coordsForPlaceLocal(dest, placeName);
  if (!a || a.lat == null || !b || b.lat == null) return true;
  const mi = driveHaversineMi(a, b);
  return mi == null || mi <= maxMi;
}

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
  [foldStayName('Many Glacier Hotel')]: {
    kind: 'lodge',
    allInclusiveTypical: false,
    restaurants: ['Many Glacier Hotel Dining Room'],
    amenities: [
      { id: 'lakeshore', label: 'Lakeshore walk along Swiftcurrent Lake', category: 'outdoors', durationHours: 1.5 },
      { id: 'lodge-dinner', label: 'Dinner in the Many Glacier Hotel dining room', category: 'food', durationHours: 2 },
      { id: 'lobby', label: 'Evening in the historic lobby overlooking the lake', category: 'relax', durationHours: 1 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Many_Glacier_Hotel',
  },
  [foldStayName('Lake McDonald Lodge')]: {
    kind: 'lodge',
    allInclusiveTypical: false,
    restaurants: ['Russell’s Fireside Dining Room'],
    amenities: [
      { id: 'lakeshore', label: 'Lakeshore stroll at Lake McDonald', category: 'outdoors', durationHours: 1.5 },
      { id: 'lodge-dinner', label: 'Dinner at Russell’s Fireside Dining Room', category: 'food', durationHours: 2 },
      { id: 'lobby', label: 'Historic lodge lobby / fireplace evening', category: 'relax', durationHours: 1 },
    ],
    sourceUrl: 'https://en.wikipedia.org/wiki/Lake_McDonald_Lodge',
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
  const name = hotel.name || 'your hotel';
  const lodgeLike = /\b(lodge|inn)\b/i.test(name) || /\bglacier|yosemite|chisos|canyon|park\b/i.test(name);
  if (Array.isArray(aiAmenities) && aiAmenities.length) {
    return {
      kind: lodgeLike ? 'lodge' : hotel.allInclusive || /\bresort\b/i.test(name) ? 'resort' : 'city_hotel',
      allInclusiveTypical: Boolean(hotel.allInclusive),
      restaurants: [],
      amenities: aiAmenities,
      sourceUrl: null,
      source: 'ai',
    };
  }
  // Park / mountain lodges are never generic Caribbean resorts — even at luxury tier.
  if (lodgeLike) {
    return {
      kind: 'lodge',
      allInclusiveTypical: false,
      restaurants: [`${name} dining room`],
      amenities: [
        { id: 'lakeshore', label: `Lakeshore or meadow walk near ${name}`, category: 'outdoors', durationHours: 1.5 },
        { id: 'dinner', label: `Dinner in the ${name} dining room`, category: 'food', durationHours: 2 },
        { id: 'lobby', label: `Evening in the lodge lobby or porch at ${name}`, category: 'relax', durationHours: 1 },
      ],
      sourceUrl: null,
      source: 'fallback',
    };
  }
  const resortLike =
    Boolean(hotel.allInclusive) ||
    /\b(resort)\b/i.test(name) ||
    (/\b(spa|bay|bluff|cove)\b/i.test(name) && !/\bhotel\b/i.test(name));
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
    kind: 'city_hotel',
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
  if (pack.kind === 'lodge' || pack.kind === 'city_hotel') return false;
  if (pack.kind === 'resort') return true;
  if (hotel?.allInclusive) return true;
  // Name alone: require "resort" (not bare "spa" / luxury tier / "bay").
  return /\bresort\b/i.test(hotel?.name || '');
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

/** Named St. John's / island dining — never "market stroll or a named restaurant". */
const ANTIGUA_CITY_DINING = [
  "Cecilia's High Point",
  'Papa Zouk',
  'Roti King',
  "Russell's",
  'Ana\'s Cafe',
  'Caribbean Helicopters Sunset Bar',
];

/** Daytime sightseeing landmarks (not trails, not beaches). */
export const ANTIGUA_SIGHT_LANDMARKS = [
  { name: "Nelson's Dockyard", kind: 'sightseeing', area: 'english_harbour' },
  { name: 'Shirley Heights Lookout', kind: 'sightseeing', area: 'english_harbour', daytime: true },
  { name: "Betty's Hope", kind: 'sightseeing', area: 'east' },
  { name: 'Fort James', kind: 'sightseeing', area: 'st_johns' },
  { name: "Devil's Bridge", kind: 'sightseeing', area: 'east' },
  { name: "St. John's Cathedral", kind: 'sightseeing', area: 'st_johns' },
  { name: 'Museum of Antigua & Barbuda', kind: 'sightseeing', area: 'st_johns' },
  { name: 'English Harbour village', kind: 'sightseeing', area: 'english_harbour' },
];

const ENGLISH_HARBOUR_HIKE_RE =
  /shirley heights lookout trail|middle ground|pillars of hercules|english harbour/i;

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
    // Modest boost — hard exclude gates below prevent trails leaking into sightseeing
    const preferBoost = matchesPrefer ? 55 : 0;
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
        area: ENGLISH_HARBOUR_HIKE_RE.test(h.name) ? 'english_harbour' : null,
      });
    }
    for (const name of ANTIGUA_CITY_SIGHTS) push(name, 'city');
    for (const s of ANTIGUA_SIGHT_LANDMARKS) {
      push(s.name, s.kind || 'sightseeing', { area: s.area || null });
    }
  }

  const w = normalizeWeights(weights);
  // Only the primary prefer kind controls hard gates (not secondary fallbacks)
  const primaryPrefer = prefer?.[0] ? String(prefer[0]).toLowerCase() : '';
  const preferHiking = /hike|trail|hiking|backpacking/.test(primaryPrefer);
  const preferSight = /sight|city|museum|fort|dockyard/.test(primaryPrefer);
  const preferBeach = /beach|water|snorkel/.test(primaryPrefer);
  const preferOutdoors = /outdoors|nature|viewpoint|lookout/.test(primaryPrefer);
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
    const isBeach = /beach|snorkel|water|coast/i.test(String(c.kind) + c.name);
    // Hard focus gates — preferKinds must not leak trails into sightseeing slots
    if ((preferSight || preferOutdoors || preferBeach) && isHike) continue;
    if ((preferSight || preferOutdoors) && isBeach) continue;
    if (preferBeach && isHike) continue;
    if (preferHiking && !isHike) continue;
    if (isHike && !preferHiking && (w.hiking || 0) < 15) continue;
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
      area: c.area || null,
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
  if (/nelson'?s?\s*dockyard|naval dockyard/i.test(blob)) return out;

  // Soft inject: put Dockyard on a sightseeing/outdoors day without wiping hike mornings
  let target = out.findIndex(
    (d, i) =>
      !d.resortDay &&
      i > 0 &&
      i < out.length - 1 &&
      (d.focus === 'sightseeing' || d.focus === 'city' || d.focus === 'outdoors') &&
      !/nelson'?s?\s*dockyard/i.test(`${d.title} ${(d.items || []).join(' ')}`),
  );
  if (target < 0) {
    target = out.findIndex(
      (d, i) =>
        !d.resortDay &&
        i > 0 &&
        i < out.length - 1 &&
        !/nelson'?s?\s*dockyard/i.test(`${d.title} ${(d.items || []).join(' ')}`),
    );
  }
  if (target < 0) return out;

  const day = out[target];
  const slotText = (slot) =>
    (day.blocks?.[slot] || []).map((b) => (typeof b === 'string' ? b : b.text || '')).join(' ');
  const morningHasHike = /trail|hike|obama|signal|middle ground|pillars|rendezvous/i.test(slotText('morning'));
  const dockyardBlock = [
    blockEntry("Nelson's Dockyard", {
      durationHours: 2.5,
      travelNote: travelNoteFor(dest, hotel, "Nelson's Dockyard"),
    }),
  ];
  const blocks = {
    morning: morningHasHike ? day.blocks.morning : dockyardBlock,
    afternoon: morningHasHike
      ? dockyardBlock
      : day.blocks?.afternoon?.length
        ? day.blocks.afternoon
        : [blockEntry('Continue around English Harbour', { durationHours: 2 })],
    evening: day.blocks?.evening?.length
      ? day.blocks.evening
      : [eveningForStay(hotel, pack, dest, new Set(), { preferShirley: true })],
  };
  const titleBits = [
    ...blocks.morning.map((b) => (typeof b === 'string' ? b : b.text || '')),
    ...blocks.afternoon.map((b) => (typeof b === 'string' ? b : b.text || '')),
  ]
    .map((t) => String(t).split('—')[0].trim())
    .filter((t) => t && !/^continue /i.test(t))
    .slice(0, 2);
  out[target] = {
    ...day,
    title: titleBits.join(' + ') || "Nelson's Dockyard",
    focus: 'sightseeing',
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
  };
  return out;
}

function eveningForStay(hotel, pack, dest, usedNames, { preferShirley = false } = {}) {
  // Sunset add-on is allowed after a daytime Shirley visit, but only once per trip
  if (preferShirley && !usedNames.has('shirley-heights-sunset')) {
    usedNames.add('shirley-heights-sunset');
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
    focus: 'travel',
    pacing: 'travel',
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
    tips: [
      'Typical IAH→ANU arrivals are mid-afternoon — plan a soft landing day.',
      `Settle at ${hotel.name}${hotel.area ? ` (${hotel.area})` : ''}.`,
    ],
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
    // Never put trail mornings on departure — mid-trip slots own the hikes
    if (/\b(trail|hike|summit|peak|obama|signal hill|boggy|middle ground|pillars|rendezvous)\b/i.test(bare)) {
      continue;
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
  if (focus === 'hiking' || focus === 'backpacking') return ['hiking', 'trail'];
  if (focus === 'beach') return ['beach', 'water', 'tour'];
  if (focus === 'city') return ['city', 'sightseeing', 'sight'];
  if (focus === 'sightseeing') return ['sightseeing', 'sight', 'city'];
  // Outdoors without hiking — keep trails out of non-hiking slots
  if (focus === 'outdoors') return ['outdoors', 'nature', 'viewpoint', 'lookout'];
  const top = Object.entries(w).sort((a, b) => b[1] - a[1])[0]?.[0];
  return preferKindsForFocus(top || 'sightseeing', weights);
}

function landmarkPick(usedNames, { area = null, preferDockyard = false } = {}) {
  const pool = preferDockyard
    ? [
        ...ANTIGUA_SIGHT_LANDMARKS.filter((s) => /dockyard|nelson/i.test(s.name)),
        ...ANTIGUA_SIGHT_LANDMARKS,
      ]
    : ANTIGUA_SIGHT_LANDMARKS;
  for (const s of pool) {
    if (nameAlreadyUsed(usedNames, s.name)) continue;
    if (area && s.area && s.area !== area) continue;
    return {
      name: s.name,
      kind: s.kind || 'sightseeing',
      isHike: false,
      area: s.area || null,
      durationHours: 2.5,
    };
  }
  return null;
}

function englishHarbourHikePick(usedNames) {
  const preferred = [
    'Shirley Heights Lookout Trail',
    'Middle Ground Trail',
    'Pillars of Hercules hike',
  ];
  for (const name of preferred) {
    if (nameAlreadyUsed(usedNames, name)) continue;
    const cat = ANTIGUA_HIKE_CATALOG.find((h) => placesAreSame(h.name, name) || h.name === name);
    return {
      name: cat?.name || name,
      kind: 'hiking',
      isHike: true,
      area: 'english_harbour',
      distanceMi: cat?.distanceMi,
      difficulty: cat?.difficulty,
      durationHours: cat?.durationHours || 2,
    };
  }
  return null;
}

function pickForFocus(dest, hotel, usedNames, weights, focus) {
  // Sightseeing / city → real landmarks first (Dockyard, forts, museums) — never trails
  if ((focus === 'sightseeing' || focus === 'city') && destAnchorPack(dest)) {
    const landmark = landmarkPick(usedNames, {
      preferDockyard: !nameAlreadyUsed(usedNames, "Nelson's Dockyard"),
      area: focus === 'city' ? 'st_johns' : null,
    });
    if (landmark) {
      markUsedName(usedNames, landmark.name);
      return {
        ...landmark,
        travelNote: travelNoteFor(dest, hotel, landmark.name),
      };
    }
  }
  // Outdoors on Antigua → Devil's Bridge / Fig Tree style, not beaches or trails
  if (focus === 'outdoors' && destAnchorPack(dest)) {
    for (const name of ["Devil's Bridge", 'Fig Tree Drive', 'English Harbour village']) {
      if (nameAlreadyUsed(usedNames, name)) continue;
      markUsedName(usedNames, name);
      return {
        name,
        kind: 'outdoors',
        isHike: false,
        travelNote: travelNoteFor(dest, hotel, name),
        durationHours: 2.5,
      };
    }
  }

  const preferKinds = preferKindsForFocus(focus, weights);
  let pick = nearbyExcursionIdeas(dest, hotel, {
    limit: 1,
    used: usedNames,
    weights,
    preferKinds,
  })[0];
  if ((focus === 'hiking' || focus === 'backpacking') && pick && !pick.isHike) {
    pick =
      nearbyExcursionIdeas(dest, hotel, {
        limit: 1,
        used: usedNames,
        weights,
        preferKinds: ['hiking', 'trail'],
      })[0] || pick;
  }
  if ((focus === 'sightseeing' || focus === 'city') && pick?.isHike) {
    pick =
      nearbyExcursionIdeas(dest, hotel, {
        limit: 1,
        used: usedNames,
        weights,
        preferKinds: preferKindsForFocus('sightseeing', weights),
      })[0] || null;
  }
  return pick || null;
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
  preferCityEvening = false,
}) {
  const w = normalizeWeights(weights);
  const amFocus = morningFocus || day.focus || 'sightseeing';
  const pmFocus = afternoonFocus || morningFocus || day.focus || 'sightseeing';
  const focus =
    amFocus === pmFocus
      ? amFocus
      : amFocus === 'hiking' || pmFocus === 'hiking'
        ? amFocus === 'hiking'
          ? 'hiking'
          : pmFocus === 'sightseeing' || pmFocus === 'city'
            ? pmFocus
            : amFocus
        : amFocus;

  let effectiveAm = amFocus;
  let effectivePm = pmFocus;
  // English Harbour pairing: hike morning (heat) + Dockyard afternoon + Shirley sunset
  const harbourPair = Boolean(
    destAnchorPack(dest) &&
      (((amFocus === 'hiking' || amFocus === 'backpacking') &&
        (pmFocus === 'sightseeing' || pmFocus === 'city')) ||
        ((pmFocus === 'hiking' || pmFocus === 'backpacking') &&
          (amFocus === 'sightseeing' || amFocus === 'city'))),
  );
  if (harbourPair) {
    if (
      (amFocus === 'sightseeing' || amFocus === 'city') &&
      (pmFocus === 'hiking' || pmFocus === 'backpacking')
    ) {
      // Prefer trail in the morning, Dockyard in the afternoon
      effectiveAm = 'hiking';
      effectivePm = 'sightseeing';
    }
  }

  const needMorningHike = effectiveAm === 'hiking' || effectiveAm === 'backpacking';
  const needAfternoonHike = effectivePm === 'hiking' || effectivePm === 'backpacking';
  const picks = [];

  // Dedicated English Harbour day: Shirley Heights Lookout Trail → Nelson's Dockyard
  if (
    harbourPair &&
    needMorningHike &&
    (effectivePm === 'sightseeing' || effectivePm === 'city')
  ) {
    const hike = englishHarbourHikePick(usedNames);
    if (hike) {
      markUsedName(usedNames, hike.name);
      picks.push({
        ...hike,
        travelNote: travelNoteFor(dest, hotel, hike.name),
        slot: 'morning',
      });
    }
    if (!nameAlreadyUsed(usedNames, "Nelson's Dockyard")) {
      markUsedName(usedNames, "Nelson's Dockyard");
      picks.push({
        name: "Nelson's Dockyard",
        kind: 'sightseeing',
        isHike: false,
        slot: 'afternoon',
        area: 'english_harbour',
        travelNote: travelNoteFor(dest, hotel, "Nelson's Dockyard"),
        durationHours: 2.5,
      });
    }
  }

  // Morning: only preserve a draft route when THIS morning is a hiking slot
  if (
    needMorningHike &&
    !picks.some((p) => p.slot === 'morning') &&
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
      area: ENGLISH_HARBOUR_HIKE_RE.test(day.route.name) ? 'english_harbour' : null,
    });
  }

  if (needMorningHike && !picks.some((p) => p.slot === 'morning' && p.isHike)) {
    for (const it of day.items || []) {
      const bare = stripItemLabel(it);
      if (!bare || /check in|resort day|all meals|yoga|nightcap|dinner/i.test(bare)) continue;
      if (!/\b(trail|hike|\d+(\.\d+)?\s*mi|ft gain|summit|peak)\b/i.test(it)) continue;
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
        area: ENGLISH_HARBOUR_HIKE_RE.test(bare) ? 'english_harbour' : null,
      });
      break;
    }
  }

  if (!picks.some((p) => p.slot === 'morning')) {
    // Prefer Dockyard on sightseeing mornings when anchors are wanted (no hike pair)
    if (
      preferAnchors &&
      (effectiveAm === 'sightseeing' || effectiveAm === 'city') &&
      destAnchorPack(dest) &&
      !nameAlreadyUsed(usedNames, "Nelson's Dockyard")
    ) {
      markUsedName(usedNames, "Nelson's Dockyard");
      picks.push({
        name: "Nelson's Dockyard",
        kind: 'sightseeing',
        isHike: false,
        slot: 'morning',
        area: 'english_harbour',
        travelNote: travelNoteFor(dest, hotel, "Nelson's Dockyard"),
        durationHours: 2.5,
      });
    }
    if (!picks.some((p) => p.slot === 'morning')) {
      const amPick = pickForFocus(dest, hotel, usedNames, w, effectiveAm);
      if (amPick) picks.push({ ...amPick, slot: 'morning' });
    }
  }

  // Afternoon — honor effectivePm; pair English Harbour hike → Dockyard when sightseeing
  if (!picks.some((p) => p.slot === 'afternoon')) {
    const morning = picks.find((p) => p.slot === 'morning');
    if (
      morning?.isHike &&
      (effectivePm === 'sightseeing' || effectivePm === 'city') &&
      (morning.area === 'english_harbour' || ENGLISH_HARBOUR_HIKE_RE.test(morning.name || '')) &&
      !nameAlreadyUsed(usedNames, "Nelson's Dockyard")
    ) {
      markUsedName(usedNames, "Nelson's Dockyard");
      picks.push({
        name: "Nelson's Dockyard",
        kind: 'sightseeing',
        isHike: false,
        slot: 'afternoon',
        area: 'english_harbour',
        travelNote: travelNoteFor(dest, hotel, "Nelson's Dockyard"),
        durationHours: 2.5,
      });
    } else if (
      preferAnchors &&
      (effectivePm === 'sightseeing' || effectivePm === 'city') &&
      !needAfternoonHike &&
      destAnchorPack(dest) &&
      !nameAlreadyUsed(usedNames, "Nelson's Dockyard")
    ) {
      markUsedName(usedNames, "Nelson's Dockyard");
      picks.push({
        name: "Nelson's Dockyard",
        kind: 'sightseeing',
        isHike: false,
        slot: 'afternoon',
        area: 'english_harbour',
        travelNote: travelNoteFor(dest, hotel, "Nelson's Dockyard"),
        durationHours: 2.5,
      });
    } else {
      const pmPick = pickForFocus(dest, hotel, usedNames, w, effectivePm);
      if (pmPick?.name) picks.push({ ...pmPick, slot: 'afternoon' });
    }
  }

  // Guarantee both daytime slots are filled for mid-trip days
  if (!picks.some((p) => p.slot === 'afternoon')) {
    const pmPick = pickForFocus(dest, hotel, usedNames, w, needAfternoonHike ? 'hiking' : effectivePm);
    if (pmPick?.name) {
      picks.push({ ...pmPick, slot: 'afternoon' });
    } else if (needAfternoonHike) {
      const hike = nearbyExcursionIdeas(dest, hotel, {
        limit: 1,
        used: usedNames,
        weights: w,
        preferKinds: ['hiking', 'trail'],
      })[0];
      if (hike) picks.push({ ...hike, slot: 'afternoon' });
    } else if (effectivePm === 'sightseeing' || effectivePm === 'city') {
      const landmark = landmarkPick(usedNames);
      if (landmark) {
        markUsedName(usedNames, landmark.name);
        picks.push({
          ...landmark,
          slot: 'afternoon',
          travelNote: travelNoteFor(dest, hotel, landmark.name),
        });
      }
    }
  }

  if (!picks.length) {
    const fallback = pickForFocus(dest, hotel, usedNames, w, amFocus);
    if (fallback) picks.push({ ...fallback, slot: 'morning' });
  }

  const morningPick = picks.find((p) => p.slot === 'morning') || picks[0];
  const afternoonPick =
    picks.find((p) => p.slot === 'afternoon' && p !== morningPick) ||
    picks.find((p) => p !== morningPick) ||
    null;

  const morning = [];
  const afternoon = [];
  const morningMi = Number(morningPick?.distanceMi) || Number(day?.route?.distanceMi) || 0;
  const fullDayHike = Boolean(morningPick?.isHike && morningMi >= FULL_DAY_HIKE_MI);
  if (morningPick) {
    if (fullDayHike) {
      const hours = Math.max(5, Math.round(morningMi * 0.6));
      const label = `Full day: ${morningPick.name} (${morningMi} mi, about ${hours}-${hours + 1} h)`;
      // Render once in morning with full-day duration — do not duplicate into afternoon.
      morning.push(
        blockEntry(label, {
          durationHours: hours,
          travelNote: morningPick.travelNote || travelNoteFor(dest, hotel, morningPick.name),
        }),
      );
    } else {
      const label = morningPick.isHike ? formatHikePick(morningPick) : morningPick.name;
      morning.push(
        blockEntry(label, {
          durationHours: morningPick.durationHours || (morningPick.isHike ? 3 : 2.5),
          travelNote: morningPick.travelNote || travelNoteFor(dest, hotel, morningPick.name),
        }),
      );
    }
  }
  if (!fullDayHike && afternoonPick) {
    const label = afternoonPick.isHike ? formatHikePick(afternoonPick) : afternoonPick.name;
    if (!isPlaceholderItem(label, { destName: dest?.name })) {
      afternoon.push(
        blockEntry(label, {
          durationHours: afternoonPick.durationHours || 2.5,
          travelNote: afternoonPick.travelNote || travelNoteFor(dest, hotel, afternoonPick.name),
        }),
      );
    }
  } else if (!fullDayHike && morningPick) {
    const pool = explorePoolNames(dest).filter(
      (n) =>
        !placesAreSame(n, morningPick.name) &&
        !isPlaceholderItem(n, { destName: dest?.name }) &&
        placesNearAnchor(dest, n, morningPick, SAME_AREA_MAX_MI),
    );
    if (pool[0]) {
      afternoon.push(
        blockEntry(pool[0], {
          durationHours: 2,
          travelNote: travelNoteFor(dest, hotel, pool[0]),
        }),
      );
    }
  }

  const englishHarbourDay = picks.some(
    (p) => p.area === 'english_harbour' || /dockyard|shirley|english harbour|middle ground|pillars/i.test(p.name || ''),
  );
  const wantShirley =
    englishHarbourDay ||
    (preferAnchors && (w.sightseeing || 0) >= 15) ||
    picks.some((p) => /dockyard|shirley/i.test(p.name));

  let eveningEntry = null;
  // English Harbour day keeps the Shirley sunset; city evening goes on other days
  if (wantShirley && englishHarbourDay && destAnchorPack(dest)) {
    eveningEntry = eveningForStay(hotel, pack, dest, usedNames, { preferShirley: true });
  } else if (preferCityEvening && (w.city || 0) >= 12) {
    const cityDinner =
      ANTIGUA_CITY_DINING.find((n) => !nameAlreadyUsed(usedNames, n)) ||
      pack.restaurants?.find((r) => !nameAlreadyUsed(usedNames, r));
    if (cityDinner) {
      markUsedName(usedNames, cityDinner);
      eveningEntry = blockEntry(`Dinner at ${cityDinner}`, {
        durationHours: 2.5,
        travelNote: travelNoteFor(dest, hotel, cityDinner),
      });
    }
  }
  if (!eveningEntry) {
    eveningEntry = eveningForStay(hotel, pack, dest, usedNames, {
      preferShirley: wantShirley && destAnchorPack(dest),
    });
  }
  const evening = [
    eveningEntry,
    blockEntry(`Nightcap back at ${hotel.name}`, { durationHours: 1, travelNote: 'on property' }),
  ];

  const blocks = { morning, afternoon, evening };
  const blob = flattenBlocksToItems(blocks).join(' ').toLowerCase();
  let shownFocus = focus;
  const hasBeach = /\b(beach|snorkel|stingray)\b/.test(blob);
  const hasHarbour =
    /\b(dockyard|fort|naval)\b/.test(blob) ||
    (/\b(museum|betty|cathedral|shirley heights lookout(?!\s+trail))\b/.test(blob) && !hasBeach);
  if (hasHarbour) {
    shownFocus =
      effectiveAm === 'city' || effectivePm === 'city' || amFocus === 'city' || pmFocus === 'city'
        ? 'city'
        : 'sightseeing';
  } else if (
    (effectiveAm === 'hiking' || effectiveAm === 'backpacking') &&
    (effectivePm === 'hiking' || effectivePm === 'backpacking' || !afternoonPick || afternoonPick.isHike)
  ) {
    shownFocus = 'hiking';
  } else if (effectiveAm === 'beach' || effectivePm === 'beach' || hasBeach) {
    shownFocus = 'beach';
  } else if (effectiveAm === 'sightseeing' || effectivePm === 'sightseeing') {
    shownFocus = 'sightseeing';
  } else if (/\b(bridge|rainforest|zip|drive)\b/.test(blob)) {
    shownFocus = 'outdoors';
  } else if (morningPick?.isHike && !/\b(dockyard|fort|museum)\b/.test(blob)) {
    shownFocus = 'hiking';
  }

  const titleBits = [morningPick, afternoonPick].filter(Boolean).map((p) => p.name);
  return {
    ...day,
    title: titleBits.length ? titleBits.join(' + ') : day.title || `Explore from ${hotel.name}`,
    focus: shownFocus,
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
    tips: [
      `Excursions from ${hotel.name}${hotel.area ? ` · ${hotel.area}` : ''}.`,
      morningPick?.isHike ? 'Hike in the morning to avoid midday heat; carry water.' : null,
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
          (morningPick?.isHike
            ? { name: morningPick.name, kind: 'day-hike', difficulty: morningPick.difficulty || null }
            : null)
        : null,
  };
}

function parseHikeMiles(text, route) {
  if (route?.distanceMi != null) return Number(route.distanceMi) || 0;
  const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*mi\b/i);
  return m ? Number(m[1]) : 0;
}

function parkEveningIdeas(dest, hotel, pack) {
  const out = [];
  for (const a of pack?.amenities || []) {
    if (/sunset|stargaz|night|lobby|lakeshore|porch|dining/i.test(`${a.id} ${a.label}`)) {
      // Amenity labels that name a marquee hike are not evenings.
      if (isTrailStopName(a.label) || isDestHikeName(dest, a.label)) continue;
      out.push(a.label);
    }
  }
  const ideas = [
    ...(dest?.itineraryIdeas?.outdoors || []),
    ...(dest?.highlights || []),
  ];
  for (const n of ideas) {
    if (isScenicDriveName(n) || isTrailStopName(n) || isDestHikeName(dest, n)) continue;
    if (/\b(night-?sky|stargaz|sunset|sotol vista|hot springs|lakeshore|apgar)\b/i.test(n)) {
      out.push(n);
    }
  }
  if (/\bbig bend\b/i.test(dest?.name || '')) {
    out.push('Chisos Basin stargazing', 'Sotol Vista sunset');
  }
  if (/\bglacier\b/i.test(dest?.name || '')) {
    if (hotel?.name && /many glacier/i.test(hotel.name)) {
      out.push(
        'Sunset along Swiftcurrent Lake',
        'Lakeshore walk along Swiftcurrent Lake',
        'Historic lodge lobby / fireplace evening',
      );
    } else {
      out.push('Sunset at Lake McDonald', 'Apgar evening lakeshore stroll');
    }
  }
  if (pack?.restaurants?.[0] && placesNearAnchor(dest, hotel, hotel, SAME_AREA_MAX_MI)) {
    out.push(`Dinner at ${pack.restaurants[0]}`);
  }
  return [...new Set(out.filter(Boolean))];
}

function scrubDaytimeList(list, dest, { allowDepartPackUp = false } = {}) {
  return (list || []).filter(
    (t) => !isPlaceholderItem(t, { destName: dest?.name, allowDepartPackUp }),
  );
}

function isDestHikeName(dest, name) {
  const bare = stripItemLabel(name);
  if (isTrailStopName(bare)) return true;
  return (dest?.routes || []).some(
    (r) =>
      (r.activity === 'hiking' || r.activity === 'day-hike') &&
      !isScenicDriveName(r.name) &&
      placesAreSame(r.name, bare),
  );
}

function lightHotelTouchBlocks(day, hotel, pack, { foodUsed = { value: false }, dest = null } = {}) {
  const arrivalPartial = day.pacing === 'travel' && day.day === 1;
  const departurePartial = day.pacing === 'travel' && day.day > 1;
  const isEveningish = (t) =>
    /\b(dinner|evening|sunset|nightcap|stargaz|night-?sky)\b/i.test(String(t));
  const blocks = {
    morning: [],
    afternoon: [],
    evening: [],
  };
  const raw = scrubDaytimeList([...(day.items || [])], dest, { allowDepartPackUp: departurePartial });
  const dinners = raw.filter(isEveningish);
  let daytime = raw.filter((t) => !isEveningish(t));

  // Far gateway stays (Gage / Marathon): keep park-centered days — do not strip trails.
  const stayFarFromPark =
    hotel &&
    dest?.lat != null &&
    hotel.lat != null &&
    (() => {
      const mi = placesNearAnchor(dest, hotel, dest, SAME_AREA_MAX_MI);
      return !mi;
    })();

  // Arrival may start in a gateway valley; mid/departure days stay in the stay's area
  // unless the stay itself is far from the park (then plan in-park).
  if (!arrivalPartial && !stayFarFromPark) {
    const nearStay = daytime.filter((t) => placesNearAnchor(dest, t, hotel, SAME_AREA_MAX_MI));
    if (nearStay.length) {
      daytime = nearStay;
    } else if (daytime.length) {
      // Drop far-valley fillers (e.g. Apgar while based at Many Glacier) and refill.
      const refill = explorePoolNames(dest).filter(
        (n) =>
          !isPlaceholderItem(n, { destName: dest?.name }) &&
          !isScenicDriveName(n) &&
          placesNearAnchor(dest, n, hotel, SAME_AREA_MAX_MI),
      );
      daytime = refill.slice(0, 2);
    }
  }

  const primary = daytime[0] || '';
  const hikeMi = parseHikeMiles(primary, day.route);
  const fullDayHike =
    !arrivalPartial &&
    !departurePartial &&
    hikeMi >= FULL_DAY_HIKE_MI &&
    (isTrailStopName(String(primary).replace(/^Full day:\s*/i, '').split('(')[0]) ||
      day.route?.activity === 'hiking' ||
      /\bfull day:/i.test(primary) ||
      /\b\d+(?:\.\d+)?\s*mi\b/i.test(primary));

  const stayNearDayEnd = (() => {
    if (arrivalPartial) return true; // arrival intentionally ends at the stay
    const endAnchor = fullDayHike
      ? day.route || primary
      : daytime[daytime.length - 1] || day.route || hotel;
    return placesNearAnchor(dest, hotel, endAnchor, SAME_AREA_MAX_MI);
  })();

  if (
    !foodUsed.value &&
    pack.restaurants?.[0] &&
    day.pacing !== 'travel' &&
    stayNearDayEnd
  ) {
    if (!dinners.some((t) => new RegExp(pack.restaurants[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(t))) {
      dinners.push(`Dinner at ${pack.restaurants[0]}`);
    }
    foodUsed.value = true;
  }

  if (arrivalPartial) {
    // Arrival daytime stays west-side when the seed afternoon is west (no 2.5h leap to Many Glacier).
    const westOnly = daytime.filter((t) =>
      /lake mcdonald|apgar|avalanche|cedar|west glacier/i.test(String(t)),
    );
    const dayPool = westOnly.length ? westOnly : daytime;
    blocks.afternoon = dayPool.slice(0, 2).map((t) => blockEntry(t, { durationHours: 2 }));
    const aftBlob = JSON.stringify(blocks.afternoon);
    // Don't leap Lake McDonald (west) → Swiftcurrent / Many Glacier lobby (east) on arrival evening.
    const aftWest = /lake mcdonald|apgar|avalanche|cedar|west glacier/i.test(aftBlob);
    const aftEast = /swiftcurrent|many glacier|grinnell|iceberg/i.test(aftBlob);
    let eve = null;
    if (aftWest && !aftEast) {
      eve = 'Sunset at Lake McDonald';
    } else if (dinners[0]) {
      eve = dinners[0];
    } else if (stayNearDayEnd && pack.restaurants?.[0]) {
      eve = `Dinner at ${pack.restaurants[0]}`;
    } else {
      eve = parkEveningIdeas(dest, hotel, pack).find((n) => {
        if (aftWest && /swiftcurrent|many glacier|historic lobby|dining room/i.test(n)) return false;
        return true;
      });
    }
    if (aftWest && eve && /swiftcurrent|many glacier|historic lobby|dining room/i.test(eve)) {
      eve = 'Sunset at Lake McDonald';
    }
    blocks.evening = eve ? [blockEntry(eve, { durationHours: 2 })] : [];
  } else if (departurePartial) {
    const softMorning = daytime
      .filter((t) => !isTrailStopName(t) && !/\b(clouds rest|half dome|panorama trail)\b/i.test(t))
      .slice(0, 2);
    blocks.morning = softMorning.map((t) => blockEntry(t, { durationHours: 1.5 }));
    blocks.afternoon = [blockEntry('Depart for home', { durationHours: 2 })];
  } else if (fullDayHike) {
    const label = /\bfull day:/i.test(primary)
      ? primary
      : `Full day: ${day.route?.name || stripItemLabel(primary)} (${hikeMi} mi, about ${Math.max(5, Math.round(hikeMi * 0.6))}-${Math.max(6, Math.round(hikeMi * 0.6) + 1)} h)`;
    const hours = Math.max(5, Math.round(hikeMi * 0.6));
    // One Full day block only (morning); afternoon stays empty by design.
    blocks.morning = [blockEntry(label, { durationHours: hours })];
    blocks.afternoon = [];
  } else {
    const mid = Math.ceil(daytime.length / 2) || 1;
    blocks.morning = daytime.slice(0, Math.min(2, mid)).map((t) => blockEntry(t, { durationHours: 2.5 }));
    let afternoonItems = daytime.slice(mid, mid + 2).filter((t) => {
      if (isPlaceholderItem(t, { destName: dest?.name })) return false;
      // Don't echo the morning hike as "<trail> near <dest>"
      if (primary && placesAreSame(stripItemLabel(t), stripItemLabel(primary))) return false;
      return placesNearAnchor(dest, t, day.route || primary || hotel, SAME_AREA_MAX_MI);
    });
    if (!afternoonItems.length) {
      const used = new Set(
        [...daytime, primary].map((t) => stripItemLabel(t).toLowerCase()).filter(Boolean),
      );
      const morningIsHike =
        isDestHikeName(dest, primary) ||
        day.route?.activity === 'hiking' ||
        /\b\d+(?:\.\d+)?\s*mi\b/i.test(primary);
      const pool = explorePoolNames(dest).filter((n) => {
        if (isPlaceholderItem(n, { destName: dest?.name })) return false;
        if (used.has(n.toLowerCase()) || placesAreSame(n, stripItemLabel(primary))) return false;
        if (isScenicDriveName(n)) return false;
        // Never stack a second marquee hike onto a hike morning.
        if (morningIsHike && isDestHikeName(dest, n)) return false;
        return placesNearAnchor(dest, n, day.route || primary || hotel, SAME_AREA_MAX_MI);
      });
      const prefer = pool.filter(
        (n) =>
          !isDestHikeName(dest, n) ||
          /\b(vista|viewpoint|overlook|springs|canyon|lookout|falls|historic|lakeshore)\b/i.test(n),
      );
      const pick =
        prefer.find((n) => !placesAreSame(n, hotel?.name) && !isDestHikeName(dest, n)) ||
        pool.find((n) => !isDestHikeName(dest, n)) ||
        (!morningIsHike ? prefer[0] || pool[0] : null);
      if (pick) afternoonItems = [pick];
      // Same-area non-hike fallbacks when the explore pool is thin (keep short-hike days full).
      if (!afternoonItems.length && morningIsHike) {
        const parkCompanions = /\bbig bend\b/i.test(dest?.name || '')
          ? [
              'Chisos Basin',
              'Balanced Rock',
              'Casa Grande viewpoint',
              'Chisos Basin amphitheater',
              'Window View Trail',
              'Santa Elena Canyon overlook',
            ]
          : /\bglacier\b/i.test(dest?.name || '')
            ? ['Many Glacier Hotel lakeshore', 'Swiftcurrent Lake shoreline stroll', 'Lake McDonald at Apgar']
            : [];
        const fallbacks = [
          ...parkCompanions,
          ...((dest?.itineraryIdeas?.sightseeing || []).length
            ? dest.itineraryIdeas.sightseeing
            : []),
          ...Object.keys(dest?.placePoints || {}),
          ...Object.keys(dest?.attractionMeta || {}),
        ].filter((n) => {
          if (!n || isPlaceholderItem(n, { destName: dest?.name })) return false;
          if (isScenicDriveName(n)) return false;
          if (used.has(stripItemLabel(n).toLowerCase())) return false;
          if (placesAreSame(n, stripItemLabel(primary))) return false;
          // Curated park companions may be short walks; still allow them after a hike morning.
          if (parkCompanions.includes(n)) return true;
          if (isDestHikeName(dest, n)) return false;
          return placesNearAnchor(dest, n, hotel || day.route || primary, SAME_AREA_MAX_MI);
        });
        if (fallbacks[0]) afternoonItems = [fallbacks[0]];
      }
    }
    blocks.afternoon = afternoonItems.slice(0, 2).map((t) => blockEntry(t, { durationHours: 2.5 }));
  }

  // Arrival already chose a west-safe evening — do not overwrite with stay-lobby / Swiftcurrent.
  if (!departurePartial && !arrivalPartial) {
    const dayBlob = JSON.stringify({ morning: blocks.morning, afternoon: blocks.afternoon });
    const dayWest = /lake mcdonald|apgar|avalanche|cedar|west glacier/i.test(dayBlob);
    let eveningLabels = dinners.slice(0, 2).filter((n) => {
      if (dayWest && /swiftcurrent|many glacier|historic lobby/i.test(n)) return false;
      return true;
    });
    if (!eveningLabels.length) {
      eveningLabels = parkEveningIdeas(dest, hotel, pack).filter((n) => {
        if (dayWest && /swiftcurrent|many glacier|historic lobby/i.test(n)) return false;
        return (
          placesNearAnchor(dest, n, hotel, SAME_AREA_MAX_MI) ||
          /\b(stargaz|sunset|night-?sky|sotol|lobby|lakeshore)\b/i.test(n)
        );
      });
    }
    if (!eveningLabels.length && pack.restaurants?.[0] && stayNearDayEnd && !dayWest) {
      eveningLabels = [`Dinner at ${pack.restaurants[0]}`];
    }
    if (!eveningLabels.length && dayWest) {
      eveningLabels = ['Sunset at Lake McDonald'];
    }
    blocks.evening = eveningLabels.slice(0, 1).map((t) => blockEntry(t, { durationHours: 2 }));
  }

  const tipBits = [`Based at ${hotel.name}${hotel.area ? ` · ${hotel.area}` : ''}.`];
  if (hotel.driveWarning) tipBits.unshift(hotel.driveWarning);
  const tips = [...tipBits, ...(day.tips || [])];
  const travelFocus = arrivalPartial || departurePartial;
  return {
    ...day,
    focus: travelFocus ? 'travel' : day.focus,
    blocks,
    items: flattenBlocksToItems(blocks).map(formatBlockEntry),
    tips: tips.slice(0, 4),
    stayName: hotel.name,
    ...(arrivalPartial ? { arrivalPartial: true } : {}),
    ...(departurePartial ? { departurePartial: true } : {}),
  };
}

/**
 * Rebuild / adjust an itinerary around the chosen stay.
 * Mid-trip mornings/afternoons are allocated by weight share (largest-remainder).
 * Occasion softens tone; it does not override the sliders.
 */
export function applyStayAwareItinerary(itinerary, dest, prefs = {}, hotel = null) {
  if (!hotel?.name) {
    const base = finalDedupeItinerary(ensureItineraryBlocks(itinerary || []), dest);
    return scrubItineraryPlaceholders(base, dest).map((d) =>
      reinferDayFocus({
        ...d,
        items: d.blocks ? flattenBlocksToItems(d.blocks).map(formatBlockEntry) : d.items,
      }),
    );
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

  // Prefer resort on beach+beach / beach+outdoors; avoid stealing sightseeing or city slots
  const resortPicks = new Set();
  const stolenCitySlots = [];
  if (resort && resortN > 0) {
    const scoreDay = (s) => {
      let score = 0;
      if (s.morning === 'beach') score += 2;
      if (s.afternoon === 'beach') score += 2;
      if (s.morning === 'outdoors' || s.afternoon === 'outdoors') score += 1;
      if (s.morning === 'hiking' || s.afternoon === 'hiking') score -= 5;
      if (s.morning === 'sightseeing' || s.afternoon === 'sightseeing') score -= 3;
      if (s.morning === 'city' || s.afternoon === 'city') score -= 2;
      return score;
    };
    const pool = [...daySlots].sort((a, b) => scoreDay(b) - scoreDay(a));
    for (const pick of pool) {
      if (resortPicks.size >= resortN) break;
      if (scoreDay(pick) <= 0 && pool.some((p) => !resortPicks.has(p.dayIndex) && scoreDay(p) > 0)) {
        continue;
      }
      resortPicks.add(pick.dayIndex);
      if (pick.morning === 'city' || pick.afternoon === 'city') stolenCitySlots.push(pick.dayIndex);
    }
    if (!resortPicks.size && pool[0]) {
      resortPicks.add(pool[0].dayIndex);
      if (pool[0].morning === 'city' || pool[0].afternoon === 'city') stolenCitySlots.push(pool[0].dayIndex);
    }
  }

  const foodUsed = { value: false };
  const w = normalizeWeights(prefs.weights || {});
  const sightScore = (w.sightseeing || 0) + (w.city || 0) * 0.5;
  const wantAnchors = Boolean(destAnchorPack(dest)) && sightScore >= 12;
  const slotByDay = new Map(daySlots.map((s) => [s.dayIndex, s]));
  // Dockyard/Shirley day: prefer hike+sightseeing English Harbour pairing, else any sightseeing slot
  const anchorIdx = wantAnchors
    ? daySlots.find(
        (s) =>
          !resortPicks.has(s.dayIndex) &&
          ((s.morning === 'hiking' && (s.afternoon === 'sightseeing' || s.afternoon === 'city')) ||
            (s.morning === 'sightseeing' && (s.afternoon === 'hiking' || s.afternoon === 'backpacking')) ||
            (s.morning === 'sightseeing' && s.afternoon === 'sightseeing')),
      )?.dayIndex ??
      daySlots.find(
        (s) =>
          !resortPicks.has(s.dayIndex) &&
          (s.morning === 'sightseeing' ||
            s.afternoon === 'sightseeing' ||
            s.morning === 'city' ||
            s.afternoon === 'city'),
      )?.dayIndex ??
      -1
    : -1;

  // City evening on a non-resort mid day when city ≥12% (or city slot was swallowed by resort).
  // Prefer a non-anchor day so English Harbour can keep the Shirley sunset.
  const cityEveningIdx =
    (w.city || 0) >= 12
      ? daySlots.find(
          (s) =>
            !resortPicks.has(s.dayIndex) &&
            s.dayIndex !== anchorIdx &&
            (s.morning === 'city' ||
              s.afternoon === 'city' ||
              s.afternoon === 'sightseeing' ||
              stolenCitySlots.length > 0),
        )?.dayIndex ??
        daySlots.find(
          (s) =>
            !resortPicks.has(s.dayIndex) &&
            s.dayIndex !== anchorIdx &&
            (s.morning === 'sightseeing' || s.afternoon === 'sightseeing' || s.afternoon === 'outdoors'),
        )?.dayIndex ??
        daySlots.find((s) => !resortPicks.has(s.dayIndex) && s.dayIndex !== anchorIdx)?.dayIndex ??
        daySlots.find((s) => !resortPicks.has(s.dayIndex))?.dayIndex ??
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
      // Keep mixed days mixed — do not collapse sightseeing+hiking into hiking-only
      const primary =
        slots.morning === slots.afternoon
          ? slots.morning
          : slots.morning === 'sightseeing' || slots.afternoon === 'sightseeing'
            ? 'sightseeing'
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
        preferCityEvening: i === cityEveningIdx,
      });
    }

    return lightHotelTouchBlocks({ ...day, day: i + 1 }, hotel, pack, { foodUsed, dest });
  });

  out = ensureDestinationAnchors(out, dest, hotel, pack, prefs);

  out = out.map((d, i) => ({ ...d, day: i + 1 }));
  out = ensureItineraryBlocks(out, { nights: prefs.nights });
  out = finalDedupeItinerary(out, dest, { thresholdM: 300 });
  out = scrubItineraryPlaceholders(out, dest);
  // Re-flatten items after dedupe; re-infer focus when scrub added beach/sights.
  return out.map((d) => {
    const items = d.blocks ? flattenBlocksToItems(d.blocks).map(formatBlockEntry) : d.items;
    return reinferDayFocus({ ...d, items });
  });
}

/** Drop generic filler from every block; refill from explore pool when needed. */
export function scrubItineraryPlaceholders(itinerary, dest) {
  const pool = explorePoolNames(dest);
  let poolIdx = 0;
  const globalUsed = new Set();
  const nextPoi = (used) => {
    while (poolIdx < pool.length) {
      const n = pool[poolIdx++];
      const key = placeCanonicalKey(n) || n.toLowerCase();
      const aliasUsed = [...globalUsed, ...used].some(
        (u) => u === key || placesAreSame(u, n) || placesAreSame(u, key),
      );
      if (!used.has(key) && !globalUsed.has(key) && !aliasUsed) return n;
    }
    return null;
  };
  const alreadyPlaced = (n) => {
    const bare = stripItemLabel(n);
    if (!bare) return false;
    const key = placeCanonicalKey(bare) || bare.toLowerCase();
    if (globalUsed.has(key) || globalUsed.has(bare.toLowerCase())) return true;
    for (const u of globalUsed) {
      if (placesAreSame(u, bare) || placesAreSame(u, key)) return true;
    }
    return false;
  };
  const remember = (text) => {
    const bare = stripItemLabel(text);
    const key = placeCanonicalKey(bare) || bare.toLowerCase();
    if (key) globalUsed.add(key);
    if (bare) globalUsed.add(bare.toLowerCase());
    // Also remember bare trail names inside Full day: labels
    const full = String(text || '').match(/^Full day:\s*([^(]+)/i);
    if (full?.[1]) {
      const fk = placeCanonicalKey(full[1].trim()) || full[1].trim().toLowerCase();
      globalUsed.add(fk);
      globalUsed.add(full[1].trim().toLowerCase());
    }
  };
  return (itinerary || []).map((day, i) => {
    const departure = i === (itinerary?.length || 0) - 1 && (itinerary?.length || 0) >= 2;
    const used = new Set();
    const scrubList = (list) => {
      const out = [];
      for (const raw of list || []) {
        const entry = typeof raw === 'string' ? blockEntry(raw) : { ...raw };
        const text = entry.text || '';
        if (isPlaceholderItem(text, { destName: dest?.name, allowDepartPackUp: departure })) {
          const repl = nextPoi(used);
          if (repl) {
            used.add(repl.toLowerCase());
            remember(repl);
            out.push(blockEntry(repl, { durationHours: entry.durationHours || 2 }));
          }
          continue;
        }
        used.add(placeCanonicalKey(stripItemLabel(text)) || stripItemLabel(text).toLowerCase());
        remember(text);
        out.push(entry);
      }
      return out;
    };
    const blocks = day.blocks
      ? {
          morning: scrubList(day.blocks.morning),
          afternoon: scrubList(day.blocks.afternoon),
          evening: scrubList(day.blocks.evening),
        }
      : day.blocks;
    const morningText = String(blocks?.morning?.[0]?.text || blocks?.morning?.[0] || '');
    const isFullDayMorning = /\bfull day:/i.test(morningText);
    // Mid-day afternoons must not stay empty after dedupe strips a reused POI —
    // except full-day hike mornings, which intentionally own the whole day once.
    if (
      blocks &&
      !departure &&
      day.pacing !== 'travel' &&
      !isFullDayMorning &&
      !(blocks.afternoon || []).length
    ) {
      const morningBare = stripItemLabel(morningText);
      const stayAnchor = day.stayName ? { name: day.stayName } : morningBare || dest;
      let repl = nextPoi(used);
      while (
        repl &&
        (placesAreSame(repl, morningBare) ||
          isScenicDriveName(repl) ||
          isDestHikeName(dest, repl) ||
          isPlaceholderItem(repl, { destName: dest?.name }) ||
          !placesNearAnchor(dest, repl, stayAnchor, SAME_AREA_MAX_MI))
      ) {
        repl = nextPoi(used);
      }
      // Park companions when the explore pool is exhausted or every leftover is a hike.
      if (!repl) {
        const parkCompanions = /\bbig bend\b/i.test(dest?.name || '')
          ? [
              'Casa Grande viewpoint',
              'Window View Trail',
              'Balanced Rock',
              'Chisos Basin amphitheater',
              'Santa Elena Canyon overlook',
              'Hot Springs historic area',
            ]
          : /\bglacier\b/i.test(dest?.name || '')
            ? [
                'Many Glacier Hotel lakeshore',
                'Swiftcurrent Lake shoreline stroll',
                'Hidden Lake Overlook',
                'Trail of the Cedars',
              ]
            : [];
        repl =
          parkCompanions.find((n) => {
            if (!n || placesAreSame(n, morningBare)) return false;
            if (alreadyPlaced(n) || used.has(placeCanonicalKey(n) || n.toLowerCase())) return false;
            if (isDestHikeName(dest, n) && !/view trail|overlook|shoreline|lakeshore/i.test(n)) {
              return false;
            }
            return true;
          }) || null;
      }
      if (repl) {
        used.add(repl.toLowerCase());
        remember(repl);
        blocks.afternoon = [blockEntry(repl, { durationHours: 2 })];
      }
    }
    // Mid-day mornings must not stay empty after scrub (except arrival travel days).
    if (
      blocks &&
      !departure &&
      day.pacing !== 'travel' &&
      !(blocks.morning || []).length
    ) {
      let repl = nextPoi(used);
      while (
        repl &&
        (isScenicDriveName(repl) ||
          isPlaceholderItem(repl, { destName: dest?.name }) ||
          alreadyPlaced(repl))
      ) {
        repl = nextPoi(used);
      }
      if (repl) {
        used.add(repl.toLowerCase());
        remember(repl);
        blocks.morning = [blockEntry(repl, { durationHours: 2.5 })];
      }
    }
    // Non-departure evenings must not stay empty.
    // Stay dinners may repeat; sunset / stargaze spots stay globally unique (no Sotol×3).
    // Never refill evenings with marquee hikes (Half Dome / Clouds Rest / etc.).
    if (blocks && !departure && !(blocks.evening || []).length) {
      const stayDinner = (n) => /\bdinner at\b/i.test(String(n || ''));
      const sunsetish = (n) =>
        /\b(sunset|stargaz|night-?sky|sotol vista)\b/i.test(String(n || '')) &&
        !/\bsunset and dinner vibe at\b/i.test(String(n || ''));
      const okEvening = (n) => {
        if (!n || isPlaceholderItem(n, { destName: dest?.name })) return false;
        if (isDestHikeName(dest, n) || isTrailStopName(n)) return false;
        if (isScenicDriveName(n)) return false;
        return true;
      };
      const eveIdeas = parkEveningIdeas(dest, day.stayName ? { name: day.stayName } : null, {
        restaurants: [],
        amenities: [],
      }).filter((n) => {
        if (!okEvening(n) && !stayDinner(n)) return false;
        if (stayDinner(n)) return true;
        if (alreadyPlaced(n)) return false;
        return true;
      });
      let repl = eveIdeas[0] || null;
      if (!repl) {
        repl = nextPoi(used);
        while (repl && !okEvening(repl)) repl = nextPoi(used);
      }
      if (!repl) {
        const stayName = day.stayName || dest?.defaultHotel?.name;
        repl = stayName ? `Dinner at ${stayName}` : 'Easy evening near the lodge';
      }
      if (repl) {
        remember(repl);
        blocks.evening = [blockEntry(repl, { durationHours: 1.5 })];
      }
    }
    return {
      ...day,
      blocks,
      items: blocks ? flattenBlocksToItems(blocks).map(formatBlockEntry) : scrubDaytimeList(day.items, dest, { allowDepartPackUp: departure }),
    };
  });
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
