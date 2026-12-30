/**
 * Budget-aware lodging: market nightly ranges, stay options, and cost helpers.
 * Higher trip budgets select nicer hotels — not just a bigger number.
 */

import { driveHaversineMi } from './drive.js';

export const LODGING_TIERS = ['budget', 'mid', 'luxury'];

/** Destination market profiles with realistic nightly USD ranges. */
export const LODGING_MARKETS = {
  caribbean_resort: {
    id: 'caribbean_resort',
    label: 'Caribbean resort',
    allInclusiveCommon: true,
    budget: { min: 160, max: 280, typical: 210 },
    mid: { min: 320, max: 650, typical: 450 },
    luxury: { min: 850, max: 2800, typical: 1400 },
    foodDaily: { budget: 55, mid: 75, luxury: 0 }, // luxury often all-inclusive
  },
  beach_intl: {
    id: 'beach_intl',
    label: 'Beach destination',
    allInclusiveCommon: false,
    budget: { min: 120, max: 220, typical: 160 },
    mid: { min: 240, max: 420, typical: 320 },
    luxury: { min: 500, max: 1100, typical: 750 },
    foodDaily: { budget: 50, mid: 70, luxury: 95 },
  },
  us_park: {
    id: 'us_park',
    label: 'US national park gateway',
    allInclusiveCommon: false,
    budget: { min: 110, max: 180, typical: 140 },
    mid: { min: 190, max: 320, typical: 250 },
    luxury: { min: 350, max: 650, typical: 480 },
    foodDaily: { budget: 45, mid: 60, luxury: 90 },
  },
  us_city: {
    id: 'us_city',
    label: 'US city',
    allInclusiveCommon: false,
    budget: { min: 130, max: 210, typical: 165 },
    mid: { min: 230, max: 400, typical: 300 },
    luxury: { min: 420, max: 850, typical: 550 },
    foodDaily: { budget: 55, mid: 80, luxury: 120 },
  },
  intl_city: {
    id: 'intl_city',
    label: 'International city',
    allInclusiveCommon: false,
    budget: { min: 90, max: 170, typical: 130 },
    mid: { min: 180, max: 340, typical: 250 },
    luxury: { min: 380, max: 900, typical: 520 },
    foodDaily: { budget: 40, mid: 65, luxury: 110 },
  },
  heritage_town: {
    id: 'heritage_town',
    label: 'Heritage town',
    allInclusiveCommon: false,
    budget: { min: 70, max: 140, typical: 100 },
    mid: { min: 140, max: 260, typical: 190 },
    luxury: { min: 280, max: 520, typical: 360 },
    foodDaily: { budget: 35, mid: 55, luxury: 85 },
  },
};

/**
 * Notable stay catalogs keyed by place-matching regex.
 * General destinations — not a single-island hardcode.
 */
