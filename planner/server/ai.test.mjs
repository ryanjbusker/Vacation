/**
 * AI polish regression tests (mocked Groq fetch).
 * Run: node planner/server/ai.test.mjs
 */
import assert from 'node:assert/strict';
import { maybeAiEnrichItinerary, buildGroundedItinerary, getAiStatus } from './discover.js';
import {
  extractFirstJsonObject,
  resetGroqCaches,
  GROQ_POLISH_MODEL,
  GROQ_FAST_MODELS,
  GROQ_POLISH_TIMEOUT_MS,
  isSlowGroqModel,
  resolvePolishModel,
  isJsonValidationError,
  isRateLimitError,
  slimFactsPayload,
  simplifiedItinerarySystemPrompt,
} from './groq.js';
import {
  buildPolishSkeleton,
  validateAiPolish,
  validateDayStops,
  applyAiPolish,
  attachPolishIds,
  collectDayWording,
  compactPolishPlan,
  polishMaxTokens,
  POLISH_PROMPT_VERSION,
} from './aiPolish.js';
import {
  polishCacheKey,
  polishCacheVersion,
  readPolishCache,
  writePolishCache,
  clearPolishMemoryCache,
  setPolishBlobStoreForTests,
  createMemoryBlobStore,
} from './polishCache.js';
import { stopsHash } from './enrichCache.js';
import { tripDayCount, buildItinerary } from '../src/lib/scoring.js';
import { placesAreSame, placeCanonicalKey } from '../src/lib/placeNames.js';

const draft = attachPolishIds([
  {
    day: 1,
    title: 'Arrival',
    focus: 'beach',
    items: ['Check in', 'Beach time'],
    tips: ['Soft landing'],
    blocks: {
      morning: [],
      afternoon: [{ text: 'Check in at Resort' }, { text: 'Beach time' }],
      evening: [{ text: 'Dinner at Sea Grape' }],
    },
  },
  {
    day: 2,
    title: 'Shirley Trail + Dockyard',
    focus: 'sightseeing',
    items: ['Shirley Heights Lookout Trail', "Nelson's Dockyard"],
    tips: ['Carry water'],
    blocks: {
      morning: [{ text: 'Shirley Heights Lookout Trail — 1.5 mi — Easy', durationHours: 1.5 }],
      afternoon: [{ text: "Nelson's Dockyard", durationHours: 2.5, travelNote: '11 mi from stay' }],
      evening: [{ text: 'Sunset at Shirley Heights Lookout' }, { text: 'Nightcap back at Resort' }],
    },
  },
  {
    day: 3,
    title: 'Resort day',
    focus: 'resort',
    resortDay: true,
    items: ['Kayak', 'Spa'],
    tips: [],
    blocks: {
      morning: [{ text: 'Kayak from shore' }],
      afternoon: [{ text: 'Spa treatment' }],
      evening: [{ text: 'Dinner at Beach Bar' }],
    },
  },
  {
    day: 4,
    title: "Devil's Bridge + Betty's Hope",
    focus: 'sightseeing',
    items: ["Devil's Bridge", "Betty's Hope"],
    tips: [],
    blocks: {
      morning: [{ text: "Devil's Bridge" }],
      afternoon: [{ text: "Betty's Hope" }],
      evening: [{ text: "St. John's evening" }],
    },
  },
]);

const dest = {
  id: 'live-antigua',
  name: 'Antigua',
  region: 'Antigua and Barbuda',
  country: 'INTL',
  kind: 'city',
  live: true,
  transportBlurb: 'Fly into ANU.',
  routes: [
    { activity: 'hiking', name: 'Shirley Heights Lookout Trail', distanceMi: 1.5, difficulty: 'Easy' },
    { activity: 'hiking', name: 'South Loop Trail', distanceMi: 5, difficulty: 'Moderate' },
  ],
  itineraryIdeas: {
    sightseeing: ["Nelson's Dockyard", "Betty's Hope", "Devil's Bridge"],
    hiking: ['Shirley Heights Lookout Trail', 'South Loop Trail'],
    beach: ['Hawksbill Beach'],
    city: ["St. John's"],
    outdoors: ["Devil's Bridge"],
  },
};

