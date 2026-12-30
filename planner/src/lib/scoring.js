/**
 * Score destinations against user preferences (weighted activities + budget + nights + region).
 */

import {
  attractionKey as sharedAttractionKey,
  placeCanonicalKey,
  placesAreSame,
} from './placeNames.js';
import {
  DEFAULT_HOME,
  DEFAULT_MPG,
  DEFAULT_GAS_PRICE,
  isNotDrivable,
  estimateDriveFallback,
  estimateDriveTripCost,
  driveFitScore,
  driveHaversineMi,
} from './drive.js';
import { dedupeByProximity } from './explore.js';
import {
  buildStayOptions,
  rankStaysForBudget,
  lodgingAllowanceFromBudget,
  applyLodgingRates,
  lodgingTierFromBudget,
  inferLodgingMarket,
} from './lodging.js';
import { applyStayAwareItinerary } from './stayAmenities.js';
import { allocateInterestSlots } from './weightAlloc.js';
import {
  isScenicDriveName,
  isTrailStopName,
  isHeadlineScenicDrive,
  isPlaceholderItem,
  explorePoolNames,
  itemsHaveTrailStop,
  itemsHaveScenicDrive,
  dayTitleForFocus,
  FULL_DAY_HIKE_MI,
  SAME_AREA_MAX_MI,
  sameParkArea,
} from './stopKinds.js';

export { FULL_DAY_HIKE_MI, SAME_AREA_MAX_MI };

export { allocateInterestSlots };

const ACTIVITY_IDS = ['sightseeing', 'hiking', 'outdoors', 'city', 'backpacking', 'beach'];

const EVEN_WEIGHTS = {
  sightseeing: 18,
  hiking: 18,
  outdoors: 18,
  city: 16,
  backpacking: 15,
  beach: 15,
};

export const TRIP_OCCASIONS = [
  { id: '', label: 'No specific occasion' },
  { id: 'honeymoon', label: 'Honeymoon' },
  { id: 'family', label: 'Family' },
  { id: 'adventure', label: 'Adventure' },
  { id: 'friends', label: 'Friends' },
];

export function normalizeWeights(weights) {
  const safe =
    weights && typeof weights === 'object' && !Array.isArray(weights)
      ? weights
      : { ...EVEN_WEIGHTS };
  const entries = ACTIVITY_IDS.map((id) => [id, Number(safe[id]) || 0]);
  // Include any extra keys the caller passed
  for (const [k, v] of Object.entries(safe)) {
    if (!ACTIVITY_IDS.includes(k)) entries.push([k, Number(v) || 0]);
  }
  const sum = entries.reduce((acc, [, v]) => acc + v, 0);
  if (sum <= 0) {
    return { ...EVEN_WEIGHTS };
  }
  return Object.fromEntries(entries.map(([k, v]) => [k, (v / sum) * 100]));
}

/**
 * Fill missing prefs so /api/itinerary never crashes on null weights/region.
 * Prefers destination-derived suggested weights when weights are absent.
 */
export function defaultPrefs(destination = null, prefs = {}) {
  const incoming = prefs && typeof prefs === 'object' ? prefs : {};
  const nights = Math.max(1, Math.min(14, Number(incoming.nights) || 4));
  const budget = Math.max(0, Number(incoming.budget) || 0) || 2500;

  let region = incoming.region;
  if (region !== 'US' && region !== 'INTL' && region !== 'ANY') {
    region =
      destination?.country === 'US'
        ? 'US'
        : destination?.country === 'INTL'
          ? 'INTL'
          : 'ANY';
  }

  let weights = incoming.weights;
  const missingWeights =
    !weights ||
    typeof weights !== 'object' ||
    Array.isArray(weights) ||
    Object.keys(weights).length === 0;

  if (missingWeights) {
    if (destination?.scores) {
      weights = suggestPrefsForDestination(destination, nights).prefs.weights;
    } else {
      weights = { ...EVEN_WEIGHTS };
    }
  }

  const occasionRaw = String(incoming.occasion || '').toLowerCase();
  const occasion = ['honeymoon', 'family', 'adventure', 'friends'].includes(occasionRaw)
    ? occasionRaw
    : null;

  return {
    ...incoming,
    nights,
    budget: Number(incoming.budget) > 0 ? Number(incoming.budget) : budget,
    region,
    occasion,
    weights: normalizeWeights(weights),
  };
}

/**
 * Invert a destination's activity profile into slider weights + region + budget band.
 * Uses the same normalizeWeights / scoreDestination model as the recommender.
 */
export function suggestPrefsForDestination(dest, nights = 4, homeAirport = 'IAH') {
  const nightsSafe = Math.max(1, Math.min(14, Number(nights) || 4));
  const scores = dest?.scores || {};
  const raw = {};
  for (const id of ACTIVITY_IDS) {
    const s = Number(scores[id]) || 0;
    // Soft-threshold: keep profile shape but drop near-zeros so sliders stay readable
    raw[id] = s >= 18 ? s : s > 0 ? Math.max(5, Math.round(s / 2)) : 0;
  }
  if (Object.values(raw).every((v) => v <= 0)) {
    for (const id of ACTIVITY_IDS) raw[id] = 20;
  }

  const normalized = normalizeWeights(raw);
  // Round to slider steps of 5, then re-normalize
  const stepped = {};
  for (const id of ACTIVITY_IDS) {
    stepped[id] = Math.round((normalized[id] || 0) / 5) * 5;
  }
  if (Object.values(stepped).every((v) => v <= 0)) stepped.sightseeing = 100;
  const weights = normalizeWeights(stepped);
  const weightsForSliders = Object.fromEntries(
    ACTIVITY_IDS.map((id) => [id, Math.round(weights[id] || 0)]),
  );

  const region =
    dest.country === 'US' ? 'US' : dest.country === 'INTL' ? 'INTL' : 'ANY';

  const cost = estimateTripCost(dest, nightsSafe, { homeAirport });
  // Sensible budget band: estimated total (incl. flights) + ~15%, rounded to $100
  const budget = Math.max(400, Math.ceil((cost.total * 1.15) / 100) * 100);

  const prefs = {
    budget,
    region,
    nights: nightsSafe,
    weights: weightsForSliders,
  };

  const scored = scoreDestination(dest, { ...prefs, homeAirport });
  const weightSummary = ACTIVITY_IDS.filter((id) => (weightsForSliders[id] || 0) >= 5)
    .sort((a, b) => weightsForSliders[b] - weightsForSliders[a])
    .slice(0, 4)
    .map((id) => {
      const label =
        id === 'city' ? 'City' : id === 'beach' ? 'Beach & relax' : id.charAt(0).toUpperCase() + id.slice(1);
      return `${label} ${weightsForSliders[id]}%`;
    })
    .join(' / ');

  const regionLabel = region === 'US' ? 'US' : region === 'INTL' ? 'International' : 'Anywhere';

  return {
    prefs,
    match: scored?.match ?? null,
    why: scored?.why || [],
    cost: scored?.cost || cost,
    budgetNote: scored?.budgetNote || null,
    weightSummary,
    regionLabel,
    blurb: `${weightSummary}, ${regionLabel}, ~$${budget.toLocaleString('en-US')} budget`,
  };
}

/** N nights of lodging → N+1 calendar days on the itinerary. */
export function tripDayCount(nights) {
  return Math.max(1, Number(nights) || 1) + 1;
}

