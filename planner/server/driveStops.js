/**
 * Resolve real towns along an OSRM drive for overnight / stretch stops.
 */

import {
  sampleGeometryAtFractions,
  reverseGeocode,
  nearestRoadTownHint,
  ROAD_TOWN_HINTS,
} from './geocode.js';
import { overnightStopsForHours, DRIVE_OVERNIGHT_HOURS, suggestRoadTripStops } from '../src/lib/drive.js';

export async function resolveRoadTripTowns(home, dest, route) {
  const hours = route?.durationHours || 0;
  if (!home || !dest || hours < DRIVE_OVERNIGHT_HOURS * 0.85) {
    return { towns: [], stops: [] };
  }
  const overnight = overnightStopsForHours(hours);
  const n = Math.max(overnight.nights, hours >= 16 ? 2 : 1);
  const fractions = [];
  for (let i = 1; i <= n; i++) fractions.push(i / (n + 1));

  const samples = sampleGeometryAtFractions(route?.geometry, fractions);
  const towns = [];
  const used = new Set();

  for (let i = 0; i < fractions.length; i++) {
    const sample = samples[i] || {
      lat: home.lat + (dest.lat - home.lat) * fractions[i],
      lon: home.lon + (dest.lon - home.lon) * fractions[i],
      fractionAlong: fractions[i],
    };

    let town = null;
    const rev = await reverseGeocode(sample.lat, sample.lon);
    if (rev?.name) {
      town = {
        name: rev.name,
        lat: rev.lat,
        lon: rev.lon,
        tip: overnight.nights ? `Overnight / long-drive stop in ${rev.name}` : `Stretch stop in ${rev.name}`,
      };
    }

    const hint = nearestRoadTownHint(sample, home, dest, { used });
    // Prefer a known worthwhile town when reverse geocode is thin or a county/highway label
    const townIsWeak =
      !town ||
      /county|township|precinct|parish|highway|interstate|unincorporated/i.test(town.name || '');
    if (hint && townIsWeak) {
      town = {
        name: hint.name,
        lat: hint.lat,
        lon: hint.lon,
        tip: hint.tip || `Stop in ${hint.name}`,
      };
    } else if (!town && hint) {
      town = { name: hint.name, lat: hint.lat, lon: hint.lon, tip: hint.tip };
    }

    if (town) {
      used.add(town.name);
      towns.push(town);
    }
  }

  // Ensure at least one known corridor town for long TX drives if still empty
  if (!towns.length && ROAD_TOWN_HINTS.length) {
    const mid = {
      lat: home.lat + (dest.lat - home.lat) * 0.5,
      lon: home.lon + (dest.lon - home.lon) * 0.5,
    };
    const hint = nearestRoadTownHint(mid, home, dest, { used: new Set() });
    if (hint) towns.push({ name: hint.name, lat: hint.lat, lon: hint.lon, tip: hint.tip });
  }

  const stops = suggestRoadTripStops(home, dest, hours, {
    geometry: route?.geometry || null,
    towns,
  });
  return { towns, stops };
}

export async function handleDriveStopsRequest(body = {}) {
  const home = body.home;
  const dest = body.dest || body.destination;
  let route = body.route || {};
  if (!home?.lat || !dest?.lat) {
    return { error: 'Missing home or destination coordinates', towns: [], stops: [] };
  }
  // Client usually passes OSRM geometry; if missing, fetch it server-side.
  if (!route?.durationHours || !route?.geometry) {
    try {
      const { fetchDriveRoute } = await import('../src/lib/drive.js');
      const drive = await fetchDriveRoute(home, dest, { timeoutMs: 12000 });
      if (drive?.ok && drive.route) {
        route = { ...drive.route, ...route };
      }
    } catch (err) {
      console.warn('drive-stops OSRM fetch failed', err.message);
    }
  }
  return resolveRoadTripTowns(home, dest, route || {});
}
