/**
 * Destination enrichment cache (memory + Netlify Blobs).
 * Warm hits keep stop sets identical whether AI polish runs or not.
 */

/** v3: reject thin park payloads (no trails) so bad misses cannot poison warm hits. */
const SCHEMA = 'v3';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Soft stale window: still serve, then refresh in background when possible. */
const STALE_MS = TTL_MS;

const memory = new Map();

export function enrichCacheKey(dest = {}) {
  const id = dest.qid || dest.id || dest.name || 'unknown';
  const fold = String(id)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `enrich:${SCHEMA}:${fold || 'unknown'}`;
}

function hikeRouteCount(destination = {}) {
  return (destination.routes || []).filter(
    (r) =>
      r &&
      (r.activity === 'hiking' || r.activity === 'day-hike' || r.activity === 'backpacking') &&
      !/scenic.?drive/i.test(r.activity || '') &&
      !/scenic.?drive/i.test(r.name || ''),
  ).length;
}

function trailFeatureCount(features = {}) {
  return (features.trails || []).filter((t) => t?.name).length;
}

/**
 * National parks / trail destinations must ship at least one hike before we cache.
 * Thin OSM timeouts must not poison warm hits.
 */
export function isEnrichPayloadCacheable(dest, value) {
  const destination = value?.destination || value;
  const features = value?.features || {};
  if (!destination?.name) return false;
  const parkish =
    destination.kind === 'park' ||
    /national park|\bnp\b/i.test(`${destination.name || ''} ${destination.region || ''}`);
  if (!parkish) return true;
  const hikes = hikeRouteCount(destination) + trailFeatureCount(features);
  const ideas = destination.itineraryIdeas?.hiking?.length || 0;
  return hikes + ideas >= 1;
}

function clonePayload(value) {
  return JSON.parse(JSON.stringify(value));
}

async function getBlobStore() {
  try {
    const { getStore } = await import('@netlify/blobs');
    return getStore({ name: 'vacation-enrich', consistency: 'strong' });
  } catch {
    return null;
  }
}

/**
 * @returns {Promise<{ status: 'hit'|'stale'|'miss', value: object|null, ageMs: number|null }>}
 */
export async function readEnrichCache(dest) {
  const key = enrichCacheKey(dest);
  const now = Date.now();
  const local = memory.get(key);
  if (local?.value && local.ts) {
    if (!isEnrichPayloadCacheable(dest, local.value)) {
      memory.delete(key);
    } else {
      const age = now - local.ts;
      if (age <= TTL_MS) return { status: 'hit', value: clonePayload(local.value), ageMs: age };
      if (age <= STALE_MS * 2) return { status: 'stale', value: clonePayload(local.value), ageMs: age };
    }
  }
  try {
    const store = await getBlobStore();
    if (store) {
      const row = await store.get(key, { type: 'json' });
      if (row?.value && row?.ts) {
        if (!isEnrichPayloadCacheable(dest, row.value)) {
          try {
            await store.delete(key);
          } catch {
            /* ignore */
          }
        } else {
          memory.set(key, row);
          const age = now - row.ts;
          if (age <= TTL_MS) return { status: 'hit', value: clonePayload(row.value), ageMs: age };
          if (age <= STALE_MS * 2) return { status: 'stale', value: clonePayload(row.value), ageMs: age };
        }
      }
    }
  } catch (err) {
    console.warn('enrich cache read failed', err?.message || err);
  }
  return { status: 'miss', value: null, ageMs: null };
}

export async function writeEnrichCache(dest, value) {
  if (!isEnrichPayloadCacheable(dest, value)) {
    console.warn('enrich cache skip: payload missing required trails for', dest?.name || dest?.id);
    return null;
  }
  const key = enrichCacheKey(dest);
  const row = { ts: Date.now(), schema: SCHEMA, value: clonePayload(value) };
  memory.set(key, row);
  try {
    const store = await getBlobStore();
    if (store) await store.setJSON(key, row);
  } catch (err) {
    console.warn('enrich cache write failed', err?.message || err);
  }
  return key;
}

/** Clear in-memory entries (tests). */
export function clearEnrichMemoryCache() {
  memory.clear();
}

/**
 * Stable hash of ordered stop labels for cross-run comparison.
 * @param {object[]} itinerary
 */
export function stopsHash(itinerary = []) {
  const parts = [];
  for (const d of itinerary || []) {
    const day = d?.day ?? '?';
    if (d?.blocks) {
      for (const slot of ['morning', 'afternoon', 'evening']) {
        for (const e of d.blocks[slot] || []) {
          const t = typeof e === 'string' ? e : e?.text || '';
          const bare = String(t)
            .split('—')[0]
            .replace(/^Full day:\s*/i, '')
            .replace(/\s*\([^)]*\)\s*$/, '')
            .trim()
            .toLowerCase();
          if (bare) parts.push(`${day}:${slot}:${bare}`);
        }
      }
    } else {
      for (const it of d.items || []) {
        const bare = String(it)
          .split('—')[0]
          .trim()
          .toLowerCase();
        if (bare) parts.push(`${day}:item:${bare}`);
      }
    }
  }
  const s = parts.join('|');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `s${(h >>> 0).toString(16)}`;
}