/** Rough home-airport coords for flight distance estimates (demo only). */
export const HOME_AIRPORTS = {
  IAH: { code: 'IAH', city: 'Houston', lat: 29.9902, lon: -95.3368 },
  DFW: { code: 'DFW', city: 'Dallas', lat: 32.8998, lon: -97.0403 },
  DEN: { code: 'DEN', city: 'Denver', lat: 39.8561, lon: -104.6737 },
  SFO: { code: 'SFO', city: 'San Francisco', lat: 37.6213, lon: -122.379 },
  JFK: { code: 'JFK', city: 'New York', lat: 40.6413, lon: -73.7781 },
  ORD: { code: 'ORD', city: 'Chicago', lat: 41.9742, lon: -87.9073 },
  SEA: { code: 'SEA', city: 'Seattle', lat: 47.4502, lon: -122.3088 },
  LAX: { code: 'LAX', city: 'Los Angeles', lat: 33.9425, lon: -118.408 },
  ATL: { code: 'ATL', city: 'Atlanta', lat: 33.6407, lon: -84.4277 },
  MIA: { code: 'MIA', city: 'Miami', lat: 25.7959, lon: -80.287 },
  HOU: { code: 'HOU', city: 'Houston Hobby', lat: 29.6454, lon: -95.2789 },
  AUS: { code: 'AUS', city: 'Austin', lat: 30.1975, lon: -97.6664 },
  SAT: { code: 'SAT', city: 'San Antonio', lat: 29.5337, lon: -98.4698 },
  BOS: { code: 'BOS', city: 'Boston', lat: 42.3656, lon: -71.0096 },
  PHX: { code: 'PHX', city: 'Phoenix', lat: 33.4342, lon: -112.0116 },
  MSP: { code: 'MSP', city: 'Minneapolis', lat: 44.8848, lon: -93.2223 },
  CLT: { code: 'CLT', city: 'Charlotte', lat: 35.214, lon: -80.9431 },
  IAD: { code: 'IAD', city: 'Washington Dulles', lat: 38.9531, lon: -77.4565 },
  SLC: { code: 'SLC', city: 'Salt Lake City', lat: 40.7899, lon: -111.9791 },
  PDX: { code: 'PDX', city: 'Portland', lat: 45.5898, lon: -122.5951 },
  LAS: { code: 'LAS', city: 'Las Vegas', lat: 36.084, lon: -115.1537 },
  MCO: { code: 'MCO', city: 'Orlando', lat: 28.4312, lon: -81.3081 },
};

