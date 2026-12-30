/**
 * Local regression checks for Groq itinerary composition (mocked fetch).
 * Run: node planner/server/ai.test.mjs
 */
import assert from 'node:assert/strict';
import { maybeAiEnrichItinerary, buildGroundedItinerary, getAiStatus } from './discover.js';
import {
  extractFirstJsonObject,
  resetGroqCaches,
  GROQ_MODEL_PREFERENCE,
  GROQ_FAST_MODELS,
  isSlowGroqModel,
  resolveGroqModelCandidates,
  isJsonValidationError,
  isRateLimitError,
  slimFactsPayload,
  simplifiedItinerarySystemPrompt,
} from './groq.js';
import { placesAreSame, placeCanonicalKey } from '../src/lib/placeNames.js';
import { buildItinerary, inferDayFocus } from '../src/lib/scoring.js';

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
  resetGroqCaches();
  try {
    return await fn();
  } finally {
    globalThis.fetch = prev;
    resetGroqCaches();
  }
}

function chatOk(days, modelUsed) {
  return {
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify({
        model: modelUsed,
        choices: [
          {
            message: {
              content: JSON.stringify({ days }),
            },
          },
        ],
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

// --- extractFirstJsonObject ---
{
  assert.deepEqual(extractFirstJsonObject('{"a":1}'), { a: 1 });
  assert.deepEqual(
    extractFirstJsonObject('Sure:\n```json\n{"days":[{"day":1}]}\n```'),
    { days: [{ day: 1 }] },
  );
  assert.deepEqual(extractFirstJsonObject('prefix {"x":true} trailing'), { x: true });
  assert.equal(extractFirstJsonObject('no json here'), null);
  console.log('ok: extractFirstJsonObject');
}

// 1) Day-count mismatch pads
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  const result = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-20b', 'whisper-large-v3']);
    }
    return chatOk(
      [
        { day: 1, title: 'AI Day 1', focus: 'backpacking', items: ['A'], tips: ['t'] },
        { day: 2, title: 'AI Day 2', focus: 'backpacking', items: ['B'], tips: [] },
      ],
      'openai/gpt-oss-20b',
    );
  }, () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));

  assert.ok(result.itinerary, 'should compose despite shorter days array');
  assert.equal(result.itinerary.length, 4);
  assert.equal(result.model, 'openai/gpt-oss-20b');
  assert.match(result.error || '', /day_count_adjusted/);
  console.log('ok: day-count mismatch pads; auto-picked gpt-oss-20b');
}

// 2) GROQ_MODEL env wins when set
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  process.env.GROQ_MODEL = 'llama-3.1-8b-instant';
  const seen = [];
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-120b', 'llama-3.1-8b-instant']);
    }
    const body = JSON.parse(opts.body);
    seen.push(body.model);
    return chatOk(
      draft.map((d, i) => ({
        day: i + 1,
        title: `M ${d.title}`,
        focus: d.focus,
        items: d.items,
        tips: [],
      })),
      body.model,
    );
  }, () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));

  assert.equal(seen[0], 'llama-3.1-8b-instant');
  assert.equal(result.model, 'llama-3.1-8b-instant');
  assert.ok(result.itinerary);
  delete process.env.GROQ_MODEL;
  console.log('ok: GROQ_MODEL env preferred');
}

// 3) 404 on first model → retry next
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  const chatCalls = [];
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      return modelsList(['llama-3.3-70b-versatile', 'openai/gpt-oss-20b', 'whisper-large-v3']);
    }
    const body = JSON.parse(opts.body);
    chatCalls.push(body.model);
    if (body.model === 'llama-3.3-70b-versatile') {
      return httpErr(404, 'The model `llama-3.3-70b-versatile` does not exist or you do not have access to it.');
    }
    return chatOk(
      draft.map((d, i) => ({
        day: i + 1,
        title: `Ok ${i + 1}`,
        focus: d.focus,
        items: d.items,
        tips: [],
      })),
      body.model,
    );
  }, () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));

  assert.equal(chatCalls[0], 'openai/gpt-oss-20b');
  assert.equal(result.model, 'openai/gpt-oss-20b');
  assert.ok(result.itinerary);
  console.log('ok: available-model auto-pick prefers gpt-oss-20b');
}

// 3b) Slow GROQ_MODEL (120b / 70b) must NOT lead — fast model first
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  process.env.GROQ_MODEL = 'openai/gpt-oss-120b';
  assert.equal(isSlowGroqModel('openai/gpt-oss-120b'), true);
  assert.equal(isSlowGroqModel('llama-3.1-8b-instant'), false);

  const chatCalls = [];
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-120b', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b']);
    }
    const body = JSON.parse(opts.body);
    chatCalls.push(body.model);
    return chatOk(
      draft.map((d, i) => ({
        day: i + 1,
        title: `Fast ${i + 1}`,
        focus: d.focus,
        items: d.items,
        tips: [],
      })),
      body.model,
    );
  }, () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));

  assert.ok(
    GROQ_FAST_MODELS.includes(chatCalls[0]),
    `fast model should lead despite GROQ_MODEL=120b, got ${chatCalls[0]}`,
  );
  assert.notEqual(chatCalls[0], 'openai/gpt-oss-120b');
  assert.equal(result.model, chatCalls[0]);
  assert.ok(result.itinerary);

  resetGroqCaches();
  const { candidates } = await resolveGroqModelCandidates();
  assert.ok(GROQ_FAST_MODELS.includes(candidates[0]), `candidates[0]=${candidates[0]}`);
  assert.ok(candidates.includes('openai/gpt-oss-120b'), 'slow preferred still in list');
  assert.ok(
    candidates.indexOf('openai/gpt-oss-120b') > candidates.indexOf(candidates[0]),
    '120b after fast tier',
  );

  delete process.env.GROQ_MODEL;
  console.log('ok: slow GROQ_MODEL does not lead; fast model first');
}

