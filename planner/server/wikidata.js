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
/**
 * True only for genuinely coastal / island beach destinations.
 * "Island" alone is too weak (Japan, UK, Manhattan); require beach/reef/Caribbean cues.
 */
export function isCoastalBeachDestination(name = '', text = '') {
  const blob = `${name} ${text}`.toLowerCase();
  // Inland cities: do not treat as beach destinations (Kyoto is on an island nation).
  if (
    /\b(kyoto|tokyo|osaka|nara|paris|prague|vienna|berlin|london|chicago|denver|munich|milan|madrid)\b/.test(
      blob,
    )
  ) {
    if (!/\b(beach|reef|snorkel|caribbean|maldives|bahamas)\b/.test(blob)) return false;
  }
  if (/\bguatemala\b/.test(blob) && /\bantigua\b/.test(blob)) {
    return false;
  }
  if (
    /\b(beach|reef|snorkel|caribbean|archipelago|maldives|bahamas|antigua and barbuda|barbuda|barbados|jamaica|hawaii|fiji|aruba|curaçao|curacao|st\.?\s*lucia|seaside resort|oceanfront|amalfi)\b/.test(
      blob,
    ) ||
    (/\bantigua\b/.test(blob) && !/\bguatemala\b/.test(blob))
  ) {
    return true;
  }
  // Stretch of coastline / sea / gulf — Amalfi Coast, Riviera, etc.
  if (/\b(coastline|coastal|seaside|riviera)\b/.test(blob)) return true;
  if (/\bcoast\b/.test(blob) && /\b(sea|ocean|gulf|bay|mediterranean|caribbean|pacific|atlantic)\b/.test(blob)) {
    return true;
  }
  return false;
}