function haversineMi(a, b) {
  if (a?.lat == null || b?.lat == null) return null;
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Demo flight estimate from home airport. Not a live fare quote.
 */
export function normalizeAirportCode(code) {
  const c = String(code || '').trim().toUpperCase();
  return HOME_AIRPORTS[c] ? c : 'IAH';
}

export function estimateFlightCost(dest, homeAirport = 'IAH', opts = {}) {
  const home = HOME_AIRPORTS[normalizeAirportCode(homeAirport)];
  const arrival = opts.arrivalAirport || dest?.arrivalAirport || null;
  const destPt =
    arrival?.lat != null && arrival?.lon != null
      ? { lat: arrival.lat, lon: arrival.lon }
      : dest?.lat != null && dest?.lon != null
        ? { lat: dest.lat, lon: dest.lon }
        : dest?.country === 'INTL'
          ? { lat: 48.8, lon: 2.3 }
          : { lat: 39.8, lon: -101.5 };
  const mi = haversineMi(home, destPt);
  let roundTrip;
  if (mi < 150) {
    roundTrip = 0;
  } else if (dest?.country === 'INTL' || arrival?.island || mi > 2500) {
    roundTrip = Math.min(1800, Math.max(350, 150 + mi * 0.16));
  } else {
    roundTrip = Math.min(700, Math.max(180, 120 + mi * 0.15));
  }
  return {
    flights: Math.round(roundTrip / 10) * 10,
    homeAirport: home.code,
    homeCity: home.city,
    arrivalAirport: arrival?.code || null,
    arrivalAirportName: arrival?.name || arrival?.label || null,
    estimatedMiles: Math.round(mi),
  };
}

export function estimateTripCost(dest, nights, opts = {}) {
  const nightsSafe = Math.max(1, Number(nights) || 1);
  const travelMode = opts.travelMode || 'fly';
  const home = opts.home || DEFAULT_HOME;
  const lodgingNightly =
    opts.lodgingNightly != null
      ? Number(opts.lodgingNightly)
      : opts.selectedHotel?.nightly != null
        ? Number(opts.selectedHotel.nightly)
        : Number(dest.nightlyLodging) || 0;
  const allInclusive = Boolean(
    opts.selectedHotel?.allInclusive || dest.lodgingAllInclusive || opts.allInclusive,
  );
  const foodDaily = allInclusive
    ? 0
    : opts.foodDaily != null
      ? Number(opts.foodDaily)
      : Number(dest.dailyFood) || 0;

  if (travelMode === 'drive') {
    const check = isNotDrivable(dest, home);
    if (check.ok === false) {
      return {
        mode: 'drive',
        notDrivable: true,
        notDrivableReason: check.reason,
        lodging: 0,
        food: 0,
        activities: 0,
        transport: 0,
        localTransport: 0,
        flights: 0,
        driveFuel: 0,
        total: 0,
        days: tripDayCount(nightsSafe),
        isEstimate: true,
        homeLabel: home.label,
      };
    }
    const route = opts.driveRoute || estimateDriveFallback(home, dest);
    return estimateDriveTripCost(dest, nightsSafe, {
      home,
      route,
      mpg: opts.mpg ?? DEFAULT_MPG,
      gasPrice: opts.gasPrice ?? DEFAULT_GAS_PRICE,
      lodgingNightly,
      foodDaily,
      allInclusive,
      selectedHotel: opts.selectedHotel || null,
    });
  }

  const days = tripDayCount(nightsSafe);
  const lodging = lodgingNightly * nightsSafe;
  const food = foodDaily * days;
  const activities = (Number(dest.dailyActivities) || 0) * nightsSafe;
  const localTransport = Number(dest.transportIn) || 0;
  const homeAirport =
    opts.homeAirport ||
    opts.home?.nearAirport ||
    'IAH';
  const flight = estimateFlightCost(dest, homeAirport, {
    arrivalAirport: opts.arrivalAirport || dest?.arrivalAirport,
  });
  const subtotalGround = lodging + food + activities + localTransport;
  const total = subtotalGround + flight.flights;

  // Either mode: compare drive vs fly when drive is possible
  if (travelMode === 'either') {
    const check = isNotDrivable(dest, home);
    if (check.ok) {
      const drive = estimateDriveTripCost(dest, nightsSafe, {
        home,
        route: opts.driveRoute || estimateDriveFallback(home, dest),
        mpg: opts.mpg ?? DEFAULT_MPG,
        gasPrice: opts.gasPrice ?? DEFAULT_GAS_PRICE,
      });
      const flyTotal = total;
      if (drive && drive.total < flyTotal * 0.95) {
        return { ...drive, recommendedMode: 'drive', flyCompare: flyTotal };
      }
      return {
        lodging,
        food,
        activities,
        transport: localTransport,
        localTransport,
        flights: flight.flights,
        homeAirport: flight.homeAirport,
        homeCity: flight.homeCity,
        arrivalAirport: flight.arrivalAirport,
        arrivalAirportName: flight.arrivalAirportName,
        estimatedFlightMiles: flight.estimatedMiles,
        subtotalGround,
        total,
        perNight: Math.round(total / nightsSafe),
        days,
        isEstimate: true,
        mode: 'fly',
        recommendedMode: 'fly',
        driveCompare: drive?.total ?? null,
      };
    }
  }

  return {
    lodging,
    lodgingNightly,
    lodgingNights: nightsSafe,
    lodgingHotel: opts.selectedHotel?.name || dest.selectedHotelName || null,
    lodgingTier: dest.lodgingTier || opts.lodgingTier || null,
    lodgingAllInclusive: allInclusive,
    food,
    foodDaily,
    foodDays: days,
    activities,
    activitiesNightly: Number(dest.dailyActivities) || 0,
    transport: localTransport,
    localTransport,
    flights: flight.flights,
    homeAirport: flight.homeAirport,
    homeCity: flight.homeCity,
    arrivalAirport: flight.arrivalAirport,
    arrivalAirportName: flight.arrivalAirportName,
    estimatedFlightMiles: flight.estimatedMiles,
    subtotalGround,
    total,
    perNight: Math.round(total / nightsSafe),
    days,
    isEstimate: true,
    mode: 'fly',
  };
}

/**
 * Neutral budget framing: "Uses $X of your $Y budget · $Z remaining/over".
 * Replaces "you save / under budget" copy.
 */
export function budgetUsageLabel(cost, budget, { topOfMarket = false } = {}) {
  const b = Math.max(0, Number(budget) || 0);
  const total = Math.round(Number(cost?.total) || 0);
  if (b <= 0) return 'Set a budget to compare';
  const remaining = b - total;
  const uses = `Uses ${formatMoney(total)} of your ${formatMoney(b)} budget`;
  if (topOfMarket && remaining > b * 0.1) {
    return `${uses} · ${formatMoney(remaining)} remaining (top of the local market)`;
  }
  if (remaining > 0) return `${uses} · ${formatMoney(remaining)} remaining`;
  if (remaining === 0) return `${uses} · on target`;
  return `${uses} · ${formatMoney(Math.abs(remaining))} over`;
}

/** Compare estimated total to user budget. */
export function budgetComparison(cost, budget, opts = {}) {
  const b = Math.max(0, Number(budget) || 0);
  const total = Number(cost?.total) || 0;
  if (b <= 0) {
    return { status: 'unknown', delta: 0, label: 'Set a budget to compare', pct: null };
  }
  const delta = total - b;
  const label = budgetUsageLabel(cost, budget, opts);
  const pct = Math.round((total / b) * 100);
  if (delta < 0) {
    return { status: 'under', delta, label, pct };
  }
  if (delta === 0) {
    return { status: 'fits', delta, label, pct };
  }
  if (delta <= b * 0.15) {
    return { status: 'over', delta, label, pct };
  }
  return { status: 'well_over', delta, label, pct };
}

/**
 * Attach budget-target-ranked stay options to a destination using the user's dollar budget.
 * Non-lodging costs (flights/drive, food, activities) are computed per hotel so all-inclusive
 * options correctly free lodging allowance.
 */
export function applyBudgetTargetStays(dest, { budget, nights, osmHotels = [], ...costOpts } = {}) {
  const nightsSafe = Math.max(1, Number(nights) || 1);
  const budgetSafe = Math.max(0, Number(budget) || 0);
  const market = inferLodgingMarket(dest);
  const tier = lodgingTierFromBudget(budgetSafe, nightsSafe, market);
  const rated = applyLodgingRates(dest, { budget: budgetSafe, nights: nightsSafe, tier });
  const built = buildStayOptions(rated, {
    budget: budgetSafe,
    nights: nightsSafe,
    osmHotels,
    tier,
  });

  const costForHotel = (hotel) =>
    estimateTripCost(rated, nightsSafe, {
      ...costOpts,
      selectedHotel: hotel,
      lodgingNightly: hotel.nightly,
      allInclusive: Boolean(hotel.allInclusive),
      foodDaily: hotel.allInclusive ? 0 : undefined,
    });

  const ranked = rankStaysForBudget(built.hotels, {
    budget: budgetSafe,
    nights: nightsSafe,
    costForHotel,
    max: 8,
    dest: rated,
  });

  // Reference non-lodging using the default pick (food may be 0 when all-inclusive).
  const refCost = ranked.defaultHotel ? costForHotel(ranked.defaultHotel) : estimateTripCost(rated, nightsSafe, costOpts);
  const nonLodging =
    (Number(refCost.flights) || Number(refCost.driveFuel) || 0) +
    (Number(refCost.food) || 0) +
    (Number(refCost.activities) || 0) +
    (Number(refCost.transport) || Number(refCost.localTransport) || 0) +
    (Number(refCost.overnightLodging) || 0);
  const allowance = lodgingAllowanceFromBudget(budgetSafe, nightsSafe, nonLodging);

  return {
    ...rated,
    stayOptions: ranked.hotels,
    lodgingTier: ranked.defaultHotel?.tier || built.tier,
    lodgingMarket: built.market,
    selectedHotelName: ranked.defaultHotel?.name || null,
    lodgingNightly: ranked.defaultHotel?.nightly ?? rated.nightlyLodging,
    nightlyLodging: ranked.defaultHotel?.nightly ?? rated.nightlyLodging,
    dailyFood: ranked.defaultHotel?.allInclusive ? 0 : rated.dailyFood,
    lodgingAllInclusive: Boolean(ranked.defaultHotel?.allInclusive),
    lodgingAllowance: Math.round(allowance),
    lodgingTopOfMarket: Boolean(ranked.topOfMarket),
    defaultHotel: ranked.defaultHotel,
  };
}

export const HARD_HIKE_MI = 10;
export const EASY_HIKE_MI = 6;
export const MAX_DAY_HIKE_MI = 15;

export function routeMileage(routeOrName, routes = []) {
  if (routeOrName && typeof routeOrName === 'object') {
    return Number(routeOrName.distanceMi) || 0;
  }
  const name = String(routeOrName || '');
  const hit = routes.find((r) => r.name === name);
  return Number(hit?.distanceMi) || 0;
}

export function isHardHike(routeOrName, routes = []) {
  return routeMileage(routeOrName, routes) >= HARD_HIKE_MI;
}

export function scoreDestination(dest, prefs) {
  const weights = normalizeWeights(prefs.weights);
  const nights = Math.max(1, Number(prefs.nights) || 1);
  const budget = Math.max(0, Number(prefs.budget) || 0);

  if (prefs.region === 'US' && dest.country !== 'US') return null;
  if (prefs.region === 'INTL' && dest.country !== 'INTL') return null;

  let activityScore = 0;
  const breakdown = [];
  for (const [key, weightPct] of Object.entries(weights)) {
    if (weightPct <= 0) continue;
    const destScore = dest.scores?.[key] ?? 0;
    const contribution = (destScore * weightPct) / 100;
    activityScore += contribution;
    breakdown.push({
      key,
      weight: Math.round(weightPct),
      destScore,
      contribution: Math.round(contribution),
    });
  }

  const home = prefs.home || DEFAULT_HOME;
  const travelMode = prefs.travelMode || 'fly';
  const cost = estimateTripCost(dest, nights, {
    homeAirport: prefs.homeAirport || 'IAH',
    travelMode: travelMode === 'either' ? 'either' : travelMode,
    home,
    mpg: prefs.mpg,
    gasPrice: prefs.gasPrice,
  });

  if (travelMode === 'drive' && cost.notDrivable) {
    return null;
  }

  let budgetFit = 100;
  let budgetNote = 'On target for your budget';
  if (budget > 0 && cost.total > 0) {
    const ratio = cost.total / budget;
    if (ratio <= 0.85) {
      budgetFit = 70;
      budgetNote = 'Room to spend up on lodging for this budget';
    } else if (ratio <= 1.0) {
      budgetFit = 100;
      budgetNote = 'On target for your budget';
    } else if (ratio <= 1.15) {
      budgetFit = 55;
      budgetNote = 'Slightly over your budget (estimate)';
    } else if (ratio <= 1.4) {
      budgetFit = 30;
      budgetNote = 'Over your budget — consider fewer nights or a different stay';
    } else {
      budgetFit = 10;
      budgetNote = 'Well over your budget for this trip length';
    }
  }

  let driveFit = 70;
  let driveNote = null;
  if (travelMode === 'drive' || travelMode === 'either') {
    const maxH = Number(prefs.maxDriveHours) || 12;
    driveFit = driveFitScore(dest, home, maxH);
    const est = estimateDriveFallback(home, dest);
    // Hard-filter only during discovery ranking — place-first / explicit picks stay selectable.
    if (
      prefs.enforceMaxDrive &&
      travelMode === 'drive' &&
      (driveFit <= 0 || (est && est.durationHours > maxH * 1.05))
    ) {
      return null;
    }
    if (driveFit <= 10) {
      driveNote = 'Beyond a comfortable drive from home';
    } else if (est) {
      driveNote = `~${est.durationText} drive from ${home.label || 'home'}`;
    }
  }

  let routeFit = 70;
  let routeNote = null;
  const backpackingWeight = weights.backpacking || 0;
  const hikingWeight = weights.hiking || 0;
  const outdoorsWeight = weights.outdoors || 0;
  const outdoorFocus = backpackingWeight + hikingWeight + outdoorsWeight;

  if (backpackingWeight >= 20 && dest.routes?.length) {
    const picked = pickBackpackingRoute(dest, nights);
    if (picked) {
      routeFit = 100;
      routeNote = `Suggested ${picked.name} (~${picked.nights} trail nights) for your ${nights}-night trip`;
    } else {
      const bpRoutes = dest.routes.filter((r) => r.activity === 'backpacking');
      routeFit = bpRoutes.length ? 55 : 25;
      routeNote = bpRoutes.length
        ? 'Backpacking available; route length may need adjusting'
        : 'Limited backpacking options here';
    }
  } else if (outdoorFocus >= 40 && dest.routes?.length) {
    routeFit = 90;
    routeNote = 'Strong trail & outdoors options';
  } else if (outdoorFocus >= 40) {
    const outdoorProfile =
      (dest.scores?.hiking || 0) + (dest.scores?.outdoors || 0) + (dest.scores?.backpacking || 0);
    if (outdoorProfile >= 150) {
      routeFit = 75;
      routeNote = 'Strong outdoors profile — trails will be grounded when available';
    } else {
      routeFit = 50;
      routeNote = 'More city/sightseeing than trail-focused';
    }
  }

  const useDrive = travelMode === 'drive' || travelMode === 'either';
  const match = useDrive
    ? activityScore * 0.55 + budgetFit * 0.15 + routeFit * 0.1 + driveFit * 0.2
    : activityScore * 0.7 + budgetFit * 0.2 + routeFit * 0.1;
  breakdown.sort((a, b) => b.contribution - a.contribution);

  const whyNote = driveNote || routeNote;
  return {
    match: Math.round(Math.min(100, Math.max(0, match))),
    activityScore: Math.round(activityScore),
    budgetFit,
    budgetNote,
    routeFit,
    routeNote,
    driveFit,
    driveNote,
    cost,
    breakdown,
    why: buildWhy(breakdown, budgetNote, whyNote),
  };
}

function buildWhy(breakdown, budgetNote, routeNote) {
  const top = breakdown.filter((b) => b.weight > 0).slice(0, 3);
  const parts = top.map((b) => `${b.key} match ${b.destScore}% (weight ${b.weight}%)`);
  const lines = [`Strong on: ${parts.join(', ')}.`, budgetNote + '.'];
  if (routeNote) lines.push(routeNote + '.');
  return lines;
}

export function rankDestinations(destinations, prefs) {
  return destinations
    .map((dest) => {
      const scored = scoreDestination(dest, prefs);
      if (!scored) return null;
      return { dest, ...scored };
    })
    .filter(Boolean)
    .sort((a, b) => b.match - a.match);
}

export function pickRoutesForTrip(dest, prefs) {
  const weights = normalizeWeights(prefs.weights);
  const routes = [...(dest.routes || [])];
  const wantsBackpacking = (weights.backpacking || 0) >= 15;
  const wantsHiking =
    (weights.hiking || 0) >= 10 || (weights.outdoors || 0) >= 15 || (weights.backpacking || 0) >= 10;

  const selected = [];
  if (wantsBackpacking) {
    const bp = pickBackpackingRoute(dest, prefs.nights);
    if (bp) selected.push(bp);
  }
  if (wantsHiking) {
    // Never treat roads / scenic drives as hiking routes.
    selected.push(
      ...routes.filter((r) => r.activity === 'hiking' && !isScenicDriveName(r.name)),
    );
  }
  return selected;
}

/**
 * Choose the backpacking route whose trail-night length best fits the trip.
 * Prefer routes with day segments when available.
 */
export function pickBackpackingRoute(dest, nights) {
  const n = Math.max(1, Number(nights) || 1);
  const bp = (dest.routes || []).filter((r) => r.activity === 'backpacking');
  if (!bp.length) return null;

  const scored = bp.map((route) => {
    const trailNights = route.nights || 0;
    const segDays = route.segments?.length || trailNights + 1;
    // Ideal: trail nights ≈ trip nights (arrival folded into first trail day)
    // or trail nights ≈ nights - 1 when we want a town buffer night
    const deltaExact = Math.abs(trailNights - n);
    const deltaBuffer = Math.abs(trailNights - (n - 1));
    const nightDelta = Math.min(deltaExact, deltaBuffer);
    const overshoot = trailNights > n ? trailNights - n : 0;
    const hasSegments = route.segments?.length ? 0 : 1;
    return { route, nightDelta, overshoot, segDays, hasSegments };
  });

  scored.sort((a, b) => {
    if (a.overshoot !== b.overshoot) return a.overshoot - b.overshoot;
    if (a.nightDelta !== b.nightDelta) return a.nightDelta - b.nightDelta;
    if (a.hasSegments !== b.hasSegments) return a.hasSegments - b.hasSegments;
    return a.segDays - b.segDays;
  });

  return scored[0]?.route || null;
}

/**
 * Assign each day a focus in proportion to the user's weights.
 * A 5% interest on a 5-day trip gets no day; a 60% interest gets about three.
 */
/** Day-focus list via largest-remainder (+ min slot for interests ≥15%). */
export function allocateDayFocus(weights, count) {
  return allocateInterestSlots(weights, count, { minPct: 15 });
}

function hikeMarqueeScore(r) {
  const name = String(r?.name || '');
  let score = Number(r.distanceMi) || 0;
  if (/highline|grinnell|lost mine|south rim|emory|window trail|avalanche|iceberg|half dome|mist trail|hidden lake/i.test(name)) {
    score += 20;
  }
  if (/trail of the cedars|boardwalk|nature trail|interpretive/i.test(name)) score -= 8;
  if (isScenicDriveName(name)) score -= 50;
  return score;
}

function coordsForPlace(dest, nameOrObj) {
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

function routeOrPlace(dest, name) {
  return coordsForPlace(dest, name) || dest;
}

/** True when place is within maxMi of anchor (or coords unknown → allow). */
export function placesNearAnchor(dest, placeName, anchor, maxMi = SAME_AREA_MAX_MI) {
  if (!sameParkArea(dest, placeName, anchor)) return false;
  const a = coordsForPlace(dest, anchor) || (anchor?.lat != null ? anchor : null);
  const b = coordsForPlace(dest, placeName);
  if (!a || a.lat == null || !b || b.lat == null) return true;
  const mi = driveHaversineMi(a, b);
  return mi == null || mi <= maxMi;
}

function makePlanState(dest, routes, weights, hotel = null) {
  const isRealHike = (r) =>
    (r.activity === 'hiking' || r.activity === 'day-hike') && !isScenicDriveName(r.name);
  const allHikes = (dest.routes || []).filter(isRealHike);
  const allDrives = (dest.routes || []).filter(
    (r) => r.activity === 'scenic_drive' || isScenicDriveName(r.name),
  );
  // Prefer headline scenic drives (Ross Maxwell, Going-to-the-Sun); demote spur roads.
  const scenicDrives = [...allDrives].sort((a, b) => {
    const ha = isHeadlineScenicDrive(a.name) ? 1 : 0;
    const hb = isHeadlineScenicDrive(b.name) ? 1 : 0;
    if (hb !== ha) return hb - ha;
    if (/ross maxwell/i.test(a.name)) return -1;
    if (/ross maxwell/i.test(b.name)) return 1;
    return String(a.name).localeCompare(String(b.name));
  });
  const hikes = [...routes.filter(isRealHike)].sort((a, b) => hikeMarqueeScore(b) - hikeMarqueeScore(a));
  const outdoorsDom = (weights.outdoors || 0) > (weights.hiking || 0);
  return {
    dest,
    weights,
    hotel,
    hikes,
    scenicDrives,
    hikeByKey: new Map(allHikes.map((r) => [attractionKey(r.name), r])),
    used: new Set(),
    usedThemes: new Set(),
    scenicDriveDaysUsed: 0,
    // At most one scenic-drive day unless outdoors weight dominates hiking.
    maxScenicDriveDays: outdoorsDom ? 2 : 1,
  };
}

/** When hiking is the top interest, ceil its mid-trip share so 40% of 3 ≈ 2 days. */
function boostTopHikingSlots(focusList, weights) {
  const w = normalizeWeights(weights);
  const ranked = Object.entries(w).sort((a, b) => b[1] - a[1]);
  const [topKey, topW] = ranked[0] || [];
  if (topKey !== 'hiking' && topKey !== 'backpacking') return focusList;
  const n = focusList.length;
  if (n <= 0) return focusList;
  const target = Math.min(n, Math.max(1, Math.ceil((topW / 100) * n)));
  const out = [...focusList];
  let have = out.filter((f) => f === 'hiking' || f === 'backpacking').length;
  while (have < target) {
    const donorIdx = out.findIndex((f) => f === 'outdoors') >= 0
      ? out.findIndex((f) => f === 'outdoors')
      : out.findIndex((f) => f === 'city' || f === 'beach' || (f === 'sightseeing' && topW >= 35));
    if (donorIdx < 0) break;
    out[donorIdx] = topKey === 'backpacking' ? 'backpacking' : 'hiking';
    have += 1;
  }
  return out;
}

export function buildItinerary(dest, prefs) {
  const nights = Math.max(1, Number(prefs.nights) || 1);
  const days = tripDayCount(nights);
  const weights = normalizeWeights(prefs.weights);
  const routes = pickRoutesForTrip(dest, prefs);
  const hotel = prefs.selectedHotel || dest.defaultHotel || null;

  const bpRoute = routes.find((r) => r.activity === 'backpacking');
  const bp = weights.backpacking || 0;
  const topOther = Math.max(0, ...Object.entries(weights).filter(([k]) => k !== 'backpacking').map(([, w]) => w));

  let out;
  if (bpRoute && bp >= 25 && bp >= topOther * 0.6) {
    out = buildBackpackingItinerary(dest, bpRoute, nights, days, routes, weights);
  } else {
    const plan = makePlanState(dest, routes, weights, hotel);
    // Arrival/departure are travel — allocate interests only across mid days.
    const travelEnds = days >= 3;
    const midCount = travelEnds ? days - 2 : days;
    const midFocus = boostTopHikingSlots(allocateDayFocus(weights, midCount), weights);
    const focusList = travelEnds ? ['travel', ...midFocus, 'travel'] : midFocus;
    out = [];
    let prevHard = false;
    for (let d = 1; d <= days; d++) {
      const travel = travelEnds && (d === 1 || d === days);
      const day = makeVarietyDay(plan, d, days, focusList[d - 1], {
        maxMi: travel || prevHard ? EASY_HIKE_MI : MAX_DAY_HIKE_MI,
        light: travel,
      });
      prevHard = Boolean(day.route && isHardHike(day.route) && day.focus === 'hiking');
      if (travel) {
        day.pacing = 'travel';
        day.focus = 'travel';
        if (d === 1) day.arrivalPartial = true;
        if (d === days) day.departurePartial = true;
      }
      out.push(day);
    }
  }
  const numbered = out.map((d, i) => ({ ...d, day: i + 1 }));
  const stayAware = applyStayAwareItinerary(numbered, dest, prefs, hotel);
  return attachMapStops(dest, stayAware);
}

/** Attach coordinates for each day's stops and route segment where they are known. */
export function attachMapStops(dest, itinerary) {
  const points = new Map();
  const add = (name, p) => {
    if (name && p?.lat != null && p?.lon != null) points.set(attractionKey(name), { name, lat: p.lat, lon: p.lon });
  };
  for (const [name, p] of Object.entries(dest.placePoints || {})) add(name, p);
  for (const r of dest.routes || []) add(r.name, r);
  const entries = [...points.entries()].filter(([k]) => k.length >= 4);

  return itinerary.map((day) => {
    const stops = [];
    const seen = new Set();
    const push = (p) => {
      if (!p || seen.has(p.name)) return;
      seen.add(p.name);
      stops.push({ name: p.name, lat: p.lat, lon: p.lon });
    };
    if (day.segment?.lat != null) {
      if (day.segment.startLat != null) {
        push({ name: day.segment.start, lat: day.segment.startLat, lon: day.segment.startLon });
      }
      push({ name: day.segment.end, lat: day.segment.lat, lon: day.segment.lon });
    } else {
      if (day.route?.lat != null) push({ name: day.route.name, lat: day.route.lat, lon: day.route.lon });
      const texts = [
        ...(day.items || []),
        ...['morning', 'afternoon', 'evening'].flatMap((slot) =>
          (day.blocks?.[slot] || []).map((e) => (typeof e === 'string' ? e : e?.text || '')),
        ),
      ];
      for (const item of texts) {
        if (/^(getting|trailhead transport|check in|check out|depart|nightcap|all meals)/i.test(String(item))) {
          continue;
        }
        const key = attractionKey(item);
        const exact = points.get(key);
        if (exact) push(exact);
        else {
          const hit = entries.find(([k]) => key.includes(k) || k.includes(key.slice(0, 12)));
          if (hit) push(hit[1]);
        }
      }
    }
    const unique = dedupeByProximity(stops.slice(0, 8), { thresholdM: 300 });
    return unique.length ? { ...day, stops: unique.slice(0, 5) } : day;
  });
}

/** True when two named places are within ~thresholdM (using dest.placePoints). */
export function placesNearEachOther(dest, nameA, nameB, thresholdM = 300) {
  if (placesAreSame(nameA, nameB)) return true;
  const pts = dest?.placePoints || {};
  const find = (name) => {
    const key = placeCanonicalKey(name) || attractionKey(name);
    if (pts[name]) return pts[name];
    for (const [k, p] of Object.entries(pts)) {
      if (placesAreSame(k, name) || placeCanonicalKey(k) === key) return p;
    }
    return null;
  };
  const a = find(nameA);
  const b = find(nameB);
  if (a?.lat == null || b?.lat == null) return false;
  const mi = driveHaversineMi(a, b);
  return mi != null && mi * 1609.344 <= thresholdM;
}

function buildBackpackingItinerary(dest, route, nights, days, routes, weights) {
  const segments = route.segments?.length ? route.segments : synthesizeSegments(route);
  const daysOut = [];

  let preDays = 0;
  let postDays = 0;
  if (days > segments.length) {
    const extra = days - segments.length;
    // Always keep a recovery day after the trek when there is room.
    postDays = Math.min(extra, Math.max(1, Math.ceil(extra / 2)));
    preDays = extra - postDays;
  }

  let segSlice = segments;
  if (days < segments.length) {
    segSlice = compressSegments(segments, days);
  }

  const plan = makePlanState(dest, routes, weights);
  const place = dest.name.split('&')[0].trim();
  const logistics = String(route.transport?.notes || 'Check permits and weather before you set out.');

  for (let i = 0; i < preDays; i++) {
    const items = [
      i === 0 ? `Settle in near the gateway for ${route.name}.` : 'Repack food and fuel for the trail.',
      logistics,
      i === 0 ? `Trailhead transport plan: ${route.transport?.toTrailhead || 'Local transfer to trailhead.'}` : null,
      ...takeIdeas(plan, ['sightseeing', 'outdoors', 'city'], 1),
    ].filter(Boolean);
    daysOut.push({
      title: i === 0 ? `Arrive in ${place}` : 'Gear check & staging',
      focus: 'backpacking',
      items,
      segment: null,
      routeMeta: { name: route.name, kind: 'staging', transport: route.transport?.toTrailhead },
      tips: ['Double-check hut/camp reservations.', 'Buy any last fuel or food.'],
      pacing: 'travel',
    });
  }

  segSlice.forEach((seg, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === segSlice.length - 1;
    markUsed(plan, seg.start);
    markUsed(plan, seg.end);
    daysOut.push({
      title: seg.title,
      focus: 'backpacking',
      items: [
        `${seg.start} → ${seg.end}`,
        `${seg.distanceMi} mi, ${Number(seg.elevationFt || 0).toLocaleString()} ft gain`,
        `Sleep: ${seg.sleep}`,
        seg.notes,
        isFirst && route.transport?.toTrailhead ? `Getting there: ${route.transport.toTrailhead}` : null,
        isLast && route.transport?.fromTrailhead ? `Getting out: ${route.transport.fromTrailhead}` : null,
      ].filter(Boolean),
      segment: seg,
      routeMeta: {
        name: route.name,
        kind: 'trail',
        difficulty: route.difficulty,
        fullDistanceMi: route.distanceMi,
        fullElevationFt: route.elevationFt,
        fullNights: route.nights,
      },
      tips: isLast
        ? ['Build buffer before transfers.', 'Confirm shuttle/bus schedules.']
        : ['Camp early if weather builds.', 'Practice Leave No Trace.'],
      pacing: 'trek',
    });
  });

  // Post-trek days follow the remaining interests, with no big hikes.
  const restWeights = { ...weights, backpacking: 0 };
  if ((weights.backpacking || 0) > 0) restWeights.outdoors = (restWeights.outdoors || 0) + weights.backpacking / 2;
  const postFocus = allocateDayFocus(restWeights, Math.max(1, postDays - 1));
  for (let i = 0; i < postDays; i++) {
    const dayNum = daysOut.length + 1;
    if (i === 0) {
      const last = dayNum === days;
      daysOut.push({
        title: last ? 'Recovery & departure' : 'Rest & recovery day',
        focus: 'outdoors',
        items: [
          'Shower, laundry, and a big meal after the trek.',
          ...takeIdeas(plan, ['outdoors', 'sightseeing', 'city'], 2),
        ],
        segment: null,
        routeMeta: null,
        tips: ['Rest day after the trek — skip long day hikes.', 'Stretch and rehydrate.'],
        pacing: 'rest',
      });
      continue;
    }
    const last = dayNum === days;
    const day = makeVarietyDay(plan, dayNum, days, postFocus[i - 1] || 'outdoors', {
      maxMi: last ? 3 : EASY_HIKE_MI,
      light: last,
    });
    day.pacing = last ? 'travel' : 'light';
    daysOut.push(day);
  }

  return daysOut.slice(0, days);
}

function compressSegments(segments, targetDays) {
  if (targetDays >= segments.length) return segments;
  if (targetDays <= 1) return [segments[segments.length - 1]];
  // Keep first (trailhead) and last (exit), sample middle
  const result = [segments[0]];
  const middle = segments.slice(1, -1);
  const middleSlots = targetDays - 2;
  if (middleSlots > 0 && middle.length) {
    for (let i = 0; i < middleSlots; i++) {
      const idx = Math.round((i * (middle.length - 1)) / Math.max(middleSlots - 1, 1));
      const seg = middle[Math.min(idx, middle.length - 1)];
      if (!result.includes(seg)) result.push(seg);
    }
  }
  result.push(segments[segments.length - 1]);
  // Dedupe while preserving order
  const seen = new Set();
  return result.filter((s) => {
    const key = s.title + s.start + s.end;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, targetDays);
}

function synthesizeSegments(route) {
  const trailNights = Math.max(1, route.nights || 1);
  const days = trailNights + 1;
  const mi = route.distanceMi / days;
  const elev = route.elevationFt / days;
  const segs = [];
  for (let i = 0; i < days; i++) {
    const isFirst = i === 0;
    const isLast = i === days - 1;
    const overnight = `Permitted zone along ${route.name}`;
    segs.push({
      title: isFirst
        ? `Start ${route.name}`
        : isLast
          ? `Finish ${route.name}`
          : `${route.name} — day ${i + 1}`,
      start: isFirst ? 'Trailhead' : overnight,
      end: isLast ? 'Exit trailhead' : overnight,
      distanceMi: Math.round(mi * 10) / 10,
      elevationFt: Math.round(elev),
      sleep: isLast ? 'Gateway town lodging' : overnight,
      notes: isFirst
        ? route.transport?.toTrailhead || route.summary
        : isLast
          ? route.transport?.fromTrailhead || route.summary
          : route.summary,
    });
  }
  return segs;
}

function attractionKey(name) {
  return sharedAttractionKey(name);
}

function markUsed(plan, name) {
  const k = placeCanonicalKey(name) || attractionKey(name);
  if (k) plan.used.add(k);
}

function alreadyUsed(plan, name) {
  const k = placeCanonicalKey(name) || attractionKey(name);
  if (!k) return false;
  if (plan.used.has(k)) return true;
  for (const u of plan.used) {
    if (placesAreSame(u, name) || placesAreSame(u, k)) return true;
  }
  // Also treat places within ~300 m as duplicates when coordinates exist.
  const pts = plan.dest?.placePoints || {};
  if (Object.keys(pts).length) {
    for (const usedKey of plan.used) {
      // used keys are canonical; find a matching named point
      for (const [pname] of Object.entries(pts)) {
        const pk = placeCanonicalKey(pname) || attractionKey(pname);
        if (pk === usedKey || placesAreSame(pname, usedKey)) {
          if (placesNearEachOther(plan.dest, pname, name, 300)) return true;
        }
      }
    }
  }
  return false;
}

function takeIdeas(plan, keys, count, { allowHikes = false, nearHotel = false } = {}) {
  const out = [];
  for (const key of keys) {
    for (const idea of plan.dest.itineraryIdeas?.[key] || []) {
      if (out.length >= count) return out;
      const k = placeCanonicalKey(idea) || attractionKey(idea);
      if (!k || alreadyUsed(plan, idea)) continue;
      if (isPlaceholderItem(idea)) continue;
      if (!allowHikes && plan.hikeByKey.has(attractionKey(idea))) continue;
      // Hiking idea buckets must not schedule bare scenic drives as "hikes".
      if (key === 'hiking' && isScenicDriveName(idea)) continue;
      // Emory Peak etc. belong on hiking days, not as drive companions.
      if (key === 'outdoors' && isTrailStopName(idea) && (plan.weights?.hiking || 0) >= 20) continue;
      // Mid-trip: keep ideas in the stay's park valley when known (Glacier east vs west).
      if (nearHotel && plan.hotel && !placesNearAnchor(plan.dest, idea, plan.hotel, SAME_AREA_MAX_MI)) {
        continue;
      }
      markUsed(plan, idea);
      out.push(idea);
    }
  }
  return out;
}

const FOCUS_FALLBACKS = {
  sightseeing: ['sightseeing', 'city', 'outdoors', 'beach'],
  city: ['city', 'sightseeing', 'outdoors'],
  outdoors: ['outdoors', 'beach', 'sightseeing', 'city'],
  hiking: ['hiking', 'outdoors', 'sightseeing'],
  backpacking: ['backpacking', 'hiking', 'outdoors', 'sightseeing'],
  beach: ['beach', 'outdoors', 'sightseeing', 'city'],
};

function makeVarietyDay(plan, dayNum, totalDays, focus, { maxMi = MAX_DAY_HIKE_MI, light = false } = {}) {
  const { dest } = plan;
  const items = [];
  let route = null;
  let theme = null;
  const travelDay = focus === 'travel' || light;

  // Arrival / departure: soft landing — no primary hike or scenic-drive headline.
  if (travelDay) {
    const hotel = plan.hotel || null;
    // Arrival: ease in near the destination gateway (may be a different valley than the stay).
    // Departure: stay close to the hotel.
    const softAnchor = dayNum === 1 ? dest : hotel || dest;
    const notAHike = (n) =>
      !isTrailStopName(n) &&
      !isScenicDriveName(n) &&
      !plan.hikeByKey?.has(attractionKey(n)) &&
      !(plan.hikes || []).some((r) => placesAreSame(r.name, n));
    const soft = takeIdeas(plan, ['sightseeing', 'city', 'beach', 'outdoors'], 4)
      .filter((n) => notAHike(n) && !isPlaceholderItem(n, { destName: dest.name }))
      .filter((n) => placesNearAnchor(dest, n, softAnchor, SAME_AREA_MAX_MI));
    items.push(...soft.slice(0, 1));
    if (!items.length) {
      const pool = explorePoolNames(dest).filter(
        (n) => notAHike(n) && placesNearAnchor(dest, n, softAnchor, SAME_AREA_MAX_MI),
      );
      if (pool[0]) {
        markUsed(plan, pool[0]);
        items.push(pool[0]);
      } else if (dayNum === totalDays) {
        items.push(`Pack up and depart from ${dest.name.split(/&|,/)[0].trim()}`);
      }
    }
    const title = dayTitle(dest, dayNum, totalDays, 'travel', null, items);
    const allowPack = dayNum === totalDays;
    return {
      day: dayNum,
      title,
      focus: 'travel',
      items: items
        .filter((it) => !isPlaceholderItem(it, { allowDepartPackUp: allowPack, destName: dest.name }))
        .slice(0, 3),
      route: null,
      segment: null,
      routeMeta: null,
      tips: tipForFocus('travel', plan.weights).slice(0, 4),
      pacing: 'travel',
    };
  }

  const trailFocus = focus === 'hiking' || focus === 'backpacking';
  if (trailFocus) {
    const available = plan.hikes
      .filter(
        (r) =>
          !alreadyUsed(plan, r.name) &&
          (r.distanceMi || 0) <= maxMi &&
          !isScenicDriveName(r.name) &&
          // Prefer trails in the stay's valley; Highline (central) still OK with east/west stays.
          (!plan.hotel || placesNearAnchor(dest, r.name, plan.hotel, SAME_AREA_MAX_MI)),
      )
      .sort((a, b) => hikeMarqueeScore(b) - hikeMarqueeScore(a));
    route = available[0] || null;
    if (route) {
      markUsed(plan, route.name);
      const mi = Number(route.distanceMi) || 0;
      if (mi >= FULL_DAY_HIKE_MI) {
        const hours = Math.max(5, Math.round(mi * 0.6));
        items.push(
          `Full day: ${route.name} (${mi} mi, about ${hours}-${hours + 1} h)`,
        );
      } else {
        items.push(
          `${route.name} — ${mi} mi, ${Number(route.elevationFt || 0).toLocaleString()} ft gain, ${route.difficulty}`,
        );
      }
      // Never append "<trail> near <dest>" summary blurbs.
    }
  } else if (focus === 'outdoors') {
    const canDrive =
      (plan.scenicDriveDaysUsed || 0) < (plan.maxScenicDriveDays ?? 1);
    const nearStay = (r) =>
      !plan.hotel || placesNearAnchor(dest, r.name || r, plan.hotel, SAME_AREA_MAX_MI);
    const drives = (plan.scenicDrives || []).filter(
      (r) =>
        !alreadyUsed(plan, r.name) &&
        nearStay(r) &&
        (isHeadlineScenicDrive(r.name) ||
          // Only allow non-headline roads when outdoors dominates and we still need a drive.
          ((plan.weights?.outdoors || 0) > (plan.weights?.hiking || 0) && isScenicDriveName(r.name))),
    );
    const easyHikes = plan.hikes
      .filter(
        (r) =>
          !alreadyUsed(plan, r.name) &&
          nearStay(r) &&
          (r.distanceMi || 0) <= Math.min(maxMi, 8),
      )
      .sort((a, b) => hikeMarqueeScore(b) - hikeMarqueeScore(a));
    // Prefer a headline scenic drive only when under the drive cap; otherwise viewpoints / easy trails.
    if (canDrive && drives[0]) {
      route = drives[0];
    } else {
      route = easyHikes[0] || null;
    }
    // Soft outdoors POI near the stay when no drive/hike fits the valley.
    if (!route) {
      items.push(
        ...takeIdeas(plan, ['outdoors', 'sightseeing'], light ? 1 : 2, { nearHotel: true }),
      );
    }
    if (route) {
      markUsed(plan, route.name);
      if (isScenicDriveName(route.name) || route.activity === 'scenic_drive') {
        plan.scenicDriveDaysUsed = (plan.scenicDriveDaysUsed || 0) + 1;
        items.push(route.name);
        // Never schedule the generic "Scenic drive near X" placeholder as an item.
        if (
          route.summary &&
          !isPlaceholderItem(route.summary) &&
          !/^Named day hike/.test(route.summary)
        ) {
          items.push(route.summary);
        }
      } else {
        items.push(
          `${route.name} — ${route.distanceMi} mi, ${Number(route.elevationFt || 0).toLocaleString()} ft gain, ${route.difficulty}`,
        );
        if (
          route.summary &&
          !/^Named day hike/.test(route.summary) &&
          !isPlaceholderItem(route.summary)
        ) {
          items.push(route.summary);
        }
      }
    }
  }

  if (focus === 'city' || focus === 'sightseeing') {
    const themes = dest.dayThemes || [];
    theme = themes.find((th, i) => !plan.usedThemes.has(i) && th.items.some((x) => !alreadyUsed(plan, x))) || null;
    if (theme) {
      plan.usedThemes.add(themes.indexOf(theme));
      for (const idea of theme.items) {
        if (alreadyUsed(plan, idea)) continue;
        if (isPlaceholderItem(idea)) continue;
        markUsed(plan, idea);
        items.push(idea);
      }
    }
  }

  if (focus === 'beach' && !theme) {
    items.push(...takeIdeas(plan, ['beach'], light ? 2 : 3));
    if (items.length < 2) {
      items.push(...takeIdeas(plan, ['outdoors', 'sightseeing'], 2 - items.length));
    }
  }

  if (!theme && focus !== 'beach') {
    if (trailFocus && !route) {
      items.push(...takeIdeas(plan, ['hiking', 'backpacking'], 1));
      if (items.length) {
        items.push(
          ...takeIdeas(plan, ['outdoors', 'sightseeing'], 1).filter((x) =>
            placesNearAnchor(dest, x, routeOrPlace(dest, items[0]), SAME_AREA_MAX_MI),
          ),
        );
      } else {
        items.push(...takeIdeas(plan, ['outdoors', 'sightseeing'], light ? 1 : 2));
      }
    } else if (route) {
      const fullDay = (Number(route.distanceMi) || 0) >= FULL_DAY_HIKE_MI;
      if (isScenicDriveName(route.name) || route.activity === 'scenic_drive') {
        items.push(
          ...takeIdeas(plan, ['outdoors', 'sightseeing'], 1).filter(
            (x) =>
              !isTrailStopName(x) &&
              !isScenicDriveName(x) &&
              placesNearAnchor(dest, x, route, SAME_AREA_MAX_MI),
          ),
        );
      } else if (!fullDay && (Number(route.distanceMi) || 0) < FULL_DAY_HIKE_MI) {
        // Short hike: real nearby afternoon stop (not a filler echo of the morning trail).
        const nearby = takeIdeas(plan, ['outdoors', 'sightseeing', 'city'], 3).filter(
          (x) =>
            !isPlaceholderItem(x, { destName: dest.name }) &&
            !placesAreSame(x, route.name) &&
            !isTrailStopName(x) &&
            !plan.hikeByKey?.has(attractionKey(x)) &&
            placesNearAnchor(dest, x, route, SAME_AREA_MAX_MI),
        );
        if (nearby[0]) items.push(nearby[0]);
      }
      // Long hikes (≥8 mi): morning+afternoon owned by the hike — no companion filler.
    } else if (!items.length) {
      items.push(
        ...takeIdeas(plan, FOCUS_FALLBACKS[focus] || FOCUS_FALLBACKS.sightseeing, light ? 2 : 3, {
          nearHotel: Boolean(plan.hotel),
        }),
      );
    }
  }

  const cleaned = items.filter((it) => !isPlaceholderItem(it, { destName: dest.name }));
  items.length = 0;
  items.push(...cleaned);

  if (!items.length) {
    const pool = explorePoolNames(dest).filter(
      (n) =>
        !alreadyUsed(plan, n) &&
        (!plan.hotel || placesNearAnchor(dest, n, plan.hotel, SAME_AREA_MAX_MI)),
    );
    const pick =
      (focus === 'hiking' && pool.find((n) => isTrailStopName(n))) ||
      (focus === 'outdoors' &&
        pool.find(
          (n) =>
            isHeadlineScenicDrive(n) || /\b(lookout|viewpoint|falls|springs|vista|lake|overlook)\b/i.test(n),
        )) ||
      pool.find((n) => !isTrailStopName(n)) ||
      pool[0];
    if (pick) {
      markUsed(plan, pick);
      items.push(pick);
    }
  }

  // Keep backpacking labeled backpacking; otherwise label from stops
  // (dockyard/fort -> sightseeing, beach -> beach).
  // Hiking days need at least one real trail — roads never count.
  let shownFocus =
    focus === 'backpacking' ? 'backpacking' : inferDayFocus(items, focus);
  if (shownFocus === 'hiking' && !itemsHaveTrailStop(items, route)) {
    shownFocus = 'outdoors';
  }
  if (route && (isScenicDriveName(route.name) || route.activity === 'scenic_drive')) {
    if (shownFocus === 'hiking') shownFocus = 'outdoors';
  }

  const title = theme && dayNum !== 1 && dayNum !== totalDays
    ? theme.title
    : dayTitle(dest, dayNum, totalDays, shownFocus, route, theme ? [theme.title] : items);

  const tips = tipForFocus(shownFocus, plan.weights);
  // Inter-island logistics tip when a stop is clearly on Barbuda (not "…Antigua and Barbuda" labels).
  for (const it of items) {
    const label = String(it);
    if (
      /\bantigua\b/i.test(dest.name) &&
      /\bbarbuda\b/i.test(label) &&
      !/\bantigua\b/i.test(label) &&
      !/^barbuda$/i.test(dest.name)
    ) {
      tips.unshift(
        'Barbuda is a separate island — budget a ferry (~90 min) or short flight, or keep the day on Antigua.',
      );
      break;
    }
  }

  const driveRoute = route && (isScenicDriveName(route.name) || route.activity === 'scenic_drive');
  return {
    day: dayNum,
    title,
    focus: shownFocus,
    items: items.slice(0, 5),
    route,
    segment: null,
    routeMeta: route
      ? {
          name: route.name,
          kind: driveRoute ? 'scenic-drive' : 'day-hike',
          difficulty: route.difficulty,
        }
      : null,
    tips: tips.slice(0, 4),
    pacing: route && isHardHike(route) && !driveRoute ? 'hard' : 'normal',
  };
}

/** Keep the day focus label honest about the scheduled items. */
export function inferDayFocus(items = [], fallback = 'sightseeing') {
  const text = (items || []).join(' ').toLowerCase();
  if (!text.trim()) return fallback;
  // Preserve an explicit backpacking day (multi-night trail segments).
  if (fallback === 'backpacking' || /\bbackpacking\b/.test(text)) {
    return 'backpacking';
  }
  const hasDrive = itemsHaveScenicDrive(items);
  const hasTrail = itemsHaveTrailStop(items);
  // Roads / scenic drives are outdoors — never hiking.
  if (hasDrive && !hasTrail) {
    if (fallback === 'hiking') return 'outdoors';
    if (/\b(scenic|drive|road|byway|parkway|highway)\b/.test(text)) return 'outdoors';
  }
  // Real trail wording only — ignore "Road" / "Drive" false positives.
  const hasHike =
    hasTrail ||
    (/\b(\d+(\.\d+)?\s*mi|trail|hike|trek|summit|peak)\b/.test(text) && !hasDrive);
  // Keep allocated hiking days as hiking only when a real trail stop is present.
  if (fallback === 'hiking' && hasHike && hasTrail) return 'hiking';
  if (fallback === 'hiking' && hasHike && !hasDrive) return 'hiking';
  if (hasHike && hasTrail && !/\bsnorkel|beach day\b/.test(text)) {
    return 'hiking';
  }
  // Beach / snorkel stops win over a soft plantation tag on the same day.
  if (
    /\b(beach|snorkel(?:ing)?|reef|stingray)\b/.test(text) &&
    !/\b(fort|dockyard|naval)\b/.test(text)
  ) {
    if (/\b(resort day|all meals at|couples spa|beach cabana)\b/.test(text)) return 'resort';
    return 'beach';
  }
  // Historic harbour/dockyard/fort — not "beach" just because a harbour is on the coast.
  if (/\b(fort|dockyard|ruins|heritage|landmark|castle|monument|plantation|windmill|naval)\b/.test(text)) {
    return 'sightseeing';
  }
  if (/\b(resort day|all meals at|couples spa|beach cabana)\b/.test(text)) {
    return 'resort';
  }
  if (/\b(beach|snorkel(?:ing)?|reef|catamaran|sail(?:ing)?|swim(?:ming)?|stingray|resort|spa|relax)\b/.test(text)) {
    return 'beach';
  }
  if (/\b(museum|gallery|cathedral|temple|old town|market|neighborhood|district|nightlife|dinner|food)\b/.test(text)) {
    return 'city';
  }
  if (/\b(lookout|viewpoint|park|garden|lake|falls|forest|nature|drive|scenic|heights|sunset|road)\b/.test(text)) {
    return 'outdoors';
  }
  return fallback === 'hiking' && !hasTrail ? 'outdoors' : fallback;
}

/** Export for tests / AI merge. */
export { placeCanonicalKey, placesAreSame };

function dayTitle(dest, dayNum, totalDays, focus, route, ideaSlice) {
  const place = dest.name.split(/&|,/)[0].trim();
  if (dayNum === 1 || focus === 'travel' && dayNum === 1) return `Arrive in ${place}`;
  if (dayNum === totalDays) return `Departure from ${place}`;
  if (focus === 'travel') {
    return dayNum === 1 ? `Arrive in ${place}` : `Departure from ${place}`;
  }
  if (route) {
    const routeName = String(route.name || '').replace(/\s+scenic drive$/i, '').trim();
    if (isScenicDriveName(route.name) || route.activity === 'scenic_drive') {
      return `Scenic drive: ${shortLabel(routeName)}`;
    }
    if (isTrailStopName(route.name) || route.activity === 'hiking') {
      return shortLabel(route.name);
    }
    return shortLabel(route.name);
  }
  const firstRaw = String(ideaSlice[0] || '').split('—')[0].trim();
  if (isScenicDriveName(firstRaw)) {
    return dayTitleForFocus('outdoors', firstRaw);
  }
  // Hiking titles need a real trail as the primary stop.
  if (focus === 'hiking' && firstRaw && !isTrailStopName(firstRaw)) {
    const trail = (ideaSlice || [])
      .map((x) => String(x || '').split('—')[0].trim())
      .find((x) => isTrailStopName(x));
    if (trail) return dayTitleForFocus('hiking', trail);
    return dayTitleForFocus('outdoors', firstRaw);
  }
  return dayTitleForFocus(focus, firstRaw);
}

function shortLabel(text) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (s.length <= 48) return s;
  return `${s.slice(0, 45)}…`;
}

function tipForFocus(focus, weights = {}) {
  if (focus === 'travel') {
    return ['Keep travel days light — save the big hike for a full day.', 'Build in buffer for check-in and packing.'];
  }
  // Never attach hike/trail tips to beach or relax days.
  if (focus === 'resort') {
    return [
      'Keep the day unhurried — spa, beach, and resort dining.',
      'Book spa slots early on honeymoon / peak weeks.',
    ];
  }
  if (focus === 'beach' || focus === 'relax') {
    const tips = [
      'Pack reef-safe sunscreen and water shoes.',
      'Save late afternoon for a sunset lookout or quiet beach.',
    ];
    if ((weights.beach || 0) >= 30) {
      tips.push('Leave open time for resort pool or spa.');
    }
    return tips;
  }
  const map = {
    sightseeing: ['Buy timed tickets where needed.', 'Start popular sights early.'],
    hiking: ['Check trail conditions and weather.', 'Carry water and layers.'],
    outdoors: ['Pack sun and rain protection.', 'Leave No Trace.'],
    city: ['Mix big sights with neighborhood wandering.', 'Reserve one popular dinner.'],
    backpacking: ['Confirm permits.', 'Know bail-out points.'],
  };
  return [...(map[focus] || [])];
}

export function formatMoney(n) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(Math.round(n));
}