export const NOTABLE_STAYS = [
  {
    match: /\bantigua\b(?![^\n]{0,40}\bguatemala\b)|\bbarbuda\b/i,
    market: 'caribbean_resort',
    hotels: [
      {
        name: 'Jumby Bay Island',
        area: 'Jumby Bay (private island)',
        tier: 'luxury',
        nightlyMin: 1800,
        nightlyMax: 2600,
        allInclusive: true,
        description: 'Ultra-luxury private-island all-inclusive — suites and villas off the north coast.',
        lat: 17.16,
        lon: -61.75,
      },
      {
        name: 'Hermitage Bay',
        area: 'Hermitage Bay / Five Islands',
        tier: 'luxury',
        nightlyMin: 1200,
        nightlyMax: 2200,
        allInclusive: true,
        description: 'Intimate all-inclusive boutique cottages on a west-coast bay.',
        lat: 17.1,
        lon: -61.88,
      },
      {
        name: 'Galley Bay Resort & Spa',
        area: 'Five Islands / Galley Bay',
        tier: 'luxury',
        nightlyMin: 1100,
        nightlyMax: 1600,
        allInclusive: true,
        description: 'Adults-only all-inclusive on Galley Bay — package rates often ~$1,200+/night.',
        lat: 17.1167,
        lon: -61.89,
      },
      {
        name: 'Curtain Bluff',
        area: 'Old Road / south coast',
        tier: 'luxury',
        nightlyMin: 900,
        nightlyMax: 1500,
        allInclusive: true,
        description: 'Classic all-inclusive bluff resort with two beaches.',
        lat: 17.033,
        lon: -61.833,
      },
      {
        name: 'Carlisle Bay',
        area: 'Carlisle Bay',
        tier: 'luxury',
        nightlyMin: 800,
        nightlyMax: 1400,
        allInclusive: false,
        description: 'Contemporary luxury resort on a sheltered bay.',
        lat: 17.005,
        lon: -61.82,
      },
      {
        name: 'Hammock Cove',
        area: 'Devil’s Bridge / east coast',
        tier: 'luxury',
        nightlyMin: 900,
        nightlyMax: 1600,
        allInclusive: true,
        description: 'Adults-only all-suite resort near Devil’s Bridge.',
        lat: 17.1,
        lon: -61.68,
      },
      {
        name: 'Blue Waters Resort & Spa',
        area: 'Soldier’s Bay / north coast',
        tier: 'luxury',
        nightlyMin: 450,
        nightlyMax: 900,
        allInclusive: false,
        description: 'Full-service north-coast resort with spa and multiple beaches.',
        lat: 17.17,
        lon: -61.825,
      },
      {
        name: 'Cocobay Resort',
        area: 'Valley Church / southwest',
        tier: 'mid',
        nightlyMin: 380,
        nightlyMax: 650,
        allInclusive: false,
        description: 'Adults-only hillside resort above Valley Church Beach.',
        lat: 17.055,
        lon: -61.89,
      },
      {
        name: 'Sugar Ridge',
        area: 'Jolly Harbour',
        tier: 'mid',
        nightlyMin: 320,
        nightlyMax: 580,
        allInclusive: false,
        description: 'Contemporary boutique near Jolly Harbour with hilltop pool views.',
        lat: 17.07,
        lon: -61.88,
      },
      {
        name: 'Siboney Beach Club',
        area: 'Dickenson Bay',
        tier: 'mid',
        nightlyMin: 280,
        nightlyMax: 450,
        allInclusive: false,
        description: 'Small beachfront boutique on popular Dickenson Bay.',
        lat: 17.16,
        lon: -61.845,
      },
      {
        name: 'Catamaran Hotel',
        area: 'Falmouth Harbour',
        tier: 'mid',
        nightlyMin: 260,
        nightlyMax: 420,
        allInclusive: false,
        description: 'Harbour-front rooms near Nelson’s Dockyard.',
        lat: 17.015,
        lon: -61.78,
      },
      {
        name: 'Ocean Inn',
        area: 'English Harbour',
        tier: 'budget',
        nightlyMin: 150,
        nightlyMax: 240,
        allInclusive: false,
        description: 'Simple inn near the Dockyard and south-coast sailing scene.',
        lat: 17.01,
        lon: -61.765,
      },
    ],
  },
  {
    match: /\bbig bend\b/i,
    market: 'us_park',
    hotels: [
      {
        name: 'Chisos Mountains Lodge',
        area: 'Chisos Basin (in-park)',
        tier: 'mid',
        nightlyMin: 180,
        nightlyMax: 280,
        description: 'Only lodging inside the park — book early for basin views.',
        lat: 29.27,
        lon: -103.3,
      },
      {
        name: 'Gage Hotel',
        area: 'Marathon',
        tier: 'luxury',
        nightlyMin: 280,
        nightlyMax: 520,
        description: 'Historic West Texas hotel ~90 minutes from the park entrance.',
        lat: 30.207,
        lon: -103.245,
      },
      {
        name: 'Hotel El Paso',
        area: 'Marathon',
        tier: 'mid',
        nightlyMin: 160,
        nightlyMax: 260,
        description: 'Renovated small hotel in Marathon gateway town.',
        lat: 30.208,
        lon: -103.244,
      },
      {
        name: 'Big Bend Resort & Adventures',
        area: 'Study Butte / Terlingua',
        tier: 'budget',
        nightlyMin: 110,
        nightlyMax: 180,
        description: 'Motel-style rooms near the west entrance.',
        lat: 29.325,
        lon: -103.53,
      },
    ],
  },
  {
    match: /\bkyoto\b/i,
    market: 'intl_city',
    hotels: [
      {
        name: 'Hotel Granvia Kyoto',
        area: 'Kyoto Station',
        tier: 'mid',
        nightlyMin: 200,
        nightlyMax: 360,
        description: 'Large full-service hotel above Kyoto Station — easy rail access.',
        lat: 34.985,
        lon: 135.758,
      },
      {
        name: 'The Ritz-Carlton Kyoto',
        area: 'Kamogawa / Nakagyo',
        tier: 'luxury',
        nightlyMin: 700,
        nightlyMax: 1400,
        description: 'Riverfront luxury with kaiseki dining.',
        lat: 35.014,
        lon: 135.771,
      },
      {
        name: 'Piece Hostel Kyoto',
        area: 'Near Kyoto Station',
        tier: 'budget',
        nightlyMin: 45,
        nightlyMax: 90,
        description: 'Clean modern hostel / private rooms for budget stays.',
        lat: 34.987,
        lon: 135.76,
      },
      {
        name: 'Hiiragiya Ryokan',
        area: 'Central Kyoto',
        tier: 'luxury',
        nightlyMin: 600,
        nightlyMax: 1200,
        description: 'Historic luxury ryokan (often includes dinner).',
        lat: 35.007,
        lon: 135.771,
        allInclusive: false,
      },
    ],
  },
  {
    match: /\byosemite\b/i,
    market: 'us_park',
    hotels: [
      {
        name: 'The Ahwahnee',
        area: 'Yosemite Valley',
        tier: 'luxury',
        nightlyMin: 500,
        nightlyMax: 900,
        description: 'Iconic stone-and-timber lodge in the Valley.',
        lat: 37.746,
        lon: -119.574,
      },
      {
        name: 'Yosemite Valley Lodge',
        area: 'Yosemite Valley',
        tier: 'mid',
        nightlyMin: 220,
        nightlyMax: 380,
        description: 'Central Valley lodging near Yosemite Falls.',
        lat: 37.746,
        lon: -119.597,
      },
      {
        name: 'Curry Village',
        area: 'Yosemite Valley',
        tier: 'budget',
        nightlyMin: 140,
        nightlyMax: 220,
        description: 'Cabins and tent cabins — classic budget Valley stay.',
        lat: 37.738,
        lon: -119.572,
      },
    ],
  },
  {
    match: /\bglacier national\b|\bmany glacier\b/i,
    market: 'us_park',
    hotels: [
      {
        name: 'Many Glacier Hotel',
        area: 'Many Glacier',
        tier: 'luxury',
        nightlyMin: 280,
        nightlyMax: 480,
        description: 'Historic Swiss-chalet lodge on Swiftcurrent Lake.',
        lat: 48.797,
        lon: -113.655,
      },
      {
        name: 'Lake McDonald Lodge',
        area: 'Lake McDonald',
        tier: 'mid',
        nightlyMin: 200,
        nightlyMax: 360,
        description: 'Classic lodge on the Going-to-the-Sun west side.',
        lat: 48.617,
        lon: -113.88,
      },
      {
        name: 'Apgar Village Lodge',
        area: 'Apgar / West Glacier',
        tier: 'budget',
        nightlyMin: 130,
        nightlyMax: 220,
        description: 'Cabins and motel rooms near the west entrance.',
        lat: 48.528,
        lon: -113.99,
      },
    ],
  },
  {
    match: /\bantigua guatemala\b|\bguatemala\b.*\bantigua\b/i,
    market: 'heritage_town',
    hotels: [
      {
        name: 'Hotel Museo Casa Santo Domingo',
        area: 'Centro Histórico',
        tier: 'luxury',
        nightlyMin: 280,
        nightlyMax: 480,
        description: 'Luxury hotel in a restored Dominican monastery.',
        lat: 14.558,
        lon: -90.731,
      },
      {
        name: 'Hotel Posada de Don Rodrigo',
        area: 'Centro Histórico',
        tier: 'mid',
        nightlyMin: 140,
        nightlyMax: 240,
        description: 'Colonial courtyard hotel near the Arch.',
        lat: 14.557,
        lon: -90.734,
      },
      {
        name: 'Tropicana Hostel',
        area: 'Centro',
        tier: 'budget',
        nightlyMin: 25,
        nightlyMax: 70,
        description: 'Popular budget hostel with private rooms available.',
        lat: 14.556,
        lon: -90.733,
      },
    ],
  },
];

