import {
  handleDiscoverRequest,
  handleLookupRequest,
  buildGroundedItinerary,
  getAiStatus,
} from './server/discover.js';
import { handleGeocodeRequest } from './server/geocode.js';
import { handleDriveStopsRequest } from './server/driveStops.js';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8') || '{}';
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

/**
 * Local /api/* endpoints for destination discovery and grounded itineraries.
 */
export function discoverApiPlugin() {
  return {
    name: 'wanderweight-discover-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          if (req.method === 'OPTIONS' && req.url?.startsWith('/api/')) {
            res.statusCode = 204;
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
            return res.end();
          }

          if (req.url === '/api/discover' && req.method === 'POST') {
            const body = await readBody(req);
            const result = await handleDiscoverRequest(body);
            return send(res, 200, result);
          }

          if (req.url === '/api/itinerary' && req.method === 'POST') {
            const body = await readBody(req);
            const { destination, prefs } = body;
            if (!destination) return send(res, 400, { error: 'Missing destination' });
            const result = await buildGroundedItinerary(destination, prefs || {});
            return send(res, 200, result);
          }

          if ((req.url === '/api/ai-status' || req.url?.startsWith('/api/ai-status?')) && req.method === 'GET') {
            const result = await getAiStatus();
            return send(res, 200, result);
          }

          if (req.url === '/api/lookup' && req.method === 'POST') {
            const body = await readBody(req);
            const result = await handleLookupRequest(body);
            const status = result.error && !result.destination ? 404 : 200;
            return send(res, status, result);
          }

          if (req.url === '/api/geocode' && req.method === 'POST') {
            const body = await readBody(req);
            const result = await handleGeocodeRequest(body);
            return send(res, 200, result);
          }

          if (req.url === '/api/drive-stops' && req.method === 'POST') {
            const body = await readBody(req);
            const result = await handleDriveStopsRequest(body);
            return send(res, 200, result);
          }

          return next();
        } catch (err) {
          console.error('[discover-api]', err);
          return send(res, 500, { error: err.message || 'Discovery failed' });
        }
      });
    },
  };
}
