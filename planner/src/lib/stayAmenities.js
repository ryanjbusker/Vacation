/**
 * Stay amenities + stay-aware itinerary shaping.
 * Curated resorts get real amenity lists; others get a generic fallback
 * (production can layer AI on top via enrichStayAmenities).
 */

import { driveHaversineMi } from './drive.js';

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
 * Scales with occasion, beach weight, and optional UI balance.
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

  let n = 0;
  if (occasion === 'honeymoon' && beach >= 25) n = Math.max(2, Math.ceil(mid * 0.5));
  else if (occasion === 'honeymoon') n = Math.max(1, Math.round(mid * 0.4));
  else if (beach >= 40) n = Math.max(2, Math.ceil(mid * 0.5));
  else if (beach >= 25) n = Math.max(1, Math.round(mid * 0.4));
  else if (beach >= 15) n = Math.max(1, Math.round(mid * 0.25));
  else n = mid >= 3 ? 1 : 0;

  if (resortBalance === 'more_resort') n = Math.min(mid, n + 1);
  if (resortBalance === 'more_explore') n = Math.max(0, n - 1);

  // Honeymoon + high beach: never drop below 2 when mid days allow
  if (occasion === 'honeymoon' && beach >= 30 && mid >= 2) n = Math.max(2, n);

  return Math.min(mid, n);
}

function amenityItems(pack, { count = 4, used = new Set() } = {}) {
  const out = [];
  for (const a of pack.amenities || []) {
    if (out.length >= count) break;
    if (used.has(a.id)) continue;
    used.add(a.id);
    out.push(a.label);
  }
  return out;
}

function nearbyExcursionIdeas(dest, hotel, { limit = 3, used = new Set() } = {}) {
  const origin = {
    lat: hotel?.lat ?? dest?.lat,
    lon: hotel?.lon ?? dest?.lon,
  };
  const candidates = [];
  const push = (name, kind) => {
    if (!name || used.has(name.toLowerCase())) return;
    const pt = dest.placePoints?.[name] || dest.attractionMeta?.[name];
    const lat = pt?.lat ?? null;
    const lon = pt?.lon ?? null;
    let mi = null;
    if (origin.lat != null && lat != null) {
      mi = driveHaversineMi(origin, { lat, lon });
    }
    candidates.push({ name, kind, mi: mi ?? 999 });
  };

  for (const [name, p] of Object.entries(dest.attractionMeta || {})) {
    push(name, p.kind || p.category || 'sight');
  }
  for (const key of ['beach', 'sightseeing', 'outdoors', 'city']) {
    for (const name of dest.itineraryIdeas?.[key] || []) push(name, key);
  }
  for (const name of dest.highlights || []) push(name, 'sight');

  candidates.sort((a, b) => a.mi - b.mi);
  const out = [];
  for (const c of candidates) {
    if (out.length >= limit) break;
    // Prefer beaches/sights near the resort; skip pure food/nightlife for excursions
    if (/food|nightlife/.test(String(c.kind))) continue;
    used.add(c.name.toLowerCase());
    const drive =
      c.mi != null && c.mi < 900
        ? ` (~${c.mi < 10 ? c.mi.toFixed(1) : Math.round(c.mi)} mi from ${hotel?.name || 'your stay'})`
        : ` (from ${hotel?.name || 'your stay'})`;
    out.push(`${c.name}${drive}`);
  }
  return out;
}

function buildResortDay({ dayNum, totalDays, hotel, pack, usedAmenities, dest }) {
  const items = amenityItems(pack, { count: 4, used: usedAmenities });
  if (pack.allInclusiveTypical || hotel?.allInclusive) {
    items.push(`All meals at ${hotel.name} (included in your stay)`);
  } else if (pack.restaurants?.[0]) {
    items.push(`Dinner at ${pack.restaurants[0]}`);
  }
  const tips = [
    `Base the day at ${hotel.name}${hotel.area ? ` (${hotel.area})` : ''}.`,
    hotel?.allInclusive || pack.allInclusiveTypical
      ? 'All-inclusive: meals and many activities are on property — food cost stays $0.'
      : 'Keep an open afternoon for pool or spa time.',
  ];
  if (pack.sourceUrl) tips.push(`Amenities based on public resort info.`);

  return {
    day: dayNum,
    title: dayNum === 1 ? `Arrive & settle at ${hotel.name}` : `Resort day at ${hotel.name}`,
    focus: 'resort',
    items: items.slice(0, 5),
    route: null,
    segment: null,
    routeMeta: null,
    tips: tips.slice(0, 4),
    pacing: 'relax',
    resortDay: true,
    stayName: hotel.name,
  };
}

