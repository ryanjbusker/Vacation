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
  applyAiPolish,
  attachPolishIds,
} from './aiPolish.js';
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
  try {
    return await fn();
  } finally {
    globalThis.fetch = prev;
    resetGroqCaches();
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

function validPolishFromDraft(titlePrefix = 'Polished') {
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
    extractFirstJsonObject('Sure:\n```json\n{"days":[{"id":"day-1"}]}\n```'),
    { days: [{ id: 'day-1' }] },
  );
  assert.equal(extractFirstJsonObject('no json here'), null);
  console.log('ok: extractFirstJsonObject');
}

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

// --- validate rejects reorder / duplicate / stop change ---
{
  const skeleton = buildPolishSkeleton(draft);
  assert.equal(validateAiPolish(validPolishFromDraft(), skeleton).ok, true);

  const dupDay = validPolishFromDraft();
  dupDay.days[1] = { ...dupDay.days[0] };
  assert.match(validateAiPolish(dupDay, skeleton).error, /day_id|duplicate/);

  const badCount = validPolishFromDraft();
  badCount.days = badCount.days.slice(0, 2);
  assert.match(validateAiPolish(badCount, skeleton).error, /day_count/);

  const stopChange = validPolishFromDraft();
  const am = stopChange.days[1].blocks.morning[0];
  am.text = 'Completely Different Fake Trail';
  assert.match(validateAiPolish(stopChange, skeleton).error, /stop_changed/);

  const reorder = validPolishFromDraft();
  const m = reorder.days[1].blocks.morning;
  const a = reorder.days[1].blocks.afternoon;
  reorder.days[1].blocks.morning = a;
  reorder.days[1].blocks.afternoon = m;
  assert.equal(validateAiPolish(reorder, skeleton).ok, false);

  console.log('ok: validateAiPolish rejects bad shapes');
}

// 1) Valid polish applied — titles/tips change, stops locked
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  const polish = validPolishFromDraft('Nice');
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

// 2) Invalid reorder/duplicate → discard (itinerary null)
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  const bad = validPolishFromDraft();
  // Swap two day ids → validation fail
  bad.days[1].id = draft[2].polishId || 'day-3';
  const result = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    return chatOk(bad);
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.equal(result.itinerary, null);
  assert.match(result.error || '', /polish_/);
  console.log('ok: invalid polish discarded');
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

// 4) 429 → fall back (no cascade to another model)
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  assert.equal(isRateLimitError(429, 'Rate limit reached'), true);
  const chatModels = [];
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      return modelsList([GROQ_POLISH_MODEL, 'llama-3.1-8b-instant']);
    }
    const body = JSON.parse(opts.body);
    chatModels.push(body.model);
    return httpErr(429, 'Rate limit reached for model');
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.equal(result.itinerary, null);
  assert.match(result.error, /rate_limit|429/i);
  assert.deepEqual([...new Set(chatModels)], [GROQ_POLISH_MODEL]);
  console.log('ok: 429 → discard; no multi-model cascade');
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
    return chatOk(validPolishFromDraft());
  }, () => maybeAiEnrichItinerary(dest, { nights: 5 }, draft));

  assert.equal(chatModels[0], GROQ_POLISH_MODEL);
  assert.ok(result.itinerary);
  delete process.env.GROQ_MODEL;
  console.log('ok: slow GROQ_MODEL ignored; polish model fixed');
}

// 6) buildGroundedItinerary silent fallback on AI failure
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  process.env.AI_TIMEOUT_MS = '30';
  const out = await withMockFetch((url, opts = {}) => {
    if (String(url).includes('/models')) return modelsList([GROQ_POLISH_MODEL]);
    // Overpass / wiki noise → empty ok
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
  const polished = applyAiPolish(draft, validPolishFromDraft('X'));
  assert.equal(polished[1].blocks.morning[0].text, draft[1].blocks.morning[0].text);
  assert.equal(polished[3].blocks.afternoon[0].text, "Betty's Hope");
  assert.match(polished[0].title, /^X:/);
  console.log('ok: applyAiPolish wording only');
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