async function withMockFetch(handler, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = handler;
  resetGroqCaches();
  clearPolishMemoryCache();
  try {
    return await fn();
  } finally {
    globalThis.fetch = prev;
    resetGroqCaches();
    clearPolishMemoryCache();
    setPolishBlobStoreForTests(null);
  }
}

function chatOk(payload, modelUsed = GROQ_POLISH_MODEL) {
  return {
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify({
        model: modelUsed,
        choices: [{ message: { content: JSON.stringify(payload) } }],
      });
    },
  };
}

function modelsList(ids) {
  return {
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify({ data: ids.map((id) => ({ id })) });
    },
  };
}

function httpErr(status, message) {
  return {
    ok: false,
    status,
    async text() {
      return JSON.stringify({ error: { message } });
    },
  };
}

function validRewritesFromDraft(titlePrefix = 'Polished') {
  const skeleton = buildPolishSkeleton(draft);
  const rewrites = [];
  for (const d of skeleton) {
    rewrites.push({ dayIndex: d.dayIndex, slotId: d.id, text: `${titlePrefix}: ${d.title}` });
    rewrites.push({ dayIndex: d.dayIndex, slotId: `${d.id}-tip0`, text: `Tip for ${d.id}` });
    for (const slot of ['morning', 'afternoon', 'evening']) {
      for (const e of d.blocks[slot] || []) {
        rewrites.push({
          dayIndex: d.dayIndex,
          slotId: e.id,
          text: e.travelNote ? `near ${d.id}` : 'from stay',
        });
      }
    }
  }
  return { rewrites };
}

/** Legacy days-shaped polish that still passes per-day stop locks. */
function validLegacyDaysFromDraft(titlePrefix = 'Polished') {
  const skeleton = buildPolishSkeleton(draft);
  return {
    days: skeleton.map((d) => ({
      id: d.id,
      title: `${titlePrefix}: ${d.title}`,
      tips: [`Tip for ${d.id}`],
      blocks: Object.fromEntries(
        Object.entries(d.blocks).map(([slot, list]) => [
          slot,
          list.map((e) => ({
            id: e.id,
            travelNote: e.travelNote ? `near ${d.id}` : 'from stay',
          })),
        ]),
      ),
    })),
  };
}

// --- extractFirstJsonObject ---
{
  assert.deepEqual(extractFirstJsonObject('{"a":1}'), { a: 1 });
  assert.deepEqual(
    extractFirstJsonObject('Sure:\n```json\n{"rewrites":[{"dayIndex":0}]}\n```'),
    { rewrites: [{ dayIndex: 0 }] },
  );
  assert.equal(extractFirstJsonObject('no json here'), null);
  // Tolerant: take first object when trailing junk exists
  assert.deepEqual(extractFirstJsonObject('{"rewrites":[]} trailing'), { rewrites: [] });
  console.log('ok: extractFirstJsonObject');
}

assert.ok(GROQ_POLISH_TIMEOUT_MS <= 8000, 'polish budget must keep warm ≤~8s');
console.log('ok: polish timeout cap', GROQ_POLISH_TIMEOUT_MS);

// --- N nights → N+1 days ---
{
  for (const n of [1, 2, 3, 4, 5, 7, 10]) {
    assert.equal(tripDayCount(n), n + 1, `tripDayCount(${n})`);
  }
  const antigua = {
    name: 'Antigua',
    region: 'Antigua and Barbuda',
    country: 'INTL',
    kind: 'city',
    nightlyLodging: 200,
    dailyFood: 60,
    dailyActivities: 40,
    transportIn: 80,
    routes: [],
    itineraryIdeas: {
      beach: ['Darkwood Beach'],
      sightseeing: ["Nelson's Dockyard"],
      outdoors: ["Devil's Bridge"],
      city: ["St. John's"],
      hiking: [],
    },
    stayOptions: [
      {
        name: 'Galley Bay Resort & Spa',
        area: 'Five Islands',
        nightly: 400,
        lat: 17.11,
        lon: -61.89,
        allInclusive: true,
        tier: 'luxury',
        bestFit: true,
      },
    ],
    defaultHotel: {
      name: 'Galley Bay Resort & Spa',
      area: 'Five Islands',
      nightly: 400,
      lat: 17.11,
      lon: -61.89,
      allInclusive: true,
      tier: 'luxury',
      bestFit: true,
    },
  };
  for (const n of [3, 5, 7]) {
    const days = buildItinerary(antigua, {
      nights: n,
      budget: 8000,
      occasion: 'honeymoon',
      weights: { sightseeing: 29, hiking: 29, outdoors: 5, city: 14, backpacking: 0, beach: 24 },
      selectedHotel: antigua.defaultHotel,
      resortBalance: 'balanced',
    });
    assert.equal(days.length, n + 1, `buildItinerary nights=${n} → ${n + 1} days, got ${days.length}`);
    assert.ok(days[0].arrivalPartial || /arrival|settle|check in/i.test(`${days[0].title} ${(days[0].items || []).join(' ')}`));
    assert.ok(
      days.at(-1).departurePartial || /depart|check out|transfer/i.test(`${days.at(-1).title} ${(days.at(-1).items || []).join(' ')}`),
    );
  }
  console.log('ok: N nights → N+1 days (arrival + mid + departure)');
}