function lightHotelTouch(day, hotel, pack, { foodUsed = { value: false } } = {}) {
  if (!hotel?.name || day.resortDay) return day;
  const tips = [...(day.tips || [])];
  const items = [...(day.items || [])];
  const foodTouch = (pack.amenities || []).find((a) => a.category === 'food');
  const relaxTouch = (pack.amenities || []).find((a) => a.category === 'relax' || a.category === 'nightlife');
  // One signature dinner across the trip; other days get a lighter evening touch.
  if (!foodUsed.value && foodTouch && items.length < 5 && day.pacing !== 'travel') {
    items.push(foodTouch.label);
    foodUsed.value = true;
  } else if (relaxTouch && items.length < 5 && day.day === 1) {
    items.push(relaxTouch.label);
  }
  tips.unshift(`Start from ${hotel.name}${hotel.area ? ` · ${hotel.area}` : ''}.`);
  return {
    ...day,
    items: items.slice(0, 5),
    tips: tips.slice(0, 4),
    stayName: hotel.name,
  };
}

function enrichExcursionDay(day, dest, hotel, pack, usedNames) {
  if (day.resortDay || day.segment) return day;
  const originLabel = hotel?.name || 'your stay';
  const items = [];
  // Keep some existing items but annotate with drive-from-hotel when we replace/add nearby
  const nearby = nearbyExcursionIdeas(dest, hotel, { limit: 3, used: usedNames });
  if (nearby.length) {
    items.push(...nearby);
    // Keep one original item if useful
    for (const it of day.items || []) {
      if (items.length >= 4) break;
      const bare = String(it).replace(/\s*\(~?[\d.]+ mi.*$/, '');
      if (usedNames.has(bare.toLowerCase())) continue;
      if (/^resort day|all meals/i.test(it)) continue;
      items.push(it);
    }
  } else {
    items.push(...(day.items || []));
  }
  const tips = [
    `Excursions run from ${originLabel} — closer sights first.`,
    ...(day.tips || []).filter((t) => !/start from/i.test(t)),
  ];
  let focus = day.focus;
  const blob = items.join(' ').toLowerCase();
  if (/\b(beach|snorkel|resort|spa|relax)\b/.test(blob)) focus = day.focus === 'resort' ? 'resort' : 'beach';
  else if (/\b(trail|hike)\b/.test(blob)) focus = 'hiking';
  else if (/\b(fort|dockyard|museum)\b/.test(blob)) focus = 'sightseeing';

  return {
    ...day,
    items: items.slice(0, 5),
    tips: tips.slice(0, 4),
    stayName: hotel.name,
    focus,
  };
}

/**
 * Rebuild / adjust an itinerary around the chosen stay.
 */
export function applyStayAwareItinerary(itinerary, dest, prefs = {}, hotel = null) {
  if (!hotel?.name) {
    return itinerary;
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
  let out = (itinerary || []).map((d) => ({ ...d, items: [...(d.items || [])], tips: [...(d.tips || [])] }));

  if (resort && resortN > 0) {
    // Pick mid-trip indices (avoid first/last when possible)
    const candidates = [];
    for (let i = 0; i < out.length; i++) {
      const dayNum = i + 1;
      if (out.length >= 3 && (dayNum === 1 || dayNum === out.length)) continue;
      candidates.push(i);
    }
    if (!candidates.length) {
      for (let i = 0; i < out.length; i++) candidates.push(i);
    }
    // Spread resort days across candidates
    const picks = [];
    const step = candidates.length / resortN;
    for (let r = 0; r < resortN; r++) {
      const idx = candidates[Math.min(candidates.length - 1, Math.floor(r * step + step / 2))];
      if (!picks.includes(idx)) picks.push(idx);
    }
    while (picks.length < resortN && picks.length < candidates.length) {
      const next = candidates.find((c) => !picks.includes(c));
      if (next == null) break;
      picks.push(next);
    }

    for (const idx of picks) {
      out[idx] = buildResortDay({
        dayNum: idx + 1,
        totalDays: out.length,
        hotel,
        pack,
        usedAmenities,
        dest,
      });
    }

    // Arrival day: light resort settle if not already a resort day
    if (out[0] && !out[0].resortDay) {
      const settle = amenityItems(pack, { count: 2, used: usedAmenities });
      out[0] = {
        ...out[0],
        items: [
          `Check in at ${hotel.name}`,
          ...settle,
          ...(out[0].items || []).filter((x) => !/check in/i.test(x)).slice(0, 2),
        ].slice(0, 5),
        tips: [
          `Settle at ${hotel.name}${hotel.area ? ` (${hotel.area})` : ''}.`,
          ...(out[0].tips || []),
        ].slice(0, 4),
        stayName: hotel.name,
      };
    }
  }

  const foodUsed = { value: false };
  out = out.map((day) => {
    if (day.resortDay) return day;
    if (resort) return enrichExcursionDay(day, dest, hotel, pack, usedNames);
    return lightHotelTouch(day, hotel, pack, { foodUsed });
  });

  return out.map((d, i) => ({ ...d, day: i + 1 }));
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

export { foldStayName };
