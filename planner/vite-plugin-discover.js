import { handleDiscoverRequest, maybeAiEnrichItinerary } from './server/discover.js';
import { buildItinerary } from './src/lib/scoring.js';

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
 * Local /api/* endpoints for destination discovery (and optional AI polish).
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
            res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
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
            const base = buildItinerary(destination, prefs || {});
            const aiDays = await maybeAiEnrichItinerary(destination, prefs || {}, base);
            return send(res, 200, {
              itinerary: aiDays || base,
              aiUsed: Boolean(aiDays),
              aiAvailable: Boolean(process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY),
            });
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
