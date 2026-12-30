/**
 * Antigua honeymoon quality: POI filter, arrival airport, island logistics, beach focus.
 * Run: node planner/server/antigua-quality.test.mjs
 */
import assert from 'node:assert/strict';
import {
  isVisitablePoi,
  isVisitablePoiTitle,
  filterVisitableNames,
  ANTIGUA_BAD_ITEMS,
  inferFocusFromItems,
} from './poiFilter.js';
import {
  resolveArrivalAirport,
  extractDestinationIata,
  buildArrivalTransportTip,
  needsInterIslandTransfer,
  isOriginHubCode,
} from './airports.js';
import { summarizeTransport, buildGroundedIdeas, buildGroundedRoutes } from './trails.js';
import { buildItinerary, defaultPrefs, inferDayFocus, allocateDayFocus } from '../src/lib/scoring.js';
import { maybeAiEnrichItinerary } from './discover.js';
import { resetGroqCaches } from './groq.js';

delete process.env.GROQ_API_KEY;
delete process.env.OPENAI_API_KEY;

{
  for (const bad of ANTIGUA_BAD_ITEMS) {
    assert.equal(isVisitablePoiTitle(bad), false, `title reject: ${bad}`);
    assert.equal(isVisitablePoi(bad), false, `poi reject: ${bad}`);
  }
  assert.equal(isVisitablePoi("Nelson's Dockyard"), true);
  assert.equal(isVisitablePoi('Half Moon Bay'), true);
  assert.equal(isVisitablePoi('Darkwood Beach'), true);
  assert.equal(isVisitablePoi('Shirley Heights Lookout'), true);
  assert.equal(isVisitablePoi("Devil's Bridge"), true);
  assert.equal(isVisitablePoi('Fig Tree Drive'), true);
  assert.equal(isVisitablePoi('Stingray City'), true);
  assert.equal(isVisitablePoi('Boggy Peak'), true);
  assert.equal(isVisitablePoi('Sugar Loaf Mountain (Antigua)'), true);
  assert.equal(isVisitablePoi('Antigua and Barbuda'), false);
  assert.equal(isVisitablePoi('Louise Lake-Tack'), false);
  assert.equal(isVisitablePoi('Anthony Lake (cricketer)'), false);

  const mixed = filterVisitableNames([
    ...ANTIGUA_BAD_ITEMS,
    "Nelson's Dockyard",
    'Half Moon Bay',
    'Tourism in Antigua and Barbuda',
  ]);
  assert.deepEqual(mixed.sort(), ["Nelson's Dockyard", 'Half Moon Bay'].sort());
  console.log('ok: Antigua bad items rejected; real sights kept');
}

{
  assert.equal(isOriginHubCode('JFK'), true);
  assert.equal(isOriginHubCode('ANU'), false);
  const wiki = `{{marker|type=go|name=V. C. Bird International Airport|lat=17.1|long=-61.7}} ({{IATA|ANU}})
From the US: JetBlue (New York-JFK) Delta (Atlanta)`;
  assert.equal(extractDestinationIata(wiki), 'ANU');

  const tip = summarizeTransport(wiki, 'Antigua and Barbuda');
  assert.match(tip, /V\. C\. Bird|ANU/i);
  assert.doesNotMatch(tip, /\bJFK\b/);
  assert.doesNotMatch(tip, /drive or take a shuttle to the main entrance/i);

  const airport = await resolveArrivalAirport({
    name: 'Antigua and Barbuda',
    qid: 'Q781',
    lat: 17.05,
    lon: -61.8,
  });
  assert.equal(airport?.code, 'ANU');
  assert.match(airport?.name || '', /Bird|ANU/i);
  assert.equal(airport?.island, true);

  const built = buildArrivalTransportTip({ name: 'Antigua and Barbuda' }, airport);
  assert.match(built, /ANU|Bird/i);
  assert.match(built, /no drive from mainland|taxi or resort shuttle/i);
  assert.doesNotMatch(built, /\bJFK\b/);
  console.log('ok: arrival airport is ANU; no JFK drive tip');
}

{
  const ferry = needsInterIslandTransfer('Antigua and Barbuda', 'Barbuda');
  assert.equal(ferry.needed, true);
  assert.match(ferry.tip, /ferry/i);
  assert.equal(needsInterIslandTransfer('Antigua and Barbuda', "Nelson's Dockyard").needed, false);
  console.log('ok: Barbuda day needs ferry logistics');
}

