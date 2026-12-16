/**
 * Netlify function: GET /.netlify/functions/ai-status
 * Returns { aiAvailable, model, models, ... } — never the API key.
 */
import { getAiStatus } from '../../planner/server/discover.js';

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function handler(event) {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'GET only' }) };
  }
  try {
    const status = await getAiStatus();
    return { statusCode: 200, headers, body: JSON.stringify(status) };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || 'AI status failed' }),
    };
  }
}
