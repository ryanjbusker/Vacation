/**
 * Live destination discovery via Wikidata SPARQL + Wikipedia.
 * No API key required. Identify with a descriptive User-Agent.
 */

export const USER_AGENT =
  'WanderWeight/1.1 (https://github.com/ryanjbusker/Vacation; educational vacation planner demo)';

const SPARQL_ENDPOINT = 'https://query.wikidata.org/sparql';
const WIKI_API = 'https://en.wikipedia.org/w/api.php';
const WIKI_SUMMARY = 'https://en.wikipedia.org/api/rest_v1/page/summary';

/** Extra city seeds (Wikipedia titles) fetched live — expands beyond the curated 12. */
export const CITY_SEEDS = {
  US: [
    'San Francisco',
    'New Orleans',
    'Chicago',
    'Austin, Texas',
    'Seattle',
    'Miami',
    'Boston',
    'Portland, Oregon',
    'Santa Fe, New Mexico',
    'Charleston, South Carolina',
  ],
  INTL: [
    'Paris',
    'Rome',
    'Amsterdam',
    'Prague',
    'Cape Town',
    'Sydney',
    'Queenstown, New Zealand',
    'Cusco',
    'Marrakesh',
    'Interlaken',
    'Dubrovnik',
    'Hanoi',
    'Mexico City',
    'Edinburgh',
    'Buenos Aires',
  ],
};

/** Well-known park/area Wikipedia titles for reliable live enrichment. */
export const PARK_SEEDS = {
  US: [
    'Yosemite National Park',
    'Acadia National Park',
    'Rocky Mountain National Park',
    'Glacier National Park (U.S.)',
    'Arches National Park',
    'Joshua Tree National Park',
    'Everglades National Park',
    'Denali National Park and Preserve',
    'Bryce Canyon National Park',
    'Great Smoky Mountains National Park',
  ],
  INTL: [
    'Plitvice Lakes National Park',
    'Fiordland National Park',
    'Kruger National Park',
    'Banff National Park',
    'Torres del Paine National Park',
    'Jasper National Park',
    'Sagarmatha National Park',
    'Abel Tasman National Park',
    'Cinque Terre',
    'Swiss Alps Jungfrau-Aletsch',
  ],
};

