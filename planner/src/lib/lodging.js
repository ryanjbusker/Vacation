/**
 * Budget-aware lodging: market nightly ranges, stay options, and cost helpers.
 * Higher trip budgets select nicer hotels — not just a bigger number.
 */

export const LODGING_TIERS = ['budget', 'mid', 'luxury'];

/** Destination market profiles with realistic nightly USD ranges. */
export const LODGING_MARKETS = {
  caribbean_resort: {
    id: 'caribbean_resort',
    label: 'Caribbean resort',
    allInclusiveCommon: true,
    budget: { min: 160, max: 280, typical: 210 },
    mid: { min: 320, max: 550, typical: 420 },
    luxury: { min: 850, max: 1600, typical: 1200 },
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

/**
 * Build stay options for a destination filtered/sorted by budget tier.
 * Higher budgets surface luxury hotels first; lower budgets keep affordable ones.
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
    catalog.push({
      name: h.name,
      area: h.area || h.suburb || dest.name,
      tier: h.tier || guessHotelTier(h, market),
      nightlyMin: h.nightlyMin || market[guessHotelTier(h, market)].min,
      nightlyMax: h.nightlyMax || market[guessHotelTier(h, market)].max,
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

  const tierRank = { luxury: 3, mid: 2, budget: 1 };
  const prefer = tierRank[resolvedTier] || 2;
  const deduped = [];
  const seen = new Set();
  const foldHotel = (n) =>
    String(n || '')
      .toLowerCase()
      .replace(/\b(hotel|resort|spa|inn|lodge|&|and)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, '');
  for (const h of catalog) {
    const key = foldHotel(h.name);
    if (!key || seen.has(key)) continue;
    // Prefer catalog entries over OSM duplicates of the same property
    const existingIdx = deduped.findIndex((x) => foldHotel(x.name) === key);
    if (existingIdx >= 0) {
      if (deduped[existingIdx].source === 'osm' && h.source === 'catalog') {
        deduped[existingIdx] = {
          ...h,
          id: hotelId(h),
          nightly: Math.round(((Number(h.nightlyMin) || 0) + (Number(h.nightlyMax) || 0)) / 2) || market.mid.typical,
          tier: h.tier || 'mid',
        };
      }
      continue;
    }
    seen.add(key);
    const typical = Math.round(((Number(h.nightlyMin) || 0) + (Number(h.nightlyMax) || 0)) / 2) || market.mid.typical;
    deduped.push({
      ...h,
      id: hotelId(h),
      nightly: typical,
      tier: h.tier || 'mid',
    });
  }

  const sourceRank = (h) => (h.source === 'catalog' ? 0 : h.source === 'osm' ? 1 : 2);
  deduped.sort((a, b) => {
    const da = Math.abs((tierRank[a.tier] || 2) - prefer);
    const db = Math.abs((tierRank[b.tier] || 2) - prefer);
    if (da !== db) return da - db;
    // Prefer curated notable stays over anonymous OSM stubs
    if (sourceRank(a) !== sourceRank(b)) return sourceRank(a) - sourceRank(b);
    if (prefer >= 3) return (b.nightly || 0) - (a.nightly || 0);
    if (prefer <= 1) return (a.nightly || 0) - (b.nightly || 0);
    return (b.nightly || 0) - (a.nightly || 0);
  });

  // Keep up to 6 options, ensuring at least one of the preferred tier when available
  const preferred = deduped.filter((h) => h.tier === resolvedTier);
  const rest = deduped.filter((h) => h.tier !== resolvedTier);
  const merged = [...preferred, ...rest].slice(0, 6);

  return {
    market: market.id,
    tier: resolvedTier,
    hotels: merged,
  };
}

function tierLabel(t) {
  if (t === 'luxury') return 'Luxury';
  if (t === 'budget') return 'Budget';
  return 'Mid-range';
}

function guessHotelTier(h, market) {
  const blob = `${h.name || ''} ${h.description || ''} ${h.stars || ''}`.toLowerCase();
  if (/\b(resort|spa|ritz|four seasons|mandarin|st\.?\s*regis|luxury|all-?inclusive|bluff)\b/.test(blob)) {
    return 'luxury';
  }
  if (/\b(hostel|inn|motel|lodge cabin|campground)\b/.test(blob)) return 'budget';
  const stars = Number(h.stars);
  if (stars >= 4.5) return 'luxury';
  if (stars && stars <= 2.5) return 'budget';
  return 'mid';
}

export function pickDefaultHotel(stayOptions, tier = 'mid') {
  const hotels = stayOptions?.hotels || [];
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