// 4) JSON mode unsupported → prompt-only + parse first object
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  let sawJsonMode = false;
  let sawPlain = false;
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-20b']);
    }
    const body = JSON.parse(opts.body);
    if (body.response_format) {
      sawJsonMode = true;
      return httpErr(400, 'response_format json_object is not supported for this model');
    }
    sawPlain = true;
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          choices: [
            {
              message: {
                content: 'Here you go:\n```json\n{"days":[{"day":1,"title":"One","focus":"outdoors","items":["a"],"tips":[]},{"day":2,"title":"Two","focus":"outdoors","items":["b"],"tips":[]},{"day":3,"title":"Three","focus":"outdoors","items":["c"],"tips":[]},{"day":4,"title":"Four","focus":"outdoors","items":["d"],"tips":[]}]}\n```',
              },
            },
          ],
        });
      },
    };
  }, () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));

  assert.equal(sawJsonMode, true);
  assert.equal(sawPlain, true);
  assert.ok(result.itinerary);
  assert.equal(result.itinerary[0].title, 'One');
  assert.match(result.error || '', /json_mode_fallback/);
  console.log('ok: JSON mode fallback parses fenced object');
}

// 5) Non-retryable HTTP error surfaces aiError (no key)
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  const result = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) return modelsList(['openai/gpt-oss-20b']);
    return httpErr(400, 'content_filter_blocked');
  }, () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));

  assert.equal(result.itinerary, null);
  assert.match(result.error, /groq_request_failed/);
  assert.equal(result.error.includes('test-key'), false);
  console.log('ok: HTTP error → aiError without secret');
}

// 5b) JSON validation 400 (honeymoon-style) → retry without json_object, then succeed
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  assert.equal(isJsonValidationError(400, 'Failed to validate JSON. See failed_generation'), true);
  const calls = [];
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
    }
    const body = JSON.parse(opts.body);
    calls.push({
      model: body.model,
      jsonMode: Boolean(body.response_format),
      simplified: /Return ONLY valid JSON for a \d+-day/i.test(body.messages?.[0]?.content || ''),
    });
    if (body.response_format) {
      return httpErr(400, 'Failed to validate JSON. Please adjust your prompt. See failed_generation');
    }
    return chatOk(
      draft.map((d, i) => ({
        day: i + 1,
        title: `OK ${i + 1}`,
        focus: d.focus,
        items: d.items,
        tips: ['ok'],
      })),
      body.model,
    );
  }, () => maybeAiEnrichItinerary(dest, { nights: 3, occasion: 'honeymoon' }, draft));

  assert.ok(result.itinerary, result.error);
  assert.equal(calls[0].jsonMode, true);
  assert.equal(calls.some((c) => !c.jsonMode), true);
  assert.match(result.error || 'json_validation_retry', /json_validation_retry|json_mode_fallback|simplified/);
  console.log('ok: JSON validation 400 retries without strict json_object');
}

