/**
 * Score destinations against user preferences (weighted activities + budget + nights + region).
 */

const ACTIVITY_IDS = ['sightseeing', 'hiking', 'outdoors', 'city', 'backpacking'];

const EVEN_WEIGHTS = Object.fromEntries(ACTIVITY_IDS.map((id) => [id, 20]));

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

  return {
    ...incoming,
    nights,
    budget: Number(incoming.budget) > 0 ? Number(incoming.budget) : budget,
    region,
    weights: normalizeWeights(weights),
  };
}

/**
 * Invert a destination's activity profile into slider weights + region + budget band.
 * Uses the same normalizeWeights / scoreDestination model as the recommender.
 */
export function suggestPrefsForDestination(dest, nights = 4) {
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

  const cost = estimateTripCost(dest, nightsSafe, { homeAirport: 'IAH' });
  // Sensible budget band: estimated total (incl. flights from IAH) + ~15%, rounded to $100
  const budget = Math.max(400, Math.ceil((cost.total * 1.15) / 100) * 100);

  const prefs = {
    budget,
    region,
    nights: nightsSafe,
    weights: weightsForSliders,
  };

  const scored = scoreDestination(dest, prefs);
  const weightSummary = ACTIVITY_IDS.filter((id) => (weightsForSliders[id] || 0) >= 5)
    .sort((a, b) => weightsForSliders[b] - weightsForSliders[a])
    .slice(0, 4)
    .map((id) => {
      const label = id === 'city' ? 'City' : id.charAt(0).toUpperCase() + id.slice(1);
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
export function estimateFlightCost(dest, homeAirport = 'IAH') {
  const home = HOME_AIRPORTS[String(homeAirport || 'IAH').toUpperCase()] || HOME_AIRPORTS.IAH;
  const destPt =
    dest?.lat != null
      ? { lat: dest.lat, lon: dest.lon }
      : dest?.country === 'INTL'
        ? { lat: 48.8, lon: 2.3 }
        : { lat: 39.8, lon: -101.5 };
  const mi = haversineMi(home, destPt);
  let roundTrip;
  if (mi == null) {
    roundTrip = dest?.country === 'INTL' ? 900 : 380;
  } else if (dest?.country === 'INTL' || mi > 2500) {
    roundTrip = Math.round(Math.min(1600, Math.max(550, mi * 0.18)));
  } else if (mi < 400) {
    roundTrip = 180;
  } else {
    roundTrip = Math.round(Math.min(650, Math.max(220, mi * 0.14)));
  }
  return {
    flights: roundTrip,
    homeAirport: home.code,
    homeCity: home.city,
    estimatedMiles: mi != null ? Math.round(mi) : null,
  };
}

export function estimateTripCost(dest, nights, opts = {}) {
  const nightsSafe = Math.max(1, Number(nights) || 1);
  const days = tripDayCount(nightsSafe);
  const lodging = dest.nightlyLodging * nightsSafe;
  const food = dest.dailyFood * days;
  const activities = dest.dailyActivities * nightsSafe;
  const localTransport = dest.transportIn;
  const flight = estimateFlightCost(dest, opts.homeAirport || 'IAH');
  const subtotalGround = lodging + food + activities + localTransport;
  const total = subtotalGround + flight.flights;
  return {
    lodging,
    food,
    activities,
    transport: localTransport,
    localTransport,
    flights: flight.flights,
    homeAirport: flight.homeAirport,
    homeCity: flight.homeCity,
    estimatedFlightMiles: flight.estimatedMiles,
    subtotalGround,
    total,
    perNight: Math.round(total / nightsSafe),
    days,
    isEstimate: true,
  };
}

/** Compare estimated total to user budget. */
export function budgetComparison(cost, budget) {
  const b = Math.max(0, Number(budget) || 0);
  const total = Number(cost?.total) || 0;
  if (b <= 0) {
    return { status: 'unknown', delta: 0, label: 'Set a budget to compare', pct: null };
  }
  const delta = total - b;
  if (delta <= -b * 0.1) {
    return {
      status: 'under',
      delta,
      label: `About ${formatMoney(Math.abs(delta))} under budget`,
      pct: Math.round((total / b) * 100),
    };
  }
  if (delta <= 0) {
    return {
      status: 'fits',
      delta,
      label: 'Fits your budget',
      pct: Math.round((total / b) * 100),
    };
  }
  if (delta <= b * 0.15) {
    return {
      status: 'over',
      delta,
      label: `About ${formatMoney(delta)} over budget`,
      pct: Math.round((total / b) * 100),
    };
  }
  return {
    status: 'well_over',
    delta,
    label: `About ${formatMoney(delta)} over budget`,
    pct: Math.round((total / b) * 100),
  };
}

export const HARD_HIKE_MI = 10;
export const EASY_HIKE_MI = 6;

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
    const destScore = dest.scores[key] ?? 0;
    const contribution = (destScore * weightPct) / 100;
    activityScore += contribution;
    breakdown.push({
      key,
      weight: Math.round(weightPct),
      destScore,
      contribution: Math.round(contribution),
    });
  }

  const cost = estimateTripCost(dest, nights, { homeAirport: prefs.homeAirport || 'IAH' });
  let budgetFit = 100;
  let budgetNote = 'Comfortably within budget';
  if (budget > 0) {
    const ratio = cost.total / budget;
    if (ratio <= 0.85) {
      budgetFit = 100;
      budgetNote = 'Well within your budget';
    } else if (ratio <= 1.0) {
      budgetFit = 85;
      budgetNote = 'Fits your budget';
    } else if (ratio <= 1.15) {
      budgetFit = 55;
      budgetNote = 'Slightly over budget (estimate)';
    } else if (ratio <= 1.4) {
      budgetFit = 30;
      budgetNote = 'Over budget — consider fewer nights or lower lodging';
    } else {
      budgetFit = 10;
      budgetNote = 'Well over budget for this trip length';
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

  const match = activityScore * 0.7 + budgetFit * 0.2 + routeFit * 0.1;
  breakdown.sort((a, b) => b.contribution - a.contribution);

  return {
    match: Math.round(Math.min(100, Math.max(0, match))),
    activityScore: Math.round(activityScore),
    budgetFit,
    budgetNote,
    routeFit,
    routeNote,
    cost,
    breakdown,
    why: buildWhy(breakdown, budgetNote, routeNote),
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
  const wantsHiking = (weights.hiking || 0) >= 15 || (weights.outdoors || 0) >= 25;

  let selected = [];
  if (wantsBackpacking) {
    const bp = pickBackpackingRoute(dest, prefs.nights);
    if (bp) selected.push(bp);
  }
  if (wantsHiking) {
    const dayHikes = routes.filter(
      (r) => r.activity === 'hiking' && !selected.find((s) => s.id === r.id),
    );
    selected.push(...dayHikes.slice(0, 2));
  }
  if (!selected.length && routes.length) selected = routes.slice(0, 2);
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

export function buildItinerary(dest, prefs) {
  const nights = Math.max(1, Number(prefs.nights) || 1);
  const days = tripDayCount(nights);
  const weights = normalizeWeights(prefs.weights);
  const routes = pickRoutesForTrip(dest, prefs);
  const orderedTypes = Object.entries(weights)
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);

  const bpRoute = routes.find((r) => r.activity === 'backpacking');

  if (bpRoute && (weights.backpacking || 0) >= 25) {
    return buildBackpackingItinerary(dest, bpRoute, nights, days, orderedTypes, routes, weights);
  }

  const usedRouteIds = new Set();
  const usedAttractions = new Set();
  let routeCursor = 0;
  const daysOut = [];
  let prevHardHike = false;
  for (let d = 1; d <= days; d++) {
    // Skip hard day hikes the day after another hard hike (realistic pacing)
    const routePool = prevHardHike ? routes.filter((r) => !isHardHike(r)) : routes;
    const day = makeVarietyDay(
      dest,
      d,
      days,
      orderedTypes,
      routePool,
      weights,
      routeCursor,
      usedRouteIds,
      usedAttractions,
    );
    if (day._routeUsed && day.route) {
      usedRouteIds.add(day.route.id);
      routeCursor++;
      prevHardHike = isHardHike(day.route);
    } else {
      prevHardHike = false;
    }
    for (const a of day._usedAttractions || []) usedAttractions.add(a);
    daysOut.push(day);
  }
  return daysOut.map(({ _routeUsed, _usedAttractions, ...rest }, i) => ({ ...rest, day: i + 1 }));
}

function buildBackpackingItinerary(dest, route, nights, days, orderedTypes, routes, weights) {
  const segments = route.segments?.length
    ? route.segments
    : synthesizeSegments(route);

  const daysOut = [];

  // Fit segments into available days: prefer using all segments when days >= segments.
  // Extra days become pre-trip staging and/or post-trek recovery.
  let preDays = 0;
  let postDays = 0;
  if (days > segments.length) {
    const extra = days - segments.length;
    // Keep at least one recovery/town day after when we have room; otherwise front-load staging.
    postDays = Math.min(extra, Math.max(1, Math.ceil(extra / 2)));
    preDays = extra - postDays;
  }

  let segSlice = segments;
  if (days < segments.length) {
    // Trip too short for full route — compress by taking a contiguous window of days
    // that still starts with trailhead access and ends with an exit-ish day.
    segSlice = compressSegments(segments, days);
    preDays = 0;
    postDays = 0;
  }

  let dayNum = 1;
  for (let i = 0; i < preDays; i++) {
    daysOut.push({
      day: dayNum++,
      title: i === 0 ? `Arrive ${dest.name.split('&')[0].trim()}` : 'Gear check & staging',
      focus: 'backpacking',
      items: [
        `Settle in near the gateway for ${route.name}.`,
        `Confirm permits, weather, and ${route.transport?.notes || 'logistics'}.`,
        `Trailhead transport plan: ${route.transport?.toTrailhead || 'Local transfer to trailhead.'}`,
        ...(dest.itineraryIdeas.city || dest.itineraryIdeas.sightseeing || []).slice(0, 1),
      ],
      segment: null,
      routeMeta: {
        name: route.name,
        kind: 'staging',
        transport: route.transport?.toTrailhead,
      },
      tips: ['Double-check hut/camp reservations.', 'Buy any last fuel or food.'],
    });
  }

  segSlice.forEach((seg, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === segSlice.length - 1;
    daysOut.push({
      day: dayNum++,
      title: seg.title,
      focus: 'backpacking',
      items: [
        `${seg.start} → ${seg.end}`,
        `Sleep: ${seg.sleep}`,
        seg.notes,
        isFirst && route.transport?.toTrailhead
          ? `Getting there: ${route.transport.toTrailhead}`
          : null,
        isLast && route.transport?.fromTrailhead
          ? `Getting out: ${route.transport.fromTrailhead}`
          : null,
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
    });
  });

  const usedOnTrail = new Set(
    daysOut.flatMap((d) => (d.items || []).map((x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, ''))),
  );
  const dayHikeRoutes = (dest.routes || []).filter((r) => r.activity === 'hiking');
  const easyHikeNames = dayHikeRoutes
    .filter((r) => (r.distanceMi || 0) > 0 && (r.distanceMi || 0) < EASY_HIKE_MI)
    .map((r) => r.name);
  const hardHikeNames = dayHikeRoutes.filter((r) => isHardHike(r)).map((r) => r.name);
  const softAttractions = [
    ...(dest.itineraryIdeas?.sightseeing || []),
    ...(dest.itineraryIdeas?.outdoors || []),
    ...(dest.itineraryIdeas?.city || []),
  ].filter((name, idx, arr) => {
    const key = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!key || usedOnTrail.has(key)) return false;
    // Don't treat hard hike names as "recovery attractions"
    if (hardHikeNames.some((h) => h.toLowerCase() === String(name).toLowerCase())) return false;
    return arr.findIndex((x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '') === key) === idx;
  });

  // Last trek segment mileage — if long, first post day must be rest-only
  const lastSegMi = Number(segSlice[segSlice.length - 1]?.distanceMi) || 0;
  const needHardRest = lastSegMi >= HARD_HIKE_MI || segSlice.length >= 2;

  for (let i = 0; i < postDays; i++) {
    const isRestDay = i === 0 && needHardRest;
    let picks = [];
    let title;
    let focus;
    if (isRestDay) {
      // No big hike the day after a multi-day trek
      picks = [
        'Shower, laundry, and a big meal after the trek.',
        ...softAttractions.splice(0, 2),
        ...easyHikeNames.splice(0, 1),
      ].filter(Boolean);
      title = 'Rest & recovery day';
      focus = 'outdoors';
    } else if (i === 1 && hardHikeNames.length && (weights.hiking || 0) >= 20) {
      // Hard day hikes only after at least one rest day
      picks = [hardHikeNames.shift(), ...softAttractions.splice(0, 2)].filter(Boolean);
      title = picks[0] || 'Scenic day hike';
      focus = 'hiking';
    } else {
      picks = [
        ...easyHikeNames.splice(0, 1),
        ...softAttractions.splice(0, 2),
      ].filter(Boolean);
      title = picks[0] || 'Easy explore day';
      focus = orderedTypes[i % orderedTypes.length] || 'sightseeing';
    }
    daysOut.push({
      day: dayNum++,
      title,
      focus,
      items: picks.length ? picks : ['Easy town / valley time — keep mileage low.'],
      segment: null,
      routeMeta: null,
      tips: isRestDay
        ? ['Rest day after the trek — skip long day hikes.', 'Stretch and rehydrate.']
        : ['Keep daily mileage realistic.', 'Practice Leave No Trace.'],
      pacing: isRestDay ? 'rest' : 'light',
    });
  }

  // Guarantee exact day count — never attach hard day hikes immediately after trek
  const usedRouteIds = new Set(
    (routes || []).filter((r) => r.activity === 'backpacking').map((r) => r.id),
  );
  const usedAttractionsPad = new Set(usedOnTrail);
  while (daysOut.length < days) {
    const day = makeVarietyDay(
      dest,
      daysOut.length + 1,
      days,
      needHardRest
        ? orderedTypes.filter((t) => t !== 'hiking' && t !== 'backpacking')
        : orderedTypes,
      routes.filter((r) => !isHardHike(r)),
      weights,
      0,
      usedRouteIds,
      usedAttractionsPad,
    );
    if (day.route) usedRouteIds.add(day.route.id);
    for (const a of day._usedAttractions || []) usedAttractionsPad.add(a);
    daysOut.push(day);
  }

  return daysOut.slice(0, days).map(({ _routeUsed, _usedAttractions, ...rest }, i) => ({
    ...rest,
    day: i + 1,
  }));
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
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function makeVarietyDay(
  dest,
  dayNum,
  totalDays,
  orderedTypes,
  routes,
  weights,
  routeCursor = 0,
  usedRouteIds = new Set(),
  usedAttractions = new Set(),
) {
  const focus = orderedTypes[(dayNum - 1) % orderedTypes.length] || 'sightseeing';
  const themes = dest.dayThemes || [];
  const urbanBias =
    (weights.city || 0) + (weights.sightseeing || 0);
  const trailBias =
    (weights.hiking || 0) + (weights.outdoors || 0) + (weights.backpacking || 0);
  // Day themes are city/sightseeing narratives — only use when urban weights win
  const useTheme =
    themes.length &&
    urbanBias >= trailBias &&
    (focus === 'city' || focus === 'sightseeing');
  const theme = useTheme ? themes[(dayNum - 1) % themes.length] : null;

  const ideas = theme
    ? [...theme.items]
    : [...(dest.itineraryIdeas[focus] || dest.itineraryIdeas.sightseeing || [])];

  const items = [];
  const claimed = [];

  let route = null;
  let _routeUsed = false;
  if ((focus === 'hiking' || focus === 'outdoors') && routes.length && !theme) {
    const dayHikes = routes.filter((r) => r.activity === 'hiking');
    const pool = dayHikes.length ? dayHikes : routes.filter((r) => r.activity !== 'backpacking');
    const unused = pool.filter((r) => !usedRouteIds.has(r.id));
    if (unused.length) {
      route = unused[routeCursor % unused.length];
      _routeUsed = true;
      items.push(
        `${route.name} — ${route.distanceMi} mi, ${route.elevationFt.toLocaleString()} ft gain, ${route.difficulty}`,
      );
      items.push(route.summary);
      items.push(`Getting there: ${route.transport.toTrailhead}`);
    }
  }

  // Each attraction appears at most once across the trip
  const freshIdeas = ideas.filter((idea) => {
    const key = attractionKey(idea);
    if (!key || usedAttractions.has(key)) return false;
    // Also skip if already claimed this day
    if (claimed.includes(key)) return false;
    return true;
  });

  // Prefer idea pool matching focus; fall back to sightseeing/city for padding
  const focusPool = dest.itineraryIdeas?.[focus] || [];
  const pool = [
    ...freshIdeas,
    ...focusPool,
    ...(focus === 'city' || focus === 'sightseeing'
      ? [...(dest.itineraryIdeas?.sightseeing || []), ...(dest.itineraryIdeas?.city || [])]
      : [...(dest.itineraryIdeas?.outdoors || []), ...(dest.itineraryIdeas?.hiking || [])]),
  ].filter((idea, idx, arr) => {
    const key = attractionKey(idea);
    if (!key || usedAttractions.has(key) || claimed.includes(key)) return false;
    if (arr.findIndex((x) => attractionKey(x) === key) !== idx) return false;
    return true;
  });

  const take = route ? 2 : 3;
  for (const idea of pool) {
    if (claimed.length >= take) break;
    const key = attractionKey(idea);
    claimed.push(key);
    items.push(idea);
  }

  if (!items.length) {
    items.push(`Explore ${dest.name}`);
  }

  const title = theme
    ? theme.title
    : dayTitle(dest, dayNum, totalDays, focus, route, items);

  return {
    day: dayNum,
    title,
    focus,
    items: items.slice(0, 5),
    route,
    segment: null,
    routeMeta: route
      ? {
          name: route.name,
          kind: 'day-hike',
          difficulty: route.difficulty,
        }
      : null,
    tips: tipForFocus(focus),
    _routeUsed,
    _usedAttractions: claimed,
  };
}

function dayTitle(dest, dayNum, totalDays, focus, route, ideaSlice) {
  if (dayNum === 1) {
    const place = dest.highlights?.[0] || dest.name.split('&')[0].trim();
    return `Arrive — ${place}`;
  }
  if (dayNum === totalDays) {
    const last = ideaSlice[0] || dest.highlights?.[1] || 'Departure';
    return `Last day — ${shortLabel(last)}`;
  }
  if (route) return shortLabel(route.name);
  if (ideaSlice[0]) return shortLabel(ideaSlice[0]);
  const fallback = {
    sightseeing: dest.highlights?.[0] || 'Sightseeing',
    hiking: 'Trail day',
    outdoors: dest.highlights?.[1] || 'Outdoors',
    city: dest.itineraryIdeas?.city?.[0] || 'City explore',
    backpacking: 'On trail',
  };
  return shortLabel(fallback[focus] || 'Explore');
}

function shortLabel(text) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (s.length <= 48) return s;
  return `${s.slice(0, 45)}…`;
}

function tipForFocus(focus) {
  const map = {
    sightseeing: ['Buy timed tickets where needed.', 'Start popular sights early.'],
    hiking: ['Check trail conditions and weather.', 'Carry water and layers.'],
    outdoors: ['Pack sun and rain protection.', 'Leave No Trace.'],
    city: ['Mix big sights with neighborhood wandering.', 'Reserve one popular dinner.'],
    backpacking: ['Confirm permits.', 'Know bail-out points.'],
  };
  return map[focus] || [];
}

export function formatMoney(n) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(Math.round(n));
}