export function destinationBlob(dest = {}) {
  return `${dest.name || ''} ${dest.region || ''} ${dest.country || ''} ${dest.kind || ''} ${dest.extract || ''}`;
}

export function inferLodgingMarket(dest = {}) {
  const blob = destinationBlob(dest).toLowerCase();
  for (const entry of NOTABLE_STAYS) {
    if (entry.match.test(blob) && entry.market) return LODGING_MARKETS[entry.market];
  }
  if (
    /\b(antigua and barbuda|barbuda|barbados|jamaica|bahamas|caribbean|st\.?\s*lucia|aruba|curaçao|curacao|maldives|fiji)\b/.test(
      blob,
    ) ||
    (/\bantigua\b/.test(blob) && !/\bguatemala\b/.test(blob))
  ) {
    return LODGING_MARKETS.caribbean_resort;
  }
  if (/\b(beach|coast|seaside|amalfi|bali|phuket|cancun|riviera)\b/.test(blob)) {
    return LODGING_MARKETS.beach_intl;
  }
  if (/\b(national park|state park|wilderness|yosemite|zion|glacier|big bend|smoky)\b/.test(blob) || dest.kind === 'park') {
    return LODGING_MARKETS.us_park;
  }
  if (/\b(guatemala|cusco|machu|siena|dubrovnik|heritage|unesco)\b/.test(blob) || dest.kind === 'heritage') {
    return LODGING_MARKETS.heritage_town;
  }
  if (dest.country === 'US' || dest.country === 'United States') {
    return dest.kind === 'city' ? LODGING_MARKETS.us_city : LODGING_MARKETS.us_park;
  }
  return dest.kind === 'city' ? LODGING_MARKETS.intl_city : LODGING_MARKETS.intl_city;
}

