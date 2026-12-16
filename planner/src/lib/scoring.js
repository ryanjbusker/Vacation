/**
 * Score destinations against user preferences (weighted activities + budget + nights + region).
 */

export function normalizeWeights(weights) {
  const entries = Object.entries(weights);
  const sum = entries.reduce((acc, [, v]) => acc + Number(v || 0), 0);
  if (sum <= 0) {
    const equal = 100 / Math.max(entries.length, 1);
    return Object.fromEntries(entries.map(([k]) => [k, equal]));
  }
  return Object.fromEntries(entries.map(([k, v]) => [k, (Number(v) / sum) * 100]));
}

export function estimateTripCost(dest, nights) {
  const nightsSafe = Math.max(1, Number(nights) || 1);
  const lodging = dest.nightlyLodging * nightsSafe;
  const food = dest.dailyFood * nightsSafe;
  const activities = dest.dailyActivities * nightsSafe;
  const transport = dest.transportIn;
  const total = lodging + food + activities + transport;
  return {
    lodging,
    food,
    activities,
    transport,
    total,
    perNight: Math.round(total / nightsSafe),
  };
}

export function scoreDestination(dest, prefs) {
  const weights = normalizeWeights(prefs.weights);
  const nights = Math.max(1, Number(prefs.nights) || 1);
  const budget = Math.max(0, Number(prefs.budget) || 0);

  // Region filter is hard — excluded destinations get null score
  if (prefs.region === 'US' && dest.country !== 'US') {
    return null;
  }
  if (prefs.region === 'INTL' && dest.country !== 'INTL') {
    return null;
  }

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

  const cost = estimateTripCost(dest, nights);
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

  // Backpacking nights fit: boost if routes match trip length
  let routeFit = 70;
  let routeNote = null;
  const backpackingWeight = weights.backpacking || 0;
  const hikingWeight = weights.hiking || 0;
  const outdoorsWeight = weights.outdoors || 0;
  const outdoorFocus = backpackingWeight + hikingWeight + outdoorsWeight;

  if (backpackingWeight >= 20 && dest.routes?.length) {
    const bpRoutes = dest.routes.filter((r) => r.activity === 'backpacking');
    const matching = bpRoutes.filter(
      (r) => Math.abs(r.nights - nights) <= 1 || (r.nights <= nights && r.nights >= nights - 2),
    );
    if (matching.length) {
      routeFit = 100;
      routeNote = `Has backpacking routes suited to ~${nights} nights`;
    } else if (bpRoutes.length) {
      routeFit = 60;
      routeNote = 'Backpacking available; route length may need adjusting';
    } else {
      routeFit = 25;
      routeNote = 'Limited backpacking options here';
    }
  } else if (outdoorFocus >= 40 && dest.routes?.length) {
    routeFit = 90;
    routeNote = 'Strong trail & outdoors options';
  } else if (outdoorFocus >= 40) {
    routeFit = 50;
    routeNote = 'More city/sightseeing than trail-focused';
  }

  // Weighted blend: activity match dominates
  const match =
    activityScore * 0.7 +
    budgetFit * 0.2 +
    routeFit * 0.1;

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
    why: buildWhy(dest, breakdown, budgetNote, routeNote),
  };
}

function buildWhy(dest, breakdown, budgetNote, routeNote) {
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
  const nights = Math.max(1, Number(prefs.nights) || 1);
  const weights = normalizeWeights(prefs.weights);
  const routes = [...(dest.routes || [])];

  const wantsBackpacking = (weights.backpacking || 0) >= 15;
  const wantsHiking = (weights.hiking || 0) >= 15 || (weights.outdoors || 0) >= 25;

  let selected = [];

  if (wantsBackpacking) {
    const bp = routes
      .filter((r) => r.activity === 'backpacking')
      .map((r) => ({
        route: r,
        nightDelta: Math.abs(r.nights - nights),
        fits: r.nights <= nights,
      }))
      .sort((a, b) => {
        // Prefer routes that fit within nights, then closest length
        if (a.fits !== b.fits) return a.fits ? -1 : 1;
        return a.nightDelta - b.nightDelta;
      });
    if (bp[0]) selected.push(bp[0].route);
  }

  if (wantsHiking) {
    const dayHikes = routes.filter(
      (r) => r.activity === 'hiking' && !selected.find((s) => s.id === r.id),
    );
    selected.push(...dayHikes.slice(0, 2));
  }

  // If outdoors-heavy but nothing selected, take any routes
  if (!selected.length && routes.length) {
    selected = routes.slice(0, 2);
  }

  return selected;
}

