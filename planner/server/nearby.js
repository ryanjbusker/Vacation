/**
 * Home-radius destination discovery for Drive mode.
 */

import { runSparql, USER_AGENT, enrichWikipedia } from './wikidata.js';
import { FALLBACK_MPH, driveHaversineMi, withinMaxDriveHours, estimateDriveFallback } from '../src/lib/drive.js';
import { DESTINATIONS } from '../src/data/destinations.js';

/**
 * Wikidata places (parks / cities / heritage) near a home point.
 */
export async function discoverNearbyWikidata(home, { radiusMi = 400, limit = 16, timeoutMs = 14000 } = {}) {
  if (home?.lat == null || home?.lon == null) return [];
  const radiusKm = Math.min(800, Math.max(50, Math.round(radiusMi * 1.609)));
  const query = `
SELECT DISTINCT ?item ?itemLabel ?coord ?typeLabel WHERE {
  SERVICE wikibase:around {
    ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:center "Point(${home.lon} ${home.lat})"^^geo:wktLiteral .
    bd:serviceParam wikibase:radius "${radiusKm}" .
  }
  VALUES ?type {
    wd:Q46169 wd:Q22698 wd:Q473972 wd:Q179049 wd:Q9259
    wd:Q515 wd:Q1549591 wd:Q1093829 wd:Q486972
  }
  ?item wdt:P31/wdt:P279* ?type .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT ${Math.min(40, limit * 2)}
`;
  try {
    const rows = await runSparql(query, timeoutMs);
    const out = [];
    const seen = new Set();
    for (const row of rows || []) {
      const name = row.itemLabel?.value || row.item?.value;
      if (!name || name.length < 3) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const coord = row.coord?.value || '';
      const m = /Point\(([-0-9.]+)\s+([-0-9.]+)\)/.exec(coord);
      const lon = m ? Number(m[1]) : null;
      const lat = m ? Number(m[2]) : null;
      if (lat == null) continue;
      const mi = driveHaversineMi(home, { lat, lon });
      if (mi != null && mi > radiusMi * 1.15) continue;
      out.push({
        source: 'wikidata-nearby',
        name,
        wikiTitle: name,
        lat,
        lon,
        kind: /park|reserve|heritage/i.test(row.typeLabel?.value || '') ? 'park' : 'city',
        countryCode: 'US',
        distanceMi: mi == null ? null : Math.round(mi),
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch (err) {
    console.warn('discoverNearbyWikidata failed', err.message);
    return [];
  }
}

/**
 * Curated destinations within driving range of home.
 */
export function curatedWithinDrive(home, maxHours = 12) {
  return DESTINATIONS.filter((d) => withinMaxDriveHours(d, home, maxHours)).map((d) => ({
    ...d,
    live: false,
    source: 'curated-nearby',
    distanceMi: Math.round(estimateDriveFallback(home, d)?.distanceMi || 0),
  }));
}

/**
 * Map a nearby Wikidata hit into a discover-shaped destination (light enrich).
 */
export async function mapNearbyToDestination(candidate, home) {
  if (!candidate?.name) return null;
  let wiki = null;
  try {
    wiki = await enrichWikipedia(candidate.wikiTitle || candidate.name, {
      kind: candidate.kind || 'park',
    });
  } catch {
    wiki = null;
  }
  const lat = candidate.lat ?? wiki?.lat ?? null;
  const lon = candidate.lon ?? wiki?.lon ?? null;
  if (lat == null || lon == null) return null;
  const est = estimateDriveFallback(home, { lat, lon });
  return {
    id: `nearby-${String(candidate.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`,
    name: wiki?.title || candidate.name,
    region: wiki?.description || 'Near home',
    country: 'US',
    lat,
    lon,
    short: (wiki?.extract || '').slice(0, 180) || `Driveable from ${home.label || 'home'}`,
    tags: [candidate.kind || 'outdoors', 'outdoors', 'sightseeing'],
    scores: {
      sightseeing: 70,
      hiking: candidate.kind === 'park' ? 85 : 40,
      outdoors: 90,
      city: candidate.kind === 'city' ? 80 : 25,
      backpacking: candidate.kind === 'park' ? 55 : 10,
      beach: 10,
    },
    nightlyLodging: 160,
    dailyFood: 55,
    dailyActivities: 40,
    transportIn: 40,
    image: wiki?.image || null,
    imageFallback: wiki?.imageFallback || null,
    live: true,
    source: 'nearby',
    kind: candidate.kind || 'park',
    routes: [],
    itineraryIdeas: {},
    placePoints: {},
    driveEstimate: est,
  };
}

/**
 * Build a drive-mode candidate pool near home and within max hours.
 */
export async function discoverDriveCandidates(home, { maxDriveHours = 12, region = 'US' } = {}) {
  const radiusMi = Math.min(900, Math.max(80, Math.round(maxDriveHours * FALLBACK_MPH * 1.05)));
  const curated = curatedWithinDrive(home, maxDriveHours).filter(
    (d) => region === 'ANY' || region === 'US' || d.country === region,
  );

  const wdHits = await discoverNearbyWikidata(home, { radiusMi, limit: 14 });
  const mapped = [];
  for (const hit of wdHits.slice(0, 10)) {
    try {
      const dest = await mapNearbyToDestination(hit, home);
      if (!dest) continue;
      if (!withinMaxDriveHours(dest, home, maxDriveHours)) continue;
      mapped.push(dest);
    } catch (err) {
      console.warn('mapNearby failed', hit.name, err.message);
    }
  }

  const seen = new Set();
  const merged = [];
  for (const d of [...curated, ...mapped]) {
    const key = String(d.name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(d);
  }
  return {
    destinations: merged,
    meta: {
      radiusMi,
      maxDriveHours,
      curatedCount: curated.length,
      nearbyCount: mapped.length,
      userAgent: USER_AGENT,
    },
  };
}
