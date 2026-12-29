/**
 * Drive-mode estimates: distance/time, fuel, overnight stops, island checks.
 * Uses public OSRM when available; falls back to haversine × 1.25.
 */

export const DEFAULT_HOME = {
  label: 'Katy, TX',
  lat: 29.7858,
  lon: -95.8245,
  nearAirport: 'IAH',
};

export const DEFAULT_MPG = 25;
export const DEFAULT_GAS_PRICE = 3.1;
/** Hours of driving before we recommend an overnight stop. */
export const DRIVE_OVERNIGHT_HOURS = 9.5;
/** Average highway speed for fallback time estimates. */
export const FALLBACK_MPH = 55;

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
 * Overseas / island destinations that cannot be driven from the US mainland.
 */
export function isNotDrivable(dest, home = DEFAULT_HOME) {
  if (!dest) return { ok: false, reason: 'No destination selected.' };
  const blob = `${dest.name || ''} ${dest.region || ''} ${dest.country || ''} ${dest.kind || ''} ${dest.extract || ''}`.toLowerCase();

  if (dest.country === 'INTL' || dest.country === 'International') {
    // Contiguous Canada/Mexico can be driven; islands and overseas cannot.
    if (/\b(canada|mexico|ontario|quebec|alberta|british columbia|baja|sonora)\b/.test(blob)) {
      return { ok: true, reason: null };
    }
    return {
      ok: false,
      reason: `${dest.name} is overseas or on an island — you cannot drive there from ${home.label || 'home'}. Fly instead.`,
    };
  }

  if (
    /\b(antigua|barbuda|barbados|jamaica|bahamas|hawaii|hawaii|caribbean|archipelago|maldives|fiji|puerto rico|usvi|virgin islands|guam|samoa)\b/.test(
      blob,
    )
  ) {
    return {
      ok: false,
      reason: `${dest.name} is an island destination — driving from ${home.label || 'home'} isn't possible. Fly into the local airport instead.`,
    };
  }

  if (dest.lat == null || dest.lon == null) {
    return { ok: false, reason: 'No map coordinates for this place — cannot estimate a drive.' };
  }

  // Alaska / Hawaii US edge cases
  if (/\balaska\b/.test(blob) && home.lat < 50) {
    return {
      ok: false,
      reason: 'Alaska usually needs a ferry or flight from the lower 48 — treat this as a fly trip.',
    };
  }

  return { ok: true, reason: null };
}

export function estimateFuelCost(distanceMi, { mpg = DEFAULT_MPG, gasPrice = DEFAULT_GAS_PRICE } = {}) {
  const mi = Math.max(0, Number(distanceMi) || 0);
  const m = Math.max(5, Number(mpg) || DEFAULT_MPG);
  const price = Math.max(0.5, Number(gasPrice) || DEFAULT_GAS_PRICE);
  const gallons = mi / m;
  return {
    gallons: Math.round(gallons * 10) / 10,
    fuelCost: Math.round(gallons * price),
    mpg: m,
    gasPrice: price,
  };
}

/**
 * Overnight stops for a one-way drive over ~9–10 hours.
 * Returns count of nights on the road (each way).
 */
export function overnightStopsForHours(hoursOneWay) {
  const h = Math.max(0, Number(hoursOneWay) || 0);
  if (h <= DRIVE_OVERNIGHT_HOURS) return { nights: 0, stops: [] };
  const nights = Math.max(1, Math.ceil(h / DRIVE_OVERNIGHT_HOURS) - 1);
  const stops = [];
  for (let i = 1; i <= nights; i++) {
    const frac = i / (nights + 1);
    stops.push({
      label: `Overnight stop ${i}`,
      fractionAlong: frac,
      tip: `Plan a hotel around hour ${Math.round(frac * h)} of the drive.`,
    });
  }
  return { nights, stops };
}