/**
 * Map total trip budget + nights → lodging tier.
 * Caribbean / all-inclusive markets spend a larger share on lodging.
 */
export function lodgingTierFromBudget(budget, nights = 4, market = LODGING_MARKETS.us_city) {
  const n = Math.max(1, Number(nights) || 1);
  const b = Math.max(0, Number(budget) || 0);
  const lodgingShare = market.allInclusiveCommon ? 0.55 : 0.45;
  const lodgingCapacity = (b * lodgingShare) / n;
  // Require near the luxury floor before promoting — avoids $2.5–3k trips landing in luxury.
  if (lodgingCapacity >= market.luxury.min * 0.9) return 'luxury';
  if (lodgingCapacity >= market.mid.min * 0.65) return 'mid';
  return 'budget';
}

export function nightlyForTier(market, tier = 'mid') {
  const t = LODGING_TIERS.includes(tier) ? tier : 'mid';
  const range = market[t] || market.mid;
  return {
    nightly: range.typical,
    nightlyMin: range.min,
    nightlyMax: range.max,
    tier: t,
    allInclusiveCommon: Boolean(market.allInclusiveCommon && t === 'luxury'),
  };
}

export function foodDailyForTier(market, tier = 'mid', { allInclusive = false } = {}) {
  if (allInclusive) return 0;
  return market.foodDaily?.[tier] ?? market.foodDaily?.mid ?? 60;
}

/**
 * Apply market + budget to a destination’s cost fields (without hotels).
 */
export function applyLodgingRates(dest, { budget = 2500, nights = 4, tier = null } = {}) {
  const market = inferLodgingMarket(dest);
  const resolvedTier = tier || lodgingTierFromBudget(budget, nights, market);
  const rates = nightlyForTier(market, resolvedTier);
  const allInclusive = Boolean(rates.allInclusiveCommon);
  return {
    ...dest,
    lodgingMarket: market.id,
    lodgingTier: resolvedTier,
    nightlyLodging: rates.nightly,
    nightlyLodgingMin: rates.nightlyMin,
    nightlyLodgingMax: rates.nightlyMax,
    dailyFood: foodDailyForTier(market, resolvedTier, { allInclusive }),
    lodgingAllInclusive: allInclusive,
  };
}