// --- validateDayStops (#19 rule) ---
{
  const skeleton = buildPolishSkeleton(draft);
  const good = validLegacyDaysFromDraft().days[1];
  assert.equal(validateDayStops(skeleton[1], good).ok, true);

  const changed = structuredClone(good);
  changed.blocks.morning[0].text = 'Completely Different Fake Trail';
  assert.match(validateDayStops(skeleton[1], changed).error, /stop_changed/);

  const dropped = structuredClone(good);
  dropped.blocks.evening = [];
  assert.match(validateDayStops(skeleton[1], dropped).error, /block_count/);

  const added = structuredClone(good);
  added.blocks.morning.push({ id: 'day-2-m99', text: 'Extra Fake Stop' });
  assert.match(validateDayStops(skeleton[1], added).error, /block_count/);

  console.log('ok: validateDayStops change/add/drop');
}

// --- soft top-level validate + per-day merge ---
{
  const skeleton = buildPolishSkeleton(draft);
  assert.equal(validateAiPolish(validRewritesFromDraft(), skeleton).ok, true);
  assert.equal(validateAiPolish(validLegacyDaysFromDraft(), skeleton).ok, true);

  // Extra / missing days do not fail the whole polish
  const extraDays = validLegacyDaysFromDraft();
  extraDays.days.push({ id: 'day-99', title: 'Ghost', tips: [], blocks: {} });
  assert.equal(validateAiPolish(extraDays, skeleton).ok, true);

  const shortDays = validLegacyDaysFromDraft();
  shortDays.days = shortDays.days.slice(0, 2);
  assert.equal(validateAiPolish(shortDays, skeleton).ok, true);

  assert.equal(validateAiPolish({}, skeleton).ok, false);
  console.log('ok: validateAiPolish soft on day count');
}

// Per-day: stop change on one day keeps others
{
  const skeleton = buildPolishSkeleton(draft);
  const legacy = validLegacyDaysFromDraft('Nice');
  legacy.days[1].blocks.morning[0].text = 'Completely Different Fake Trail';
  const applied = applyAiPolish(draft, legacy);
  assert.ok(applied.appliedDays >= 3, `expected other days kept, got ${applied.appliedDays}`);
  assert.match(applied.itinerary[0].title, /^Nice:/);
  assert.equal(applied.itinerary[1].title, draft[1].title, 'bad day keeps plain title');
  assert.equal(
    applied.itinerary[1].blocks.morning[0].text,
    draft[1].blocks.morning[0].text,
  );
  assert.match(applied.itinerary[2].title, /^Nice:/);
  console.log('ok: stop change discards that day only');
}

// Per-day: drop stops on one day
{
  const legacy = validLegacyDaysFromDraft('Keep');
  legacy.days[2].blocks.afternoon = [];
  const applied = applyAiPolish(draft, legacy);
  assert.equal(applied.itinerary[2].title, draft[2].title);
  assert.match(applied.itinerary[0].title, /^Keep:/);
  console.log('ok: dropped stops discard that day only');
}

