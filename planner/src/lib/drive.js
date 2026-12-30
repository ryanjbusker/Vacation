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

/** Caribbean Antigua & Barbuda — not Antigua Guatemala. */
export function isCaribbeanAntigua(blob = '') {
  const s = String(blob).toLowerCase();
  if (/\bguatemala\b/.test(s)) return false;
  return /\bantigua and barbuda\b/.test(s) || (/\bbarbuda\b/.test(s) && !/\bguatemala\b/.test(s));
}

/**
 * Overseas / island destinations that cannot be driven from the US mainland.
 */
export function isNotDrivable(dest, home = DEFAULT_HOME) {
  if (!dest) return { ok: false, reason: 'No destination selected.' };
  const blob = `${dest.name || ''} ${dest.region || ''} ${dest.country || ''} ${dest.kind || ''} ${dest.extract || ''}`.toLowerCase();

  // Antigua Guatemala is inland Central America — drivable with effort, but still INTL.
  if (/\bguatemala\b/.test(blob) && /\bantigua\b/.test(blob)) {
    if (dest.country === 'INTL' || dest.country === 'International') {
      return {
        ok: false,
        reason: `${dest.name} is in Central America — treat this as a fly trip from ${home.label || 'home'} (or plan a long international drive separately).`,
      };
    }
  }

  if (dest.country === 'INTL' || dest.country === 'International') {
    if (/\b(canada|mexico|ontario|quebec|alberta|british columbia|baja|sonora)\b/.test(blob)) {
      return { ok: true, reason: null };
    }
    return {
      ok: false,
      reason: `${dest.name} is overseas or on an island — you cannot drive there from ${home.label || 'home'}. Fly instead.`,
    };
  }

  if (
    isCaribbeanAntigua(blob) ||
    /\b(barbados|jamaica|bahamas|hawaii|caribbean|archipelago|maldives|fiji|puerto rico|usvi|virgin islands|guam|samoa)\b/.test(
      blob,
    )
  ) {
    return {
      ok: false,
      reason: `${dest.name} is an island destination — driving from ${home.label || 'home'} isn't possible. Fly into the local airport instead.`,
    };
  }

  // Bare "Antigua" without Guatemala → Caribbean island
  if (/\bantigua\b/.test(blob) && !/\bguatemala\b/.test(blob) && (dest.kind === 'island' || /\bcaribbean|barbuda\b/.test(blob))) {
    return {
      ok: false,
      reason: `${dest.name} is an island destination — driving from ${home.label || 'home'} isn't possible. Fly into the local airport instead.`,
    };
  }

  if (dest.lat == null || dest.lon == null) {
    return { ok: false, reason: 'No map coordinates for this place — cannot estimate a drive.' };
  }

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
 * Query public OSRM for driving route (with simplified GeoJSON geometry).
 */
export async function fetchDriveRoute(home, dest, { timeoutMs = 10000 } = {}) {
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
      `${home.lon},${home.lat};${dest.lon},${dest.lat}?overview=simplified&geometries=geojson&alternatives=false`;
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
        geometry: route.geometry || null,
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
  const overnightLodging = overnight.nights * 2 * (opts.overnightNightly || 110);
  const nightsSafe = Math.max(1, Number(nights) || 1);
  const lodgingNightly =
    opts.lodgingNightly != null
      ? Number(opts.lodgingNightly)
      : opts.selectedHotel?.nightly != null
        ? Number(opts.selectedHotel.nightly)
        : Number(dest.nightlyLodging) || 0;
  const allInclusive = Boolean(opts.allInclusive || opts.selectedHotel?.allInclusive || dest.lodgingAllInclusive);
  const foodDaily = allInclusive
    ? 0
    : opts.foodDaily != null
      ? Number(opts.foodDaily)
      : Number(dest.dailyFood) || 0;
  const lodging = lodgingNightly * nightsSafe;
  const days = nightsSafe + 1;
  const food = foodDaily * days;
  const activities = (Number(dest.dailyActivities) || 0) * nightsSafe;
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
    lodgingNightly,
    lodgingNights: nightsSafe,
    lodgingHotel: opts.selectedHotel?.name || null,
    lodgingAllInclusive: allInclusive,
    food,
    foodDaily,
    foodDays: days,
    activities,
    transport: localTransport,
    localTransport,
    flights: 0,
    driveFuel: fuel.fuelCost,
    total,
    perNight: Math.round(total / nightsSafe),
    days,
    isEstimate: true,
    notDrivable: false,
  };
}

/**
 * Build road-trip stop suggestions from OSRM geometry samples + optional reverse-geocoded towns.
 * `towns` is an array of { name, lat, lon, tip? } aligned with overnight fractions.
 */