export function buildItinerary(dest, prefs, scored) {
  const nights = Math.max(1, Number(prefs.nights) || 1);
  const days = nights; // nights stay → that many full-ish days of activities
  const weights = normalizeWeights(prefs.weights);
  const routes = pickRoutesForTrip(dest, prefs);

  // Order activity types by weight
  const orderedTypes = Object.entries(weights)
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);

  const daysOut = [];
  let routeCursor = 0;
  const bpRoute = routes.find((r) => r.activity === 'backpacking');

  // If backpacking dominates and we have a multi-night route, build a route-centric itinerary
  if (bpRoute && (weights.backpacking || 0) >= 25 && bpRoute.nights >= 1) {
    const trekNights = Math.min(bpRoute.nights, nights);
    // Day 0-ish: arrive + transport to trailhead
    daysOut.push({
      day: 1,
      title: 'Arrive & reach the trailhead',
      focus: 'backpacking',
      items: [
        `Travel into ${dest.name} and settle logistics.`,
        `Transport to trailhead: ${bpRoute.transport.toTrailhead}`,
        `Begin ${bpRoute.name} (${bpRoute.difficulty}; full route ~${bpRoute.distanceMi} mi over ${bpRoute.nights} trail nights).`,
        bpRoute.transport.notes,
      ],
      route: bpRoute,
      tips: ['Confirm permits and weather window.', 'Pack water and layers.'],
    });

    const segmentMi = Math.round(bpRoute.distanceMi / Math.max(trekNights, 1));
    const midDayNotes = [
      'Steady miles; watch weather windows on exposed sections.',
      'Mid-route: scenic high point or valley camp depending on itinerary.',
      'Conserve snacks and water for the final push tomorrow.',
    ];
    for (let d = 2; d < trekNights; d++) {
      const note = midDayNotes[(d - 2) % midDayNotes.length];
      daysOut.push({
        day: d,
        title: `${bpRoute.name} — day ${d}`,
        focus: 'backpacking',
        items: [
          `Continue ${bpRoute.name}: ~${segmentMi} mi segment (estimate).`,
          `Route totals ~${bpRoute.distanceMi} mi and ~${bpRoute.elevationFt.toLocaleString()} ft gain.`,
          note,
          bpRoute.summary,
        ],
        route: bpRoute,
        tips: ['Camp early if weather builds.', 'Practice Leave No Trace.'],
      });
    }

    // Final trek day: finish + transport out
    if (trekNights >= 2) {
      daysOut.push({
        day: trekNights,
        title: `Finish ${bpRoute.name}`,
        focus: 'backpacking',
        items: [
          `Complete remaining miles on ${bpRoute.name}.`,
          `Transport from trailhead: ${bpRoute.transport.fromTrailhead}`,
          bpRoute.transport.notes,
        ],
        route: bpRoute,
        tips: ['Build buffer time before transfers.', 'Confirm shuttle/bus schedules.'],
      });
    }

    if (trekNights < nights) {
      const exitDay = trekNights + 1;
      if (exitDay <= nights) {
        daysOut.push({
          day: exitDay,
          title: 'Recovery & local explore',
          focus: 'outdoors',
          items: [
            'Hot meal, shower, and light recovery walk.',
            ...(dest.itineraryIdeas.city || dest.itineraryIdeas.sightseeing || []).slice(0, 2),
          ],
          tips: ['Recharge devices and stretch.'],
        });
      }
      for (let d = daysOut.length + 1; d <= nights; d++) {
        daysOut.push(makeVarietyDay(dest, d, orderedTypes, routes, weights));
      }
    }
  } else {
    const usedRouteIds = new Set();
    for (let d = 1; d <= days; d++) {
      const day = makeVarietyDay(dest, d, orderedTypes, routes, weights, routeCursor, usedRouteIds);
      if (day._routeUsed && day.route) {
        usedRouteIds.add(day.route.id);
        routeCursor++;
      }
      daysOut.push(day);
    }
  }

  // Normalize day numbers and strip internals
  return daysOut.slice(0, nights).map((d, i) => {
    const { _routeUsed, ...rest } = d;
    return { ...rest, day: i + 1 };
  });
}

function makeVarietyDay(dest, dayNum, orderedTypes, routes, weights, routeCursor = 0, usedRouteIds = new Set()) {
  const focus = orderedTypes[(dayNum - 1) % orderedTypes.length] || 'sightseeing';
  const ideas = [...(dest.itineraryIdeas[focus] || dest.itineraryIdeas.sightseeing || [])];
  // Rotate idea lists so repeated focus days don't clone the same bullets
  const ideaOffset = Math.max(0, dayNum - 1);
  const rotatedIdeas = ideas.length
    ? [...ideas.slice(ideaOffset % ideas.length), ...ideas.slice(0, ideaOffset % ideas.length)]
    : [];
  const items = [];

  // Sprinkle a hike/route on hiking/outdoors days — prefer unused day hikes
  let route = null;
  let _routeUsed = false;
  if ((focus === 'hiking' || focus === 'outdoors') && routes.length) {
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
      if (route.transport.notes) items.push(route.transport.notes);
    }
  }

  const usedNames = [...usedRouteIds]
    .map((id) => routes.find((r) => r.id === id)?.name || '')
    .concat(route ? [route.name] : [])
    .filter(Boolean)
    .map((n) => n.split('(')[0].trim().toLowerCase().slice(0, 12));

  const ideaSlice = rotatedIdeas
    .filter((idea) => {
      const lower = String(idea).toLowerCase();
      return !usedNames.some((n) => n && lower.includes(n));
    })
    .slice(0, route ? 2 : 3);
  items.push(...ideaSlice);

  if (!items.length) {
    items.push(`Explore ${dest.name}: ${dest.highlights.join(', ')}`);
  }

  // Arrival / departure framing
  let title = focusLabel(focus);
  if (dayNum === 1) title = `Arrive — ${title}`;
  if (dayNum > 1 && focus === 'city') title = `City day — ${dest.region.split(',')[0]}`;

  return {
    day: dayNum,
    title,
    focus,
    items: items.slice(0, 5),
    route,
    tips: tipForFocus(focus),
    _routeUsed,
  };
}

function focusLabel(focus) {
  const map = {
    sightseeing: 'Sightseeing highlights',
    hiking: 'Trail day',
    outdoors: 'Outdoors & nature',
    city: 'City & culture',
    backpacking: 'Backpacking',
  };
  return map[focus] || 'Explore';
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