{
  assert.equal(inferFocusFromItems(['Darkwood Beach', 'sunset at Shirley Heights Lookout']), 'beach');
  assert.equal(inferDayFocus(['Snorkeling near Stingray City', 'Half Moon Bay']), 'beach');
  assert.equal(inferFocusFromItems(["Nelson's Dockyard", "Betty's Hope plantation"]), 'sightseeing');
  assert.equal(inferDayFocus(['Highline Trail — 11.8 mi, 800 ft gain, Hard']), 'hiking');
  // city label must not stick on snorkel content
  assert.equal(inferDayFocus(['Snorkeling at Half Moon Bay'], 'city'), 'beach');
  console.log('ok: day focus labels match contents');
}

{
  const focus = allocateDayFocus({ beach: 50, sightseeing: 30, outdoors: 20, hiking: 0, city: 0, backpacking: 0 }, 6);
  assert.ok(focus.filter((f) => f === 'beach').length >= 2, focus.join());
  console.log('ok: beach weight allocates beach days');
}

{
  // Grounded fallback with real Antigua-like features (no network) — honeymoon weights
  const dest = {
    id: 'live-antigua-and-barbuda',
    name: 'Antigua and Barbuda',
    live: true,
    kind: 'heritage',
    country: 'INTL',
    region: 'Caribbean',
    lat: 17.05,
    lon: -61.8,
    qid: 'Q781',
    scores: { sightseeing: 70, hiking: 25, outdoors: 70, city: 35, backpacking: 5, beach: 90 },
    nightlyLodging: 220,
    dailyFood: 70,
    dailyActivities: 55,
    transportIn: 40,
    arrivalAirport: {
      code: 'ANU',
      name: 'V. C. Bird International Airport',
      lat: 17.1367,
      lon: -61.7931,
      island: true,
      label: 'V. C. Bird International Airport (ANU)',
    },
    transportBlurb:
      'Fly into V. C. Bird International Airport (ANU). Take a taxi or resort shuttle to your lodging — there is no drive from mainland hubs.',
    routes: [],
    itineraryIdeas: {},
  };

  const features = {
    trails: [],
    camps: [],
    trailheads: [],
    attractions: [
      "Nelson's Dockyard",
      'Shirley Heights Lookout',
      'Half Moon Bay',
      'Darkwood Beach',
      'Stingray City',
      "Devil's Bridge",
      'Fig Tree Drive',
      "Betty's Hope",
      'English Harbour',
    ],
    attractionMeta: {
      'Half Moon Bay': { kind: 'beach' },
      'Darkwood Beach': { kind: 'beach' },
    },
    transport: dest.transportBlurb,
    arrivalAirport: dest.arrivalAirport,
    points: {
      "Nelson's Dockyard": { lat: 17.008, lon: -61.764 },
      'Shirley Heights Lookout': { lat: 17.002, lon: -61.752 },
      'Half Moon Bay': { lat: 17.033, lon: -61.68 },
      'Darkwood Beach': { lat: 17.05, lon: -61.89 },
      "Devil's Bridge": { lat: 17.1, lon: -61.68 },
    },
    themes: null,
  };

  const routes = buildGroundedRoutes(dest, features, 5);
  const ideas = buildGroundedIdeas(dest, features, routes.routes);
  assert.ok(ideas.itineraryIdeas.beach.length >= 2, ideas.itineraryIdeas.beach);
  assert.ok(ideas.itineraryIdeas.beach.some((n) => /beach|bay|stingray/i.test(n)));
  assert.ok(!ideas.itineraryIdeas.sightseeing.some((n) => ANTIGUA_BAD_ITEMS.includes(n)));

  const prefs = defaultPrefs(dest, {
    nights: 5,
    budget: 4500,
    homeAirport: 'IAH',
    occasion: 'honeymoon',
    weights: { beach: 45, outdoors: 20, sightseeing: 25, city: 10, hiking: 0, backpacking: 0 },
  });
  assert.equal(prefs.occasion, 'honeymoon');

  const enriched = {
    ...dest,
    routes: routes.routes,
    itineraryIdeas: ideas.itineraryIdeas,
    placePoints: features.points,
  };
  const days = buildItinerary(enriched, prefs);
  assert.equal(days.length, 6);
  const allItems = days.flatMap((d) => d.items).join(' | ');
  for (const bad of ANTIGUA_BAD_ITEMS) {
    assert.ok(!allItems.includes(bad), `itinerary must not include ${bad}`);
  }
  assert.match(allItems, /Beach|Bay|Dockyard|Heights|Bridge|Stingray|Fig Tree/i);
  const beachDays = days.filter((d) => d.focus === 'beach');
  assert.ok(beachDays.length >= 2, `expected beach days, got ${days.map((d) => d.focus).join()}`);
  // Focus labels match contents (arrival/departure may mix logistics with sights).
  // Historic dockyard/fort wins over beach when both appear on the same day.
  for (const d of days) {
    if (d.pacing === 'travel') continue;
    const text = d.items.join(' ');
    if (/dockyard|fort|naval|plantation|betty/i.test(text) && !/beach|snorkel|stingray/i.test(text)) {
      assert.notEqual(d.focus, 'beach', `day ${d.day}: ${text}`);
    } else if (/beach|snorkel|stingray/i.test(text) && !/dockyard|fort|naval/i.test(text)) {
      assert.equal(d.focus, 'beach', `day ${d.day}: ${text}`);
    }
    if (d.focus === 'city') {
      assert.doesNotMatch(text, /snorkel|stingray/i, `city day ${d.day} must not be snorkel`);
    }
  }
  // Nelson's Dockyard and Antigua Naval Dockyard must not both appear
  const dock = days.flatMap((d) => d.items).filter((it) => /dockyard/i.test(it));
  assert.ok(dock.length <= 1, `dockyard once: ${dock.join(' | ')}`);
  // Arrival tip
  const tipBlob = [...(days[0].tips || []), ...(days[0].items || [])].join(' ');
  assert.match(tipBlob + ' ' + dest.transportBlurb, /ANU|Bird/i);
  assert.doesNotMatch(tipBlob, /Fly into JFK/i);

  console.log('ok: grounded Antigua honeymoon uses real sights + beach focus');
  console.log(
    'sample:',
    days.map((d) => `D${d.day}[${d.focus}] ${d.title}: ${d.items.slice(0, 3).join('; ')}`).join('\n  '),
  );
}