export function inferScores(kind, text = '', name = '') {
  const t = text.toLowerCase();
  const base = {
    park: { sightseeing: 70, hiking: 90, outdoors: 95, city: 15, backpacking: 80, beach: 5 },
    heritage: { sightseeing: 95, hiking: 40, outdoors: 55, city: 45, backpacking: 15, beach: 5 },
    city: { sightseeing: 85, hiking: 20, outdoors: 30, city: 95, backpacking: 5, beach: 5 },
  }[kind] || { sightseeing: 60, hiking: 40, outdoors: 50, city: 40, backpacking: 20, beach: 5 };

  const scores = { ...base, beach: base.beach ?? 5 };
  if (/hike|trail|trek|backcountry|wilderness|alpine/.test(t)) {
    scores.hiking = Math.min(100, scores.hiking + 10);
    scores.outdoors = Math.min(100, scores.outdoors + 8);
    scores.backpacking = Math.min(100, scores.backpacking + 12);
  }
  if (/museum|cathedral|architecture|historic|old town|nightlife|cuisine|food/.test(t)) {
    scores.city = Math.min(100, scores.city + 10);
    scores.sightseeing = Math.min(100, scores.sightseeing + 8);
  }
  if (isCoastalBeachDestination(name, text)) {
    scores.outdoors = Math.min(100, scores.outdoors + 8);
    scores.sightseeing = Math.min(100, scores.sightseeing + 5);
    scores.beach = Math.min(100, Math.max(scores.beach, 60) + 25);
    scores.hiking = Math.max(10, scores.hiking - 15);
    scores.backpacking = Math.max(5, scores.backpacking - 20);
  } else {
    // Keep beach near-zero so it does not appear in suggested profiles for Kyoto etc.
    scores.beach = Math.min(scores.beach, 8);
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

/** Geographic / travel instance-of (P31) QIDs we accept as place suggestions. */
export const PLACE_INSTANCE_QIDS = new Set([
  'Q34918903', // national park of the United States
  'Q1093829', // city in the United States
  'Q174844', // megacity
  'Q200250', // metropolis
  'Q748149', // city of Japan
  'Q494721', // designated city of Japan
  'Q51929311', // largest city
  'Q108178728', // city of Portugal
  'Q515', // city
  'Q1549591', // big city
  'Q1637706', // city with millions of inhabitants
  'Q208511', // capital city? (also Q5119)
  'Q5119', // capital city
  'Q3957', // town
  'Q486972', // human settlement
  'Q532', // village
  'Q6256', // country
  'Q7275', // state
  'Q35657', // U.S. state
  'Q10864048', // first-level administrative country subdivision
  'Q56061', // administrative territorial entity
  'Q82794', // geographic region
  'Q180684', // region
  'Q618123', // geographical object
  'Q2221906', // geographic location
  'Q23442', // island
  'Q33837', // archipelago
  'Q34763', // peninsula
  'Q8502', // mountain
  'Q46831', // mountain range
  'Q23397', // lake
  'Q4022', // river
  'Q40091', // sandbank / beach-ish
  'Q40080', // beach
  'Q355304', // watercourse
  'Q46169', // national park
  'Q22698', // park
  'Q473972', // protected area
  'Q179049', // nature reserve
  'Q55805', // wilderness area
  'Q570116', // tourist attraction
  'Q9259', // World Heritage Site
  'Q839954', // archaeological site
  'Q18247357', // historic site? keep if present
  'Q2977', // cathedral
  'Q16970', // church building (landmark)
  'Q33506', // museum
  'Q23413', // castle
  'Q24354', // theatre? skip — not travel-primary
  'Q13219666', // coastal landform / coast-ish
  'Q121359', // coast?
  'Q47521', // stream
  'Q39816', // valley
  'Q191086', // gorge / canyon
  'Q80702', // volcano
  'Q54050', // hill
  'Q23397', // lake
  'Q15324', // body of water
  'Q35112127', // geographical area
  'Q123705', // neighborhood
  'Q15284', // municipality
  'Q13221722', // natural geographic entity
  'Q17334923', // location
]);

/** Explicit reject — people, fiction, companies, works, railroads (unless also tourist attraction). */
export const NON_PLACE_INSTANCE_QIDS = new Set([
  'Q5', // human
  'Q215627', // person
  'Q95074', // fictional character
  'Q15632617', // fictional human
  'Q15773347', // film character
  'Q3375722', // comics character
  'Q90172927', // cartoon character
  'Q11424', // film
  'Q24856', // film series
  'Q5398426', // television series
  'Q7889', // video game
  'Q571', // book
  'Q7725634', // literary work
  'Q482994', // album
  'Q7366', // song
  'Q215380', // band / musical group
  'Q4830453', // business
  'Q783794', // company
  'Q43229', // organization
  'Q6881511', // enterprise
  'Q22623', // railroad (US)
  'Q728937', // railway line
  'Q249556', // railway company
  'Q1137109', // rail transport
  'Q35127', // website
  'Q7397', // software
  'Q4167410', // Wikimedia disambiguation page
  'Q13442814', // scholarly article
  'Q1656682', // event
  'Q1983062', // episode
  'Q39875001', // Wikimedia article about a concept? keep soft
]);

/** Ambiguous short queries → preferred travel destinations (Wikipedia titles). */
export const QUERY_PLACE_ALIASES = {
  glacier: ['Glacier National Park (U.S.)', 'Glacier National Park (Canada)'],
  zion: ['Zion National Park'],
  banff: ['Banff National Park'],
  smoky: ['Great Smoky Mountains National Park', 'Great Smoky Mountains'],
  smokies: ['Great Smoky Mountains National Park', 'Great Smoky Mountains'],
  yosemite: ['Yosemite National Park'],
  acadia: ['Acadia National Park'],
  denali: ['Denali National Park and Preserve'],
  arches: ['Arches National Park'],
  everglades: ['Everglades National Park'],
  kyoto: ['Kyoto'],
  amalfi: ['Amalfi Coast'],
  patagonia: ['Torres del Paine National Park', 'Patagonia'],
  barcelona: ['Barcelona'],
  prague: ['Prague'],
  dubrovnik: ['Dubrovnik'],
  antigua: ['Antigua and Barbuda', 'Antigua'],
  'antigua and barbuda': ['Antigua and Barbuda'],
  barbuda: ['Antigua and Barbuda'],
  'antigua guatemala': ['Antigua Guatemala'],
};

/** Landform / dictionary-style concepts that should rank below parks for short queries. */
const CONCEPT_DESC_RE =
  /\b(mass of ice|body of ice|slowly moving|river of ice|type of|in geology|general term|dictionary|wiktionary|place name|synonym for)\b/i;

const TOP_PLACE_INSTANCE = new Set([
  'Q34918903',
  'Q1093829',
  'Q174844',
  'Q200250',
  'Q494721',
  'Q51929311',
  'Q46169', // national park
  'Q22698', // park
  'Q473972', // protected area
  'Q179049', // nature reserve
  'Q515', // city
  'Q1549591', // big city
  'Q5119', // capital
  'Q9259', // World Heritage Site
  'Q82794', // geographic region
  'Q35657', // U.S. state
  'Q6256', // country
]);

const NON_PLACE_DESC_RE =
  /\b(fictional|cartoon|comics?|character|actor|actress|singer|rapper|politician|footballer|soccer player|baseball|nba|athlete|ceo|entrepreneur|company|corporation|software|video game|album|song|film|movie|novel|television|tv series|band|musician|youtube|podcast|railroad|railway company|locomotive)\b/i;

const PLACE_DESC_RE =
  /\b(national park|state park|provincial park|nature reserve|protected area|world heritage|unesco|city|town|village|capital|municipality|country|island|archipelago|coast|coastal|beach|mountain|lake|river|valley|canyon|volcano|museum|castle|cathedral|temple|ruins|landmark|tourist|peninsula|region|province|prefecture|glacier|fjord|wilderness|park)\b/i;

export function descriptionLooksNonPlace(text = '') {
  return NON_PLACE_DESC_RE.test(String(text));
}

export function descriptionLooksLikePlace(text = '') {
  return PLACE_DESC_RE.test(String(text));
}

export function isPlaceInstanceOf(instanceQids = []) {
  const ids = instanceQids.map(String);
  if (ids.some((id) => NON_PLACE_INSTANCE_QIDS.has(id))) {
    // Tourist attractions that are also companies (rare) — still reject if only non-place
    if (!ids.some((id) => PLACE_INSTANCE_QIDS.has(id) || id === 'Q570116' || id === 'Q9259')) {
      return false;
    }
    // Mixed: reject humans/characters even if somehow tagged with a place type
    if (ids.some((id) => ['Q5', 'Q95074', 'Q15632617', 'Q90172927', 'Q3375722'].includes(id))) {
      return false;
    }
  }
  if (ids.some((id) => PLACE_INSTANCE_QIDS.has(id))) return true;
  return false;
}

/**
 * Resolve Wikipedia titles → Wikidata QIDs via pageprops.
 */
async function wikipediaTitlesToQids(titles, timeoutMs = 8000) {
  const clean = [...new Set(titles.filter(Boolean))];
  if (!clean.length) return new Map();
  const map = new Map();
  // Batch up to 20 titles
  for (let i = 0; i < clean.length; i += 20) {
    const chunk = clean.slice(i, i + 20);
    try {
      const data = await fetchJson(
        `${WIKI_API}?action=query&prop=pageprops&ppprop=wikibase_item` +
          `&titles=${chunk.map(encodeURIComponent).join('|')}&format=json&origin=*`,
        { timeoutMs },
      );
      for (const page of Object.values(data.query?.pages || {})) {
        if (page?.title && page?.pageprops?.wikibase_item) {
          map.set(page.title, page.pageprops.wikibase_item);
        }
      }
    } catch (err) {
      console.warn('wikipediaTitlesToQids failed', err.message);
    }
  }
  return map;
}

/**
 * Fetch P31 (instance of) QIDs for a set of Wikidata items.
 */
export async function fetchInstanceOfQids(qids, timeoutMs = 8000) {
  const ids = [...new Set((qids || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;

  for (let i = 0; i < ids.length; i += 40) {
    const chunk = ids.slice(i, i + 40);
    try {
      const data = await fetchJson(
        `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${chunk.join('|')}` +
          `&props=claims|sitelinks|descriptions&sitefilter=enwiki&languages=en&format=json&origin=*`,
        { timeoutMs },
      );
      for (const [qid, entity] of Object.entries(data.entities || {})) {
        if (entity?.missing) continue;
        const claims = entity.claims?.P31 || [];
        const instanceIds = claims
          .map((c) => c?.mainsnak?.datavalue?.value?.id)
          .filter(Boolean);
        if (entity.claims?.P625?.length) instanceIds.hasCoords = true;
        instanceIds.enwiki = entity.sitelinks?.enwiki?.title || null;
        instanceIds.description = entity.descriptions?.en?.value || '';
        out.set(qid, instanceIds);
      }
    } catch (err) {
      console.warn('fetchInstanceOfQids failed', err.message);
    }
  }
  return out;
}

/** Accent-insensitive key so "Kyoto" and "Kyōto" count as one place. */
export function foldPlace(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const NOT_A_DESTINATION_RE =
  /\b(disambiguation|mass balance|morphology|trademarks?|dispute|mps|council|scouts?|association|society|committee|school|university|college|airport|station|highway|road|railway|district court|election|battle|siege|history of|list of|geology of|climate of|economy of|retreat of|terminology|formation|process|metro|regicide|raid|constituency|commune|ward area|police|department|subway|stock exchange|improvement district|pavilion|massacre|air force base|library|academy|hut|firefall)\b/i;

/**
 * Score a suggestion so parks/cities/regions beat dictionary concepts for short queries.
 * Exported for unit tests.
 */
export function scorePlaceSuggestion(item, query, { instances = [], aliasTitles = [], order = null } = {}) {
  const q = foldPlace(query);
  const title = String(item.wikiTitle || item.title || '');
  const desc = String(item.description || '');
  const t = foldPlace(title);
  const text = `${title} ${desc}`;
  let score = 0;

  // Alias / seed boosts (e.g. glacier → Glacier National Park)
  const aliasIdx = aliasTitles.findIndex((a) => foldPlace(a) === foldPlace(title));
  if (aliasIdx >= 0) score += 400 - aliasIdx * 60;
  if (/national park|provincial park|state park|nature reserve|world heritage/i.test(text)) score += 120;
  if (/\bcity\b|\bcapital\b|\btown\b|\bprefecture\b/i.test(desc)) score += 80;
  if (/\bcoast\b|\bisland\b|\bregion\b|\bprovince\b/i.test(text)) score += 50;
  if (instances.some((id) => TOP_PLACE_INSTANCE.has(id))) score += 70;

  // NRHP / MPS / trademark dispute pages are not destinations
  if (
    /\b(mps|trademarks?|dispute|multiple listing|national register of historic|disambiguation)\b/i.test(
      text,
    )
  ) {
    score -= 280;
  }

  const bareTitle = t.replace(/\s*\(.*?\)\s*/g, '').trim();
  const queryIsPhrase = q.includes(' ') || q.length >= 8;
  if (order != null) score += Math.max(0, 120 - order * 15);
  if (/\b(museum|cathedral|theatre|theater|church|bridges?|pavilion|lodge|historical|stock exchange|borough|improvement district|county)\b/i.test(title)) score -= 60;
  if (t === q || bareTitle === q) {
    const travelSense =
      instances.some((id) => TOP_PLACE_INSTANCE.has(id) || PLACE_INSTANCE_QIDS.has(id)) ||
      /\b(city|capital|town|country|region|island|coast|park)\b/i.test(desc);
    if (queryIsPhrase || travelSense) score += 180;
    else score -= 100;
  }
  if (CONCEPT_DESC_RE.test(desc) || CONCEPT_DESC_RE.test(title)) score -= 150;
  // Bare landform "Glacier" / "Mountain" without travel context
  if (
    t === q &&
    !queryIsPhrase &&
    !instances.some((id) => PLACE_INSTANCE_QIDS.has(id)) &&
    !/park|city|town|coast|island|heritage|reserve|province|prefecture/i.test(text)
  ) {
    score -= 80;
  }
  // Prefer shorter travel titles over "… MPS" / "… trademarks dispute"
  if (t.startsWith(q) && t.length > q.length + 3) {
    score += queryIsPhrase ? 10 : 40;
  }
  if (new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t)) score += 20;
  // Prefer titles that include the query plus a travel noun
  const qEsc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`${qEsc}.+(national park|park|city|coast|mountains)`, 'i').test(t)) score += 90;

  return score;
}

function isDictionaryConceptHit(item, query, instances = []) {
  const q = String(query || '').trim().toLowerCase();
  const title = String(item.wikiTitle || item.title || '').toLowerCase();
  const desc = String(item.description || '');
  if (title !== q && title.replace(/\s*\(.*?\)\s*/g, '').trim() !== q) return false;
  if (CONCEPT_DESC_RE.test(desc)) return true;
  if (/^(mountain|mountain range|river|lake|island|beach|valley|canyon|forest|desert|volcano|city|town|park)$/.test(title)) return true;
  // Glacier (Q3563), mountain (Q8502) alone as the article for a one-word query
  if (instances.includes('Q3563') && !/park|national/i.test(`${title} ${desc}`)) return true;
  if (/^mass of|^type of|^in geology/i.test(desc.trim())) return true;
  return false;
}

/**
 * Fast place autocomplete via Wikipedia OpenSearch + Wikidata entities.
 * Filters out non-geographic entities and ranks parks/cities above dictionary senses.
 * Returns up to `limit` suggestions (default 5).
 */
export async function searchPlaceSuggestions(query, { limit = 5, timeoutMs = 8000 } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];

  const fetchLimit = Math.min(24, Math.max(limit * 4, 16));
  const qKey = q.toLowerCase();
  const aliasTitles = QUERY_PLACE_ALIASES[qKey] || [];

  const [wiki, wikidata] = await Promise.all([
    fetchJson(
      `${WIKI_API}?action=opensearch&search=${encodeURIComponent(q)}&limit=${fetchLimit}&namespace=0&format=json&origin=*`,
      { timeoutMs },
    ).catch(() => null),
    fetchJson(
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(q)}` +
        `&language=en&uselang=en&type=item&limit=${fetchLimit}&format=json&origin=*`,
      { timeoutMs },
    ).catch(() => null),
  ]);

  const raw = [];
  const seen = new Set();

  const push = (item) => {
    const title = item.wikiTitle || item.title || item.name;
    if (!title) return;
    const key = foldPlace(title);
    if (seen.has(key)) return;
    seen.add(key);
    raw.push({
      title,
      wikiTitle: title,
      description: item.description || '',
      qid: item.qid || null,
      kind: item.kind || inferKindFromText(`${title} ${item.description || ''}`),
    });
  };

  // Prefer alias targets first so they survive the limit even if OpenSearch ranks poorly
  for (const alias of aliasTitles) {
    push({
      wikiTitle: alias,
      description: 'Preferred travel destination for this query',
      kind: /park|coast|mountains/i.test(alias) ? 'park' : 'city',
    });
  }

  // Also search aliases explicitly for richer descriptions
  if (aliasTitles[0] && aliasTitles[0].toLowerCase() !== qKey) {
    try {
      const aliasWiki = await fetchJson(
        `${WIKI_API}?action=opensearch&search=${encodeURIComponent(aliasTitles[0])}&limit=3&namespace=0&format=json&origin=*`,
        { timeoutMs: Math.min(timeoutMs, 5000) },
      );
      if (Array.isArray(aliasWiki) && Array.isArray(aliasWiki[1])) {
        for (let i = 0; i < aliasWiki[1].length; i++) {
          push({
            wikiTitle: aliasWiki[1][i],
            description: (aliasWiki[2] || [])[i] || '',
          });
        }
      }
    } catch {
      /* optional */
    }
  }

  // OpenSearch: [query, titles[], descriptions[], urls[]]
  if (Array.isArray(wiki) && Array.isArray(wiki[1])) {
    const titles = wiki[1];
    const descs = wiki[2] || [];
    for (let i = 0; i < titles.length; i++) {
      push({
        wikiTitle: titles[i],
        description: descs[i] || '',
      });
      const entry = raw.find((r) => foldPlace(r.title) === foldPlace(titles[i]));
      if (entry && entry.order == null) entry.order = i;
    }
  }

  for (const hit of wikidata?.search || []) {
    push({
      wikiTitle: hit.label,
      description: hit.description || '',
      qid: hit.id || null,
    });
  }

  // Drop obvious non-places by description before Wikidata round-trip
  const prefiltered = raw.filter((item) => {
    const text = `${item.title} ${item.description}`;
    const isAlias = aliasTitles.some((a) => foldPlace(a) === foldPlace(item.title));
    if (!isAlias) {
      if (NOT_A_DESTINATION_RE.test(item.title)) return false;
      // Title must contain the typed text; drops loose Wikidata alias hits (smoky → Pittsburgh).
      const ft = foldPlace(item.title);
      const fq = foldPlace(q);
      const words = fq.split(/[\s,]+/).filter(Boolean);
      if (!ft.includes(fq) && !words.every((w) => ft.includes(w))) return false;
    }
    if (descriptionLooksNonPlace(text) && !descriptionLooksLikePlace(text)) return false;
    return true;
  });

  // Resolve missing QIDs from Wikipedia titles
  const missingTitles = prefiltered.filter((i) => !i.qid).map((i) => i.wikiTitle);
  const titleQids = await wikipediaTitlesToQids(missingTitles, timeoutMs);
  for (const item of prefiltered) {
    if (!item.qid && titleQids.has(item.wikiTitle)) {
      item.qid = titleQids.get(item.wikiTitle);
    }
  }

  const instanceMap = await fetchInstanceOfQids(
    prefiltered.map((i) => i.qid).filter(Boolean),
    timeoutMs,
  );

  const scored = [];
  for (const item of prefiltered) {
    const instances = item.qid ? instanceMap.get(item.qid) || [] : [];
    if (instances.enwiki) {
      item.title = instances.enwiki;
      item.wikiTitle = instances.enwiki;
    }
    if (instances.description && (!item.description || item.description.startsWith('Preferred'))) {
      item.description = instances.description;
    }
    const text = `${item.title} ${item.description}`;

    const isAlias = aliasTitles.some((a) => foldPlace(a) === foldPlace(item.title));
    if (isAlias) {
      // Known travel destination.
    } else if (instances.length) {
      if (NOT_A_DESTINATION_RE.test(item.title)) continue;
      if (!instances.hasCoords && !instances.some((id) => TOP_PLACE_INSTANCE.has(id))) continue;
      if (!isPlaceInstanceOf(instances)) {
        const rejected = instances.some((id) => NON_PLACE_INSTANCE_QIDS.has(id));
        const located =
          instances.hasCoords &&
          !descriptionLooksNonPlace(text) &&
          (descriptionLooksLikePlace(text) || /\b(capital|seat|municipality|settlement|resort|destination)\b/i.test(text));
        if (rejected || !located) continue;
      }
    } else {
      if (!descriptionLooksLikePlace(text)) continue;
      if (descriptionLooksNonPlace(text)) continue;
    }

    // Drop dictionary-style concept pages for short queries (e.g. "Glacier" the ice mass)
    if (isDictionaryConceptHit(item, q, instances)) continue;

    const rank = scorePlaceSuggestion(item, q, { instances, aliasTitles, order: item.order ?? null });
    scored.push({ ...item, rank, instances });
  }

  scored.sort((a, b) => b.rank - a.rank || a.title.localeCompare(b.title));
  const qids = new Set();
  return scored
    .filter((s) => {
      if (s.rank < -50) return false;
      if (s.qid && qids.has(s.qid)) return false;
      if (s.qid) qids.add(s.qid);
      return true;
    })
    .slice(0, limit)
    .map(({ rank, instances, order, ...rest }) => rest);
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

  const scores = inferScores(kind, `${wiki.description} ${wiki.extract}`, wiki.name || candidate.name);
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