// Per-day: add stops on one day
{
  const legacy = validLegacyDaysFromDraft('Keep');
  legacy.days[3].blocks.morning.push({ id: 'day-4-m9', text: 'Invented Ruin' });
  const applied = applyAiPolish(draft, legacy);
  assert.equal(applied.itinerary[3].title, draft[3].title);
  assert.match(applied.itinerary[1].title, /^Keep:/);
  console.log('ok: added stops discard that day only');
}

// Extra / missing days ignored on merge
{
  const skeleton = buildPolishSkeleton(draft);
  const legacy = validLegacyDaysFromDraft('Partial');
  legacy.days = legacy.days.slice(0, 2);
  legacy.days.push({
    id: 'day-99',
    title: 'Extra Day',
    tips: [],
    blocks: { morning: [], afternoon: [], evening: [] },
  });
  const wording = collectDayWording(legacy, skeleton);
  assert.equal(wording.byDayIndex.has(0), true);
  assert.equal(wording.byDayIndex.has(1), true);
  assert.equal(wording.byDayIndex.has(99), false);
  assert.equal(wording.byDayIndex.has(2), false);
  console.log('ok: extra/missing days ignored');
}

// Rewrite format applies; unknown slots ignored
{
  const skeleton = buildPolishSkeleton(draft);
  const payload = {
    rewrites: [
      { dayIndex: 0, slotId: skeleton[0].id, text: 'Soft arrival' },
      { dayIndex: 0, slotId: 'day-1-a0', text: '5 min walk' },
      { dayIndex: 9, slotId: 'day-99', text: 'ghost' },
      { dayIndex: 1, slotId: 'not-a-real-slot', text: 'noop' },
    ],
  };
  const applied = applyAiPolish(draft, payload);
  assert.equal(applied.itinerary[0].title, 'Soft arrival');
  assert.equal(applied.itinerary[0].blocks.afternoon[0].travelNote, '5 min walk');
  assert.equal(applied.itinerary[0].blocks.afternoon[0].text, draft[0].blocks.afternoon[0].text);
  assert.equal(applied.itinerary[1].title, draft[1].title);
  console.log('ok: rewrite merge; extras ignored; stops locked');
}

// 1) Valid polish applied — titles/tips change, stops locked
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  const polish = validRewritesFromDraft('Nice');
  const result = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    return chatOk(polish);
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.ok(result.itinerary, result.error);
  assert.equal(result.itinerary.length, draft.length);
  assert.equal(result.model, GROQ_POLISH_MODEL);
  assert.match(result.itinerary[1].title, /^Nice:/);
  assert.equal(
    result.itinerary[1].blocks.afternoon[0].text,
    draft[1].blocks.afternoon[0].text,
  );
  assert.equal(result.itinerary[2].resortDay, true);
  console.log('ok: valid polish applied; stops locked');
}

// 1b) Legacy days with wrong global count still merges valid days
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  const polish = validLegacyDaysFromDraft('Legacy');
  // Model returns 9 days for a 4-day plan — extras ignored, valid kept
  while (polish.days.length < 9) {
    polish.days.push({
      id: `day-x${polish.days.length}`,
      title: 'Padding',
      tips: [],
      blocks: { morning: [], afternoon: [], evening: [] },
    });
  }
  const result = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    return chatOk(polish);
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.ok(result.itinerary, result.error);
  assert.match(result.itinerary[0].title, /^Legacy:/);
  assert.equal(result.itinerary.length, draft.length);
  console.log('ok: polish_day_count mismatch merges by id (no total discard)');
}

// 2) All days invalid → discard (itinerary null)
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  const bad = {
    days: draft.map((d, i) => ({
      id: d.polishId || `day-${i + 1}`,
      title: 'Hike',
      tips: [],
      blocks: {
        morning: [{ id: 'x', text: 'Fake Trail Only' }],
        afternoon: [],
        evening: [],
      },
    })),
  };
  const result = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    return chatOk(bad);
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.equal(result.itinerary, null);
  assert.match(result.error || '', /polish_/);
  console.log('ok: all-invalid polish discarded');
}