/** Straight-line × 1.25 fallback when OSRM is unavailable. */
export function estimateDriveFallback(home, dest) {
  const straight = haversineMi(home, dest);
  if (straight == null) return null;
  const distanceMi = Math.round(straight * 1.25);
  const hours = Math.round((distanceMi / FALLBACK_MPH) * 10) / 10;
  return {
    distanceMi,
    durationHours: hours,
    durationText: formatDriveDuration(hours),
    source: 'estimate',
    geometry: null,
  };
}

export function formatDriveDuration(hours) {
  const h = Math.max(0, Number(hours) || 0);
  const whole = Math.floor(h);
  const mins = Math.round((h - whole) * 60);
  if (whole <= 0) return `${mins} min`;
  if (mins === 0) return `${whole} hr`;
  return `${whole} hr ${mins} min`;
}

/**
 * Query public OSRM for driving route. Falls back to estimateDriveFallback.
 */
export async function fetchDriveRoute(home, dest, { timeoutMs = 8000 } = {}) {
  const check = isNotDrivable(dest, home);
  if (!check.ok) {
    return { ok: false, notDrivable: true, reason: check.reason, route: null };
  }
  if (home?.lat == null || dest?.lat == null) {
    return { ok: false, notDrivable: false, reason: 'Missing coordinates', route: null };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const url =
      `https://router.project-osrm.org/route/v1/driving/` +
      `${home.lon},${home.lat};${dest.lon},${dest.lat}?overview=false&alternatives=false`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`OSRM ${res.status}`);
    const data = await res.json();
    const route = data.routes?.[0];
    if (!route) throw new Error('no route');
    const distanceMi = Math.round((route.distance / 1609.344) * 10) / 10;
    const durationHours = Math.round((route.duration / 3600) * 10) / 10;
    return {
      ok: true,
      notDrivable: false,
      reason: null,
      route: {
        distanceMi,
        durationHours,
        durationText: formatDriveDuration(durationHours),
        source: 'osrm',
        geometry: null,
      },
    };
  } catch {
    const fallback = estimateDriveFallback(home, dest);
    if (!fallback) {
      return { ok: false, notDrivable: false, reason: 'Could not estimate drive', route: null };
    }
    return { ok: true, notDrivable: false, reason: null, route: fallback };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Full round-trip drive cost breakdown for a trip.
 */
export function estimateDriveTripCost(dest, nights, opts = {}) {
  const home = opts.home || DEFAULT_HOME;
  const oneWay = opts.route || estimateDriveFallback(home, dest);
  if (!oneWay) {
    return null;
  }
  const roundTripMi = oneWay.distanceMi * 2;
  const fuel = estimateFuelCost(roundTripMi, {
    mpg: opts.mpg ?? DEFAULT_MPG,
    gasPrice: opts.gasPrice ?? DEFAULT_GAS_PRICE,
  });
  const overnight = overnightStopsForHours(oneWay.durationHours);
  // Round-trip overnight lodging on the road (both directions)
  const overnightLodging = overnight.nights * 2 * (opts.overnightNightly || 110);
  const lodging = (Number(dest.nightlyLodging) || 0) * Math.max(1, Number(nights) || 1);
  const days = Math.max(1, Number(nights) || 1) + 1;
  const food = (Number(dest.dailyFood) || 0) * days;
  const activities = (Number(dest.dailyActivities) || 0) * Math.max(1, Number(nights) || 1);
  const localTransport = Number(dest.transportIn) || 0;
  const total = lodging + food + activities + localTransport + fuel.fuelCost + overnightLodging;

  return {
    mode: 'drive',
    homeLabel: home.label || 'Home',
    oneWayMi: oneWay.distanceMi,
    roundTripMi,
    durationHours: oneWay.durationHours,
    durationText: oneWay.durationText,
    source: oneWay.source,
    ...fuel,
    overnightNightsEachWay: overnight.nights,
    overnightStops: overnight.stops,
    overnightLodging,
    lodging,
    food,
    activities,
    transport: localTransport,
    localTransport,
    flights: 0,
    driveFuel: fuel.fuelCost,
    total,
    perNight: Math.round(total / Math.max(1, Number(nights) || 1)),
    days,
    isEstimate: true,
    notDrivable: false,
  };
}

/**
 * Suggest a few road-trip waypoints for long US drives (name + approx coords).
 * Deterministic midpoints — not a live POI search.
 */
export function suggestRoadTripStops(home, dest, hoursOneWay) {
  if (!home || !dest || hoursOneWay < DRIVE_OVERNIGHT_HOURS) return [];
  const stops = [];
  const n = hoursOneWay >= 16 ? 2 : 1;
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1);
    stops.push({
      name: i === 1 ? 'Scenic highway stop' : 'Second overnight town',
      lat: home.lat + (dest.lat - home.lat) * t,
      lon: home.lon + (dest.lon - home.lon) * t,
      kind: 'roadtrip',
      category: 'drive',
      description: `Stretch-and-fuel stop about ${Math.round(t * 100)}% of the way to ${dest.name}.`,
      durationHours: 1,
    });
  }
  return stops;
}