function hotelId(h) {
  return `stay-${String(h.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48)}`;
}

function foldHotelName(n) {
  return String(n || '')
    .toLowerCase()
    .replace(/\b(hotel|resort|spa|inn|lodge|&|and)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

function normalizeHotel(h, market, source = 'catalog') {
  const tier = h.tier || guessHotelTier(h, market);
  const nightlyMin = Number(h.nightlyMin) || market[tier]?.min || market.mid.min;
  const nightlyMax = Number(h.nightlyMax) || market[tier]?.max || market.mid.max;
  const nightly =
    Number(h.nightly) ||
    Math.round((nightlyMin + nightlyMax) / 2) ||
    market.mid.typical;
  return {
    ...h,
    id: h.id || hotelId(h),
    tier,
    nightlyMin,
    nightlyMax,
    nightly,
    allInclusive: Boolean(h.allInclusive),
    source: h.source || source,
  };
}

/**
 * Build stay catalog for a destination (notable + OSM + tier fallbacks).
 * Sorting / default pick for a dollar budget happens in rankStaysForBudget.
 */
export function buildStayOptions(dest, { budget = 2500, nights = 4, osmHotels = [], tier = null } = {}) {
  const market = inferLodgingMarket(dest);
  const resolvedTier = tier || lodgingTierFromBudget(budget, nights, market);
  const blob = destinationBlob(dest);
  const catalog = [];
  for (const entry of NOTABLE_STAYS) {
    if (entry.match.test(blob)) {
      for (const h of entry.hotels) catalog.push({ ...h, source: 'catalog' });
    }
  }
  for (const h of osmHotels || []) {
    if (!h?.name) continue;
    const t = h.tier || guessHotelTier(h, market);
    catalog.push({
      name: h.name,
      area: h.area || h.suburb || dest.name,
      tier: t,
      nightlyMin: h.nightlyMin || market[t].min,
      nightlyMax: h.nightlyMax || market[t].max,
      allInclusive: Boolean(h.allInclusive),
      description: h.description || `${h.name} near ${dest.name}.`,
      lat: h.lat ?? null,
      lon: h.lon ?? null,
      image: h.image || null,
      source: h.source || 'osm',
    });
  }

  // Ensure at least one option per tier from market templates
  for (const t of LODGING_TIERS) {
    if (!catalog.some((h) => h.tier === t)) {
      const range = market[t];
      catalog.push({
        name: `${tierLabel(t)} stay near ${String(dest.name || 'town').split(',')[0]}`,
        area: dest.region || dest.name,
        tier: t,
        nightlyMin: range.min,
        nightlyMax: range.max,
        allInclusive: Boolean(market.allInclusiveCommon && t === 'luxury'),
        description: market.allInclusiveCommon && t === 'luxury'
          ? `Typical luxury / all-inclusive range for this destination ($${range.min}–$${range.max}/night).`
          : `Typical ${t}-tier lodging range ($${range.min}–$${range.max}/night).`,
        lat: dest.lat ?? null,
        lon: dest.lon ?? null,
        source: 'estimate',
      });
    }
  }

  const deduped = [];
  const seen = new Set();
  for (const raw of catalog) {
    const h = normalizeHotel(raw, market, raw.source || 'catalog');
    const key = foldHotelName(h.name);
    if (!key || seen.has(key)) continue;
    const existingIdx = deduped.findIndex((x) => foldHotelName(x.name) === key);
    if (existingIdx >= 0) {
      if (deduped[existingIdx].source === 'osm' && h.source === 'catalog') {
        deduped[existingIdx] = h;
      }
      continue;
    }
    seen.add(key);
    deduped.push(h);
  }

  const sourceRank = (h) => (h.source === 'catalog' ? 0 : h.source === 'osm' ? 1 : 2);
  // Prefer curated properties, then higher nightly (quality ladder) — budget fit re-ranks later.
  deduped.sort((a, b) => {
    if (sourceRank(a) !== sourceRank(b)) return sourceRank(a) - sourceRank(b);
    return hotelQualityScore(b) - hotelQualityScore(a);
  });

  return {
    market: market.id,
    tier: resolvedTier,
    hotels: deduped.slice(0, 12),
  };
}

function tierLabel(t) {
  if (t === 'luxury') return 'Luxury';
  if (t === 'budget') return 'Budget';
  return 'Mid-range';
}

function guessHotelTier(h, market) {
  const blob = `${h.name || ''} ${h.description || ''} ${h.stars || ''}`.toLowerCase();
  if (
    /\b(jumby|hermitage|ritz|four seasons|mandarin|st\.?\s*regis|luxury|all-?inclusive|bluff|cove resort)\b/.test(
      blob,
    ) ||
    /\b(resort|spa)\b/.test(blob)
  ) {
    // "resort" alone is weak — require stars or luxury words for luxury unless named resort brands
    if (/\b(jumby|hermitage|galley bay|curtain bluff|carlisle|hammock|ritz|four seasons)\b/.test(blob)) {
      return 'luxury';
    }
    if (/\b(all-?inclusive|luxury)\b/.test(blob)) return 'luxury';
  }
  if (/\b(hostel|inn|motel|lodge cabin|campground)\b/.test(blob)) return 'budget';
  const stars = Number(h.stars);
  if (stars >= 4.5) return 'luxury';
  if (stars && stars <= 2.5) return 'budget';
  return 'mid';
}

export function hotelQualityScore(h) {
  const tierRank = { luxury: 3, mid: 2, budget: 1 };
  return (tierRank[h?.tier] || 2) * 10000 + (Number(h?.nightly) || 0);
}

/** Prefer in-park / gateway stays over far luxury towns for park trips. */
export function parkStayProximityScore(hotel, dest) {
  if (!hotel) return 0;
  const blob = `${hotel.name || ''} ${hotel.area || ''} ${hotel.description || ''}`;
  if (/\bin-park|chisos basin|many glacier|lake mcdonald|apgar|yosemite valley|zion canyon\b/i.test(blob)) {
    return 12000;
  }
  if (/\bterlingua|lajitas|study butte|west glacier|st\.?\s*mary|springdale|tusayan\b/i.test(blob)) {
    return 6000;
  }
  if (/\bmarathon\b/i.test(blob)) return -9000;
  if (hotel.lat != null && dest?.lat != null) {
    const mi = driveHaversineMi(hotel, dest);
    if (mi != null) {
      if (mi <= 15) return 10000;
      if (mi <= 30) return 4000;
      if (mi > 50) return -12000;
    }
  }
  return 0;
}

/** Human drive warning when stay is far from the destination center. */
export function stayDriveWarning(hotel, dest) {
  if (!hotel) return null;
  if (hotel.lat == null || dest?.lat == null) {
    if (/\bmarathon\b/i.test(`${hotel?.area || ''} ${hotel?.description || ''}`)) {
      return 'About 1 h 15 min from the park each way';
    }
    return null;
  }
  const mi = driveHaversineMi(hotel, dest);
  if (mi == null || mi <= 30) return null;
  const minutes = Math.round((mi / 50) * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const label = h > 0 ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
  return `About ${label} from the park each way`;
}

/** Lodging $/night the budget can support after non-lodging costs. */
export function lodgingAllowanceFromBudget(budget, nights, nonLodging = 0) {
  const n = Math.max(1, Number(nights) || 1);
  const b = Math.max(0, Number(budget) || 0);
  return Math.max(0, (b - Math.max(0, Number(nonLodging) || 0)) / n);
}

/**
 * Budget is a TARGET: pick the nicest stay whose trip total is closest without exceeding.
 * Aims for within ~10% of budget; if the market tops out lower, pick the top option.
 *
 * @param {Array} scored  [{ hotel, tripTotal, ... }]
 */
export function pickBudgetTargetStay(scored, { budget, nearPct = 0.1, dest = null } = {}) {
  const b = Math.max(0, Number(budget) || 0);
  const list = (scored || []).filter((s) => s?.hotel && Number.isFinite(Number(s.tripTotal)));
  if (!list.length) return null;
  const parkish =
    dest &&
    (dest.kind === 'park' ||
      /national park|us_park/i.test(`${dest.kind || ''} ${dest.lodgingMarket || ''} ${dest.name || ''}`));
  if (b <= 0) {
    const top = [...list].sort((a, c) => {
      if (parkish) {
        const prox = parkStayProximityScore(c.hotel, dest) - parkStayProximityScore(a.hotel, dest);
        if (prox) return prox;
      }
      return hotelQualityScore(c.hotel) - hotelQualityScore(a.hotel);
    })[0];
    return { ...top, reason: 'no_budget', budgetFitLabel: null, bestFit: true };
  }

  const under = list.filter((s) => s.tripTotal <= b + 0.5);
  let pick;
  let reason = 'best_fit';

  if (under.length) {
    // Parks: never let a far gateway (Marathon / Gage) win the "near budget" band
    // over an in-park or Terlingua stay that sits further under budget.
    const parkNearby = parkish
      ? under.filter((s) => parkStayProximityScore(s.hotel, dest) >= 0)
      : under;
    const parkPool = parkNearby.length ? parkNearby : under;
    const band = parkPool.filter((s) => s.tripTotal >= b * (1 - nearPct));
    const pool = band.length ? band : parkPool;
    pool.sort((a, c) => {
      if (parkish) {
        const prox = parkStayProximityScore(c.hotel, dest) - parkStayProximityScore(a.hotel, dest);
        if (prox) return prox;
      }
      // Closest to budget from below, then nicest
      const closeness = c.tripTotal - a.tripTotal;
      if (Math.abs(closeness) > 1) return closeness;
      return hotelQualityScore(c.hotel) - hotelQualityScore(a.hotel);
    });
    pick = pool[0];
    const maxQ = Math.max(
      ...list.map((s) => hotelQualityScore(s.hotel) + (parkish ? parkStayProximityScore(s.hotel, dest) : 0)),
    );
    if (
      !band.length &&
      hotelQualityScore(pick.hotel) + (parkish ? parkStayProximityScore(pick.hotel, dest) : 0) >= maxQ &&
      pick.tripTotal < b * (1 - nearPct)
    ) {
      reason = 'top_of_market';
    }
  } else {
    const over = [...list].sort((a, c) => {
      const da = a.tripTotal - b;
      const dc = c.tripTotal - b;
      if (da !== dc) return da - dc;
      if (parkish) {
        const prox = parkStayProximityScore(c.hotel, dest) - parkStayProximityScore(a.hotel, dest);
        if (prox) return prox;
      }
      return hotelQualityScore(c.hotel) - hotelQualityScore(a.hotel);
    });
    pick = over[0];
    reason = 'closest_over';
  }

  const delta = Math.round(pick.tripTotal - b);
  const budgetFitLabel =
    delta > 0 ? `$${Math.abs(delta).toLocaleString('en-US')} over` : `$${Math.abs(delta).toLocaleString('en-US')} under budget`;

  return {
    ...pick,
    reason,
    budgetFitLabel,
    bestFit: true,
    delta,
  };
}

/**
 * Order stay cards: best fit first, then cheaper alternatives, then one slight over.
 * Attaches budgetFitLabel / bestFit on each hotel.
 */
export function arrangeStaysForBudget(scored, pick, { budget, max = 8 } = {}) {
  const b = Math.max(0, Number(budget) || 0);
  const list = (scored || []).map((s) => {
    const delta = Math.round(Number(s.tripTotal) - b);
    const label =
      b <= 0
        ? null
        : delta > 0
          ? `$${Math.abs(delta).toLocaleString('en-US')} over`
          : delta < 0
            ? `$${Math.abs(delta).toLocaleString('en-US')} under budget`
            : 'On budget';
    return {
      ...s,
      hotel: {
        ...s.hotel,
        tripTotal: Math.round(Number(s.tripTotal) || 0),
        budgetDelta: delta,
        budgetFitLabel: label,
        bestFit: false,
      },
    };
  });

  const bestId = pick?.hotel?.id;
  if (bestId) {
    for (const s of list) {
      if (s.hotel.id === bestId) s.hotel.bestFit = true;
    }
  }

  const best = list.find((s) => s.hotel.id === bestId) || list[0];
  const cheaper = list
    .filter((s) => s.hotel.id !== best?.hotel?.id && s.tripTotal < (best?.tripTotal ?? Infinity))
    .sort((a, c) => c.tripTotal - a.tripTotal)
    .slice(0, 2);
  const slightOver = list
    .filter((s) => s.hotel.id !== best?.hotel?.id && s.tripTotal > b && !cheaper.includes(s))
    .sort((a, c) => a.tripTotal - c.tripTotal)
    .slice(0, 1);
  const rest = list
    .filter((s) => s !== best && !cheaper.includes(s) && !slightOver.includes(s))
    .sort((a, c) => Math.abs(a.tripTotal - b) - Math.abs(c.tripTotal - b));

  const ordered = [best, ...cheaper, ...slightOver, ...rest].filter(Boolean);
  const seen = new Set();
  const hotels = [];
  for (const s of ordered) {
    if (!s?.hotel?.id || seen.has(s.hotel.id)) continue;
    seen.add(s.hotel.id);
    hotels.push(s.hotel);
    if (hotels.length >= max) break;
  }
  return hotels;
}

/**
 * Rank catalog hotels against the user's dollar budget using a trip-total cost function.
 * @param {function} costForHotel (hotel) => { total, lodging, food, ... }
 */
export function rankStaysForBudget(hotels, { budget, nights, costForHotel, nearPct = 0.1, max = 8, dest = null } = {}) {
  const scored = (hotels || [])
    .map((hotel) => {
      const cost = typeof costForHotel === 'function' ? costForHotel(hotel) : null;
      const tripTotal = Number(cost?.total);
      if (!Number.isFinite(tripTotal)) return null;
      const warning = stayDriveWarning(hotel, dest);
      return {
        hotel: warning ? { ...hotel, driveWarning: warning } : hotel,
        tripTotal,
        lodging: cost.lodging,
        food: cost.food,
        cost,
      };
    })
    .filter(Boolean);

  const pick = pickBudgetTargetStay(scored, { budget, nearPct, dest });
  const arranged = arrangeStaysForBudget(scored, pick, { budget, max }).map((h) => {
    const warning = h.driveWarning || stayDriveWarning(h, dest);
    return warning ? { ...h, driveWarning: warning } : h;
  });
  return {
    hotels: arranged,
    defaultHotel: arranged.find((h) => h.bestFit) || arranged[0] || null,
    pick,
    topOfMarket: pick?.reason === 'top_of_market',
  };
}

/** @deprecated Prefer pick from rankStaysForBudget; kept for callers that only have a tier. */
export function pickDefaultHotel(stayOptions, tier = 'mid') {
  const hotels = stayOptions?.hotels || [];
  const best = hotels.find((h) => h.bestFit);
  if (best) return best;
  return hotels.find((h) => h.tier === tier) || hotels[0] || null;
}

/**
 * Resolve nightly lodging from selected hotel or market tier.
 */
export function resolveLodgingNightly(dest, { budget, nights, selectedHotel = null, tier = null } = {}) {
  const market = inferLodgingMarket(dest);
  const resolvedTier = tier || dest.lodgingTier || lodgingTierFromBudget(budget, nights, market);
  if (selectedHotel?.nightly) {
    return {
      nightly: Number(selectedHotel.nightly),
      nightlyMin: selectedHotel.nightlyMin ?? selectedHotel.nightly,
      nightlyMax: selectedHotel.nightlyMax ?? selectedHotel.nightly,
      tier: selectedHotel.tier || resolvedTier,
      allInclusive: Boolean(selectedHotel.allInclusive),
      hotelName: selectedHotel.name,
      hotelId: selectedHotel.id,
      market: market.id,
    };
  }
  const rates = nightlyForTier(market, resolvedTier);
  return {
    nightly: rates.nightly,
    nightlyMin: rates.nightlyMin,
    nightlyMax: rates.nightlyMax,
    tier: resolvedTier,
    allInclusive: rates.allInclusiveCommon,
    hotelName: null,
    hotelId: null,
    market: market.id,
  };
}
