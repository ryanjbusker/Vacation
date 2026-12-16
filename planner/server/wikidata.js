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

export async function fetchJson(url, { timeoutMs = 25000 } = {}) {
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
function cleanImageUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    // Drop tracking query params that sometimes break hotlinking
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return String(url).split('?')[0];
  }
}

const CATEGORY_FALLBACK_IMAGES = {
  park: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1b/Yosemite_National_Park%2C_Tunnel_View.jpg/1280px-Yosemite_National_Park%2C_Tunnel_View.jpg',
  city: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/47/New_york_times_square-terabass.jpg/1280px-New_york_times_square-terabass.jpg',
  heritage:
    'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e3/Kheops-Pyramid.jpg/1280px-Kheops-Pyramid.jpg',
  default:
    'https://upload.wikimedia.org/wikipedia/commons/thumb/8/80/World_map_-_low_resolution.svg/640px-World_map_-_low_resolution.svg.png',
};

async function commonsImageSearch(query) {
  try {
    const searchUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=8` +
      `&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=1280&format=json`;
    const data = await fetchJson(searchUrl, { timeoutMs: 12000 });
    const pages = Object.values(data.query?.pages || {});
    for (const p of pages) {
      const ii = (p.imageinfo || [])[0];
      if (!ii) continue;
      if (!String(ii.mime || '').startsWith('image/')) continue;
      if (/svg|djvu|pdf/i.test(ii.mime || '')) continue;
      const url = cleanImageUrl(ii.thumburl || ii.url);
      if (url) return url;
    }
  } catch (err) {
    console.warn('commons search failed', err.message);
  }
  return null;
}

export async function enrichWikipedia(title, { kind = 'park' } = {}) {
  if (!title) return null;
  const slug = encodeURIComponent(title.replace(/ /g, '_'));
  try {
    const summary = await fetchJson(`${WIKI_SUMMARY}/${slug}`, { timeoutMs: 12000 });
    if (summary.type === 'disambiguation' || summary.title === 'Not found.') return null;

    let image = cleanImageUrl(summary.originalimage?.source || summary.thumbnail?.source || null);
    let imageFallback = cleanImageUrl(summary.thumbnail?.source || null);

    try {
      const apiUrl =
        `${WIKI_API}?action=query&titles=${encodeURIComponent(summary.title)}` +
        `&prop=pageimages|pageterms&piprop=thumbnail|original&pithumbsize=1200&format=json&origin=*`;
      const api = await fetchJson(apiUrl, { timeoutMs: 12000 });
      const page = Object.values(api.query?.pages || {})[0];
      if (page?.original?.source) image = cleanImageUrl(page.original.source);
      else if (page?.thumbnail?.source) image = cleanImageUrl(page.thumbnail.source);
      if (page?.thumbnail?.source) imageFallback = cleanImageUrl(page.thumbnail.source);
    } catch {
      /* keep summary images */
    }

    if (!image) {
      image = await commonsImageSearch(`${summary.title} landscape`);
    }
    if (!image) {
      image = CATEGORY_FALLBACK_IMAGES[kind] || CATEGORY_FALLBACK_IMAGES.default;
    }
    if (!imageFallback) {
      imageFallback = CATEGORY_FALLBACK_IMAGES[kind] || CATEGORY_FALLBACK_IMAGES.default;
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
      imageFallback,
      lat:
        summary.coordinates?.lat ??
        summary.coordinates?.[0]?.lat ??
        null,
      lon:
        summary.coordinates?.lon ??
        summary.coordinates?.[0]?.lon ??
        null,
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
 * Fast place autocomplete via Wikipedia OpenSearch + Wikidata entities.
 */
export async function searchPlaceSuggestions(query, { limit = 8, timeoutMs = 8000 } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];

  const [wiki, wikidata] = await Promise.all([
    fetchJson(
      `${WIKI_API}?action=opensearch&search=${encodeURIComponent(q)}&limit=${limit}&namespace=0&format=json&origin=*`,
      { timeoutMs },
    ).catch(() => null),
    fetchJson(
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(q)}` +
        `&language=en&uselang=en&type=item&limit=${limit}&format=json&origin=*`,
      { timeoutMs },
    ).catch(() => null),
  ]);

  const out = [];
  const seen = new Set();

  const push = (item) => {
    const title = item.wikiTitle || item.title || item.name;
    if (!title) return;
    const key = title.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      title,
      wikiTitle: title,
      description: item.description || '',
      qid: item.qid || null,
      kind: item.kind || inferKindFromText(`${title} ${item.description || ''}`),
    });
  };

  // OpenSearch: [query, titles[], descriptions[], urls[]]
  if (Array.isArray(wiki) && Array.isArray(wiki[1])) {
    const titles = wiki[1];
    const descs = wiki[2] || [];
    for (let i = 0; i < titles.length; i++) {
      push({
        wikiTitle: titles[i],
        description: descs[i] || '',
      });
    }
  }

  for (const hit of wikidata?.search || []) {
    push({
      wikiTitle: hit.label,
      description: hit.description || '',
      qid: hit.id || null,
    });
  }

  return out.slice(0, limit);
}

