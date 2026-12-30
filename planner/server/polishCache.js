/**
 * Cache polished wording keyed by stopsHash + prompt/model version.
 * Warm repeats reuse wording without calling Groq; a changed plan (new
 * stopsHash) or prompt/model bump never serves stale text.
 */

import { POLISH_PROMPT_VERSION } from './aiPolish.js';

const SCHEMA = 'v1';
const TTL_MS = 14 * 24 * 60 * 60 * 1000;

const memory = new Map();

function foldKeyPart(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
}

export function polishCacheVersion(model) {
  return `${POLISH_PROMPT_VERSION}:${foldKeyPart(model || 'default')}`;
}

export function polishCacheKey(dest = {}, stopsHash, version) {
  const id = dest.qid || dest.id || dest.name || 'unknown';
  const fold = foldKeyPart(id) || 'unknown';
  const hash = foldKeyPart(stopsHash) || 'nohash';
  const ver = foldKeyPart(version) || 'nover';
  return `polish:${SCHEMA}:${fold}:${hash}:${ver}`;
}

function clone(value) {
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
 * @returns {Promise<{ status: 'hit'|'miss', value: object|null, ageMs: number|null }>}
 */
export async function readPolishCache(dest, stopsHash, version) {
  const key = polishCacheKey(dest, stopsHash, version);
  const now = Date.now();
  const local = memory.get(key);
  if (local?.value && local.ts && local.stopsHash === stopsHash && local.version === version) {
    const age = now - local.ts;
    if (age <= TTL_MS) return { status: 'hit', value: clone(local.value), ageMs: age };
  }
  try {
    const store = await getBlobStore();
    if (store) {
      const row = await store.get(key, { type: 'json' });
      if (
        row?.value &&
        row?.ts &&
        row.stopsHash === stopsHash &&
        row.version === version
      ) {
        memory.set(key, row);
        const age = now - row.ts;
        if (age <= TTL_MS) return { status: 'hit', value: clone(row.value), ageMs: age };
      }
    }
  } catch (err) {
    console.warn('polish cache read failed', err?.message || err);
  }
  return { status: 'miss', value: null, ageMs: null };
}

export async function writePolishCache(dest, stopsHash, version, value) {
  if (!stopsHash || !version || !value) return null;
  const key = polishCacheKey(dest, stopsHash, version);
  const row = {
    ts: Date.now(),
    schema: SCHEMA,
    stopsHash,
    version,
    value: clone(value),
  };
  memory.set(key, row);
  try {
    const store = await getBlobStore();
    if (store) await store.setJSON(key, row);
  } catch (err) {
    console.warn('polish cache write failed', err?.message || err);
  }
  return key;
}

/** Clear in-memory entries (tests). */
export function clearPolishMemoryCache() {
  memory.clear();
}