// 3) Timeout → fall back
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  process.env.AI_TIMEOUT_MS = '40';
  const result = await withMockFetch((url, opts = {}) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    return new Promise((resolve, reject) => {
      const signal = opts.signal;
      if (signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.equal(result.itinerary, null);
  assert.match(result.error, /groq_timeout/);
  delete process.env.AI_TIMEOUT_MS;
  console.log('ok: timeout → discard (deterministic fallback)');
}

// 4) 429 → one quick retry then discard; no multi-model cascade
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  process.env.AI_TIMEOUT_MS = '2000';
  assert.equal(isRateLimitError(429, 'Rate limit reached'), true);
  const chatModels = [];
  let chatCalls = 0;
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      return modelsList([GROQ_POLISH_MODEL, 'llama-3.1-8b-instant']);
    }
    const body = JSON.parse(opts.body);
    chatModels.push(body.model);
    chatCalls += 1;
    return httpErr(429, 'Rate limit reached for model');
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.equal(result.itinerary, null);
  assert.match(result.error, /rate_limit|429/i);
  assert.equal(chatCalls, 2, 'one 429 retry expected');
  assert.deepEqual([...new Set(chatModels)], [GROQ_POLISH_MODEL]);
  delete process.env.AI_TIMEOUT_MS;
  console.log('ok: 429 → one retry then discard; no multi-model cascade');
}

// 4b) 429 then success on retry
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  process.env.AI_TIMEOUT_MS = '3000';
  let chatCalls = 0;
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    chatCalls += 1;
    if (chatCalls === 1) return httpErr(429, 'Rate limit reached for model');
    return chatOk(validRewritesFromDraft('Retry'));
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.ok(result.itinerary, result.error);
  assert.match(result.itinerary[0].title, /^Retry:/);
  assert.equal(chatCalls, 2);
  delete process.env.AI_TIMEOUT_MS;
  console.log('ok: 429 retry can succeed');
}

// 5) Slow GROQ_MODEL ignored — polish uses reliable default
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  process.env.GROQ_MODEL = 'openai/gpt-oss-120b';
  assert.equal(isSlowGroqModel('openai/gpt-oss-120b'), true);
  assert.equal(resolvePolishModel(), GROQ_POLISH_MODEL);
  assert.ok(GROQ_FAST_MODELS.includes(GROQ_POLISH_MODEL));

  const chatModels = [];
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-120b', GROQ_POLISH_MODEL]);
    }
    const body = JSON.parse(opts.body);
    chatModels.push(body.model);
    assert.equal(body.response_format?.type, 'json_object', 'json mode on first pass');
    const user = JSON.parse(body.messages[1].content);
    assert.ok(Array.isArray(user.days), 'compact days payload');
    assert.ok(body.max_tokens <= 640, `max_tokens sized to plan, got ${body.max_tokens}`);
    const shirley = user.days[1].stops.find((s) => /Shirley Heights Lookout Trail/i.test(s.t));
    assert.equal(shirley?.mi, 1.5);
    return chatOk(validRewritesFromDraft());
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.equal(chatModels[0], GROQ_POLISH_MODEL);
  assert.ok(result.itinerary);
  delete process.env.GROQ_MODEL;
  console.log('ok: slow GROQ_MODEL ignored; polish model fixed; json mode used');
}

// 6) buildGroundedItinerary silent fallback on AI failure
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  process.env.AI_TIMEOUT_MS = '30';
  const out = await withMockFetch((url, opts = {}) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    if (!String(url).includes('chat/completions')) {
      return { ok: true, status: 200, async text() { return '[]'; }, async json() { return []; } };
    }
    return new Promise((_, reject) => {
      const signal = opts.signal;
      signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  }, () =>
    buildGroundedItinerary(
      {
        ...dest,
        scores: { sightseeing: 30, hiking: 30, beach: 25, city: 15 },
        nightlyLodging: 200,
        dailyFood: 50,
        dailyActivities: 40,
        transportIn: 80,
        short: 'Island',
        tags: ['beach'],
      },
      {
        nights: 5,
        budget: 8000,
        occasion: 'honeymoon',
        weights: { sightseeing: 29, hiking: 29, outdoors: 5, city: 14, backpacking: 0, beach: 24 },
      },
    ),
  );

  assert.equal(out.aiUsed, false);
  assert.equal(out.aiError, null);
  assert.equal(out.itinerary.length, 6);
  assert.equal(out.itinerary.length, tripDayCount(5));
  assert.equal(out.aiDiagnostics, undefined, 'no diagnostics without debug');
  delete process.env.AI_TIMEOUT_MS;
  console.log('ok: buildGroundedItinerary returns deterministic plan; aiError null');
}