export function suggestRoadTripStops(home, dest, hoursOneWay, { geometry = null, towns = [] } = {}) {
  if (!home || !dest || hoursOneWay < DRIVE_OVERNIGHT_HOURS * 0.85) return [];
  const overnight = overnightStopsForHours(hoursOneWay);
  const n = Math.max(overnight.nights, hoursOneWay >= 16 ? 2 : 1);
  const stops = [];
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1);
    const town = towns[i - 1];
    let lat = town?.lat;
    let lon = town?.lon;
    if ((lat == null || lon == null) && geometry?.coordinates?.length) {
      const coords = geometry.coordinates;
      const idx = Math.min(coords.length - 1, Math.round(t * (coords.length - 1)));
      lon = coords[idx][0];
      lat = coords[idx][1];
    }
    if (lat == null || lon == null) {
      lat = home.lat + (dest.lat - home.lat) * t;
      lon = home.lon + (dest.lon - home.lon) * t;
    }
    stops.push({
      name: town?.name || `Highway stop ${i}`,
      lat,
      lon,
      kind: 'roadtrip',
      category: 'drive',
      description: town?.tip || `Stop about ${Math.round(t * 100)}% of the way to ${dest.name}.`,
      tip: town?.tip || null,
      durationHours: overnight.nights ? 10 : 1,
      fractionAlong: t,
    });
  }
  return stops;
}

/**
 * Replace first and last days of an itinerary with drive-out / drive-home.
 * Keeps total length = nights+1 (does NOT append extra days).
 */
export function wrapItineraryWithDriveDays(itinerary, dest, driveCost, roadStops = []) {
  const days = [...(itinerary || [])];
  if (!days.length) {
    days.push({
      day: 1,
      title: `Explore ${dest?.name || 'destination'}`,
      focus: 'outdoors',
      items: [],
      tips: [],
      pacing: 'normal',
    });
  }
  const place = (dest?.name || 'destination').split(/&|,/)[0].trim();
  const outHours = driveCost?.durationHours || 0;
  const overnight = overnightStopsForHours(outHours);
  const stopNames = roadStops.slice(0, 2).map((s) => s.name);
  const driveOutItems = [
    `Drive from ${driveCost?.homeLabel || 'home'} (~${driveCost?.durationText || '?'}, ${driveCost?.oneWayMi || '?'} mi).`,
    overnight.nights
      ? `Overnight in ${stopNames[0] || 'a highway town'} — this leg is ~${driveCost?.durationText || `${Math.round(outHours)} hr`} (over ~${DRIVE_OVERNIGHT_HOURS}h same-day comfort).`
      : 'Same-day arrival if you leave early.',
    ...stopNames.map((n, i) => (i === 0 && overnight.nights ? `Overnight stop: ${n}` : `Road stop: ${n}`)),
    ...(days[0]?.items || []).filter((it) => !/^(arrive|fly|settle|getting)/i.test(String(it))).slice(0, 1),
  ].filter(Boolean);

  const lastIdx = days.length - 1;
  const driveBackItems = [
    `Drive home (~${driveCost?.durationText || '?'}, ${driveCost?.oneWayMi || '?'} mi).`,
    overnight.nights
      ? `Mirror your outbound overnight (${stopNames[0] || 'highway town'}) on the return.`
      : 'Leave with buffer for traffic.',
    ...(days[lastIdx]?.items || []).filter((it) => !/^(depart|fly|drive home)/i.test(String(it))).slice(0, 1),
  ].filter(Boolean);

  const driveOut = {
    ...days[0],
    day: 1,
    title: `Drive to ${place}`,
    focus: 'outdoors',
    items: driveOutItems.slice(0, 5),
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
    ...days[lastIdx],
    day: days.length,
    title: `Drive home from ${place}`,
    focus: 'outdoors',
    items: driveBackItems.slice(0, 5),
    tips: ['Check weather and road closures before you leave.'],
    pacing: 'travel',
    segment: null,
    route: null,
    routeMeta: { kind: 'drive', name: 'Return drive' },
    stops: roadStops
      .filter((s) => s.lat != null)
      .map((s) => ({ name: s.name, lat: s.lat, lon: s.lon }))
      .slice(0, 2),
  };

  if (days.length === 1) {
    return [{ ...driveOut, day: 1 }];
  }

  const middle = days.slice(1, -1).map((d, i) => ({ ...d, day: i + 2 }));
  return [driveOut, ...middle, driveBack].map((d, i) => ({ ...d, day: i + 1 }));
}

export function driveFitScore(dest, home, maxHours = 12) {
  const check = isNotDrivable(dest, home);
  if (!check.ok) return 0;
  const est = estimateDriveFallback(home, dest);
  if (!est) return 30;
  if (est.durationHours <= maxHours * 0.6) return 100;
  if (est.durationHours <= maxHours) return 75;
  if (est.durationHours <= maxHours * 1.15) return 35;
  return 0;
}

/** Hard filter: true if one-way drive fits under maxHours. */
export function withinMaxDriveHours(dest, home, maxHours = 12) {
  if (driveFitScore(dest, home, maxHours) <= 0) return false;
  const est = estimateDriveFallback(home, dest);
  return Boolean(est && est.durationHours <= maxHours * 1.05);
}

export { haversineMi as driveHaversineMi };
