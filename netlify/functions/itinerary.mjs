/**
 * Netlify function: POST /.netlify/functions/itinerary
 * Body: { destination, prefs }
 * Grounds live places in OSM/Wikipedia trails before building the day plan.
 */
import { buildGroundedItinerary } from '../../planner/server/discover.js';

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export async function handler(event) {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'POST only' }) };
  }
  try {
    const body = JSON.parse(event.body || '{}');
    if (!body.destination) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing destination' }) };
    }
    const result = await buildGroundedItinerary(body.destination, body.prefs || {});
    return { statusCode: 200, headers, body: JSON.stringify(result) };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || 'Itinerary failed' }),
    };
  }
}
