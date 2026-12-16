/**
 * Local regression checks for Groq itinerary composition (mocked fetch).
 * Run: node planner/server/ai.test.mjs
 */
import assert from 'node:assert/strict';
import { maybeAiEnrichItinerary, buildGroundedItinerary } from './discover.js';

const draft = [
  {
    day: 1,
    title: 'Happy Isles → Little Yosemite Valley',
    focus: 'backpacking',
    items: ['Happy Isles Trailhead → Little Yosemite Valley', 'Sleep: Little Yosemite Valley'],
    tips: ['Confirm permits'],
    segment: {
      start: 'Happy Isles Trailhead',
      end: 'Little Yosemite Valley',
      distanceMi: 4.8,
      elevationFt: 2100,
      sleep: 'Little Yosemite Valley',
    },
    routeMeta: { name: 'John Muir Trail', kind: 'trail' },
  },
  {
    day: 2,
    title: 'Little Yosemite Valley → Sunrise',
    focus: 'backpacking',
    items: ['Continue on JMT'],
    tips: [],
    segment: {
      start: 'Little Yosemite Valley',
      end: 'Sunrise High Sierra Camp',
      distanceMi: 10,
      elevationFt: 2200,
      sleep: 'Sunrise High Sierra Camp',
    },
  },
  {
    day: 3,
    title: 'Sunrise → Tuolumne',
    focus: 'backpacking',
    items: ['Hike out'],
    tips: [],
    segment: {
      start: 'Sunrise High Sierra Camp',
      end: 'Tuolumne Meadows',
      distanceMi: 12,
      elevationFt: 1800,
      sleep: 'Gateway lodging',
    },
  },
  {
    day: 4,
    title: 'Recovery',
    focus: 'outdoors',
    items: ['Mist Trail to Vernal Fall'],
    tips: [],
  },
];

const dest = {
  id: 'live-yosemite-national-park',
  name: 'Yosemite National Park',
  live: true,
  kind: 'park',
  region: 'California',
  transportBlurb: 'Fly into FAT. Drive to Happy Isles.',
  routes: [
    {
      activity: 'backpacking',
      name: 'John Muir Trail — Happy Isles to Tuolumne',
      segments: draft.filter((d) => d.segment).map((d) => d.segment),
    },
    { activity: 'hiking', name: 'Mist Trail to Vernal Fall', distanceMi: 5.4, elevationFt: 1000 },
  ],
  itineraryIdeas: { sightseeing: ['Half Dome'], hiking: [], outdoors: [], city: [], backpacking: [] },
};

async function withMockFetch(handler, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = prev;
  }
}

// 1) Day-count mismatch used to return null silently — now pads and succeeds
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  const result = await withMockFetch(async () => ({
    ok: true,
    async text() {
      return JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                days: [
                  { day: 1, title: 'AI Day 1', focus: 'backpacking', items: ['A'], tips: ['t'] },
                  { day: 2, title: 'AI Day 2', focus: 'backpacking', items: ['B'], tips: [] },
                ],
              }),
            },
          },
        ],
      });
    },
  }), () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));

  assert.ok(result.itinerary, 'should compose despite shorter days array');
  assert.equal(result.itinerary.length, 4);
  assert.equal(result.itinerary[0].title, 'AI Day 1');
  assert.equal(result.itinerary[0].segment.start, 'Happy Isles Trailhead');
  assert.match(result.error || '', /day_count_adjusted/);
  console.log('ok: day-count mismatch pads instead of aiUsed:false');
}

// 2) HTTP failure surfaces safe aiError (no key)
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  const result = await withMockFetch(async () => ({
    ok: false,
    status: 400,
    async text() {
      return JSON.stringify({ error: { message: 'model_decommissioned: llama-3.1-8b-instant' } });
    },
  }), () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));

  assert.equal(result.itinerary, null);
  assert.match(result.error, /groq_request_failed/);
  assert.match(result.error, /model_decommissioned|HTTP 400/);
  assert.equal(result.error.includes('test-key'), false);
  console.log('ok: HTTP error → aiError without secret');
}

// 3) Timeout surfaces groq_timeout
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  process.env.AI_TIMEOUT_MS = '50';
  const result = await withMockFetch((url, opts = {}) => {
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
      // never resolve otherwise
    });
  }, () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));
  assert.equal(result.itinerary, null);
  assert.match(result.error, /groq_timeout/);
  delete process.env.AI_TIMEOUT_MS;
  console.log('ok: abort timeout → aiError');
}

// 4) End-to-end buildGroundedItinerary with mocked Groq (classic Yosemite, no OSM)
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  const out = await withMockFetch(async () => ({
    ok: true,
    async text() {
      return JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                days: draft.map((d, i) => ({
                  day: i + 1,
                  title: `Composed ${d.title}`,
                  focus: d.focus,
                  items: [`Polished: ${d.items[0]}`],
                  tips: ['Leave No Trace'],
                })),
              }),
            },
          },
        ],
      });
    },
  }), () =>
    buildGroundedItinerary(
      {
        ...dest,
        scores: { backpacking: 90, hiking: 70, outdoors: 60, sightseeing: 20, city: 0 },
        short: 'Park',
        tags: ['backpacking'],
        nightlyLodging: 160,
        dailyFood: 55,
        dailyActivities: 40,
        transportIn: 120,
      },
      { nights: 3, weights: { backpacking: 55, hiking: 25, outdoors: 15, sightseeing: 5, city: 0 } },
    ),
  );

  assert.equal(out.aiAvailable, true);
  assert.equal(out.aiUsed, true);
  assert.equal(out.aiError, null);
  assert.equal(out.aiModel, 'llama-3.3-70b-versatile');
  assert.match(out.itinerary[0].title, /^Composed /);
  assert.ok(out.elapsedMs < 5000, `expected fast classic path, got ${out.elapsedMs}ms`);
  console.log('ok: buildGroundedItinerary aiUsed:true via classic corridor + mock Groq');
}

delete process.env.GROQ_API_KEY;
console.log('\nAll AI tests passed.');