/**
 * Prepend/append drive days to a destination itinerary.
 */
export function wrapItineraryWithDriveDays(itinerary, dest, driveCost, roadStops = []) {
  const days = [...(itinerary || [])];
  const place = (dest?.name || 'destination').split(/&|,/)[0].trim();
  const outHours = driveCost?.durationHours || 0;
  const overnight = overnightStopsForHours(outHours);
  const driveOutItems = [
    `Drive from ${driveCost?.homeLabel || 'home'} (~${driveCost?.durationText || '?'}, ${driveCost?.oneWayMi || '?'} mi).`,
    overnight.nights
      ? `Plan ${overnight.nights} overnight stop${overnight.nights > 1 ? 's' : ''} — this leg is ~${driveCost?.durationText || `${Math.round(outHours)} hr`}, over the ~${DRIVE_OVERNIGHT_HOURS}-hour same-day comfort limit.`
      : 'Same-day arrival if you leave early.',
    ...roadStops.slice(0, 2).map((s) => s.name),
  ];
  const driveBackItems = [
    `Drive home (~${driveCost?.durationText || '?'}, ${driveCost?.oneWayMi || '?'} mi).`,
    overnight.nights ? 'Mirror your outbound overnight plan on the return.' : 'Leave with buffer for traffic.',
  ];

  const driveOut = {
    day: 1,
    title: `Drive to ${place}`,
    focus: 'outdoors',
    items: driveOutItems,
    tips: ['Pack snacks and a full tank.', 'Share live location with someone at home.'],
    pacing: 'travel',
    segment: null,
    route: null,
    routeMeta: { kind: 'drive', name: 'Outbound drive' },
    stops: roadStops
      .filter((s) => s.lat != null)
      .map((s) => ({ name: s.name, lat: s.lat, lon: s.lon }))
      .slice(0, 3),
  };
  const driveBack = {
    day: days.length + 2,
    title: `Drive home from ${place}`,
    focus: 'outdoors',
    items: driveBackItems,
    tips: ['Check weather and road closures before you leave.'],
    pacing: 'travel',
    segment: null,
    route: null,
    routeMeta: { kind: 'drive', name: 'Return drive' },
  };

  // Shift existing day numbers
  const middle = days.map((d, i) => ({ ...d, day: i + 2 }));
  return [driveOut, ...middle, driveBack].map((d, i) => ({ ...d, day: i + 1 }));
}

/**
 * Score how drive-friendly a destination is given max hours and home.
 */
export function driveFitScore(dest, home, maxHours = 12) {
  const check = isNotDrivable(dest, home);
  if (!check.ok) return 0;
  const est = estimateDriveFallback(home, dest);
  if (!est) return 30;
  if (est.durationHours <= maxHours * 0.6) return 100;
  if (est.durationHours <= maxHours) return 75;
  if (est.durationHours <= maxHours * 1.3) return 40;
  return 10;
}

export { haversineMi as driveHaversineMi };