async function fetchJson(url, { timeoutMs = 25000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

export async function runSparql(query, timeoutMs = 28000) {
  const url = `${SPARQL_ENDPOINT}?format=json&query=${encodeURIComponent(query)}`;
  return fetchJson(url, { timeoutMs });
}

function parsePoint(value) {
  // Point(long lat)
  if (!value || typeof value !== 'string') return null;
  const m = value.match(/Point\(([-\d.]+)\s+([-\d.]+)\)/);
  if (!m) return null;
  return { lon: Number(m[1]), lat: Number(m[2]) };
}

function wikiTitleFromUrl(url) {
  if (!url) return null;
  const parts = url.split('/wiki/');
  if (parts.length < 2) return null;
  return decodeURIComponent(parts[1].replace(/_/g, ' '));
}

/**
 * Discover national parks / protected areas from Wikidata.
 */
export async function discoverParks({ region = 'ANY', limit = 18 } = {}) {
  const countryFilter =
    region === 'US'
      ? '?item wdt:P17 wd:Q30 .'
      : region === 'INTL'
        ? '?item wdt:P17 ?country . FILTER(?country != wd:Q30)'
        : '';

  // National park (Q46169) and national park of the United States (Q349102) loosely via subclass
  const query = `
SELECT DISTINCT ?item ?itemLabel ?countryLabel ?coord ?wiki WHERE {
  ?item wdt:P31/wdt:P279* wd:Q46169 .
  ${countryFilter || '?item wdt:P17 ?country .'}
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL {
    ?wiki schema:about ?item ;
          schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT ${Math.min(Math.max(limit, 5), 30)}
`;

  try {
    const data = await runSparql(query);
    return (data.results?.bindings || [])
      .map((b) => {
        const country = b.countryLabel?.value || (region === 'US' ? 'United States' : null);
        return {
          source: 'wikidata',
          qid: (b.item?.value || '').split('/').pop(),
          name: b.itemLabel?.value,
          country,
          countryCode: countryCodeFor(region, country),
          coord: parsePoint(b.coord?.value),
          wikiTitle: wikiTitleFromUrl(b.wiki?.value),
          kind: 'park',
        };
      })
      .filter((x) => x.name && x.wikiTitle);
  } catch (err) {
    console.warn('discoverParks failed', err.message);
    return [];
  }
}

function countryCodeFor(region, countryName) {
  if (region === 'US') return 'US';
  if (region === 'INTL') return 'INTL';
  const n = (countryName || '').toLowerCase();
  if (!n) return null;
  if (n.includes('united states') || n === 'usa' || n === 'u.s.') return 'US';
  return 'INTL';
}

/**
 * Discover UNESCO World Heritage sites (good sightseeing/outdoors mix).
 */
export async function discoverHeritage({ region = 'ANY', limit = 12 } = {}) {
  const countryFilter =
    region === 'US'
      ? '?item wdt:P17 wd:Q30 .'
      : region === 'INTL'
        ? '?item wdt:P17 ?country . FILTER(?country != wd:Q30)'
        : '?item wdt:P17 ?country .';

  const query = `
SELECT DISTINCT ?item ?itemLabel ?countryLabel ?coord ?wiki WHERE {
  ?item wdt:P1435 wd:Q9259 .
  ${countryFilter}
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL {
    ?wiki schema:about ?item ;
          schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT ${Math.min(Math.max(limit, 5), 20)}
`;

  try {
    const data = await runSparql(query, 30000);
    return (data.results?.bindings || [])
      .map((b) => {
        const country = b.countryLabel?.value;
        return {
          source: 'wikidata',
          qid: (b.item?.value || '').split('/').pop(),
          name: b.itemLabel?.value,
          country,
          countryCode: countryCodeFor(region, country),
          coord: parsePoint(b.coord?.value),
          wikiTitle: wikiTitleFromUrl(b.wiki?.value),
          kind: 'heritage',
        };
      })
      .filter((x) => x.name && x.wikiTitle);
  } catch (err) {
    console.warn('discoverHeritage failed', err.message);
    return [];
  }
}

/**
 * City candidates from seed Wikipedia titles (live-enriched later).
 */
export function cityCandidates({ region = 'ANY' } = {}) {
  const titles = [];
  if (region === 'US' || region === 'ANY') {
    titles.push(...CITY_SEEDS.US.map((t) => ({ wikiTitle: t, kind: 'city', countryCode: 'US' })));
  }
  if (region === 'INTL' || region === 'ANY') {
    titles.push(...CITY_SEEDS.INTL.map((t) => ({ wikiTitle: t, kind: 'city', countryCode: 'INTL' })));
  }
  return titles.map((c) => ({
    source: 'seed',
    name: c.wikiTitle.split(',')[0],
    ...c,
  }));
}

export function parkSeedCandidates({ region = 'ANY' } = {}) {
  const out = [];
  if (region === 'US' || region === 'ANY') {
    out.push(
      ...PARK_SEEDS.US.map((t) => ({
        source: 'seed',
        wikiTitle: t,
        name: t,
        kind: 'park',
        countryCode: 'US',
      })),
    );
  }
  if (region === 'INTL' || region === 'ANY') {
    out.push(
      ...PARK_SEEDS.INTL.map((t) => ({
        source: 'seed',
        wikiTitle: t,
        name: t,
        kind: 'park',
        countryCode: 'INTL',
      })),
    );
  }
  return out;
}

/**
 * Fetch Wikipedia summary + thumbnail for a page title.
 */
export async function enrichWikipedia(title) {
  if (!title) return null;
  const slug = encodeURIComponent(title.replace(/ /g, '_'));
  try {
    const summary = await fetchJson(`${WIKI_SUMMARY}/${slug}`, { timeoutMs: 12000 });
    if (summary.type === 'disambiguation' || summary.title === 'Not found.') return null;

    // Prefer larger thumb via action API when possible
    let image = summary.originalimage?.source || summary.thumbnail?.source || null;
    let imageFallback = summary.thumbnail?.source || null;

    try {
      const apiUrl =
        `${WIKI_API}?action=query&titles=${encodeURIComponent(summary.title)}` +
        `&prop=pageimages|pageterms&piprop=thumbnail|original&pithumbsize=1200&format=json&origin=*`;
      const api = await fetchJson(apiUrl, { timeoutMs: 12000 });
      const page = Object.values(api.query?.pages || {})[0];
      if (page?.original?.source) image = page.original.source;
      else if (page?.thumbnail?.source) image = page.thumbnail.source;
      if (page?.thumbnail?.source) imageFallback = page.thumbnail.source;
    } catch {
      /* keep summary images */
    }

    const desc = summary.description || '';
    const extract = summary.extract || '';
    const countryGuess = guessCountry(desc, extract, summary.content_urls?.desktop?.page);

    return {
      wikiTitle: summary.title,
      name: summary.title,
      short: extract.split(/(?<=\.)\s/)[0]?.slice(0, 160) || desc || extract.slice(0, 140),
      extract,
      description: desc,
      image,
      imageFallback:
        imageFallback ||
        'https://upload.wikimedia.org/wikipedia/commons/thumb/8/80/World_map_-_low_resolution.svg/640px-World_map_-_low_resolution.svg.png',
      lat: summary.coordinates?.[0]?.lat ?? null,
      lon: summary.coordinates?.[0]?.lon ?? null,
      countryGuess,
      wikiUrl: summary.content_urls?.desktop?.page || null,
    };
  } catch (err) {
    console.warn('enrichWikipedia failed', title, err.message);
    return null;
  }
}

function guessCountry(desc, extract, url) {
  const text = `${desc} ${extract}`.toLowerCase();
  if (/\bunited states\b|\bu\.s\.\b|\busa\b|\bcalifornia\b|\butah\b|\balaska\b|\bflorida\b|\bcolorado\b|\bwashington\b|\boregon\b|\barizona\b|\bmaine\b|\btexas\b|\bnew york\b/.test(text)) {
    return { country: 'United States', countryCode: 'US' };
  }
  return null;
}

/**
 * Infer activity scores from place kind + Wikipedia text.
 */
export function inferScores(kind, text = '') {
  const t = text.toLowerCase();
  const base = {
    park: { sightseeing: 70, hiking: 90, outdoors: 95, city: 15, backpacking: 80 },
    heritage: { sightseeing: 95, hiking: 40, outdoors: 55, city: 45, backpacking: 15 },
    city: { sightseeing: 85, hiking: 20, outdoors: 30, city: 95, backpacking: 5 },
  }[kind] || { sightseeing: 60, hiking: 40, outdoors: 50, city: 40, backpacking: 20 };

  const scores = { ...base };
  if (/hike|trail|trek|backcountry|wilderness|alpine/.test(t)) {
    scores.hiking = Math.min(100, scores.hiking + 10);
    scores.outdoors = Math.min(100, scores.outdoors + 8);
    scores.backpacking = Math.min(100, scores.backpacking + 12);
  }
  if (/museum|cathedral|architecture|historic|old town|nightlife|cuisine|food/.test(t)) {
    scores.city = Math.min(100, scores.city + 10);
    scores.sightseeing = Math.min(100, scores.sightseeing + 8);
  }
  if (/beach|coast|island|reef/.test(t)) {
    scores.outdoors = Math.min(100, scores.outdoors + 8);
    scores.sightseeing = Math.min(100, scores.sightseeing + 5);
  }
  return scores;
}

export function estimateCosts(kind, countryCode) {
  const intl = countryCode === 'INTL';
  if (kind === 'city') {
    return {
      nightlyLodging: intl ? 160 : 220,
      dailyFood: intl ? 55 : 75,
      dailyActivities: intl ? 45 : 60,
      transportIn: intl ? 80 : 70,
    };
  }
  if (kind === 'heritage') {
    return {
      nightlyLodging: intl ? 140 : 180,
      dailyFood: intl ? 50 : 60,
      dailyActivities: 45,
      transportIn: 100,
    };
  }
  // park / outdoors default
  return {
    nightlyLodging: intl ? 130 : 160,
    dailyFood: intl ? 50 : 55,
    dailyActivities: 40,
    transportIn: intl ? 180 : 120,
  };
}

/**
 * Build lightweight itinerary ideas + optional backpacking route estimate from Wikipedia text.
 */
export function buildDynamicContent(dest, nights) {
  const name = dest.name;
  const kind = dest.kind || 'park';
  const extract = dest.extract || dest.short || '';
  const sentences = extract
    .split(/(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 40)
    .slice(0, 6);

  const highlights = sentences.slice(0, 3).map((s) => s.replace(/\.$/, '').slice(0, 60));
  if (!highlights.length) {
    highlights.push(name, `${name} viewpoints`, `Local trails near ${name}`);
  }

  const itineraryIdeas = {
    sightseeing: [
      `${name} visitor center / main overlook`,
      highlights[0] || `${name} landmark walk`,
      'Sunset viewpoint',
    ],
    hiking: [
      `Signature day hike near ${name}`,
      'Shorter nature trail for recovery',
      'Ridgeline or canyon overlook walk',
    ],
    outdoors: [
      'Picnic and scenery stop',
      'Wildlife or landscape viewing',
      'Stargazing if skies are clear',
    ],
    city: [
      'Gateway town dinner',
      'Local market or main street stroll',
      'Museum or cultural stop if available',
    ],
    backpacking: [
      `Multi-night route in ${name}`,
      'Backcountry camp (permit required where applicable)',
    ],
  };

  const routes = [];
  if (kind === 'park' || (dest.scores?.backpacking || 0) >= 50) {
    const trailNights = Math.min(Math.max(2, nights - 1), 5);
    const distanceMi = Math.round(8 + trailNights * 7);
    const elevationFt = Math.round(1200 + trailNights * 900);
    const segments = [];
    for (let i = 0; i < trailNights + 1; i++) {
      const isFirst = i === 0;
      const isLast = i === trailNights;
      segments.push({
        title: isFirst
          ? `Enter ${name}`
          : isLast
            ? `Exit ${name}`
            : `${name} backcountry — day ${i + 1}`,
        start: isFirst ? `${name} trailhead` : `Camp ${i}`,
        end: isLast ? `${name} trailhead` : `Camp ${i + 1}`,
        distanceMi: Math.round((distanceMi / (trailNights + 1)) * 10) / 10,
        elevationFt: Math.round(elevationFt / (trailNights + 1)),
        sleep: isLast ? 'Gateway lodging' : `Backcountry camp ${i + 1}`,
        notes: isFirst
          ? `Estimate: drive or shuttle to a main trailhead for ${name}. Confirm permits and seasonal access.`
          : isLast
            ? `Estimate: hike out and return by the same trailhead access used on day 1.`
            : `Estimate based on typical ${name} terrain — verify trail conditions and mileage.`,
      });
    }
    routes.push({
      id: `${dest.id}-dynamic-trek`,
      name: `${name} multi-night trek (estimate)`,
      activity: 'backpacking',
      nights: trailNights,
      distanceMi,
      elevationFt,
      difficulty: trailNights >= 4 ? 'Hard' : 'Moderate–Hard',
      summary: `Estimated backpacking itinerary shaped to ~${trailNights} trail nights in ${name}. Distances are planning estimates grounded in the destination type — verify official maps.`,
      transport: {
        toTrailhead: `Travel to a primary trailhead or park entrance for ${name} (shuttle or private vehicle depending on season).`,
        fromTrailhead: 'Return via the same trailhead access or park shuttle where available.',
        notes: 'Permits, quotas, and weather windows vary — check the managing agency before you go.',
      },
      segments,
      estimated: true,
    });

    routes.push({
      id: `${dest.id}-dynamic-dayhike`,
      name: `${name} highlight day hike (estimate)`,
      activity: 'hiking',
      nights: 0,
      distanceMi: 6,
      elevationFt: 1200,
      difficulty: 'Moderate',
      summary: `Estimated day hike showcase for ${name}.`,
      transport: {
        toTrailhead: `Park entrance or shuttle stop for ${name}.`,
        fromTrailhead: 'Same trailhead.',
        notes: 'Start early; carry water.',
      },
      estimated: true,
    });
  }

  return { highlights, itineraryIdeas, routes };
}

export async function mapCandidateToDestination(candidate) {
  const wiki = await enrichWikipedia(candidate.wikiTitle || candidate.name);
  if (!wiki || !wiki.image) return null;

  const kind = candidate.kind || 'park';
  const scores = inferScores(kind, `${wiki.description} ${wiki.extract}`);
  const countryCode =
    candidate.countryCode ||
    wiki.countryGuess?.countryCode ||
    (candidate.country === 'United States' ? 'US' : 'INTL');
  const costs = estimateCosts(kind, countryCode);
  const id = `live-${(candidate.qid || wiki.wikiTitle || wiki.name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48)}`;

  const regionParts = [];
  if (wiki.description) regionParts.push(wiki.description);
  else if (candidate.country) regionParts.push(candidate.country);

  const dest = {
    id,
    name: wiki.name,
    region: regionParts[0] || candidate.country || (countryCode === 'US' ? 'USA' : 'International'),
    country: countryCode === 'US' ? 'US' : 'INTL',
    short: wiki.short,
    tags: Object.entries(scores)
      .filter(([, v]) => v >= 55)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k]) => k),
    scores,
    ...costs,
    image: wiki.image,
    imageFallback: wiki.imageFallback,
    extract: wiki.extract,
    kind,
    source: candidate.source || 'live',
    wikiUrl: wiki.wikiUrl,
    qid: candidate.qid || null,
    live: true,
  };

  const content = buildDynamicContent(dest, 4);
  Object.assign(dest, content);
  return dest;
}