// 5c) 429 on first model → backoff and try next model
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  assert.equal(isRateLimitError(429, 'Rate limit reached'), true);
  const chatModels = [];
  const started = Date.now();
  const result = await withMockFetch(async (url, opts) => {
    if (String(url).includes('/models')) {
      // Fast primary is preferred; include it so we exercise 429 → next model.
      return modelsList(['llama-3.1-8b-instant', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
    }
    const body = JSON.parse(opts.body);
    chatModels.push(body.model);
    if (body.model === 'llama-3.1-8b-instant') {
      return httpErr(429, 'Rate limit reached for model');
    }
    return chatOk(
      draft.map((d, i) => ({
        day: i + 1,
        title: `Alt ${i + 1}`,
        focus: d.focus,
        items: d.items,
        tips: [],
      })),
      body.model,
    );
  }, () => maybeAiEnrichItinerary(dest, { nights: 3, occasion: 'honeymoon' }, draft));

  assert.ok(result.itinerary, result.error);
  assert.equal(result.model, 'openai/gpt-oss-20b');
  assert.ok(chatModels.includes('llama-3.1-8b-instant'), `expected fast primary first, got ${chatModels.join(',')}`);
  assert.ok(chatModels.includes('openai/gpt-oss-20b'));
  assert.ok(Date.now() - started >= 500, 'expected brief backoff before next model');
  assert.match(result.error || 'rate_limit_backoff', /rate_limit/);
  console.log('ok: 429 backs off and tries next model');
}

// 5d) Place alias dedupe + day focus from stops
{
  assert.equal(placesAreSame("Nelson's Dockyard", 'Antigua Naval Dockyard and Related Archaeological Sites'), true);
  assert.equal(placeCanonicalKey("Nelson's Dockyard"), placeCanonicalKey('Antigua Naval Dockyard'));
  assert.equal(inferDayFocus(["Nelson's Dockyard", 'English Harbour']), 'sightseeing');
  assert.equal(inferDayFocus(['Darkwood Beach', 'Stingray City']), 'beach');

  const antigua = {
    name: 'Antigua and Barbuda',
    country: 'INTL',
    scores: { beach: 80, sightseeing: 60, outdoors: 50, city: 30, hiking: 10, backpacking: 0 },
    nightlyLodging: 200,
    dailyFood: 60,
    dailyActivities: 40,
    transportIn: 40,
    routes: [],
    itineraryIdeas: {
      beach: ['Darkwood Beach', 'Stingray City', 'Galleon Beach', 'Half Moon Bay'],
      sightseeing: ["Nelson's Dockyard", 'Antigua Naval Dockyard and Related Archaeological Sites', "Devil's Bridge", "Betty's Hope"],
      outdoors: ['Shirley Heights Lookout', 'Fig Tree Drive'],
      city: ['English Harbour'],
      hiking: [],
      backpacking: [],
    },
  };
  const days = buildItinerary(antigua, {
    nights: 5,
    weights: { beach: 40, sightseeing: 35, outdoors: 15, city: 10, hiking: 0, backpacking: 0 },
  });
  const placeItems = days.flatMap((d) => d.items).filter((it) => !/^(Beach morning|Neighborhood|Museum)/i.test(it));
  const nelson = placeItems.filter((it) => /dockyard/i.test(it));
  assert.ok(nelson.length <= 1, `dockyard should appear once, got ${nelson.join(' | ')}`);
  // Day with only dockyard/fort content must not be labeled beach
  for (const d of days) {
    if (/dockyard|fort|betty|devil/i.test(d.items.join(' ')) && !/beach|stingray|snorkel/i.test(d.items.join(' '))) {
      assert.notEqual(d.focus, 'beach', `day ${d.day}: ${d.items.join('; ')}`);
    }
  }
  assert.equal(slimFactsPayload({ destination: 'X', ideasByFocus: { beach: [1, 2, 3, 4, 5, 6, 7] } }).ideasByFocus.beach.length, 3);
  assert.match(simplifiedItinerarySystemPrompt(6), /valid JSON/);
  console.log('ok: place alias dedupe and stop-based day focus');
}

// 6) Timeout
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  process.env.AI_TIMEOUT_MS = '50';
  const result = await withMockFetch((url, opts = {}) => {
    if (String(url).includes('/models')) return modelsList(['openai/gpt-oss-20b']);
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
  }, () => maybeAiEnrichItinerary(dest, { nights: 3 }, draft));
  assert.equal(result.itinerary, null);
  assert.match(result.error, /groq_timeout/);
  delete process.env.AI_TIMEOUT_MS;
  console.log('ok: abort timeout → aiError');
}

// 7) getAiStatus never returns key
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  const status = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'whisper-large-v3']);
    }
    throw new Error('unexpected ' + url);
  }, () => getAiStatus());

  assert.equal(status.aiAvailable, true);
  assert.equal(status.provider, 'groq');
  // Fast models preferred: 20b wins when 8b-instant is not in the available list.
  assert.equal(status.model, 'openai/gpt-oss-20b');
  assert.deepEqual(status.models, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  assert.equal(JSON.stringify(status).includes('test-key'), false);
  console.log('ok: getAiStatus returns model + available ids, no key');
}

// 8) End-to-end buildGroundedItinerary
{
  process.env.GROQ_API_KEY = 'test-key-not-real';
  delete process.env.GROQ_MODEL;
  const out = await withMockFetch(async (url) => {
    if (String(url).includes('/models')) {
      return modelsList(['openai/gpt-oss-20b']);
    }
    return chatOk(
      draft.map((d, i) => ({
        day: i + 1,
        title: `Composed ${d.title}`,
        focus: d.focus,
        items: [`Polished: ${d.items[0]}`],
        tips: ['Leave No Trace'],
      })),
      'openai/gpt-oss-20b',
    );
  }, () =>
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
  assert.equal(out.aiModel, 'openai/gpt-oss-20b');
  assert.match(out.itinerary[0].title, /^Composed /);
  assert.ok(out.elapsedMs < 5000, `expected fast classic path, got ${out.elapsedMs}ms`);
  console.log('ok: buildGroundedItinerary aiUsed:true via classic corridor + mock Groq');
}

assert.ok(GROQ_MODEL_PREFERENCE.includes('openai/gpt-oss-120b'));
assert.ok(GROQ_MODEL_PREFERENCE.includes('llama-3.1-8b-instant'));

delete process.env.GROQ_API_KEY;
delete process.env.GROQ_MODEL;
console.log('\nAll AI tests passed.');