export function inferKindFromText(text = '') {
  const t = String(text).toLowerCase();
  if (/national park|provincial park|state park|nature reserve|wilderness|glacier|alps|fjord/.test(t)) {
    return 'park';
  }
  if (/world heritage|unesco|castle|cathedral|temple|ruins|historic site/.test(t)) {
    return 'heritage';
  }
  if (/coast|coastal|beach|island|archipelago|riviera|peninsula|amalfi/.test(t)) {
    return 'heritage';
  }
  if (/city|capital|town|prefecture|municipality|metropolis/.test(t)) {
    return 'city';
  }
  if (/park|trail|mountain|canyon|forest|valley/.test(t)) return 'park';
  return 'city';
}

/**
 * Resolve a Wikipedia title (or free-text query) into a live destination candidate.
 */
export async function resolvePlaceCandidate({ query, wikiTitle, qid, kind } = {}) {
  let title = (wikiTitle || '').trim();
  let description = '';
  let resolvedQid = qid || null;
  let resolvedKind = kind || null;

  if (!title && query) {
    const suggestions = await searchPlaceSuggestions(query, { limit: 5, timeoutMs: 8000 });
    const best = suggestions[0];
    if (!best) return null;
    title = best.wikiTitle;
    description = best.description || '';
    resolvedQid = best.qid || null;
    resolvedKind = best.kind || null;
  }

  if (!title) return null;

  if (!resolvedKind || !description) {
    // Prefer Wikipedia search snippet for kind inference when we only have a title
    try {
      const data = await fetchJson(
        `${WIKI_API}?action=query&list=search&srsearch=${encodeURIComponent(title)}&srlimit=1&format=json&origin=*`,
        { timeoutMs: 8000 },
      );
      const hit = data.query?.search?.[0];
      if (hit?.snippet) {
        description = String(hit.snippet).replace(/<[^>]+>/g, ' ');
      }
      if (hit?.title && !wikiTitle) title = hit.title;
    } catch {
      /* ignore */
    }
  }

  resolvedKind = resolvedKind || inferKindFromText(`${title} ${description}`);

  // Country hint from known park/city seeds
  let countryCode = null;
  const allSeeds = [
    ...PARK_SEEDS.US.map((t) => ({ t, c: 'US', k: 'park' })),
    ...PARK_SEEDS.INTL.map((t) => ({ t, c: 'INTL', k: 'park' })),
    ...CITY_SEEDS.US.map((t) => ({ t, c: 'US', k: 'city' })),
    ...CITY_SEEDS.INTL.map((t) => ({ t, c: 'INTL', k: 'city' })),
  ];
  const seedHit = allSeeds.find((s) => s.t.toLowerCase() === title.toLowerCase());
  if (seedHit) {
    countryCode = seedHit.c;
    resolvedKind = seedHit.k;
  }

  return {
    source: 'lookup',
    wikiTitle: title,
    name: title.split(',')[0],
    qid: resolvedQid,
    kind: resolvedKind,
    countryCode,
    description,
  };
}

export async function mapCandidateToDestination(candidate) {
  const kind = candidate.kind || 'park';
  const wiki = await enrichWikipedia(candidate.wikiTitle || candidate.name, { kind });
  if (!wiki) return null;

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

  return {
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
    lat: wiki.lat,
    lon: wiki.lon,
    live: true,
    routes: [],
    itineraryIdeas: {
      sightseeing: [],
      hiking: [],
      outdoors: [],
      city: [],
      backpacking: [],
    },
    highlights: [],
  };
}