// 6b) debug=1 returns aiDiagnostics without leaking keys
{
  process.env.GROQ_API_KEY = 'gsk_supersecret_test_key_xyz';
  process.env.AI_TIMEOUT_MS = '50';
  const out = await withMockFetch(
    async () => {
      await new Promise((r) => setTimeout(r, 80));
      throw new Error('AbortError');
    },
    () =>
      buildGroundedItinerary(
        {
          ...dest,
          scores: { sightseeing: 30, hiking: 30, beach: 25, city: 15 },
          nightlyLodging: 200,
          dailyFood: 50,
          dailyActivities: 40,
          transportIn: 80,
          short: 'Island',
          tags: ['beach'],
        },
        {
          nights: 5,
          budget: 8000,
          occasion: 'honeymoon',
          weights: { sightseeing: 29, hiking: 29, outdoors: 5, city: 14, backpacking: 0, beach: 24 },
          debug: true,
        },
      ),
  );
  assert.ok(out.aiDiagnostics, 'debug should include aiDiagnostics');
  assert.equal(typeof out.aiDiagnostics.aiAttempted, 'boolean');
  assert.equal(typeof out.aiDiagnostics.aiMs, 'number');
  assert.equal(typeof out.aiDiagnostics.polishKept, 'boolean');
  assert.equal(typeof out.aiDiagnostics.totalMs, 'number');
  assert.equal(typeof out.aiDiagnostics.daysPolished, 'number');
  assert.equal(typeof out.aiDiagnostics.daysTotal, 'number');
  assert.ok(Array.isArray(out.aiDiagnostics.rejectedDays));
  assert.ok(out.aiDiagnostics.polishCache === 'hit' || out.aiDiagnostics.polishCache === 'miss');
  assert.equal(out.aiDiagnostics.polishKept, false);
  const blob = JSON.stringify(out);
  assert.equal(blob.includes('gsk_supersecret'), false, 'must not leak API key');
  assert.equal(blob.includes('supersecret_test_key'), false);
  delete process.env.AI_TIMEOUT_MS;
  console.log('ok: aiDiagnostics present with debug; no key leak', out.aiDiagnostics);
}

// 7) getAiStatus never returns key
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  const status = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-120b', GROQ_POLISH_MODEL, 'whisper-large-v3']);
    }
    throw new Error('unexpected ' + url);
  }, () => getAiStatus());

  assert.equal(status.aiAvailable, true);
  assert.equal(status.provider, 'groq');
  assert.equal(status.model, GROQ_POLISH_MODEL);
  assert.equal(JSON.stringify(status).includes('test-key'), false);
  console.log('ok: getAiStatus returns polish model, no key');
}

// 8) applyAiPolish keeps stop texts
{
  const polished = applyAiPolish(draft, validRewritesFromDraft('X'));
  assert.equal(polished.itinerary[1].blocks.morning[0].text, draft[1].blocks.morning[0].text);
  assert.equal(polished.itinerary[3].blocks.afternoon[0].text, "Betty's Hope");
  assert.match(polished.itinerary[0].title, /^X:/);
  console.log('ok: applyAiPolish wording only');
}

