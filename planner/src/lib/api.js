import { assetUrl } from './assets.js';

/** Resolve API paths for Vite (`/api/...`) or Netlify function fallback. */
export function apiUrl(path) {
  const cleaned = String(path).replace(/^\//, '');
  // Prefer same-origin /api (Vite middleware or Netlify redirect)
  if (typeof window !== 'undefined') {
    const base = window.location.pathname.includes('/planner')
      ? window.location.pathname.replace(/\/$/, '').replace(/\/index\.html$/, '')
      : '';
    // When app is at domain root via Vite, /api/discover works.
    return `/${cleaned}`;
  }
  return assetUrl(cleaned);
}

export async function discoverDestinations(prefs) {
  const res = await fetch(apiUrl('api/discover'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(prefs),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Discover failed (${res.status})`);
  }
  return res.json();
}

export async function fetchAiItinerary(destination, prefs) {
  const res = await fetch(apiUrl('api/itinerary'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ destination, prefs }),
  });
  if (!res.ok) return null;
  return res.json();
}

export async function lookupPlace(body) {
  const res = await fetch(apiUrl('api/lookup'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.destination) {
    throw new Error(data.error || `Lookup failed (${res.status})`);
  }
  return data;
}