{
  // AI must not keep Antigua bad Wikipedia titles even if the model invents them
  const dest = {
    name: 'Antigua and Barbuda',
    routes: [],
    itineraryIdeas: {
      beach: ['Half Moon Bay', 'Darkwood Beach'],
      sightseeing: ["Nelson's Dockyard", 'Shirley Heights Lookout'],
      outdoors: ["Devil's Bridge", 'Fig Tree Drive'],
      city: ['English Harbour'],
      hiking: [],
      backpacking: [],
    },
    transportBlurb: 'Fly into V. C. Bird International Airport (ANU).',
    arrivalAirport: { code: 'ANU', name: 'V. C. Bird International Airport', island: true },
  };
  const base = buildItinerary(
    { ...dest, nightlyLodging: 200, dailyFood: 60, dailyActivities: 40, transportIn: 40, country: 'INTL', scores: dest.scores || { beach: 80 } },
    { nights: 3, weights: { beach: 50, sightseeing: 30, outdoors: 20 } },
  );
  let sent = null;
  const prevFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = 'test-key-not-real';
  resetGroqCaches();
  globalThis.fetch = async (url, init) => {
    const body = String(url).includes('/models')
      ? { data: [{ id: 'openai/gpt-oss-20b' }] }
      : ((sent = JSON.parse(init.body)), {
          model: 'openai/gpt-oss-20b',
          choices: [
            {
              message: {
                // Attempt to inject bad Wikipedia POIs via a free-form days payload —
                // polish validation must discard it (deterministic plan wins).
                content: JSON.stringify({
                  days: base.map((d, i) => ({
                    day: d.day,
                    title: d.title,
                    focus: d.focus,
                    items: i === 1 ? ANTIGUA_BAD_ITEMS.slice(0, 4) : d.items,
                    tips: i === 0 ? ['Fly into JFK; drive or shuttle to Antigua and Barbuda'] : [],
                  })),
                }),
              },
            },
          ],
        });
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  try {
    const ai = await maybeAiEnrichItinerary(dest, { nights: 3, occasion: 'honeymoon', weights: { beach: 50, sightseeing: 30, outdoors: 20 } }, base);
    assert.ok(sent, 'expected groq request');
    assert.match(sent.messages[0].content, /polish|wording|id/i);
    const payload = JSON.parse(sent.messages[1].content);
    assert.ok(Array.isArray(payload.days), 'compact polish days required');
    // Invalid composition-style payload must be discarded
    assert.equal(ai.itinerary, null, 'bad AI days must not replace deterministic plan');
    assert.match(ai.error || '', /polish_/);
  } finally {
    globalThis.fetch = prevFetch;
    delete process.env.GROQ_API_KEY;
    resetGroqCaches();
  }
  console.log('ok: AI polish discards Antigua bad Wikipedia inventions');
}

console.log('\nAll antigua-quality tests passed.');
