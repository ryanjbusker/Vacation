/**
 * Netlify function: POST /.netlify/functions/itinerary
 * Body: { destination, prefs }
 * Grounds live places in OSM/Wikipedia trails before building the day plan.
 *
 * Never returns 500/502 for planner failures — always HTTP 200 with a usable
 * deterministic itinerary (AI polish is best-effort and silent on failure).
 */
import { buildGroundedItinerary, buildDeterministicFallback } from '../../planner/server/discover.js';

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/** Hard wall so Netlify never kills us with 502. */
const FUNCTION_BUDGET_MS = 15000;

export async function handler(event) {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'POST only' }) };
  }

  let body = {};
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        error: 'invalid_json_body',
        itinerary: [],
        aiUsed: false,
        aiAvailable: false,
        aiError: null,
      }),
    };
  }

  if (!body.destination) {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        error: 'Missing destination',
        itinerary: [],
        aiUsed: false,
        aiAvailable: false,
        aiError: null,
      }),
    };
  }

  const prefs = body.prefs || {};
  const started = Date.now();

  try {
    const work = buildGroundedItinerary(body.destination, prefs);
    let timer;
    const raced = await Promise.race([
      work.then((result) => ({ ok: true, result })),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false }), FUNCTION_BUDGET_MS);
      }),
    ]);
    clearTimeout(timer);

    if (raced.ok) {
      return { statusCode: 200, headers, body: JSON.stringify(raced.result) };
    }

    // Budget exceeded — return deterministic plan without waiting on AI/enrichment
    const fallback = await buildDeterministicFallback(body.destination, prefs);
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        ...fallback,
        aiUsed: false,
        aiError: null,
        elapsedMs: Date.now() - started,
      }),
    };
  } catch (err) {
    try {
      const fallback = await buildDeterministicFallback(body.destination, prefs);
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          ...fallback,
          aiUsed: false,
          aiError: null,
          elapsedMs: Date.now() - started,
        }),
      };
    } catch {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          destination: body.destination,
          itinerary: [],
          aiUsed: false,
          aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
          aiError: null,
          error: 'itinerary_unavailable',
          elapsedMs: Date.now() - started,
        }),
      };
    }
  }
}