// 9) Polish cache keyed by stopsHash + prompt/model version
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  clearPolishMemoryCache();
  const hash = stopsHash(draft);
  const version = polishCacheVersion(GROQ_POLISH_MODEL);
  assert.match(version, new RegExp(POLISH_PROMPT_VERSION));
  assert.match(polishCacheKey(hash, version), new RegExp(hash));
  assert.equal(polishCacheKey(hash, version).includes('antigua'), false);

  let chatCalls = 0;
  const first = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    chatCalls += 1;
    return chatOk(validRewritesFromDraft('Cached'));
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.ok(first.itinerary);
  assert.equal(chatCalls, 1);
  assert.match(first.itinerary[0].title, /^Cached:/);
  assert.equal(first.polishCache, 'miss');
  assert.equal(first.daysTotal, draft.length);
  assert.ok(first.daysPolished >= 1);

  // Same plan → cache hit, no Groq
  chatCalls = 0;
  const second = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    chatCalls += 1;
    return chatOk(validRewritesFromDraft('ShouldNotRun'));
  }, async () => {
    await writePolishCache(hash, version, {
      rewrites: [
        { dayIndex: 0, slotId: 'day-1', text: 'From cache title' },
        { dayIndex: 1, slotId: 'day-2', text: 'From cache day 2' },
      ],
    });
    return maybeAiEnrichItinerary(
      { ...dest, id: 'totally-different-id', qid: 'Q-other', name: 'Renamed Antigua' },
      { nights: 5 },
      draft,
    );
  });

  assert.equal(chatCalls, 0, 'cache hit must skip Groq even if dest identity changed');
  assert.equal(second.itinerary[0].title, 'From cache title');
  assert.equal(second.error, 'polish_cache_hit');
  assert.equal(second.polishCache, 'hit');

  // Changed plan (different stopsHash) must not reuse old wording
  const altered = attachPolishIds(
    draft.map((d, i) =>
      i === 1
        ? {
            ...d,
            blocks: {
              ...d.blocks,
              morning: [{ text: 'South Loop Trail — 5 mi — Moderate', durationHours: 3 }],
            },
          }
        : d,
    ),
  );
  const alteredHash = stopsHash(altered);
  assert.notEqual(alteredHash, hash);
  chatCalls = 0;
  const third = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    chatCalls += 1;
    return chatOk({
      rewrites: [{ dayIndex: 0, slotId: 'day-1', text: 'Fresh for new plan' }],
    });
  }, async () => {
    await writePolishCache(hash, version, {
      rewrites: [{ dayIndex: 0, slotId: 'day-1', text: 'STALE WORDING' }],
    });
    return maybeAiEnrichItinerary(dest, { nights: 5 }, altered);
  });

  assert.equal(chatCalls, 1, 'new stopsHash must miss cache');
  assert.equal(third.itinerary[0].title, 'Fresh for new plan');
  assert.notEqual(third.itinerary[0].title, 'STALE WORDING');

  const otherVersion = polishCacheVersion('other-model');
  assert.notEqual(otherVersion, version);
  await writePolishCache(hash, version, { rewrites: [{ dayIndex: 0, slotId: 'day-1', text: 'v1' }] });
  assert.equal((await readPolishCache(hash, version)).status, 'hit');
  assert.equal((await readPolishCache(hash, otherVersion)).status, 'miss');
  clearPolishMemoryCache();
  console.log('ok: polish cache keyed by stopsHash + version; plan change misses');
}

