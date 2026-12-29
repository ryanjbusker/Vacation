/**
 * API client. Set VITE_API_BASE to an absolute origin (e.g. https://example.netlify.app)
 * when the frontend is bundled inside a native shell such as Capacitor.
 */
const API_BASE = String(import.meta.env?.VITE_API_BASE || '').replace(/\/$/, '');

export function apiUrl(path) {
  return `${API_BASE}/${String(path).replace(/^\//, '')}`;
}

async function postJson(path, body) {
  try {
    return await fetch(apiUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('You appear to be offline or the planner service is unreachable.');
  }
}

export async function discoverDestinations(prefs) {
  const res = await postJson('api/discover', prefs);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Discover failed (${res.status})`);
  }
  return res.json();
}

export async function fetchAiItinerary(destination, prefs) {
  const res = await postJson('api/itinerary', { destination, prefs });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Itinerary service failed (${res.status})`);
  }
  return res.json();
}

export async function lookupPlace(body) {
  const res = await postJson('api/lookup', body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.destination) {
    throw new Error(data.error || `Lookup failed (${res.status})`);
  }
  return data;
}

export async function geocodeHome(query) {
  const res = await postJson('api/geocode', { query });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Geocode failed (${res.status})`);
  }
  return res.json();
}

export async function fetchDriveStops({ home, dest, route }) {
  const res = await postJson('api/drive-stops', { home, dest, route });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Drive stops failed (${res.status})`);
  }
  return res.json();
}
