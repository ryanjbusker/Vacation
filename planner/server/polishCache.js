/**
 * Cache polished wording keyed by stopsHash + prompt/model version.
 * Destination qid/id/name is intentionally NOT part of the key: enrich miss vs
 * hit can rewrite those fields while the stop set (stopsHash) stays the same.
 * Warm repeats reuse wording without calling Groq; a changed plan or
 * prompt/model bump never serves stale text.
 */

import { POLISH_PROMPT_VERSION } from './aiPolish.js';

const SCHEMA = 'v2';
const TTL_MS = 14 * 24 * 60 * 60 * 1000;

const memory = new Map();

/** @type {null | { get: Function, setJSON: Function }} */
let blobStoreOverride = null;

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

/** Stable key: stop set + prompt/model version. Dest identity is ignored. */
export function polishCacheKey(stopsHash, version) {
  const hash = foldKeyPart(stopsHash) || 'nohash';
  const ver = foldKeyPart(version) || 'nover';
  return `polish:${SCHEMA}:${hash}:${ver}`;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function getBlobStore() {
  if (blobStoreOverride) return blobStoreOverride;
  try {
    const { getStore } = await import('@netlify/blobs');
    return getStore({ name: 'vacation-enrich', consistency: 'strong' });
  } catch {
    return null;
  }
}

function rowValid(row, stopsHash, version) {
  return Boolean(
    row?.value &&
      row?.ts &&
      row.stopsHash === stopsHash &&
      row.version === version,
  );
}

/**
 * @returns {Promise<{ status: 'hit'|'miss', value: object|null, ageMs: number|null, source: 'memory'|'blobs'|null }>}
 */
export async function readPolishCache(stopsHash, version) {
  const key = polishCacheKey(stopsHash, version);
  const now = Date.now();

  // Blobs first so a cold isolate still sees wording written by another instance.
  try {
    const store = await getBlobStore();
    if (store) {
      const row = await store.get(key, { type: 'json' });
      if (rowValid(row, stopsHash, version)) {
        memory.set(key, row);
        const age = now - row.ts;
        if (age <= TTL_MS) {
          return { status: 'hit', value: clone(row.value), ageMs: age, source: 'blobs' };
        }
      }
    }
  } catch (err) {
    console.warn('polish cache blob read failed', err?.message || err);
  }

  const local = memory.get(key);
  if (rowValid(local, stopsHash, version)) {
    const age = now - local.ts;
    if (age <= TTL_MS) {
      return { status: 'hit', value: clone(local.value), ageMs: age, source: 'memory' };
    }
  }

  return { status: 'miss', value: null, ageMs: null, source: null };
}

/**
 * Persist wording to memory and Blobs. Callers must await this before responding
 * so Netlify cannot freeze the isolate before the write lands.
 * @returns {Promise<{ key: string|null, blobs: boolean }>}
 */
export async function writePolishCache(stopsHash, version, value) {
  if (!stopsHash || !version || !value) return { key: null, blobs: false };
  const key = polishCacheKey(stopsHash, version);
  const row = {
    ts: Date.now(),
    schema: SCHEMA,
    stopsHash,
    version,
    value: clone(value),
  };
  memory.set(key, row);
  let blobs = false;
  try {
    const store = await getBlobStore();
    if (store) {
      await store.setJSON(key, row);
      blobs = true;
    }
  } catch (err) {
    console.warn('polish cache write failed', err?.message || err);
  }
  return { key, blobs };
}

/** Clear in-memory entries (tests). Does not wipe a test blob store. */
export function clearPolishMemoryCache() {
  memory.clear();
}

/** Inject an in-memory blob stand-in so tests can simulate cross-instance hits. */
export function setPolishBlobStoreForTests(store) {
  blobStoreOverride = store || null;
}

export function createMemoryBlobStore() {
  const data = new Map();
  return {
    async get(key) {
      return data.has(key) ? clone(data.get(key)) : null;
    },
    async setJSON(key, value) {
      data.set(key, clone(value));
    },
    _data: data,
  };
}