// 9b) Blobs survive memory clear (cross-instance); 429 falls back to cached wording
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  process.env.AI_TIMEOUT_MS = '2500';
  const blobs = createMemoryBlobStore();
  setPolishBlobStoreForTests(blobs);
  const hash = stopsHash(draft);
  const version = polishCacheVersion(GROQ_POLISH_MODEL);

  let chatCalls = 0;
  const first = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    chatCalls += 1;
    return chatOk(validRewritesFromDraft('Blob'));
  }, async () => {
    setPolishBlobStoreForTests(blobs);
    return maybeAiEnrichItinerary(dest, { nights: 5 }, draft);
  });
  assert.ok(first.itinerary, first.error);
  assert.equal(chatCalls, 1);
  assert.match(first.itinerary[0].title, /^Blob:/);

  clearPolishMemoryCache();
  chatCalls = 0;
  const warm = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    chatCalls += 1;
    return chatOk(validRewritesFromDraft('ShouldNotRun'));
  }, async () => {
    setPolishBlobStoreForTests(blobs);
    return maybeAiEnrichItinerary(dest, { nights: 5 }, draft);
  });
  assert.equal(chatCalls, 0, 'blob hit must skip Groq after memory clear');
  assert.equal(warm.polishCache, 'hit');
  assert.match(warm.itinerary[0].title, /^Blob:/);

  // Drop memory so the 429 path must read blobs, matching a new isolate.
  clearPolishMemoryCache();
  setPolishBlobStoreForTests(blobs);
  chatCalls = 0;
  const limited = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    chatCalls += 1;
    return httpErr(429, 'Rate limit reached for model');
  }, async () => {
    setPolishBlobStoreForTests(blobs);
    return maybeAiEnrichItinerary(dest, { nights: 5 }, draft);
  });
  assert.ok(limited.itinerary, limited.error);
  assert.match(limited.itinerary[0].title, /^Blob:/);
  assert.equal(limited.polishCache, 'hit');
  assert.equal(limited.polishKept, true);
  assert.equal(chatCalls, 0, 'cached wording is served before any Groq call');

  // First blob read misses, Groq 429s, second read finds wording written meanwhile.
  const raced = createMemoryBlobStore();
  await raced.setJSON(polishCacheKey(hash, version), {
    ts: Date.now(),
    schema: 'v2',
    stopsHash: hash,
    version,
    value: { rewrites: [{ dayIndex: 0, slotId: 'day-1', text: 'Late cache fill' }] },
  });
  let blobGets = 0;
  const flaky = {
    async get(key, opts) {
      blobGets += 1;
      if (blobGets === 1) return null;
      return raced.get(key, opts);
    },
    async setJSON(key, value) {
      return raced.setJSON(key, value);
    },
  };
  clearPolishMemoryCache();
  chatCalls = 0;
  const fallback = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    chatCalls += 1;
    return httpErr(429, 'Rate limit reached for model');
  }, async () => {
    setPolishBlobStoreForTests(flaky);
    return maybeAiEnrichItinerary(dest, { nights: 5 }, draft);
  });
  assert.ok(fallback.itinerary, fallback.error);
  assert.equal(fallback.itinerary[0].title, 'Late cache fill');
  assert.equal(fallback.polishCache, 'hit');
  assert.ok(chatCalls >= 1, 'fallback path still attempted Groq after the first miss');
  delete process.env.AI_TIMEOUT_MS;
  setPolishBlobStoreForTests(null);
  console.log('ok: blobs survive memory clear; 429 serves cached wording');
}

// 10) Invented tip numbers are dropped; real 1.5 mi stays usable
{
  const badTip = applyAiPolish(draft, {
    rewrites: [
      { dayIndex: 1, slotId: 'day-2', text: 'Trail day' },
      {
        dayIndex: 1,
        slotId: 'day-2-tip0',
        text: 'Start early to beat the heat on the 12-mile trek',
      },
    ],
  });
  assert.equal(
    (badTip.itinerary[1].tips || []).some((t) => /12-mile|12 mile/i.test(t)),
    false,
    'invented 12-mile tip must be dropped',
  );
  assert.equal(badTip.itinerary[1].blocks.morning[0].text, draft[1].blocks.morning[0].text);

  const okTip = applyAiPolish(draft, {
    rewrites: [
      {
        dayIndex: 1,
        slotId: 'day-2-tip0',
        text: 'The 1.5 mi lookout trail is short enough for sunset pacing',
      },
    ],
  });
  assert.match((okTip.itinerary[1].tips || []).join(' '), /1\.5/);
  console.log('ok: ungrounded tip numbers dropped; source 1.5 mi kept');
}

// 11) compact plan + token budget
{
  const skeleton = buildPolishSkeleton(draft);
  const plan = compactPolishPlan(skeleton);
  assert.equal(plan.length, draft.length);
  assert.ok(polishMaxTokens(skeleton) < 900);
  assert.ok(JSON.stringify(plan).length < 2500);
  console.log('ok: compact polish plan and max_tokens');
}

{
  assert.equal(placesAreSame("Nelson's Dockyard", 'Antigua Naval Dockyard'), true);
  assert.equal(placeCanonicalKey("Nelson's Dockyard"), placeCanonicalKey('Antigua Naval Dockyard'));
  assert.equal(isJsonValidationError(400, 'Failed to validate JSON'), true);
  assert.match(simplifiedItinerarySystemPrompt(6), /valid JSON|polish/i);
  assert.equal(slimFactsPayload({ ideasByFocus: { beach: [1, 2, 3, 4, 5] } }).ideasByFocus.beach.length, 3);
  console.log('ok: misc helpers');
}

delete process.env.GROQ_API_KEY;
delete process.env.GROQ_MODEL;
delete process.env.AI_TIMEOUT_MS;

console.log('\nAll AI polish tests passed.');
