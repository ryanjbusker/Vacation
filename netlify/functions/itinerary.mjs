/**
 * Netlify function: POST /.netlify/functions/itinerary
 * Body: { destination, prefs }
 * Grounds live places in OSM/Wikipedia trails before building the day plan.
 *
 * Never returns 500/502 for planner failures — always HTTP 200 with a usable
 * deterministic itinerary (AI polish is best-effort and silent on failure).
 *
 * Debug: ?debug=1 or header x-debug: 1 adds aiDiagnostics (no secrets).
 */
import { connectLambda } from '@netlify/blobs';
import { buildGroundedItinerary, buildDeterministicFallback } from '../../planner/server/discover.js';

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, x-debug',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/** Hard wall so Netlify never kills us with 502. */
const FUNCTION_BUDGET_MS = 15000;

function wantsDebug(event) {
  const q = event.queryStringParameters || {};
  if (q.debug === '1' || q.debug === 'true') return true;
  const h = event.headers || {};
  const v = h['x-debug'] ?? h['X-Debug'] ?? h['X-DEBUG'];
  return v === '1' || v === 'true';
}

export async function handler(event) {
  try {
    connectLambda(event);
  } catch {
    /* Functions 2.0 injects blobs context automatically */
  }
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'POST only' }) };
  }

  const debug = wantsDebug(event);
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
        ...(debug
          ? {
              aiDiagnostics: {
                aiAttempted: false,
                aiMs: 0,
                polishKept: false,
                discardReason: 'invalid_json_body',
                totalMs: 0,
              },
            }
          : {}),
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
        ...(debug
          ? {
              aiDiagnostics: {
                aiAttempted: false,
                aiMs: 0,
                polishKept: false,
                discardReason: 'missing_destination',
                totalMs: 0,
              },
            }
          : {}),
      }),
    };
  }

  const prefs = { ...(body.prefs || {}), ...(debug ? { debug: true } : {}) };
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
      const result = raced.result;
      // Ensure diagnostics when debug requested (fallback path may omit them).
      if (debug && !result.aiDiagnostics) {
        result.aiDiagnostics = {
          aiAttempted: Boolean(result.aiUsed),
          aiMs: 0,
          polishKept: Boolean(result.aiUsed),
          discardReason: result.aiUsed ? null : 'unknown',
          totalMs: result.elapsedMs ?? Date.now() - started,
        };
      }
      if (!debug && result.aiDiagnostics) delete result.aiDiagnostics;
      return { statusCode: 200, headers, body: JSON.stringify(result) };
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
        ...(debug
          ? {
              aiDiagnostics: {
                aiAttempted: false,
                aiMs: 0,
                polishKept: false,
                discardReason: 'function_budget_exceeded',
                totalMs: Date.now() - started,
              },
            }
          : {}),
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
          ...(debug
            ? {
                aiDiagnostics: {
                  aiAttempted: false,
                  aiMs: 0,
                  polishKept: false,
                  discardReason: 'handler_exception',
                  totalMs: Date.now() - started,
                },
              }
            : {}),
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
          ...(debug
            ? {
                aiDiagnostics: {
                  aiAttempted: false,
                  aiMs: 0,
                  polishKept: false,
                  discardReason: 'itinerary_unavailable',
                  totalMs: Date.now() - started,
                },
              }
            : {}),
        }),
      };
    }
  }
}
